# FlClash 原生鸿蒙适配

这是 HarmonyOS NEXT 原生 Stage 工程。界面和 VPN 扩展使用 ArkTS / ArkUI，扩展通过 C++ Node-API 桥调用上游 Rust Concord 核心。
鸿蒙代码和上游客户端在同一仓库，沿用根目录的 [GPL-3.0](../LICENSE)。维护分支为 `harmony/next`。

## R1 实验版与验证边界

| 构建 | 可用入口 | 验证到哪一步 |
| --- | --- | --- |
| 普通包 · ARM64 / x86_64 | 「检查核心」在进程内收发 ICMP；「检查系统隧道」建立一条仅本包可用的测试路由，通过本机 HTTP CONNECT 收发一次后拆除 | 两种架构均通过 API 26 构建。MatePad 的一次性检查是下文的历史记录，本轮没有操作实机。 |
| `-ServiceLab` · 仅 x86_64 | 额外提供「测试本机隧道 60 秒」和「停止测试」 | 模拟器安装并显示声明页；独立测试包验证了控制通道和真核收发。尚未验证 VPN 扩展内的完整持有流程。 |

两种构建均为未签名开发包。本次 API 26 平板模拟器允许安装；真机需另行签名。测试无需个人配置、订阅或外部节点，**不提供日常代理服务**。启动扩展仍可能触发系统授权或中断其他 VPN。

## 四轮路线与调研

[实施路线与验收条件](research/roadmap.md) · [鸿蒙 API 与开源对照](research/network-and-references.md) · [Flutter 迁移评估](research/flutter-migration.md) · [同步上游与回退](research/upstream-sync.md)

R1 已实现扩展生命周期和限时本机测试，系统联调待验。R2 做离线配置和回退，R3 验证受限出站，R4 对齐原生客户端并演练上游同步。Flutter 迁移只作为独立对照方案。

## 接手基线

