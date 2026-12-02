# DSH Continuity 5.1.18 正式包验证报告

验证对象：`@theseus-whale/dsh-continuity@5.1.18`

正式 tarball：`theseus-whale-dsh-continuity-5.1.18.tgz`

本版只有一项变化：**`session_log` 的 `grep` 输出更安静**——同一个模型步骤里的命中合并成一处、每处一行；只搜对话，运行环境快照、规则／记忆提示这类注入内容、系统提示和它自己以前的 grep 调用都不搜；时间改为短的本地时间，头行不再带完整 session id；新增 `order="newest"`（从新到旧）、`afterSeq`／`beforeSeq`（限定 seq 范围）和 `roles`（只搜某几类）；没显示全时末行写明剩下的怎么取。只改 `grep` 的输出：`index`／`get`／`stats` 不变，不动 overlay 里的任何值；检索、排序、展示、Fact／Topic 生成、存储格式、v31 prompt 都没有变化，不需要 rebuild。上一版 5.1.17 的四项变化（`session_log` 回到预设、记忆提示去重只看上下文、规则提示取消时间窗并把默认 τ 提到 0.66、新增 `memory_settings`，以及漏折与 `resume` 两个修复）原样保留，见第三节后半部分。

上一版（5.1.17）有四项变化，本版未改动：**`session_log` 回到 Continuity 预设**（5.0.0–5.1.16 的出厂预设里没有它，所以工具汇总页也没有这一行）；**记忆提示的去重不再看时间，只看上下文，并且按命中的种类认人**——Fact 命中只和“以 Fact 命中展示过同一条 Fact”的提示算同一条，Topic 命中只和“以 Topic 命中展示过同一个 Topic”的提示算同一条；**规则提示（Rule Cue）的 30 分钟重复窗一并取消**，默认 τ 从 0.56 提到 0.66；**新增 `memory_settings`**，让会话自己查看插件开关、管理自己的白名单成员，不必去读配置文件；另外修复了一份 bug 报告里的两个问题：重建完成后的第一次压实不再丢折，`resume` 不再把已完成的任务重跑成 `failed`，并新增 `catchup` 补折。检索、排序、展示、Fact／Topic 生成、存储格式、v31 prompt 都没有变化，不需要 rebuild。

对群友而言，上一版是 5.0.10，5.1.x 是记忆主体的一次换代：**从 5.0.x 升级并继续使用记忆必须做一次全量 rebuild**（逐块单行摘要 → Topic + Fact + 原始轮引用）。报告严格区分离线结构验收、真实 Host 测试与现场日志的只读统计；本机之外的实际效果由群友自行验证。

## 一、包完整性

| 项目 | 实际结果 |
|---|---|
| tarball 字节数 | 560212 |
| tarball SHA-256 | `8441bc11cbcd3714f7645b3562171ecab2e9d757e40adcae3f1db8e22dba85d0` |
| npm pack 文件数 | 214 |
| manifest 内容记录 | 213 条，另含 `MANIFEST-v5.json` 自身 |
| unpacked size | 1880579 bytes |
| Node CLI | 未暴露，包内无 `bin/` |
| 包内指南 | `guides/` 下 4 份（安装与升级、运行与工具自查、Memory-Rebuild 值守、本报告） |
| 敏感信息与私有数据扫描 | PASS（本机用户名、本机路径、个人姓名／邮箱、token、API key 字面量均无命中） |
| `test/`、`node_modules`、`.test-temp`、`*.tgz`、`.bak` | 均未打入 tarball |

逐文件路径、字节数和 SHA-256 与解包副本一致（`verify-5.1.18/package`，0 mismatch）。5.1.0 至 5.1.17 的既有 tarball 与报告保持独立，未被改写。本版没有新增或删除文件，文件数与 5.1.17 相同；改动在 `src/session-log.mjs`、`src/session-log-tool.mjs`、测试（不随包）与文档。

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
| 5.1.17 | **`session_log` 回到预设**（按字面关键词检索会话原文；5.0.0–5.1.16 只在 `legacyAbcK: true` 时注册）；**记忆提示去重只看上下文、身份按命中种类**（Fact 对 Fact、Topic 对 Topic），没有时间窗；**规则提示的 30 分钟重复窗取消，τ 默认 0.56 → 0.66**；**新增 `memory_settings`**（查看开关、管理本 session 的白名单成员）；**修复重建后第一次压实丢折、`resume` 重跑已完成任务**，新增 `memory_rebuild` 的 `catchup` |
| 5.1.18 | **`session_log` 的 `grep` 输出更安静**：同一模型步骤里的命中合并成一处、每处一行；只搜对话，注入内容、系统提示和它自己以前的 grep 调用都不搜；短的本地时间，头行不带 session id；新增 `order="newest"`、`afterSeq`／`beforeSeq`、`roles`；截断时末行写明怎么取剩下的 |

