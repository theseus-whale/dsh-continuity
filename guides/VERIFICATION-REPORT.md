# DSH Continuity 5.1.15 正式包验证报告

验证对象：`@theseus-whale/dsh-continuity@5.1.15`

正式 tarball：`theseus-whale-dsh-continuity-5.1.15.tgz`

本版是输出的降噪版本：**recall 与自动 cue 都不再附带 TOP 5 排名块**；每条 Fact 命中自带原文 seq 引用；同一 Topic 的多条命中只写一遍 Topic。`memory_recall` 新增 `showMatches`（默认 `false`），需要看候选排名与分数时传 `true`。另外**规则提示 δ 的默认值从 0.06 改为 0.02**（一次触发带的条数从平均 4.35 降到 1.88）。检索、排序、四槽展示、门槛、记忆生成、存储格式与 v31 prompt 都没有变化，不需要 rebuild，也没有配置迁移。

对群友而言，上一版是 5.0.10，5.1.x 是记忆主体的一次换代：**从 5.0.x 升级并继续使用记忆必须做一次全量 rebuild**（逐块单行摘要 → Topic + Fact + 原始轮引用）。报告严格区分离线结构验收、真实 Host 测试与冻结快照实验；本机之外的现场效果由群友自行验证。

## 一、包完整性

| 项目 | 实际结果 |
|---|---|
| tarball 字节数 | 529790 |
| tarball SHA-256 | `c8bc8f4f1a8d133613533420dee8cec59045530c1f800b11fce31074d36249e4` |
| npm pack 文件数 | 226 |
| manifest 内容记录 | 225 条，另含 `MANIFEST-v5.json` 自身 |
| unpacked size | 1820976 bytes |
| Node CLI | 未暴露，包内无 `bin/` |
| 包内指南 | `guides/` 下 4 份（安装与升级、运行与工具自查、Memory-Rebuild 值守、本报告） |
| 敏感信息与私有数据扫描 | PASS（本机用户名、本机路径、个人姓名／邮箱、token、API key 字面量均无命中） |
| `test/`、`node_modules`、`.test-temp`、`*.tgz`、`.bak` | 均未打入 tarball |

逐文件路径、字节数和 SHA-256 与解包副本一致（`verify-5.1.15/package`，0 mismatch）。5.1.0 至 5.1.14 的既有 tarball 与报告保持独立，未被改写。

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
| 5.1.15 | **recall 与 cue 不再附带 TOP 5 排名块**；Fact 命中自带原文引用；同一 Topic 只写一遍；`memory_recall` 新增 `showMatches`（默认 false）；`citationExpand` 标为旧参数；**规则提示 δ 默认 0.06 → 0.02** |

## 三、为什么去掉 TOP 5，又为什么保留 showMatches

TOP 5 块列的是排名前 5 的 Fact 候选的原始 seq 范围与 score／cosine／bm25，不带任何文本。它同时出现在手动 recall 和自动 cue 的每一次 Fact 类结果里。

**数据（维护者主会话日志，2026-12-02 读取）。** 自动 cue：41 次注入中 13 次是 Fact 类，13 次全部带 TOP 5，占这些注入文字的 37%；注入后的窗口内共发生 6 次原文回读，没有一次落在 TOP 5 列出的范围里——cue 里的 TOP 5 没有被用过。手动 recall：119 次调用中 14 次返回 Fact 类结果，其后的 16 次回读里 5 次读的是已展示的命中、7 次读的是没展示的候选（其中 4 次发生在调参／测试型提问里）。

**问题所在。** 手动 recall 里它被用，不是因为排名表本身有信息，而是因为 Fact 命中不自带 seq 引用（Topic 命中的成员 Fact 是带的），这 5 行盲坐标是模型能拿到 Fact 原文位置的唯一来源；而且读者无法把某一行对应到某条 `[Fact Match N]`，只有前两行能靠顺序猜。

**处理。** 把引用挪到每条 Fact 命中自己身上；排名表默认不输出；需要看排名与分数（调 τ／δ／权重）时用 `memory_recall({ query, showMatches: true })`，此时附最多 10 条候选，带分数、原文引用、**内容摘录**，`*` 标出已展示的命中——比旧的盲坐标更有用。代价是：没展示的候选不再默认出现在输出里，模型不能再"顺手"盲开第 3–5 名；需要这种探索时显式传 `showMatches`。

**同一 Topic 重复。** 四槽展示里最高分两条可能属于同一个 Topic，旧格式会把整个 `[Topic]` 块（Activity／Current／Next 三行）原样写两遍。5.1.15 起 `[Topic]` 每个 Topic 只写一遍，后面的命中保留 `TopicKey`，并用一行 `Topic 同 Fact Match N，不重复。` 指回第一次出现的位置。