| 组件 | 固定版本 | 复用范围 |
| --- | --- | --- |
| [FlClash](../README_zh_CN.md) | 0.9.7+2026110401 · [3bd22c49](https://github.com/concord-net/FlClash/commit/3bd22c49e67c1ae805a6278d102bd317435ad844) | 移动端行为、配置约定、文案和资源 |
| [Concord](../concord/bins/ohos/) | 75f4014f | 已有 OHOS 入口、C ABI、[协议 1](../concord/schema/api.json)和运行引擎 |
| [prism_ui](../plugins/prism_ui/) | c661c804 | 原版 Flutter 依赖和视觉参照，不是 ArkUI 组件库 |

[原版控制器](../lib/core/controller.dart)只有 Android 库与桌面服务两条路径。鸿蒙不走 JNI、桌面 Helper 或 Android 兼容层。
新代码在本目录，不改上面两个子模块。上游升级时先核对 gitlink、协议和导出符号，再重跑构建与行为测试。

## 构建未签名开发包

实测环境为 Windows x64、PowerShell 7、MSVC、Git for Windows（含 Perl）、rustup 和华为
[Command Line Tools](https://developer.huawei.com/consumer/cn/download/command-line-tools-for-hmos) 26.0.1.450。
使用工具包内的 HarmonyOS SDK 26.0.1.130（API 26）、Node.js 24.14.1、JRE、ohpm、Hvigor 和 CodeLinter。
[构建配置](build-profile.json5)的目标与兼容版本都为 `26.0.1`，不代表最终产品的最低版本。无需另装 npm 包或 Flutter SDK。

首次检出请指定维护分支。以下命令只取该分支的最新提交；已有工作区跳过克隆和切换目录两行。
[上游子模块地址](../.gitmodules)默认使用 SSH，没有配置 GitHub SSH 时，可只为本次初始化改用 HTTPS：

~~~powershell
git clone --depth 1 --single-branch --no-tags --branch harmony/next https://github.com/888866669999/FlClash-for-harmony.git
Set-Location FlClash-for-harmony
git -c 'url.https://github.com/.insteadOf=git@github.com:' submodule update --init --recursive --depth 1
git submodule status
~~~

后续从仓库根目录执行。以下示例把解压后的工具包和独立 Rust 工具链放在仓库旁；根据实际位置调整。
如使用已有的默认 rustup 目录，省略两段命令中的 `RUSTUP_HOME`。只在首次准备、缺失对应依赖时执行：

~~~powershell
$env:RUSTUP_HOME = [IO.Path]::GetFullPath((Join-Path $PWD '../rustup-ohos'))
rustup toolchain install 1.100.0 --profile minimal --target aarch64-unknown-linux-ohos
# 只有构建 x86_64 包时才需要第二个目标
rustup target add --toolchain 1.100.0 x86_64-unknown-linux-ohos
~~~

[构建入口](build-hap.ps1)的 `-Tools` 指向包含 `bin`、`sdk` 和 `tool` 的目录，也可以用 `HARMONY_CLI_HOME` 指定。
两个架构共用 `entry/libs` 和 Hvigor 输出目录，**不要并行构建**。可只执行需要的那条命令：

~~~powershell
$env:RUSTUP_HOME = (Resolve-Path ../rustup-ohos).Path
$cli = (Resolve-Path ../cli-26.0.1.450/command-line-tools).Path
.\ohos\build-hap.ps1 -Tools $cli
.\ohos\build-hap.ps1 -Tools $cli -Abi x86_64
.\ohos\build-hap.ps1 -Tools $cli -Abi x86_64 -ServiceLab
~~~

| 目标 | 产物（相对仓库根目录） |
| --- | --- |
| `arm64-v8a`，默认 | `build/ohos/FlClash-Harmony-arm64-unsigned.hap` |
| `x86_64` | `build/ohos/FlClash-Harmony-x86_64-unsigned.hap` |
| `x86_64 -ServiceLab` | `build/ohos/FlClash-Harmony-x86_64-service-lab-unsigned.hap` |

1. [原生编译](build-native.mjs)读取 [Rust 版本](../concord/rust-toolchain.toml)和[客户端版本](../pubspec.yaml)，
   用 Cargo `--locked` 构建 `concord-ohos`，再以 `-Wl,-z,defs` 链接 C++17 桥。默认 6 个 Cargo 作业，可设置 `CARGO_BUILD_JOBS`。
   只对本次 dev 构建的 `age` 和 `rust-embed` 禁用调试断言，让翻译随库嵌入，而不是运行时读取构建机文件。
2. 检查 ELF64 架构、类型、SONAME、依赖、核心导出和桥的导入。`build/ohos/<abi>/` 中的 `libconcord.so` 和
   `libflclash_bridge.so` 必须成对打包。Cargo 原始产物名为 `libconcord_ohos.so`，但 SONAME 是 `libconcord.so`。
   去除符号不等于 Release 构建。
3. [资源准备](prepare.mjs)核对客户端版本，从 [声明版本](../lib/common/constant.dart)和[中英文 ARB](../arb/) 生成声明，
   复制图标及选定架构的库。生成文件不入库；换架构会移除 `entry/libs` 中另一架构的这两份库，不删除已输出的 HAP。
4. ohpm 解析本地类型依赖，Hvigor 编译并打包 debug HAP，再执行 CodeLinter。脚本拒绝非空签名配置，校验包内版本、
   [入口、扩展和权限](entry/src/main/module.json5)、资源、两份库的路径和 SHA-256，全部通过后复制产物并打印摘要。

[上游构建计划](../concord/crates/tsnet/build_plan.rs)排除了 OHOS 目标的 Tailscale 库。当前也不提供按 UID 识别进程、
桌面系统代理或特权服务。产品界面应按实际能力开放选项。

## 普通包的两项一次性检查

1. [首次启动](entry/src/main/ets/pages/Index.ets)沿用[原版声明](../lib/views/disclaimer.dart)的十节内容和复述要求。
   [同意记录](entry/src/main/ets/pages/Consent.ets)按版本保存，输入法预编辑时不能确认，去除首尾空白后须与原文完全一致。
   读取或落盘失败不会直接进入检查页面；接受声明本身不会启动扩展。
2. 只有用户点任一检查按钮，[控制器](entry/src/main/ets/diagnostic/CoreProbe.ets)才订阅事件、注册授权观察者并请求启动
   [VPN 扩展](entry/src/main/ets/extension/CoreVpnExtensionAbility.ets)。启动调用返回或用户同意都不代表检查通过。
   已授权时可能没有回调。控制器等到启动返回且扩展就绪，才通过[同包事件](entry/src/main/ets/diagnostic/ProbeChannel.ets)
   回复对应的请求和挑战值。模式只能由这次应答选择，不从启动 Want 读取；每个扩展实例只检查一次。事件不传配置、密钥或核心回复原文。
   订阅用 `publisherBundleName` 限制发布者，发布用 `bundleName` 限制接收者。API 26 回调可能没有包名或返回空串；
   此时仍核对事件名、请求、阶段与挑战。拒绝空本地包名、显式不同的发布者和非字符串包名。
3. [会话桥](native/session.cpp)加载时只注册模块。[会话](native/types/libflclash_bridge/index.d.ts)在工作线程惰性初始化
   Concord，同一会话逐条请求，回复在回调期间复制，限 64 KiB，发送后最多等 5 秒。关闭会话不提前释放回调上下文。
   [客户端](entry/src/main/ets/extension/CoreClient.ets)检查 JSON-RPC、递增 ID、协议 1、非特权 `ohos`、
   `tun.inherited`、`host.protect` 和必要方法。平台回调的实际效果由系统模式另行验证。
4. [引擎检查](entry/src/main/ets/extension/EngineCheck.ets)在扩展私有缓存目录写入以 `MATCH,REJECT` 兜底的测试配置。
   系统模式只额外定义一个 `127.0.0.1` 临时端口的 HTTP 代理和一条 `IP-CIDR,192.0.2.2/32,LOCAL-CHECK,no-resolve` 规则。
   依次调用 `core.init`、`config.validate`、`config.apply`，核实未回退、未开启 LAN、核心监听端口、GEO 更新或配置内 TUN，
   逐条检查生效规则和无故障的引擎快照。`engine.state` 使用零额度，只取快照，结束会话时释放订阅。
5. `engine.start` 后，[进程内测试](native/packet_probe.cpp)以非阻塞 `AF_UNIX` 数据报对模拟 TUN，一端由
   `concord_adopt_fd` 接收，单次句柄交给 `tun.start`。另一端发送 36 字节 IPv4 ICMP 请求，最多等 1.5 秒，
   逐字节核对[核心本地应答](../concord/crates/engine/src/tun.rs)，包括方向、载荷和校验和，不向外部网络发送。
6. 另一入口使用[系统 VPN](entry/src/main/ets/extension/SystemTunnel.ets)。先记录原选路，再用 `generateVpnId()` 和 `create()`
   建立仅含本包的 `trustedApplications` 隧道。地址 `192.0.2.1/30`，只声明 `192.0.2.2/32` 非默认 IPv4 路由，不设 DNS，
   MTU 1400，非阻塞。[原生桥](native/tunnel_probe.cpp)仅转交 `F_DUPFD_CLOEXEC` 副本，原始 FD 留给系统管理。
   用未发包的 UDP `connect` + `getsockname` 检查普通套接字选中隧道，`protect(fd)` 后新套接字使用原路由，
   另一个普通套接字仍选中隧道。只比较源地址，不记录地址。
7. [TCP 测试端](native/proxy_probe.cpp)必须先取得隧道接口名。`TUNGETIFF` 未提供名称时，由 `getifaddrs` 查找唯一持有
   测试地址的已启用点对点接口。用 `SO_BINDTODEVICE` 绑定并读回核对，绑定源地址后才连接 `192.0.2.2:18080`，
   任一步失败都不会改用未绑定连接。临时监听端每轮只接受一个回环连接，核对 CONNECT 目标和 Host，返回 200，不转发。
   两个方向各比对 32 字节随机数据，连接和收发共用 2 秒期限。`core.stats({view:'detail'})` 在前后各取一次，
   要求 `tun.rxPackets` 增长、`tcpAccepted` 恰好增加 1、`rxDropped` 不变、`tcpRefused` 和 `txErrors` 均为零。
8. 仅在这次 TCP 检查期间，[原生桥](native/socket_guard.cpp)独占注册 `concord_set_platform_host`，只接受一次保护请求。
   核心出站套接字先绑定回环源，复制 FD 后经 Node-API 线程安全函数交给 ArkTS，异步等待 `VpnConnection.protect(fd)`。
   核心线程只等 1 秒；超时、取消或拒绝均不放行。复制的 FD 留到系统调用完成，防止迟到的保护操作影响复用该编号的其他连接。
   完成后清除平台回调。此实现针对测试端，不可直接用于并发出站。
9. 依次 `tun.stop`、`engine.stop`，复查引擎回到 `configured` 且无故障。传输异常时可另开会话握手后只做回收。
   系统模式还须以 `destroy(vpnId)` 释放本次隧道，复查普通套接字已恢复原路由。`onDestroy` 只作兜底。
10. 等待启动限 60 秒，检查限 10 秒，扩展独立看门狗为 15 秒。启动中取消先等启动返回。系统检查中取消或超时，
   先发同挑战的取消信号，最多等 5 秒确认清理再停止扩展，清理未确认时单独警告。停止超过 5 秒禁用重试，
   直到收到最终结果。检查与停止都成功才显示通过。

## R1 限时本机隧道

普通包不显示限时入口，扩展也拒绝相应请求。实验包使用相同的应用标识，不能与普通包作为两个应用并存。

1. **谁能启动**：[扩展](entry/src/main/ets/extension/CoreVpnExtensionAbility.ets)通过同包事件核对就绪挑战，短检查和服务互斥。
   [LocalService](entry/src/main/ets/extension/LocalService.ets)打开私有端点，10 秒内未启动则退出。服务只认内置 `local-v1`，
   在 `filesDir/local-service` 生成测试配置。仍限本包、`192.0.2.2/32`、回环 HTTP 代理和 `MATCH,REJECT` 兜底。
2. **如何通信**：[NDK 套接字](native/control_socket.cpp)使用 `AF_UNIX / SOCK_SEQPACKET`，私有目录 `filesDir/r1`，
   锁和端点权限 `0600`，双向核对 `SO_PEERCRED` 的 UID，按设备号和 inode 确认清理对象。
   [异步交换](native/control_bridge.cpp)每帧最多 1024 字节，限时 1.5 秒。
   [协议](entry/src/main/ets/service/ControlProtocol.ets)只接受 `Attach`、`GetSnapshot`、`Start`、`Stop`，不接收路径、配置或通用核心 RPC。
   每个实例只允许一次启动，消费一次性票据并检查代际，拒绝最近 256 个已处理请求的重复 ID。
3. **何时算运行**：[协调器](entry/src/main/ets/service/TunnelCoordinator.ets)负责意图、代际、状态序号和时限。
   准备限 15 秒。首次路由、双向收发和监控确认后，才开始最长 60 秒的持有期。每轮结束后等待 5 秒再串行复查，
   复用监听端，每轮单独连接并保护对应 FD。停止、到期、路由异常或监控故障都走同一回收路径。
4. **怎样发现异常**：[监控客户端](entry/src/main/ets/extension/ServiceClient.ets)另开核心会话，分别处理 `engine.state`（初始额度 4）和
   `config.general`，核实事件序号并按批补额度。断流、丢批、异常状态或[原生队列](native/service_stream.cpp)超限（单帧 64 KiB、累计 32 帧或 1 MiB）均停止测试。
   [引擎](entry/src/main/ets/extension/EngineCheck.ets)依次回收 TUN、引擎和系统 VPN，并核对原路由。5 秒内清理未确认则标记 `cleanupUnknown`，禁止自动重启。
5. **页面重建**：[ServiceLink](entry/src/main/ets/service/ServiceLink.ets)每秒取快照，脱离页面不等于停止。重连先 `Attach`，不重放 `Start`。
   终态保留约 4 秒。已运行的服务须先确认 `idle`、再确认端点消失；单独失联不算停止成功。

### R1 验证记录（2026-12-27）

| 环境 | 结果与限制 |
| --- | --- |
| Windows 主机 | 仓库内 205/205 项通过，含 100 组快速意图交错、10 轮服务装配、两次页面重建、超时和异常清理。另用 Node-API 替身验证回调、迟到、背压、GC 和资源释放。Flutter 3.50.3 锁定依赖解析和静态分析通过。 |
| API 26 构建 | ARM64、x86_64 普通包和 x86_64 实验包均通过 Hvigor、CodeLinter、清单和库哈希检查。 |
| x86_64 平板模拟器 · 实验包 | 冷启动到中文声明页，未接受声明，未请求系统 VPN。 |
| 同一模拟器 · 独立临时测试包 | 仅声明 `INTERNET`，没有 VPN 扩展；使用与实验包相同的两份原生库。同进程监听、重复锁拒绝和关闭重绑 10/10，超时约 1502 ms；同 UID 的 Ark 父子进程交换 10/10。Concord 进程内 ICMP 回显和状态监控各 10/10，其中主动取消 5 次、停止引擎触发异常 5 次。 |

模拟器 shell 中独立程序的本地监听和套接字对发送曾返回 `EACCES`，应用沙箱没有复现。独立测试包不是仓库构建目标；
它证明了该沙箱内的通信和引擎行为，**不证明 UI 与 VPN 扩展共享路径、UID 或可持续运行**。本轮没有使用真机、订阅或外网代理。

### 下一步：系统 VPN 模拟器验收（未测）

由使用者自行阅读并确认应用声明，在支持 VPN 的模拟器上处理系统授权。先确认 UI 与扩展能通过私有端点往返，
再做 10 轮实际启停、持有期间至少 3 次复验、2 次页面重建、一次满 60 秒自动回收和中途手动停止。
每轮对照系统路由、扩展和资源残留；拒绝、撤权、进程退出与复用分别记录。若模拟器不支持，保留未测，不改用真机或放宽限制。

## R1 之前的一次性诊断记录

| 检查 | 结果 |
| --- | --- |
| MatePad 实机 | HarmonyOS 7.0.0.130（API 26），ARM64，中文横屏。同签覆盖更新保留了声明记录。已授权状态下，最终调试包的核心检查 1/1、含本机 TCP 收发的系统检查 4/4 通过，每次都是新的扩展进程。未收到新的授权回调。 |
| API 26 构建 | 两种架构均通过交叉编译、Hvigor `assembleHap` 和 CodeLinter。对照同包库和 SDK，未发现缺失的强导入符号。ARM64 已验签并在实机加载两份库。 |
| 独立目录复包 | 从源码、上游输入及已编译的库重新准备资源和打包。两种架构各 11 个文件，CRC 通过。除 `ets/sourceMaps.map` 的 JSON 键序可不同（解析后相同），其余文件逐项 SHA-256 一致。未验证 ZIP 整包逐字节可复现。 |
| 主机端 ArkTS 逻辑 | 隔离验证用 SDK 转译非 UI 代码并替换系统 Kit 与核心，仓库内 160 项通过。另用 38 个场景检查声明持久化、授权拒绝、取消、超时、重复和迟到事件。替身不验证系统行为。 |
| 主机端 Rust | `concord-ohos` 库测试 6 项、`concord-ffi` 定向测试 6 项通过。不是在 OHOS 设备上运行 Rust 测试。 |
| 主机端桥接 | Windows Node-API 加载同一份会话桥和替身核心、测试端，覆盖 32 路并发、超时、早关、回调和 GC。44 个回调上下文、43 个已打开会话、35 个模拟测试端均释放。另测跨线程保护、超时迟到与互斥，38 个模拟监听端、34 个 FD 副本、37 个平台上下文及 38 个会话释放数一一匹配。POSIX 收发由实机验证。 |
| 上游回归 | Flutter 3.50.3 锁定依赖解析和静态分析通过；[协议测试](../test/core/api/contract_test.dart) 134 项通过。测试在隔离副本只关闭桌面 `setup` 构建钩子，保留 `native`。未跑全套测试。 |

首版进程内收发 4/4 通过，从等待启动到显示通过为 301、296、286、296 ms；加入系统模式后复测 297 ms。
仅验证系统选路的 4 次实机 HiLog 记录中，从等待启动到显示通过为 650、597、651、569 ms，握手为 51、52、56、61 ms，
`vpn_created` 到 `vpn_destroyed` 为 260、223、265、199 ms。这是已授权开发包的小样本，不是代理延迟或性能指标。
前 3 次未看到 `onDestroy` 日志；不以其出现或时间戳判断停止。每次另查系统网络、扩展列表和进程，均未见残留 VPN 或扩展。

加入 TCP 收发后，首轮检查在代理阶段退出。分步记录发现，发起 TCP 前累计的 `rxDropped` 已非零；该值是多类丢包的
[总计](../concord/crates/tun/src/stack/stats.rs)，无法从中确定具体来源。改为比较收发前后差值后，又发现原始 TUN
查询没有返回可用接口名，遂增加按地址和接口标志严格匹配的路径。失败轮次也独立核对了系统网络、扩展和进程，无残留。

最终同一签名包的核心检查耗时 325 ms，系统检查记录如下（单位 ms）。每轮另查系统网络、扩展列表及进程，
确认只剩原网络和应用 UI。收发阶段包含两次统计读取、平台回调和本机往返，不代表外网延迟。

| 轮次 | 等待启动到显示通过 | 核心握手 | VPN 创建完成到销毁完成 | 本机代理收发阶段 |
| --- | ---: | ---: | ---: | ---: |
| 1 | 603 | 55 | 239 | 21 |
| 2 | 645 | 47 | 272 | 16 |
| 3 | 585 | 59 | 220 | 17 |
| 4 | 702 | 70 | 301 | 27 |

## 在主机重跑事件与生命周期回归

从仓库根目录运行，沿用上文的 `$cli`。无需签名、设备、联网或安装 npm 依赖。
[事件测试](test/probe.test.mjs)、[扩展测试](test/extension.test.mjs)和[引擎测试](test/engine.test.mjs)用 SDK 自带 TypeScript 转译实际的非 UI 代码，
替换系统 Kit、时钟和核心，覆盖事件过滤、启停交错、响应校验、配置回退、句柄、保护回调、统计差值和收发异常。
R1 还覆盖[控制协议](test/control.test.mjs)、[协调器](test/coordinator.test.mjs)、[持有与回收](test/engine-service.test.mjs)、
[状态流](test/monitor.test.mjs)和[页面重连](test/service-link.test.mjs)。以下命令对应 R1 的 205 项，不含独立沙箱与原生替身实验。

~~~powershell
$env:HARMONY_CLI_HOME = $cli
& "$cli/tool/node/node.exe" --test ohos/test/*.test.mjs
~~~

## 后续实现顺序与验收条件

### 1. 补齐设备验收与进程生命周期

1. 使用与 `org.flclash.harmony.dev` 和测试设备匹配的调试签名，签名材料留在仓库外。补验手机、模拟器、英文、
   明暗模式、输入法、大字体与重启后的声明状态。未同意当前版本或未主动发起测试时，不应启动核心或触发 VPN 授权。
2. 由设备使用者处理系统弹窗。按 [VPN 扩展指南](https://github.com/openharmony/docs/blob/master/zh-cn/application-dev/network/net-vpnExtension.md)
   补验首次允许、拒绝、取消、超时和撤权，核实停止后扩展实际退出。已授权连续检查的结果不能替代这些场景。
3. 验证 UI 重建、扩展进程复用和回收行为。早期一次性实机检查只观察到扩展每次新建，不能据此假设系统总是新建进程。
   持久连接时只允许扩展持有核心、平台回调和 VPN 连接。UI 重建只重连和读状态，不启动第二份核心。
4. [嵌入契约](../concord/.agents/embedding.md)规定 `concord_start` 每进程只构造一次，失败也不在原进程重试。
   R1 使用自管控制通道。仅作后续方案对照：若采用核心现有 IPC，扩展监听权限 0600 的 Unix 套接字，UI 主动连接，
   与桌面方向相反。每次启动用新的安全随机 128 位令牌（32 个小写十六进制字符），通过受保护的通道交付，不写日志或命令行。
   [监听器](../concord/crates/ffi/src/listen.rs)成功监听后再 `concord_listen_stop` 是终态，原进程再监听返回 -7。
   若系统复用进程，须先解决重新监听与鉴权更新，不靠强杀进程。结束 UI 会话不等于停止 VPN。

### 2. 打通一份本地 YAML 的完整连接与停止

1. 扩展内持久会话先 `core.hello`，再 `core.init({home})`。使用私有目录，按需复制 [GEOIP 与 GEOSITE](../assets/data/)。
   配置和核心保存的已接受配置都可能含凭据，不输出原文，不放公共目录。
2. 在任何可能出站的操作前注册 [`concord_set_platform_host`](../concord/bins/ohos/src/platform.rs)。
   只有系统确实通过 `blockedApplications` 排除了本应用才能使用空 `protect`；它不能与 `trustedApplications` 同时配置。
   已验证 UDP 选路和单个核心 TCP 回调。产品实现还要支持并发、背压、取消和会话切换，并逐个等待 `VpnConnection.protect(fd)` 成功；不阻塞 ArkTS 线程，
   核心侧等待必须有界，失败或超时即拒绝。防止迟到的异步操作作用于已复用的 FD。不能用只覆盖新建 socket 的 `protectProcessNet()` 代替验证。
3. 先订阅 `engine.state` 的快照和故障、`events.watch` 的资源更新，消费批次后补 `$/credit`（默认 4 批）。
   参照[配置导入](../lib/models/profile.dart)，候选文件放在 home 内。检查 `config.validate({profile:{path}})` 的 `issues`，
   再 `config.apply({source:{whole:{path}}})`。`config.general.fellBack` 正常为省略或 `false`，不接受其他类型。
   `error.data.fellBack` 或 `config.general.fellBack` 为真时，
   空拒绝配置已生效，不能显示成功；恢复上一份已验证配置或停机。新配置验收后再原子替换旧文件。
4. `engine.start` 只启动监听服务。由扩展调用 `VpnConnection.create`，让系统路由、地址、DNS 和 MTU 与核心配置一致。
   [OpenHarmony 参考实现](https://github.com/openharmony/communication_netmanager_ext/blob/master/frameworks/native/netvpnclient/src/networkvpn_client.cpp)
   保留原始 TUN FD。实机已验证先 `fcntl(fd, F_DUPFD_CLOEXEC, 3)`，仅将副本交给
   [`concord_adopt_fd`](../concord/crates/ffi/src/abi.rs)，即使返回 0 也不再关闭副本。非零句柄交给
   [`tun.start({source:{kind:'inherited',handle},mtu,address,dns})`](../concord/crates/api/src/control/tun.rs)，领取即消费，失败不重用。
5. 以最新用户意图为准；旧授权、异步启动或配置回调不得复活已停连接。按实际已完成步骤幂等回收：
   `tun.stop`（含未领取的句柄）→ `engine.stop` → 系统 `destroy(vpnId)` → 清平台回调与会话，最终退出再关监听。
   不能用 `engine.stop` 或扩展 `onDestroy` 代替前面的回收。
6. 真机验收：授权拒绝、撤权、连续启停、切网、UI 退出重连、进程复用、无效配置回滚。用实际流量核对 IPv4/IPv6、DNS、
   代理与直连路径、应用自身无回环；停止后路由恢复、FD 无累积。仅有系统 VPN 图标或握手成功都不算通过。

### 3. 移动端功能对齐

按[首页](../lib/views/dashboard/dashboard.dart)和[导航](../lib/providers/state/navigation.dart)对齐状态、速度、模式、配置与工具；
再接订阅更新、[代理组选择、测速与回滚](../lib/providers/actions/proxies.dart)、连接、日志和设置。
随后评估扫码与深链、覆写、编辑器、备份恢复的兼容范围。发布前另验 Release 构建、签名、商店权限、真机性能及
[GPL-3.0](../LICENSE) 与所用依赖的分发要求。
