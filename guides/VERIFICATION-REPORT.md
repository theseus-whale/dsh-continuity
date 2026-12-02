# DSH Continuity 5.1.13 正式包验证报告

验证对象：`@theseus-whale/dsh-continuity@5.1.13`

正式 tarball：`theseus-whale-dsh-continuity-5.1.13.tgz`

本版是自动 Cue 的展示与门槛版本：**自动 Cue 只注入最佳 1 条**（一个 Topic 连同成员 Facts，或一个 Fact 连同父 Topic），不再连带手动 Recall 的四槽展示；第二条只在 `cueMaxHits = 2`、自己过 Cue τ、且 Topic 身份不同时加入；Cue 永远不带最早／最晚槽。Cue τ 默认 0.64 → **0.70**，Cue δ 默认 0.02 → **0.03**。手动 Recall 的四槽展示、Recall τ 0.55、两个 hybrid 权重（0.65 / 0.8）不变。记忆生成、存储格式、v31 prompt、遗忘／恢复与原文回读主链没有变化，不需要 rebuild。

对群友而言，上一版是 5.0.10，5.1.x 是记忆主体的一次换代：**从 5.0.x 升级并继续使用记忆必须做一次全量 rebuild**（逐块单行摘要 → Topic + Fact + 原始轮引用）。报告严格区分离线结构验收、真实 Host 测试与冻结快照实验；本机之外的现场效果由群友自行验证。

## 一、包完整性

| 项目 | 实际结果 |
|---|---|
| tarball 字节数 | 520058 |
| tarball SHA-256 | `ab40cebff877c4c7e607106556c7a1f1c78df4f0ae56076b1d10966134857e81` |
| npm pack 文件数 | 226 |
| manifest 内容记录 | 225 条，另含 `MANIFEST-v5.json` 自身 |
| unpacked size | 1796066 bytes |
| Node CLI | 未暴露，包内无 `bin/` |
| 包内指南 | `guides/` 下 4 份（安装与升级、运行与工具自查、Memory-Rebuild 值守、本报告） |
| 敏感信息与私有数据扫描 | PASS（本机用户名、本机路径、个人姓名／邮箱、token、API key 字面量均无命中） |
| `test/`、`node_modules`、`.test-temp`、`*.tgz`、`.bak` | 均未打入 tarball |

逐文件路径、字节数和 SHA-256 与解包副本一致（`verify-5.1.13/package`，0 mismatch）。5.1.0 至 5.1.12 的既有 tarball 与报告保持独立，未被改写。

## 二、功能范围（相对群友上一版 5.0.10）

| 版本 | 变化 |
|---|---|
| 5.1.0 | 记忆主体改为 Topic + Fact + 原始轮引用（`citation-shadow/v2`）；`memory_rebuild` 做一次全量重建；选择 Continuity 预设时自动登记当前 session |
| 5.1.1 | 显式 Fact 删除与 forgotten 语义排除（已被 5.1.2 的软遗忘取代） |
| 5.1.2 | `memory_correction` 只负责修正一条 Fact；删除改为独立的 `memory_forget`（软遗忘 Fact 或 Topic 及其成员，rebuild 后由 Host 映射等价项） |
| 5.1.3 | 新增 `memory_restore`（`search` → `restore` 两阶段恢复软遗忘内容） |
| 5.1.4 | 每个工具有统一的中文 HELP，全部支持 `action="help"`；输出头显示真实检索耗时；页脚改为紧凑索引 |
| 5.1.5 | 生成 prompt 升到 **v31**；Recall 展示改为最多 4 条（最高分前 2 条 ＋ `[best − 0.04, best]` 带内最早／最晚各 1 条，不足不补） |
| 5.1.6／5.1.7 | 重建：Facts 结构错误带反馈重试；预算复核无效时保留原始 Facts；Topic 超限重试后以 `complete-with-review` 放行；全部折验证后一次原子提交；共享原子写入 |
| 5.1.8 | 默认检索改为 cosine 与 BM25 hybrid（`topicWeight = 0.35`）；Recall τ 只判定最佳候选；修复 v3 Fact 的 Topic 词项通道与中文分词边界；help 要求 query 保留完整原句 |
| 5.1.9／5.1.10 | 删除 39 个不可达模块与 mood 运行路径；恢复 `./memory/pre-turn` 导出 |
| 5.1.11 | 文档刷新；包内附带 4 份指南 |
| 5.1.12 | 面板五个独立值（含 Recall／Cue 两个 hybrid 权重滑条）；权重默认 Recall 0.65、Cue 0.8；help 加强整句要求 |
| 5.1.13 | **自动 Cue 只注入最佳 1 条**（`cueMaxHits`，默认 1，可为 2）；第二条须自过 Cue τ 且 Topic 身份不同；Cue 不带时间槽；**Cue τ 0.70、Cue δ 0.03** |

