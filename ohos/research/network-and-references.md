# 鸿蒙系统边界、数据路径和开源实现对照

[四轮路线](roadmap.md) · [Flutter](flutter-migration.md) · [上游同步](upstream-sync.md) · [构建与既有实测](../README.md)

核对日期 2026-12-26。本文区分 **SDK 声明**（能调用什么）、**上游源码**（这版怎么做）、**历史记录**（已观察到什么）和 **建议**（仍需验证）。OpenHarmony 源码与第三方仓库不能替代目标商业系统、具体用户类型、权限和上架要求的验证。

## 1. 版本和查证入口

当前 [build-profile.json5](../build-profile.json5) 的 compatible/target 都是 `26.0.1`，命令行工具包 `26.0.1.450`，包内 `sdk/default/openharmony/ets/oh-uni-package.json` 的 ETS SDK 是 `26.0.1.130 Release`。API 首次出现的版本不等于本工程的最低运行版本。下表行号相对该 SDK，换包后应按符号复查。

```powershell
$sdk = Join-Path $env:HARMONY_CLI_HOME 'sdk/default/openharmony'
$api = Join-Path $sdk 'ets/api'
Get-Content "$sdk/ets/oh-uni-package.json"
Select-String -Path "$api/@ohos.net.vpnExtension.d.ts" -Pattern 'startVpnExtensionAbility|VpnObserver|generateVpnId|protect|destroy|trustedApplications|blockedApplications'
Select-String -Path "$api/@ohos.net.connection.d.ts" -Pattern 'getDefaultNet|getConnectionProperties|netLost|netConnectionPropertiesChange'
Select-String -Path "$sdk/native/sysroot/usr/include/network/netmanager/net_connection.h" -Pattern 'OH_NetConn_GetDefaultNet|OH_NetConn_BindSocket'
```

