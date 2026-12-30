# 共享 Flutter 客户端 · HarmonyOS NEXT

[迁移取舍](../research/flutter-migration.md) · [上游同步手册](../research/upstream-sync.md) · [独立原生诊断包](../README.md)

这是**未签名 Developer 包** `org.flclash.harmony.flutterlab`。直接启动上游 [main.dart](../../lib/main.dart)、`Application` 和 `HomePage`，使用鸿蒙 Stage 与 CPF-Flutter 引擎，不需要 Android 环境，也不把原版页面另写一份。当前可验证原版界面、本地配置和同进程 Concord 会话，**不能接管系统网络**。不要把原生诊断包的签名、数据或 VPN 授权当作本包的能力。

## 构建

从仓库根目录使用 PowerShell 7。先按[原生工具准备](../README.md#构建未签名开发包)检出含子模块的工作树，准备 Windows x64、MSVC、Git、[Concord 的 Rust 1.100.0](../../concord/rust-toolchain.toml) 的两个 OHOS 目标，以及华为 Command Line Tools 26.0.1.450（SDK 26.0.1.130 / API 26）。普通包还需要 [native 插件的 Rust 1.99.0](../../plugins/native/rust/rust-toolchain.toml)，两者独立锁定。不需要先构建诊断包。

使用独立的 [CPF-Flutter 3.50.0+ohos-0.0.1-pre](https://gitcode.com/CPF-Flutter/flutter_flutter/tree/6a06546f5753d1f8f8e30b7d59e3a8a376b5e0a9)，Dart 3.14.0，引擎与 HAR 固定为 `d55dc4bdf08dd31de6cb88fd8e56c8bccea7656b`。根项目仍用其自身的 Flutter 3.50.3，**不要在根目录运行 CPF 的 `pub get` 或 `create`**。以下路径以仓库旁的工具目录为例；已有 SDK 时跳过克隆。

```powershell
rustup toolchain install 1.99.0 --profile minimal
rustup target add --toolchain 1.99.0 x86_64-unknown-linux-ohos aarch64-unknown-linux-ohos
$env:HARMONY_CLI_HOME = (Resolve-Path ../cli-26.0.1.450/command-line-tools).Path
$env:FLUTTER_GIT_URL = 'https://gitcode.com/CPF-Flutter/flutter_flutter.git'
git clone --depth 1 --branch 3.50.0+ohos-0.0.1-pre --single-branch $env:FLUTTER_GIT_URL ../cpf-sdk-350
$env:CPF_FLUTTER_ROOT = (Resolve-Path ../cpf-sdk-350).Path
$cpf = "$env:CPF_FLUTTER_ROOT/bin/flutter.bat"
$node = "$env:HARMONY_CLI_HOME/tool/node/node.exe"
& $cpf --no-version-check precache --ohos
./ohos/flutter/build.ps1 -Abi x86_64
./ohos/flutter/build.ps1 -Abi arm64-v8a
./ohos/flutter/build.ps1 -Abi arm64-v8a -Aot
```

两个目标依次构建。`-Tools` 和 `-Flutter` 可以代替环境变量。首次构建需要下载 Cargo、Pub、引擎和 [SQLite 3.54.0](https://www.sqlite.org/2026/sqlite-amalgamation-3540000.zip) 等依赖。SQLite 按 SHA-256 校验，再由 NDK 编译。`-Offline` 要求已有 SQLite 源码压缩包，并启用 Cargo 和 Pub 离线解析；不等于禁止所有工具联网。

| 目标 | 仓库内输出 |
| --- | --- |
| x86_64 模拟器 | `build/ohos-flutter/x64/FlClash-Flutter-x86_64-unsigned.hap` |
| ARM64，安装前须另签名 | `build/ohos-flutter/arm64/FlClash-Flutter-arm64-v8a-unsigned.hap` |
| ARM64 AOT，未签名 | `build/ohos-flutter/arm64/FlClash-Flutter-AOT-arm64-v8a-unsigned.hap` |

[脚本](build.ps1)默认调用 `flutter assemble`（`lib/main.dart`、`DEVELOPER=true`、Debug），安装同架构的本地 HAR，执行 Hvigor、ArkTS 检查和解包验收。只有包名、版本、权限、设备、窗口、资源、原生资产和四份 ELF（Flutter、Concord、SQLite、`libnative.so`）均通过才替换同架构旧 HAP。除引擎外还逐库比对打包前后的 SHA-256。版本名与构建号须在根 `pubspec.yaml`、`AppScope/app.json5` 和最终 HAP 中一致。默认清理本次构建副本，保留成品和校验过的 SQLite 压缩包。该目录仅作构建用途，不放手写文件。

`-Aot` 仅适用于普通 ARM64 Developer 包。使用相同上游入口和 `DEVELOPER=true`，CPF 编译 `ohos_aot_bundle_release_ohos-arm64`，Concord 采用仓库原有 Cargo release 配置，Hvigor 使用 release 模式和匹配的 HAR。核验清单 `debug=false`、五个 ELF、固定引擎 SHA-256 及 `libapp.so` 的 Dart 数据、代码与构建标识，拒绝混入 JIT 快照。不会覆盖 Debug 产物；两者包名相同，不能作为不同身份并装。通过编译和解包不表示已验收真机运行、商店签名或 VPN。

## 设备与输入

在编辑器中切换桌面与触控时，仅结束旧模式的指针序列和点击识别；窗口只改变宽度时继续拖选。已有选区、输入法组合文本、草稿和撤销历史由原控制器保留。

[EntryAbility](EntryAbility.ets) 读取 `deviceInfo.deviceType === TYPE_2IN1` 和 `Window.isInFreeWindowMode()`，监听 `freeWindowModeChange`。两者任一为真就启用桌面交互，包括滚动条、文字选择、悬停、拖动及点击区。回前台复查当前窗口，补上后台错过的模式变化；首次取窗或监听失败时在此重试。复查失败不覆盖当前窗口最后一次已知状态，新窗口未知时仅使用电脑标识。系统普通悬浮窗不等同于自由多窗，平板横屏也不是电脑标识。使用系统标题栏，不调用 Windows 窗口插件或 Helper。

[窗口桥](ohos_window.dart)在启动前接收事件，旧引擎清理不会解绑新引擎的窗口、文档和配置链接通道。重新初始化或切换自由多窗后，迟到的初始查询不会覆盖当前模式。Prism 和主题使用同一份模式值。页面选择与排版仍由上游 [布局](../../lib/common/layout.dart)、[视图状态](../../lib/providers/app.dart)和[导航](../../lib/providers/state/navigation.dart)决定，不能把电脑强制锁在宽屏：

| 窗口逻辑宽度 | 上游导航 | API 26 电脑模拟器实测例子（物理像素，标准代理标签页） |
| --- | --- | --- |
| ≤ 600 | 浮动底栏 | 608 × 1404、699 × 1585：2 列 |
| > 600 且 ≤ 840 | 图标侧栏 | 1459 × 1459：3 列 |
| > 840 | 可展开侧栏 | 2090 × 1394：4 列；3120 × 1955：6 列 |

首次创建配置时，桌面模式沿用上游电脑版的默认卡片列表，触控模式使用手机默认列表。切换模式或缩放不改已保存的顺序。系统开关按真实平台过滤，鸿蒙显示 VPN 卡而非 Windows 的系统代理和 TUN 双开关。

[仪表盘](../../lib/views/dashboard/layout.dart)和导航的断点不同。扣除侧栏、考虑文字缩放后，内容区逻辑宽度不足 640 用单列，640 至不足 860 用双列，860 起用四列。首次进入四列的窄区间（不足 1040）或可用高度不足 824 时采用紧凑布局。高度也决定底部显示连接表还是摘要。标准代理列表按可用宽度独立算列数。

- [CPF Widget 测试](../test/desktop_test.dart.in)：在同一个测试引擎中分别传入 Windows 和 HarmonyOS 平台参数，依次用 1440 × 900、800 × 900、620 × 700、320 × 697 逻辑尺寸再回到宽窗。对比状态卡、出站模式、适用的网速卡及连接表的位置与尺寸，单独检查系统开关。不是两台设备的像素比对。
- [同宽切换输入](../test/input_controls_test.dart.in)：在 CPF 主机测试中，把输入框和可选文本放入已经滚动的长列表，不调整窗口尺寸，往返切换触控和桌面模式。检查滚动条、回弹、选区控件与光标同步切换，实际拖动仍能滚动，焦点、草稿、中文输入法组合区和滚动位置不因模式切换而丢失。另测连续三次变更后取最后一次。
- [连接、DNS 和 HTTP 列表](../test/input_controls_test.dart.in)：用合成记录验证原版列表在窗口宽度不变时切换模式。桌面悬停期间暂存新增行，切回触控立即放行。按流量排序的连接列表切入桌面时解除原有多指按压，迟到的抬起或取消事件不会结束新的按压。另验空搜索结果、恢复筛选、选中项和手动滚离末尾的位置。只在 CPF 主机测试，不涉及实际网络收发。
- [局部快捷键](../test/input_test.dart.in)：桌面模式下 Esc 沿用上游导航返回，编辑器优先处理输入法组合、补全、菜单、查找和未保存确认。Ctrl+W 调用已有的后台动作；长按不会重复关闭。切换到触控模式不重建页面、不注册系统热键。
- [文字输入与复制](../test/selection_test.dart.in)：桌面模式下 Tab 聚焦单行标题时全选，鼠标定位与多行不强制全选；副键复制后保留选区。触控仍走原有复制行为，密码框不提供复制和剪切。测试使用模拟剪贴板。
- [窗口生命周期测试](../test/flutter-host.test.mjs)：替身模拟手机、平板和电脑，覆盖错过通知、窗口服务暂不可用、重复回前台、切换引擎与销毁旧窗口。该测试不涉及引擎的画面恢复。
- [内存卡编辑](../test/desktop_test.dart.in)：界面和核心在同一进程时无法拆分进程 RSS，沿用上游的趋势图，不显示无效的分项切换。切换桌面交互不改变进程关系。对鸿蒙触控、鸿蒙桌面、Android 和 Windows 四种参数，分别在 320、800、1440 逻辑宽度点按移除或替换并完成编辑，检查设置入口和保存结果。
- [整页缩放回归](../test/desktop_test.dart.in)：从 1707 × 1043 直接还原到 320 × 697，再跨越 600/601、840/841 宽度和 823/824 高度等边界。中文经典样式配内存分项、中文与英文绽放样式配趋势图，各做 15 次窗口变化。每次检查视口先到的一帧、60 次 8333 微秒的测试时钟推进和稳定后的一帧，核对仪表盘实例不变，电源按钮未被压扁或挤出状态卡。测试时钟不代表真机帧率。
- [代理页实挂回归](../test/desktop_test.dart.in)：同一主页在 368 × 834、800 × 780、1100 × 500、1707 × 1043 与 320 × 697 间切换，核对标准布局实际首行、侧栏、底栏、定位与测速入口、选中徽标和页面实例。从展开侧栏直接恢复到最窄窗时，系统视口可能比导航状态先缩小一帧。[窗口适配层](ohos_window.dart)按当前视口限制侧栏占宽，给内容保留 320 逻辑像素，窗口更窄时则保留全部宽度。侧栏及动画、导航断点和代理列数仍由上游控制。
- API 26 电脑模拟器：同一进程实测物理尺寸 700 × 1586、1530 × 1480、2091 × 1020、3120 × 1955 分别显示 2、3、4、6 列。最窄窗口 608 × 1394 扣去 70 像素系统标题栏，Flutter 收到 608 × 1324，像素比 1.9。曾捕获电源按钮压窄；两轮复测停稳后四次约 176 × 175，尚不能证明动画逐帧无变形。

用 48 个合成直连节点在电脑模拟器缩放、切换「配置」和「代理」、重启，选中项保持。手机模拟器验证底栏切页、文件导入、另存字节一致与取消；平板模拟器验证深色、侧栏折叠、普通浮窗与全屏往返。电脑实际报告 `free=true`；平板自由多窗事件往返目前只有模拟测试。

**窗口恢复分设备验收**：API 26 电脑模拟器曾在约 2.7 秒后台后出现黑屏及着色器编译错误，短时返回则有成功记录。另一次测试中 Windows 记录模拟器进程自身崩溃，两者尚无共同归因。回归需对比恢复前后画面，包括侧栏图标、选中标记和操作区，不能只检查日志或等待窗口缩放后再截图。

API 26 MatePad 的普通 ARM64 Debug 包在 1840 × 2800 竖屏全屏下通过首次声明、侧栏打开「工具」、系统返回和「常规」禁用项检查。在「常规」和「主题」分别退至后台约 4.4 秒和 21 秒，均回到同一进程、窗口和页面；两次都出现渲染表面重建，未见着色器错误或黑屏。「主题」切到浅色再恢复自动，画面与选中标记相符。该轮没有连接 VPN，未覆盖真实自由多窗、标题栏关窗或后续的关窗编号改动。

普通包向窗口阶段请求 `setWindowRectAutoSave(true)`，由系统决定何时记忆与恢复。窗口或窗口服务临时异常（`1300002`、`1300003`）在回前台时最多补试两次，不重复提交未完成的请求，不支持该能力时不重试。只有桌面交互模式才监听 `windowWillClose`；[标题栏回归](../test/window_close_test.dart.in)检查实时读取「退出时最小化」，交给上游 `handleClose()`。最小化前保存偏好；同次点击共享结果，异步保存后必须匹配原请求编号才能收起窗口。已知的最小化失败或退出自由多窗会保留当前窗口。显式退出仍走上游清理；通道不可用或等待超过 10 秒则放行。Ctrl+W 保留 `handleClose(false)`，重复快捷键合并为一次最小化，不等待标题栏决策。系统拒绝后可重试；并发的标题栏请求若仍需最小化，必须保留自己的编号。系统返回仍交给 Flutter。

### 配置编辑器

普通包沿用[原版页面](../../lib/pages/editor.dart)、[code_forge](../../plugins/code_forge/) 和 [Rust 文本引擎](../../plugins/native/rust/src/editor/)。`RustLib.init()` 由原版绑定加载 `libnative.so`，不依赖桌面 Helper。编辑器与 Prism 共用窗口模式：电脑或自由多窗按桌面处理点选和补全，其他模式支持长按选词。切换时结束旧手势，不重建编辑会话。两种实验包及两种系统验收包均不引入此库。

- **API 26 电脑模拟器**：使用 48 个合成节点，打开运行时配置搜索 `name`，从 1/53 跳到 2/53。编辑本地配置、逐层保存，覆盖安装后注释仍在。验证自动闭合、撤销与重做，错误 YAML 被拦截，放弃修改后原配置未被覆盖。删去测试注释后折叠节点保存，重开仍能折叠和展开。
- **[CPF 主机测试](../test/editor_test.dart.in)**：320、800、1440 三种逻辑宽度分别从触控、桌面开始，来回切换，检查长按、补全、选区、焦点、草稿及撤销重做。另测 4 万行中英混排及 Emoji 的分段上传、GBK 和截断输入。这里使用 Windows 主机库，不代表平板真机的自由多窗、输入法或性能验收。

### 系统字体

普通包在[原版字体入口](../../plugins/native/rust/src/fonts/mod.rs)接入[鸿蒙字体读取](ohos_fonts.rs)。通过 NDK `native_drawing/drawing_font_mgr.h` 的 `OH_Drawing_FontMgr` 接口（API 12 起）枚举系统字体族，逐个复制有效的 UTF-8 名称并释放名称和管理器。跳过缺字占位族 `notdef`。排序、去重和隐藏项过滤沿用上游 `sort_families`，读取失败仍由[上游加载器](../../lib/common/system_fonts.dart)返回空列表。没有内置字体清单，也不读取系统字体文件。

API 26 电脑模拟器：进入「工具 → 主题 → 字体」，[原版选择器](../../lib/views/font_family.dart)能预览不同字形，搜索 `CoND` 只匹配 `HarmonyOS-Sans-Condensed`。选中后退出应用，覆盖安装新包并冷启动，主题预览和勾选保留。搜索 `notdef` 无结果，清空搜索后选择「默认」，主题页和勾选均恢复。这台模拟器显示 9 个已安装字体族，不含「默认」；数量随系统变化，不能用固定数量验收真机。

### 系统主题色

普通包通过[宿主](ProfileLinkEntry.ets)实现仓内 [dynamic_color](../../plugins/dynamic_color/lib/dynamic_color.dart) 的原通道。启动时读取系统资源 `sys.color.brand`；无完整 Android 调色板时返回空，读取颜色失败也返回空，由上游使用默认值。用户选择的配色仍优先。这里不监听系统主题色的实时变化。

## 开发包的边界

- [原生入口](EntryAbility.ets)提供目录、包信息、系统版本、后台与窗口通道。[文件桥](Documents.ets)通过 `DocumentViewPicker` 读写一个本地常规文件，最多 32 MiB，禁止覆盖非空目标。取消与失败分开返回。应用使用上游偏好文件与 SQLite，不读取另一个包的数据。
- [配置导出](../test/profile_export_test.dart.in)只在普通包处理上游计算的建议名。替换控制符和文件名禁用字符，对点开头或保留设备名加前缀。不改显示标签、内部文件名、扩展名大小写和字节；文档通道仍拒绝路径。
- [本地恢复](backup-projection.mjs)在系统选择器没有文件路径时直接读取已选 ZIP 的字节，在原有后台任务内使用内存流解压，不写第二份 ZIP。取消不提示，选择器报错只提示一次，两者均不发起恢复。路径与 WebDAV 入口共用原有暂存、版本检查、确认和应用流程。见[路径与字节对照](../test/backup_bytes_test.dart.in)。
- [后端](ohos_backend.dart)通过 `concord_start`、`FfiFrameChannel`、`CoreClient` 与 `RpcCoreApi` 接入真实核心，校验协议 1、OHOS、非特权身份与会话代次。重连只重建会话。UI 与核心同进程，内存卡只计一次进程 RSS。
- 普通包和 `-VpnOwnerCheck` 仅声明 `INTERNET` 与 `GET_NETWORK_INFO`：前者由 UI 进程观察默认网络，后者由扩展监听。两个模拟器实验包及 `-VpnCheck` 只声明 `INTERNET`。API 26 真机使用普通调试 Profile 安装含 `READ_PASTEBOARD` 的验收包时曾返回 `9568289`。保留系统文件选择入口；键盘输入不等于应用获准读取其他应用的剪贴板，跨应用粘贴导入仍待验证。
- 普通包沿用上游启动时的资源检查。声明流程通过并完成初始化后，应用每 20 分钟按上游设置检查到期资源，已启用自动更新的订阅可能访问网络。没有后台准时执行保证，Android 专用的崩溃降级机制也未移植。实验及验收包不挂载这两个更新入口。用合成配置验证，不要导入个人订阅。
- 保留上游 `CoreBackend` 与 FFI，只在鸿蒙后端协调启动、停止和重连。系统 VPN 必须由 `VpnExtensionAbility` 管理。核心放在哪个进程仍取决于真机验证，**同一产品不能同时运行两个 Concord**。见[进程边界](../research/flutter-migration.md#单核心与跨进程边界)。

### 普通包的启动与后台

[常规 → 启动与后台](../../lib/views/config/general.dart)保留上游的行和顺序。普通包投影把「自动运行」固定显示为关，开关和整行都不可点击；「按需运行」不能进入。页脚复用本地化文案「自动运行 / 按需运行：不可用」。两项不改写已保存的 `autoRun` 或 `excludeSSIDs`。

- 「自动运行」指打开应用时启动代理，不是开机启动或资源自动更新。[投影](project.mjs)让 OHOS 恢复时忽略 `autoRun`，VPN 偏好恢复和写入都强制 `enable: false`，请求启动会报告失败。切到桌面交互不会出现系统自启动选项。
- 「按需运行」依赖 SSID。OHOS 启动时跳过定位权限刷新，网络事件不提供 SSID，`readSsid` 返回 `null`，不能按 Wi-Fi 名称排除网络。
- 「退出时最小化」仍可切换。`background` 只向[宿主](EntryAbility.ets)请求最小化窗口，不保证后台保活。

用 [Node 设置测试](../test/flutter-startup-settings.test.mjs)核对启动条件和投影范围，用[投影测试](../test/flutter-projection.test.mjs)核对缺失、重复锚点会被拒绝。[CPF 组件测试](../test/startup_settings_test.dart.in)位于普通包副本的 `test/ohos_native/startup_settings_test.dart`，检查已存开、关两种状态、禁用语义和文案排版，点击禁用项和切换最小化后复查偏好。

## 网络与二维码导入

- 普通包的 [NetworkEvents](NetworkEvents.ets) 在启动、网络回调和回前台时复核默认网络。仅发送 Wi-Fi、VPN 网络是否存在和用于比较的上行标识，不取 SSID，不推断 VPN 归属，不改系统 DNS。复用上游 ConnectivityManager 与 200 ms 去抖。读取失败有限重试，不当作断网。
- [普通包资源宿主](ohos_resource_host.dart) 在同进程核心启动后、建会话前注册。此包没有 VPN 扩展；资源套接字按系统路由出站，不绑定物理网络，禁止此后端启动隧道。不得把无回调的宿主带入 VPN 包。扩展持核时须使用真实保护回调，并重新验证资源下载和切网。
- 配置页仍用上游添加菜单、链接解析与导入动作。[扫码入口](ProfileQr.ets) 在触控模式优先调用系统 ScanKit，可从相册选图；桌面模式或默认扫码不可用时选图识别。无 ScanKit 或相册选择器不支持（801）时用文件选择器。对已选照片解码返回 801 时直接复用这张照片，不再弹选择器。[Dart 离线解码器](ohos_profile_qr.dart.in) 处理一张本地图片，输入上限 32 MiB、3200 万像素，解码长边最多 2048 像素。取消无操作，无有效内容使用上游提示。不申请相机或全图库权限。识别订阅地址后的下载仍需联网。
- API 26 电脑模拟器无 ScanKit：已验取消、空白 PNG 提示、合成分享码导入和同一窗口 700×1586 → 1459×1459 → 2090×1394 物理像素下的选择保持。触控系统相机、相册和真实网络切换另验，不代表手机扫描页面已与上游一致。

两条下载路径分别在 API 26 电脑模拟器使用合成数据验证，未测公网订阅或系统隧道：

1. **上游配置下载**：用定向端口转发连接主机回环 HTTP 服务。选取含 `flclash://install-config` 的二维码，导入后显示已用 1 MB；长按同步时服务返回 503，界面提示错误且保留 1 MB；再次同步后显示 3 MB。共三次请求，原配置始终选中。此路径由 [Dio](../../lib/models/profile.dart) 下载，不验证核心套接字。
2. **Concord 规则集**：独立测试入口连接模拟器内的回环 HTTP 服务。不注册宿主时应用配置后检查远程规则集失败，服务端零请求；注册资源宿主后仍拒绝开启隧道，应用配置并检查规则集可读到 YAML 域名规则，首次请求一次，重建会话再应用后累计两次，缓存读取未额外请求。

## 关于与版本检查

普通包复用[关于页](../../lib/views/about.dart)和[更新动作](../../lib/providers/actions/update.dart)。自动检查沿用上游开关（默认开启），在通过声明、完成初始化且未进入降级模式后按所选渠道查询上游 GitHub 发布信息。关闭后仍能手动检查。实验和验收包不执行启动检查。**这里查的是上游版本，不代表该版本已有鸿蒙安装包。** 两种 OHOS 架构都没有自安装器，不自动下载、替换 HAP 或启动浏览器。

点「前往」或「前往下载」后，[平台插件](ohos_public_links.dart.in)通过 [Stage 宿主](PublicLinks.ets)调用 `UIAbilityContext.openLink`。只允许上游「项目、内核、UI、Telegram」四个固定地址及该项目正式版和 `-pre.N`（含 `+M` 重构建）的发布页。带参数、片段、私密订阅或其他目标不交给系统。只有系统报告无匹配应用时才可二次确认复制，取消不写剪贴板。拒绝、通道失联和复制失败使用上游本地化提示，不回显系统错误。此通道与下面接收入站配置的通道独立。

API 26 电脑模拟器验证了四个外链的原版确认框、取消和项目链接交接：系统浏览器取得焦点，回到同一进程后仍是原「关于」页。未据此判定远端网页加载成功。关闭自动检查后，覆盖安装并重启，开关仍为关；v0.9.7 下手动查询正式版、预览版均收到「当前应用已经是最新版了」。另在 [CPF 测试](../test/public_links_test.dart.in)用合成新版数据检查两种渠道、开关、重复请求、取消和确认，用通道替身覆盖无处理器和剪贴板失联。

## 外部配置链接

普通包通过 [ProfileLinkEntry](ProfileLinkEntry.ets) 接收系统的 `viewData` 请求，仅匹配 `clash`、`clashmeta` 和 `flclash` 三种协议的 `install-config` 主机。不注册一般网页或文件类型，不申请剪贴板权限。实验和验收包只保留桌面启动入口。

冷启动时先在内存暂存，应用完成初始化后通过上游 `takeLinks` 取出；热启动通过同一通道的 `link` 推送。单条上限 65,536 个 UTF-16 码元，最多暂存 8 条，超过上限的新请求丢弃。系统恢复、异常编码或非目标请求不转发。宿主不记录地址，不自行下载；[上游解析器](../../lib/common/link.dart) 和[确认框](../../lib/application.dart)决定是否交给配置操作。文件仍由应用内系统选择器导入。

API 26 电脑模拟器：使用带 `entity.system.browsable` 的隐式 Want 冷启动，随后在同一进程切换协议，核对编码参数和重复打开。四次取消均返回仪表盘；空地址、文件地址、控制字符、无效 UTF-8 未弹窗。确认一条文档保留地址的合成分享链接后，配置列表新增一项，删除后原两项及选中状态保留。未验证第三方浏览器分发、真机唤起或远端订阅下载。

## 跨进程实验包

单独构建 `org.flclash.harmony.tunnellab`，只用于 API 26 的 x86_64 电脑模拟器。这个包没有原版页面，只声明 `INTERNET`，不注册 VPN 扩展，不读剪贴板、不用订阅。与上面的包共用构建目录，依次构建，不要并行。以下命令中的 `$target` 必须明确指向该模拟器。

```powershell
./ohos/flutter/build.ps1 -Abi x86_64 -TunnelLab
$hdc = "$env:HARMONY_CLI_HOME/sdk/default/openharmony/toolchains/hdc.exe"
& $hdc -t $target install -r build/ohos-flutter/x64/FlClash-TunnelLab-x86_64-unsigned.hap
& $hdc -t $target shell aa start -b org.flclash.harmony.tunnellab -a EntryAbility
& $hdc -t $target shell hilog -x -T TunnelLab
```

按本次进程看 `cancel.ok`、`round.1.ok` 至 `round.10.ok` 和 `PASS`，另核对子进程 `peer.closed` 后已退出，不能把上次的日志当成通过。`FAIL` 只带阶段、固定错误类别与可选定位信息，不输出原始异常。普通包仍由 `lib/main.dart` 启动，不含实验子进程和 `libflclash_peer.so`。

- [实验入口](../test/tunnel/main.dart.in)通过实际 `HarmonyBackend`、`CoreClient` 与 `libconcord.so` 执行。先在接收句柄后取消一次，再做十轮完整收发，以停止六次、重启三次、关闭一次收尾。每轮核对 ICMP 回包和统计增量，并让回环代理核对同一套接字的源端口和 HTTP 204。过期、重复、重装同一标识和移除后的请求均应失败。
- [实验对端](../test/tunnel/peer.cpp)只提供本机数据报端点和回环绑定，不加载第二个核心。它验证了双向传递描述符，**不是**系统 TUN 或 `VpnConnection.protect()`。不要将 `ChildProcess` 当成手机服务方案。真机授权、撤权、后台与切网、真实出站以及 AOT 真机启动和帧时仍需单独验证。

API 26 电脑模拟器已跑 5 批（首次 4 批、更新平台判断并重新构建后 1 批），共 50 轮完整收发和 5 次中途取消，每批都核对子进程退出。每批还在应用私有目录先做 [8 组描述符检查](../test/tunnel/descriptors.cpp)，覆盖单个有效描述符、缺失、额外、截断、过期回执及文本协议误带描述符。通过对端 EOF 确认没有遗留的副本。

## 独立进程持有内核

与上面的实验方向相反，`-OwnerLab` 让 Ark 子进程持有唯一的 Concord，Flutter 只负责控制与只读订阅。仅供 API 26 的 x86_64 电脑模拟器使用。不要与其他构建并行，也不要把这个测试入口当作普通包的主页。

```powershell
./ohos/flutter/build.ps1 -Abi x86_64 -OwnerLab
& $hdc -t $target install -r build/ohos-flutter/x64/FlClash-OwnerLab-x86_64-unsigned.hap
& $hdc -t $target shell aa start -b org.flclash.harmony.ownerlab -a EntryAbility
& $hdc -t $target shell hilog -x -T OwnerLab
& $hdc -t $target shell hilog -x -T CoreProbe
```

- [客户端桥](../native/owner_client.cpp)仅注册控制交换、请求观察端点、读取清理回执三个方法。每次调用前检查本进程已加载 Flutter 和客户端库，且没有加载所有者桥或 Concord。入口只在子进程启动后动态加载[回环服务](../test/owner/LoopbackOwner.ets)。启动前必须明确得到端点不存在的答复；空响应、非空锁、其他实例均不可当作空闲。
- [共享连接](vpn/OwnerConnection.ets)管理单个界面引擎的检查、启动、接回和停止。[断开](../test/flutter-owner-client.test.mjs)作废未完成的检查与连接，取消授权监听，不重放启动票据。接回时按上次确认的快照核对实例和计数。已发出停止时只保留核对回执的通道；并发清理共用同一次检查，引擎销毁即停止后续读取。仅取消观察不影响控制连接。
- [观察端点](../native/observation_port.cpp)通过应用私有控制连接传递匿名套接字，不开放额外的网络监听。只在运行中的同一实例、同一代且已完成首检时交接。每次重新监听都主动唤醒鸿蒙事件循环；读写失败只关闭当前观察会话。
- [观察通道](vpn/CoreObservation.ets)只允许协议 1 握手、指定只读查询、订阅及其流控与取消。订阅以零额度起步，`$/credit` 按 `sub` 每次补 1–4，`$/cancel` 用原请求 `id`。请求最多 1024 字节，单个返回帧最多 4 MiB。超限、空帧、半帧断流或传输类型不符均断开观察，不支持任意 RPC、切组、测速、配置写入或启停。
- [帧协议](../native/observation_frames.h)只用于匿名数据端点。控制连接仍是 `SOCK_SEQPACKET`，数据改用 `SOCK_STREAM`，四字节大端长度加原始 UTF-8 负载。每次最多读写 64 KiB，保留未完成的帧和偏移。观察回调和发送队列各限 32 帧、8 MiB 负载。下行从 `openObservationStream` 经 `Uint8Array` 到 Dart `Uint8List`，保留视图边界；既有 `openServiceStream` 仍用字符串，单帧 64 KiB、队列 1 MiB。

### 五路只读观察与仪表盘卡片

两种持核投影共用 [HarmonyDashboard](ohos_dashboard.dart)。仪表盘每代观察新建独立的 Riverpod 容器，不选本地配置、不连接本地核心、不挂载完整 `CoreManager`。持续订阅 `engine.state`、`connection.watch`、`traffic.watch`、`proxy.watch` 和 `dns.watch`。收到引擎状态、连接快照并完成首次代理组构建后，`snapshots` 才就绪。连接簿与请求历史只统计本次观察，不推算离线期间的开闭。

- **代理组**：`watchProxies()` 不再只取首帧。先收 `ProxiesReset`，再把增量按序交给上游 [ProxyWorker](../../lib/core/api/proxy_worker.dart) 构组，写入 `groupsProvider`。`selectedMap` 为空，选中状态来自远端，不写回用户偏好。`resync` 时重开订阅，用新快照替换旧状态；空 `order` 清空可见组，旧订阅的迟到事件不能覆盖新结果。流报错、结束、检测到代次失效或 worker 失败时结束观察，关闭 worker、取消订阅，清空组、连接、请求、DNS 与流量；这不等于停止持核服务。
- **DNS** 使用 `watchDns()`，只接受 `{"credit":0}` 首请。没有初始快照，也无需查询真实域名才能显示仪表盘。查询历史只收经上游 `dnsQueryOf` 映射的实际条目，计数额外加上核心报告的 `dropped`。断开时历史和计数一起清零。
- **流量**：`traffic.watch` 使用 `onlyProxy: false`、`maxBatchMs: 0`，实验间隔 250 ms，省略间隔时默认 1 秒。`trafficsProvider` 保留最近 30 个上下行速率样本，`totalTrafficProvider` 直接取核心的 `totalUp/totalDown`，不是速率样本之和、仅代理流量或订阅额度。
- **展示** 仅 x64 的 [OwnerTrafficApp](../test/owner/main.dart.in) 在五路订阅均打开后接入展示容器。复用[原版流量卡片](../../lib/views/dashboard/widgets/traffic.dart)，移动密度一张 `NetworkSpeedCard`，桌面密度分上传、下载两张 `SpeedCard`。原版 [ConnectionStatsCard](../../lib/views/dashboard/widgets/connection_stats.dart) 读取当前连接簿、请求数和 DNS 查询数，禁用点击和焦点。解绑时移除统计卡、清空曲线并归零，接回时换卡片实例。实验入口没有完整首页或代理操作页。[组件测试](../test/owner/observation_widgets.dart.in)中的 `ProxyCard` 选中徽标 B → A 只验证远端变更的显示。

### 持核实验复核

- [客户端](../test/owner/main.dart.in)在首包后观察，释放连接、暂停 5.8 秒再接回同一实例。每段限 6 秒，握手后读 `config.general` 和 `core.stats(detail)`，核对快照、至少 6 个流量样本、累计值不倒退、组列表非空且首组为 `GLOBAL`、组名和成员名非空。展示前和取得样本后均须确认五路就绪，核对 `watchCount/pendingCount` 为 `5/0`，释放后为 `0/0`，接回时 `rxPackets` 增长。两段都必须有新的回包。每次回环检查比对 ICMP 回包、`icmpEcho` 和 `rxPackets` 各增一、无丢包或发送错误。延时是本机回环检查的实测耗时，向上取整到毫秒，不是代理节点延迟。
- x64 回环在 `checks.ok` 后单独释放数据连接，保留控制连接。由[独立容器](../test/owner/manager.dart.in)中的原版 `CoreAction.startCore()` 和 `CoreManager` 接入同一持核进程，核对能力、提供者、常规设置和全部合成节点。基础五路为 DNS、事件、引擎、连接和代理，开启连接计数和日志后为七路，关闭后回五路。再由上游 `CommonAction` 每秒订阅流量，卡片接收至少两份样本；关闭后回五路，断开归零。只读容器不回写实验端口 0，不发送 `usage.stop`，不初始化本地内核。通过后报告 `manager.ok`，失败也先尝试停止并复核清理。ARM64 验证入口不执行这一步。
- 按本轮两个不同的 PID 核对：子进程一次 `hello.verified`、至少三次 `owner.echo`，第二次在 `disconnect.ok` 和 `attach.ok` 之间。停止顺序为 `extension.tun_stopped`、`extension.stopped`、`owner.closed`。客户端只在校验本次停止回执并再次确认端点消失后报告 `cleanup.ok` 与 `PASS`。另查子进程已退出且界面进程仍在。禁止手动清除未确认的锁。

**API 26 电脑模拟器**：回环实验的 [EngineCheck](../entry/src/main/ets/extension/EngineCheck.ets) 生成 1,400 个指向 `127.0.0.1:1` 的合成节点，不配置测速，唯一规则为 `MATCH,REJECT`。Flutter 在首次观察和重接时均核实 `GLOBAL` 含 `snapshot-0` 至 `snapshot-1399`，且本代最大返回帧超过 64 KiB。两次 `snapshot.bytes` 分别是 75,241 和 75,242；断开 5.901 秒期间仍收到第二次回包，接回后收到第三次。`checks.ok` 后 1.563 秒收到含每秒流量订阅检查的 `manager.ok`，子进程只完成一次 `hello.verified`，停止、进程退出与清理均通过。4 MiB 上限另由主机测试覆盖，不是模拟器实测帧长。这不验证真实订阅、系统 VPN、DNS 流量或渲染帧率。

用 `-OwnerLab -KeepWork` 构建后，在对应投影目录使用 CPF 执行 `flutter test --no-pub test/ohos_native/observation_test.dart`，复查 64 KiB、64 KiB + 1、4 MiB、4 MiB + 1、多字节节点名、错类型、乱序、补充额度、迟到读写、断流、DNS 事件及丢弃计数、代理增量与重同步、worker 失败及两种密度的卡片解绑和接回。`endObservation` 只释放观察端，打开中取消也须确认释放后才能重接；控制连接仍可查询和停止。写入已有 32 个未完成请求时，下一次有效写会结束观察并请求宿主断连，防止遗漏取消或额度。须等断连确认方可接回，失败或 6 秒内未确认时不在该通道重试。

该包不注册 VPN 扩展或配置链接，不导入个人配置。仅用本机回环和固定拒绝规则，正常持有上限为 60 秒。这里断开的是客户端对象，不是杀死界面进程；启动方退出会终止 Ark 子进程。真机扩展持核见[单独的验收流程](#arm64-扩展持核验收)，切网和后台寿命仍需单独验证。

## ARM64 系统隧道验收

使用单独的调试应用 `org.flclash.harmony.vpncheck`，不是普通版，也不是模拟器的 TunnelLab。沿用上面的环境变量，**与 ARM64 普通版串行构建**。产物在 `build/ohos-flutter/arm64/FlClash-VpnCheck-arm64-v8a-unsigned.hap`：

```powershell
./ohos/flutter/build.ps1 -Abi arm64-v8a -VpnCheck
```

1. 在支持 VPN 的 API 26 真机上，使用与该包名和测试设备匹配的 HarmonyOS 调试 Profile 和证书，在仓库外签名。不要改用旧诊断包的标识、覆盖原应用、提交签名文件或在日志中记录设备标识。模拟器、无扩展的普通包和旧原生诊断包不能代替这项验收。
2. 使用全新数据，保持没有个人配置。系统授权可能断开其他 VPN；先确认没有需要保留的连接。核心就绪后点原版仪表盘电源按钮。先取消应用内确认，再单独测试系统拒绝。两种情况下都不应启动引擎或应用测试配置。不要用自动启动、VPN 卡片或用户订阅触发验收。
3. 同意后，扩展仅为本应用声明 `192.0.2.2/32`，无默认路由或 DNS。受控配置把该地址送到本机回环 HTTP 应答器，其余均拒绝。由 [Flutter 事务](../test/vpn/system_check.dart)核对配置和规则，[原生客户端](../test/vpn/client.cpp)检查路由、受保护 UDP 套接字和系统 TUN 上的双向 TCP 数据。同一 TUN 上连续建立三条独立 TCP 连接。每条都要求新的出站保护回执、双向数据匹配、`tcpAccepted` 恰好加一、收包增加，且丢包不增加、无发送错误或拒绝。加上 UDP 探测，正常应有四次 `VpnConnection.protect` 成功。此路径不验证公网代理或全局流量。
4. [非导出扩展](vpn/SystemEndpoint.ets)在就绪后启动 30 秒看门狗。成功要求统计增量、停止 TUN 和引擎、销毁指定 VPN ID、收到同一请求的清理回执、探测到原路由以及上游配置恢复。看门狗只发起清理，不保证系统调用按时完成。失败时在系统设置中确认 VPN 是否仍在；清理未确认时不要删除锁文件重试。记录拒绝、等待授权时切换配置、撤权、切网、退后台和连续启停结果，不能以弹出授权框或一次连接代替全程验证。

### 授权与中断复测

- 系统启动调用与等待扩展就绪共享 30 秒期限。`authorization.denied` 应立即结束待返回的启动调用。`authorization.allowed` 不能代替扩展就绪；已经授权时可能没有对话框回调。授权结果不是撤权通知。
- 对照同一请求核对七次私有通道应答：写入测试配置前、启动引擎前、接管描述符前、三次收发各自开始前、最终确认前。`alive` 只证明对应扩展仍能应答，不证明系统路由有效。真实收发与回收另行判断。
- 在授权、配置、描述符交接、保护或收发期间停止或切换配置时，不得再发起后续连接。等待已提交的操作结束，核对原配置与路由恢复，再手动重试。丢失清理回执时不能报告成功或自动重试。

### API 26 平板实测

以下记录对应 `3cf6dd1` 的单连接验收流程。新三连接流程已做主机回归，仍需真机复测。

- 使用独立调试签名，从原版仪表盘手动发起。应用内取消和系统拒绝后均未观察到 TUN 或测试路由。首次点击系统“允许”后检查未完成，未取得足以定位失败阶段的证据。不能把后续成功算作首次授权通过。
- 已授权后单次重试成功。随后同一前台进程连续 5 轮通过，每轮均核对成功提示、单次 TUN 交付、两次套接字保护和扩展退出；结束后未发现测试网卡或路由。第 6 轮前台改变，停止交互，不计入通过。系统网卡短时存在，外部轮询不能保证捕获；流量判断依赖应用内路由探测、回环应答和核心计数，不凭轮询或日志推断。
- 复测时按请求时间对照 `FlClashVpn` 标签中的 `extension.created`、`endpoint.ready`、`vpn.created`、`endpoint.delivered`、`endpoint.protected` 和 `extension.destroyed`。`launch.returned` 只表示启动调用返回，`launch.finished` 只表示客户端结束请求。失败时只记录异常类型和受限源文件位置，不输出异常正文、请求标识或配置。

仅证明本应用单地址的短时系统收发。首次授权的稳定性、撤权、切网、后台冻结及进程退出仍需独立复测。普通包不启用 VPN。

## ARM64 扩展持核验收

此模式验证进程边界和原生数据通路，不是普通版的电源按钮。[手动验收界面](../test/owner/vpn.dart.in)调用 `runOwnerCheck`，共用[五路只读观察](#五路只读观察与仪表盘卡片)，未接入 `onDashboard` 的卡片展示。与上面的 `-VpnCheck` **共用调试包名** `org.flclash.harmony.vpncheck`，不能同时安装。串行构建，先核对没有在运行或尚未确认清理的测试，再切换版本。覆盖安装可能保留旧数据，不代表一个全新的环境。

```powershell
./ohos/flutter/build.ps1 -Abi arm64-v8a -VpnOwnerCheck
```

使用匹配的调试 Profile 在仓库外签名 `build/ohos-flutter/arm64/FlClash-VpnOwnerCheck-arm64-v8a-unsigned.hap`。在支持 VPN 的 API 26 ARM64 真机上确认可中断已有 VPN，再手动开始。此模式仅使用本应用到 `192.0.2.2/32` 的测试路由和合成配置，不导入订阅，不接管默认路由或 DNS。

1. [测试界面](../test/owner/vpn.dart.in)先通过 [OwnerLink](vpn/OwnerLink.ets) 查询现有服务。明确不存在才允许启动；未确认时只能复查，不能删锁、换目录或把超时当作停止成功。若有有效的运行实例，选择「接回并停止现有测试」。只接回刚检查过的实例，拒绝实例替换、计数倒退或旧引擎迟到的结果；不得重放启动命令或拉起新扩展。
2. 选择「开始验证」。[启动器](vpn/VpnOwnerLauncher.ets)监听系统授权并限制启动等待时间，启动返回不是数据通路就绪。[非导出扩展](vpn/VpnOwnerAbility.ets)持有唯一内核，收到匹配的一次性启动请求才创建隧道。界面仅加载控制客户端，不在本进程加载 Concord。
3. 对照 `OwnerLab` 与 `CoreProbe` 日志，核对同一扩展在控制端断开期间继续完成本机代理请求，接回后检查次数继续增加。停止后要求网络监听注销、TUN 和内核停止、保护任务排空、指定 VPN 销毁、路由恢复、同代清理回执及端点消失。仅有 `vpn.destroyed` 或进程消失不算通过。
4. 单独选择「启动并退出测试界面」，这会主动退出测试 UI 进程，不等同于退后台。重新打开时只检查或接回，不自动启动。60 秒是服务正常运行时的限制，不是系统回收保证。系统的 `onDestroy(): void` 不能等待全部异步操作；主动关闭则等待清理结果，超时或状态不明时保留未确认状态。

**API 26 平板分阶段实测**：两轮控制连接断开、接回及主动停止通过。每轮只观察到一次核心握手，三次本机请求覆盖主、备、主切换，第二次发生在控制端离线期间。另一次主动退出 UI 后，约 0.56 秒即收到扩展销毁通知，未观察到后续心跳和完整清理回执。后续加入的冷启动检查在这一状态下阻止了启动，复查也没有创建新服务。不能据此认定退出后可保活、可自动恢复或已确认释放。以上来自不同测试版本，不是最终包的一次全流程通过。

## 回归与同步

使用根 Flutter 跑仓库检查，CPF 测试只在 `-KeepWork` 的临时副本内运行。示例沿用上面的环境变量：

```powershell
flutter pub get
flutter analyze --no-fatal-infos
flutter test test/plugins/code_forge test/pages/editor_test.dart test/pages/editor_load_test.dart test/pages/editor_keyboard_test.dart
flutter test test/common/system_fonts_test.dart test/views/theme_test.dart
flutter test test/common/link_test.dart ohos/test/ohos_network_test.dart ohos/test/ohos_system_check_test.dart ohos/test/ohos_vpn_port_test.dart ohos/test/ohos_backend_test.dart ohos/test/ohos_tunnel_test.dart ohos/test/ohos_picker_test.dart ohos/test/ohos_window_test.dart test/widgets/memory_info_test.dart
& $node --test --test-concurrency=3 ohos/test/*.test.mjs
./ohos/flutter/build.ps1 -Abi x86_64 -KeepWork
$previousNative = $env:FRB_DART_LOAD_EXTERNAL_LIBRARY_NATIVE_LIB_DIR
$previousPath = $env:PATH
$native = (Resolve-Path build/native_assets/windows).Path
$testDir = [IO.Directory]::CreateTempSubdirectory('flclash-cpf-').FullName
$dll = Join-Path $testDir 'flclash_sqlite3.dll'
Push-Location build/ohos-flutter/x64
try {
    $env:FRB_DART_LOAD_EXTERNAL_LIBRARY_NATIVE_LIB_DIR = $native
    Copy-Item -LiteralPath (Join-Path $native 'sqlite3.dll') -Destination $dll -ErrorAction Stop
    $env:PATH = $testDir + ';' + $previousPath
    $tests = @('test/ohos_native', 'build/desktop_test.dart', 'build/input_controls_test.dart', 'build/selection_test.dart', 'build/qr_test.dart', 'build/public_links_test.dart', 'test/common/link_test.dart')
    & $cpf --no-version-check analyze --no-pub --no-fatal-infos lib plugins/prism_ui/lib plugins/code_forge/lib @tests
    if ($LASTEXITCODE) { throw 'CPF analysis failed' }
    & $cpf --no-version-check test --no-pub --concurrency=3 @tests
    if ($LASTEXITCODE) { throw 'CPF tests failed' }
} finally {
    Pop-Location
    $env:FRB_DART_LOAD_EXTERNAL_LIBRARY_NATIVE_LIB_DIR = $previousNative
    $env:PATH = $previousPath
    if (Test-Path -LiteralPath $dll) { Remove-Item -LiteralPath $dll }
    [IO.Directory]::Delete($testDir)
    & $node ohos/flutter/project.mjs clean x64
}
```

Windows 下先完成根 Flutter 测试，再用 CPF 跑投影。两者并发可能锁住根项目的 native.dll。上面的临时别名只让 CPF 主机测试加载根项目已有的 SQLite DLL，不进入 HAP，不修改 SDK；构建的 OHOS 版本仍核验自己的 SQLite 映射。

[project.mjs](project.mjs) 拷贝当前工作树的源码、资源和插件，不修改根仓库和子模块。按上游源码匹配次数应用平台补丁；缺少或重复锚点时停止。CPF 临时用 SDK Material 导出替代 `material_ui 1.12.0`，去掉其不再使用的 `cupertino_ui 1.1.7`。仅扩展持核测试入口直接导入 `material_ui`，该投影还校验其依赖类型为直接依赖。普通包将既有的 `url_launcher_platform_interface 2.3.2` 改列为直接依赖，不换版本或来源；单独加入 [zxing2 0.2.4](https://pub.dev/packages/zxing2)（BSD-3-Clause），版本与归档 SHA-256 在投影脚本中固定，构建前后核对整份锁文件。其余锁文件变化一律拒绝。投影关闭桌面 `native` 与 `setup` 构建项，单独校验 SQLite 映射。

### 投影统计与差异清单

[构建脚本](build.ps1)在 CPF 解析依赖后执行 `verify`。若用 `-KeepWork` 保留了对应副本，可从仓库根目录按实际 ABI 和模式复查。**一次只选匹配当前副本的一行**；同一 ABI 的不同模式共用目录，不能在普通包副本上验证持核包。

```powershell
node ohos/flutter/project.mjs verify x64
node ohos/flutter/project.mjs verify x64 owner-lab
node ohos/flutter/project.mjs verify arm64 vpn-owner
```

以成功输出的 JSON 为准。`mode: ordinary` 的命令不带模式参数。`frontend.total` 只计 `lib/{views,pages,widgets,ui,features}` 下的文件及 `lib/common/layout.dart`、`lib/providers/app.dart`、`lib/providers/state/navigation.dart`。`identical` 是与当前工作树逐字节相同的文件数，`adapted` 列出实际不同且与脚本预期一致的路径。当前普通包 x64 为 **249/257**，八个例外如下；这是源码比较，不是功能完成率、页面可达性或运行验收。

| `frontend.adapted` | 差异范围 |
| --- | --- |
| `lib/features/connection/record_feed.dart` | 切换输入模式时解除悬停或按压 |
| `lib/providers/app.dart` | 仅普通包：用 UTF-8 字节导出日志 |
| `lib/views/backup_and_restore.dart` | 仅普通包：无路径时用所选 ZIP 的字节恢复 |
| `lib/views/config/general.dart` | 仅普通包：[启动与后台](#普通包的启动与后台)的两项限制和页脚 |
| `lib/views/dashboard/dashboard.dart` | 网格布局编辑内存卡时判断核心是否同进程 |
| `lib/views/dashboard/flow.dart` | 流式布局编辑内存卡时使用同一判断 |
| `lib/views/dashboard/widgets/memory_info.dart` | 同进程只计一次 RSS |
| `lib/views/profiles/add.dart` | 仅普通包：二维码入口分流 |

三处内存判断共用 `SupportPlatform.coreInProcess`。Prism、备份动作与解压入口、应用与主题管理器、编辑器和各模式注入源码另行比对，不计入这个分母。应用侧只重新导出 Prism 的 `harmonyDesktop`。持核等模式的差异须各看当次 `verify` 输出，失败时先排查副本与源码是否匹配，不能从普通包数量推算。更新上游时不复制整页、不修改生成文件、不跳过锁文件或页面比对。具体门禁见[同步手册](../research/upstream-sync.md#共享客户端的同步门禁)。

普通包的日志由上游任务生成文本，经 UTF-8 编码后直接交给系统文档通道，不在应用目录写入明文临时日志。取消保存不生成文件，错误仍按原调用链上报；备份归档与恢复目录的生命周期仍由上游 BackupAction 管理。