## 三、本版变化及其依据

**本版：`session_log` 的 `grep` 输出更安静。** 5.1.17 把 `session_log` 放回预设后的第一次真机使用（维护者主会话，2026-12-02 22:12，`grep` 带 `context: 1, limit: 10`，查的是用户很多轮之前贴过的一个编号）得到的结论是“能用，但输出太杂”：25 个匹配、显示 10 个，每个带一行 `before`、一行 `after`，而邻行大多是内部事件（`session-log-deepseek/delivery-accepted`、`job/registered`、步骤标记）或被下一行重复的工具调用；模型在推理里说了一遍这个词、接着写进命令里，就连出两行；头行带完整 session id，每行是毫秒级 UTC 时间；显示的 10 行是最早的 10 个，最新的一批被截掉，末行只能要求把词写得更具体。`grep` 的代码自工具写成以来没有改过——5.1.17 只是注册了它、重写了 help。

本版的改动（只改输出）：

- **一处一行。** 同一个模型步骤里的命中——助手消息、它发出的工具调用和这些调用的结果——合成一处、一行：`seq=77915,77916 [assistant→tool-call] 11-04 14:29: …`；超过三个 seq 时写成区间 `seq=20…24 (5 hits)`。用户消息、折叠摘要这类没有步骤号的事件单独成行。事后在那一轮结束后的日志窗口上回放（窗口因此多含两处后来的提及）：旧代码报 27 个匹配，新代码读作 21 个命中、16 处。5.1.18 装上后的第一次真机调用（2026-12-02 23:20，模型自己选了 `limit: 8`、没传 `context`）返回 22 个命中、17 处，共 10 行、约 2.1k 字符，末行给出 `afterSeq=80074`。两次真机调用（5.1.17 与 5.1.18）都用了 11.6 秒——读 115 MB 会话日志的时间，不是搜索本身。
- **只搜对话。** 搜的是：用户说的话、助手的回复与工具调用、工具结果。不搜：以 user 角色进来的注入内容（运行环境快照、时间、规则提示、记忆提示）、系统提示、内部事件，以及这个工具自己以前的 grep 调用（调用、参数和结果）——否则每次搜索都会搜到上一次搜索的参数。折叠摘要（`gist`）和 developer 消息只在 `roles=gist`／`roles=developer` 时才搜。
- **短本地时间，头行不带 session id。** `MM-DD HH:MM`，宿主本地时间（只有命中跨年时才带年份）：`session_log grep · query="…" · 21 hits in 16 places · times are local`。
- **从新到旧与翻页。** `order="newest"` 最新的在前；`afterSeq`／`beforeSeq` 限定 seq 范围。列表被截断时末行写明怎么取剩下的：`[showing 10 places, oldest first; 6 newer places not shown: raise limit (max 100), order=newest, or afterSeq=137177]`。`roles` 或 seq 范围把命中全挡掉时，会说明原因，而不是只给一句 `no matches`。
- **`roles`。** 逗号分隔，取 `user, assistant, tool-call, tool, gist, developer` 的子集，默认前四类。未知的名字、错误的 `order`、非整数的边界都会被拒绝，并写明合法的取值。
- **`context`** 现在只附对话事件，跳过内部事件；默认仍是 0，help 里要求先用 0 看位置、再用 `get` 读完整事件。

同一个窗口上的输出大小（只读回放：把那次调用的参数原样喂给新旧两版的 `grepRange`）：同样的参数（`context: 1, limit: 10`）前后都是 32 行——`context: 1` 本来就是每处附两行——但邻行现在是对话，不再是投递回执和任务登记；默认参数（`context` 0）是 16 处、共 17 行、约 4.0k 字符；`order: "newest", limit: 5` 是 7 行、约 1.4k 字符，末行给 `beforeSeq=137187` 用来往回翻；`roles=user` 只剩一条命中——用户自己的那句话。