**规则提示 δ 默认 0.02。** 5.1.15 的第一个构建装到维护者本机后，重启后的第一轮（一条 66 字、关于面板默认值的消息）注入了 15 条规则里的 12 条：最高分 0.618，门槛落在 τ 0.56 上，于是一切高于 0.56 的规则都被带上。按当轮完整规则库回放 237 轮（5.1.14 的回放只看得到已过线的候选，低估了条数）：δ 0.06 时一次触发平均 4.35 条、66% 带 4 条以上；δ 0.02 时 1.88 条、15%。触发率不变（τ 0.56 时 66% 的轮次）。τ 才决定多久触发一次，它的默认值没有动。

**为什么规则提示不加 hybrid。** 同一份回放显示规则提示的最高分跟消息长度相关而不是跟话题相关（长度与最高分的 Spearman 相关 0.84；300 字以上的消息中位数 0.67，10–25 字的只有 0.46），同一条规则在 237 轮里有 80 轮排第一。把消息按句切分再打分也不能消掉这个效应（0.79）。用与记忆检索相同的"按查询最大值归一化的 BM25"做 hybrid 会更吵：任何消息都有一条规则拿到 BM25 1.0，分数下限变成 (1 − w)，τ 0.56 下触发率从 66% 升到 81%（w = 0.8）和 90%（w = 0.65）。独立的词项触发（消息覆盖了规则多少特征词）选得准——最强的 12 轮全部对应正确的规则——但只在长消息上出现，而那些消息余弦本来就触发，所以没有加。

## 四、源码与静态检查

| 检查 | 结果 |
|---|---|
| `npm run check` | PASS |
| `npm run check:citation` | PASS |
| 全量 `npm test`（串行） | **247/247 PASS**，0 failed |
| citation 专项 | **225/225 PASS**，0 failed |
| 新增覆盖 | Fact 命中自带引用、未展示候选不出现；同一 Topic 的 `[Topic]` 只写一遍并带回指（含没有 `TopicKey` 只有同文 Topic 的情况，以及 Topic 头已内嵌于 Fact 文本的情况）；候选排名只在 `showMatches === true` 时出现，含 `*`、分数、引用、摘录与 10 行上限；Topic 类结果的排名；cue 带引用但永不带排名；工具 schema 与 help；`citationExpand` 的旧参数说明 |

测试环境：真实 DSH Electron Node（Electron 44.7.0 / Node 24.21.0，ASAR 启用），在最终源码上重跑。

## 五、tarball 解包验收

仅从正式 tarball 解包副本加载，结果 PASS：

- 解包副本与工作副本逐文件一致；MANIFEST 225/225；无 `.bak`／`test/`／`node_modules`。
- `guides/` 下 4 份指南与发布到群友的版本内容一致（tarball 字节数与哈希以本报告所在分享包的 `SHA256SUMS.txt` 为准）。
- 面板七个控件（Recall τ、Cue τ、Cue δ、Recall hybrid 权重、Cue hybrid 权重、规则提示 τ、规则提示 δ）存在；本版没有面板改动。

机器结果：`theseus-whale-dsh-continuity-5.1.15.verification.json`、`PACKAGE-VERIFICATION-5.1.15.json`。日志分析只读 `cue-decisions.jsonl` 与会话日志，脚本在维护者工作区 `analysis/noise-top5/`，不随包发布。

## 六、隔离安装

`install-5.1.15.ps1` 在独立目录以假 profile 与假 pnpm 执行，结果 PASS：`installedVersion = 5.1.15`，五项 hybrid 值正确（0.65 / 0.8），`unrelatedConfigPreserved = true`。安装器与 5.1.14 相同（只换版本与 tarball 哈希），不写规则提示的任何值：没有写 `ruleCue.delta` 的 overlay 升级后带宽自动变为 0.02，已经写了的保持原值。

## 七、真实环境边界

- **维护者本机在 2026-12-02 10:19:18 冷装了本版的第一个构建**（规则提示 δ 默认仍为 0.06），重启后验收通过，正是那一轮暴露了 12 条规则的问题。含 δ 0.02 的这个构建要等维护者下次退出 DSH 后重装；在那之前可以先用面板把 δ 调到 0.02，保存即时生效。
- **未执行真实 rebuild、probe、forget、correction 或 restore**；开发测试全部在隔离合成 home 中运行，日志分析只读。
- 已知问题：DSH 0.2.2-rc.5 桌面壳在本机偶发启动期 `fetch failed / ECONNRESET` 崩溃，重启即可；与 Continuity 无关。
- 未执行 `npm publish`、git commit 或 git push。

## 八、分享包

分享 zip 只包含正式 tarball、三份指南、本报告和 `SHA256SUMS.txt`，不包含真实记忆、forgotten 文件、测试临时目录、node_modules、日志或临时监听配置。
