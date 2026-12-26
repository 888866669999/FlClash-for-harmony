# Flutter 鸿蒙迁移：能复用什么，怎样做一次能决定路线的实验

[四轮路线](roadmap.md) · [系统边界](network-and-references.md) · [上游同步](upstream-sync.md)

2026-12-26 源码和锁文件快照。**未用鸿蒙 Flutter 构建本应用，未声称 HAR 已跑通。** 此处“原生鸿蒙”指 Stage 应用、系统 VPN 扩展和 OHOS ABI，不经 Android 兼容层；界面是否嵌入 Flutter 是独立决策。

## 决策：网络层不等 Flutter，UI 留一个可撤销的实验位

| 路线 | 复用收益 | 真正要付出的成本 | 本轮选择 |
| --- | --- | --- | --- |
| Stage + ArkUI + 原生扩展 + Concord | 已有系统探针、工具链和核心；可复用配置/协议、资源、交互与测试语义 | 页面和部分状态模型要重写，日后需跟踪上游行为与视觉变化 | **主线**。先做受限客户端，争取最早发现网络与生命周期问题。 |
| Stage + Flutter HAR 单页/页面组 + 同一原生扩展 | 可逐步复用 Dart 业务逻辑、Riverpod、prism_ui 与部分视图，不动 VPN 所有权 | 需要引擎、双页面栈、插件、通信、AOT 和渲染验证 | **独立实验**。先无插件假数据，再同一只读快照，最后做可取消的操作。 |
| 直接把上游 Flutter 根工程当 OHOS 宿主 | 理论上 UI 差异最少 | 需要同时打通全部依赖、平台分支、构建钩子、原生包、数据库与 VPN 扩展；上游每次升级都可能重开冲突 | **暂不走**。不改根约束，不用 Flutter 模板覆盖现有 `ohos/`。 |
| UI 和扩展各开一份引擎/核心 | 无必要收益 | 双重生命周期、重复监听、权限与依赖污染、持久配置写冲突 | 排除。Flutter 引擎最多在 UI 进程，Concord 只在扩展。 |

**选择依据不是页面数量，而是能否复用上游且不破坏平台隔离。** 如果最终坚持全 ArkUI，本实验产出的 DTO、依赖清单、可复用纯 Dart 行为样本、UI 对比矩阵仍可直接用于维护。

## 1. 框架版本要过三道关

[CPF-Flutter 迁移公告与合仓说明](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/README.md)：新仓在 CPF-Flutter，3.50 线 SDK 和引擎已合仓。旧组织的历史示例可参考，不把旧镜像 `master` 当作受支持版本。以固定 SHA、实际 Dart 版本、引擎制品是否匹配为准。