不动 overlay 里的任何值，没有迁移，不需要 rebuild。工具清点不变：源码里 19 个工具定义，预设注册 13 个。

### 5.1.17 的四项变化（本版未改动，照录）

**1. `session_log` 回到预设。** 面板的“工具汇总”只列出实际观测到的 Continuity 工具 schema，没有注册的工具不会出现。`session_log` 一直在包里，但 5.0.0 的发布提交（2026-11-18）把它的注册放到了 `legacyAbcK === true` 之后，而随包的预设补丁写的是 `legacyAbcK: false`；从那次提交到 v5.1.16，这道门一直在源码里。结果是从 5.0.0 到 5.1.16 的每个版本里，Continuity 预设都没有关键词检索：`read_seq_range` 按 seq 读、`memory_recall` 是语义检索，宿主自带的文件 grep 搜的是磁盘文件，而会话记录在磁盘上是 zstd 压缩帧。维护者主会话的日志里，最后一次 `session_log` 调用停在 2026-11-18 04:16（seq 99715），此后再没有。

5.1.17 去掉这道门，`session_log` 无条件注册，help 重写：它搜的是会话原文本身，不替代 `memory_recall`，适合已经知道准确说法（人名、文件名、报错、某个词）时要看它在本会话里出现在哪里；`grep` 的 `query` 是至少 2 个字符的字面文本（不分大小写、不是正则），逐个事件搜索用户、助手、工具调用与结果，跳过系统提示，返回 seq、角色、时间和前后片段；`context` 0–10 附前后事件的一行预览；`get` 按 seq 读、`index` 列折叠、`stats` 看上下文占比；`session` 默认当前会话。recall 与 cue 的页脚、`memory_recall` 的 help 都指向它。

5.1.17 时的已知限制：`grep` 按时间先后列出匹配，默认 20 条、最多 100 条；一个词出现很多次时，最新的一批可能被截掉。**5.1.18 起已解决**（见本节开头）。

工具清点：源码里共 19 个工具定义。预设现在注册 13 个——`session_log`、`session_asset`、`child_asset`、`ptc_handoff`、`read_seq_range`、`read_raw_chunk`、`memory_recall`、`memory_related`、`memory_rebuild`、`memory_correction`、`memory_forget`、`memory_restore`、`memory_settings`。其余 6 个（`continuity`、`recall`、`recall_exact`、`memory_repair`、`concept_trial`、`concept_propose`）是 5.0.0 起刻意不再注册的旧工具，模块留在源码里，不进预设，所以也不进工具汇总页。

**2. 记忆提示去重只看上下文，身份按命中的种类。** 5.1.16 及以前有两层机制叠在一起：每个真实用户轮次开头，pre-step 先把上一轮的提示从会话表面撤掉；随后决策日志对 30 分钟内注入过的同一条记忆一律记 `recent-duplicate`，不再注入。两层都是按时间或按轮次处理，没有一层看提示是否还在上下文里。维护者主会话的日志（只读统计）：会话记录里有 196 条 `memory-cue` 事件和 197 条 `memory-cue-retired` 事件，几乎每条提示都被撤过一次，存活时间就是到下一个用户轮次——例如 seq 136763 注入、64 秒后 seq 136774 撤掉，seq 136735 注入、137 秒后撤掉；2026-11-27 至 2026-12-02 的决策日志有 249 条决策，其中 3 条被 `recent-duplicate` 拦下（2 条仅因时间窗）。维护者的意见是：用时间来限制这件事没有道理——提示刚过一次折叠，这条记忆就既不在上下文里也不允许回来。

5.1.17 的规则：

