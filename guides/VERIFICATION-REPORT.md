# DSH Continuity 5.1.16 正式包验证报告

验证对象：`@theseus-whale/dsh-continuity@5.1.16`

正式 tarball：`theseus-whale-dsh-continuity-5.1.16.tgz`

本版有两个变化：**自动 Cue 的 τ 默认值从 0.70 改为 0.68**；**移除逐轮逐块摘要的后台 worker 和依附它的 coverage／backfill 子系统**（13 个模块），插件不再在每一轮结束后调用一次 LLM。检索、排序、四槽展示、Fact／Topic 生成、存储格式与 v31 prompt 都没有变化，不需要 rebuild。

对群友而言，上一版是 5.0.10，5.1.x 是记忆主体的一次换代：**从 5.0.x 升级并继续使用记忆必须做一次全量 rebuild**（逐块单行摘要 → Topic + Fact + 原始轮引用）。报告严格区分离线结构验收、真实 Host 测试与冻结快照实验；本机之外的现场效果由群友自行验证。

## 一、包完整性

| 项目 | 实际结果 |
|---|---|
| tarball 字节数 | 520982 |
| tarball SHA-256 | `e2dffef43cf1ca72c7b475fc7a3599f590d8df95511b410c3368499bdca04d87` |
| npm pack 文件数 | 213 |
| manifest 内容记录 | 212 条，另含 `MANIFEST-v5.json` 自身 |
| unpacked size | 1774993 bytes |
| Node CLI | 未暴露，包内无 `bin/` |
| 包内指南 | `guides/` 下 4 份（安装与升级、运行与工具自查、Memory-Rebuild 值守、本报告） |
| 敏感信息与私有数据扫描 | PASS（本机用户名、本机路径、个人姓名／邮箱、token、API key 字面量均无命中） |
| `test/`、`node_modules`、`.test-temp`、`*.tgz`、`.bak` | 均未打入 tarball |

逐文件路径、字节数和 SHA-256 与解包副本一致（`verify-5.1.16/package`，0 mismatch）。5.1.0 至 5.1.15 的既有 tarball 与报告保持独立，未被改写。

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
| 5.1.14 | **规则提示 τ／δ 进入面板**（默认不变：0.56／0.06），保存即时生效；规则提示保持纯余弦、无权重 |
| 5.1.15 | **recall 与 cue 不再附带 TOP 5 排名块**；Fact 命中自带原文引用；同一 Topic 只写一遍；`memory_recall` 新增 `showMatches`（默认 false）；`citationExpand` 标为旧参数；规则提示 δ 默认 0.02 |
| 5.1.16 | **Cue τ 默认 0.68**；**移除逐轮逐块摘要的后台 worker、入队钩子与 coverage／backfill**（13 个模块）；`fullseedEnqueue`／`fullseedWorker`／`coverage` 被忽略 |

## 三、两个变化及其依据

**Cue τ 0.70 → 0.68。** 冻结快照上，Cue 权重 0.8 时无关输入在 τ 0.64 就已不触发，而 τ 0.70 把相关 query 的触发压到约 5/10。现场也是这样：维护者一条明显相关的提问（关于自己的 RES 专利）得分 0.686、领先第二名 0.0397，离 τ 差 0.014 而没有被注入。维护者把 0.68 与 0.70 对比使用后定为 0.68。Cue δ 仍是 0.03。安装器只把仍等于旧默认值（0.64 或 0.70）的 `calibration.tau` 改为 0.68，面板里自己选的值不动，校准状态保留。

**移除逐轮摘要 worker。** 5.1.15 及以前，当 overlay 里 `fullseedEnqueue` 和 `fullseedWorker` 为 `true`（维护者的 overlay 是 5.0.x 时代写的，两个都是 true）时，插件在每一轮结束后运行一个后台任务：每个原始块调用一次 provider 写出一行摘要、算一个向量、写一个 delta 进旧版 fullseed 库；coverage 子系统审计这个库并可能再调 provider 补缺。这次核对它的去向：

- 产出落在 `turn-ping/fullseed/bases/<baseId>/deltas/`，由 `active.json` 登记；
- 读它的只有三处——没有 citation state 的会话走的旧版“记忆共振”检索、`memory_recall` 在 citation 不可用时的回退、面板状态接口里的两个索引计数；
- citation 的 recall／cue／related、规则提示、`read_seq_range`、`read_raw_chunk` 都不读它。`memory_related` 与回读工具用的原始索引由另一个组件写入，本次未动。

所以它对当前结构是纯开销：维护者本机上每轮一次约 3K 输入 tokens 的调用。可达性分析（`legacy-chain-reachability-5.1.16.json`）显示这 13 个模块（`src/fullseed/runtime.mjs`、`src/fullseed/worker.mjs`、`src/turn-ping/coverage/*`、`src/turn-ping/backfill/*`）只有 `src/index.mjs` 一个入口，没有任何测试引用它们；citation 代码只依赖 `fullseed/chunks.mjs` 与 `fullseed/storage.mjs`，两者保留。`memory_rebuild`（citation 重建）与旧代码共用的暂存与 prompt 哈希工具也保留，行为不变。

移除后的影响：overlay 里残留的 `fullseedEnqueue`、`fullseedWorker`、`coverage` 被接受并忽略，不需要改配置；旧版 fullseed 库停止增长，旧版回退检索仍能读到升级前写入的摘要；回滚到 5.0.x 会恢复那个版本自己的 worker。没有移除的是旧版检索的读取侧（`turn-ping/host.mjs` 及其查询模块），它仍是尚无 citation state 的会话的回退路径，并与 turn-ping 的安装逻辑连在一起，属于另一项改动。