| 快照/标签 | 核查基线 | 与本仓的关系 |
| --- | --- | --- |
| [FlClash 根约束](../../pubspec.yaml)、[锁文件](../../pubspec.lock)、[CI](../../.github/workflows/build.yaml) | 项目语言 `>=3.10.0 <4.0.0`，Flutter `>=3.50.0`；锁文件实际 Dart `>=3.14.0 <4.0.0`；上游 CI Flutter `3.50.3` | 语言版本够不等于 lock 可解析，更不等于完整 AOT 可过。 |
| [`3.44.9+ohos-1.0.0`](https://gitcode.com/CPF-Flutter/flutter_flutter/tree/fda3a43c32421c5cba9bcd5488b82903575e448d) | Dart 3.12.2 基线 | 不满足当前 Flutter 与锁定 Dart 基线。可借鉴示例，不降整个项目。 |
| [`3.47.9+ohos-1.0.0-beta`](https://gitcode.com/CPF-Flutter/flutter_flutter/tree/0a858529a99121a450dc6f8b221c57f84f300bb8) | Dart 3.13.7 基线 | 同上。 |
| [`3.50.0+ohos-0.0.1-pre`](https://gitcode.com/CPF-Flutter/flutter_flutter/tree/6a06546f5753d1f8f8e30b7d59e3a8a376b5e0a9) | Dart 3.14.0 基线，预发布标签 | 仅作为实验候选，须记录工具实际报告的版本及解析结果。 |
| [`oh-3.50.0-preview` 调研时分支头](https://gitcode.com/CPF-Flutter/flutter_flutter/tree/9b4e3db89ed77afbfe625e074e78b70e4c6d928e) | `9b4e3db8`，不是上行标签 `6a06546f`，工具源码以下以分支头为准 | 本次核查未见与上游 CI `3.50.3` 等价的稳定 OHOS 标签；后续要按日期重新查，不把分支名写成不可变依赖。 |

第三道关是实际代码。[上游版本门禁](../../test/tool/flutter_pin_test.dart)记录 Dart 3.14.0 编译 `SetupConfigApplier.apply` 时曾触发 `linearscan.cc` 的 AOT 断言，Dart 3.14.2 修复；其他失败还涉及 Android/桌面，不外推到 OHOS。**不能由版本号断言鸿蒙一定崩，也不能拿空项目 Debug 成功消除风险。** 单页若避开该代码，只能证明该单页；全量复用结论必须有可达的真实配置应用路径 Release/AOT 样本。

## 2. 当前工程的迁移面积

用根 `pubspec.lock` 与解析后的 `.dart_tool/package_config.json` 定位实际包，逐个读取 `pubspec.yaml` 的 `flutter.plugin.platforms` 和 `hook/build.dart`，不只查插件市场名称。这是本机已解析依赖的静态快照，**不是兼容率测试**。

| 类别 | 核对结果 | 解读 |
| --- | --- | --- |
| 锁定依赖 | 203 包：37 直接主依赖、15 开发、151 传递；按来源 189 hosted、8 SDK、6 path | 含开发包和平台分包，不是 203 个功能都要重写。 |
| 插件声明 | 44 包有非空 `platforms`，扣除 SDK `integration_test` 为 43；这 43 包中声明 `ohos` 的是 0 | 联邦插件有多个平台实现，不是 43 个独立用户功能。不能从“未声明”推出纯 Dart 逻辑不能运行，也不能从有同名 fork 推出兼容。 |
| 构建钩子 | `native`、`objective_c`、`setup`、`sqlite3` 共 4 个 | 钩子存在不代表所有目标都会执行，必须检查实际 target、产物及消费者。 |
| 根 `lib/` | 521 个 Dart 文件，其中 63 个涉及 `dart:io`，8 个涉及 `dart:ffi`；UI 相关目录 `ui/views/widgets/pages/features` 共 254 个文件 | 文件可重叠，不能相加估算工期。做平台 API 和入口可达性分析，不全量替换 `dart:io`。 |
| `plugins/prism_ui/` | `lib/` 156 个 Dart 文件，另有 2 个 shader | 材质与运动依赖真实渲染后端，不是普通控件移植。先验证最重的一页再选路线。 |

### 八个直接插件：优先用什么替代

以下版本为**本仓锁定版本**；社区对照是 [CPF flutter_packages `da848600`](https://gitcode.com/CPF-Flutter/flutter_packages/tree/da84860027e1ebfff08798b8ee1d9f2cc29a6fca) 的主包快照。`_ohos` 实现存在、主包约束可解、宿主成功注册、真机行为相同是四个不同结论。

| 直接插件 | 差距 | 首版建议与验收 |
| --- | --- | --- |
| `path_provider 2.1.6` | [对照主包](https://gitcode.com/CPF-Flutter/flutter_packages/blob/da84860027e1ebfff08798b8ee1d9f2cc29a6fca/packages/path_provider/path_provider/pubspec.yaml)在此快照未声明 OHOS | ArkTS Context 提供本进程私有目录能力；业务向扩展传逻辑 ID，不把 UI 文件路径直接当扩展路径。检查清缓存与重启。 |
| `shared_preferences 2.5.6` | [社区主包 2.5.5](https://gitcode.com/CPF-Flutter/flutter_packages/blob/da84860027e1ebfff08798b8ee1d9f2cc29a6fca/packages/shared_preferences/shared_preferences/pubspec.yaml) 低于根下限，指向 `shared_preferences_ohos` 的浮动 `oh-3.44.9-release` | UI 非秘密偏好可走 ArkTS Preferences；跨进程只有服务写运行状态。核对类型、原子性、首次升级和默认值。 |
| `package_info_plus 10.2.2` | 已锁包没有 OHOS 注册；未证明同版本替代可用 | 由宿主读取自身 bundle 版本、构建号；和 `prepare.mjs` 的版本/声明版本分开核对。 |
| `file_picker 13.5.0` | 社区有 [file_selector_ohos](https://gitcode.com/CPF-Flutter/flutter_packages/tree/da84860027e1ebfff08798b8ee1d9f2cc29a6fca/packages/file_selector/file_selector_ohos)，**不是** `file_picker` 的等价联邦实现 | 用户主动调用系统文件选择器，处理取消、URI 权限、流式限长与导入私有副本。无需广泛文件权限。 |
| `url_launcher 6.3.3` | [社区主包 6.3.2](https://gitcode.com/CPF-Flutter/flutter_packages/blob/da84860027e1ebfff08798b8ee1d9f2cc29a6fca/packages/url_launcher/url_launcher/pubspec.yaml) 低于根下限；有 OHOS 实现 | 公共帮助链接只由 UI 使用受限 Intent/Want；无处理器可回退。禁止把私密订阅交外部浏览器。 |
| `dynamic_color 2.1.0` | [实际为仓内 path 包](../../plugins/dynamic_color/pubspec.yaml)，不能只查 pub.dev | 先固定设计色与明暗主题，后验证系统取色、对比度和自定义主题。无动态色不阻塞网络。 |
| `image_picker 1.2.4` | [社区主包 1.2.3](https://gitcode.com/CPF-Flutter/flutter_packages/blob/da84860027e1ebfff08798b8ee1d9f2cc29a6fca/packages/image_picker/image_picker/pubspec.yaml) 低于根下限，引用 `oh-3.44.9-dev` | 后置。UI 进程调系统照片选择能力，仅处理用户选择的内容，验证取消、临时 URI 和权限。 |
| `mobile_scanner 7.5.0` | 已锁包无 OHOS 注册；camera 插件不等于整套扫码实现 | 后置。单独评估系统扫码能力与授权；始终只在 UI 进程，扩展不能加载相机模块。离线文件/文本导入保持独立。 |

即使主包替换能编译，也要比对 `platform_interface` 版本、插件注册、嵌套 Git ref、传递依赖与许可证。只在隔离模块固定已核对的提交，不在根 `dependency_overrides` 降级或使用长期浮动分支。社区[第三方库目录](https://gitcode.com/CPF-Flutter/docs/blob/6f96fba14ab957f03ea4a7ee7c607a0a1e55851a/ThirdpartyLibrarites.md)用于发现候选，不是本项目验收记录。

## 3. 更早的阻塞项：构建时被当成 Linux

这是**源码中能直接连起来的风险**，还不是本仓 OHOS Flutter 编译失败记录：

1. [OhosAssetTarget](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/packages/flutter_tools/lib/src/isolated/native_assets/targets.dart#L408-L432) 内部保留 `OS.ohos`，却在交给第三方 hook 的 `CodeAssetExtension` 中使用 `targetOS: OS.linux`，以兼容尚不识别 OHOS 的 hosted `code_assets`。这是构建输入，**不意味着 Dart 运行时就是 Linux**。工具使用 `code_assets 2.1.0`、应用锁 `1.2.1`，两套依赖图本身也不构成 pub 冲突证明。
2. 根 `pubspec.yaml` 同时启用 `setup` 与 `native` 的 `build_assets`。[CoreBuilder](../../plugins/setup/setup_hooks/lib/src/core_builder.dart) 接受 Linux；[Target](../../plugins/setup/setup_hooks/lib/src/target.dart) 会把它映射为 `*-unknown-linux-gnu` 并启用桌面 Helper。真正的 [OHOS 构建脚本](../build-native.mjs) 是 `aarch64-unknown-linux-ohos` / `x86_64-unknown-linux-ohos`，不是 GNU/Linux。
3. [native hook](../../plugins/native/hook/build.dart) 和 [Rust 依赖](../../plugins/native/rust/Cargo.toml) 还涉及 `cfg(target_os = "linux")` 的 GTK、GDK、ksni、zbus。即使手动改 triple，OHOS Rust 也要检查 `target_env` 以及依赖树，不能靠架构名相同就复用桌面二进制。`sqlite3` 的打包、加载和 Drift 迁移独立验证；`objective_c` 查是否正确跳过。
4. [OHOS builder](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/packages/flutter_tools/lib/src/ohos/ohos_builder.dart#L310-L335) 还会打包原生资产。必须检查 HAR/HAP 内实际 ELF 的 Machine、SONAME、NEEDED、强导入和重复库，拒绝 GNU `libc.so.6`、桌面图形栈、Helper、第二份核心和错误 ABI；仅看 `pub get` 或打包绿灯不够。

**工程选择**：独立 UI module 起步，根本不引入桌面 setup/native 和 VPN 二进制。需要完整业务时，优先抽独立平台接口并按能力注入，必要时在专用 OHOS flavor 显式选择宿主提供的资产；先给真实 Linux 保留回归。不得从宿主机 OS 猜目标，不全局关闭 hooks，不往根包塞一个能过编译却无运行库的空实现。

## 4. 按文件拆分迁移，而不是把 `isAndroid` 改成 `isMobile`

| 切面 | 上游入口 | 对接方法与不能跳过的检查 |
| --- | --- | --- |
| 平台识别 | [main.dart](../../lib/main.dart)、[system.dart](../../lib/common/system.dart)、[enum.dart](../../lib/enum/enum.dart)、[OHOS TargetPlatform](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/packages/flutter/lib/src/foundation/platform.dart) | 当前 `SupportPlatform` 无 OHOS，VPN 按钮等限 Android；fork 增加 `TargetPlatform.ohos` 会影响穷尽 switch。先在实验适配层注入 capabilities，不把新 enum 硬写进仍用上游 Flutter 的共享代码。 |
| 核心入口 | [CoreController](../../lib/core/controller.dart)、[CoreManager](../../lib/manager/core_manager.dart) | 当前 Android 用 `coreLib`、否则 `coreService`；OHOS 不能落入桌面服务。单页走受限 `TunnelFacade`，后续若迁完整层才提供 `OhosCoreBackend` 或显式分派，不能让 UI 获得任意配置写权限。 |
| 状态与配置 | [state_sync](../../lib/core/state_sync.dart)、[recipe](../../lib/common/recipe.dart)、[proxies](../../lib/providers/actions/proxies.dart) | 优先复用纯模型、格式、原版输入/输出金样。订阅在扩展内，界面只收已裁剪快照，不复用原桌面 RPC 套接字生命周期。 |
| 存储 | [路径](../../lib/common/path.dart)、[偏好](../../lib/common/preferences.dart)、[数据库](../../lib/database/profiles.dart) | 运行中的选择与已接受配置由扩展唯一写，UI 不另开同一数据库。迁移要覆盖旧样本、schema/version、回退，不能把主机 SQLite 能用等同于 OHOS 可装载。 |
| 视觉和交互 | [首页](../../lib/views/dashboard/dashboard.dart)、[prism_ui](../../plugins/prism_ui/)、[动效规范](../../.agents/architecture.md)、[玻璃](../../.agents/liquid-glass.md) | 先还原状态布局、字体、超椭圆、滚动、键盘、返回手势、分栏，再测 shader、模糊/截图、前后台和帧时；没有可靠渲染证据时采用明确的轻量样式，不默认为等价。 |
| 本地化与资源 | [arb](../../arb/)、[资源准备](../prepare.mjs) | 原版文案和免责声明作为来源，校验中英键、参数和复数；ArkUI 和 Flutter 不重复要求用户同意同一版本，未同意不启动服务。 |

### 两层桥而不是一根“万能通道”

```text
Dart 页面 / ViewModel
   │ MethodChannel：发命令、查询快照；EventChannel：已裁剪状态
   ▼
UI 进程 ArkTS TunnelFacade（ArkUI 页面也走它）
   │ 受保护的跨进程命令 / 回复，不带任意核心方法名
   ▼
VpnExtensionAbility → TunnelCoordinator → N-API → Concord
```

[FlutterPage](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/engine/src/flutter/shell/platform/ohos/flutter_embedding/flutter/src/main/ets/embedding/ohos/FlutterPage.ets) / [FlutterEntry](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/engine/src/flutter/shell/platform/ohos/flutter_embedding/flutter/src/main/ets/embedding/ohos/FlutterEntry.ets) 是宿主嵌入入口；[MethodChannel](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/engine/src/flutter/shell/platform/ohos/flutter_embedding/flutter/src/main/ets/plugin/common/MethodChannel.ets) 和 [EventChannel](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/engine/src/flutter/shell/platform/ohos/flutter_embedding/flutter/src/main/ets/plugin/common/EventChannel.ets) 解决 Flutter 与宿主的通信，**不解决** UI 与 VPN 扩展不同进程的问题。

建议 DTO 统一 `schemaVersion`、`instance`、`generation`、`seq`、`requestId`、`revision`，ID 使用稳定字符串。命令回执仅表示被接收，最终状态依快照。遇到旧代消息丢弃，缺口主动重取，未知枚举降级到“未知”而不是“已连接”。引擎销毁取消 UI 订阅，不停止隧道；返回导航由一层决定，避免两端同时 pop。UI 绝不拿 FD、签名材料、原始订阅地址或核心 IPC 令牌。

## 5. 独立实验操作单（未来执行）

文档入口：[混合开发 module](https://gitcode.com/CPF-Flutter/flutter_samples/blob/29b724e0e7224efd8119a82cf9f86a92b36c3dd4/docs/ohos/hybrid-development/using-module.md) · [应用集成](https://gitcode.com/CPF-Flutter/flutter_samples/blob/29b724e0e7224efd8119a82cf9f86a92b36c3dd4/docs/ohos/app-development/flutter-ohos-integration.md) · [插件开发](https://gitcode.com/CPF-Flutter/flutter_samples/blob/29b724e0e7224efd8119a82cf9f86a92b36c3dd4/docs/ohos/plugin-and-package/developing-plugin.md)。最终命令以固定版本的 [build_har.dart](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/packages/flutter_tools/lib/src/commands/build_har.dart) 与 [ohos_builder.dart](https://gitcode.com/CPF-Flutter/flutter_flutter/blob/9b4e3db89ed77afbfe625e074e78b70e4c6d928e/packages/flutter_tools/lib/src/ohos/ohos_builder.dart#L466-L513) 为准。

1. **R1 旁路 F0：工具链**。仓库外固定 CPF SDK、引擎制品、DevEco/CLI、JDK、Node、OHPM、独立 `PUB_CACHE`；保留上游 Flutter 3.50.3、项目锁文件和现有 `ohos/` 不变。先核查命令行工具是否足够，不假定 CLI 能替代完整 IDE 环境。用绝对的 SDK 可执行路径变量而非改全局 PATH。
2. **R2 旁路 F1：空 module**。在空的实验目录使用下列示意命令，先确认 `--help` 与已安装预览一致。`buildHar` 需要 module 且已解析依赖，默认 `ohos-arm64`；`ohos-x64` 另测。建议两套独立输出，避免后一次覆盖前一次。

```powershell
# 当前目录必须是仓库外的隔离实验目录，变量指向专用 OHOS Flutter。
$flutterOh = Join-Path $env:FLUTTER_OHOS_HOME 'bin/flutter.bat'
& $flutterOh --version
& $flutterOh create -t module flclash_ui_lab
Set-Location flclash_ui_lab
& $flutterOh pub get
& $flutterOh build har --help
& $flutterOh build har --target-platform=ohos-x64 --debug
# 在独立的同源实验副本中另做 ARM64 发行编译，不表示已上设备。
& $flutterOh build har --target-platform=ohos-arm64 --release
```

3. 在独立 Stage 样例宿主接入生成的 `flutter_module.har` 和 `flutter.har`，按构建器提示配置 `@ohos/flutter_module` 依赖和 `@ohos/flutter_ohos` 覆盖，并核对插件 HAR。该快照 `buildHsp` 未实现，不能把 HSP 当现成退路。检查打包内容、双 ABI、运行时库、NDK 符号和插件注册。不篡改主工程的双库白名单。
4. **R3 旁路 F2：有代表性的单页**。用同一合成快照分别渲染 ArkUI 与 Flutter 的首页/长列表；先只读，再加“选择、取消、重连”假接口。引入一个真实 prism_ui 材质与动画、一个本地化和一个平台能力，不接真实订阅。用渲染失败、重复注册、重进页面、背压与旧消息回放验证适配边界。另建 AOT 样本让实际配置应用路径可达，检查 hooks 的真实输入和 ELF。
5. **R4 评审 F3**。比较相同 SDK、相同 ABI、相同构建类型的两组结果。下列任一硬门槛不过，继续 ArkUI，不合入 Flutter 实验；全部通过再按单页逐步接入，保留原生回退，不一次性切换所有页面。

| 硬门槛 | 所需证据 | 本次状态 |
| --- | --- | --- |
| 可重复构建 | 全新目录重建、依赖与引擎版本可追、双 ABI 清单、Release/AOT 与必要插件通过，无意外桌面库 | 未构建，源码已识别风险 |
| 隔离与正确性 | 扩展不加载 Flutter 或禁用模块；两 UI 使用同一契约，进出页面、停止和重连不产生第二份核心或过期选择 | 设计约束，待实现 |
| 真实视觉和输入 | 横竖屏、分栏、系统返回、中文输入法、大字体、深浅色、前后台、shader 与无障碍焦点对比 | 模拟器可初验，用户视觉验收另计 |
| 性能和维护 | 对比冷启动、首帧、包大小、稳态/峰值 RSS、反复进退后增量、长列表与玻璃页掉帧；目标遵循仓库 120 Hz 约 8 ms UI 预算，移动期间不掉帧，启动最多一帧。注明刷新率与测量环境 | 不能由模拟器替代真机；无测量不填数字 |
| 分发与回退 | 逐项核对引擎、`LICENSE`、`LICENSE_HW`、`LICENSE_KHZG`、插件和资产分发；移除 HAR 后原生构建和测试仍通过 | 待正式依赖清单 |

只有当可复用页面节省的维护工作明显高于维护 fork、桥接、两套渲染栈和插件矩阵的成本时，才扩大 Flutter 范围。下一次上游或 CPF 标签变化时，用[同步手册](upstream-sync.md)重做差异与金样，不按“Flutter 已经适配鸿蒙”一句话作决定。