## 三、为什么改 Cue 的展示与门槛

**展示。** 此前 Cue 直接复用手动 Recall 的四槽展示文本：最高分过 τ 后，次高与带内最早／最晚一并注入，第二高并不自己过任何门槛。live 日志里 2026-12-01 18:19 的一次自动注入就带了两个 Topic Match，第二个只是"最高分前 2 条"规则带进来的。Cue 是打断而非索取，所以 5.1.13 把两者的展示策略分开：排序仍用同一候选列表，Cue 只取最佳 1 条；`cueMaxHits = 2` 时第二条须自己过 Cue τ 且 Topic 身份不同（同 Topic 的第二条是冗余）；最早／最晚槽只属于手动 Recall。"1 条"≠"1 个 Fact"：最佳命中是 Topic 时注入该 Topic 与其全部成员 Facts，这是 Topic 作为检索单位的本意。

**门槛。** 冻结快照（1358 条 Fact、475 个 Topic，真实本地 BGE）上 Cue 权重 0.8 时的扫描结果：无关输入 5 条在 τ 0.64 下已为 0 条通过；相关 query 10 条在 τ 0.64 下 7 条触发，分数 0.61–0.75。τ 提到 0.70 后约 5/10 触发（0.71、0.72、0.75 及两条 ≥ 0.70 的边界项），δ 0.03 进一步要求第一名领先第二名 0.03。这是维护者选择的更保守起点（宁少勿滥），代价是部分相关输入不再触发；需现场观察后再调，优先微调 Cue τ／δ 而不是权重。

## 四、源码与静态检查

| 检查 | 结果 |
|---|---|
| `npm run check` | PASS |
| `npm run check:citation` | PASS |
| 全量 `npm test`（串行） | **239/239 PASS**，0 failed |
| citation 专项 | **217/217 PASS**，0 failed |
| 新增覆盖 | Cue 默认只注入最佳 1 条而手动 Recall 仍四槽；第二条须 ≥ Cue τ 且异 Topic（同 Topic 被跳过、低于 τ 不补）；Cue 永不带时间槽；Topic 命中只注入 1 个 Topic；运行时从配置读取 `cueMaxHits`（1 默认、2 允许、其他回退 1） |

测试环境：真实 DSH Electron Node（Electron 44.7.0 / Node 24.21.0，ASAR 启用），在最终源码上重跑。

## 五、tarball 解包验收

仅从正式 tarball 解包副本加载，结果 PASS：

- 解包副本与工作副本逐文件一致；MANIFEST 225/225；无 `.bak`／`test/`／`node_modules`。
- `guides/` 下 4 份指南与发布到群友的版本内容一致（tarball 字节数与哈希以本报告所在分享包的 `SHA256SUMS.txt` 为准）。
- 面板五个控件（Recall τ、Cue τ、Cue δ、Recall hybrid 权重、Cue hybrid 权重）存在。

机器结果：`theseus-whale-dsh-continuity-5.1.13.verification.json`、`PACKAGE-VERIFICATION-5.1.13.json`、`hybrid-weight-sweep.json`（5.1.12 时的扫描）。

## 六、隔离安装

`install-5.1.13.ps1` 在独立目录以假 profile 与假 pnpm 执行，结果 PASS：`installedVersion = 5.1.13`，五项 hybrid 值正确（0.65 / 0.8），`cueHybridWeight`、`cueMaxHits` 以外的配置保持不变；**安装器把 `calibration.tau`／`delta` 迁移为 0.70／0.03**（仅当 overlay 已有 `calibration` 对象时，`status` 不变），`unrelatedConfigPreserved = true`。

## 七、真实环境边界

- **5.1.13 未安装到维护者本机。**本机运行的是 5.1.12（2026-12-02 08:15:43 冷安装 PASS，重启后插件加载、state 不变）。本机 Cue τ／δ 仍为 0.64／0.02；安装 5.1.13 时安装器会迁移，或用面板滑条即时生效。
- **未执行真实 rebuild、probe、forget、correction 或 restore**；开发测试全部在隔离合成 home 中运行，w 扫描只读冻结快照，没有触碰真实记忆。
- 已知问题：DSH 0.2.2-rc.5 桌面壳在本机偶发启动期 `fetch failed / ECONNRESET` 崩溃，重启即可；与 Continuity 无关。
- 未执行 `npm publish`、git commit 或 git push。

## 八、分享包

分享 zip 只包含正式 tarball、三份指南、本报告和 `SHA256SUMS.txt`，不包含真实记忆、forgotten 文件、测试临时目录、node_modules、日志或临时监听配置。
