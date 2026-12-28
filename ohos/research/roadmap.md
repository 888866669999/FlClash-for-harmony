# 原生鸿蒙接下来四轮：从一次性检查到可操作的受限客户端

**当前路线**：原版页面与交互直接随上游 Flutter 代码构建，[鸿蒙宿主](../flutter/README.md)负责系统能力。R1–R4 的原生诊断包保留作服务验证。下文记录最初工作包及其证据，不代表共享客户端已接通 VPN。

调研快照：2026-12-26 · FlClash `3bd22c49` · Concord `75f4014f` · prism_ui `c661c804` · SDK API 26。
本文保留 2026-12-26 的设计依据，R1–R4 是工作包编号，不改变上游版本号。当前进度以[工程验证记录](../README.md)为准，不能把下文的验收目标当作通过记录。

- R1 在已获 VPN 授权的 MatePad 上已跑通普通包的一次性检查和 ARM64 实验包的 10 轮限时本机隧道，包括主动停止、满 60 秒回收及错过终态后的页面恢复。首次授权、撤权和进程异常退出等仍待实测。
- R2 已用同一普通包在手机、平板和 PC 模拟器验证草稿恢复与受限离线检查。加密后的草稿另在[独立三端沙箱](profile-storage.md)复测。三端普通包已实测[新增、选择与切换](profile-storage.md#多份配置与保留数据升级实测2026-12-28)，手机另测保留数据装回单份版本时拒绝写入。PC 另测[加密名称、重名、保留数据降级和导出](profile-storage.md#配置重命名与降级实测2026-12-28)。实验包在 MatePad 上验证 EL2 和 EL4 两种布局的[合成草稿跨进程交付与回退](../README.md#r2-实验包配置回退)，并在独立沙箱及 [MatePad 真实扩展](profile-storage.md#matepad-真实扩展丢回执2026-12-28)验证 EL4 下丢回执后的跨进程恢复。R3 已在同一设备上验证 32 路并发保护、默认网络上报和本机回显逐次命中规则，未交付个人草稿或进行公网出站测试。
- R4 提前实现了现有 ArkUI 页面的[三端窗口适配](../README.md#手机平板与-pc-的窗口适配)，用 MatePad 真机和手机、PC 模拟器验证。另完成[历史树合并与冲突预检](upstream-sync.md#历史树合并演练)。[双节点自动切换](../README.md#r4-本机代理组切换)已在 MatePad 通过。[原生手选及重连](../README.md#r4-原生手选与批量回归)限本机实验组，已与[时延和流量](../README.md#r4-本机时延与组合回归)组合验证。普通包已接入[原生首页与配置切换](../README.md#r4-原生首页与配置切换)。服务状态和实际版本升级回退仍按后文单独验收。

[既有工程与历史记录](../README.md) · [系统 API、数据路径与开源对照](network-and-references.md) · [Flutter 迁移与取舍](flutter-migration.md) · [上游同步手册](upstream-sync.md)

## 先决定做什么

**保留 Stage/ArkUI 宿主和 `VpnExtensionAbility`，继续使用上游已经提供的 OHOS Concord 库。** 不把 Android 的 `VpnService` 或桌面 Helper 搬过来，不让 Flutter 是否可用阻塞网络层。共享客户端使用独立构建目录，不改上游 SDK 和锁文件；真机联网时服务所有权归扩展。

| 轮次 | 可以交给下一轮的成果 | 本轮不能据此宣称 |
| --- | --- | --- |
| R1 控制与持有 | 一个扩展所有者、一条可重连的控制通道、可显式停止的限时本机隧道 | 调用方退出仍能后台常驻 |
| R2 配置与回退 | 能逐份导入、切换、校验和恢复的私有配置；保护可用后才做单节点诊断 | 全量 Clash 订阅兼容，或测速等于 TUN 转发 |
| R3 受限出站 | 仅本包和一个 IPv4 目的地址，能用端到端证据区分代理、拒绝和直连 | 全设备、IPv6、UDP/QUIC 或无泄漏保证 |
| R4 客户端闭环 | 原生首页、配置状态、受限代理组选择/测速、重连；一次可回退的上游演练 | 可上架或已达到原版功能覆盖 |

依赖是 **R1 → R2 离线 → R3 数据面 → R4 联调**。R2 的下载、远端诊断依赖 R3 的逐 FD 保护子任务，可以留到 R3，不用“临时直连”赶进度。R4 的页面接入、共享客户端验证和上游差异扫描可以提前，不得另起一份核心。每轮输出分为主机、模拟器、设备三列，无法验证标 `未测/不支持`；不得用前一列代签后一列。

## 调研时的起点：哪些代码可以沿用

| 现有证据 | 不能直接产品化的原因 | 处理方式 |
| --- | --- | --- |
| [CoreProbe](../entry/src/main/ets/diagnostic/CoreProbe.ets) 和 [ProbeChannel](../entry/src/main/ets/diagnostic/ProbeChannel.ets) 用请求标识、同包事件和挑战确认扩展就绪 | 页面离开/返回即取消，启动等待 60 秒、执行 10 秒、取消确认/停止 5 秒；事件不是持续、可靠、有序的 RPC | 保留两项诊断，服务另设命令/快照，脱离页面不等于停止 |
| [CoreVpnExtensionAbility](../entry/src/main/ets/extension/CoreVpnExtensionAbility.ets) 一次消费，[EngineCheck](../entry/src/main/ets/extension/EngineCheck.ets) 有看门狗和 `finally` | 15 秒保护和检查结束立即清理是正确的诊断语义，不是常驻实现 | 共用互斥与资源所有者，不删除超时，不把 `finally` 改成永久挂起 |
| [SystemTunnel](../entry/src/main/ets/extension/SystemTunnel.ets) 限制到本包、`192.0.2.1/30`、仅 `192.0.2.2/32`、MTU 1400、非阻塞、不设 DNS | UDP 连接后检查源地址只说明选路；TCP 是本机临时 HTTP CONNECT、随机 32 字节双向校验，非互联网代理 | 保留为无外网回归基线；另建受限外部测试计划 |
| [proxy_probe.cpp](../native/proxy_probe.cpp) 只取一次监听器；[socket_guard.cpp](../native/socket_guard.cpp) 单次使用、队列 1、等待 1 秒、绑定回环源 | 再拨号或并发不是已有成功样本的重复，不能放宽失败条件冒充支持 | 诊断旧桥保留；服务独立的可重入保护器和可重复测试端，超时后仍要管住副本 |
| [session.cpp](../native/session.cpp) 单等待者、64 KiB、5 秒；[CoreClient](../entry/src/main/ets/extension/CoreClient.ets) 不保留结构化错误细节 | 通知和回复不能混收；`engine.state({credit:0})` 仍是订阅。长连接里额外消息可能误配或关闭会话 | 新会话按 ID 分流、限制积压、显式取消流；仅提取安全错误码和 `fellBack` 等白名单字段 |

既有实机记录是同签、已授权状态下核心 1/1、系统 TCP 4/4；603–702 ms 是短检查全程，**不是节点延迟**。每次观察到新的扩展进程，不代表总会新建。历史首授权曾出现 `probe.started → probe.authorized → extension.invalid_request`，当前检查并不能定位参数在哪一步失效；不能当成“系统一定丢 Want”。华为明确不支持在模拟器上验证 VPN，现已补测离线配置、独立进程通信及启动无回应。详见[历史证据与边界](../README.md)。

## R1 · 让“连接”和“检查”成为两件事

**R1 实装与设计的差异**：实验包使用[自管 NDK 套接字](../native/control_socket.cpp)（`AF_UNIX / SOCK_SEQPACKET`），不使用 ArkTS LocalSocket 或通用核心监听器。[控制协议](../entry/src/main/ets/service/ControlProtocol.ets)每个扩展实例仅允许一次 `Start`，固定内置版本（R1 为 `local-v1`，R4-1 为 `local-v2`，R4-2 为 `local-v3`，R4-3 为 `local-v4`，R4-5 为 `local-v5`），不接收外部配置、路径或版本选择。UI 通过定时全量快照重连；[第二个核心会话](../entry/src/main/ets/extension/ServiceClient.ets)在持有期间监听引擎状态。模拟器验证了普通应用父子进程交换；MatePad 实机另验证了 UI 与 VPN 扩展通信。错过终态的已绑定控制器可在确认端点和锁已释放后核对私有清理回执，不凭失联推断成功。

以下为原设计和验收条件，文件路径相对 `ohos/entry/src/main/ets/`。完整产品的多轮启动与增量状态不等同于本版实验入口。

1. 新增 `service/TunnelCoordinator.ets`、`service/TunnelSnapshot.ets`，在 `extension/CoreVpnExtensionAbility.ets` 持有进程级核心管理器和单一在役运行实例。`pages/Index.ets`、`pages/ProbeView.ets` 仅发意图、显示快照。用户未接受当前声明、未点启动，不能申请 VPN；诊断与服务互斥，忙时明确拒绝另一模式。
2. 把 `diagnostic/ProbeChannel.ets` 的同包过滤、随机挑战等提取为**低频控制**参考，不把配置、路径、节点、令牌塞入 Want 或广播。服务首版仅处理 `Start(revision)`、`Stop`、`Attach(lastSeen)`、`GetSnapshot`；扩展将不透明 revision 映射至已确认的私有文件，拒绝任意路径和任意 RPC 名。未认证、旧进程、错代际、重复挑战均拒绝；回包丢失先查询，不重放启动。
3. `native/session.cpp` 旁另做可多路收发的有界 N-API 桥和类型声明，扩展内 `extension/ServiceClient.ets` 负责握手、超时、快照和流。先以假核心验证“通知先于回复、乱序、同一 ID 的多批、取消后的尾包、队列满、断开重建”，再接真实库。现有诊断使用原会话，避免同时改两条路径。
4. 从 `extension/EngineCheck.ets` 与 `extension/SystemTunnel.ets` 分离资源获取/释放，而非复制探针为服务。先只用生成的本机测试配置，延用本包与 /32，按需重复建立独立本机对端。短阶段超时、用户停止和持有上限三套时钟分离，建议首版 60 秒自动止损，可随时停止。看门狗触发也走同一清理路径。

### 意图、状态与资源契约

| 情形 | 唯一所有者必须做的事 |
| --- | --- |
| `idle → authorizing → preparing → attaching → running` | UI 只发最新意图；启动票据、运行代际 `generation`、快照 `seq` 分开。扩展每次重建换实例标识，UI 不把不同实例的 seq 直接比较。系统授权点击不等于已连接，需核心状态和路由同时成立。 |
| `Stop` 抢在任何 `await` 前后 | 立即更新期望状态并使旧代失效；旧任务若刚拿到 FD、VPN ID 或会话，仍归旧代清理，不能写新状态。物理清理串行、不与新代重叠。 |
| `Start A → Stop → Start B`、重复 Start 或诊断并发 | 同一意图幂等；只保留 B。旧资源清干净前不得创建 B，尤其不能让旧代 `tun.stop`/`engine.stop` 误停 B。 |
| `running → stopping → idle / cleanupUnknown` | 停止按账本逆序且每项最多释放一次；任何一层未确认都标未知，禁止自动重启，先重新获取系统状态。不要凭 5 秒到期显示“已停止”。 |
| UI 脱离、同进程页面重建、跨进程重连 | 脱离只退订；Attach 返回全量快照，再接增量。扩展已失联显示未知/已断开，不能直接新建第二份。**调用方进程死亡另测**，系统可能已经停 VPN。 |
| 核心构造失败、服务进程被回收或授权撤销 | 不在同进程重新构造，不凭磁盘 `running` 标记恢复；下一次由明确操作重新核对系统/扩展状态。`onDestroy` 只作兜底，不是清理成功凭据。 |

建议快照只含 `{instance, generation, seq, phase, revision, scope, errorCode, counters}`，配置和代理名另外在受保护通道取。上游 [Android 状态机](../../android/app/src/main/kotlin/com/follow/clash/ServiceStateMachine.kt)与[测试](../../android/tests/app/ServiceStateMachineTest.kt)可借用交错场景，不能照移 JNI、Service 或 Flutter Widget 的生命周期。

### Concord 使用顺序

- 按[嵌入契约](../../concord/.agents/embedding.md)和 [OHOS ABI](../../concord/bins/ohos/src/abi.rs)，`concord_start` 每进程只构造一次，后续调用只反映运行状态；在任何可能出站的工作前注册 `concord_set_platform_host`。打开会话做 `core.hello`，核 `protocol=1`、`os=ohos`、`privileged=false`、`tun.inherited`、`host.protect` 以及所需方法；不符则停止。`core.init({home})` 固定私有服务目录，诊断用隔离目录；[串行切换 home](../../concord/crates/engine/src/engine/lifecycle.rs)不允许两个用途并发。切换目录不会切换正在生效的配置；在新目录的 `config.apply` 或 `replay` 生效并核实前，禁止选节点或打补丁，否则更改仍可能写回原目录。
- 订阅状态并验证配置后 `engine.start`。这一步不是系统 VPN 建立；再 `generateVpnId → create → F_DUPFD_CLOEXEC → concord_adopt_fd → tun.start → 核心状态 + 路由检查`。系统持有原 FD，只把副本交给核心，`adopt` 返回 0 也不再手关副本。非零句柄被 [inherited 入口](../../concord/crates/api/src/control/tun.rs)领取即消费，失败不得重试同一句柄。
- 退出按实际取得的资源执行 `tun.stop`（含未领取的句柄）→ `engine.stop` → `destroy(本代 vpnId)` → 核实路由恢复 → 解注册平台、排空回调/关闭会话。每步失败要继续尝试其余清理并保留失败状态；以旧连接自己的资源标识处理迟到的完成，不能无参销毁其他连接。UI 退订不执行这条链。
- 跨进程主选**窄接口**，[ArkTS LocalSocket 方案](network-and-references.md)作为备选；`concord_listen` 仅作备选研究。其 0600 Unix 套接字由扩展监听、UI 主动连接，与桌面相反；每隧道新随机 128 位令牌，32 位小写十六进制，安全交付，不能放广播/命令行。`concord_listen_stop` 成功结束后同进程重开返回 -7，且完整 RPC 可绕过服务仲裁。没有验证沙箱互通、进程复用和访问控制前，不以该接口为产品入口。见[监听器](../../concord/crates/ffi/src/listen.rs)。

**建议验收**：主机替身逐个注入资源获取失败，跑 100 组快速交错，资源计数回零；仅在获准使用的支持 VPN 的设备及相应实验构建上再做 10 轮启停、持有期间重复收发至少 3 次、2 次页面重建、1 次超时自动回收。首次允许/拒绝/取消/超时、已授权、撤权、调用进程退出、服务退出分行记录，不能触发的情形保留未测。若重连或释放不可靠，仅保留原探针，不开放持有入口。

## R2 · 先把一份坏订阅变成可恢复的失败

**已实现的离线部分**：[系统选择器](../entry/src/main/ets/profile/ProfileImport.ets) → [后台桥](../native/profile_bridge.cpp) → [受限 YAML 事件检查](../profile/src/inspect.rs) → [系统关键资产与加密文件](../profile/src/vault.rs) → [配置库](../profile/src/catalog.rs) → [切换与逐份恢复](../entry/src/main/ets/pages/ProfileView.ets)。用户另点「离线检查」时，对当前修订执行[受限派生](../profile/src/candidate.rs)，不启动第二份引擎。修订号标识全库快照，切换不启用配置，检查成功不等于应用成功。实验包已用合成草稿验证跨进程交付、不可变候选与核心事务；个人草稿应用、拆分源与远程更新仍待实现。

### 与原版的映射

| 上游行为与代码 | OHOS 受限实现建议 |
| --- | --- |
| [Profile](../../lib/models/profile.dart)、[导入与更新](../../lib/providers/actions/profiles.dart)、[路径](../../lib/common/path.dart)、[元数据](../../lib/database/profiles.dart) | 普通源私有 `profiles/<id>.yaml`、元信息、`selectedMap` 和 `currentProfileId` 分开；OHOS 用逻辑 ID 与修订索引，不共享移动端的原生文件绝对路径。自定义拆分源另列兼容项。 |
| [配置状态](../../lib/providers/state/profile.dart)、[组装](../../lib/providers/actions/setup_profile.dart)、[配方](../../lib/common/recipe.dart)、[应用](../../lib/providers/actions/setup_apply.dart) | 先使“受限派生文件”的校验与应用指向同一个不可变文件；以后需要覆写再引入同一份 `compose` 配方。不是把任意下载文件直接 `whole` 应用。 |
| [调用层](../../lib/core/api/rpc_core_api.dart)、[核心管理](../../lib/manager/core_manager.dart) | ArkTS 适配层只公开检查、预览、提交、撤销等业务操作。每次变更标记候选 revision 和期望旧 revision，旧下载不能覆盖用户新选择。 |

### 事务与兼容边界

**先处理“离线导入为何需要 VPN 授权”的矛盾。** 文件选择、限长、格式识别和受限派生应能在 UI 侧调用无网络、无引擎的解析库或主机测试工具完成，不为查看文件拉起 VPN 扩展。没有活动会话时，保存为“待核心验证”，不显示“已生效”。由用户明确启动后，扩展才做核心级检查、提交与选路；若两个沙箱不可共读，就经已经过鉴权的私有通道按限额分块交付候选，扩展重新校验并写自己的 home。未确认数据保护边界之前只运行隔离的合成样例，不在 UI 中开第二个核心。

1. `profile/ProfileStore.ets` 只处理请求和摘要。Rust 负责 `filesDir/profiles` 中的加密草稿与单步恢复。未来的只读候选、可用版本指针和服务 `home` 须独立管理，路径只用受控相对名。导入源只读；[导出原件](profile-storage.md#明文另存)须确认风险并在系统面板新建文件。两者都不保留 URI。当前限 UTF-8、≤2 MiB；未来下载解压后仍须限长。地址交由系统安全存储，禁止回显完整 URL、节点密码、请求头、错误正文和 YAML。具体目录与下载策略见[系统调研](network-and-references.md)。
2. `profile/ProfileImport.ets` 明确分流。完整 YAML 用 [配置解析](../../concord/crates/config/src/raw.rs)检查；有会话时的 [`profile.inspect({profile:{path}})`](../../concord/crates/config/src/base.rs) 是摘要，不是完整 AST 或安全审计，节点、组和规则等大字段可为 null，摘要亦可能敏感。仅在明确识别为分享 URI/其 base64 列表时用 [`convert.subscription({profile:{path}})`](../../concord/crates/config/src/share_link/decode.rs)，不得把格式损坏的 YAML 降级猜成分享链接。
3. `profile.preview({compose:{source:{path,inbounds:false,system:false},'host-effects':false},sections,document:false})` 不指定脚本，**只用于已作安全筛选的候选**。见 [compose 顺序](../../concord/crates/engine/src/compose.rs)、[投影](../../concord/crates/config/src/compose/project.rs)和[限制](../../concord/crates/config/src/compose/restrict.rs)：原文→脚本→限制→providers→patch→宿主效果。可投影 general/dns/tun/sniffer/ntp/geox-url/profile 等，节点摘要主要是 name/type；`inbounds:false` 和 `system:false` 不是全字段白名单，不能单靠这两个开关阻止所有监听或副作用。
4. **已实现：白名单重建。** [离线派生器](../profile/src/candidate.rs)只接受单个 VMess/TCP/TLS 节点和至多一个只引用该节点的手动选择组。原组和规则不进入输出。仅生成普通选择组时，Concord 会补出含 `DIRECT` 的 `GLOBAL`，因此改为显式声明只含 `TEST-NODE` 的 `GLOBAL`，空组回退 `REJECT`，关闭 UDP。只保留一个测试目的地址并最终拒绝，不开放 LAN、普通入站、provider 或隐式 GEO 下载。未知字段和不支持的安全选项一律拒绝，不降级 TLS。详见[输入约束](../README.md#离线检查会做什么)。
5. **已实现：复用上游 Rust 配置库。** `ohos/profile` 用独立锁和路径依赖静态链接 `concord-config`。[`parse_document`](../../concord/crates/config/src/yaml.rs) 可能将分行规则放在 `ParsedDocument.rules`，行内数组则在 `root.rules`；分别核对原规则计数，不把 `root` 当作完整原文。用 `write_map` 输出固定结构，`parse_document_plain` 回读比对，再用 `parse_proxy` 验证传输、TLS、端点和未识别字段。这些是 Rust 接口，不是 OHOS C ABI。双架构[体积实验](../README.md#为什么只把节点解析链接进运行路径)支持把完整 `load_str` 留在主机回归：比节点解析多约 3 MiB，也不能替代扩展内的 `config.validate`。
6. **已实现：实验包内置样例。** [扩展事务](../entry/src/main/ets/extension/ApplyTransaction.ets)通过[共享检查](../entry/src/main/ets/extension/Configuration.ets)串行 `config.validate({profile:{path}})` → `config.apply({source:{whole:{path}}})`，要求无问题、无警告、回执摘要一致；复核 `config.general`、`rule.list`、`engine.state` 及 `proxy.groups`。后续配方路线须保证 `source.compose.compose` 与预览/校验同源。`fellBack` 正常只允许省略或 `false`；`error.data.fellBack` 或 `config.general.fellBack` 为真可能已经装入空拒绝配置，不能仅弹失败后继续显示旧配置运行。已知失败时尝试恢复，超时失联后不得在同一进程重叠应用。
7. **已实现：样例回退。** [独立记录](../profile/src/journal.rs)先写 `pending`，复验通过才更新 `good`。实验故意不提交已应用的 B，须恢复并再次核实 A；丢失回执后重开先恢复 A。
8. **已实现：合成草稿交付。** [独立实验目录](../profile/src/handoff.rs)只使用内置样例，磁盘格式与加密草稿分离。MatePad 竖屏实测旧 EL2 布局 3 轮、EL4 布局 6 轮，确认页面写入、扩展按本次请求和修订持锁读取、页面停扩展后复核。主机双进程验证锁冲突和未关闭事务即退出，另测换稿、删除重建和回执迟到。不能假设数据库、文件与核心一次提交。
9. **已实现：离线草稿保护。** 系统关键资产保存当前修订及密钥，文件只留密文。删除最后一份时用不含密钥的空记录取代旧记录。已用合成数据复测重开、篡改、恢复和删除后放回旧文件。
10. **已实现：实验目录分离。** 合成样例在 EL4 中分开交付稿、确认记录和核心 `accepted` 副本。仅新进程持锁后重建实验核心目录，丢失 B 回执不影响恢复 A。**下一步**按[副本清单与验收条件](profile-storage.md)补验真机扩展丢回执后的恢复、带密码锁屏、备份与持久副本处理。
11. 可选 `profile/NodeCheck.ets`：逐 FD 保护和受控测试环境通过后才用 `delay.test({proxy,url,expected:'204',timeout})`，单位毫秒。记录正值（毫秒）、`-1`（超时）、`-2`（失败）与取消/异常的不同状态，不把失败计为 0 ms。仅证明该节点对该 URL 的请求，不能证明系统 TUN；[原版默认目标](../../lib/common/constant.dart)不是自动获准访问的测试端。

**建议验收**：合成正常 YAML（含节点/组/规则）、URI 列表、坏 YAML、空、超限、重名、危险字段、错误类型、错误回退、应用后崩溃、旧订阅迟到、旧版也损坏、从诊断目录切回服务目录时抢先选节点等场景逐一验证；每例对照磁盘指针、实际配置、页面三方。未完成安全提取时只导入/预览，不激活；未完成保护时只测本地文件和假下载器。测试不使用真实订阅、真实口令或个人目录。

## R3 · 证明是代理出站，而不是仅仅“能联网”

1. **已接入限时实验**：[原生保护队列](../native/service_socket_guard.cpp)和[平台宿主](../entry/src/main/ets/extension/PlatformHost.ets)为每次保护单独持有 FD 副本、截止时间和本代回执。首批 32 个 UDP 选路和后续串行 TCP 回显已在 [MatePad 复测](../README.md#r3-限时服务的套接字保护)。回环源绑定和单次放行仍局限于本机探针，不能当作通用出站。详见[平台回调、网络与复盘标准](network-and-references.md)。
2. **已接入限时实验**：[默认网络监听](../entry/src/main/ets/extension/NetworkMonitor.ets)获取非 VPN 默认网络和物理 DNS，合并事件并弃用过期结果。普通包与实验包分别校验权限和实际打包内容。[MatePad](../README.md#r3-默认网络监听)已验证稳定网络下上报与注销。`network.update` 接受请求不等于已生效；断网、空 DNS、恢复要看实际解析。先固定 IP 受控端点并保留正确 TLS 主机名，不依赖任意第三方解析服务。
3. **已接入限时实验**：[逐次连接核对](../entry/src/main/ets/extension/ConnectionProof.ets)将原生客户端源端口、TUN 统计、核心开闭记录、命中规则、代理链和双向末值对应起来；[MatePad 4 轮共 22 次通过](../README.md#r3-本机规则命中验证)。仍使用绑定测试接口的发起端和不转发的回环代理。以下两项为尚未完成的远端验收。
4. `extension/ScopedTunnel.ets` 仍限本包，仅路由实验者掌握的一个目标 IPv4 /32；代理服务器与目标不同。客户端测试发起端**不保护、不绑物理网、不手设 HTTP 代理**，由系统进入 TUN；核心拨号才保护。代理出站和最终拒绝之外无兜底。`192.0.2.2` 是本机实验地址，不能拿来当公网目标。
5. 每次请求使用无敏感随机关联号。采集本包源选路、TUN 统计前后差、实际命中/节点、受控中继与 HTTPS 服务关联记录、证书校验结果；停止后检查原路径与基线。不要记录个人流量体、订阅和节点身份。不同设备或网络的出口 IP 可能相同，单独比公共 IP 不足以判定路径。

| 试验条件 | 通过证据 | 失败时 |
| --- | --- | --- |
| 无隧道受控直连基线 / 正常代理 | 前者不经过实验中继；后者 TUN 收包、中继和终点同一关联号，收到预期响应 | 任一证据缺失记未证实 |
| 目的规则拒绝 / 保护失败 / 节点不可用 | 请求失败，无关联终点命中，不悄悄切直连 | 立即停测、恢复原路由 |
| 断网、恢复、物理网切换、DNS 更换 | 旧回调无效，查询实走新上游，连接恢复或明确失败 | 停止服务，保留诊断，不承诺自动恢复 |
| 主动停止、取消中停止、系统撤销 | 本代资源归零，恢复基线；旧任务不能复活 | `cleanupUnknown`，不再启动 |

**后续验收**：在真实网络切换及多路拨号下继续核对 FD 与回调收支。具备相应能力且获准的实验环境再做 10 组正反对照、3 组断网恢复。模拟器不支持 VPN，只跑离线和组件测试；已做的真机验证不涉及真实订阅。无法验证就维持 R1 本机或 R2 离线能力。

## R4 · 最小原生客户端与上游演练

**R4-1 已验证**：独立回环节点 A、B 在同一 VPN 和引擎内交替切换，组快照、选择回执、事件增量与实际连接均须一致。**R4-2 已验证**：实验组的原生手选、自动轮换、重复点选、离页重连和到期清理。主机另验丢回执、并发合并、迟到结果及终态保护。**R4-3 已验证**：[代理流量摘要](../README.md#r4-代理流量与前后台回归)与手选、切页、退后台、停止及到期的组合。**R4-4 已验证**：普通包首页与配置页共用本地选择，两页都能切换和恢复选中项，独立诊断不启用当前草稿。**R4-5 已验证**：实验组的 `delay.test` 与本机 204 应答、流量和节点切换联测。未验复杂组、批量或公网测速、真实节点或真实代理组选择持久化。

**R4-6 已验证**：普通包可按当前草稿浏览[离线节点、策略组和静态成员](../README.md#r4-离线节点与策略组)。三端模拟器覆盖分页、返回、自由窗口重排和配置替换恢复。文件中的编号只在当前修订内有效，不是运行中代理的身份。下一步将核心快照与草稿视图区分开，实测重连、切换和取消；动态提供者、真实组选择与持久化、批量测速仍未对齐。

- 按[首页](../../lib/views/dashboard/dashboard.dart)、[导航](../../lib/providers/state/navigation.dart)扩展 `pages/Dashboard.ets`、`pages/ProfileView.ets`，从离线列表扩展到运行中的代理页。设计授权中、运行、停止中、未知、回退、离线的交互，提供受限服务时常显“仅本应用 · 单目标测试”，不展示虚假全局模式开关；诊断保留独立入口。用中英文、深浅色、大字体、横竖屏、键盘与返回行为验收。
- 复用 R1 的 Facade 与快照。对照[流同步](../../lib/core/state_sync.dart)、[代理动作](../../lib/providers/actions/proxies.dart)与[核心选择持久化](../../concord/crates/engine/src/engine/proxies.rs)。`proxy.watch` 首快照加增量；序列缺口、换配置、重连先全量重建。`proxy.select({group,proxy})` 的空值是清 pin，结合 `changed` 和 `seq` 确认，失败恢复权威快照；不要让 UI 和核心相互覆盖选择。先用两份受控叶节点和一个手选组验证，复杂 provider 另开范围。
- 按测试 URL 与实际叶节点去重，单次 `delay.test`，批量才用 `delay.run`，限制并发，旧代结果不覆盖新组。保留 `traffic.watch` 的本代基线与可见窗口内差分，检查更大流量下的单位和溢出。日志、连接明细不进入高频广播；没有受保护数据通道前只显示低频摘要，禁用敏感入口。
- 同时交付 [共享前端验收记录](flutter-migration.md)和[上游更新演练记录](upstream-sync.md)。版本变更后跑同一套配置与选择金样。若共享前端回归失败，阻止升级，独立的原生诊断包仍可验证服务。

**建议验收**：至少 2 种宽度 × 2 种语言 × 2 种色彩模式，叠加大字体和软键盘；20 次快速换组/选择/测速取消后最终 UI、核心和磁盘选择一致。模拟器能覆盖流程，不作为真机帧率或功耗证据。一次上游旧版→目标版演练必须留下指针、行为差异、失败回退和未测项。

## 四轮之后才考虑

全设备默认路由、分应用名单、IPv6/双栈、UDP/QUIC、DNS 劫持与防泄漏、切网下长连接、完整规则和 provider、覆写脚本、GEO、扫码/深链、备份迁移、系统后台行为、商店与许可证，分别设门槛。未经验证的能力在 UI 中隐藏或明确标注范围；不能把一项本机回显升级为“日常可用 VPN”。