- 上一轮的提示留在会话表面。每个真实用户轮次，决策都会拿到仍在表面上的提示（`visibleCueTexts`），每条 decision 记录它展示了什么（`presented`）。
- **身份按命中的种类算**（维护者对初稿的更正——初稿只按 Topic 比较）：Fact 命中只和“当时以 Fact 命中展示了同一条 Fact”的提示算同一条记忆；Topic 命中只和“当时以 Topic 命中展示了同一个 Topic”的提示算同一条记忆。两者是或的关系：Fact–Fact 相同，或 Topic–Topic 相同。
- 两种命中互不顶替：Topic 提示里列出的成员 Facts 不算“展示过这些 Fact 命中”，Fact 提示里带出的父 Topic 也不算“展示过这个 Topic 命中”。Topic 提示之后，命中其成员 Fact 仍是一条新提示；Fact 提示之后，命中其父 Topic 仍是新提示。
- 最佳命中已在上下文里时，提示原地保留、本轮不注入：decision 带 `keptInContext: true`，原因只有 `already-in-context`，`wouldInject` 与 `injected` 都是 false。
- 最佳命中换成同类里的另一条记忆，或者没有候选过 Cue τ／δ，旧提示才被撤掉。保留只在 live 投递被允许时发生；关掉 `boundaries.allowLiveInjection` 后下一轮照旧撤掉。
- 提示只要离开了上下文——被折叠，或被别的记忆替换——下一轮就可以再注入，不管隔了多久。`recent-duplicate`、`recentCitationUnitIds` 与 `autoRecall.historyWindowMs` 都不再存在。
- 没有 citation state 的会话走的旧版回退检索同理：只对仍在上下文里的指针不重复；最佳命中已在上下文里时原提示保留（`withheldTop`），不让次优记忆顶替，否则两条提示会逐轮互换。

**规则提示同样取消时间窗，τ 默认 0.56 → 0.66。** 规则提示是另一条链：提示只活一轮，下一个真实用户轮次先撤掉上一条。5.1.16 及以前，某条规则只要在 30 分钟内展示过就会被压住（`ruleCue.historyWindowMs`）；按同样的道理，这一层也是按时间处理而没有看上下文。本版把它一并取消：规则只看它是否适用于本轮，上一轮展示过的规则，下一轮只要仍在带宽内就再次展示；`ruleCue.historyWindowMs` 被接受并忽略。

去掉窗口后出手的规则会变多，所以默认门槛随之提高。维护者本机的规则提示日志回放（240 轮、δ 0.02，只读统计）：

| τ | 有窗（5.1.16 行为）触发率／每轮条数 | 无窗（5.1.17）触发率／每轮条数 | 无窗时带 4 条以上的轮次 |
|---|---|---|---|
| 0.56 | 34.2%／0.63 | 66.7%／1.30 | 10.4% |
| 0.58 | 29.2%／0.55 | 60.4%／1.18 | 9.6% |
| 0.60 | 27.9%／0.50 | 58.3%／1.10 | 8.3% |
| 0.62 | 22.9%／0.40 | 52.1%／0.98 | 7.5% |
| 0.64 | 17.9%／0.31 | 44.6%／0.73 | 4.6% |
| **0.66** | 11.3%／0.15 | **30.4%／0.43** | **1.7%** |
| 0.68 | 5.0%／0.058 | 17.1%／0.21 | 0.4% |

时间窗当时压掉了 44 个轮次，这些轮次的最高分在 0.60–0.70 之间（中位数 0.665）；去掉窗口后，这些轮次的最高分在 τ 0.62 时有 39 个仍然过线，在 τ 0.66 时有 24 个。**默认值取 0.66**（维护者定）：没有了时间窗，一条规则会不会每轮都回来只取决于它与本轮的匹配分，所以门槛按匹配质量来定，而不是按有多少规则能留下来——挡掉一些规则没关系，重复的信息每轮都出现不行。0.66 时每轮 0.43 条，与带窗 τ 0.62 的每轮 0.40 条相当；无窗 0.62 是每轮 0.98 条，约为过去的两倍。安装器只在 overlay 里 `ruleCue.tau` 仍等于 0.56（5.1.16 及以前的默认值）或 0.62（维护者在 5.1.17 之前面板里用的值）时把它改成 0.66；没有这个键的 overlay 跟随默认值，面板里自己选的其他值保留。

**3. `memory_settings`：会话自己的开关视图。** 会话守卫（session guard）本来就拦着模型的文件工具，不让它碰 `~/.dsh/continuity` 下除本 session 目录以外的文件——这是刻意的，防的是一个会话去动另一个会话的 continuity 文件。但两份 overlay（`memory-resonance.json`、`unified-fold.json`）就在根目录下，于是 agent 没法读到自己这个 session 的记忆到底开没开；一位群友的 agent 在想确认开关时撞上的正是这条（“a session may not touch another session's continuity files”）。