交叉核查：[VPN 开发指南](https://github.com/openharmony/docs/blob/f41b9345badd47c7ab0c263344cd7f4b5a549afb/zh-cn/application-dev/network/net-vpnExtension.md) · [vpnExtension 接口](https://github.com/openharmony/docs/blob/f41b9345badd47c7ab0c263344cd7f4b5a549afb/zh-cn/application-dev/reference/apis-network-kit/js-apis-net-vpnExtension.md) · [connection 接口](https://github.com/openharmony/docs/blob/f41b9345badd47c7ab0c263344cd7f4b5a549afb/zh-cn/application-dev/reference/apis-network-kit/js-apis-net-connection.md) · [系统开源客户端](https://github.com/openharmony/communication_netmanager_ext/blob/f50aa80af15c13982add1279ea2dc891b8094aad/frameworks/native/netvpnclient/src/networkvpn_client.cpp#L207-L330)。指南、开源实现和本地 SDK 并非同一发布物，冲突处按保守能力设计，再做目标版本实验。

## 2. VPN 能力与限制清单

**2026-12-27 补验**：华为 [Network Kit 简介](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/net-mgmt-overview)（工具链文档 `net-mgmt-overview.md`）明确「模拟器不支持VPN功能。」平板 API 26 镜像中，系统能力判断通过，实际启动时系统报告授权组件 `com.huawei.hmos.vpndialog` 不存在、`connectAbility failed 2097152`，启动 Promise 在观察期内未完成，未出现授权框或扩展进程。此错误是系统日志观察值，不是应用收到了相同错误码。普通 x86_64 包只开放离线配置。独立进程通信和核心回显可在应用沙箱验证，不能替代系统隧道验证。

华为 [VPN 扩展开发指南](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/net-vpnextension)（`net-vpnextension.md`）将调用 `startVpnExtensionAbility` 的应用进程退出、VPN 服务进程销毁都列为系统停止条件。页面重新挂载与进程重启必须分开测试；私有通道重连不提供进程保活保证。

下表 `vpnExt` 为 `@ohos.net.vpnExtension.d.ts`。普通包[清单](../entry/src/main/module.json5)只声明 `ohos.permission.INTERNET`，实验包在[构建时](../entry/hvigorfile.ts)另加 `ohos.permission.GET_NETWORK_INFO`，导出入口 `EntryAbility`，VPN 扩展 `type: vpn`、`exported: false`。不要把内置 VPN 的 `@ohos.net.vpn`、系统级 `MANAGE_VPN` 与第三方扩展混用。

| 声明依据 | 已核对的约束 | 对 FlClash 的影响 |
| --- | --- | --- |
| `vpnExt:23–53` | 第三方只得到虚拟网卡与路由能力；隧道、协议、收发由应用实现。扩展不得引用联系人、定位、音频、摄像头、通话、SIM、短信相关模块，否则可能异常退出。 | Concord 负责数据面；扫码、选择文件等只放 UI。扩展不初始化 Flutter、全局插件注册表或引入这些 Kit 的共享模块，要查传递依赖。 |
| `vpnExt:75–126`，`@ohos.app.ability.VpnExtensionAbility.d.ts:31–61` | API 11 Stage `startVpnExtensionAbility` / `stopVpnExtensionAbility`，扩展 context 创建连接。API 22 起首次启动可传 Want parameters。生命周期声明有 `onCreate`、`onDestroy`，无通用 `onConnect`。 | 不按 Android Binder 假设建通道。首次与已授权都等扩展有效握手，区分启动调用失败、未就绪、参数缺失和校验失败。 |
| `vpnExt:128–180` | `VpnObserver` 自 26.0.0；只在用户点击本 VPN 的授权对话框时通知；重复注册仅最后一个生效。 | 由单一所有者订阅并注销。没有回调不代表失败，回调允许不代表隧道运行。不要当撤权/断线监听器。 |
| `vpnExt:189–228,258–267` | `create(config)` 返虚拟网卡 FD；API 20 起 `generateVpnId` 与 `destroy(id)`；多 VPN 能力注明仅 IPv4。 | 每次生成并核对本代 ID，只销毁自己创建的连接。指南的单 VPN 警告与 ID 接口的多 VPN 能力不是通用共存承诺。即使当前无其他 VPN，也不盲调无参销毁。 |
| `vpnExt:230–276` | API 11 `protect(socketFd)` 单个 socket；API 22 `protectProcessNet()` 作用于进程。 | 本包既是受测客户端又有核心出站，只允许核心出站获得保护。不能用进程保护掩盖测试端绕过 TUN；进程保护对既有 FD 的时序需独立验证。 |
| `vpnExt:284–365` | `addresses` 必填；MTU 576–1500；IPv4 默认开、IPv6 默认关，打开的族需配相应地址；默认非阻塞。 | 系统配置和 `tun.start` 用同一份计划；首轮单栈 IPv4、非阻塞、MTU 1400。IPv6 未覆盖不能称“无泄漏”。 |
| `vpnExt:293–309,366–389` | API 23 起最多 2,000 地址、10,000 路由，`trustedApplications` / `blockedApplications` 各最多 256 个包名且互斥。 | 先检查容量再提交，超限明确拒绝，不能静默截断。应用分流是系统作用域，域名和复杂规则留给核心，不把规则逐条膨胀为系统路由。 |
| `@ohos.net.connection.d.ts:64–89,124–152,251–270,620–636,1475–1602,1670,1808,2099,2249` | `getDefaultNet` 返回非 VPN 默认网络，`netId=0` 表示无网；取默认网络、读网络属性与注册监听均要核对 `GET_NETWORK_INFO`，`dnses` 可能为空。 | 仅限时实验注册默认网络监听。普通包不编入监听实现，检查清单和 ABC 两处。 |
| `native/sysroot/usr/include/network/netmanager/net_connection.h:76,279` | `OH_NetConn_GetDefaultNet` 需 `GET_NETWORK_INFO`；`OH_NetConn_BindSocket` 自 API 12 提供指定网络绑定。 | 作为实现对照。指定物理网络与 VPN 豁免是不同契约，未证明等价前不作为 `protect` 失败的降级。 |

**调用方存活是产品约束。** [指南的退出说明](https://github.com/openharmony/docs/blob/f41b9345badd47c7ab0c263344cd7f4b5a549afb/zh-cn/application-dev/network/net-vpnExtension.md#L270-L275)列出调用进程退出、VPN 服务进程销毁等停止条件。页面重建、应用切后台、调用进程死亡、扩展死亡是四种事件。分别观察 UI、系统路由和扩展，不将主动退订推导为后台常驻，也不因 `onDestroy` 没出现就断言仍在运行。

### 失败分类与可观测性

| 接口/错误 | 页面应表达什么 | 不应该做什么 |
| --- | --- | --- |
| 启动 16000001 / 16000002、16000011、16200001 | 入口/类型、上下文或调用者失效；提示重开界面或检查构建 | 全部显示为用户拒绝授权 |
| 授权结果 `false` 与等待超时 | 区分明确拒绝、未完成、扩展未就绪；迟到事件按代际处理 | 自动循环弹窗 |
| `create` 2203001 / 2203002 | 用户类型不允许 / VPN 已存在；先核实冲突 | 擅自停止其他 VPN 或切成全局 |
| 2200001、2200002 / 2200003 | 参数无效、系统服务连接失败 / 内部错误 | 无限重试、谎报已连接 |
| `protect` 2203004、超时或异常 | FD 无效或保护未确认；当前拨号失败 | 直接放行或复用过期 FD 号 |
| 按 ID 的 API 19900001 / 19900002 | ID 参数或系统内部错误；销毁失败标清理未确认 | 把 UI 计时结束当作系统回收 |

首次授权分段记录建议只含 `stage`、是否有参数、类型是否匹配、长度是否通过、相对耗时、分支和数值错误码；不要记录 Want 值、完整请求 ID、签名或用户信息。当前 [CoreVpnExtensionAbility](../entry/src/main/ets/extension/CoreVpnExtensionAbility.ets) 的 request 类型和长度 36 检查不能独自确定根因。`commonEvent/commonEventData.d.ts:47` 的发布方包名可能为空，`commonEvent/commonEventSubscribeInfo.d.ts:103` 可限制发布方；[现有探针](../entry/src/main/ets/diagnostic/ProbeChannel.ets)在订阅时约束发布方，允许回调包名空值、拒绝明确不匹配，并核对请求与挑战。不能因回调字段为空就断言跨包，也不能仅凭空值允许敏感操作。服务要保留身份限制、随机挑战、代际和超时。公共事件只运低频无秘密状态，不作密钥交付或大数据总线。

## 3. 三条路径必须分开核验

```text
控制：ArkUI / 可选 Flutter UI → ArkTS 窄接口 → 扩展中的仲裁器 → N-API 会话 → Concord
流量：本包未保护的测试请求 → 系统 /32 路由 → TUN 原 FD 的副本 → Concord 规则
                                                 → 受保护的新 socket → 受控节点 → TLS 目标
网络：非 VPN 默认网络 → 物理 DNS / 接口变更 → network.update → 核心解析器
```

**历史探针另有特殊性**：[本机代理探针](../native/proxy_probe.cpp)通过 `SO_BINDTODEVICE`、读回以及源地址绑定强制检查测试路径，失败不降级；[系统隧道](../entry/src/main/ets/extension/SystemTunnel.ets)对比 `core.stats`，要求 `rxPackets` 上升、`tcpAccepted` 增一、丢包计数不增加且错误符合预期。此前接收累计丢包可能在测试前已非零，故看差量。该证据不能自动外推到未绑接口的应用流量。R3 需要普通未保护测试端、受控中继与终点的关联证据。

### R1 最先要消除的不确定性：UI 和扩展之间怎么传命令

下表是调研时的三个候选方案。R1 选择宿主自管的私有通道，用 [NDK `SOCK_SEQPACKET`](../native/control_socket.cpp) 明确控制文件权限、对端 UID、锁和关闭顺序。模拟器已验证应用沙箱内的父子进程通信，不代表 VPN 扩展可用，见[工程验证记录](../README.md)。通道未验证时，不要把敏感数据退回公共事件。

| 方案 | 已有依据 | 先做哪个小实验，何时停用 |
| --- | --- | --- |
| 同包 CommonEvent | 现有探针已经跑通一次挑战与回复 | 仅作为启动就绪与低频状态提示。重复、乱序、迟到、丢失都不会改变所有权；无可靠重连能力则只保留短检查。 |
| **宿主自有的私有 LocalSocket 门面** | `@ohos.net.socket.d.ts:126–142,428–462,1150–1217,1415–1450,1543–1561,1572–1670`：API 11 起有客户端和服务器；监听关闭自 API 20，连接端取 FD 自 API 23 | 调研时的首选。扩展是服务端，UI 仅能发白名单业务命令。先实测两进程是否能到达同一私有文件、身份可核验、服务重复启停不留旧监听；不能证明则阻断持久模式。 |
| Concord 原生 `concord_listen` | [实现](../../concord/crates/ffi/src/listen.rs)提供带鉴权的多会话传输，但终止后同进程不可再监听 | 仅用于独立协议对照。它暴露完整核心方法，不能直接替代业务授权和启停仲裁。若要接入，要先解决终态、权限收窄和令牌轮换。 |

**ArkTS LocalSocket 可行性试验（备选，未执行）**：

1. 在 UI 和扩展分别从 Context 取得 `filesDir`，用最短独立相对文件名。不要只比对显示的路径字符串；由扩展创建临时空数据端点并用 UI 实际连接。NDK `sys/un.h:19` 的 `sun_path[108]` 应按 UTF-8 字节数计入结尾 NUL，过长直接失败。先确认双方沙箱、目录访问和文件模式符合预期，不写公共路径、不回退开放 TCP 端口。
2. 扩展先订阅 `connect` 与 `error`，再 `listen({address:path})`。客户端 `connect({address:{address:path},timeout:5000})` 显式限时；SDK 默认 0，不能把它当 5 秒。SDK 未在这里承诺自动设置 0600 或验证调用者，需独立核对权限与身份。NDK `sys/socket.h` 虽有 `SO_PEERCRED`/`ucred` 声明，不证明沙箱允许或两进程 UID 一定相同；不得直接操作 Kit 所管理的 FD。若需要原生对端凭据，另用自管原生 socket 做最小验证，不把 SDK 返回的 FD 转移所有权。
3. 先定义版本化、有长度上限的帧和定长头，校验分片、粘包、未知版本、超长、重复 requestId、队列满、旧连接迟到。首个业务操作为 `Attach` 取全快照；不能把调用同一个路径当作鉴权。验证私有权限与可信身份后再启用写命令，不发送任意 RPC/任意文件名。低频通知只负责提示刷新，不单独授权。
4. 关闭时先禁新操作、关闭监听，再逐条 `LocalSocketConnection.close()` 并注销事件，SDK 明确关闭 server 不会关闭既有连接。不能见路径占用就删除旧端点，先排除仍活跃的所有者。验收覆盖同进程第二轮、进程重建、连接中断和双 UI 竞争；若目标系统不支持，保持诊断模式，先解决受保护通道。

### 平台回调、所有权和并发

- [OHOS 平台](../../concord/bins/ohos/src/platform.rs)：未注册 host 时拒绝；**已注册但 `protect=null` 会被视为已保护**，仅在系统确实排除了本包时才可能使用。这与当前仅信任本包的实验相反。核心可从任意线程同步调用，并且不能打断等待。`release` 要等最后一个核心引用释放，不能在 ArkTS 停止时直接释放 context。
- 每次保护必须先取独立的 `dup`，以一个请求对象持有到系统异步调用收尾。工作线程等待有上限；TSFN 队列满、环境关闭、取消、保护失败、超时均回 `false`，迟到成功不复活。超时与 OS 完成分成两个状态，异步已开始就不能立即关闭副本；同时限制未完成副本总量，持续积压拒绝新请求并停机。不可阻塞负责处理 Promise 的 ArkTS 线程。
- TUN 原 FD 与保护用副本是两种所有权。前者归系统，`F_DUPFD_CLOEXEC` 的 TUN 副本交 [concord_adopt_fd](../../concord/crates/ffi/src/abi.rs) 后归核心；后者仅用于等待 `protect`，由宿主释放。测试要分别统计原 FD、被采纳句柄、保护副本、TSFN 上下文和会话，不以进程消失替代配对检查。
- OHOS `find_owner=None`、`default_interface=None`、`system_dns=Some(empty)`，不会替宿主获取进程归属或物理 DNS，也没有 Tailscale 平台集成。[宿主能力](../../concord/crates/engine/src/host.rs)采用继承 TUN，`loopback_guard` 关闭，MITM 能力非自动禁用；[OHOS Cargo 特性](../../concord/bins/ohos/Cargo.toml)包含脚本。上游存在能力不表示允许订阅启用它。按白名单限制，不能靠默认安全假设。

[限时实验实现](../native/service_socket_guard.cpp)将“已答复”“副本已释放”“核心已释放宿主”“TSFN 已终结”分开记录。清理先锁内撤销与唤醒，解锁后才调用核心解绑，允许 `release` 同步返回；注册失败且核心已同步释放时不再重复解绑。共享的[进程独占权](../native/platform_host.h)只在全部条件满足后归还。普通包只编入一次性检查，不包含这组服务方法。

分层验证：Windows 临时 Node-API 夹具用真实 TSFN、模拟核心和 FD 计数，9 组覆盖 32 路乱序回执、重复回执、满队列、超时和迟到、同一原件多副本、拒绝过滤、取消风暴、延迟释放、注册失败与批量结果。该夹具不执行系统 `protect`。鸿蒙电脑模拟器（API 26、x86_64）另用只声明 `INTERNET` 的临时组件应用直链 `network_socket.cpp`，真实 POSIX 检查通过 186 项、跳过 1 项可选检查，覆盖双栈 TCP/UDP、共享套接字状态、描述符复用、过滤与回收，不涉及 VPN。[MatePad 实测](../README.md#r3-限时服务的套接字保护)才覆盖系统保护与本机路由。

### DNS、接口与断网

| 层面 | 填什么 | 怎么验证 |
| --- | --- | --- |
| 系统 `VpnConfig.dnsAddresses` | 暴露给被代理应用的 DNS 地址；首阶段不设置 | 从应用侧读选路和受控查询结果，不把物理上游误装成隧道地址 |
| [`tun.start.dns`](../../concord/crates/engine/src/tun.rs) | 核心需要接管的 IP，映射到 53 端口 | 核实目的地址和路由确实进入 TUN；设置数组不代表所有 DNS 类型被截获 |
| [`network.update`](../../concord/crates/api/src/control/network.rs) | 非 VPN 网络的 `dnsServers` **socket 地址**，如 `192.0.2.53:53`、`[2001:db8::53]:53`（仅格式示例），以及 `interfaceChanged` | 验证请求实际到新解析器、旧链路关闭、重配后沿用新值，不能只看 RPC 成功 |

[限时实验](../entry/src/main/ets/extension/NetworkMonitor.ets)先注册无参数 `createNetConnection()` 的监听，再取快照。可用、丢失、不可用、能力和属性事件只触发重读，150 ms 合并，不用事件载荷作为新默认网。一次只做一项读取或上报，本代失效、序号改变或读取前后默认网不同就丢弃旧读数。

- [快照](../entry/src/main/ets/extension/NetworkSnapshot.ets)要求 Internet 和非 VPN 能力、非 VPN 承载及有效接口；[地址规范化](../native/dns_address.cpp)保序去重，最多 16 项，默认端口 53。只有两次确认无网或有效网络明确给出空列表才传 `[]`。异常、缺字段或任何地址不适用时整次读数未知，500 ms 后再读，不把部分结果写入核心。
- 相同网络、接口和有序 DNS 列表不重复上报。仅两次有效网络间的网络 ID 或接口变化传 `interfaceChanged:true`；初次、单独 DNS 变化、掉线和从无网恢复均为 `false`。上游在 `true` 时会关连接，`false` 也会刷新解析器，不能用重复上报代替心跳。
- 注册与首个有效回执、后续每轮变化各限 4.5 秒，RPC 限 3 秒，失败不重放。停止时立即使在途结果失效；注册迟到成功仍须注销。事件风暴、断网、换网、迟到和注销失败由[模拟 SDK 与时钟测试](../test/network-monitor.test.mjs)覆盖，不等同于真机切换。

[更新实现](../../concord/crates/engine/src/engine.rs)异步解析 `SocketAddr`，无效项会被过滤，序号保证新值优先，写入 runtime settings 并更新运行时；[重配](../../concord/crates/engine/src/engine/update.rs)沿用设置。`network.reset` 仅重置解析器连接，不是传入新 DNS 的替代。还要核对[原版配方](../../lib/common/recipe.dart)中 `system://` 的追加和覆写顺序；首版使用受控固定目标，不能把 DNS 尚未验证说成通过。

### 协议与背压

[当前 schema](../../concord/schema/api.json) 是协议 1、80 方法。`maxMessage=64 MiB`、`maxReply=1 GiB`、`maxBatchBytes=51200`、`defaultCredit=4`、`defaultBatchMs=16` 是协议边界，**不是移动端应该分配的缓冲区**。先按业务设置更小的请求、响应、并发、排队和总内存上限。大配置走私有文件而不是广播或大 JSON。对照[上游客户端的订阅逻辑](../../lib/core/api/core_client.dart)和[嵌入约定](../../concord/.agents/embedding.md)：

| 流策略 | 本项目会遇到的例子 | 宿主策略 |
| --- | --- | --- |
| `latest` | `engine.state`、`proxy.watch`、`traffic.watch` | 只看快照也要按最初请求的 `id` 发 `$/cancel`；对增量有断层则重新取全量，不拼接不同运行代。 |
| `resync` | `events.watch`、`connection.watch`、`delay.run` | 丢失同步时按各方法重取快照/重开任务，不认为少量尾包就是全部结果。 |
| `drop_oldest` | `log.watch`、`dns.watch` | 仅可见期订阅，限制环形缓冲，显示有丢弃；不能作为无遗漏审计记录。 |

**请求 `id` 与订阅 `sub` 不可互换。** 对照 [core_watch.dart](../../lib/core/api/core_watch.dart) 与 [Rust 会话](../../concord/crates/rpc/src/session.rs)：先用 `credit:0` 发起流请求，首答用 `id` 匹配并取得 `result.sub` 与可能存在的 `snapshot`。注册完分发器才发 `$/credit({sub,n})`，按 `sub` 找事件，处理后再补额度；取消则用原始 `$/cancel({id})`，即使首答解码失败也尝试取消。用故意不同的 `id` 和 `sub` 做测试，按会话代际丢弃旧事件。退订和重连显式释放；不为每次 UI 刷新新建长订阅。原诊断桥不支持这些语义。即使未来启用 UDS，也不能把所有写方法暴露给 UI 或网页。

**限时本机实验是例外。** [扩展监控流](../entry/src/main/ets/extension/ServiceClient.ets)不是页面通用订阅器。`engine.state`、`connection.watch` 和 `proxy.watch` 各用 `credit:4`，分别验证连续 `seq`，完整处理一批再给对应 `sub` 补 1，停止时按注册逆序分别按请求 `id` 取消。引擎注册期最多暂存 4 批。首个 TCP 探针前才订阅连接，要求空快照，设置 `counters:false` 跳过周期计数，但要求[关闭时的最终计数](../../concord/crates/api/src/bus.rs)。注册期或闲时出现连接、未知订阅、事件缺失、重同步、重复开闭都终止本轮，不重建订阅补证。普通一次性检查仍只用单请求桥。

[实验手选组](../entry/src/main/ets/extension/LabSelector.ets)固定两个本机叶节点。`proxy.select` 回执 `seq` 表示选择变更，不等于 `proxy.watch` 的批次 `seq`。组事件有聚合延迟，不假定回执先到；限时测试一次只允许一个变更，同时确认回执、目标组增量与新连接链路后才计数。与通用页面不同，核心事件失步时停止实验，不能靠重新取快照补证。手选固定节点时，目标未变则不重复写 `proxy.select`，但每轮重建连接并核对收发与代理链。UI 控制回执丢失不等于核心事件失步：前者只重连读取扩展快照、不重放选择，停止优先于待发选择。

[代理流量](../README.md#r4-代理流量与前后台回归)只用首答。上游[订阅入口](../../concord/crates/api/src/watch.rs)立即返回快照；`credit:0` 不投递后续批次，但仍需按请求 `id` 取消。[流量计数](../../concord/crates/tunnel/src/table.rs)的 `up/down` 使用共享采样游标并缓存，不直接用于恢复前台时的速率；`totalUp/totalDown` 也不会随 `engine.stop` 清零。只请求 `onlyProxy:true`，核验四个计数，减去本代首次回显前的基线。扩展和 UI 均用 `getUptime(STARTUP)`；失联或隐藏期间的字节只计入累计，不摊进恢复后的速率。

[核对器](../entry/src/main/ets/extension/ConnectionProof.ets)每次只等一个递增连接 ID，开闭可同批或分批。必须匹配原生客户端的端口、规则和代理链，无失败或中间人处理，最终各 32 字节，结束原因为 `local`、`remote` 或 `finished`。从回显与统计确认起最多再等 1.5 秒；取消会唤醒等待，但不能抢在仍在使用原生资源的工作之前回收。实测边界见[本机规则命中验证](../README.md#r3-本机规则命中验证)。

## 4. 私有路径、下载与信息边界

`application/Context.d.ts:67–111` 提供运行时路径。下列为**建议逻辑布局**，不依赖本机或设备绝对目录。UI 与扩展能否共享特定文件、私有 socket、密钥访问组和锁必须单独验证。在验证前由扩展独占服务目录，UI 只持有逻辑 ID；不能把临时公共目录当中转站。

| 位置 | 内容与保留策略 |
| --- | --- |
| `cacheDir/core-probe/` | 现有临时 `reject.yaml`，仅诊断，不能保存唯一有效配置。 |
| `filesDir` 下的服务 `home` | `profiles/<id>/<revision>/` 隔离原文、受限派生与校验摘要。核心实际读取的候选必须在其允许的 home 中；提交用同文件系统临时文件与原子替换，不以跨目录复制保证原子性。 |
| `home/accepted.json`、`home/accepted/` | [核心自行维护](../../concord/crates/engine/src/accepted.rs)，可能有秘密和选择。禁止进支持包、日志和默认备份；删除配置时检查引用及旧版本清理。 |
| `databaseDir`、`preferencesDir` | 非秘密索引、当前确认版本、选中 ID、声明版本；不把 URL、节点凭据放普通偏好。`tempDir`/`cacheDir` 可丢弃，不存唯一回滚点。 |
| Asset Store | 依据 `@ohos.security.asset.d.ts:488–516,817–899` 核对 `SECRET`、`ALIAS`、`ACCESSIBILITY`、`SYNC_TYPE`、`IS_PERSISTENT`。建议存订阅凭据/密钥引用，不同步、不保留至卸载后；`DEVICE_UNLOCKED` 在未设锁屏密码时语义弱化。后续实现见[加密草稿、锁屏限制与备份验收](profile-storage.md)，当前不存订阅地址。 |

订阅下载不是在浏览器打开完整链接。`@ohos.net.http.d.ts:146,182–216,329,390–400,1722` 提供 `usingCache`、超时、`usingProxy`、`maxLimit`、`maxRedirects` 和 `destroy()`。`maxLimit` 默认 5 MiB、上限 100 MiB；受限阶段建议主动降到 2 MiB。建议只接受显式确认的 HTTPS 来源，证书验证保持开启，不发多余标识；`usingCache:false`，按明确网络策略设置 `usingProxy`，禁用默认自动跳转（API 23 起 `maxRedirects:0`，默认 30）。谨慎处理跨域跳转，不转发认证信息。连接/读取限时，检查状态码与最终解压大小，成功、取消和失败都销毁请求。**关闭 HTTP 代理不等于绕过系统 VPN**；系统 HTTP 客户端的 FD 不自动经过 Concord 的 host 回调。未确定下载路径和保护语义时只用离线导入及假下载器，不能默认在运行中直连更新。

[OHOS HiLog 适配](../../concord/bins/ohos/src/hilog.rs)有公开字符串输出，[嵌入层](../../concord/crates/embed/src/lib.rs)的 panic/notice 与核心 `log.watch` 是不同通道。不能假设系统自动脱敏，也不能说所有 tracing 都写入公开日志。仅输出固定阶段、数值错误、计数和时长，合成带标记的假秘密做日志/崩溃包/产物负向检查。不要将真实订阅、用户设备和证书信息写入仓库或测试夹具。

## 5. 开源实现：借鉴边界而不是复制整套架构

| 项目与固定源码 | 值得借鉴 | 与本工程不相同的部分 |
| --- | --- | --- |
| OpenHarmony 官方 [VPNControl_Case 扩展](https://github.com/OpenHarmony/applications_app_samples/blob/a826ab0e75fe51d028c1c5af58188e908736b53b/code/DocsSample/NetWork_Kit/NetWorkKit_NetManager/VPNControl_Case/entry/src/main/ets/vpnability/VPNExtentionAbility.ets#L84-L156) · [N-API](https://github.com/OpenHarmony/applications_app_samples/blob/a826ab0e75fe51d028c1c5af58188e908736b53b/code/DocsSample/NetWork_Kit/NetWorkKit_NetManager/VPNControl_Case/entry/src/main/cpp/napi_init.cpp#L76-L186) | `createVpnConnection`、建 UDP socket、先保护、配置网卡、交原生线程收发；适合核对最小依赖和调用先后。 | 教学样例的全局 FD、并发及退出管理不满足本项目。所看代码头为 Apache-2.0，测试材料许可另核。 |
| [ArkClash 扩展](https://github.com/VOD-Studio/ArkClash/blob/c0d12a6254f3a30d46fcc25be1a00017ced053d8/entry/src/main/ets/vpn/ClashVpnAbility.ets#L646-L667) · [网络绑定](https://github.com/VOD-Studio/ArkClash/blob/c0d12a6254f3a30d46fcc25be1a00017ced053d8/core/internal/platform/socket.go#L121-L168) · [平台问题记录](https://github.com/VOD-Studio/ArkClash/blob/c0d12a6254f3a30d46fcc25be1a00017ced053d8/docs/agents/platform-pitfalls.md#L36-L90) · [架构](https://github.com/VOD-Studio/ArkClash/blob/c0d12a6254f3a30d46fcc25be1a00017ced053d8/docs/architecture.md) | API 26+、ArkTS + Go/mihomo。核对进程保护、物理网络绑定、FD 副本与附加 TUN 的时机；把回环和启动交错做成测试。 | GPL-3.0 项目。Go 拨号器、进程退出策略、默认路由和本地 controller/secret 不是 Concord 契约；不照搬整套内核与控制面。 |
| [singbox_harmony 扩展](https://github.com/bigbearcool/singbox_harmony/blob/415e56ba1d3987b6a1957b968c25d6d21b441ce5/entry/src/main/ets/vpn/SingboxVpnAbility.ets#L182-L305) · [Go 网络层](https://github.com/bigbearcool/singbox_harmony/blob/415e56ba1d3987b6a1957b968c25d6d21b441ce5/core/network_ohos.go#L1-L21) | API 26、ArkTS + C++ N-API + Go/sing-box。看路由就绪、排队清理、`filesDir/control.sock` 等待和网络绑定。 | 包装层 GPL-3.0-or-later；进程保护、特定核心的 socket 协议、双栈配置与清理节奏不能直接复用。 |
| [本仓 Android](../../android/app/src/main/kotlin/com/follow/clash/ServiceStateMachine.kt) · [Concord OHOS](../../concord/bins/ohos/) | Android 测试给出意图交错的可比语义；OHOS 已有官方核心入口、平台回调、继承 FD 与协议，避免重写代理核心。 | 本仓不是把另一个 VPN 换皮。鸿蒙控制路径、生命周期和权限由 Stage 实现，不复用 Android 的服务进程或 JNI。 |

本次为读源码对照，未运行第三方工程或移入其代码。若未来引入任何实现、资源、二进制或预编译引擎，单独核对具体提交的许可、再分发条款、对应源代码与声明义务。

## 6. 每轮如何记录证据

建议每条记录写 `构建版本 / SDK / ABI / 主机替身或模拟器或设备 / 初始授权态 / 动作 / 核心状态 / 系统路由 / 回调与 FD 净增 / 结果 / 未证实事项`；设备标识、网络详情和完整日志不写库。只要系统能力缺失、无法确认真实路径或没有许可，就标未测，不能以“编译成功”“有 VPN 图标”“HTTP 204”“进程自动结束”代替该项结论。
