# R2 · 离线草稿的保护、恢复和删除

**手机、平板和 PC 上的本地草稿只供离线检查。** 换稿可以撤销一次。删除同时取消当前版和上一版，即使只把旧文件放回沙箱也不能恢复。外部 YAML 原件不受应用保护，也不会被应用删除。普通包不把个人草稿交给 VPN 扩展或运行中的核心。

## 哪一版算数

[原生桥](../native/profile_bridge.cpp)在后台调用[草稿事务](../profile/src/store.rs)。读、预览和修改都独占 `filesDir/profiles/store.lock`，先读取系统记录，再读取它指定的文件。修改和预览必须给出当前修订号。重复导入相同字节不换版；恢复会消费上一版。修订号只增不回绕。

| 位置 | 内容与约束 |
| --- | --- |
| [关键资产服务](../native/profile_asset.cpp) | 固定别名 `flclash.profile.v1`，一条 40 字节的秘密值。非空为 `FCV1`、小端 `u32` 修订号和 32 字节随机密钥；空为 `FCD1`、修订号和 32 个零。不存 YAML、节点名或订阅地址。 |
| [沙箱文件](../profile/src/vault.rs) | 偶数修订用 `draft.0`，奇数用 `draft.1`。依次存 24 字节随机 nonce、密文、16 字节认证标签。每次非空变更都用新密钥和 nonce，通过 RustCrypto 的 XChaCha20-Poly1305 加密，系统记录前 8 字节作为附加认证数据。 |
| 解密后的 `FCP1` | 4 字节标识、修订号、当前版长度、上一版长度（整数均为小端 `u32`），再接两份原文，每份不超过 2 MiB。磁盘单文件上限为 4 MiB + 56 字节。核对格式、长度、修订和两份文档；上一版不占另一个槽。 |

空目录首次读取不建资产。首次有效修改先创建并回读修订 0 的空记录，别名冲突即停止。写入新版本时，先以私有权限新建 `draft.seal`，只写密文封装，同步文件、改名到新槽、同步目录，然后更新系统记录并回读比对。**系统记录决定是否提交**，不是文件时间、文件名或哪个槽能读。确认后才移除退役槽。删除不写新文件，先提交新修订的空记录，再移除两个槽与临时文件。

## 中断后如何处理

| 观察到的状态 | 处理 |
| --- | --- |
| 查询明确返回不存在，且无草稿文件 | 从修订 0 开始。除此以外，查询失败、记录数量或访问策略异常不能当成首次运行。 |
| 系统服务拒绝访问、写入失败或回执不确定 | 返回 `vault`，不降级为明文。若已写新槽，不猜测提交结果，不主动删掉任一候选；重试时只按重新读到的系统记录处理。 |
| 系统记录缺失但有文件、活动槽缺失、认证失败、容器或文档不合法 | 返回 `corrupt`，不自动选旧槽、不用新导入覆盖损坏的活动版。没有独立重置入口。 |
| 空记录仍有残留文件，或已提交但清理失败 | 下次访问继续清理。文件操作失败返回 `storage`；清理失败不会撤销已经提交的删除。旧修订的修改返回 `stale`。 |
| 有旧开发版 `draft` 或 `draft.tmp` | 返回 `legacy`，只检测存在性，不打开、迁移、覆盖或删除。先确认另有可用原件，再决定是否清除应用数据；清除会影响其他应用内状态。 |

[ArkTS 接口](../entry/src/main/ets/profile/ProfileStore.ets)只向[页面](../entry/src/main/ets/pages/ProfileView.ets)返回摘要或固定错误码。遇到上述错误会撤掉旧摘要，重试先读，不自动重发修改。资产查询结果、原生输入副本和 Rust 管理的密钥及草稿缓冲用完清零。密钥会短暂进入应用进程；这不是硬件不可导出密钥，也不能保证清除 ArkTS、解析器和系统中的所有副本、物理擦除闪存，或抵抗系统资产和文件一起回滚。文件大小和更新时间仍可见。

## 锁屏与备份边界

按[关键资产服务](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/asset-store-kit-overview)和 API 26 SDK 的 `asset/asset_api.h`、`asset/asset_type.h` 核对：创建并校验 `ACCESSIBILITY=DEVICE_UNLOCKED`、`SYNC_TYPE=NEVER`、`WRAP_TYPE=NEVER`（后者从 API 18 提供），不请求同步或加密导入导出。不传需要额外权限的 `IS_PERSISTENT`。**未设置锁屏密码时，解锁可访问等同于开机可访问**，见 `@ohos.security.asset.d.ts` 的 `Accessibility`；不能把无密码模拟器当作锁屏验证。

[模块](../entry/src/main/module.json5)没有注册 `BackupExtensionAbility`。按[应用克隆指南](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/app-file-clone)，这种应用克隆时只迁应用，不迁应用数据。`allowToBackupRestore` 属于[备份扩展的配置](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/app-file-backup-extension)，不能作为应用级开关直接塞进清单。资产不同步不等于所有文件都不会被复制，未验证云备份、外部存储备份、紧急备份或整机恢复。

## 还有哪些副本