5.1.17 给 Continuity 预设注册 `memory_settings`。它没有 session 参数，永远只描述和修改调用它的那个会话：

- `show`（只读）：记忆共振（是否启用、模式、本 session 能否 recall、memory 工具是否授权、白名单数量、是否允许 live、provider 与 model）、citation shadow（是否启用、cue 模式、本 session 是否 live、calibration、是否已有 citation state、七个阈值）、规则提示（模式、本 session 是否 live、τ、δ）、unified fold（本 session 是否允许、citation fold 是否允许）、两份 overlay 的状态与本 session 是否在名单里，以及现在能否 `enroll`／`release`（不能时给原因）。其他 session 只给数量，不返回 overlay 路径。
- `enroll`：等同于在面板上选一次 Continuity 预设——把本 session 加进两份 overlay 的 `sessionIds`，下一轮起生效。
- `release`：把本 session 从两份名单里移除；本 session 的记忆检索、自动提示和折写从下一轮起停止，其他 session 不受影响，再次 `enroll` 可恢复。

边界：总开关、阈值、注入边界（`allowLiveInjection`）和 live session 名单只读不改——它们管的是所有 session，面板路由出于同样的原因也碰不了后两项。`release` 在本 session 是任一名单里的最后一个时拒绝执行：记忆共振的空名单等于放行全部 session。某份 overlay 缺失、停用或写了 `autoEnroll: false` 时，`enroll` 不执行，这需要 Owner 手工编辑。

**4. 重建后第一次压实不再丢折；`resume` 不再重跑已完成的任务。** 一份 bug 报告（2026-12-02，附 job 文件、state 和三个压实标记）：一次重建 18:49 完成（264 折）；19:10 的一次压实（标记 seq 195453，范围 194867–195052，摘要格式正确）把摘要写进了会话，citation state 却没有多出这一折；19:49 的下一次压实又正常出了折。19:57 对已完成的任务调用 `memory_rebuild resume`，结果变成 `failed`，报 `citation staging missing for 9773df53-…`，进度停在 263/264。

- **丢折的原因。** 重建激活 state 时，`checkpoint` 取的是那次运行的会话末尾（这里是 195342）；而实时压实的折带的是自己的结束位置（195053）。`writeFoldProjection` 此前一律拒绝 checkpoint 低于 state 的折（“checkpoint cannot move backwards”），所以重建之后、尚未压实的尾部里的第一次压实被丢掉，只有一行不带 session 和折号的 warn；19:49 那次（checkpoint 195980）高于 195342，所以通过了。报告里的另外两个猜测不成立：LLM 调过了（citation 摘要就是压实摘要本身），provider 路由也是对的（`router`，标记上有记录）。
- **修复。** 折被接受：折保留自己的 checkpoint，state 的 checkpoint 停在写过的最高值（消费方看的是每折的 `availableCutoff`）。观察器对允许的会话看到的每一次压实都记进 `citation-shadow/fold-observations.jsonl`（`projected` 带条数、`skipped` 带原因、`error` 带消息），日志里带 session、折号和范围。新增 `memory_rebuild` 的 `catchup`：对 state 里缺的每一个 `compaction/summary` 标记，用标记里已存的摘要文本补写折，只用本地 embedding、不调 provider、不改已有折；没有范围或没有原文的标记只报告、不猜。
- **resume 失败的原因。** `resume` 接受了 `complete-with-review` 的任务并重新启动了它。续跑前的清点算 cacheKey 时没有带 forgotten 摘要，而实际执行带了；这个摘要（以及它从继承上下文里剔除的已遗忘 Topic）是两把钥匙之间唯一的差别，所以这份会话的 forgotten 记录一定在完成（18:49）到 resume（19:57）之间多了一条（重建之后的一次 `memory_forget`；数据包里没有该记录文件，这一点是从代码读出来的）。于是在清点里第一折可复用（263），到执行里却缺失，而续跑点之前的 staged fold 缺失是致命错误。
- **修复。** 对 `complete`／`complete-with-review` 的任务，`resume` 原样返回该状态（`resumed: false`）并提示用 `catchup`，不运行任何东西。清点和执行共用同一个 cacheKey 计算。续跑点之前缺失或过期的 staged fold 会像其他折一样重新生成，不再让整个任务失败；计数从最终写入的折重新统计。把旧行为临时放回去时，针对这份报告的两条回归测试确实失败；修复后通过。
- **报告里的“276 个压实事件对 265 折”。** 差额主要是没有范围或没有原文的 `compaction/summary` 标记，它们本来就不产生折计划；`catchup` 会把它们列为 `no-range`／`no-raw-text`。
- **顺手修的一处。** unified-fold 或 `citationShadow` 的 overlay 若把 provider 路由写成 `provider`（记忆共振 overlay 的写法），此前会被静默换成默认路由；5.1.17 把字符串 `provider` 按 `providerId` 读。

