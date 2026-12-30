# Flutter 鸿蒙迁移：共享上游客户端，原生接入系统能力

[构建与验收](../flutter/README.md) · [四轮服务验证](roadmap.md) · [上游同步](upstream-sync.md)

**已经选定共享客户端路线。** 不再把上游页面翻译成 ArkUI。Stage 宿主加载上游 `lib/main.dart`，经 `bootstrap`、`Application` 进入原版界面，复用状态、路由、布局和 `prism_ui`。鸿蒙侧只补平台入口和不兼容的能力，原生诊断包不参与渲染。

- [投影脚本](../flutter/project.mjs)仅改临时构建目录。当前普通包 ARM64 的 `verify` 报告 **249/257** 份界面源文件逐字节一致。[八个差异路径](../flutter/README.md#投影统计与差异清单)涉及三处同进程内存判断、记录列表输入、日志导出、备份恢复、启动设置和二维码分流。按 ABI 和模式读取各自的 `frontend.adapted`，不能据此推算持核包差异或功能完成率。
- [窗口桥](../flutter/EntryAbility.ets)按 `TYPE_TABLET`、`TYPE_2IN1` 或系统自由多窗选择上游桌面交互；手机非自由窗用触控。桌面窄窗也按上游使用底栏。自由窗最小尺寸直接取上游声明，不用屏幕尺寸猜设备。当前目标为 ARM64 手机和平板，设备测试仅用真实 MatePad。
- 路径、包信息、单文件选择与保存接入 Stage。偏好用上游 `AtomicFilePreferencesStore`。SQLite 由鸿蒙 NDK 编译。Material 暂用 CPF SDK 导出，需继续做渲染和输入对照。
- [本地后端](../flutter/ohos_backend.dart)在独立开发包内使用上游 FFI。另一个[跨进程实验包](../flutter/README.md#跨进程实验包)验证同一核心与隔离对端的本机收发。两包都没有 VPN 扩展，原生诊断包的真机结果不计作共享客户端联网验收。

下列框架与插件表保留初次调研的候选版本和参考实现。当前实际构建以固定的 `6a06546f` 和[构建脚本](../flutter/build.ps1)为准，不能混用预览分支头的引擎或 HAR。

## 1. 框架版本要过三道关

[CPF-Flutter 迁移公告与合仓说明](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/README.md)：新仓在 CPF-Flutter，3.50 线 SDK 和引擎已合仓。旧组织的历史示例可参考，不把旧镜像 `master` 当作受支持版本。以固定 SHA、实际 Dart 版本、引擎制品是否匹配为准。

| 快照/标签 | 核查基线 | 与本仓的关系 |
| --- | --- | --- |
| [FlClash 根约束](../../pubspec.yaml)、[锁文件](../../pubspec.lock)、[CI](../../.github/workflows/build.yaml) | 项目语言 `>=3.10.0 <4.0.0`，Flutter `>=3.50.0`；锁文件实际 Dart `>=3.14.0 <4.0.0`；上游 CI Flutter `3.50.3` | 语言版本够不等于 lock 可解析，更不等于完整 AOT 可过。 |
| [`3.44.9+ohos-1.0.0`](https://gitcode.com/CPF-Flutter/flutter_flutter/tree/fda3a43c32421c5cba9bcd5488b82903575e448d) | Dart 3.12.2 基线 | 不满足当前 Flutter 与锁定 Dart 基线。可借鉴示例，不降整个项目。 |
| [`3.47.9+ohos-1.0.0-beta`](https://gitcode.com/CPF-Flutter/flutter_flutter/tree/0a858529a99121a450dc6f8b221c57f84f300bb8) | Dart 3.13.7 基线 | 同上。 |
| [`3.50.0+ohos-0.0.1-pre`](https://gitcode.com/CPF-Flutter/flutter_flutter/tree/6a06546f5753d1f8f8e30b7d59e3a8a376b5e0a9) | Dart 3.14.0 基线，预发布标签 | 当前开发包固定此提交。双 ABI Debug 构建、解析锁校验、x86_64 启动和普通 ARM64 Developer Release/AOT 打包已通过。 |
| [`oh-3.50.0-preview` 调研时分支头](https://gitcode.com/CPF-Flutter/flutter_flutter/tree/9b4e3db89ed77afbfe625e074e78b70e4c6d928e) | `9b4e3db8`，不是上行标签 `6a06546f`，工具源码以下以分支头为准 | 本次核查未见与上游 CI `3.50.3` 等价的稳定 OHOS 标签；后续要按日期重新查，不把分支名写成不可变依赖。 |

第三道关是实际代码。[上游版本门禁](../../test/tool/flutter_pin_test.dart)记录 Dart 3.14.0 编译 `SetupConfigApplier.apply` 时曾触发 `linearscan.cc` 的 AOT 断言，Dart 3.14.2 修复；其他失败还涉及 Android/桌面，不外推到 OHOS。**不能由版本号断言鸿蒙一定崩，也不能拿空项目 Debug 成功消除风险。** 单页若避开该代码，只能证明该单页；全量复用结论必须有可达的真实配置应用路径 Release/AOT 样本。

当前 [ARM64 AOT 构建](../flutter/README.md#构建)使用 `lib/main.dart`，保留 `setup.dart` 的 `_applier.apply` 和原样的 `setup_apply.dart`。在上述 CPF 和 HarmonyOS API 26 组合上，完整入口编译及 HAP 核验通过，未复现该编译断言。该证据仅针对本次固定版本，重锁 Dart、插件或更新配置应用逻辑时须重跑；签名后还须在真机验证启动、配置应用、重开和交互帧时。

### 窗口恢复的渲染对照

Windows 上的 2in1 Emulator 26.0.1.200（API 26）最小化后恢复，曾出现可点击但全黑的内容区或局部黑块；另有三次宿主 `Emulator.exe` 异常退出，Windows 事件 1000 记录 `0xc0000374`，模拟器日志有 `makecurrent` 失败和 `busy_contexts`。这些是定位线索，不足以把责任归到 Flutter、显卡或模拟器某一方。

启动时传入 `enable-software-rendering` 仍观察到 `OhosSurfaceGLSkia`。固定版本的 [ohos_main.cpp](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/6a06546f5753d1f8f8e30b7d59e3a8a376b5e0a9/engine/src/flutter/shell/platform/ohos/ohos_main.cpp#L150-L161) 先选软件渲染，再由另一个分支写回 Vulkan 或 GLES，不能把这次试验算作软件渲染通过。仅在临时构建副本换 `XComponentType.TEXTURE`，前三次恢复正常，第四次宿主仍退出；保留默认 `FlutterPage`，不在恢复时强制缩放。下一轮应在 MatePad 上核对首帧、稳定帧和点击反馈，不用单次前后台正常替代连续恢复验收。

普通开发包在同一类电脑模拟器上打开「退出时最小化」后，点击标题栏关闭，约 446 ms 后回到原进程、窗口和设置页面。关闭该偏好后把窗口从 2091 × 1394 调整为 1833 × 1226 物理像素并移动，点击关闭后观察到 `onBackground → onWindowStageDestroy → onDestroy`，原进程退出。冷启动后新进程恢复了调整后的位置、尺寸和偏好；复测结束已复原开关和窗口。

短后台不代表长后台通过。另一轮后台约 561 ms 能恢复，约 2.71 秒后恢复则在回收 GPU 资源后出现超过 40 秒的黑屏和 20 条着色器错误。API 26 MatePad 的较早普通开发包在后台约 4.38 秒和 21 秒后均恢复原进程、窗口和画面，未见同类错误。该平板版本尚无上述关窗和导出改动。

## 2. 当前工程的迁移面积

用根 `pubspec.lock` 与解析后的 `.dart_tool/package_config.json` 定位实际包，逐个读取 `pubspec.yaml` 的 `flutter.plugin.platforms` 和 `hook/build.dart`，不只查插件市场名称。这是本机已解析依赖的静态快照，**不是兼容率测试**。

| 类别 | 核对结果 | 解读 |
| --- | --- | --- |
| 锁定依赖 | 203 包：37 直接主依赖、15 开发、151 传递；按来源 189 hosted、8 SDK、6 path | 含开发包和平台分包，不是 203 个功能都要重写。 |
| 插件声明 | 44 包有非空 `platforms`，扣除 SDK `integration_test` 为 43；这 43 包中声明 `ohos` 的是 0 | 联邦插件有多个平台实现，不是 43 个独立用户功能。不能从“未声明”推出纯 Dart 逻辑不能运行，也不能从有同名 fork 推出兼容。 |
| 构建钩子 | `native`、`objective_c`、`setup`、`sqlite3` 共 4 个 | 钩子存在不代表所有目标都会执行，必须检查实际 target、产物及消费者。 |
| 根 `lib/` | 521 个 Dart 文件，其中 63 个涉及 `dart:io`，8 个涉及 `dart:ffi`；UI 相关目录 `ui/views/widgets/pages/features` 共 254 个文件 | 文件可重叠，不能相加估算工期。做平台 API 和入口可达性分析，不全量替换 `dart:io`。 |
| `plugins/prism_ui/` | `lib/` 156 个 Dart 文件，另有 2 个 shader | 材质与运动依赖真实渲染后端，不是普通控件移植。仍需在真机验证高负载页和动效。 |

### 八个直接插件：优先用什么替代

以下版本为**本仓锁定版本**；社区对照是 [CPF flutter_packages `da848600`](https://gitcode.com/CPF-Flutter/flutter_packages/tree/da84860027e1ebfff08798b8ee1d9f2cc29a6fca) 的主包快照。`_ohos` 实现存在、主包约束可解、宿主成功注册、真机行为相同是四个不同结论。

| 直接插件 | 差距 | 首版建议与验收 |
| --- | --- | --- |
| `path_provider 2.1.6` | [对照主包](https://gitcode.com/CPF-Flutter/flutter_packages/blob/da84860027e1ebfff08798b8ee1d9f2cc29a6fca/packages/path_provider/path_provider/pubspec.yaml)在此快照未声明 OHOS | ArkTS Context 提供本进程私有目录能力；业务向扩展传逻辑 ID，不把 UI 文件路径直接当扩展路径。检查清缓存与重启。 |
| `shared_preferences 2.5.6` | [社区主包 2.5.5](https://gitcode.com/CPF-Flutter/flutter_packages/blob/da84860027e1ebfff08798b8ee1d9f2cc29a6fca/packages/shared_preferences/shared_preferences/pubspec.yaml) 低于根下限，指向 `shared_preferences_ohos` 的浮动 `oh-3.44.9-release` | 共享客户端沿用上游原子文件偏好存储；跨进程只有服务写运行状态。核对类型、原子性、首次升级和默认值。 |
| `package_info_plus 10.2.2` | 已锁包没有 OHOS 注册；未证明同版本替代可用 | 由宿主读取自身 bundle 版本、构建号；和 `prepare.mjs` 的版本/声明版本分开核对。 |
| `file_picker 13.5.0` | 社区有 [file_selector_ohos](https://gitcode.com/CPF-Flutter/flutter_packages/tree/da84860027e1ebfff08798b8ee1d9f2cc29a6fca/packages/file_selector/file_selector_ohos)，**不是** `file_picker` 的等价联邦实现 | 用户主动调用系统文件选择器，处理取消、URI 权限、流式限长与导入私有副本。无需广泛文件权限。 |
| `url_launcher 6.3.3` | [社区主包 6.3.2](https://gitcode.com/CPF-Flutter/flutter_packages/blob/da84860027e1ebfff08798b8ee1d9f2cc29a6fca/packages/url_launcher/url_launcher/pubspec.yaml) 低于根下限；有 OHOS 实现 | 普通包沿用锁内 `url_launcher_platform_interface 2.3.2`，注册[平台实现](../flutter/ohos_public_links.dart.in)，经 [openLink](../flutter/PublicLinks.ets) 只交接公开项目和发布页。无处理器可在二次确认后复制，不外发订阅。见[验收记录](../flutter/README.md#关于与版本检查)。 |
| `dynamic_color 2.1.0` | [实际为仓内 path 包](../../plugins/dynamic_color/pubspec.yaml)，不能只查 pub.dev | 先固定设计色与明暗主题，后验证系统取色、对比度和自定义主题。无动态色不阻塞网络。 |
| `image_picker 1.2.4` | [社区主包 1.2.3](https://gitcode.com/CPF-Flutter/flutter_packages/blob/da84860027e1ebfff08798b8ee1d9f2cc29a6fca/packages/image_picker/image_picker/pubspec.yaml) 低于根下限，引用 `oh-3.44.9-dev` | 后置。UI 进程调系统照片选择能力，仅处理用户选择的内容，验证取消、临时 URI 和权限。 |
| `mobile_scanner 7.5.0` | 已锁包无 OHOS 注册；camera 插件不等于整套扫码实现 | 普通包在 UI 进程接 [ScanKit 和系统选图](../flutter/ProfileQr.ets)，无 ScanKit 的电脑通过本地选图与 zxing2 离线解码。复用上游链接解析，系统扫码页及相册仍待真机验证；扩展不加载相机模块。 |

即使主包替换能编译，也要比对 `platform_interface` 版本、插件注册、嵌套 Git ref、传递依赖与许可证。只在隔离模块固定已核对的提交，不在根 `dependency_overrides` 降级或使用长期浮动分支。社区[第三方库目录](https://gitcode.com/CPF-Flutter/docs/blob/6f96fba14ab957f03ea4a7ee7c607a0a1e55851a/ThirdpartyLibrarites.md)用于发现候选，不是本项目验收记录。

## 3. 更早的阻塞项：构建时被当成 Linux

这是**源码中能直接连起来的风险**，还不是本仓 OHOS Flutter 编译失败记录：

1. [OhosAssetTarget](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/packages/flutter_tools/lib/src/isolated/native_assets/targets.dart#L408-L432) 内部保留 `OS.ohos`，却在交给第三方 hook 的 `CodeAssetExtension` 中使用 `targetOS: OS.linux`，以兼容尚不识别 OHOS 的 hosted `code_assets`。这是构建输入，**不意味着 Dart 运行时就是 Linux**。工具使用 `code_assets 2.1.0`、应用锁 `1.2.1`，两套依赖图本身也不构成 pub 冲突证明。
2. 根 `pubspec.yaml` 同时启用 `setup` 与 `native` 的 `build_assets`。[CoreBuilder](../../plugins/setup/setup_hooks/lib/src/core_builder.dart) 接受 Linux；[Target](../../plugins/setup/setup_hooks/lib/src/target.dart) 会把它映射为 `*-unknown-linux-gnu` 并启用桌面 Helper。真正的 [OHOS 构建脚本](../build-native.mjs) 是 `aarch64-unknown-linux-ohos` / `x86_64-unknown-linux-ohos`，不是 GNU/Linux。
3. [native hook](../../plugins/native/hook/build.dart) 和 [Rust 依赖](../../plugins/native/rust/Cargo.toml) 还涉及 `cfg(target_os = "linux")` 的 GTK、GDK、ksni、zbus。即使手动改 triple，OHOS Rust 也要检查 `target_env` 以及依赖树，不能靠架构名相同就复用桌面二进制。`sqlite3` 的打包、加载和 Drift 迁移独立验证；`objective_c` 查是否正确跳过。
4. [OHOS builder](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/packages/flutter_tools/lib/src/ohos/ohos_builder.dart#L310-L335) 还会打包原生资产。必须检查 HAR/HAP 内实际 ELF 的 Machine、SONAME、NEEDED、强导入和重复库，拒绝 GNU `libc.so.6`、桌面图形栈、Helper、第二份核心和错误 ABI；仅看 `pub get` 或打包绿灯不够。

**实现**：[投影](../flutter/project.mjs)只在 OHOS 副本关闭 `native` 与 `setup` 的桌面构建项，保留其他钩子；`sqlite3` 指向交叉编译的 `libflclash_sqlite3.so`。组装前后检查 `NativeAssetsManifest.json` 的目标、库名与最终 ELF；根工程的桌面构建保持原状。

普通包另用 [native 插件自己的工具链](../../plugins/native/rust/rust-toolchain.toml)和原 `Cargo.lock` 将上游 Rust 库编成 OHOS `cdylib`。只在副本中把 Linux 桌面实现限定为 `not(target_env = "ohos")`，IPC 和全局热键走无桌面服务的分支，不把字体或网络改走 Android。原版 `flutter_rust_bridge` 2.13.0 已能装载 OHOS 的 `libnative.so`，不重新生成绑定，不另写编辑器或通道。`code_forge` 跟随 Prism 的自由多窗模式调整手势和补全，文字、折叠、选区和历史仍由原来的控制器管理。

## 4. 按文件拆分迁移，而不是把 `isAndroid` 改成 `isMobile`

| 切面 | 上游入口 | 对接方法与不能跳过的检查 |
| --- | --- | --- |
| 平台识别 | [main.dart](../../lib/main.dart)、[system.dart](../../lib/common/system.dart)、[enum.dart](../../lib/enum/enum.dart)、[OHOS TargetPlatform](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/packages/flutter/lib/src/foundation/platform.dart) | 仅在投影中补 `SupportPlatform.HarmonyOS` 和 Prism 的 `TargetPlatform.ohos` 分支，不把鸿蒙标成 Android 或 Windows。 |
| 核心入口 | [CoreController](../../lib/core/controller.dart)、[CoreManager](../../lib/manager/core_manager.dart) | 投影为 OHOS 分派 `HarmonyBackend`，复用 `CoreClient` 与协议 1。系统隧道的所有权留在扩展，核心只运行一份。 |
| [普通包启动与后台](../flutter/README.md#普通包的启动与后台) | [常规](../../lib/views/config/general.dart)、[启动恢复](../../lib/providers/actions/setup.dart)、[网络排除](../../lib/providers/state/system.dart) | 打开应用不启动代理，也不读取 SSID。「自动运行」固定关，「按需运行」不可进入，保留已存开关与排除列表；VPN 启用值另行强制关闭。桌面交互模式不能解锁桌面自启。 |
| [窗口关闭](../flutter/EntryAbility.ets) | [系统动作](../../lib/providers/actions/system.dart)、[窗口桥](../flutter/ohos_window.dart) | 系统标题栏按实时偏好执行上游关闭或最小化。保存后按请求编号核验窗口，避免跨窗收起；系统记忆位置不等于应用后台保活。 |
| [系统主题色](../flutter/README.md#系统主题色) | [启动](../../lib/bootstrap.dart)、[插件](../../plugins/dynamic_color/lib/dynamic_color.dart) | 原通道读取系统品牌色，失败时上游回退。保留自选颜色，不提供 Android 调色板或实时换色监听。 |
| 状态与配置 | [state_sync](../../lib/core/state_sync.dart)、[recipe](../../lib/common/recipe.dart)、[proxies](../../lib/providers/actions/proxies.dart) | 复用原版输入、输出和状态同步。必要的跨进程操作限定用途、会话和代次，不向对端暴露任意 RPC。 |
| 存储 | [路径](../../lib/common/path.dart)、[偏好](../../lib/common/preferences.dart)、[数据库](../../lib/database/profiles.dart) | 保留一个配置写入者，另一进程不另开同一数据库。迁移要覆盖旧样本、schema/version 和回退。 |
| 视觉和交互 | [首页](../../lib/views/dashboard/dashboard.dart)、[prism_ui](../../plugins/prism_ui/)、[动效规范](../../.agents/architecture.md)、[玻璃](../../.agents/liquid-glass.md) | 先还原状态布局、字体、超椭圆、滚动、键盘、返回手势、分栏，再测 shader、模糊/截图、前后台和帧时；没有可靠渲染证据时采用明确的轻量样式，不默认为等价。 |
| 本地化与资源 | [arb](../../arb/)、[资源准备](../prepare.mjs) | 原版文案和免责声明作为来源，校验中英键、参数和复数；ArkUI 和 Flutter 不重复要求用户同意同一版本，未同意不启动服务。 |

### 单核心与跨进程边界

**已验证的路线**：保留上游 Dart → `CoreClient` → FFI → Concord，让另一进程只处理系统能力。API 26 电脑模拟器用 [ChildProcess](../test/tunnel/TunnelPeer.ets) 代替扩展，用本机数据报代替 TUN，用回环绑定代替系统保护。实验包不监听公网、不设置系统路由。

1. [控制通道](../native/control_socket.cpp)使用应用私有目录、锁、同 UID 校验和 `SOCK_SEQPACKET`。仅明确请求描述符的操作接受一个 `SCM_RIGHTS`，拒绝截断、额外描述符或不匹配的回执，收到的副本必须具有 `FD_CLOEXEC`。不能把进程内的描述符数字经 MethodChannel 发给另一个进程。
2. [隧道生命周期](../flutter/ohos_tunnel.dart)从已配置且无故障的引擎启动，获取交付给 `concord_adopt_fd` 的句柄，调用 `tun.start`，验证数据面后再确认引擎状态。反向用主进程的出站套接字向对端请求一次回环绑定。扩展侧不需要再初始化 Concord。
3. `HarmonyBackend` 串行处理生命周期。停止、重启、断线和关闭会使旧请求失效。回执丢失也按已请求的步骤清理：`tun.stop` → `engine.stop` → 核实状态 → 释放对端。变更超时或清理无法确认时拒绝在该后端实例上重试。断开 FFI 会话不等同于销毁进程内的核心。

**真机准入**：将实验对端换为 `VpnExtensionAbility`，仅在扩展内创建和销毁系统连接；先用本包的单地址路由验证 TUN 交付、逐套接字 `protect`、授权撤销和回收。核对后台冻结、进程退出、切换网络及迟到回执。未通过不得启用共享客户端的连接按钮，也不能在保护失败时改走直连。`Developer` 的 [setup](../../lib/providers/actions/setup.dart) 还会跳过监听，不能只移除启动拦截就报告已连接。

**扩展持核路线**：[ARM64 持核验收](../flutter/README.md#arm64-扩展持核验收)已在独立测试界面验证：同一扩展可跨控制端离线继续收发，接回后能主动停止。退出 UI 进程则观察到系统销毁扩展，未取得完整回执。两种情况不能合并验收。下图是普通版的目标边界，不是已接入的功能：

```text
上游 Dart 页面 → 现有 Provider → CoreBackend
   │ MethodChannel：发命令、查询快照；EventChannel：已裁剪状态
   ▼
UI 进程 ArkTS TunnelFacade
   │ 受保护的跨进程命令 / 回复，不带任意核心方法名
   ▼
VpnExtensionAbility → TunnelCoordinator → N-API → Concord
```

[FlutterPage](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/engine/src/flutter/shell/platform/ohos/flutter_embedding/flutter/src/main/ets/embedding/ohos/FlutterPage.ets) / [FlutterEntry](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/engine/src/flutter/shell/platform/ohos/flutter_embedding/flutter/src/main/ets/embedding/ohos/FlutterEntry.ets) 是宿主嵌入入口；[MethodChannel](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/engine/src/flutter/shell/platform/ohos/flutter_embedding/flutter/src/main/ets/plugin/common/MethodChannel.ets) 和 [EventChannel](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/engine/src/flutter/shell/platform/ohos/flutter_embedding/flutter/src/main/ets/plugin/common/EventChannel.ets) 解决 Flutter 与宿主的通信，**不解决** UI 与 VPN 扩展不同进程的问题。

**当前实验边界**：[只读观察通道](../flutter/ohos_observation.dart)复用上游 `CoreClient`、`RpcCoreApi` 和 DTO。持核端通过原有控制连接交付匿名套接字；[持核侧](../flutter/vpn/CoreObservation.ets)限定方法和参数，控制命令仍由 `TunnelCoordinator` 仲裁。观察通道不负责切组、测速、应用配置或启停服务。

- [观察容器](../flutter/ohos_dashboard.dart)按会话隔离引擎、连接、流量、代理组和 DNS，不挂完整 `CoreManager`。第四路 `proxy.watch` 持续接收快照和增量，交给上游 `ProxyWorker` 与 [ProxyBook](../../lib/core/api/proxy_book.dart) 构组。只反映远端选择，不合并本地配置选择。重同步重新取快照。第五路 `dns.watch` 没有初始快照，真实条目进入历史，计数另含核心报告的丢弃数。断开时清空本代状态，释放订阅不等于停止唯一核心。
- [只读仪表盘卡片](../flutter/README.md#五路只读观察与仪表盘卡片)与上游 `CoreManager` 的日志和连接计数订阅已由 ARM64 CPF 覆盖，包括 `OwnerProfile.vpn` 合成选择器、首次等待、断开清空和接回新会话。实验 UI 有数据时镜像上游流量卡与只读连接统计卡；代理操作未开放，设备持核全流程本轮未实测。普通包首页仍未连接远端核心。
- **大快照**：[匿名数据端点](../native/observation_port.cpp)按长度分段收发，客户端直接交付字节，观察回包上限 4 MiB；不改变控制帧、1 KiB 请求或服务监控的上限。API 26 电脑模拟器两轮均从真实核心解出 1,400 个合成节点，最大回包 75,241 / 75,242 字节，断开 5.876 秒期间继续回包，接回同一核心后有新回包。核对停止回执、子进程退出和界面存活。CPF 测试另覆盖 4 MiB 边界、DNS 丢弃数、代理重同步和迟到响应。全量配置写入、持核进程回收和真机 VPN 生命周期仍需验证。

切换普通版前先确认未授权和未连接时的本地配置操作不依赖运行中的 VPN。上游页面仍调用原来的 `CoreBackend` 和 `CoreClient`，在鸿蒙侧替换会话通道，不把扩展的控制快照冒充完整 RPC 响应。接回必须校验刚检查的实例、代次和序号，控制端不得重放启动。主动退出须等清理回执；系统强制回收时，先以受支持的系统能力确认旧 VPN 清理，不能仅凭进程消失清除未确认标记。满足以上条件后再移除普通版的本地 FFI 启动入口和同进程内存条件，禁止并行持有两份核心。

建议 DTO 统一 `schemaVersion`、`instance`、`generation`、`seq`、`requestId`、`revision`，ID 使用稳定字符串。命令回执仅表示被接收，最终状态依快照。遇到旧代消息丢弃，缺口主动重取，未知枚举降级到“未知”而不是“已连接”。引擎销毁取消 UI 订阅，不停止隧道；返回导航由一层决定，避免两端同时 pop。状态推送不包含 FD、签名材料、原始订阅地址或核心 IPC 令牌。

### 共享客户端到系统 VPN 的验收路径

[ARM64 独立验收包](../flutter/README.md#arm64-系统隧道验收) `org.flclash.harmony.vpncheck` 使用原版入口、仪表盘、配置队列和客户端已连接的一个核心。仅该投影在手动电源操作上调用受限验收事务，普通包的自启和服务限制不变。`VpnExtensionAbility` 只处理本次请求的 VPN ID、连接与套接字保护；通过同 UID 的私有通道交付一次 TUN 描述符，不接受外部配置、路径或通用 RPC。反向保护传的是套接字副本，不是另一个进程的整数。系统销毁和原路由均须独立确认。授权期间上游生命周期版本或空配置条件变化，放弃应用合成配置。

这是验证进程边界的中间构建，不代表已支持常驻代理。[API 26 平板记录](../flutter/README.md#api-26-平板实测)已覆盖取消、拒绝和已授权后的单地址收发、保护与回收。首次允许后有一次未完成。新版把停止请求的效力提前到申请授权之前，同一 TUN 上检查三条独立连接；[授权、中断及多连接](../flutter/README.md#授权与中断复测)仍需真机复测，撤权、切网和后台冻结也需分别验收。如果前台进程冻结导致转发停滞，应改由扩展持有唯一核心，前台改为连接该核心；不要并行启动两份或在扩展不可用时跳过保护。

## 5. 验收和下一步

| 切面 | 已验证 | 剩余门槛 |
| --- | --- | --- |
| 构建 | 固定 CPF、引擎与 HAR，API 26 双 ABI Debug；清单、SQLite 原生资产、Concord 导出和 ELF 检查 | ARM64 AOT 真机配置应用、依赖许可证与正式分发 |
| 页面与交互 | [真实 MatePad](../flutter/README.md#设备与输入) 竖屏全屏、自由多窗两组导航临界点、缩至最小、最大化还原、代理选择保持、标题栏最小化与恢复；主机同一组件树的多尺寸几何对照 | 物理手机、键鼠与输入法、无障碍、真机玻璃和帧时序；不能用窄窗代替手机实测 |
| [编辑器](../flutter/README.md#配置编辑器) | 两种 ABI 的 FRB 库；电脑模拟器的运行时配置搜索、本地编辑、折叠、校验失败、撤销重做和覆盖安装；主机六种窗口输入组合与分段 UTF-8 | MatePad 上的输入法组合、长按选区与自由多窗中途切换、大文件峰值内存 |
| [系统字体](../flutter/README.md#系统字体) | 两种 ABI 的系统绘图依赖和字体管理器导入；电脑模拟器的字体预览、搜索、覆盖安装保留选择、切回默认 | MatePad 的实际字体清单、中文和混排回退、系统字体变化后重新加载 |
| 服务 | 本地核心握手和配置处理；[跨进程实验](../flutter/README.md#跨进程实验包)验证描述符交付与取消；共享验收包已在真机完成单应用、单地址系统 TUN 收发与回收 | 复测首次授权与撤销、后台冻结和切网；在接入常驻服务之前验证进程死亡重连、路由回滚、DNS 与真实出站 |
| 持核观察 | [独立回环](../flutter/README.md#持核实验复核)以及 ARM64 CPF 观察/管理器组件测试（58 项）和 Developer Debug HAP 构建 | MatePad 扩展订阅起止、断开与接回、进程回收和系统清理；本轮未装机，不能以模拟器回环代替 |
| 维护 | 实际依赖锁、界面差异和锚点负例；保留独立诊断包 | 目标上游版本ARM64 重建、冷启动和稳态/峰值 RSS、120 Hz 帧预算、升级与回退 |

每次更新按[同步手册](upstream-sync.md)重新验收；不要由页面可见推断后端能力，也不要把模拟器帧率当作设备性能。
