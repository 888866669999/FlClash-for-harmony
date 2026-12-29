# FlClash 原生鸿蒙适配

界面主线是[上游 Flutter 客户端 + 鸿蒙 Stage 宿主](flutter/README.md)，不再用 ArkUI 逐页重做 FlClash。鸿蒙代码集中在 `ohos/`，与上游客户端同仓，沿用根目录的 [GPL-3.0](../LICENSE)。维护分支为 `harmony/next`。

| 要验证的内容 | 构建入口 | 能力边界 |
| --- | --- | --- |
| 原版页面、代理组、本地文件、手机 / 平板 / 电脑与自由多窗 | [Flutter Developer](flutter/README.md) · `flutter/build.ps1` | 独立包 `org.flclash.harmony.flutterlab`，在 UI 进程运行 Concord；已构建两种架构，在三种模拟器验证。**没有 VPN 扩展**。 |
| 原版仪表盘触发系统 TUN 验收 | [VPN Check](flutter/README.md#arm64-系统隧道验收) · `flutter/build.ps1 -Abi arm64-v8a -VpnCheck` | UI 持有 Concord，扩展交付描述符。仅验证本应用单地址。 |
| VPN 扩展独占内核、控制端重连及停止 | [VPN Owner Check](flutter/README.md#arm64-扩展持核验收) · `flutter/build.ps1 -Abi arm64-v8a -VpnOwnerCheck` | 与上一行共用调试包名，不能并装。独立测试页，不是普通版；退出 UI 后的保活与回收未通过。 |
| 原生 VPN 生命周期、套接字保护、限时本机隧道 | [原生诊断包](#构建未签名开发包) · `build-hap.ps1` | 保留已有 ArkUI 和 `VpnExtensionAbility`，通过 C++ Node-API 对接 Concord。下方 R1–R4 真机记录属于这条路径。 |

电脑或系统自由多窗使用桌面交互；导航和代理列数保留[上游布局](../lib/common/layout.dart)的窗口宽度规则。小窗也可以显示底栏。普通版和原生诊断包不共享授权、配置或运行状态。以上都不是日常代理包。

## 原生诊断包：本地配置与服务验证

| 构建 | 同意声明后的入口 | 本轮验证范围 |
| --- | --- | --- |
| x86_64 普通包 | [首页](#r4-原生首页与配置切换)可切换本地配置、浏览[节点与策略组](#r4-离线节点与策略组)、查看声明，不提供 VPN 按钮 | API 26 手机、平板及 PC 模拟器实测离线操作；手机另验旋转、输入法和系统字号，PC 另验自由缩放和键盘。 |
| ARM64 普通包 | 首页可切换本地配置、浏览[节点与策略组](#r4-离线节点与策略组)；从「连接诊断」进入两项一次性检查 | MatePad 真机同签覆盖更新，实测全屏、自由多窗及两项一次性检查。新增离线列表仅在模拟器验收。 |
| ARM64 `-ServiceLab` | 直接进入诊断页，另有「测试本机隧道 60 秒」「测试配置回退」 | MatePad 真机完成 R1 的 10 轮限时隧道，另验 [R3 并发保护](#r3-限时服务的套接字保护)、[默认网络监听](#r3-默认网络监听)和[本机规则命中](#r3-本机规则命中验证)，R4 已验证[本机代理组切换](#r4-本机代理组切换)、[手选与重连](#r4-原生手选与批量回归)、[代理流量](#r4-代理流量与前后台回归)及[本机时延](#r4-本机时延与组合回归)；合成配置的跨进程 A → B → A 回退在旧 EL2 下通过 3 轮，改为 EL4 后另通过 6 轮。 |
| x86_64 `-ServiceLab` | 同上 | 验证窗口布局、启动无回应、取消与超时。独立沙箱另验[EL4 下丢回执与重开恢复](research/profile-storage.md#el4-运行目录与丢回执)。 |

构建脚本输出未签名开发包，**不提供日常代理服务**。华为 [Network Kit 简介](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/net-mgmt-overview)明确模拟器不支持 VPN。普通 x86_64 包按构建目标隐藏诊断入口，不靠系统能力声明推断授权服务可用。真机需另行签名，主动启动扩展可能触发系统授权或中断其他 VPN。

## 四轮路线与调研

[实施路线与验收条件](research/roadmap.md) · [鸿蒙 API 与开源对照](research/network-and-references.md) · [Flutter 迁移评估](research/flutter-migration.md) · [同步上游与回退](research/upstream-sync.md)

R1 在已获 VPN 授权的 MatePad 上验证了限时本机隧道，尚未覆盖首次授权和撤权。R2 普通包支持[加密本地配置库](research/profile-storage.md)、切换与逐份恢复、受限检查和明文另存；实验包已在真机扩展内完成[合成配置回退](#r2-实验包配置回退)。个人草稿还不能交给扩展。R3 已验证限时服务的并发套接字保护、默认网络上报与本机连接逐次命中规则，尚未验证实际 DNS 解析或远端代理出站。R4 已在实验包中串联原生手选、选择回执、组状态、代理流量与切换后的实际连接，完成了现有页面的窗口适配，并用[只读预检](sync-check.mjs)、[历史树合并](research/upstream-sync.md#历史树合并演练)与[配方往返](research/upstream-sync.md#同一配方在两个核心版本间的往返)检查上游变化。完整客户端、发布包升级和数据回退仍待验收。共享前端的实现与待验项见[迁移说明](research/flutter-migration.md)。

## 接手基线

| 组件 | 固定版本 | 复用范围 |
| --- | --- | --- |
| [FlClash](../README_zh_CN.md) | 0.9.7+2026110401 · [3bd22c49](https://github.com/concord-net/FlClash/commit/3bd22c49e67c1ae805a6278d102bd317435ad844) | 共享入口、页面、导航、状态、配置、文案和资源 |
| [Concord](../concord/bins/ohos/) | 75f4014f | 已有 OHOS 入口、C ABI、[协议 1](../concord/schema/api.json)和运行引擎 |
| [prism_ui](../plugins/prism_ui/) | c661c804 | 共享控件、手势、材质和动效，构建副本补 OHOS 输入分支 |

[原版控制器](../lib/core/controller.dart)只有 Android 库与桌面服务两条路径。鸿蒙不走 JNI、桌面 Helper 或 Android 兼容层。
新代码在本目录，不改上面两个子模块。上游升级时先核对 gitlink、协议和导出符号，再重跑构建与行为测试。

## 构建未签名开发包

本节及以下 R1–R4 记录针对原生诊断包。构建原版界面请转到 [Flutter Developer](flutter/README.md)。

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
.\ohos\build-hap.ps1 -Tools $cli -Abi arm64-v8a -ServiceLab
.\ohos\build-hap.ps1 -Tools $cli -Abi x86_64 -ServiceLab
~~~

| 目标 | 产物（相对仓库根目录） |
| --- | --- |
| `arm64-v8a`，默认 | `build/ohos/FlClash-Harmony-arm64-unsigned.hap` |
| `x86_64` | `build/ohos/FlClash-Harmony-x86_64-unsigned.hap` |
| `arm64-v8a -ServiceLab` | `build/ohos/FlClash-Harmony-arm64-service-lab-unsigned.hap` |
| `x86_64 -ServiceLab` | `build/ohos/FlClash-Harmony-x86_64-service-lab-unsigned.hap` |

1. [原生编译](build-native.mjs)读取 [Rust 版本](../concord/rust-toolchain.toml)和[客户端版本](../pubspec.yaml)，
   用 Cargo `--locked` 构建 `concord-ohos`，另按[独立锁文件](profile/Cargo.lock)构建离线解析静态库，链接到 C++17 桥内（`-Wl,-z,defs`）。默认 6 个 Cargo 作业，可设置 `CARGO_BUILD_JOBS`。
   只对本次 dev 构建的 `age` 和 `rust-embed` 禁用调试断言，让翻译随库嵌入，而不是运行时读取构建机文件。
2. 检查 ELF64 架构、类型、SONAME、依赖、核心导出和桥的导入，包括 `libasset_ndk.z.so` 和 5 个 `OH_Asset_*` 符号。`build/ohos/<abi>/` 中的 `libconcord.so` 和
   `libflclash_bridge.so` 必须成对打包。Cargo 原始产物名为 `libconcord_ohos.so`，但 SONAME 是 `libconcord.so`。
   桥内的 12 个实验专用 Node-API 方法名须全部存在于实验包、全部不在普通包。去除符号不等于 Release 构建。
3. [资源准备](prepare.mjs)核对客户端版本，从 [声明版本](../lib/common/constant.dart)和[中英文 ARB](../arb/) 生成声明，
   复制图标及选定架构的库。按变体生成 `extension/ServiceNetwork.ets`，普通包只导出拒绝启动的实现。生成文件不入库；换架构会移除 `entry/libs` 中另一架构的这两份库，不删除已输出的 HAP。
4. ohpm 解析本地类型依赖，Hvigor 编译并打包 debug HAP，再执行 CodeLinter。脚本拒绝非空签名配置，校验包内版本、
   [入口、扩展和权限](entry/src/main/module.json5)、资源、两份库的路径和 SHA-256。普通包仅声明 `INTERNET`，实验包的[构建插件](entry/hvigorfile.ts)另加 `GET_NETWORK_INFO`。逐包检查权限全集及 `ets/modules.abc` 的监听事件和上报标记。另对照 `pack.info` 和 `module.json` 的设备类型，
   检查窗口模式、最小尺寸、旋转、挖孔避让和[跟随系统字号](AppScope/resources/base/profile/configuration.json)，全部通过后复制产物并打印摘要。

[上游构建计划](../concord/crates/tsnet/build_plan.rs)排除了 OHOS 目标的 Tailscale 库。当前也不提供按 UID 识别进程、
桌面系统代理或特权服务。产品界面应按实际能力开放选项。

## 手机、平板与 PC 的窗口适配

[入口清单](entry/src/main/module.json5)声明 `phone`、`tablet`、`2in1` 和全屏、分屏、悬浮窗，最小窗口 320 × 240 vp。
沿用系统标题栏和安全区，自动旋转遵循系统限制。参考华为[自由多窗适配指南](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/application-adaptation-freeform-window)。

- [首页](entry/src/main/ets/pages/Dashboard.ets)、[诊断](entry/src/main/ets/pages/ProbeView.ets)、[本地配置](entry/src/main/ets/pages/ProfileView.ets)与[节点与策略组](entry/src/main/ets/pages/ProxyView.ets)共用一个[自适应布局](entry/src/main/ets/pages/Workspace.ets)。按可用宽度而非设备型号排版：扣掉左右各 20 vp 后，网格不足 680 vp 时上下排列，否则左侧显示摘要、右侧操作，达到 840 vp 时增大列距。内容最宽 1000 vp。可用高度不足 360 vp 时压缩间距，整页仍可滚动。拖动窗口只重排，不重新发起诊断或读取草稿。
- [声明与复述](entry/src/main/ets/pages/Index.ets)保持单列，正文最宽 720 vp。输入区随键盘和光标避让，提示与操作留在滚动区外。系统返回或 Esc 优先取消删除确认；[翻页按键](entry/src/main/ets/pages/ScrollKeys.ets)只处理非编辑页上不带修饰键的 Page Up、Page Down、Home 和 End。

### 窗口复测矩阵（API 26，首页引入前）

表中尺寸为实际测到的窗口外框或全屏分辨率，单位 **px**，包含系统占用区域。断点单位为 **vp**。同一台 MatePad 在普通全屏和自由窗下的密度分别为 2.5 和 2.125，不能按固定像素或屏幕分辨率切换布局。

| 环境 | 操作与通过条件 | 本次观察 |
| --- | --- | --- |
| MatePad 真机 · 深色中文 · ARM64 | 完成一次系统隧道检查，再在同一窗口中连续缩放、最大化和还原；确认结果不丢失，返回后无活动隧道。 | 全屏 2800 × 1840。自由窗从 1644 × 1233 拖至 1810 × 1096、807 × 1370；1525 × 1150 单列、1530 × 1150 双列。最小 680 × 510，标题栏占 79；滚动或按 End 能进入声明、读至第十节，也能进入本地配置找到导入按钮。 |
| 手机模拟器 · 浅色中英文 · x86_64 | 弹出软键盘，分别输入错误和完整复述，竖→横→竖后检查输入、按钮和确认结果。导入合成 YAML，在删除确认中旋转，用系统返回和 Esc 分别取消。 | 1280 × 2832 与 2832 × 1280 间重排。特大字号下 195 字符的英文复述完整，操作按钮高 48 vp，未被键盘覆盖。中文草稿的 2 个节点、1 个组、3 条规则和确认状态跨旋转保留；确认删除后外部原件不变。 |
| PC 模拟器 · 浅色中文 · x86_64 `2in1` | 复述中拖至最小窗再确认，导入同一合成文件。宽窄往返时检查统计与删除确认；用 Tab、Enter、Esc 导航，翻页或移动插入点。 | 在 3120 × 2080 屏幕上从 2090 × 1394 缩至 608 × 456；1366 × 920 单列、1368 × 920 双列，2200 × 723 可用。刚启动、按钮获焦、声明返回后均能翻页，复述框内 Home / End 仍移动光标。 |

MatePad 使用同签开发包覆盖更新，不清除数据。最终全屏复测时，核心回显、系统选路、套接字保护与本机代理双向收发均通过；进入本地配置再返回，诊断结果仍在。退出后未见残留 TUN，已恢复原有的自由多窗设置。没有在真机上导入订阅或访问远端节点。模拟器仅验证界面、输入和离线文件操作，不能替代设备 VPN 测试。分屏已声明，尚未实际验证。

## R2 本地配置：保存草稿与离线检查

1. [文件选择](entry/src/main/ets/profile/ProfileImport.ets)使用系统 `DocumentViewPicker`，一次一个 `.yaml` 或 `.yml`。拒绝可识别的远程 URI 和非常规文件，按实际读取的字节数限长，分块读取至多 2 MiB + 1 字节。关闭文件后不保存 URI，不新增存储权限，不改外部原件。
2. [原生桥](native/profile_bridge.cpp)复制输入后使用 `napi_async_work`。独立 [Rust 预检](profile/src/inspect.rs)使用与当前 Concord 相同版本的 `granit-parser`，不启动引擎、扩展或下载任务。限单文档 UTF-8、2 MiB、24 层容器、10 万个解析事件、单标量 64 KiB。须有内联 `proxies`，节点和可选的 `proxy-groups` 元素须含非空 `name`、`type`，`rules` 元素须是非空标量。拒绝锚点、别名、显式标签、合并键、复合键、各层重复键及重名节点或组。按解码后的标量文本比较，不做隐式数值或布尔归并。
3. [配置库](profile/src/catalog.rs)现限 32 份。导入第一份时自动选中，之后「新增独立配置」保留原选择，即使文件相同也会新增。用下拉菜单切换；「替换当前配置」只对所选项换稿，相同字节不轮换。每项最多保留上一版，恢复会丢弃当前版。删除所选项及其历史后回到第一份，删到最后才清空。编号不按位置重排，可能不连续。用「重命名」自定义[本地名称](profile/src/name.rs)，重名自动加编号。名称单独加密保存在配置索引中，不取原文件名，也不改变 YAML 和历史。当前还不能排序或自动更新。
4. [事务存储](profile/src/store.rs)独占 `filesDir/profiles` 的文件锁，核对全库修订号，切换也使旧的导出或修改请求失效。[写入](profile/src/vault.rs)先持久化密文，再由[系统关键资产服务](native/profile_asset.cpp)提交修订号和密钥。仅放回旧文件不会恢复已删除的草稿。[页面](entry/src/main/ets/pages/ProfileView.ets)只接收摘要、配置编号、用户自定义名称或固定错误码。**选中不等于启用。** 预检不检查协议参数、规则含义或引用关系；不得将原文直接送入 `config.apply`。
5. [导出 YAML](entry/src/main/ets/profile/ProfileExport.ets)会再次确认明文风险，由用户在系统面板新建文件。主动设置且适合作文件名的名称会作为建议名提供给系统，其他情况用修订号和时间戳。[原生写入](profile/src/export.rs)只复制当前修订的源文件，不导出上一版、受限派生配置或运行记录。导出不等于检查通过，也不是加密备份。无需新增权限，删除应用内副本不会删除导出文件。

**目前只用合成文件测试。** 安全存储不可用时不回退到明文。遇到旧开发版 `draft` 或 `draft.tmp` 时只提示，不读、不迁移、不覆盖；清除应用数据前务必确认外部原件仍在。损坏时拒绝覆盖，尚无独立重置入口。这里的「上一版」只用于撤销换稿，不是核心验证过的版本。见[草稿格式、故障恢复、三端实测与未验证范围](research/profile-storage.md)。

### 离线检查会做什么

「导入」只保存结构合格的草稿。「离线检查」在文件锁内重新核对当前修订和完整性，调用 [Rust 派生器](profile/src/candidate.rs)在内存中重建一份**测试配置**。检查前后草稿、上一版和修订号不变。桥只返回 `preview:` 前缀的摘要或固定错误码；页面核对修订、所选编号、编号与名称列表、三个计数和恢复标志，不接收派生正文。通过后仍显示「未启用」，不代表节点可连或原规则可用。

- **节点**：恰好一个内联 `vmess`，显式 `network: tcp`、`cipher: auto`、`tls: true`，端口为 1–65535 的整数，UUID 为非全零的标准连字符形式。可选 `alterId: 0`、`udp: false`、`skip-cert-verify: false`。只收 IPv4 字面量，排除 `0/8`、私网、回环、链路本地、组播、广播、首字节 ≥ 240 和测试目的地址。这不是通用的公网地址判定或出站许可。
- **组和规则**：除 `proxies` 外只接受可选的 `proxy-groups` 和 `rules`。最多一个 `select` 组，只能引用该节点一次。节点和组不能使用内建名。原规则仅计数，不解释或转发；不支持的字段、协议、安全选项和引用直接报错。结构合格但不在这个范围的草稿仍可保存、替换或恢复。
- **重建**：用固定节点名 `TEST-NODE`，显式创建只含它的 `GLOBAL`，空组回退 `REJECT`，禁用 UDP。只写 `IP-CIDR,192.0.2.2/32,GLOBAL,no-resolve` 和 `MATCH,REJECT`，不开放普通入站或 LAN，不启用 DNS、GEO 下载或选择持久化。用 Concord 的 YAML 读写接口回读比对，再以 `parse_proxy` 检查节点解析结果。派生内容用完即丢弃，不启动 VPN 扩展、引擎或网络请求。

### 三端离线复测（API 26，2026-12-27）

以下为接入系统关键资产服务前的界面回归，使用同一份 x86_64 普通包、系统选择器和合成 YAML。三个模拟器均从空态导入，检查通过后换入自引用组，检查报错，恢复上一版并重新检查通过。确认删除后回到空态，核对外部原件未被修改，再单独清理测试文件。**这次草稿复测只在模拟器进行，未使用真实订阅。**

| 模拟器 | 额外检查与结果（尺寸为 px） |
| --- | --- |
| 手机 | 还分别换入未启用 TLS 的节点和附带 `allow-lan` 的文件，三次失败都能恢复。组错误和恢复后的通过提示分别经 1280 × 2832 → 2832 × 1280 → 竖屏保留。取消删除不丢失检查结果。 |
| 平板 | 2880 × 1920 与 1920 × 2880 间切换，双列布局、修订号与恢复后的通过提示保持不变，测试后还原系统旋转锁。 |
| PC `2in1` | 在报错状态拖至 1366 × 920 单列、1368 × 920 双列、2200 × 723 矮窗和 608 × 456 最小窗。按 End 找到并执行恢复，拉回 1650 × 1040，再检查通过。缩放期间窗口和进程未更换。 |

### 为什么只把节点解析链接进运行路径

对照实验在同一普通包桥上分别加入 YAML 读写、节点解析或完整配置加载。下表是**对齐独立锁之前的实验桥**大小（字节），不是 HAP 大小，也不是进程内存。

| ABI | 原桥 | YAML 读写 | 加 `parse_proxy` | 用 `load_str` 完整加载 |
| --- | ---: | ---: | ---: | ---: |
| arm64-v8a | 756,512 | 1,141,888 | 1,414,792 | 4,480,400 |
| x86_64 | 795,728 | 1,169,336 | 1,494,656 | 4,817,792 |

完整加载比节点解析多约 3 MiB，且不能代替运行中核心的验证。普通包采用节点解析，完整加载留在[主机测试](profile/src/candidate_tests.rs)，按 `Platform::Ohos` 检查无警告、无隔离或拒绝组、无隐式直连、无额外入站和下载源。Windows 上对 241 字节合成输入各测 1,000 次，两个实验版本的 p50/p95 分别为 44/48 和 142/210 微秒；984,241 字节输入各测 12 次，分别为 18,576/19,444 和 18,279/19,175 微秒。大输入样本少，这些数字不代表设备响应时间。

[对齐依赖](research/upstream-sync.md#离线解析库的独立锁)后，`44e077f` 的普通包与 `f850d25` 对比：ARM64 桥 1,425,048 字节（+668,536），未签名 HAP 79,495,581 字节（+677,571）；x86_64 桥 1,502,888 字节（+707,160），未签名 HAP 83,593,049 字节（+716,195）。两种架构的普通包和实验包均通过构建和包检查。主机回归：Node 253/253、Rust 34/34、Clippy 无警告，Flutter 静态分析和 9 项本地化相关测试通过。

### 早期草稿存储复测（接入关键资产服务前，API 26 平板，2026-12-27）

- 按正常流程阅读声明、复述并确认，普通包重启进入本地配置；查看声明后返回配置页。系统选择器取消不写入。
- 导入两份合成文件，当前页统计从 `1/0/0` 更新为 `2/1/2`。重复键、坏 YAML、超限文件均不改变当前版；相同文件不丢失上一版。恰好 2 MiB 的文件导入成功。
- 覆盖安装同一构建并重新启动后仍可恢复，恢复后统计即时更新为 `2/1/2`，不再提供二次恢复。取消删除保留草稿，确认删除回到空态；外部文件仍在。测试结束后另行移除了合成夹具。

## R2 实验包配置回退

在 `-ServiceLab` 的诊断页点「测试配置回退」。需要系统允许启动 VPN 扩展，但此项**不调用 `engine.start`、不创建系统隧道、不访问节点**。只测试[内置样例](profile/fixtures/sample.yaml)，不打开 `filesDir/profiles`，不改变个人草稿。普通包隐藏入口，扩展拒绝请求，原生桥不注册 `profileTrial`。

页面和扩展各自[从 EL2 创建 EL4 上下文](entry/src/main/ets/profile/ProfileArea.ets)，下述 `filesDir` 均取自 EL4。若取不到独立目录则失败，不回退到普通目录。控制通道不切换存储区。

1. [页面](entry/src/main/ets/diagnostic/CoreProbe.ets)在自己的 `filesDir/profile-handoff` 写入合成草稿 B（8443）。[交付模块](profile/src/handoff.rs)沿用 `FCP1` 明文加 SHA-256 的实验格式，只与加密草稿复用内部编码和文件替换逻辑，不共享密钥或文件。每次新请求在样例首行加入随机请求号注释，换一次修订；注释不进入派生配置。Want 只带请求号，[同包事件](entry/src/main/ets/diagnostic/ProbeChannel.ets)按请求和挑战值匹配，回退请求及结果另带非零 `u32` 十进制修订，不传路径或配置正文。
2. [扩展事务](entry/src/main/ets/extension/ApplyTransaction.ets)与原有诊断共用引擎互斥，确认引擎空闲且支持 `proxy.groups`。从扩展自己的 `filesDir` 先锁 `profile-handoff`，核对修订和完整样例字节，再锁 [`profile-trial` 日志](profile/src/journal.rs)，持有到事务关闭。任何一把锁被占用都直接失败。A（443）从内置基线派生，B 从持锁草稿重新读取并派生，已有候选须逐字节一致。日志槽位 1、2 代表 A、B，不是草稿修订号。`core.init` 另用 [`profile-runtime/trial`](profile/src/runtime.rs)，进程首次取得独占锁才清空并重建；关会话、复核或同进程再试都不清空。
3. 新候选先记为 `pending`。对同一文件串行执行[验证和应用](entry/src/main/ets/extension/Configuration.ets)，要求 `issues`、`warnings` 为空，无 `compose`，且回执 `digest` 与预期一致。该摘要基于 Concord 的 [`host_text`](../concord/crates/engine/src/apply/profile.rs)，会解析默认值、移除宿主字段再序列化，并非直接散列文件。
4. 核对 `config.general` 没有回退、监听、LAN、TUN、GEO 来源或已保存选择；核对两条规则、`configured` 无故障快照，以及 `GLOBAL` 只包含并选中 `TEST-NODE`、空组回退 `REJECT`。通过后才将 A 确认为 `good`。B 必须通过相同检查且摘要不同，再**故意拒绝提交 B**，重新应用并复验原 A。只有这条完整路径才算通过。
5. 明确失败时，即使成功恢复 A 仍报失败。失联时不再并发下发配置；保留未确认记录，下次 `open` 在双锁内、取得运行目录前识别 `(good, pending)`。`(0, 0)` 和 `(0, 1)` 只允许先试 A（`stage`），`(1, 0)` 重验 A（`restore`），`(1, 2)` 先从未决 B 恢复 A（`recover`），其余组合拒绝。仅最后一种在 A 重新通过验证并确认后记录 `trial.recovered`。记录经校验和、临时文件、同步和改名落盘，不把核心的 `accepted.json` 当作可用版本。恢复失败不能报成功。
6. 页面只有收到匹配本次请求、挑战和修订的成功回执，且停止扩展的系统调用完成，才重新取两把锁，复核草稿、`good=A`、`pending=空` 和 A 文件。复核限时 5 秒；超时、取消或换稿不能报成功。仅见旧的 `good=A` 不代表本次已执行，扩展销毁另行观察。

### 配置回退实测（API 26，2026-12-27）

新布局的[EL4 实验记录](research/profile-storage.md#el4-运行目录与丢回执)单列：MatePad 实测常规交付与否决回退，后续[真实扩展丢回执](research/profile-storage.md#matepad-真实扩展丢回执2026-12-28)后 5/5 次新请求先恢复 A，含一次保留数据换回无注入实验包。下表和随后的回归数据属于改用 EL4 之前的基线。

| 环境 | 观察结果 |
| --- | --- |
| MatePad 真机 · ARM64，跨进程交付 | 竖屏 1840 × 2800，连续三次完成交付、A → B → A 和停扩展后复核。按日志进程核对：页面发送请求、扩展在另一进程完成事务、页面最终通过。每次均观察到扩展销毁，检查时只剩主进程，未见系统隧道。同签装回普通包，实验入口消失，进程内回显通过。 |
| MatePad 真机 · ARM64，交付前基线 | 已授权，全屏 2800 × 1840。重复完成 A → B → A，穿插一次核心回显也通过。最终实验包再次通过；能观察到扩展销毁，检查后仅主进程在，未见系统 TUN。同签覆盖回普通包，两个实验入口均消失，核心回显通过。 |
| 手机模拟器 · 独立无权限沙箱 | 两份沙箱包的桥和核心均与 x86_64 实验包逐字节一致。在同一进程执行合成草稿准备、扩展事务和事后复核。冷启动从无记录到 `good=A`；下一轮真实核心已接受 B，在交给事务前丢弃成功回执，得到失败且 `good=A, pending=B`。保留数据覆盖重开后先恢复 A，再通过完整回退，最终 `good=A, pending=空`。这是回执故障注入，不是断电、进程强杀或模拟器 VPN 成功。 |
| 手机、PC 模拟器 · 交付前布局基线 | 手机竖横屏往返；PC 从 2090 × 1394 拖至 1366 × 1000 单列、1368 × 1000 双列、2050 × 723 矮窗和 608 × 456 最小窗。修正状态提示被裁切后，最小窗用两次 Page Down 或触控滑动均能点击实验按钮、看到完整等待提示及取消按钮。取消后系统未回应，提示完整，重复启动禁用。 |

主机回归：Node 320/320、Rust 默认及全特性各 42/42、Clippy 无警告；Flutter 静态分析和 9 项本地化相关测试通过。[双进程测试](profile/src/journal_tests.rs)验证了持锁时拒绝并发换稿、子进程未关闭事务即退出后释放两把锁、重开后先恢复 A；另测删除重建、同修订不同请求、损坏文件和[过期回执](test/probe.test.mjs)。沙箱故障注入不包含在主机回归中。ARM64、x86_64 普通包及实验包均通过构建与 ArkTS 检查。逐包检查原生桥：只有实验包包含五个实验接口、`profile-handoff` 和 `profile-trial` 目录名，当时的声明权限与同架构普通包一致。

## ARM64 普通包与实验包的一次性检查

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
8. 一次性系统诊断仅在这次 TCP 检查期间，[原生桥](native/socket_guard.cpp)独占注册 `concord_set_platform_host`，只接受一次保护请求。
   核心出站套接字先绑定回环源，复制 FD 后经 Node-API 线程安全函数交给 ArkTS，异步等待 `VpnConnection.protect(fd)`。
   核心线程只等 1 秒；超时、取消或拒绝均不放行。复制的 FD 留到系统调用完成，防止迟到的保护操作影响复用该编号的其他连接。
   完成后清除平台回调。此实现针对测试端，不可直接用于并发出站。
9. 依次 `tun.stop`、`engine.stop`，复查引擎回到 `configured` 且无故障。传输异常时可另开会话握手后只做回收。
   系统模式还须以 `destroy(vpnId)` 释放本次隧道，复查普通套接字已恢复原路由。`onDestroy` 只作兜底。
10. 等待启动限 60 秒，检查限 10 秒，扩展独立看门狗为 15 秒。启动中取消先等启动返回。系统检查中取消或超时，
   先发同挑战的取消信号，最多等 5 秒确认清理再停止扩展，清理未确认时单独警告。开始收尾 5 秒后，区分启动尚未返回（`LaunchPending`）与停止尚未返回（`StopPending`）。两种状态均禁用重复启动，本地配置仍可访问。若启动迟到，先完成一次停止请求；不能把超时、进程重启或未见授权弹窗视为停止成功。

## R1 限时本机隧道

普通包不显示限时入口，扩展也拒绝相应请求。实验包使用相同的应用标识，不能与普通包作为两个应用并存。

1. **谁能启动**：[扩展](entry/src/main/ets/extension/CoreVpnExtensionAbility.ets)通过同包事件核对就绪挑战，短检查和服务互斥。
   [LocalService](entry/src/main/ets/extension/LocalService.ets)打开私有端点，10 秒内未启动则退出。服务只认内置 `local-v5`（拒绝旧版快照），
   在 `filesDir/local-service` 生成测试配置。仍限本包、`192.0.2.2/32`、回环 HTTP 代理和 `MATCH,REJECT` 兜底。
2. **如何通信**：[NDK 套接字](native/control_socket.cpp)使用 `AF_UNIX / SOCK_SEQPACKET`，私有目录 `filesDir/r1`，
   锁和端点权限 `0600`，双向核对 `SO_PEERCRED` 的 UID，按设备号和 inode 确认清理对象。
   [异步交换](native/control_bridge.cpp)每帧最多 1024 字节，限时 1.5 秒。
   [协议](entry/src/main/ets/service/ControlProtocol.ets)只接受 `Attach`、`GetSnapshot`、`Start`、`Stop`、`UseAuto`、`UsePrimary`、`UseAlternate`，不接收路径、配置或通用核心 RPC。
   每个实例只允许一次启动，消费一次性票据并检查代际，拒绝最近 256 个已处理请求的重复 ID。
3. **何时算运行**：[协调器](entry/src/main/ets/service/TunnelCoordinator.ets)负责意图、代际、状态序号和时限。
   准备限 15 秒。首次路由、双向收发和监控确认后，才开始最长 60 秒的持有期。每轮结束后等待 5 秒再串行复查，
   自动轮换或固定使用[本机监听端](#r4-本机代理组切换)，复用[本代平台回调](#r3-限时服务的套接字保护)，每轮单独连接并保护对应 FD。停止、到期、路由异常或监控故障都走同一回收路径。
4. **怎样发现异常**：[监控客户端](entry/src/main/ets/extension/ServiceClient.ets)另开核心会话，读取 `config.general`，分别订阅
   `engine.state`、`connection.watch` 和 `proxy.watch`（各初始额度 4），核实事件序号并按批补额度。另按需取[代理流量首答](#r4-代理流量与前后台回归)。断流、丢批、异常状态或[原生队列](native/service_stream.cpp)超限（单帧 64 KiB、累计 32 帧或 1 MiB）均停止测试。
   [引擎](entry/src/main/ets/extension/EngineCheck.ets)依次回收 TUN、引擎和系统 VPN，并核对原路由。5 秒内清理未确认则标记 `cleanupUnknown`，禁止自动重启。
5. **页面重建**：[ServiceLink](entry/src/main/ets/service/ServiceLink.ets)在页面可见时通常每秒取快照，验证中缩至 200 毫秒，有待发选择则在本次交换完成后立即处理。离开不停止测试，返回不重发 `Start`。
   初次连接或失联重试用 `Attach`，已有绑定用 `GetSnapshot`；请求停止先 `Attach` 再 `Stop`，不额外采样。扩展保留终态约 4 秒。通常 UI 先看到 `idle`，再确认端点消失且锁已释放。
6. **错过终态**：启动引擎前，扩展向独占的 `control.lock` 写入标记并同步。仅当本次运行已结束且回到 `idle`，才把最终快照写入私有 `control.result`（`0600`，最多 1024 字节），同步成功后清除锁标记。回执含实验模式和 A/B 标志，不含票据、配置、地址或节点名称。下一实例成功监听后清除旧回执。
   已绑定但错过终态的 UI 可异步补读。读前读后均须确认无端点和待清理的锁，且回执与已知实例、代次一致，序号递增、计数不倒退。已观察到停止时，结果不得再改变计数或错误码。新控制器不继承旧结果。
7. **未确认释放**：单独失联、回执不符或 `cleanupUnknown` 都不能算成功。非空锁即使在端点消失后也阻止重新绑定和判定服务不存在。实验版没有自动解锁路径，不能据此推断系统仍在转发。系统 `destroy` 失败则保留 VPN ID，允许所有者重试；并发释放共享同一次进行中的请求。

### R1 早期验证：主机与模拟器（2026-12-27）

| 环境 | 结果与限制 |
| --- | --- |
| Windows 主机 | Node 233/233、离线 Rust 28/28 项通过，含 100 组快速意图交错、10 轮服务装配、两次页面重建、超时和异常清理。此前另用 Node-API 替身验证回调、迟到、背压、GC 和资源释放。Flutter 3.50.3 锁定依赖解析和静态分析通过。 |
| API 26 构建 | ARM64、x86_64 普通包和 x86_64 实验包均通过 Hvigor、CodeLinter、清单和库哈希检查。 |
| x86_64 平板模拟器 · 实验包 | 请求启动后没有授权窗口，未观察到扩展、TUN 或测试路由。主动取消后进入 `LaunchPending`，三个启动按钮均禁用，进出本地配置不解锁。 |
| 同一模拟器 · 独立临时测试包 | 仅声明 `INTERNET`，没有 VPN 扩展；使用与实验包相同的两份原生库。同进程监听、重复锁拒绝和关闭重绑 10/10，超时约 1.5 秒；同 UID 的 Ark 父子进程交换 10/10。Concord 进程内 ICMP 回显和状态监控各 10/10，取消或故障回收 10/10；未确认清理的端点关闭后，重新绑定及判定不存在均被拒绝。 |

模拟器 shell 中独立程序的本地监听和套接字对发送曾返回 `EACCES`，应用沙箱没有复现。独立测试包不是仓库构建目标；
它证明了该沙箱内的通信和引擎行为，**不证明 UI 与 VPN 扩展共享路径、UID 或可持续运行**。该轮实验没有使用真机、订阅或外网代理。

### 模拟器限制

API 26 的 `canIUse` 返回真，但系统连接 `com.huawei.hmos.vpndialog` 失败（`2097152`），启动 Promise 在观察期内没有完成。详见[系统限制](research/network-and-references.md)。不能用普通应用沙箱、切换模拟器镜像或构建成功代替 VPN 验收。

### R1 的 60 秒持有：MatePad 实机（2026-12-27）

ARM64 实验包，同签覆盖开发版，已授权，测试前无其他 VPN。只用应用内置测试对端，未使用订阅或外部节点。修复前曾在「本地配置」停留到扩展退出，再回诊断页时误报无法确认；下表只统计修复后同一 UI 进程的连续 10 轮。

| 轮次 | 操作 | 实测结果 |
| --- | --- | --- |
| 1 | 启动后离开诊断页，停留到扩展退出后约 6 秒再返回 | 运行 60.011 秒，补读到 12 次通过，下一轮可正常启动。 |
| 2 | 运行中两次进入「本地配置」并返回，再等待到期 | 两次返回计数从 1 到 4、从 4 到 7，同一扩展未重启。运行 60.008 秒，12 次通过。 |
| 3–10 | 每次确认接口双向包数增长，再按「停止测试」 | 每轮 5 次通过。UI 进入清理状态至引擎确认原路由恢复为 339–480 ms。 |

- **收发与退出**：10/10 轮，64 次 `proxy_protected` 与 64 次 `proxy_verified` 逐轮和 UI 最终计数相符。每轮仅一个独立扩展进程，依次确认 TUN、引擎停止，VPN 销毁、目标路由恢复和扩展销毁。进程列表未见扩展残留，10 轮扩展进程号均不同。
- **系统侧核对**：运行时检查 `ifconfig -a`、`/proc/net/dev` 及 `/proc/net/route`。本机接口为 `multitun-vpn1`，不能只匹配 `^tun`。退出后接口及对应直连路由均消失；针对 `192.0.2.2` 的选路恢复由引擎另验，不把直连路由当作完整的系统策略路由表。
- **计时口径**：取设备 HiLog 的 `vpn_verified` 至 `tun_stopped` 作为持有区间。10 轮从 `tun_stopped` 到 `vpn_restored` 为 257–416 ms，之后约 4 秒是终态观察期，不是隧道继续转发。以上不代表外网延迟或其他应用的断网时长。
- **回归**：主机 Node 251/251、离线 Rust 28/28；ARM64 和 x86_64 的普通包、实验包均通过构建与检查。结束后同签恢复普通包，确认限时入口不存在，核心和系统隧道短检查各通过一次，无测试接口、路由或扩展进程残留。
- **未测**：首次授权、拒绝、取消、撤权、强制结束进程、调用进程退出、扩展进程复用、后台长期持有和外网数据面。页面重建不等于调用进程重启，实测扩展自停不代表所有系统版本都保证退出。

## R3 限时服务的套接字保护

仅 `-ServiceLab` 的「测试本机隧道 60 秒」启用。未开放用户配置、其他应用或公网目标。

- [平台宿主](entry/src/main/ets/extension/PlatformHost.ets)随本轮隧道注册一次。[原生队列](native/service_socket_guard.cpp)最多持有 32 个未完成的[独立 FD 副本](native/network_socket.cpp)，每个请求从投递前起单独计时 1 秒。排满、超时、关停、保护失败均拒绝。等待超时不等于系统调用返回，不能提前关闭已交给系统的副本。
- [本机检查](native/service_probe.cpp)先投递 32 个未连接 UDP 套接字，再逐个等待。保护副本后，在原件上用 `connect` 和 `getsockname` 检查源地址恢复到原选路，不发 UDP 包。另以未保护套接字确认测试路由仍生效。之后仅在每次本机 TCP 检查时接受一次核心回调，仍须绑定回环源、验证双向数据和 TUN 计数。
- 停止立即拒绝新请求并唤醒等待线程。拆除 TUN 和引擎后，最多异步等约 2 秒确认核心已释放回调、线程安全函数已终结且所有副本已归还。排空失败仍尝试销毁系统 VPN，清理未确认时不能自动再启动。
- MatePad：连续 4 轮，3 次主动停止、1 次满 60 秒自动停止。128 个 UDP 原件通过选路检查；各轮分别完成 4、3、12、6 次**串行** TCP 回显。每轮均观察到保护队列排空、系统 VPN 销毁、原路由恢复、测试接口和扩展进程退出。随后覆盖恢复普通包，复查一次性系统诊断。未验证远端中继、DNS 解析或并发 TCP 吞吐量。

## R3 默认网络监听

- 在限时实验进入运行态前，[网络监听](entry/src/main/ets/extension/NetworkMonitor.ets)先注册再读取[非 VPN 默认网络](entry/src/main/ets/extension/NetworkSnapshot.ets)，经同一[监控流](entry/src/main/ets/extension/ServiceClient.ets)向核心发送 `network.update`。初次更新必须收到空对象回执。监听止于本次隧道，不申请切网，不将网络标识、接口或 DNS 地址写入诊断日志。
- 事件合并、网络切换与[无法确认的读数](research/network-and-references.md#dns接口与断网)按不同情形处理。停止时立即废弃在途读取，等待监听注销后再拆 TUN。注销超过 1.5 秒或失败时仍回收隧道，但标记清理未确认，不能自动重启。
- MatePad 默认网络保持不变，连续 4 轮分别通过 3、3、12、6 次本机回显，其中第 3 轮满 60 秒自动停止。每轮各一次注册、上报回执和注销，注销均先于 `tun.stop`，测试接口、路由和扩展进程均已退出。实验未设置系统 VPN DNS 或 TUN DNS，未发外部解析请求；切网、断网恢复及解析结果未做真机验收。
- 恢复同签普通包后，首次一次性系统检查在 TCP 收发前后出现 `rxDropped` 增长，判为失败；同包再做 4 次均通过。5 轮没有网络监听事件，结束后未见测试路由、接口或扩展进程残留。该计数是[多类丢包之和](../concord/crates/tun/src/stack/stats.rs)，不能由一次差量判定来源，未放宽检查。

## R3 本机规则命中验证

以下为 R3 单节点实验的历史结果。当前限时测试见 [R4 本机代理组切换](#r4-本机代理组切换)。

- 限时实验在首个 TCP 请求前通过 [`connection.watch`](entry/src/main/ets/extension/ServiceClient.ets) 确认没有旧连接。每次[原生探针](native/proxy_probe.cpp)只把本次客户端的源端口返回扩展内存，不保存端口、连接明细或流量内容。系统一次性检查不订阅该流。
- 回显和 TUN 统计通过后，还必须由[同一条核心连接](entry/src/main/ets/extension/ConnectionProof.ets)证明 `192.0.2.1` 的该端口经 `Tun` 接入、目的为 `192.0.2.2:18080`、命中第 0 条 `IPCIDR` 规则及 `LOCAL-CHECK` 代理链，双向最终各 32 字节并正常结束。证据可以早于原生回执到达，最多额外等 1.5 秒。不是按配置文本推断命中，也不是在发送前判定命中。
- MatePad 同签实验包 4 轮依次完成 3、3、12、4 次回显，第三轮满 60 秒自动停止，其余主动停止。每轮先通过 32 路 UDP 保护，22 次回显均在 `proxy_verified` 后出现 `rule_verified` 才计数；首个命中早于 `vpn_verified` 和网络监听注册。各轮先注销监听，再停 TUN、排空保护队列、销毁 VPN，原路由恢复，测试接口与扩展进程退出。
- 恢复普通包后，实验入口消失，一次性系统隧道检查通过，未出现网络监听或规则命中事件。以上只覆盖本包、测试 `/32` 和绑测试 TUN 的发起端。回环 HTTP CONNECT 端不向外转发，不能据此认定未绑接口的应用、DNS 或远端代理可用。

## R4 本机代理组切换

仅 `-ServiceLab` 的 60 秒测试使用[双节点配置](entry/src/main/ets/extension/LabSelector.ets)。普通包与一次性诊断不切换。两个 HTTP CONNECT 监听端在回环地址独立分配端口；只有本应用到 `192.0.2.2/32` 的请求走 `GLOBAL` 手选组，其余拒绝。禁用组 UDP、周期测速与规则解析，不读取用户配置。未测试外部节点、真实订阅或全设备接管。

1. [扩展](entry/src/main/ets/extension/EngineCheck.ets)先核对空连接快照，再检查[完整组结构](entry/src/main/ets/extension/ProxyGroups.ets)。第一轮用默认 `LOCAL-A`，不写选择。自动模式下串行固定 `LOCAL-B`、传空字符串清除固定选择回到 A，再循环。两次检查之间等待 5 秒。
2. 每次改变都必须同时取得 `proxy.select` 的 `changed:true` 与严格递增的正安全整数 `seq`，以及 `proxy.watch` 中精确匹配的整组更新。二者可乱序，不能混用回执序号与订阅批次序号。请求限时 3 秒，回执后至多再等 1.5 秒。丢失、重复、乱序批次和非预期变更均停止，不重放。
3. 切换前后确认测试仍有效且路由正确。由对应的原生监听端完成随机回显并通过统计检查，再核对[连接事件](entry/src/main/ets/extension/ConnectionProof.ets)中的源端口、规则、双向各 32 字节与完整代理链 `[LOCAL-A 或 LOCAL-B, GLOBAL]`。仅收到回执、仅看到组变化或仍走旧节点都不计数。
4. 正常停止或到期打断切换时，仅保留已验证的次数；不在停止途中追加一次选择。`profile.store-selected:false` 不代表没有持久化写入：[核心](../concord/crates/engine/src/engine/proxies.rs)可将已接受的选择记入配置头。测试只使用独立的 `filesDir/local-service`，下次重新应用完整合成配置并核实起点 A，不把该行为当作用户选择的回退机制。

**R4-1 自动轮换实测（MatePad）**：5 轮满足严格采样条件，共 25 次（4、12、4、3、2）。其中一轮自动到期；一轮在第二次成功约 5.09 秒后停止，第三次切换被取消，终态仍为 2。各轮已核对清理、路由和扩展退出。另有一轮第三次验证后约 4 ms 即请求停止，观察到 `running=2 → stopping=3 → idle=3`，没有采到 `running=3`，不计入上述 5 轮。恢复普通包后两次单轮检查通过。

### 一次性检查偶发丢包的边界

另用同基线的临时诊断包在 MatePad 跑 10 轮，只在[核心收包丢弃点](../concord/crates/tun/src/stack/driver/dispatch.rs)记录静态分类，不记录报文或地址，不改计数和判定。每轮建接口时均见两条 IPv6 多播丢弃；9 轮通过，唯一失败轮在两次套接字保护之间多见一条同类记录，随后报 `stats_failed.drop`。特征为 8 字节逐跳头后跟 ICMPv6 类型 131、132 或 143，符合 MLD 报告或离组消息特征，未做完整协议校验。仅配置 IPv4 单目标且 `isIPv6Accepted:false` 仍能观察到接口控制流量。

该证据不追溯解释其他失败。[上游统计](../concord/crates/tun/src/stack/stats.rs)将多种丢弃合并为 `rxDropped`，公开接口不能证明某次增量全是控制包。正式源码不含诊断探针，不扣减、不设宽限、不以延时或重试换取通过。后续需要可验证的细分计数及混合丢包反例。

## R4 原生手选与批量回归

[诊断页](entry/src/main/ets/pages/ProbeView.ets)在限时测试运行时提供「自动」「节点 A」「节点 B」。按钮选中态表示扩展接受的模式，验证中另显示进度；「已验证」只取实际通过回显和规则检查的节点。停止键始终在选择区之前。换页返回读取当前状态，不以页面缓存恢复选择。

- [控制端](entry/src/main/ets/service/ServiceLink.ets)每次只发一个请求。连续操作只保留最新待发选择，停止清空队列；丢回执后用 `Attach` 确认，不重放选择。扩展仅在相同实例、代次、空票据且仍运行时接受选择。
- [协调器](entry/src/main/ets/service/TunnelCoordinator.ets)切入手动模式立即验证，重复点击同模式不追加任务。每 5 秒复查固定节点，只有叶节点变化才写核心选择。返回自动从最后通过的节点算起，等 5 秒再轮换。在途验证不并发，不延长 60 秒时限；停止或到期后的迟到结果不计数。
- 普通包与实验包都在回收时检查原路由，即使握手后的数据检查失败也要执行。路由恢复不能抵消系统销毁失败。

**R4-2 同批包验收**：ARM64、x86_64 各构建普通包和实验包，ARM64 两包同签验签。MatePad 使用同一实验构建，先验进程内核心和合成配置回退，再组合验证以下场景。表中每个字母都对应实际回显、匹配的节点和完整规则证据，不是按钮点击记录。

| 场景 | 通过序列 | 同轮核对 |
| --- | --- | --- |
| 手选 B、重复 B、切 A、恢复自动 | `ABBBAB` | 固定期间重复复查，自动后转 B，主动停止 |
| 固定 B、进入本地配置、返回、切 A | `ABBBBBA` | 离页仍复查 B，返回未重启，主动停止 |
| B/A 交替点选 20 次 | `ABABABABABABABABABABAA` | 最终 UI 和真实连接均为 A，随后复查 A |
| 固定 B、恢复自动、等待到期 | `ABBABABABABA` | 自动段连续轮换，到期自行回收 |

四个完整场景共 47 次。每轮核对按钮不重叠、终态 UI 计数、注销网络监听、停止 TUN 与引擎、排空保护回调、销毁 VPN、恢复路由以及扩展退出。首批脚本曾将手动期间按期复查 B 判为多余：手选轮到 `ABBB` 中止，另一到期轮实际为 `ABBBABABABABA`，两轮不计入表中。改为按操作阶段核对，未放宽产品阈值。恢复普通包后核心、系统隧道及无实验入口检查通过。本轮未在模拟器复跑，也未验证服务的用户配置持久化。

## R4 代理流量与前后台回归

实验包运行时显示本次上传、下载（B）和速率（B/s）。[监控客户端](entry/src/main/ets/extension/ServiceClient.ets)向 Concord 请求 `traffic.watch({onlyProxy:true, credit:0})`，取首答后按请求 `id` 取消。首次本机回显前记下基线，之后只取 `totalUp`、`totalDown` 的差值，不重置引擎，不从验证次数推算。它不是网卡总量、套餐用量或下载测速。

- [协调器](entry/src/main/ets/service/TunnelCoordinator.ets)只在收到有效的运行中 `GetSnapshot` 后异步采样，最多每秒一次，不并发。读取不阻塞控制回复，结果随后续快照返回；切换时计数和回显次数可能暂不同步。非运行状态和清理回执不带流量。异常、回退或超时进入现有失败回收路径。
- [入口](entry/src/main/ets/entryability/EntryAbility.ets)通知前后台变化，诊断页独立通知挂载与卸载。两者都满足才持续轮询。切后台不打断已申请的启动握手，也不停止扩展。重连、切页返回或恢复前台后须有两个新的采样时刻才显示速率；未采到显示「—」，采到零增量显示 `0 B/s`。只传单调时刻和两个计数，不传连接明细或写流量日志。

**R4-3 同批包验收**：双 ABI 各构建普通包及实验包，ARM64 同签验签。MatePad 用同一实验包先验进程内核心和合成配置回退，再跑下表。每次成功回显均有节点和规则证据。末列列举的是页面取样，不是停止时的最终总量。

| 场景 | 验证次数 | 页面核对（每个方向） |
| --- | ---: | --- |
| 自动轮换，回桌面 6.5 秒再返回 | 5 | 返回时第 3 次 96 B、速率「—」，第 4 次 128 B、31 B/s |
| 固定 B，回桌面、返回、切配置页再返回、恢复自动 | 11 | 两次返回分别为 160、256 B，速率均为「—」，第 10 次 320 B |
| 手选、重复点选、恢复自动 | 9 | 第 8 次 256 B |
| 离页后仍复查 B，再切 A | 8 | 第 6 次 192 B |
| B/A 交替点选 20 次，最终 A | 23 | 第 22 次 704 B |
| 手选 B 后恢复自动，等待 60 秒到期 | 13 | 第 5 次 160 B |

共 69 次回显，31 份页面读数；每组至少一次读到双向各 `32 B × 已验证次数` 且有速率。逐组核对终态、路由恢复、扩展退出和停止后隐藏读数。同签恢复普通包，验证核心、系统隧道和无实验入口。早期构建另有一次在退后台前报 `stats_failed.drop`，两次回前台首次取样已显示 `0 B/s`，均未计入表中；改用 `UIAbility` 回调后整批复跑，未放宽丢包判定。未测公网、功耗、系统冻结或进程被回收后的前台表现。

## R4 原生首页与配置切换

普通包在同意声明后进入[首页](entry/src/main/ets/pages/Dashboard.ets)。只展示选中草稿的名称、配置库版本、内联节点、策略组和规则数。**选中仍是未启用**。空库时从「本地配置」导入；有多份时可在首页直接切换。ARM64 的「连接诊断」独立于草稿，仍用内置样例；实验包保留原诊断主页。

- [首页和配置页共用的状态](entry/src/main/ets/pages/ProfileLibrary.ets)与当前窗口同寿命。首次读取合并，切页不重复解密；[选择器](entry/src/main/ets/pages/ProfileSummary.ets)按展示时的编号和修订提交，不按当前行号猜测。换项须收到所选编号、递增一版且目录与名称一致的回执才换摘要。存储出错撤下摘要，等用户重试；普通输入或离线检查失败不丢当前项。
- [返回键](entry/src/main/ets/pages/Index.ets)和 Esc 优先关闭确认，写入中不能退页。普通包诊断中返回先请求取消，停止中留在当前页；超时未确认不当作已停止。再次进入可查看终态，不自动重启。实验包限时服务不因返回而被一次性检查的取消逻辑终止。

**R4-4 同批验收**：ARM64、x86_64 各构建普通包与实验包，ARM64 同签验签。主机 Node 477/477，Flutter 分析及 9 项相关测试通过。设备操作如下，分辨率单位为 px。

| 环境 | 同一套包内交叉验证 |
| --- | --- |
| 手机模拟器 · 普通包 | 保留数据覆盖后，首页恢复已命名的第 2 份（版本 4）。1280 × 2832 与 2832 × 1280 往返，查看声明、首页换项、离线检查、换入组引用异常的草稿、检查失败、恢复上一版并复检、配置页切回第 2 份。取消导出、删除确认中旋转及返回，再确认删除至空库。 |
| PC 模拟器 · 普通包 | 首次复述、空库、系统选择器导入两份、首页切换。2090 × 1394 → 1368 × 920 双列 → 1366 × 920 单列 → 2200 × 723 → 最小 608 × 456。Home / End 到达两端，查看声明、进入配置，删除确认中放大至 1900 × 1280，Esc 取消后仍为版本 3。两页切换、离线检查、删除至空库。两端均核对合成文件原件未变。 |
| MatePad · 实验包 | 核心检查和合成配置回退后，同一包连续做后台返回、固定与自动混合、手选重复、切页重连、快速点选和 60 秒到期。分别 5、11、9、8、23、12 次回显，共 68 次，另核对 30 份流量读数，每轮都检查节点、规则、停止及系统资源释放。 |
| MatePad · 恢复普通包 | 首页到配置、声明再返回；进诊断做核心和系统隧道检查，系统返回后再进，仍显示通过。回桌面无测试接口、路由或 VPN 扩展进程。未碰个人配置。 |

早期手机构建另验过遗留明文草稿拒绝读取与覆盖、错误重试及声明返回。此次没有测量真实设备帧率或功耗，未启用用户订阅，也没有用模拟器推断设备 VPN 行为。

## R4 本机时延与组合回归

仅 ARM64 实验包的 60 秒检查显示「本机时延」。它测量 Concord 经对应的回环节点收到本机 HTTP 响应的时间，不是公网延迟、带宽或 VPN 往返时间。普通包没有该原生入口。

1. [扩展](entry/src/main/ets/extension/EngineCheck.ets)先完成本轮选择、TUN 随机回显和连接证明。[监控客户端](entry/src/main/ets/extension/ServiceClient.ets)再对已确认的叶节点请求 `delay.test`，目标固定为 `http://192.0.2.2:18080/generate_204`，`expected: '204'`、限时 1500 ms。合成配置禁用 `unified-delay`，避免第二次 HEAD。
2. [本机监听端](native/proxy_probe.cpp)核对回环来源、[受保护套接字](native/service_probe.cpp)的端口、CONNECT 目标和同一连接上的 HEAD 请求，限时 2 秒，仅应答 204。核心的正数结果不单独证明状态码匹配。监听成功、节点名和 URL 一致、数值为 1～1500 的整数、路由仍正确，才同步发布次数、节点和时延。此探针不另算一次 TUN 回显。
3. [控制快照](entry/src/main/ets/service/ControlProtocol.ets)在同一次数下不得换值；检查中显示「—」，停止后清零并移除时延行。关闭时取消未完成的请求，等原生任务退出再回收隧道。主机组合覆盖乱序、超时、回执缺失、快速改选、并行流量采样；[延后第二次响应](test/engine-service.test.mjs)，交叉验证停止、到期、采样失败及系统销毁成败。销毁不明时不接受重启。

**R4-5 同批验收**：ARM64 与 x86_64 各构建普通包和实验包，ARM64 同签验签。Node 498/498、Flutter 分析及 9 项相关测试通过。MatePad 用同一实验包先做进程内核心检查、合成配置回退，再连续执行以下组合。每次检查逐条核对回显、时延、节点、规则的事件顺序；末两列为页面采样数，不是全部探针的统计。

| 场景 | 成功检查 | 流量读数 | 不同检查次数下读到的时延 |
| --- | ---: | ---: | ---: |
| 退后台再返回 | 5 | 3 | 3 |
| 手选、自动与前后台混合 | 10 | 7 | 6 |
| 固定、重复点选再恢复自动 | 9 | 8 | 5 |
| 切到配置页再返回 | 8 | 5 | 4 |
| 快速交替点选 20 次，最终 A | 23 | 4 | 3 |
| 手选后自动轮换至 60 秒到期 | 11 | 3 | 3 |
| 总计 | 66 | 30 | 24 |

页面采到的 24 个值为 5～21 ms。六轮结束后均核对路由恢复和扩展退出；最后装回普通包，复测首页、配置、声明、核心检查、一次性系统隧道、返回及重进。未使用订阅，未验证 `delay.run`、公网或真实节点。

## R4 离线节点与策略组

普通包有本地草稿时，从首页打开[节点与策略组](entry/src/main/ets/pages/ProxyView.ets)。按文件顺序显示编号与类型，每页最多 12 条。点开有静态成员的组，返回按钮、系统返回或 Esc 先回该组所在页，再回首页。**浏览和切换草稿都不启用代理**，这里没有运行中选择、测速或在线状态。

- 组的条目数只统计 `proxies` 列表，缺省或空列表为 0；不是列表、含空项或非标量时显示「—」。重复项保留，组引用只标编号，不递归。前向引用可解析；自引用可见不代表配置有效。`GLOBAL` 和找不到的引用标为未解析，不下载或展开 `use` 中的提供者。
- [Rust 读取](profile/src/vault.rs)沿用配置锁、修订及当前选择校验，在 [YAML 预检](profile/src/inspect.rs)中收集[指定页](profile/src/inventory.rs)。成员名只用于文件内匹配。回复只含分页标识、类型、编号、计数及已知内置项，不含自定义节点名、组名、地址或凭据。未知类型统一显示「其他类型」。不改变存储格式或应用权限。
- [接收端](entry/src/main/ets/profile/ProxyInventory.ets)复核页头、数量、编号和类型。[页面状态](entry/src/main/ets/pages/ProxyBrowser.ets)一次只读一页，连点只补读最新请求。离页或更换草稿后忽略迟到的成功和失败；当前读取失败时允许重读配置库。

**R4-6 组合回归**：API 26 三类模拟器使用同一份 x86_64 普通包，系统文件选择器导入合成 YAML，主样本含 25 个节点和 13 个组。窗口尺寸单位为 px。

| 环境 | 连续操作与结果 |
| --- | --- |
| 手机 · 1280 × 2832 ↔ 2832 × 1280 | 切换节点与组、滚动、旋转、检查零条目和不可计数组、打开第 13 组；从详情返回仍在第 2 页。切换两份草稿后依次删除，空库不再显示入口。 |
| 平板 · 2880 × 1920 | 跨页查看 14 个成员，换到第 4、11 组。重名导入被拒后原列表可读；替换为单节点无组配置，再恢复上一版，重新核对组内置项。另在保留旧数据的实例确认拒读未加密草稿，未清除其数据。 |
| PC · 2090 × 1394 → 1368 × 920 → 1366 × 920 → 2200 × 900 → 608 × 456 → 1600 × 1350 | 同窗双列切单列，缩放保留成员分页。核对前向、自身和重复引用、未知类型、内置项及未解析项；最小窗口可滚动、用键盘返回原组页，再查看末页节点。 |

ARM64 与 x86_64 的普通包和实验包均构建通过，两份 ARM64 包均另行签名并验签。主机 Node 508/508，配置库 Rust 默认与全特性各 83/83，Clippy、Flutter 分析及 9 项相关测试通过。未读取真实订阅，未在真机上运行新页面。主机测试另覆盖 20 次快速切换、旧回执、关页重进、修订不符和异常分页。运行中的 `proxy.watch`、`proxy.select` 及批量 `delay.run` 不能用这组离线结果验收。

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

## 在主机重跑回归

从仓库根目录运行，沿用上文的 `$cli`。无需签名、设备或安装 npm 依赖。Rust 首次构建需拉取锁定依赖，缓存齐全后可追加 `--offline`。
[事件测试](test/probe.test.mjs)、[扩展测试](test/extension.test.mjs)和[引擎测试](test/engine.test.mjs)用 SDK 自带 TypeScript 转译实际的非 UI 代码，
替换系统 Kit、时钟和核心，覆盖事件过滤、启停交错、响应校验、配置回退、句柄、保护回调、统计差值和收发异常。
R1 还覆盖[控制协议](test/control.test.mjs)、[协调器](test/coordinator.test.mjs)、[持有与回收](test/engine-service.test.mjs)、
[状态流](test/monitor.test.mjs)和[页面重连](test/service-link.test.mjs)。R2 覆盖[导入](test/profile-import.test.mjs)、[明文另存](test/profile-export.test.mjs)、[桥回复](test/profile-store.test.mjs)、[受限派生与完整加载](profile/src/candidate_tests.rs)、[只读检查与并发](profile/src/store_tests.rs)、[加密草稿、丢回执和删除恢复](profile/src/vault_tests.rs)、[回执与恢复记录](profile/src/journal_tests.rs)、[扩展事务和故障注入](test/apply-transaction.test.mjs)以及 YAML 边界。R3 覆盖[平台宿主的并发、超时和停止](test/platform-host.test.mjs)、[默认网络事件、过期读取和注销](test/network-monitor.test.mjs)、[核心订阅与协议](test/monitor.test.mjs)以及[连接证据与原生回执匹配](test/connection-proof.test.mjs)。R4 另验[双监听端与清除固定选择](test/engine-service.test.mjs)、[回执与增量的先后顺序及异常](test/monitor.test.mjs)、[停止与到期](test/coordinator.test.mjs)、[手选合并、丢回执与重连](test/service-link.test.mjs)及[旧快照拒绝](test/control.test.mjs)。[流量组合](test/service-link.test.mjs)在换页和切后台两种情况下，分别叠加连续选择、丢回执及停止或到期，核对可见期间速率和后台停采。
首页补测[共享读取、并发切换和过期回执](test/profile-library.test.mjs)以及[诊断取消、重进和超时](test/probe.test.mjs)。另用[中英文声明](test/consent.test.mjs)和[键盘事件](test/scroll-keys.test.mjs)测试预编辑、匹配和翻页分发。以下命令不含独立沙箱与原生替身实验。

~~~powershell
$env:HARMONY_CLI_HOME = $cli
& "$cli/tool/node/node.exe" --test ohos/test/*.test.mjs
cargo +1.100.0 test --locked --manifest-path ohos/profile/Cargo.toml --target-dir build/ohos/profile
cargo +1.100.0 test --locked --manifest-path ohos/profile/Cargo.toml --target-dir build/ohos/profile --all-features
~~~

## 后续实现顺序与验收条件

### 1. 补齐设备验收与进程生命周期

1. 使用与 `org.flclash.harmony.dev` 和测试设备匹配的调试签名，签名材料留在仓库外。补验手机和 PC 实机、分屏、折叠态、
   不同输入法、辅助功能放大、明暗切换、重启后的声明状态及 120 Hz 拖窗帧耗时。未同意当前版本或未主动发起测试时，不应启动核心或触发 VPN 授权。
2. 由设备使用者处理系统弹窗。按 [VPN 扩展指南](https://github.com/openharmony/docs/blob/master/zh-cn/application-dev/network/net-vpnExtension.md)
   补验首次允许、拒绝、取消、超时和撤权，核实停止后扩展实际退出。已授权连续检查的结果不能替代这些场景。
3. 补验调用进程退出、扩展进程复用和异常回收。一次性检查和限时实机验收都只观察到扩展每次新建，不能据此假设系统总是新建进程。
   持久连接时只允许扩展持有核心、平台回调和 VPN 连接。UI 重建只重连和读状态，不启动第二份核心。
4. [嵌入契约](../concord/.agents/embedding.md)规定 `concord_start` 每进程只构造一次，失败也不在原进程重试。
   R1 使用自管控制通道。仅作后续方案对照：若采用核心现有 IPC，扩展监听权限 0600 的 Unix 套接字，UI 主动连接，
   与桌面方向相反。每次启动用新的安全随机 128 位令牌（32 个小写十六进制字符），通过受保护的通道交付，不写日志或命令行。
   [监听器](../concord/crates/ffi/src/listen.rs)成功监听后再 `concord_listen_stop` 是终态，原进程再监听返回 -7。
   若系统复用进程，须先解决重新监听与鉴权更新，不靠强杀进程。结束 UI 会话不等于停止 VPN。

### 2. 打通一份本地 YAML 的完整连接与停止

[合成草稿交付](#r2-实验包配置回退)已验证这台已解锁的 MatePad 上两个进程能共读 EL4 实验目录，不代表锁屏后也可以。不能共读时拒绝应用，不经公共事件传配置。下一步按[存储边界](research/profile-storage.md)补测带密码锁屏、重启、断电及备份恢复。只有这些副本都能受控写入、恢复和回收后，才允许扩展接收用户明确选择的本地配置。

1. 扩展内持久会话先 `core.hello`，再 `core.init({home})`。使用私有目录，按需复制 [GEOIP 与 GEOSITE](../assets/data/)。
   配置和核心保存的已接受配置都可能含凭据，不输出原文，不放公共目录。
2. 在任何可能出站的操作前注册 [`concord_set_platform_host`](../concord/bins/ohos/src/platform.rs)。
   只有系统确实通过 `blockedApplications` 排除了本应用才能使用空 `protect`；它不能与 `trustedApplications` 同时配置。
   已验证实验包的批量 UDP 选路和串行 TCP 回调。产品实现还要验证并发核心拨号、背压、取消和会话切换，并逐个等待 `VpnConnection.protect(fd)` 成功；不阻塞 ArkTS 线程，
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

### 3. 共享客户端与原生服务对接

直接使用上游[首页](../lib/views/dashboard/dashboard.dart)、[导航](../lib/providers/state/navigation.dart)与[代理操作](../lib/providers/actions/proxies.dart)。下一步在 `CoreBackend` 边界把运行核心交给扩展，用同一套 API 取回状态和回执，禁止 UI 与扩展同时持有运行核心。启动、断开、模式、连接、流量、测速与日志都要用实际服务核对。

订阅更新、扫码、深链、覆写、编辑器和备份恢复按原版操作逐项验收。发布前另验 Release 构建、签名、商店权限、真机性能及 [GPL-3.0](../LICENSE) 与所用依赖的分发要求。