**顺手修正。** 自查表的主链图和工具表里，`memory_recall` 还写着“等权 hybrid”，而 5.1.12 起默认权重是 Recall 0.65／Cue 0.8；5.1.17 改为“加权 hybrid”。

## 四、源码与静态检查

| 检查 | 结果 |
|---|---|
| `npm run check` | PASS |
| `npm run check:citation` | PASS |
| `npm run check:turn-ping` | PASS |
| 全量 `npm test`（串行） | **280/280 PASS**，0 failed |
| citation 专项 | **241/241 PASS**，0 failed |
| 新增覆盖（5.1.18） | `grep` 的头行不带 session id、一处一行；同一模型步骤里的命中合并、长区间写成跨度；注入内容与内部事件不被搜索；`context` 的邻行只有对话；`order`、`afterSeq`／`beforeSeq` 的翻页提示，`roles` 过滤及其两种无命中提示，三个参数校验错误；一次搜索搜不到自己以前的 grep 调用（助手消息里的调用块、调用事件、结果都被跳过，而同一消息里的其他文字和 `get` 的结果仍可搜到）。5.1.17 的覆盖全部保留并通过：身份按命中种类、`keptInContext`、规则提示 τ 0.66、`memory_settings` 的边界、漏折与 `resume` 修复、`catchup` |
| 5.1.17 覆盖（保留） | 预设入口在 `legacyAbcK: false` 下注册 `session_log`，两份预设都注册 `memory_settings`；`grep` 是字面检索（`H.P` 不当正则）、不分大小写、跳过系统消息、按时间先后列出、少于 2 个字符被拒；**身份按命中种类**：同一条 Fact 被 Fact 提示拦下而不被 Topic 提示拦下，同一个 Topic 被 Topic 提示拦下而不被 Fact 提示拦下，同一 Topic 下的另一条 Fact 会替换提示；pre-step 保留同一条、撤掉不再过门槛的那条、换成别的记忆，live 不被允许时不保留；`recent-duplicate`／`recentCitationUnitIds`／`historyWindowMs` 不再出现在 cue、runtime、quiet、host、config 与规则提示里，规则提示的历史记录函数已从模块中删除；规则提示 τ 默认 0.66，overlay 里显式的值和 `ruleCue.historyWindowMs` 都按约定处理；`memory_settings` 的输出不含其他 session 的 id，`enroll`／`release` 只改本 session 且同时落在文件和运行中的对象上，最后一个 session 拒绝 `release`，第二次写入失败时回滚，`autoEnroll: false` 时不执行；checkpoint 低于 state 的折被写入且 state 的 checkpoint 不动；观察器记录 projected／skipped／failed 三类结果并在日志里带 id；对已完成任务的 `resume` 不运行（包括完成后遗忘过 Fact 的情况）；过期的 staged fold 被重新生成而不是报 `staging missing`；`catchup` 不调 provider 就补上漏掉的折并报告跳过的标记，同一 session 有任务在跑时拒绝；overlay 上字符串 `provider` 被当作路由读取 |

测试环境：真实 DSH Electron Node（Electron 44.7.0 / Node 24.21.0，ASAR 启用），在最终源码上重跑。

## 五、tarball 解包验收

仅从正式 tarball 解包副本加载，结果 PASS：

