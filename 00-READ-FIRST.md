# 00 — 先读这个

`@theseus-whale/dsh-continuity` 是 DSH Host 的会话内连续性记忆插件。当前版本 **5.1.24**。

## 它做什么

- Host 每完成一次压缩折，就从该折的原始自然轮生成 **Topic + Fact**（带 seq／turn 引用），用本地 BGE 建向量，供 `memory_recall`、自动记忆提示和 `memory_related` 使用；原文靠 `read_seq_range` 回读。
- 记忆是 **每个 session 自己的**，不跨会话共享。
- 公开默认 **关闭**：装包不等于启用，必须在本地 overlay 里显式登记 session。

## 它不做什么

- 不替换原始对话：Topic／Fact 只是定位层，原文永远以 `read_seq_range` 读到的为准。
- 不自动全量重建：从 5.0.x 升级后要自己做一次 `memory_rebuild`。
- 不保证召回内容正确：结构验收通过不等于回答正确，召回结果必须核对引用。
- 软遗忘（`memory_forget`）不是隐私擦除，原始会话不变。

## 从哪里开始

| 你想… | 看这里 |
|---|---|
| 了解架构与工具 | [README.md](README.md)、[INSTALL.md](INSTALL.md)、[docs/API-NOTES.md](docs/API-NOTES.md) |
| 安装、升级、回滚（中文，按步骤） | [guides/INSTALL-AND-UPGRADE.md](guides/INSTALL-AND-UPGRADE.md) |
| 确认当前加载的工具和运行状态 | [guides/TOOLS-AND-RUNTIME-SELFCHECK.md](guides/TOOLS-AND-RUNTIME-SELFCHECK.md) |
| 做一次全量重建 | [guides/MEMORY-REBUILD-OPERATIONS.md](guides/MEMORY-REBUILD-OPERATIONS.md) |
| 看这版验证了什么、没验证什么 | [guides/VERIFICATION-REPORT.md](guides/VERIFICATION-REPORT.md) |
| 面板读数 | [PANEL.md](PANEL.md) |
| 本地 overlay 配置 | [docs/PORTABILITY.md](docs/PORTABILITY.md) |
| 历次变更 | [RELEASE-NOTES.md](RELEASE-NOTES.md) |

## 升级前必读