**面板“已有向量”改统计 citation state。** 这个数字原来统计旧版 fullseed 索引里的向量。清掉 worker 产物之后它会变成“未观测到向量”，而 citation 记忆实际有上千个向量——会误导装机的🐋。5.1.16 起，有 citation state 的会话按每条 Fact、每个 Topic 各一个向量统计；只在没有 citation state 的会话上才计入旧版库。state 文件很大，计数按文件大小和修改时间缓存。

**升级后要清理遗留数据。** 插件升级不会删除自己早期版本留下的文件。安装指南第八节末尾新增了清理说明：mood 留在 continuity 根目录的文件可无条件归档；逐轮摘要 worker 的产物（`turn-ping/fullseed/` 下的 `bases/`、`staging/`、`active.json`、`increment-queue.jsonl`、`provider-calls-root.json`）只在该会话已有 citation state 时归档，并且 `active.json` 与 `bases/` 必须一起移走；`raw-index/`、`citation-shadow/`、`host-rebuild-jobs/` 不要动。维护者本机在安装本版时按该说明执行；归档清单保存在维护者工作区，不随包发布。

**关于折的 review 记录。** 折的 review 记录在部分原始轮没有被 Fact 引用时列出 `coverage-incomplete`。按维护者的说明，这是宿主摘要的预期行为——它做的是提炼，记下核心要义，不把每一轮都变成 Fact——所以这个标记在实际使用中只是信息。它是否还应计入 `review.required` 是一个未决问题，本版没有改。

## 四、源码与静态检查

| 检查 | 结果 |
|---|---|
| `npm run check` | PASS |
| `npm run check:citation` | PASS |
| 全量 `npm test`（串行） | **248/248 PASS**，0 failed |
| citation 专项 | **226/226 PASS**，0 failed |
| 新增覆盖 | Cue τ 默认值为 0.68；13 个已移除模块既不在工作副本也不在 MANIFEST 里；插件入口不再导入它们；`check:coverage`／`check:backfill` 脚本已删除；文档里不再出现 `"tau": 0.7`；面板“已有向量”从 citation state 统计（有 citation state 时计 Fact 与 Topic，没有时为 0，state 文件损坏时记错误而不抛出，文件变化后重新计数） |

测试环境：真实 DSH Electron Node（Electron 44.7.0 / Node 24.21.0，ASAR 启用），在最终源码上重跑。

## 五、tarball 解包验收

仅从正式 tarball 解包副本加载，结果 PASS：

- 解包副本与工作副本逐文件一致；MANIFEST 212/212；无 `.bak`／`test/`／`node_modules`。
- `guides/` 下 4 份指南与发布到群友的版本内容一致（tarball 字节数与哈希以本报告所在分享包的 `SHA256SUMS.txt` 为准）。
- 面板七个控件（Recall τ、Cue τ、Cue δ、Recall hybrid 权重、Cue hybrid 权重、规则提示 τ、规则提示 δ）存在；控件本身没有改动，面板状态里“已有向量”的统计来源改为 citation state（见第三节）。

机器结果：`theseus-whale-dsh-continuity-5.1.16.verification.json`、`PACKAGE-VERIFICATION-5.1.16.json`。可达性分析与 live 日志的只读脚本在维护者工作区，不随包发布。

## 六、隔离安装

`install-5.1.16.ps1` 在独立目录以假 profile 与假 pnpm 执行，结果 PASS：`installedVersion = 5.1.16`，五项 hybrid 值正确（0.65 / 0.8），`unrelatedConfigPreserved = true`。安装器不写规则提示的任何值。

从本版起安装器多了两项保护，都来自 5.1.15 的教训（同版本重打包后，同名同路径的依赖被 pnpm 当成“已是最新”而跳过，安装目录里还是旧构建，旧安装器却报了 PASS）：

- 依赖路径指向 `analysis/release-5.1.16/`，与上一版不同，迫使 pnpm 重新解析；
- 装完后从 tgz 里直接读出 `MANIFEST-v5.json`（.NET 解 gzip 与 tar 头，不依赖外部 `tar.exe`），比对安装目录的 MANIFEST 哈希，并逐文件核对 MANIFEST 的全部条目；不一致就抛错回滚。

隔离测试含一个反向用例：假 profile 里预先放旧构建、pnpm 为空操作时，安装器必须拒绝并回滚。结果 PASS。

## 七、真实环境边界

- **打包时 5.1.16 未安装到维护者本机**，本机运行的是 5.1.15（2026-12-02 10:52:48 冷装，10:54:27 重启后验收通过）。"移除 worker 后每轮不再有 provider 调用"在真机上要等装上后看 `turn-ping/fullseed/staging/` 是否不再出现新目录、`provider-calls.json` 的 `calls` 是否不再上升。
- **未执行真实 rebuild、probe、forget、correction 或 restore**；开发测试全部在隔离合成 home 中运行。
- 已知问题：DSH 0.2.2-rc.5 桌面壳在本机偶发启动期 `fetch failed / ECONNRESET` 崩溃，重启即可；与 Continuity 无关。
- 未执行 `npm publish`、git commit 或 git push。

## 八、分享包

分享 zip 只包含正式 tarball、三份指南、本报告和 `SHA256SUMS.txt`，不包含真实记忆、forgotten 文件、测试临时目录、node_modules、日志或临时监听配置。