- 解包副本与工作副本逐文件一致；MANIFEST 213/213；无 `.bak`／`test/`／`node_modules`。
- `guides/` 下 4 份指南与发布到群友的版本内容一致（tarball 字节数与哈希以本报告所在分享包的 `SHA256SUMS.txt` 为准）。
- 面板七个控件（Recall τ、Cue τ、Cue δ、Recall hybrid 权重、Cue hybrid 权重、规则提示 τ、规则提示 δ）存在且没有改动，规则提示 τ 的默认值显示为 0.66；工具汇总页的 `session_log` 与 `memory_settings` 两行来自实际观测到的 schema。
- 从解包副本加载 `session_log` 工具，对回放窗口执行 `grep`（默认参数、`order=newest`、`roles=user`）：头行、合并行与翻页提示和工作副本的输出逐字相同。

机器结果：`theseus-whale-dsh-continuity-5.1.18.verification.json`、`PACKAGE-VERIFICATION-5.1.18.json`。现场日志的只读回放脚本与窗口数据在维护者工作区，不随包发布，窗口数据在验收后删除。

## 六、隔离安装

`install-5.1.18.ps1` 在独立目录以假 profile 与假 pnpm 执行，结果 PASS：`installedVersion = 5.1.18`，`unrelatedConfigPreserved = true`，安装目录的 213 个文件逐一核对。

本版没有新的迁移规则，不动 overlay 里的任何值。5.1.17 的那条规则保留：overlay 里 `ruleCue.tau` 仍等于 0.56 或 0.62 时改为 0.66；没有这个键的 overlay 不写入（跟随默认值），其他值保留。隔离测试跑了三遍：第一遍的 overlay 带 `ruleCue.tau = 0.56`，装后为 0.66，`mode` 与 `liveSessionIds` 不变；第二遍带 0.62，装后为 0.66；第三遍带 0.6，装后仍为 0.6。其余规则沿用：补上五个 hybrid 字段；`calibration.tau` 仅在仍等于 0.64 或 0.70 时改为 0.68，`calibration.delta` 仅在仍等于 0.02 时改为 0.03；不读也不写 `autoRecall`——隔离测试里 overlay 的 `autoRecall` 前后一致。

安装器保留 5.1.16 起的两项保护：依赖路径指向 `analysis/release-5.1.18/`，与上一版不同，迫使 pnpm 重新解析；装完后从 tgz 里直接读出 `MANIFEST-v5.json`，比对安装目录的 MANIFEST 哈希并逐文件核对全部条目，不一致就抛错回滚。

隔离测试含一个反向用例：假 profile 里预先放旧构建、pnpm 为空操作时，安装器必须拒绝并回滚，overlay 里的 `ruleCue.tau` 也保持原值。结果 PASS。

## 七、真实环境边界

- **5.1.18 已于 2026-12-02 23:03 安装到维护者本机并通过验收。** 启动验收（23:04）：进程晚于安装完成时间启动，插件 23:04:10 加载，主会话 23:04:17 重开，没有新的崩溃日志，配置、citation state 与 app.asar 的哈希与安装前一致。第一轮（23:19–23:20）：`session_log grep` 返回新头行——22 个命中、17 处、共 10 行、约 2.1k 字符；同一轮里 **`keptInContext` 路径第一次在真机出现**：上一轮注入的 Topic 提示仍在上下文里，本轮最佳命中是同一个 Topic，提示原样保留、没有重注；规则提示 τ 0.66，最高分 0.625 未过线、没有注入。装到本机的是修正文档前的构建：代码与本包逐字节相同，只有 `RELEASE-NOTES.md` 与本报告的措辞不同（本包把 5.1.17 那次调用的匹配数由 27 更正为 25）。尚未在真机上遇到触发条件的只剩 `fold-observations.jsonl`（重建完成后的第一次压实）。
- **漏折修复只在合成数据上验证**：报告者的 state 没有被改动，`catchup` 也没有在那份会话上执行过。装上 5.1.17 或 5.1.18 后，对该会话调用一次 `memory_rebuild({ action: "catchup" })` 即可补上缺的折——它不调 provider。
- **未执行真实 rebuild、probe、forget、correction、restore 或 resume**；开发测试全部在隔离合成 home 中运行。
- 已知问题：DSH 0.2.2-rc.5 桌面壳在本机偶发启动期 `fetch failed / ECONNRESET` 崩溃，重启即可；与 Continuity 无关。
- 未执行 `npm publish`、git commit 或 git push。

## 八、分享包

分享 zip 只包含正式 tarball、三份指南、本报告和 `SHA256SUMS.txt`，不包含真实记忆、forgotten 文件、测试临时目录、node_modules、日志或临时监听配置。