| 位置 | 谁使用、何时回收 |
| --- | --- |
| `filesDir/profiles` | 个人草稿只由原生事务读写，受限预览只在内存里派生。正常提交后只保留一个活动槽；删除后只保留锁和系统空记录。 |
| `filesDir/profile-handoff` | [实验包交付](../profile/src/handoff.rs)仅用内置样例，页面和扩展先后独占该目录。明文 `FCP1` 加 SHA-256 只做一致性检查，下一次换稿替换；不与个人草稿共用锁或密钥。 |
| `filesDir/profile-trial` | [扩展实验](../entry/src/main/ets/extension/ApplyTransaction.ets)的明文 `sample-1.yaml`、`sample-2.yaml`、[FCJ1 日志](../profile/src/journal.rs)及 Concord 工作目录，保留供重开复核。`good` 和 `pending` 指向合成候选，不是个人草稿的上一版。 |
| `cacheDir/core-probe`、`cacheDir/local-service` | [本机诊断](../entry/src/main/ets/extension/EngineCheck.ets)专用，缓存可丢失，不存个人候选或可用版本指针。 |
| Concord `home/accepted.json`、`home/accepted/<generation>.body` | [核心重放记录](../../concord/crates/engine/src/accepted.rs)可包含选择、配置补丁、控制器凭据、回退原因，以及配置、模块和资源。由核心管理，不能当作宿主确认的可用版本或导出备份。 |

核心[先写正文](../../concord/crates/engine/src/engine/setup.rs#L517)，再原子替换头文件，[确认头文件持久化后](../../concord/crates/engine/src/engine/update.rs#L594)才清理旧正文。[关闭引擎](../../concord/crates/engine/src/engine/lifecycle.rs#L112)不会清空磁盘。中断后还可能有孤立正文和[临时头文件](../../concord/crates/platform/src/home/mod.rs#L687) `.accepted.json.*.tmp`。宿主不能绕过核心删除仍在使用的正文、资源或临时文件，也不应把独立运行模式的 `config.yaml` 当成宿主备份。

## 验证记录 · 2026-12-27

- **主机**：[存储](../profile/src/store_tests.rs)与[故障注入](../profile/src/vault_tests.rs)覆盖并发、服务不可用、提交前失败、更新后丢回执、回读失败、清理失败、丢资产、损坏、两份各 2 MiB 和修订号耗尽。模拟资产服务仅在 Rust 测试中启用。默认和全特性各 53/53，Clippy 无警告；含[桥回复](../test/profile-store.test.mjs)的 Node 测试 321/321，Flutter 静态分析和 9 项相关测试通过。
- **构建**：ARM64、x86_64 的普通包和实验包均通过原生链接、ArkTS 和 HAP 检查。四包都只声明 `INTERNET` 和私有 VPN 扩展，桥依赖 `libasset_ndk.z.so`。只有实验桥包含 `profileTrial` 和两个实验目录名。
- **API 26 手机、平板、PC（2in1）模拟器**：独立无权限、无扩展的测试包调用系统资产服务；`libflclash_bridge.so`、`libconcord.so` 与 x86_64 普通包逐字节相同。三端各核对四个不同进程的结果。这组测试只用合成数据调用原生库，不走普通包页面，也不启动 VPN。

| 进程 | 三端均核对的结果 |
| --- | --- |
| 1 · 全新安装 | 从修订 0 导入 A（两个节点）再导入 B（一个节点），修订 2 可恢复。只有一个活动槽，长度符合封装格式，未见样例标识或临时文件。 |
| 2 · 保留数据覆盖安装 | 读回 B，改动一字节后拒绝覆盖。还原文件后恢复 A 得到修订 3，放回同槽的修订 1 被拒。还原后删除到修订 4，再人为放回两个旧槽。 |
| 3 · 再次覆盖安装 | 仍为空修订 4，清理旧槽，拒绝修订 3 写入。再次导入、删除，放入旧开发文件后报 `legacy` 且文件未变。移除测试文件后导入至修订 7。 |
| 4 · 卸载后重装 | 重新从空修订 0 开始，可再次导入 A、B。结束后卸载独立测试包。 |

**完整普通包 · 另建 API 26 手机模拟器**：从系统文件选择器导入通过离线检查的 A（280 字节），再换成策略组自引用的 B（279 字节）。B 未通过离线检查，修订 2 的 `draft.0` 为 615 字节。保留数据覆盖安装后仍可恢复 A，修订 3 通过检查，只有 `draft.1`（336 字节）和锁。取消删除保留结果，确认删除后页面回到空态，目录只剩锁。两份外部测试原件内容均未变。

在空态放入只含 `FCP1` 的旧开发文件 `draft`，再次覆盖安装。页面显示旧版提示和重试按钮，不提供导入，文件内容未变。移除该测试文件后点重试，页面恢复空态。以上均未操作真机。

**交付个人配置前还要做**：用带锁屏密码的隔离设备实测锁定、解锁、重启及扩展进程访问；用同签不同版本测保留数据升级和提交中断、掉电；按[克隆验证流程](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/app-file-backup-dataclone)做双机对照，加入确实能迁移数据的对照包。先用合成数据验证独立受保护的服务目录、候选与可用版本指针，覆盖核心重放、失联和全部副本回收，再考虑开放个人稿应用。同步上游时重跑[存储兼容性检查](upstream-sync.md#离线解析库的独立锁)。
