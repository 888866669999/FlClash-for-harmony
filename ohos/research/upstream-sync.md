# 以后怎样同步 FlClash 上游，而不重做鸿蒙端

[四轮路线](roadmap.md) · [平台与开源对照](network-and-references.md) · [Flutter 迁移](flutter-migration.md) · [原生工程](../README.md)

本文以 2026-12-26 的上游为基线。2026-12-28 已在独立仓库完成两次[历史树合并演练](#历史树合并演练)，没有改动维护分支的上游版本。鸿蒙代码与客户端在[同一仓库](https://github.com/888866669999/FlClash-for-harmony/tree/harmony/next/ohos)，沿用[根 GPL-3.0](../../LICENSE)。日常维护 `harmony/next`，不直接改 `main` 或子模块的提交历史。

## 1. 先保住鸿蒙工作，再谈同步

| 对象 | 本次核对的版本 | 维护方式 |
| --- | --- | --- |
| 调研时 `harmony/next` 的起点、当时远端 `main` | [`3bd22c49e67c1ae805a6278d102bd317435ad844`](https://github.com/concord-net/FlClash/commit/3bd22c49e67c1ae805a6278d102bd317435ad844)，`0.9.7+2026110401` | 只读追踪 `upstream`，默认候选取 `main` 的明确 SHA，发布优先已核实的稳定标签；标签与 main 不混作一条基线。 |
| 远端 `pre` | [`d488ab617865816df06690b39a98f5a14c9b7f46`](https://github.com/concord-net/FlClash/commit/d488ab617865816df06690b39a98f5a14c9b7f46) | 预警和兼容实验，不直接混入生产线。 |
| `concord` gitlink | [`75f4014f32e149732979cf167485820199263400`](https://github.com/concord-net/concord/tree/75f4014f32e149732979cf167485820199263400) | 以选定 FlClash 提交的指针为准，不单独追核心 `main`。 |
| `plugins/prism_ui` gitlink | [`c661c8040033daac613f12e8bedae0f4d061e69f`](https://github.com/chen08209/prism_ui/tree/c661c8040033daac613f12e8bedae0f4d061e69f) | 直接使用上游组件。复核 OHOS 的穷尽分支、桌面输入、材质和 shader。 |
| 工具链 | Flutter 3.50.3、[Rust 1.100.0](../../concord/rust-toolchain.toml)、[native 的 Rust 1.99.0](../../plugins/native/rust/rust-toolchain.toml)、CLI 26.0.1.450、ETS SDK 26.0.1.130 | 一次只变一类。根 Flutter、实验 CPF、鸿蒙 CLI 三套版本分别记录。 |

### 共享客户端的同步门禁

1. 在集成分支合入上游后按目标树的 gitlink 初始化两个子模块。不要把构建副本、CPF SDK 或依赖覆盖回写根项目。先在根目录跑原版 Flutter 检查，再按[独立构建说明](../flutter/README.md)跑两种 ABI。
2. [构建投影](../flutter/project.mjs)按源片段及匹配次数失败即停。锚点不符时先读上游的新调用链，删除已不需要的适配，只改平台差异。`pubspec.lock` 仅允许已登记的 Material、Cupertino 差异，以及普通包将既有 `url_launcher_platform_interface` 改列为直接依赖和加入固定版本、来源及 SHA-256 的 zxing2。升级 CPF 时核查这些差异是否仍需要、OHOS 原生资产目标和 AOT。若上游已提供 OHOS 扫码，先验证无 ScanKit 电脑能否导入图片，再移除离线依赖。
3. 每个 ARM64 模式在对应投影上单独运行 [`verify`](../flutter/README.md#投影统计与差异清单)，记录 `mode`、`frontend.total`、`identical` 和完整 `adapted`，逐路径与上次同模式结果比较。当前普通包 ARM64 为 **249/257**，八个例外见链接中的清单。日志导出、无路径备份恢复、常规启动设置和二维码分流只改普通包。此统计只覆盖五个界面目录和三份源文件，不是完成率。不要固定总数、用数量相等代替路径核对，或从普通包推算持核包例外数。命令失败不能沿用旧报告。

   同步时逐项复核[输入快捷键](../flutter/input-projection.mjs)、[选区](../flutter/selection-projection.mjs)和[内存恢复](../flutter/backup-projection.mjs)的精确锚点。若上游已支持该场景，一并撤销适配和比对例外，更新对应测试后复验，不放宽整个目录。三个内存判断共用投影的 `SupportPlatform.coreInProcess`，不能按桌面模式判断。切到扩展进程时一并移除这三处适配，复测分项显示和编辑入口，并检查资源宿主不再注册。运行 [Node 负例](../test/flutter-projection.test.mjs)和 [CPF 断点测试](../test/desktop_test.dart.in)。

   [启动设置](../flutter/README.md#普通包的启动与后台)须一起核对 `general.dart`、`setup.dart`、VPN 偏好和 `readSsid`。先跑 [Node 设置测试](../test/flutter-startup-settings.test.mjs)和[投影测试](../test/flutter-projection.test.mjs)，确认普通包忽略已存 `autoRun`、跳过定位权限刷新、网络事件固定传 `readSsid: () async => null`，且 VPN 偏好恢复和写入均为关。再用 [CPF 组件测试](../test/startup_settings_test.dart.in)复查已存 `autoRun` 两种值和 en/fr 窄窗：自动运行固定关、按需入口禁用并在语义上不可点击、页脚不溢出且不压到下一组、点击不改偏好和排除列表，最小化仍可切换并保存。只有启动恢复和按 SSID 判断各自具备实际能力并验收后，才撤销对应限制；网络类型回调不等于读到了 SSID。

   普通包动态色沿用上游通道。[ProfileLinkEntry](../flutter/ProfileLinkEntry.ets)只读取系统 `sys.color.brand`，`getCorePalette` 返回空，不合成调色板。`checkInputs` 固定通道字符串、`invokeMethod<int>('getAccentColor')` 和 `invokeMethod<List<dynamic>>('getCorePalette')`；`checkFrontend` 纳入 `plugins/dynamic_color/lib`。先跑[Node 颜色通道用例](../test/flutter-links.test.mjs)和[投影测试](../test/flutter-projection.test.mjs)，设备上的系统品牌色、明暗对比度、自定义主题和恢复默认仍须人工验收。

   普通包配置导出只改上游 `Profile.exportFileName` 的保存建议：`harmonyProfileExportName` 清理路径分隔符、控制字符、前导点和 Windows 保留名，原标签、配置字节与 `saveFile` 调用不变。`checkFrontend` 把它归入 `documentSources`；先跑[Node 文档用例](../test/flutter-documents.test.mjs)，再用 CPF [导出用例](../test/profile_export_test.dart.in)核对非法字符、保留名、原标签和字节。真实系统选择器的取消、目标非空拒绝与最终保存位置仍须人工验收。

   [注入文件清单](../flutter/projection-sources.mjs)由同步预检、投影和打包复核共用。上游开始提供同名文件时，即使内容相同也必须先人工决定去掉哪个适配。预检检查基线和候选树，Prism 子模块内部的占用由本地投影前检查拦截。五种模式逐项比对各自的新增源码，拒绝跨包混入。持核实验还应对照上游 CoreManager 的连接与 DNS 计数、CommonAction 的采样、观察端的只读参数范围和统计卡依赖；只有 x64 持核实验的独立容器挂载完整管理器，验证启动和撤订。
   窗口同步先跑 [Node 宿主用例](../test/flutter-host.test.mjs)、[输入用例](../test/flutter-input.test.mjs)和[投影测试](../test/flutter-projection.test.mjs)，再用根 Flutter 运行[窗口桥](../test/ohos_window_test.dart)、用 CPF 运行[关闭用例](../test/window_close_test.dart.in)，核对平板和手机的交互判定、标题栏与 API 15 门控、同窗、换窗与换引擎的迟到回调、重复关闭合并、最小化失败重试及返回键归属；主机和 CPF 替身不构成设备通过。用挂载的完整首页跨越侧栏和密度断点，确认电源按钮始终占据上游指定的正方形空间。复测窗口重建后旧引擎清理、旧查询返回、外部链接冷启动和热启动，并人工复核自由窗标题栏关闭、最小化与前台恢复。CPF 主机不是 OHOS 运行时：当前普通包同进程内存卡总是显示趋势图。切到分进程时须复测英文分项图例；主机默认测试字体下 841 × 823 切至 1100 × 500 时曾在宽 158、高 92 的摘要区溢出 4 个逻辑像素，两种仪表盘平台参数均可复现。在测试副本加载 CPF SDK 自带的 Roboto 常规、中等和粗体后，英文分项模式的原来的 15 次缩放未复现；当前另加 380 × 362 一档。不能据此认定真实设备通过或同样溢出。
   代理页须额外覆盖展开侧栏直接跳到最窄窗并恢复（含视口先到、导航晚一帧），检查首行列数、选中徽标和测速入口。若上游已让退场侧栏不再挤压内容，先移除 `app_manager.dart` 的窗口投影与 `HarmonySidebar`，再用相同缩放用例确认。 普通包自由多窗下限从 `lib/common/window.dart` 的唯一 `desktopWindow.setMinimumSize` 读取；缺失、重复、非常量时查明上游策略后再改 `desktopWindowLimits` 与回归预期。不要把诊断包的 320 × 240 当作桌面产品下限。
   升级 Prism 时跑[同宽切换输入](../test/input_controls_test.dart.in)。`checkFrontend` 还对比动态色、Prism 源码、着色器、依赖声明、应用入口与应用/主题管理器以及三个窗口适配文件；不能在应用包和组件包中各建一份模式值。已挂载的滚动和文本选择控件要随自由多窗切换，不能依赖缩放或重建整个页面。若上游已能响应模式变化，撤掉 `HarmonyInputScope` 和对应的三处文件投影挂点后再测。
   [记录列表](../../lib/features/connection/record_feed.dart)的上游分支默认输入类型在挂载后不变。检查 `RecordFeedView` 在窗口模式变化时是否释放悬停和按压、保持滚动位置。若上游已支持动态切换，删除 `recordFeed` 投影及对应的比对例外，重跑相同测试。只要改了列表，就要一起核对连接、DNS、HTTP 三条路径，不改上游记录缓存、排序、跟随规则和选中逻辑。
4. 在真实 ARM64 MatePad 上用同一配置验证全屏 → 系统自由多窗 → 极窄 → 最大化 → 还原。按实际像素比核算 Flutter 逻辑宽度，在 600、840 两侧各取一档，核对导航、代理列数、标签、首行可操作区域和标题栏关闭。平板始终用桌面交互，手机非自由窗的触控行为用主机用例覆盖，不将窄窗写成手机实测。布局以上游为准，禁止在鸿蒙侧复制算法。
5. `CoreClient`、协议或 Concord 指针改变时，复核 [hello、状态和句柄约定](../flutter/ohos_tunnel.dart)，跑后端主机测试和对应的 ARM64 验收投影。再重建普通包，确认无实验入口或实验桥，Debug 只有四份预期 ELF。旧回环实验不替代系统 VPN 回归。
6. 同步 [协议列表](../../lib/common/protocol.dart)、[链接通道](../../lib/common/link.dart) 或应用启动流程时，对照 [鸿蒙入口](../flutter/ProfileLinkEntry.ets)和打包后清单。回归[冷启动、热启动、取消与确认导入](../flutter/README.md#外部配置链接)，检查所有实验和验收包均不注册链接。不要复制上游的地址解析或确认界面。另测扫码取消、错误、多码、透明图和反色图，检查扫码结果仍走上游解析及配置动作。网络变更须验证初始值、切网、断网和旧引擎解绑；使用本地回环服务验证普通包核心能取规则集，不能以 UI 收到网络事件代替。

7. 上游发版时核对 `pubspec.yaml`、`AppScope/app.json5` 和清单的版本名与构建号。[关于页](../../lib/views/about.dart)、仓库名、发布标签或 `url_launcher` 契约变化时，复核[原生允许列表](../flutter/PublicLinks.ets)和[确认、取消、无处理器回退](../test/public_links_test.dart.in)。启动检查必须在声明通过后，遵守开关且不能触发安装。若上游增加鸿蒙资产，先复核分发签名和安装路径，再改两种 OHOS ABI 不提供自安装器的断言。
8. 升级 `plugins/native` 或 `code_forge` 时，以插件自己的 Rust pin 和 `Cargo.lock` 重建，不能套用 Concord 的版本。检查 Cargo 和各模块的 Linux / OHOS 分支、IPC 与热键的无服务实现。`checkInputs` 核对 FRB 装载名、版本和两端生成哈希；`checkEditor` 对比入口、插件源、绑定和锁，拒绝未登记的变化。检查ARM64 `libnative.so` 的 SONAME、依赖和九个入口（含两种 Rope 句柄的增减引用），重跑[主机用例和 MatePad 手测](../flutter/README.md#配置编辑器)。实验和验收投影不应包含插件 Rust 源、`code_forge` 的输入补丁或装载此库。
9. 核对[系统字体](../flutter/README.md#系统字体)：`system_families` 仅在 `target_env = "ohos"` 时调用鸿蒙管理器，保留原 `sort_families` 和 FRB 接口。ARM64 的 `libnative.so` 只依赖 `libc.so` 和系统的 `libnative_drawing.so`，后者不进 HAP。核对 `OH_Drawing_FontMgr` 的 `Create`、`GetFamilyCount`、`GetFamilyName`、`DestroyFamilyName`、`Destroy` 五个强导入。主机测读取失败、预览和选择；在设备上测系统列表、搜索、退出后重开及恢复默认。上游自带 OHOS 实现时先核对等价性，再撤掉投影分支和本地读取器。

调研开始时 `ohos/` 整体未跟踪，根仓库和两个子模块只有一层历史，子模块的 detached HEAD 与 gitlink 一致。未跟踪文件不在 `git diff` 或远端备份内，首次纳入或后续新增文件时都要显式检查。

日常检出只跟踪维护分支，按需 `fetch --no-tags`。用 `git count-objects -vH` 分别检查根仓库和两个子模块。需要追溯时在独立集成克隆里按需 `--deepen`，合并前验证共同祖先。不要为节省本地空间改写共享历史、强推、手工删除对象或随意执行 `gc --prune=now`。

提交前先检查未跟踪文件、忽略规则、许可证和敏感信息，只暂存已审查的源码和文档。同步前另验干净克隆能按[构建说明](../README.md)重建。不要无差别 `git add -A`，不要用 `clean`、强制切分支、硬重置或重装子模块处理冲突。根 `.gitignore` 的 `docs/` 会匹配子目录，本手册放在可追踪的 `ohos/research/`。生成的库、声明资源、构建缓存、签名材料、设备标识、真实订阅及运行配置一律不提交。

### 分支与所有权建议

- `upstream` 只读；维护仓库的可写远端单独配置，不能把本地分支默认推给上游。长期 `harmony/next` 保留合并历史；每次以 `sync/ohos-<短 SHA>` 集成，失败丢弃候选而不是改写共享历史。对外发布记录上游根 SHA、两个 gitlink、鸿蒙提交和独立构建号。
- 上游文件原样保留，优先维护 `ohos/` 内的平台接入层、行为映射和验证。协议、行为、UI 按上游实现映射，不把整套 Dart 源复制一份。需共同修的 OHOS ABI 或 schema 问题先向其所属上游提最小改动；临时分叉必须记录基线、差异、撤销条件及测试，不能长期修改 detached 子模块工作区。
- 只要根工程仍是原版 Flutter，**不在根生成 OHOS Flutter 模板**。若上游未来也新增 `ohos/`，立即停止自动合并，逐目录比较壳层、扩展、签名与包名、核心所有权和资源生成方式，决定合并还是独立适配目录，不能整目录选择一方。

## 2. 历史样本：为什么不能只看 schema 或代码冲突

在仓库外读取 40 个提交的树，按首次父链统计 [起点 `be88ed1d`](https://github.com/concord-net/FlClash/commit/be88ed1ddfaaba4667f00fdeedaab8576633e0ef) **之后**至 `3bd22c49`，包含终点，共 39 次，日期 2026-12-20 至 12-23。每列是该路径被触及的提交数，可重叠，不能求和或外推为固定更新频率。

| 路径 | `concord` | `plugins/prism_ui` | `pubspec.yaml` | `arb` | `lib/providers/actions` | `lib/core` | `android` | `lib/views` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 触及提交 | 8 | 7 | 1 | 6 | 5 | 2 | 2 | 15 |

复查命令（需足够历史；在临时只读克隆中运行）：

```powershell
$range = 'be88ed1ddfaaba4667f00fdeedaab8576633e0ef..3bd22c49e67c1ae805a6278d102bd317435ad844'
git rev-list --first-parent --count $range
foreach ($path in 'concord','plugins/prism_ui','pubspec.yaml','arb','lib/providers/actions','lib/core','android','lib/views') {
  $count = git rev-list --first-parent --count $range -- $path
  "${path}: $count"
}
git ls-tree '16ffb0a^' -- concord
git ls-tree 16ffb0a -- concord
```

**实际对照**：[根提交 `16ffb0a3`](https://github.com/concord-net/FlClash/commit/16ffb0a3b707492f2a511ec75e94a6b1856feebf) 只更换了 `concord` gitlink，将源限制移到脚本之后。结构化比较[旧协议 `bcaa885a`](https://github.com/concord-net/concord/blob/bcaa885ac715afb86ddc4472ca64b7b6b8789904/schema/api.json) 与[新协议 `75f4014f`](https://github.com/concord-net/concord/blob/75f4014f32e149732979cf167485820199263400/schema/api.json)：版本都是 1、方法都是 80 个，方法和 limits 相同，唯一结构化差异是 `$defs.ComposeReport.properties.inbounds.description`。这一处即使被“忽略文档差异”的检查过滤掉，实际配置行为仍改变。因此 ABI、schema、编译和行为金样缺一不可。

| 另一个真实变更 | 容易漏掉的影响 | 鸿蒙端应长期保留的回归样本 |
| --- | --- | --- |
| [应用失败时全部拒绝 `be1c0925`](https://github.com/concord-net/FlClash/commit/be1c0925373769c87e5358f9f9dbe3cb2104c194) | 旧代理可能已不在运行，RPC 返回错误并不等于状态没变 | 先应用良好版，再制造失败；读 `error.data.fellBack` 和 `config.general`，核实真实规则、恢复或安全停机。 |
| [追加系统 DNS `f3cf8dc7`](https://github.com/concord-net/FlClash/commit/f3cf8dc7b9b32f6e27bdf010cd3dc21c244282c6) | 配方顺序变化不会造成 ArkTS 合并冲突 | 固定上游、追加 `system://`、空物理 DNS、切网、重配；比较生成配方和实际查询。 |
| [液态玻璃缓冲 `56666e7c`](https://github.com/concord-net/FlClash/commit/56666e7c0a6add9fed4ca621e135e45449d47ce9) | Metal 修复不是 OHOS 缺陷证据，但会影响视觉参照与性能试验 | 记录影响的页面和渲染假设；ArkUI 比较外观和交互，Flutter 样例另验 shader 和帧时。 |
| [0.9.7 发布 `2f471941`](https://github.com/concord-net/FlClash/commit/2f471941473daa931b2a5b677da8270824c83efa) | 应用版本和声明版本不是同一个东西 | 资源生成、声明文本十节、首次与升级同意状态、包内版本分别验证。 |

2026-12-26 的核查只比较了历史路径和协议结构。上表的四种情形各有自己的验收条件，不能用树合并通过代替。

## 3. 每次更新的可重复流程

### A. 只读盘点，不动工作区

```powershell
git status --short --branch --untracked-files=all
git ls-files --others --exclude-standard -- ohos
git ls-files -- ohos
git rev-parse HEAD
git rev-parse --is-shallow-repository
git remote -v
git ls-tree HEAD -- concord plugins/prism_ui
git submodule status --recursive
git ls-remote upstream refs/heads/main refs/heads/pre
```

检查源、子模块内部是否有未提交工作。没有本地 `upstream/main` 时不能直接拿它 diff。未跟踪的 `ohos/` 尚未保护、目标来源不明、历史不足或工作树不干净，一律止步盘点。私有远端若嵌入令牌，远端信息只在本地查看，不复制进记录。

### B. 独立候选，不在个人工作区试合并

**前提**：鸿蒙已提交且能重建；另建无本地改动的集成克隆，包含维护分支、最后一次成功同步的完整根 SHA、只读 `upstream` 和足够祖先。以下示意在该克隆执行，`$base` 是记录的**最后成功同步上游提交**，不是随便取最新本地 HEAD；`$candidate` 在首次 fetch 后固定，后续不得悄悄漂移。

```powershell
$base = '3bd22c49e67c1ae805a6278d102bd317435ad844'  # 以后用上次通过的上游 SHA
git fetch --no-tags upstream refs/heads/main:refs/remotes/upstream/main
if ($LASTEXITCODE) { throw 'fetch failed' }
$candidate = git rev-parse --verify 'refs/remotes/upstream/main^{commit}'
if ($LASTEXITCODE) { throw 'unknown candidate' }
$localTip = git rev-parse --verify 'harmony/next^{commit}'
if ($LASTEXITCODE) { throw 'unknown maintenance branch' }
$json = node ohos/sync-check.mjs $base $candidate $localTip
if ($LASTEXITCODE) { throw 'stop before integration' }
$review = $json | ConvertFrom-Json
$review.pins
$review.checks
$review.unmapped
if ($review.status -eq 'current') { return }
git log --first-parent --oneline "$base..$candidate"
git diff --stat $base $candidate
git diff --submodule=short $base $candidate -- concord plugins/prism_ui
git ls-tree $candidate -- concord plugins/prism_ui
git diff --name-status $base $candidate -- ohos pubspec.yaml pubspec.lock arb assets lib android plugins tool .github
git merge-tree --write-tree --messages $localTip $candidate
if ($LASTEXITCODE) { throw 'resolve integration conflicts separately' }
```

[预检工具](../sync-check.mjs)只读本地提交对象，不联网补历史，不执行候选代码，不检出或合并。用可信维护版脚本；省略第三个参数时读本地 `HEAD`。参数必须是完整小写 40 位提交 ID。验证基线是双方祖先、三个树都只有两个预期 gitlink、维护端指针未偏离基线、`.gitmodules` 未变，且上游两端均未占用 `ohos`（含大小写变体）。拒绝时非零退出，不输出半份 JSON。它不核实仓库来源、签名、未提交文件、实际子模块 HEAD、构建兼容或合并冲突。

`current` 只代表两个指定的上游 SHA 相同。`review` 表示要人工审阅，**不是允许合入**。`changed` 是禁用重命名检测的净路径差异，移动按旧/新路径分别计算；不会显示中间先改后撤的文件。`checks` 提醒检查核心、配置、生命周期、资源、UI、构建、测试，可重叠；对 `unmapped` 逐条决定去向。两者都不能代替逐提交审核和下文门禁。[隔离测试](../test/sync-check.test.mjs)用临时 Git 仓库验证正反例、UTF-8 路径及成功/失败后引用、索引和工作区不变。

共享客户端按路径追加检查。同一次更新含多条路径时取并集。[分类测试](../test/sync-check.test.mjs)逐条断言下列路径的检查集合，另测近似文件名。除 `plugins/prism_ui/` 内部路径外，每条 `edits` 路径和持核专用的 `core_watch.dart` 至少须命中一类；`plugins/prism_ui` 本身按 gitlink 检查，不按子模块内部路径分类。新增路径规则时补单路径用例，新增投影锚点时补锚点测试，不能只检查混合变更的并集。

| 上游改动 | `checks` | 鸿蒙复测 |
| --- | --- | --- |
| `lib/pages/editor.dart` 和 `editor_*.dart` | `profiles`、`ui` | 打开、查找、校验、保存和放弃更改 |
| `plugins/code_forge/`、native 的 `editor` Dart 接口、Rust API 和 `src/editor/` | `profiles`、`ui`、`build` | [编辑器](../flutter/README.md#配置编辑器)的触控与桌面切换、折叠、撤销、ARM64 构建 |
| `lib/common/system_fonts.dart` | `ui` | 加载成功和失败时的原版主题页 |
| `lib/common/link.dart`、`lib/common/protocol.dart` | `profiles`、`lifecycle` | 外部配置链接的协议、冷启动暂存、热启动和确认导入 |
| native 的 `link` Dart 接口、Rust API 和 `src/window/link.rs` | `profiles`、`lifecycle`、`build` | 外部配置链接通道与ARM64 构建 |
| `lib/common/app_update.dart` | `lifecycle`、`ui` | 版本检查时机、开关、确认及外部链接回退 |
| `lib/views/config/general.dart` | `lifecycle`、`ui` | 普通包启动限制与偏好保留，其他投影不改此页 |
| `lib/common/recipe.dart` | `profiles`、`ui` | 同步端口能力、桌面备份的出站网卡和标记；对照 Concord 的 OHOS 平台实现与上游 `port_form.dart`，勿仅按桌面输入模式判断 |
| `lib/views/config/general/port_form.dart` | `ui` | 核对表单与最终配方使用相同的 `transparentPortsOf` |
| `lib/common/preferences.dart`、`lib/common/preferences_store.dart` | `profiles`、`lifecycle` | 已存设置、排除 SSID 与重启恢复 |
| `lib/models/common.dart`、`lib/models/config.dart`、`lib/providers/app.dart`、`lib/providers/action.dart`、`lib/providers/config.dart`、`lib/providers/actions/{setup,store,system,system_exit,update}.dart` | `profiles`、`lifecycle`、`ui` | 普通包启动限制、最小化、更新入口及偏好读写 |
| `lib/models/profile.dart`、`lib/views/profiles/profiles.dart`、`lib/common/picker.dart` | `profiles`、`ui` | 普通包导出建议名、二维码分流，原标签与字节不变 |
| `plugins/dynamic_color/lib/` | `ui`、`build` | 普通包品牌色通道，不合成调色板；设备取色与对比度 |
| `plugins/dynamic_color/pubspec.yaml` | `build` | 动态色插件依赖声明 |
| `lib/common/app_localizations.dart`、`lib/common/l10n_labels.dart` | `resources`、`ui` | 本地化键、格式参数和实际显示 |
| `l10n.yaml` | `resources`、`build` | ARB 输入与生成配置 |
| `shaders/flag_globe.frag` | `resources` | 着色器资源及打包结果 |
| `lib/manager/core_manager.dart` | `core`、`profiles`、`lifecycle` | 对照连接计数、代理组与订阅释放，复查 x64 持核实验挂载管理器时的配置写回与用量采集隔离 |
| `lib/core/` 下观察输入（含 `core_watch.dart`） | `core`、`lifecycle` | 协议序列化、额度和取消，以及 `core_watch.dart` 的七个持核锚点 |
| `lib/providers/core.dart`、`lib/providers/actions/{common,proxies}.dart` | `core`、`profiles`、`lifecycle`、`ui` | 连接计数、代理组、流量采样和订阅释放 |
| `lib/manager/app_manager.dart`、`lib/manager/theme_manager.dart` | `lifecycle`、`ui` | 侧栏缩放、同宽切换桌面交互和主题，保留当前页面及输入 |
| `lib/common/{app_ports,tray,window}.dart`、`lib/{application,bootstrap,main}.dart`、`lib/manager/{held_escape_guard,hotkey_manager,window_manager}.dart`、`lib/pages/home.dart` | `lifecycle`、`ui` | 核对上游最小尺寸、关窗与最小化、旧回调和返回键归属。鸿蒙用系统标题栏，不叠加上游窗口控件；平板始终使用桌面交互，手机只在自由多窗切换 |
| `lib/common/system.dart` | `lifecycle` | 识别系统宿主，不因桌面布局走 Windows、Linux 或 Android 路径 |
| `lib/common/layout.dart` | `ui` | 复核系统标题栏和 Flutter 内容区尺寸 |
| `lib/providers/state/navigation.dart` | `profiles`、`lifecycle`、`ui` | 核对标题栏预留、窄窗底栏和侧栏断点 |
| native 的 `window` Dart 接口、Rust API 和 `src/window/`（除 `link.rs`） | `lifecycle`、`ui`、`build` | 原生窗口信号与生命周期，ARM64 构建 |
| native 的 `fonts` Dart 接口、Rust API 和 `src/fonts/` | `ui`、`build` | [系统字体](../flutter/README.md#系统字体)预览、搜索、持久化和五个 NDK 导入 |

[分类测试](../test/sync-check.test.mjs)还扫描当前上游源码，对 profile 导出、窗口信号、关窗/生命周期观察及五路 watch 站点（`watchConnections`、`watchDns`、`watchEngineStatus`、`watchProxies`、`watchTraffic`）核对固定路径清单；当前测试已纳入 `watchDns`，清单外出现新站点会失败。分类只给检查线索，不执行候选代码。

浅克隆先按需补历史，必要时重新做完整集成克隆，直到两个祖先检查都通过。不能为了通过而跳过 merge-base 或用无共同历史方式合并。`merge-tree` 不切换工作树，但会写 Git 对象，只在集成克隆运行。候选等于 `$base` 时无需合并，可直接做历史回放测试。发现上游重写、标签所指变化、同名目录或无法解释的 gitlink，都转人工决策。

### C. 候选分支、固定 gitlink 和冲突处理

审核清单后，在**新建候选分支**从 `$localTip` 集成 `$candidate`，不直接改共享分支。采用保留拓扑的合并，先审 diff 和构建输入再运行新的脚本。下列是未来维护操作，不是本次执行结果。

```powershell
$topic = 'sync/ohos-' + $candidate.Substring(0,12)
git switch -c $topic $localTip
if ($LASTEXITCODE) { throw 'cannot create isolated candidate' }
git merge --no-ff --no-commit $candidate
if ($LASTEXITCODE) { throw 'review conflicts before updating submodules' }
git diff --cached --submodule=short -- concord plugins/prism_ui .gitmodules
git ls-files --stage -- concord plugins/prism_ui
# 确认候选 .gitmodules 的地址可信、索引 gitlink 与选定根提交一致后再执行：
git submodule sync --recursive
git submodule update --init --recursive --checkout
if ($LASTEXITCODE) { throw 'cannot obtain exact submodule commits' }
git submodule status --recursive
```

[.gitmodules](../../.gitmodules) 使用 SSH、声明 `branch=main`，**不是**要求 `git submodule update --remote`。对照 `git ls-tree $candidate`、索引模式 160000、子模块实际 HEAD 三者。`-`、`+`、`U` 前缀分别排查未初始化、指针偏离和冲突。若只具备公开 HTTPS 访问，临时克隆用本地配置映射已审查的两个来源，不提交个人凭据或全局改写 Git 设置。无法取到精确提交就停，不换成最近能下载的分支。

处理顺序：根版本与 gitlink → ABI/协议 → 配置与服务语义 → 资源和文案 → UI 对齐 → CI。不能用整仓 `ours` / `theirs`，也不能用更新后的 goldens 掩盖不明语义差异。上游用于 Android、桌面的修复须判断是否涉及共同契约；不是每个改动都值得移植。

### D. 只把真正的依赖设为更新门槛

| 上游变化 | 对应鸿蒙位置 | 必查项 |
| --- | --- | --- |
| `concord`、`schema/api.json`、`bins/ohos`、`crates/{ffi,api,engine,config,tun}` | [build-native.mjs](../build-native.mjs)、[桥](../native/)、[扩展](../entry/src/main/ets/extension/) | 固定 Rust/lock、C 导出、回调签名/线程与 FD 所有权、协议版本/字段/错误/流策略、`core.hello` 实际能力、配置行为与回退金样。 |
| `concord/Cargo.toml`、`Cargo.lock`、`crates/config`、`vendor` | [离线库及独立锁](../profile/)、[桥回复校验](../entry/src/main/ets/profile/ProfileStore.ets) | 校对版本、补丁、YAML 键和规则存储、节点解析以及自动补组行为。分开断言结构预检、受限派生与完整加载；变更容器前验证旧草稿和上一版能否读取。 |
| `lib/core`、`lib/providers/actions`、`lib/common/recipe.dart`、配置数据库 | 受限导入、版本指针、服务快照、代理选择 | 比较相同输入的有效配置，选择恢复、DNS、测速值与取消、意图交错、旧版数据迁移；不只看返回码。 |
| `android` 的 ServiceState、设置变更分派 | 鸿蒙仲裁器与 UI 能力表 | 原版哪些设置即时、重配或重启；按鸿蒙系统实际能力处理，不复制 JNI、进程杀停或权限模型。 |
| `pubspec.yaml`、`lib/common/constant.dart`、`arb`、`assets/images` | [AppScope](../AppScope/app.json5)、[prepare.mjs](../prepare.mjs)、声明和图标 | `versionName+versionCode`、`disclaimerVersion`、中英十节与动作键、图标来源。只改输入和转换器，不手改生成物。 |
| `lib/views`、`lib/widgets`、`plugins/prism_ui` | 共享前端差异检查和三端页面行为矩阵 | 识别新增入口和可用性条件；测试空态、横屏、深色、语义焦点和动效。平台专属补丁可记录“不适用”并说明原因。 |
| `pubspec.lock`、Flutter pin、构建脚本、插件 | [Flutter 评估](flutter-migration.md)、鸿蒙独立 CI | 重扫 hook 目标、插件注册、AOT、两份库与新增 HAR，保持真实 Linux/Android 原构建行为。 |

### 离线解析库的独立锁

[离线库](../profile/Cargo.toml)通过路径复用 `concord-config`，不属于 Concord 的 workspace。Cargo 不自动沿用上游根锁和补丁。本次直接解析独立依赖时有 37 个包的版本与上游不一致。以 `75f4014f` 的锁为基准重新解析，显式沿用 `vendor/cpufeatures`，并将 `unicode-segmentation` 与上游对齐至 1.13.3。独立锁 181 个条目中，除本库外的 180 项均能在上游锁中找到相同的名称、版本、来源和校验值。这不代表启用的 feature、依赖边或最终二进制相同。

1. 同步 gitlink 后先比较两边的 `Cargo.toml`、`Cargo.lock` 和 `[patch.crates-io]`。检查 path 依赖和补丁实际指向选定提交的源码；仅凭没有 `source` / `checksum` 不能认定目录相同。
2. 需要更新时，在可回退的干净同步分支上，将 `concord/Cargo.lock` **复制到** `ohos/profile/Cargo.lock` 作为解析起点，不反向写入上游。执行 `cargo +1.100.0 tree --offline --manifest-path ohos/profile/Cargo.toml --depth 1` 让 Cargo 裁剪并补齐独立锁。工具链跟随目标提交；缓存不足先补齐准确版本。不要手改锁条目或直接对整仓 `cargo update`。
3. 按 `(name, version, source, checksum)` 逐条比较两把锁，单独审核新增项、多版本和 path 补丁。用 `cargo tree --locked -e features` 分别查看两个 manifest 的有效特性。确认子模块未改动，此后测试和构建都用 `--locked`。
4. 跑[派生与完整加载金样](../profile/src/candidate_tests.rs)，覆盖行内/分行规则、显式 `GLOBAL`、空组回退、TLS 和禁止的副作用。再测[存储事务](../profile/src/store_tests.rs)和[桥回复](../test/profile-store.test.mjs)，串行重建ARM64 普通包及实验包，复查桥大小、依赖与权限。更新前后的金样不一致时先查上游语义，不能直接刷新期望。
5. 对照 [`host_text` / `profile_digest`](../../concord/crates/engine/src/apply/profile.rs)、[`HOST_OWNED_KEYS`](../../concord/crates/engine/src/views.rs) 和[默认字段](../../concord/crates/config/src/keys.rs)，复核[样例摘要](../profile/src/journal.rs)的默认值注入、移除顺序和 YAML 序列化。`config.apply` 的 `digest` 不是源文件哈希。跑[两份样例的固定回执](../profile/src/journal_tests.rs)和[异常回复测试](../test/apply-transaction.test.mjs)，再用实际 OHOS 核心重跑 A → B → A。若不匹配，先查语义及旧 `good` 的恢复能力，不能直接更新摘要或放宽核对。
6. 回归[交付锁与异常退出](../profile/src/journal_tests.rs)、[修订与替换](../profile/src/store_tests.rs)及[页面和扩展握手](../test/service-link.test.mjs)。保留旧 `FCP1` 合成草稿、`FCJ1` 记录与 A 文件做同签升级，确认换请求后能先恢复 A；同签测试使用同一存储区的样本，不把旧 EL2 实验文件搬到 EL4。重新派生 B 不应把请求注释带入配置或改变金样摘要。另测两进程目录不可见、旧回执、丢 B 回执和停止后换稿，失败均不得报通过。普通包需确认桥不导出 `profileTrial`，实验目录与个人草稿互不依赖。
7. [加密草稿](profile-storage.md)单独做保留数据升级。核对 `chacha20poly1305`、`getrandom`、`zeroize` 的锁与特性，以及ARM64 桥的 `libasset_ndk.z.so` 依赖。用合成数据分别保留活动版和删除记录，检查升级后 `FCV1` 仍可恢复上一版、`FCD1` 不接纳旧文件；验证[提交失败、丢回执和丢资产](../profile/src/vault_tests.rs)。改包身份、资产别名、访问策略或磁盘格式前，必须先确认升级与降级时谁还能读旧数据，不能因查询失败而重建。若上游改变 `accepted` 写入、重放或清理方式，重新列出所有副本的读者与回收条件；更新 SDK 后还要核对最终 HAP 的权限和备份扩展。
8. [运行目录](../profile/src/runtime.rs)与候选分开。核对 `core.init` 更换 home 的生效时机、[非提权调用的候选读取范围](../../concord/crates/platform/src/home/mod.rs)和[正文提交顺序](../../concord/crates/engine/src/engine/setup.rs)。重做 [B 已落盘但未确认的冷、暖重开试验](profile-storage.md#el4-运行目录与丢回执)：关会话不回收，旧进程持锁时拒绝第二个写者，新进程取得锁才回收；不能靠恢复 `accepted.json` 判定成功。SDK 升级还要检查页面与扩展的 EL4 路径、无降级、锁屏前已打开的文件与新打开文件。
9. 对照[原版导出](../../lib/views/profiles/profiles.dart#L401)及命名规则，重跑[系统选择器边界](../test/profile-export.test.mjs)和[原件逐字节对比](../profile/src/store_tests.rs)。更新 SDK 后复核文件名、临时授权、取消和同名目标行为。回归[多份配置](../profile/src/collection_tests.rs)时，保留旧单份的上一版，经新增迁移后切换、重开、恢复、删除至空；确认切换与替换并发只提交一次，全库修订变化后旧导出失败。不能用届时选中的另一份、`good`、派生文件或 `accepted` 替代。
10. [重命名](profile-storage.md#名称与上游对齐)同步时对照 `TextInputLimits.name`、`uniqueLabelFor`、`Profile` 导出名和数据库重名范围。核对中英文 `rename` / `save` ARB 键、`unicode-segmentation`、`FCI2` → `FCI3` 的读写、最大 UTF-8 字节数及 C++ / Rust 的输出空间。用带历史的单份和多份旧库测试首次命名、切换、改名、同名、旧请求拒绝和名称与正文独立恢复。
11. 对照[核心协议](../../concord/schema/api.json)、[事件聚合](../../concord/crates/api/src/bus.rs)与[字段转换](../../concord/crates/api/src/convert.rs)，跑[订阅契约](../test/monitor.test.mjs)和[开闭核对](../test/connection-proof.test.mjs)。再用实际核心重跑[限时回显](../README.md#r3-本机规则命中验证)：`inboundType` 为 `Tun`、配置 `IP-CIDR` 在事件中为 `IPCIDR`，不能只按字段注释或配置名匹配。检查规则索引、源端口、代理链、`counters:false` 下结束记录与双向各 32 字节的末值；首答、丢批策略或结束语义变化时先定位差异，不放宽验收。
12. 用[双节点样本](../entry/src/main/ets/extension/LabSelector.ets)重跑 [R4 切换](../README.md#r4-本机代理组切换)。对照[选择实现](../../concord/crates/engine/src/engine/proxies.rs)核实组、节点类型与排列、首选 A、固定 B、空值清 pin、完整重载后的选择和写入范围；分别测试回执先到、增量先到、缺失及切换中停止。检查实际链为叶节点在前、`GLOBAL` 在后。不可把 `changed`、事件批号或历史缓存单独当成转发生效。再跑[手选组合](../README.md#r4-原生手选与批量回归)：固定目标复查不应重复写选择，离页及控制回执丢失不能重放，快速选择以后一次为准，停止或到期后不接纳旧结果。比较 UI 模式、验证中标记、实际叶节点与终态计数，允许手动期间按周期多次验证同一叶节点。
13. 对照[客户端首答](../../lib/core/api/core_client.dart)、[核心分发](../../concord/crates/rpc/src/session.rs)和[流量表](../../concord/crates/tunnel/src/table.rs)，核实 `traffic.watch` 零额度首答、`onlyProxy` 过滤、字节单位、累计重置条件及按请求 `id` 取消。重跑[并发与撤销](../test/monitor.test.mjs)、[可见性组合](../test/service-link.test.mjs)和[同包实测](../README.md#r4-代理流量与前后台回归)，检查本代基线、切页与后台停采、首份速率为空、两份新样本恢复、旧代迟到以及回收后不再显示。勿将共享速率缓存或回显次数当作原始累计。
14. 对照[上游首页](../../lib/views/dashboard/dashboard.dart)和[配置选择](../../lib/views/dashboard/widgets/profiles.dart)核对空库、多份、切换和名称的含义。重跑[共享库测试](../test/profile-library.test.mjs)及[三端组合](../README.md#r4-原生首页与配置切换)：双页应显示同一修订，旧菜单、重复选择、目录变化和旧回执不能串项，恢复及删除后摘要随已提交状态更新。上游切换引发的加载或重启必须等鸿蒙具备用户配置交付、保护和失败回滚后再接，不能用本地选中代替运行成功。
15. 对照[代理动作](../../lib/providers/actions/proxies.dart)和[协议](../../concord/schema/api.json)核对 `delay.test` 单次请求的参数、毫秒单位、超时、按请求取消及结果字段。跟踪 [URL 测试](../../concord/crates/group/src/urltest.rs)、[HTTP 请求](../../concord/crates/download/src/http.rs)和[代理握手](../../concord/crates/proxy/src/http.rs)的 HEAD 次数、请求头、状态码匹配与延迟返回语义。重跑[时延组合](../README.md#r4-本机时延与组合回归)，分别确认原生应答、核心回执和快照一致，旧结果不得覆盖新节点；批量 `delay.run` 的去重、并发与取消需单独验收。

16. 对照[代理页](../../lib/views/proxies/proxies.dart)和[组标签](../../lib/views/proxies/group_tabs.dart)区分运行中快照与[草稿清单](../README.md#r4-离线节点与策略组)。更新 Concord 后核对[节点类型](../../concord/crates/config/src/proxy/parse.rs)、[组类型](../../concord/crates/config/src/group.rs)、[内置项](../../concord/crates/config/src/builtin.rs)和[配置解析](../../concord/crates/config/src/profile.rs)。重跑[文件投影](../profile/src/inventory_tests.rs)、[桥协议与类型对照](../test/proxy-inventory.test.mjs)和[迟到回执](../test/proxy-browser.test.mjs)。新增类型先核对语义再同步白名单，不透传原文；重复项、前向引用、`GLOBAL`、提供者及换稿后的编号需要分别验收，不把文件顺序当作 `proxy.select` 的目标。

### E. 逐层验证，不能把命令清单写成已通过

1. **根工程**：按[仓库指令](../../.agents/commands.md)和[测试范围](../../.agents/skills/test-scope/SKILL.md)先 `flutter pub get`、`flutter analyze --no-fatal-infos`。检查依赖锁变化是否预期。只改文档无需触发整套原生构建；更新 gitlink 不能只跑文档检查。
2. **Concord 指针变动**：`make core-gate`、`dart run tool/generate_concord_tiers.dart`，检查生成结果，再 `flutter test test/features/clash_schema_test.dart test/core/sent_config_golden_test.dart`、`dart run tool/test.dart test/core/api test/models`。另遵循 [Concord 规则](../../concord/AGENTS.md)。修改插件/平台则按各自范围补测。缺所需 Rust、Go 或 C 工具链要标未运行，禁止把关闭 hook 的对照结果当完整门禁。
3. **OHOS 主机**：SDK 自带 Node 跑真实 ArkTS 逻辑的系统替身。建议增加独立 ABI/协议断言、合成配置/失败恢复、延迟 callback 和资源计数测试。现有测试不替代模拟器和真机。
4. **OHOS 无签名 ARM64**：按[构建说明](../README.md)在 Windows 上串行执行，不并行共用 `entry/libs`、Flutter 投影或 Hvigor 输出。保留产物摘要和工具版本，不提交二进制。

```powershell
$cli = $env:HARMONY_CLI_HOME
& "$cli/tool/node/node.exe" --test ohos/test/*.test.mjs
if ($LASTEXITCODE) { throw 'host checks failed' }
cargo +1.100.0 test --locked --manifest-path ohos/profile/Cargo.toml --target-dir build/ohos/profile
if ($LASTEXITCODE) { throw 'offline profile checks failed' }
& ./ohos/build-hap.ps1 -Tools $cli -Abi arm64-v8a
if ($LASTEXITCODE) { throw 'arm64 build failed' }
& ./ohos/build-hap.ps1 -Tools $cli -Abi arm64-v8a -ServiceLab
if ($LASTEXITCODE) { throw 'arm64 service lab build failed' }
```

5. **产物检查**：`cargo --locked` 编译 `concord-ohos`，核对 `libconcord_ohos.so` 的 SONAME 为 `libconcord.so`，原生诊断包再与 `libflclash_bridge.so` 配对。现检 10 个导出：`concord_open`、`concord_init_dart_api`、`concord_start`、`concord_set_platform_host`、`concord_open_callback`、`concord_send`、`concord_close`、`concord_adopt_fd`、`concord_listen`、`concord_listen_stop`。检查架构、依赖、强导入、入口、扩展非导出、权限、资源及包内文件哈希。核对[桥方法清单](../build-native.mjs)的实验方法（包括 `openObservationStream`、`prepareAlternateProxy`、`checkServiceDelay`）只出现在实验包。[build-hap.ps1](../build-hap.ps1) 限普通包仅 `INTERNET`，实验包另有 `GET_NETWORK_INFO`；[共享客户端](../flutter/build.ps1)中普通包与 `-VpnOwnerCheck` 可同时声明 `INTERNET` 和 `GET_NETWORK_INFO`，其余投影只允许 `INTERNET`。普通包核对无扩展、Flutter 资源与四个 ELF（`libflutter.so`、`libconcord.so`、`libflclash_sqlite3.so`、`libnative.so`），非引擎库另对比打包前后 SHA-256。不要因模拟器允许安装就恢复 `READ_PASTEBOARD`；变更权限时须用匹配的调试 Profile 验证真机安装。每次变更配置应用、CPF 或编译工具链，再执行 `./ohos/flutter/build.ps1 -Abi arm64-v8a -Aot`，核对 Release HAR 中引擎的 SHA-256、Dart 快照符号及无 JIT 资产；引擎升级时先从固定版本 HAR 独立核实新哈希，不要直接信任成品。debug 去符号和未签名 AOT Developer 包都不等于正式发布。

   当前用 ARM64 `-VpnOwnerCheck` 验证共享的持核路径；早期隔离实验只保留历史记录。[持核投影](../flutter/owner-projection.mjs)固定 `core_watch.dart` 的七个模式补丁锚点，`core_client.dart` 另核初始额度、超时、pending 清理和取消；只有 `owner-lab`、`vpn-owner` 写这七处，其余模式保持上游，缺锚或重复锚直接失败。同一模式还固定 `controller.dart` 的导入、构造和初始化锚点；只允许 `CoreController.owner` 注入远端后端，禁用默认单例和本地初始化。固定注入 `test/ohos_native/observation_{test,fixture,channel,dashboard,manager,widgets}.dart` 六个测试模板，`verify` 比对新增文件并拒绝 `lib/core/api` 多文件或少文件。复核[宿主投影](../test/owner/project.mjs)和延迟加载边界，确认控制请求仍不加载 Concord、同一实例跨离线心跳继续收包、仅完成一次内核启动和逆序回收。先跑[投影锚点](../test/flutter-owner-projection.test.mjs)、[协议](../test/flutter-observation.test.mjs)、[生命周期](../test/flutter-owner-link.test.mjs)及 [CPF 契约](../test/owner/observation_test.dart.in)。仅属于旧实验包的 UI 或流程标为未测，不从主机结果推断真机或系统 VPN 结果。

   - **观察协议**：对照 [CoreClient](../../lib/core/api/core_client.dart)、[RpcCoreApi](../../lib/core/api/rpc_core_api.dart) 和[持核侧白名单](../flutter/vpn/CoreObservation.ets)的序列化、帧上限、零初始额度、按 `sub` 补额度和按请求 `id` 取消。断开前后各验一次握手、常规配置和详细统计；`engine.state`、`connection.watch`、`traffic.watch`、`proxy.watch`、`dns.watch` 五路持续订阅，全部打开后核对 `watchCount/pendingCount` 为 `5/0`，释放后为 `0/0`，不放开写入或控制命令。`dns.watch` 只接受 `{"credit":0}` 首请，按 `sub` 补额度并按请求 `id` 取消。
   - **原版管理器**：核对 [独立容器](../test/owner/manager.dart.in) 和 [CPF 测试](../test/owner/observation_manager.dart.in)。仅 x64 回环在 `checks.ok` 后先确认 `endObservation`，再让上游 `CoreAction.startCore()` 握手、一次性读取并取消引擎快照、获取能力和提供者。`CoreManager` 基础五路为 DNS、事件、引擎、连接和代理；连接计数需求和日志开启时共七路，关闭后回五路。[原版流量操作](../../lib/providers/actions/common.dart) 开启 `everySecond` 时为六路，核对 1,000 ms 请求和累计值，收取快照和后续样本，`off` 后回五路，断开归零。验证 `manager.ok` 在 `stop.ok` 之前；失败仍须收回服务。保留端口 0 的只读快照，不允许修复端口、保存用户配置或启动用量采集。
   - **大帧兼容**：联查 [原生帧协议](../native/observation_frames.h)、[回调](../native/service_stream.cpp)、[客户端](../flutter/vpn/OwnerLink.ets)、[Dart 通道](../flutter/ohos_observation.dart)和 CPF `StandardMessageCodec`。控制通道仍传描述符，匿名字节流使用四字节大端长度；不能把带偏移的 Dart 视图当成整个缓冲区。跑 [C++17 主机测试](../test/observation-frames.test.mjs)检查分段、短写、回绕和队列上限。CPF 测 4 MiB 及多一字节；x64 回环两次校验 1,400 个节点及 `snapshot.bytes` 大于 64 KiB。不要把该上限套到普通包或原有服务监控。
   - **第四路 `proxy.watch`**：联查 [ProxyWorker](../../lib/core/api/proxy_worker.dart)、[ProxyBook](../../lib/core/api/proxy_book.dart) 和[观察容器](../flutter/ohos_dashboard.dart)。复测首帧重置、顺序增量、远端选择、组成员增删、空 `order` 清空可见组、`resync` 新快照和旧订阅迟到，worker 失败只结束观察。不能退回 `.first` 或用本地选择覆盖远端。CPF 组件测试用上游 `ProxiesView` 的标签页检查 1,400 个可见节点，保留样式监听，确认桌面缩窄时减少列数、按需构建卡片、筛选末项再恢复，不发额外 RPC。该测试和 `ProxyCard` 徽标检查不代表实验入口开放了代理操作。
   - **第五路 `dns.watch`**：联查 [RpcCoreApi](../../lib/core/api/rpc_core_api.dart)、[DnsEntry](../../lib/core/api/dto.dart) 与[映射](../../lib/core/api/mapping.dart)，以及[持核白名单](../flutter/vpn/CoreObservation.ets)和[观察容器](../flutter/ohos_dashboard.dart)。`watchDns()` 只把实际条目交给查询历史，`dropped` 只计入查询数而不伪造条目；复测零额度首请、按 `sub` 补额度、按请求 `id` 取消和旧代迟到事件隔离。解绑时查询历史与计数一起清零，当前 [watch 站点扫描测试](../test/sync-check.test.mjs)已包含 `watchDns`。
   - **流量卡片**：对照[上游卡片](../../lib/views/dashboard/widgets/traffic.dart)和 [x64 展示容器](../test/owner/main.dart.in)，核对 `onlyProxy: false`、250 ms 采样、每段至少六份样本、30 点速率窗口和核心累计值。复测移动单卡、桌面双卡及峰值，解绑后图表清空、数值归零，接回不混入旧代数据。
   - **只读统计卡依赖**：对照 [ConnectionStatsCard](../../lib/views/dashboard/widgets/connection_stats.dart)、[ConnectionBook](../../lib/core/api/connection_book.dart)、[ConnectionsPolling](../../lib/views/dashboard/widgets/connections_table.dart)、[计数 provider](../../lib/providers/app.dart) 和 [x64 展示容器](../test/owner/main.dart.in)。连接数由卡片挂载即轮询、之后每 2 秒读取 `connectionBookProvider.count`（`pollsConnections` 为 false）；请求数来自 `requestCountProvider`，只加本次观察中新开的连接，`resync` 中已知 ID 不重复计数；DNS 数来自 `dnsQueryCountProvider`，按 `entries.length + dropped` 更新。`TrafficBeatMixin` 只借流量节拍合并重绘，不把速率或累计值当统计来源。x64 容器把源容器状态镜像到独立 `_display` 并复用同一 `ConnectionBook`，卡片外包 `ExcludeFocus`、`IgnorePointer`；复测缩放保持、点击不导航不写帧、解绑归零和接回换实例。
   - **观察起止条件**：`HarmonyDashboard` 只在 `api.readySession` 存在且省略间隔或传入 250 ms 时创建，构造后立即打开五路零额度订阅；`snapshots` 只等引擎状态、连接重置快照和首次代理组构建，DNS 与流量不参与该就绪判定。任一订阅报错或结束、`readySession` 代次变化、接收处理抛错、连接或代理首帧不合约定、worker 失败，或显式 `stop()/dispose()` 时结束观察；`stop()` 幂等，取消全部订阅并清空引擎、连接、请求、DNS 与流量状态，不停止持核服务。`observeOwner` 要求五路持续存在并在释放后回到 `0/0`；代理重构暂停期间不得用第六份流量样本绕过未完成的重同步或发布。

   另外串行构建 [系统验收包](../flutter/README.md#arm64-系统隧道验收)（ARM64，`-VpnCheck`，`org.flclash.harmony.vpncheck`）。检查 [验收投影](../test/vpn/project.mjs)中手动电源、配置串行队列和控制器的上游锚点；不改上游页面或复用普通包标识。此投影通过非导出 VPN 扩展交付描述符，专用桥为 `libflclash_vpn.so`，不加载模拟器对端。升级 Concord 时比对 `config.validate`、`config.apply`、`config.general`、`rule.list`、`core.stats` 及平台回调签名，复验真实 TUN 交付、同一隧道上三条连接的独立保护与逐次统计、停止后不再发起下一条连接和路由回收，不能仅靠主机测试。

   串行构建 [扩展持核验收包](../flutter/README.md#arm64-扩展持核验收)（ARM64，`-VpnOwnerCheck`）。它和 `-VpnCheck` 共用包名，不并装；前者由非导出扩展加载 `libflclash_bridge.so` 和 Concord，UI 只用 `libflclash_client.so` 交换控制帧、请求只读观察端点和读取清理回执。[手动入口](../test/owner/vpn.dart.in)在五路观察后接上游流量卡和只读连接统计卡，并由隔离容器运行上游 `CoreManager` 与受限两节点选择器；首次等待和断开时回到原手动提示页，接回绑定新卡片会话。CPF 覆盖此 ARM64 投影，但未在 MatePad 验证系统 VPN 全流程。检查 `material_ui` 依赖范围与普通版二维码依赖，保持实验包不带普通资源宿主；后续设备验收核对控制端断开、进程退出、冷启动和主动停止，不以授权、端点失联或进程退出替代清理确认。
6. **系统行为**：仅用真实 MatePad 按[路线](roadmap.md)验证当前支持的项目，其余保留未测。真实授权、路由、物理网络、后台、帧率与功耗另经许可验证。`bash tool/check_changed.sh` 按实际范围运行；合入 `main` 前必须本地 `dart run tool/test.dart` 跑全套，记录未通过/未运行项。

## 4. 回退与长期节奏

- **候选未通过**：不移动维护分支，不替换已交付构建。在干净集成克隆内中止未完成合并或弃用候选，留下失败层次、两端版本、最小合成复例。若已经发布到共享分支，以新的常规回退提交处理，恢复根版本、两个 gitlink、转换器和对应测试；不要重写共享历史。
- **应用数据**：发布前保留旧格式只读副本和上次已验证配置，迁移先复制后验证。旧版本若无法安全读取新格式，禁止直接用旧程序覆盖并继续运行；先停服务，按兼容策略恢复已确认版本，再校验实际规则。构建回退不等于配置回退。
- **独立 CI 建议**：当前[上游工作流](../../.github/workflows/build.yaml)没有鸿蒙产物。后续另建手工起步的 OHOS 检查：差异摘要 → 契约/主机测试 → Windows 主机隔离构建 ARM64 → 产物检查 → 独立的 MatePad 实机回归。首次不自动合并、不签名、不接真实订阅；签名/分发单独受控。缓存键包含根与子模块 SHA、Rust、SDK、ABI、构建模式与锁文件指纹。
- **节奏建议**：每次稳定发布、关键配置/安全修复或定期人工盘点时比较上次成功基线。`pre` 只跑预警。先小批量跟进核心和配置变化，纯视觉变动可按页面成组处理。每条差异标记 `直接继承 / 适配后继承 / 不适用 / 阻塞`，而不是追求零 diff。本次未创建定时任务。
- **分发前**：逐项核对[根许可](../../LICENSE)、Concord、prism_ui、其他依赖、字体/图标、Flutter 引擎与第三方代码，准备对应源代码、构建脚本、修改说明和许可证通知；保留法务与商店审核环节。不能因为是开源示例就省略分发义务。

### 每次演练建议留下的最小记录

| 项目 | 填写内容 |
| --- | --- |
| 来源 | 上次通过根 SHA → 候选根 SHA；`concord`、`prism_ui` 对应旧/新 SHA；鸿蒙提交 |
| 变更 | ABI、schema、脚本/配置、声明、依赖和界面差异；不适用事项及理由 |
| 验证 | 每条命令的版本、结果与未测原因；ARM64 校验；主机与 MatePad 分别填写 |
| 行为 | 有效配置、失败回退、DNS、选择恢复和停止语义金样，差异是否获认可 |
| 回退 | 最后可用构建、兼容数据版本、是否完成实际演练、阻塞问题和下一步 |

## 历史树合并演练

下列检查类别和未分类数量按演练时的规则记录。分类规则更新后重放，以当次 `sync-check.mjs` 的 `checks` 和 `unmapped` 为准，不把历史数量当作断言。

2026-12-28，Git 2.56.0.windows.1，`upstream/main` 仍是 `3bd22c49`，`pre` 仍是 `d488ab61`。用已推送的鸿蒙提交 [`6d99bbaf`](https://github.com/888866669999/FlClash-for-harmony/commit/6d99bbafef525db356b16ab2f02fd2a1451bc52f) 对当前基线预检，结果 `current`，两个指针一致，不合空更新。

在独立、仅取上游 40 层历史的裸仓库里，给两个旧根分别加上**同一棵已提交的 `ohos/` 树**（`35381256e8b8c53cc2970c02646ba35fbf73aa0f`），用 `git commit-tree -p <旧根>` 构造临时维护端。它们不是当时真实存在的鸿蒙版本。树条目通过 `ls-tree -z`、`mktree -z` 以字节传递；首次用 Windows 文本管道时路径多出回车，预检因非预期 gitlink 停止，修正输入后重试。

| 上游根范围 | gitlink 变化 | 路径与检查 | `merge-tree --write-tree` 结果 |
| --- | --- | --- | --- |
| [`f3cf8dc7…16ffb0a3`](https://github.com/concord-net/FlClash/compare/f3cf8dc7b9b32f6e27bdf010cd3dc21c244282c6...16ffb0a3b707492f2a511ec75e94a6b1856feebf) | Concord `bcaa885a → 75f4014f`，prism_ui 保持 `db66611e` | 1 条，核心、配置、生命周期、构建；0 条未分类 | `e7e00d35151b0d38a6c96c3d390c3d0c9bed47e8` |
| [`be88ed1d…3bd22c49`](https://github.com/concord-net/FlClash/compare/be88ed1ddfaaba4667f00fdeedaab8576633e0ef...3bd22c49e67c1ae805a6278d102bd317435ad844) | Concord `0badd064 → 75f4014f`，prism_ui `07eb0412 → c661c804` | 39 个首父提交、302 条净路径，七类检查；30 条未分类 | `c574875444a3f33d513311c8615b68103fc2d436` |

两次均核实：合并命令返回 0；结果的 `ohos` 树 ID 不变；除 `ohos` 外与候选树逐路径相同；两个 gitlink 等于目标值；相对临时维护端的净变化与预检清单完全一致。另给候选添加同名 `ohos`，即使内容相同也得到 `upstream owns ohos`，未继续合并。未切换主工作区或改写任何子模块。

30 条未分类路径中，8 条 `.agents` 属于维护规则，2 条变更日志供发布核对，18 条 `site` 属于站点及字体授权，不随 HAP 打包。另两条涉及客户端：[公共导出](../../lib/common/common.dart)从脚本入口改为配方入口，归配置复核；[百分比](../../lib/common/num.dart)按最近整数舍入而非截断，归仪表盘用量、调色板和字号显示回归。不能由“无冲突”推导出客户端行为一致。

### 同一配方在两个核心版本间的往返

沿第一组根提交指定的 [Concord 差异](https://github.com/concord-net/concord/compare/bcaa885ac715afb86ddc4472ca64b7b6b8789904...75f4014f32e149732979cf167485820199263400)复测：12 个路径改变，`Cargo.lock` 不变，schema v1 仍有 80 个方法，schema 中只改了 `ComposeReport.inbounds` 说明。Windows 上按旧 → 新 → 旧运行真实的配方生成和脚本引擎，每轮新建空 home，在同一 home 内连续生成两次。未启动服务、监听端口或加载真实配置。

在各自的临时 `git archive` 副本中，给 `crates/engine/src/compose_tests.rs` 追加如下测试。依赖按该版本锁定，设置 `CONCORD_BUILD_ID` 为各自完整 SHA，设置 `EXPECTED_RECIPE` 为表中不含空格的 JSON。执行 `cargo +1.100.0 test --locked --offline -p concord-engine --lib -- compose::tests::harmony_recipe_observation --exact --nocapture`，必须看到该测试确实运行且两次观察都匹配，不能接受筛选后零测试。

```rust
#[test]
#[cfg(feature = "script")]
fn harmony_recipe_observation() {
    let (dir, home) = home();
    let source = "mixed-port: 18080\nlisteners: [{name: input, type: mixed, port: 0}]\nrules: ['MATCH,REJECT']\n";
    std::fs::write(dir.path().join("source.yaml"), source).unwrap();
    let code = "function main(c) { c.mode = c.listeners.length === 1 ? 'rule' : 'global'; c.listeners = [{name: 'output', type: 'mixed', port: 0}]; return c; }";
    std::fs::write(dir.path().join("s.js"), code).unwrap();
    let spec = recipe(json!({"source": {"path":"source.yaml", "inbounds":false, "system":false}, "script":"s.js", "host-effects":false}));
    for _ in 0..2 {
        let (doc, report) = made(&home, &spec).unwrap();
        assert_eq!(doc.root["listeners"], json!([]));
        assert_eq!(doc.rules.as_ref().unwrap(), &["MATCH,REJECT"]);
        let observed = json!([doc.root["mode"],doc.root["mixed-port"],report.inbounds]);
        println!("OBSERVATION={observed}");
        assert_eq!(observed.to_string(), std::env::var("EXPECTED_RECIPE").unwrap());
    }
}
```

| 轮次 | `[mode,mixed-port,report.inbounds]` | 两次生成共同断言 |
| --- | --- | --- |
| `bcaa885a` | `["global",0,3]` | `listeners` 为空，保留 `MATCH,REJECT` |
| `75f4014f` | `["rule",18080,1]` | 同上 |
| 回到 `bcaa885a` | `["global",0,3]` | 同上 |

[脚本前后的限制顺序](../../concord/crates/engine/src/compose.rs)和[入站字段处理](../../concord/crates/config/src/compose/restrict.rs)一起变化。旧版先处理输入，再处理脚本输出；新版脚本看到了源监听器，最后才移除脚本输出的监听器，且普通端口字段保留。`inbounds: false` 不能代替宿主对最终有效配置的检查。鸿蒙侧继续按[受限字段重建](../profile/src/candidate.rs)，不执行用户脚本。今后同步要同时比对脚本输入可见性、最终端口及监听器、规则与报告计数。这里验证的是干净目录下的版本行为可复现，不是共享缓存兼容、HAP 降级或运行中回滚。