- **从 5.0.x 升级**：记忆主体从逐块摘要换成了 Topic + Fact，必须做一次全量 rebuild。
- **从 5.1.1–5.1.4 升级**：生成 prompt 已从 v28 升到 v31，同样要重建一次。
- **从 5.1.7 或更早升级**：overlay 里要手动迁移五个 hybrid 字段（`rankBy`、`hybridWeight`、`topicWeight`、`cueRankBy`、`cueHybridWeight`），否则仍是旧的纯 cosine 配置。
- 5.1.5 及以后、且已迁移配置：不需要 rebuild。
- **5.1.23 → 5.1.24 不需要 rebuild，也不改 overlay。**v31 prompt（`citation-fold-shadow-v31-identity`）、`citation-unit/v3`、`alignment-v2`、`citation-shadow/v2` 存储格式全都不变。本版只修：01-facts 无前缀 Facts 的逐字补编号恢复与第 3 次纯格式转换、重试输入去重（不再把字节相同的请求发给缓存重跑）、probe 内部超时预算（默认 600000ms，工具上限 900000ms）与取消时中止底层模型流、probe 单飞互斥（`rebuild-in-progress` / `probe-in-progress`）、rebuild/probe 全量快照与重复解析驻留导致的 4GB 堆 OOM。5.1.23 留下或 OOM 中断的 v31 失败任务（`failed`／`cancelled`／`interrupted`）可在升级后直接 `memory_rebuild({ action: "resume", jobId: "<原jobId>" })`，已 staged 的连续前缀折直接复用，不要重新 start。
- **权重默认值**：5.1.12 起 Recall `hybridWeight = 0.65`、Cue `cueHybridWeight = 0.8`（原均为 0.5）。5.1.8–5.1.11 的 overlay 两个值还是 0.5，安装器的迁移或面板的两个权重滑条都能改，滑条保存即时生效。
- **自动 Cue 只注入最佳 1 条**（5.1.13 起），Cue τ 0.68（5.1.16 起；5.1.13–5.1.15 为 0.70）、Cue δ 0.03：安装器只把仍等于旧默认值的 τ 改为 0.68，面板滑条也可即时生效。
- **规则提示 τ／δ 也能在面板调**（5.1.14 起）：默认不变（0.56／0.06），保存即时生效；规则提示只用余弦，没有权重。τ 管多久触发一次，δ 管一轮带几条。
- **Recall 与 Cue 不再附带 TOP 5 排名块**（5.1.15 起）：每条 Fact 命中自带原文 seq 引用，同一 Topic 只写一遍；要看候选排名与分数时用 `memory_recall({ query, showMatches: true })`；**规则提示 δ 的默认值从 0.06 改为 0.02**（τ 默认仍是 0.56）。
- **Cue τ 默认 0.68，且不再有逐轮摘要的后台任务**（5.1.16 起）：每轮结束后不再调用一次 LLM；`fullseedEnqueue`／`fullseedWorker` 被忽略，旧版 fullseed 库停止增长。
- **`session_log` 回到预设，记忆提示只看上下文，规则提示取消时间窗，新增 `memory_settings`，修复重建后丢折**（5.1.17 起）：工具汇总页重新有 `session_log`（按字面关键词检索会话原文；5.0.0–5.1.16 只在 `legacyAbcK: true` 时注册）；同一条 Fact（Fact 命中）或同一个 Topic（Topic 命中）的提示还在上下文里就保留、不重注，离开上下文后下一轮即可再注入，30 分钟的 `recent-duplicate` 窗取消；规则提示的 30 分钟重复窗一并取消，τ 默认 0.56 → 0.66（安装器只在 overlay 仍写 0.56 或 0.62 时迁移）；`memory_settings` 让会话查看插件开关、管理自己的白名单成员；重建后第一次压实不再丢折，`resume` 不重跑已完成任务，新增 `catchup` 补折。
- **`session_log` 的 `grep` 输出更安静**（5.1.18 起）：同一个模型步骤里的命中合并成一处、每处一行；只搜对话，运行环境快照、规则／记忆提示这类注入内容、系统提示和它自己以前的 grep 调用都不搜；短的本地时间，头行不带 session id；新增 `order="newest"`（从新到旧）、`afterSeq`／`beforeSeq`（限定 seq 范围）、`roles`（只搜某几类）；截断时末行写明怎么取剩下的。只改 `grep` 的输出，`index`／`get`／`stats` 不变；不动 overlay 里的任何值，不需要 rebuild。
- **纯文档：本地小模型要在安装时下载**（5.1.19 起）：记忆用的 `Xenova/bge-small-zh-v1.5` 包里不带，插件也不会自己下载；每台机器在启用记忆前下载一次四个文件（约 24.5 MB）、核对 SHA-256，两份 overlay 的 `embeddingModel` 指向这个目录（安装指南 3.5）。没有它就没有向量——插件能加载、工具都在、冷启动验收也能过，recall、自动提示、重建和折投影却在第一次算向量时才报错。不改代码、不动 overlay 里的任何值、不需要 rebuild；记忆已经在正常用的机器不用重下。另更正 README 主链图里“等权 hybrid”的旧说法（5.1.12 起权重是 0.65／0.8）。维护者本机已于 2026-12-03 从 5.1.18 升级到 5.1.19（离线核对 PASS：安装目录与包内文件逐文件一致、overlay 一字节未变；模型检查输出 `BGE check OK: 512 dimensions`）。
- **Fact 与 Topic 混排，前两条同一规则，自动提示不再有 margin 拦截；Cue δ 退出设置；cue 默认值 τ 0.66／权重 0.78；一个 Topic 只出一次**（5.1.20 起）：手动 recall 与自动提示从同一个顺位里取——Fact 与 Topic 一起排名，此前两族分开排、只出最高分更高的一族。1 选是全场最高分且过 τ；2 选是顺位上下一条过 τ、且和 1 选不在同一个 Topic 的候选，种类不限（Topic 命中带全部成员 Fact），同 Topic 的跳过，没有就不出，不补低分。自动提示：第二名贴近 1 选不再挡掉整条提示（`ambiguous-margin` 取消——5.1.0 起它把 Cue δ 当成“第一名至少领先第二名多少”，与设计不符），`cueMaxHits` 默认 2（写了 1 的 overlay 仍只出 1 条）。手动 recall：第 2 条也要过 Recall τ（此前只判 1 选），最早／最晚两条仍只看 0.04 分数带、不要求过 τ。**一个 Topic 只出一次**：最早／最晚条若与已展示的命中同属一个 Topic 就并进那条——Topic 行还有别的成员 Fact 时取代那个 Fact 命中，否则不展示；合并掉的位不补，没有占位行。**Cue δ 不再是设置项**：面板没有滑条，设置接口拒绝它，旧 overlay 里存的 `calibration.delta` 原样保留、不读不写。**包默认值改为 Cue τ 0.66、Cue 权重 0.78**（维护者本人在面板上用的两个值；此前 0.68、0.8）。安装器只动仍等于旧默认值的值：`calibration.tau` 仍是 0.64、0.68 或 0.70 时改到 0.66，`cueHybridWeight` 写成 0.78，`calibration.delta` 不再写。不改存储格式与生成 prompt，不需要 rebuild。维护者本机已于 2026-12-03 15:01 冷装上这一构建，离线核对 37 项与模型检查通过，15:05 启动后验收通过（插件加载、无崩溃、安装目录与包逐文件一致）。
- **退役机制的代码离开包，每轮的规则／习惯注入保留**（5.1.21 起）：线头工具（`continuity`）与标签系统、A/B/C/K 回忆与它的工具（`recall`、`recall_exact`、`memory_repair`、`concept_trial`、`concept_propose`）、B+C 回忆、刻面、抽取预处理、4.13 机械摘要、历史图、学习／训练实验——共 87 个模块和 3 个模板，在出厂预设下本来就执行不到（线头工具要 `legacyAbcK: true` 才注册，出厂预设是 `false`，5.0.0 起就建不出一个线头）。每轮注入（`rules.md`／`habits.md` 的摘要与全文、关键词选中的技能正文、分叉提醒、规矩体积守卫）改名为 `injectContext`，开关 `threads.inject` → `injection.enabled`（默认开）；它在会话记录里的节名 `continuity:threads` 是已落盘的格式名，原样保留。**公开接口有变化**：`exports` 从 84 个子路径减到 46 个，删掉的 38 个随模块走（其中有 5.1.10 恢复过的 `./memory/pre-turn`）；自己写过脚本去 `import` 它们的要改，要保留只能停留在 5.1.20。记忆主链的代码没变：不改存储格式与生成 prompt，不需要 rebuild，不动 overlay 里的任何值。旧机制留下的文件（`probe*.json`、`projection-state.json`、`history-map-probe.json`、`tags.json`、`threads.json` 等）不再读也不再写，只归档、不删除（安装指南第八节末尾）。维护者本机已于 2026-12-07 14:43 冷装上这一构建，离线核对 41 项与模型检查通过，14:51 启动后验收通过（插件加载、无崩溃、安装目录与包逐文件一致、overlay 一个值没动）。
- **修复 5.1.21 的压缩缺陷：继承式摘要一执行就抛 `header is not defined`，压缩从不成功**（5.1.22 起）：5.1.21 删除 4.13 机械摘要那一段时，把 `summarize()` 里读来源头的那一行（`const header = this.headers.get(agent);`）一并删掉了，下面三处使用还在。最后要靠继承式摘要的压缩——citation 折关着（随包 overlay 的默认值）、这个会话不在它的名单里、这一段里没有它用得上的东西、或者折自己失败后交回——从此每次都抛错，什么都没被压缩，会话一直涨到 provider 拒绝请求；citation 折开着并且每次都成功的会话不受影响。这一行加回去了，源码只改这一处（`src/engine.mjs`）。没有丢内容：失败的压缩只写下开始标记和一个带错误的结束标记，不替换任何内容，升级后的下一次压缩照常进行；不改存储格式与生成 prompt，不需要 rebuild，不需要清理，不动 overlay 里的任何值。升级后日志或面板里仍有 `header is not defined`，说明加载的还是 5.1.21。维护者本机已于 2026-12-08 20:48 冷装上这一构建，离线核对与启动验收都通过，overlay 的值零变化。
- **适配 DSH 0.3.0-rc.3**（5.1.23 起）：DSH peer 范围改为 `>=0.3.0-rc.3 <0.4.0`；面板工具目录改用 `ToolsService.getAll(scope)`；PTC 包改为 `@deepseek-ai/dsh-tool-registry-ptc`，native registry 仍由 `dsh-base` 提供；压缩继续继承 Host 的 answered route → request header → agent options 路由和初始 system 保护。不改记忆生成、存储、排名、overlay 或 v31 prompt，不需要 rebuild 或配置迁移。

## 最容易误会的地方

1. “装好了”不等于“记忆可用”：还要启用 overlay，并等首次压缩折或完成重建。
2. `memory_recall` 的 query 要用完整原句，不要拆成孤立关键词。
3. 展示最多 4 条、不足 4 条是正常结果，不是漏召回。
4. 旧原文里出现旧工具名（`recall`、`memory_repair`、A/B/C/K）是历史记录，不代表旧机制仍在运行；5.1.21 起这些旧工具的代码已离开包，真实工具列表里不会再有它们。

旧版（4.x／5.0.x 时代）的指南与发布记录已移到 [docs/history/](docs/history/)，不再是安装步骤。
