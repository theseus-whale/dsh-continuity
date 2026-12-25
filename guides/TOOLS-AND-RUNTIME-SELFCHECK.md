# DSH Continuity 5.1.25 运行与工具自查表

这份表用于回答：**当前加载的是不是 5.1.25 的 Topic／Fact 记忆主链，工具和自动记忆是否符合预期？**

判据优先级：真实加载版本与工具 schema > 当前运行返回 > 包内源码或历史原文。旧文件、旧摘要和旧会话内容可以保留，不代表旧机制仍在运行。

## 一、当前主链

```text
Host 完成压缩折
→ 从该折原始自然轮生成 Facts
→ 分配并更新 Topics
→ 本地 BGE 分别生成 Fact / Topic 向量
→ memory_recall 按 cosine 与 BM25 加权 hybrid 寻找 Topic / Fact（query 保留完整原句）
→ memory_related 查找相关原始自然轮邻居
→ read_seq_range 回读确切原文
```

`citation-shadow/v2` 是当前存储格式。Topic 不是旧 fullseed 摘要块，Fact 也不是原文本身；两者都只是带引用的定位层。

主链里的向量来自本地小模型 `Xenova/bge-small-zh-v1.5`：**包里不带，插件也不会自己下载，每台机器在启用记忆前下载一次四个文件并核对哈希**（安装指南 3.5）。没有它，这张图从“本地 BGE 生成向量”那一步起就走不通——插件照常加载、工具都在，recall／cue／rebuild 在第一次算向量时报以 `memory embedder:` 开头的错误（5.1.19 起文档写明）。

选择 Continuity 预设时，Host 会自动把当前 sessionId 加入 `memory-resonance.json` 和 `unified-fold.json` 的 `sessionIds`，并同步运行中的 allowlist。它是当前会话的启用授权，不是跨会话共享记忆；无需额外确认或手动编辑。只有两份 overlay 都已 `enabled: true` 才生效，空白名单可在首次选择时自动补上。

---

## 二、当前工具应该是什么

| 工具 | 5.1.25 的正确用途 | 关键参数与边界 |
|---|---|---|
| `memory_recall` | 主动按 cosine＋BM25 加权 hybrid 寻找 Topic／Fact | `query` 必填且保留完整原句，不拆成孤立关键词；citation 模式不支持 legacy `cursor`；`beforeSeq` 可限制历史边界；最多 4 条；结果是线索，必须回读原文 |
| `memory_related` | 从已知 `turnId`／`seq` 出发，查找前后相关原始自然轮 | citation 用 `before`／`after`，默认各 5，范围 0–20，不能同时为 0；不是 Topic 邻居列表 |
| `memory_rebuild` | 对当前 session 做一次显式全量格式重建，或查询／恢复旧 job，或只读 probe 单折 | `action = probe / start / status / cancel / resume / catchup`；不是例行维护，不逐折由调用方写摘要；`probe` 只读不写、走生产 `maxAttempts`（默认 3），内部超时默认 600000ms（overlay `citationShadow.probeTimeoutMs`），工具上限 900000ms，超时/外部取消会中止底层模型流并返回 `aborted: true`（外部取消 `timeout: false`）；rebuild 活跃时 probe 返回 `code: "rebuild-in-progress"`，并发 probe 返回 `code: "probe-in-progress"`（两者 `writes: 0`、不发 LLM）；`start`／`resume` 在已有活跃 job 时直接返回原 job 不重复读快照；`resume` 对已完成任务只返回状态、不重跑，复用匹配 staged 前缀且不覆盖旧 attempts，带 `originModel`／`mixedProviders`／`lastResumedWith`；`catchup` 用压实事件里已存的摘要补折，不调 provider |
| `memory_correction` | 只修正一条仍然有效的 Fact，不负责删除或遗忘 | `unitId`（完整 bu-*）、完整替换 `text`、证据 `turnIds` 必填；保留 unitId 与 Topic 归属并重算向量；不想记起改用 `memory_forget`，已遗忘内容用 `memory_restore` |
| `memory_forget` | 软遗忘一条 Fact，或一个 Topic 及其全部成员 Facts | `targetType=fact` 只传完整 `unitId`，`targetType=topic` 只传完整 `topicKey`；`expectedFoldId` 可选作身份核验；保留原文，不是隐私擦除；rebuild 后由 Host 映射等价项再恢复遗忘标记 |
| `memory_restore` | 两阶段恢复软遗忘内容 | `action=search` 只传 `query`，返回最高分一条；确认后 `action=restore` 只传 `forgottenId`；恢复 Fact 会同时恢复父 Topic；不需要 rebuild |
| `read_seq_range` | 按闭区间读取当前 session 原始事件正文 | `fromSeq`、`toSeq`；最多 4096 UTF-8 字节，截断时缩小范围 |
| `read_raw_chunk` | 读取 legacy fullseed active chunk 的字节分段 | `chunkId`、`byteOffset`、`maxBytes`；不是 citation Topic／Fact 的主要回读方式 |
| `memory_settings` | 查看本 session 的插件开关、阈值与白名单成员；`enroll`／`release` 管理本 session 自己的名单项（5.1.17 起） | 只读：`action=show`。没有 session 参数，永远只描述和修改调用它的会话；总开关、阈值、`allowLiveInjection` 与 live session 名单只读不改；本 session 是名单里最后一个时 `release` 被拒绝；overlay 缺失、停用或 `autoEnroll: false` 时 `enroll` 不执行 |
| `session_log` | 按字面关键词检索当前会话原文（5.1.17 起回到预设；5.0.0–5.1.16 的预设里没有它，所以那时工具汇总页也没有这一行；5.1.18 起 `grep` 的输出更安静） | `action="grep"`：`query` 至少 2 个字符、不分大小写、不是正则；只检索当前会话原文里的对话——用户说的话、助手的回复与工具调用、工具结果；运行环境快照、规则提示、记忆提示这类注入内容不搜，系统提示不搜，它自己以前做过的 grep 调用也不搜（否则每次搜索都会搜到上一次搜索的参数）。同一个模型步骤里的命中合并成一处、每处一行，带 seq、角色、本地时间和片段；默认按时间先后给最早的 20 处（最多 100 处），要看最近的用 `order="newest"`，`afterSeq`／`beforeSeq` 限定 seq 范围，`roles` 只搜某几类（`user`、`assistant`、`tool-call`、`tool`，另有可选的 `gist`、`developer`）；没显示全时末行写明剩下的怎么取。`context` 0–10 附每处前后各 N 条对话的一行预览；另有 `index`（折叠记录）、`get`（按 seq 读事件）、`stats`（上下文占比）。它搜的是会话原文，不是 Topic／Fact 记忆主链，不替代 `memory_recall` |

这些工具在 Continuity preset 中各出现一次即可；DSH 自带的 Bash、文件、目标等工具正常存在，不以工具总数判断安装是否干净。每个工具都支持 `action="help"`，返回与源码同处的中文说明；验收以它为准。

### 已离开包的旧工具（5.1.21 起）

```text
recall
recall_exact
memory_repair
concept_propose
concept_trial
continuity（旧 save / load / tag 工具）
```

5.1.20 及以前的源码目录还留着这些模块，但出厂预设从不注册它们；5.1.21 起模块也离开了包（要保留它们只能停留在 5.1.20）。若真实 schema 出现这些工具，应检查其他插件、旧 bundle 或实验 preset，不要直接删除记忆数据。

`memory_search` **不是 Continuity 5.1.25 提供的工具**。如果模型总用它绕过 `memory_recall`，先查明其独立插件来源；备份后停用对应测试插件并冷启动，避免验收被另一条检索链污染。

---

## 三、Recall 与 Cue：相同检索，不同门槛与展示

### memory_recall

- 由🐋主动调用，用于“我要找哪段历史”。
- 当前 citation state 可用时走 citation-only；错误显式返回，不静默退回 legacy。
- 排序默认是 cosine 与 BM25 hybrid（Recall `hybridWeight = 0.65`），Fact 的词项证据包含其所属 Topic（`topicWeight = 0.35`）；query 保留完整原句比拆成关键词更有效。
- 5.1.20 起 Fact 与 Topic 在同一个顺位里排名（此前两族分开排，只出最高分更高的一族）。Recall τ 判定前两条：1 选是全场最高分且过 τ，2 选是顺位上下一条过 τ、且和 1 选不在同一个 Topic 的候选（种类不限；同 Topic 的跳过，没有就不出，不补低分）；再从 `[best − 0.04, best]` 分数带补最早与最晚各 1 条（带宽只管这两条，Fact 与 Topic 一起看，不要求过 τ）；身份重复只显示一次，不用较弱候选补满。**一个 Topic 只出现一次**（5.1.20 起）：分数带里的最早／最晚条若与已展示的命中同属一个 Topic，就并进那条——Topic 行还有别的成员 Fact 时取代那个 Fact 命中，否则不展示；合并掉的位不补，同一结果里没有重复的 Topic 或 Fact。
- 候选池上限 48，最多 4 个展示命中；不足 4 个是正常结果。Fact 命中各自带原文 seq／turn 引用，须回读原文核对；一个 Topic 只出现一次（5.1.20 起：分数带里与已展示命中同 Topic 的条并入那条，不再重复写）。默认不附候选排名（5.1.15 起），调阈值时用 `memory_recall({ query, showMatches: true })` 查看排名与分数。
- Topic 命中给 Topic 与其成员 Facts；长 Topic 可给 `topic-bundle/v2` 路径。Fact 命中给所属 Topic 与该 Fact，并带 `TopicKey` 与该 Fact 自己的原文引用。

### memory_cue（自动记忆提示）

它不是需要🐋主动调用的工具，而是 Host 在真实用户输入时自动评估的 pre-step 路径。

实际 live 注入必须同时满足：

```text
citationShadow.enabled
+ cueEnabled
+ cueMode = live
+ 当前 session 在 liveSessionIds
+ boundaries.allowLiveInjection = true
+ calibration.status = ready
+ Cue τ 通过（5.1.20 起不再看 δ，面板上也没有这个滑条；5.1.19 及以前还要 δ）
+ 该记忆的提示此刻不在上下文里（5.1.17 起；不再有 30 分钟时间窗）
```

默认 `record-only` 只记录 decision，不应自动注入。日志中：

- `wouldInject`：质量与校准决策认为可以注入；
- `injected`：hook 实际追加了消息；
- `injectionMode`：本次是 live 还是 record-only。

有 decision 日志不等于已注入；hook 返回消息也不等于已经独立证明下游 provider 请求包含它。

**5.1.13 起展示与门槛分开**：Cue 不再像手动 Recall 那样连带带内最早／最晚。**5.1.20 起** Fact 与 Topic 在同一个顺位里排名，前两条与手动 Recall 同规则：1 选是全场最高分且过 Cue τ，2 选是顺位上下一条过 Cue τ、且和 1 选不在同一个 Topic 的候选（种类不限，同 Topic 的跳过，低于 Cue τ 不补）。默认（`cueMaxHits` 不写或为 2）出两条，`cueMaxHits = 1` 只出 1 条；一条 Fact 命中加一条 Topic 命中是正常结果。第二名贴近 1 选不再挡掉整条提示。Cue δ 自 5.1.20 起不再是设置项：不参与判定，面板没有滑条，旧 overlay 里存的 `calibration.delta` 原样保留。包默认值自 5.1.20 起为 Cue τ 0.66、Cue 权重 0.78（维护者本人在面板上用的两个值；此前 0.68、0.8），安装器把仍是旧默认值的 `calibration.tau` 改到 0.66，面板上自己选的值保留。日志里 `cueMaxHits` 与 `presentationHits` 两个字段照旧，自查时看 `presentationHits` 是 1 还是 2、`presented` 里每一条的 `kind`。此前 12-01 18:19 的一次 live 注入带了两个 Topic Match，第二个只是“最高分前 2 条”规则带进来的——这是本次拆开的原因。

**5.1.17 起提示留在上下文里，没有时间窗。**上一轮的提示是一条 user 角色的 memory-cue 消息，留在会话表面。每个真实用户轮次，决策都会拿到仍在表面上的提示（`visibleCueTexts`），并按**命中的种类**认人：Fact 命中只和“当时以 Fact 命中展示了同一条 Fact”的提示算同一条记忆，Topic 命中只和“当时以 Topic 命中展示了同一个 Topic”的提示算同一条记忆；两者是或的关系（Fact–Fact 相同，或 Topic–Topic 相同）。Topic 提示里列出的成员 Facts 不算“展示过这些 Fact 命中”，Fact 提示里带出的父 Topic 也不算“展示过这个 Topic 命中”：Topic 提示之后，命中其成员 Fact 仍是一条新提示；Fact 提示之后，命中其父 Topic 仍是新提示。每条 decision 记录它展示了什么（`presented`）。最佳命中已在上下文里时，这条提示原地保留、本轮不注入新内容——decision 里 `keptInContext: true`，原因只有 `already-in-context`，`wouldInject` 与 `injected` 都是 false；最佳命中换成同类里的另一条记忆，或者没有候选过 Cue τ，旧提示才被撤掉。只有在 live 投递被允许时才会保留；把 `boundaries.allowLiveInjection` 关掉后，下一轮照旧撤掉。

5.1.16 及以前相反：每轮开头先把上一轮的提示撤掉，决策日志再对 30 分钟内注入过的同一条记忆一律记 `recent-duplicate`。提示刚过一次折叠，这条记忆就既不在上下文里，也不允许回来，要等窗口过期。现在提示只要离开了上下文（被折叠，或被别的记忆替换），下一轮就可以再注入，不管隔了多久。没有 citation state 的会话走的旧版回退检索同理：只对仍在上下文里的指针不重复；最佳命中已在上下文里时原提示保留，不让次优记忆顶替（否则两条提示会逐轮互换）。

规则提示（Rule Cue）是另一条链，5.1.17 起同样没有时间窗：它的提示只活一轮，下一个真实用户轮次先撤掉上一条；此前某条规则只要在 30 分钟内展示过就会被压住（`ruleCue.historyWindowMs`），现在这个键被忽略，规则只看它是否适用于本轮——上一轮展示过的规则，下一轮只要仍在带宽内就再次展示。没有了时间窗，能拦住一条规则每轮都回来的只剩它与本轮的匹配分，所以 τ 默认值从 0.56 提到 0.66（维护者本机 240 轮回放：无窗时 τ 0.56 有 67% 的轮次触发、每轮 1.30 条，0.62 为 52%、0.98 条，0.66 为 30%、0.43 条——与带窗 τ 0.62 的每轮 0.40 条相当；带窗的 0.56 为 34%、0.63 条）。维护者的取舍是：挡掉一些规则没关系，重复的信息不要每轮都出现，所以要控制的是语义匹配的质量。安装器只在 overlay 里 `ruleCue.tau` 仍等于 0.56（5.1.16 及以前的默认值）或 0.62（维护者在本版之前面板里用的值）时把它改成 0.66；没有这个键的 overlay 跟随默认值，面板里自己选的其他值保留。

### 阈值与 hybrid 权重：六个独立值

| 控件 | 当前起始值 | 作用 |
|---|---:|---|
| Recall τ | 0.55 | 手动 recall 前两条的过滤线（hybrid 分数，两条都要过；5.1.20 起）；分数带内最早／最晚两条不要求过 |
| Cue τ | 0.66 | 自动 cue 的最低分，第一条和第二条都要达到（5.1.20 起 0.66；5.1.16–5.1.19 为 0.68；5.1.13–5.1.15 为 0.70） |
| Recall hybrid 权重 | 0.65 | 手动 recall 的 hybrid 分数中余弦所占比例，其余为 BM25；1 = 纯余弦，0 = 纯 BM25；不宜高于 0.7 |
| Cue hybrid 权重 | 0.78 | 自动 cue 的余弦比例（5.1.20 起 0.78，此前 0.8）；不宜低于 0.7，原因见下 |
| 规则提示 τ | 0.66 | 规则／习惯摘录的最低余弦分（5.1.14 起可调；规则提示只用余弦；5.1.17 起默认 0.66，此前 0.56——30 分钟重复窗取消后，能拦住规则每轮回来的只剩匹配分，门槛按匹配质量提高） |
| 规则提示 δ | 0.02 | 与最高分规则的带宽，带宽内的规则一起注入（面板滑条范围 0–0.2；决定一轮带几条；5.1.15 起默认 0.02，5.1.14 为 0.06） |

这些值是当前验证起点，不是所有 session 的永久最优值。Cue 内部还有固定的 0.55 presentation prefilter；Recall 没有 δ；Cue δ 自 5.1.20 起不再是设置项——面板没有滑条，旧 overlay 里的 `calibration.delta` 原样保留、不读不写。面板保存阈值不应启动 rebuild、provider 或原文写入；保存只写入改动过的值，并即时作用于当前进程。

5.1.8 起 Cue 也走 hybrid。**5.1.12 起 Recall 与 Cue 的权重分开**：Recall `hybridWeight = 0.65`——🐋的 query 通常是一句话：0.65 时 9 个真实目标全部展示、整句排名不变（一条还从第 2 升到第 1），关键词列查询只掉一个名次，而 BM25 的分数下限从 0.50 降到 0.35，关键词式 query 牵出的无关高分命中整体被压低；0.7 以上关键词查询开始掉出展示。若关键词式 query 持续漏召回，把 Recall 权重调回 0.5；Cue `cueHybridWeight = 0.78`（5.1.20 起；此前 0.8）。Cue 不能用 0.5 的原因是结构性的：BM25 按每次查询归一化，任何输入的最佳词项命中都恒为 1.0，所以分数下限就是 (1 − w)——w = 0.5 时下限 0.5，无关输入再加一点余弦就能过 τ 0.64。冻结快照（1358 条 Fact，真实 BGE）上 5 条无关输入在 w = 0.5 时 4 条会注入，0.8 时 0 条；10 条相关 query 在 0.5 时 10 条触发，0.8 时 7 条（Cue τ 0.64 下）；τ 提到 0.70 后约 5 条，δ 0.03 再要求第一名领先 0.03（5.1.20 起 δ 不再参与）；τ 0.70 在现场把一条明显相关的提问卡掉（得分 0.686，离 τ 差 0.014），维护者对比后把默认改为 0.68。**5.1.20 起两个默认值改为维护者本人在面板上用的 Cue τ 0.66、Cue 权重 0.78**：在维护者日志的离线回放上（28 条带证据的输入、18 条应保持沉默的输入），τ 0.66／w 0.78 答对 18 条、误触 1 条，τ 0.68／w 0.80 答对 12 条、误触 0 条——τ 决定问题能不能过线，权重决定无关输入进来多少（长句：w 0.70 误触 7 条，w 0.78 为 0，都在 τ 0.66 下）。权重只在 rankBy／cueRankBy 为 hybrid 时生效。5.1.8–5.1.11 迁移出的 overlay 仍是 0.5，在面板把“Cue hybrid 权重”调到 0.78（5.1.20 起的默认值，此前 0.8）保存即可，不需重启。

规则提示是另一条链，5.1.14 起它的两个门槛也在面板上。它用**纯余弦**比较用户输入与 `rules.md`／`habits.md` 的逐条规则，注入“分数 ≥ max(τ, 最高分 − δ)”的全部条目，所以 τ 管频率、δ 管条数；它没有权重滑条。维护者本机 237 轮、按当轮完整规则库回放：τ 0.56 时 66% 的轮次触发（0.62：52%，0.66：31%），δ 0.06 时平均每次 4.35 条、66% 带 4 条以上，δ 0.02 时 1.88 条、15%。5.1.15 起 δ 默认 0.02（5.1.14 为 0.06）。规则提示的最高分跟消息长度相关而不是跟话题相关——300 字以上的消息几乎必然过线——所以觉得触发太频繁调 τ，觉得一次带得太多调 δ。规则全文已在上下文时日志记 `full-carrier-present`、不评估。`rule-cue-log.jsonl` 从 5.1.14 起带 `tau`／`delta`，核对当轮实际门槛时看这两个字段；面板保存后下一轮即生效，`mode` 与 `liveSessionIds` 不随面板改变。5.1.17 起 30 分钟重复窗取消：上一轮展示过的规则下一轮只要仍在带宽内就再次展示；同一份日志无窗回放（240 轮）时 τ 0.56 有 67% 的轮次触发、每轮 1.30 条，0.62 为 52%、0.98 条，0.66 为 30%、0.43 条，所以默认值定为 0.66：宁可挡掉一些规则，也不让重复的信息每轮出现，门槛按语义匹配的质量来定。

---

## 四、Related 与原文回读应该看到什么

citation 模式的正确调用：

```text
memory_related({ turnId: "turn-000335", before: 2, after: 2 })
```

或：

```text
memory_related({ seq: 108164, before: 5, after: 5 })
```

当前排序综合：

- 原始自然轮文本；
- 锚点关联 Fact 的辅助查询；
- 锚点关联 Topic 的辅助查询；
- BM25 与本地 BGE cosine 的 RRF；
- sharedFact 30% 与 sharedTopic 15% 关系加成。

Facts／Topics 只帮助排序，**候选与证据仍是原始自然轮**。`candidates` 按相关度排列，`nav.prev/next` 只表示时间上的前后，两者不能混为“剧情续接保证”。

legacy 参数 `window`、`chunkId`、`chunkIndex` 只用于旧 fullseed；citation 模式不要混用。

---

## 五、Correction 的正常与异常

正常顺序：

```text
recall／cue 发现错误命中
→ 读该 Fact 及原文证据
→ 在大意和长度基本不变的前提下，降低其与触发 query 的措辞相似度
→ memory_correction 提交完整 unitId、完整新文本、证据 turnIds
→ 再用同一 query 检查排名和最终展示
```

工具应自动：重算该 Fact 向量、下次读取重建 BM25、使对应 Topic bundle 失效，并分别保存声明与程序对齐引用。

若命中内容是不愿再保留的噪声，回读证据后改用 `memory_forget`（5.1.2 起 correction 不再负责删除）：`targetType=fact` 传完整 `unitId`，或 `targetType=topic` 传完整 `topicKey`。它是软遗忘：保留投影正文与原始会话，设 `forgotten=true`、`vector=null`，从 cue／recall／成员展示／bundle／related 中排除；rebuild 在正常生成后由 Host 映射等价项再恢复遗忘标记，映射失败则该折不激活。已遗忘内容用 `memory_restore` 两阶段恢复。遗忘不调用 embedder；没有真实遗忘样本时不要为了验收而删除真实记忆。

它不会：

- 修改原始历史；
- 改 Topic 归属或重算 Topic 向量；
- 保留 Fact 旧版本；
- 保证改写后永不命中；
- 保证最终答案一定改善；
- 在 rebuild queued／running／cancelling 时并发写入。

如果正确 Topic 修正前后都排第一，最终答案看起来相同可以是正常现象；应检查误命中 Fact 的排名、阈值与展示是否真正降权。

---

## 六、Rebuild 应该看到什么

当前验收字段：

```text
completedFolds / totalFolds
acceptedUnits
invalidReferences
latestCheckpoint
completedAt
review
error / failure
```

终态只能是 `complete` 或 `complete-with-review`，并继续核对 active `state.json` 与原文闭环。旧 `completedChunks / totalChunks / liveBaseId` 不是当前 citation job 的验收口径。

`complete-with-review` 表示结构完成但带审查证据，不是内容质量全通过。`cancelling` 也不是 `cancelled`；卡住的 Host await 可能不消费取消标志。

5.1.7 起：Facts 结构错误会带反馈重试，预算复核无效时保留原始 Facts（`fact-budget-review-invalid`），Topic 超限先重试再以 `topic-budget-exceeded` 放行；全部折在内存中验证后一次原子提交，提交前失败时 active `state.json` 字节不变。

详细操作与恢复见《Memory-Rebuild-5.1.25-安全操作与值守指南》。

---

## 七、上下文里什么正常、什么可疑

### 正常可能出现

- `[Topic Match]`、`[Fact Match]`、`TopicKey`；
- 面板“已有向量”数等于该会话 citation state 的 Fact 数与 Topic 数之和（5.1.16 起面板统计 citation state；旧版 fullseed 库只在没有 citation state 的会话上才计入）；
- 输出头“回忆了 N 秒”，以及每条 Fact 命中自带的 `[seq a-b｜turn-…]` 原文引用；
- `Topic 同 Fact Match N，不重复。`（Topic key 不同但 Topic 文字相同的 Fact 命中；5.1.20 起一个 Topic 只出一次，同 Topic 的命中不再并列，没有 `Fact 同 …，不重复。` 这一行）；
- Topic 的 `Activity / Current / Next`；
- Fact 的 `bu-*`、seq／turn 引用；
- 长 Topic 的 `topic-bundle/v2` 路径；
- `[规则提示·相关条目]` 与规则／习惯全文 carrier；carrier 里的 `[规矩·rules.md 全文]`、`[习惯·habits.md 全文]`、`[技能] 正在用：…`、`[技能正文]`、`[分叉]`、`[规则膨胀?]` 都是每轮注入的正常内容（5.1.21 起引擎里叫 `injectContext`，开关是预设里的 `injection.enabled`，默认开）；
- cue decision 的 `below-tau`、`already-in-context`（最佳命中就是仍在上下文里的那条提示；此时 `keptInContext: true`，提示原地保留、不重注），以及诊断日志里的 `citation-cue-kept`；不再有 `recent-duplicate`（5.1.17 起没有时间窗）；5.1.20 起新产生的 decision 里不再有 `ambiguous-margin`（旧日志里的那是历史）；
- 合法无命中、cue 不注入、related 空候选；
- 没有 `mood*` 文件，或者它们不再增长（mood 运行路径 5.1.9 已移除；遗留文件按安装指南第八节末尾的清理说明归档）；

### 需要追查的新内容

- 每轮结束后出现新的 `turn-ping/fullseed/staging/<id>/` 目录、`increment-queue.jsonl` 持续增长，或 `provider-calls.json` 的 `calls` 上升（5.1.16 起逐轮逐块摘要 worker 已移除，不应再有每轮一次的 LLM 调用）；
- recall 或 cue 里出现 `TOP 5 (evidence and scores…)` 块，或同一 Topic 的 `[Topic]` 块重复出现（5.1.15 起默认都不应有；`memory_recall({ query, showMatches: true })` 末尾的“候选排名”除外）；
- 新物化压缩结果仍写 `[Background N]`；
- 当前运行新生成 ABCK、TAG 归位、`concept_*`、`memory_repair` 工作流；
- 升级到 5.1.25 后，continuity 根目录下仍新写出 `probe.json`／`probe2.json`／`probe3.json`／`projection-state.json`，或会话目录下仍新写出 `history-map-probe.json`（5.1.20 及以前每轮都写，5.1.21 起不再写；仍在写说明加载的是旧包）；
- 面板 recentErrors 的 `compact` 下、或日志里，出现 `header is not defined`（5.1.21 的缺陷：最后要靠继承式摘要的压缩一执行就抛错，压缩从不成功，上下文一直涨到 provider 拒绝请求；5.1.22 修复，仍出现说明加载的是 5.1.21；识别与处理见安装指南第九节“压缩从不成功”）；
- DSH 0.3.0-rc.4 下仍引用 `@deepseek-ai/dsh-tool-executor-ptc`，或面板无法读取工具目录：5.1.25 应使用 `@deepseek-ai/dsh-tool-registry-ptc` 和 `ToolsService.getAll(scope)`；PTC 直接目录只有 `run_code` 是正常边界，不要伪造其他直接工具；
- 5.1.25 下 probe 超时后底层模型流仍在后台运行，或 `status`／`state.json` 被 probe 写入（probe 必须 `writes: 0` 且超时即终止流）；
- 5.1.25 下 rebuild 运行中 `probe` 竟然开始执行 LLM（应秒回 `rebuild-in-progress`），或并发 `probe` 未被 `probe-in-progress` 拦下；
- 5.1.25 下原地同模型 resume 后前序 staged 折被重新调用 provider、旧 attempts 文件被覆盖、或 `mixedProviders` 被误报；换模型 resume 时 `mixedProviders: true` 和 `originModel`／`lastResumedWith` 反而属于正常诚实记录；
- `fact-prefix-normalized` 出现在 review reasons 里不等于失败：它是 5.1.25 对干净无编号 `[Facts]` 或 `Facts` 裸行逐字补编号的预期复核标记（任务正常终点 `complete-with-review`），抽查 Fact 文本与原文一致即可；
- 用旧 `window` 指导 citation related；
- 用旧单行摘要、`formatErrors`、`liveBaseId` 指导 5.1.25 rebuild；
- 用 `memory_search` 代替正式 recall 验收；
- help 文本仍是旧版（纯 cosine、最多 3 条），或短词查询持续漏掉已知记忆而 overlay 仍是 `rankBy: cosine`；
- 无关输入频繁触发自动注入，而 `cueHybridWeight` 仍是 0.5；
- 面板上仍有 Cue δ 滑条，或 `memory_settings` 的 `thresholds` 里仍有 `cueDelta`（5.1.20 起移除；仍有说明加载的是 5.1.19 及以前）；
- 同一次 recall 的结果里，同一个 Topic 或同一个 Fact 出现两遍（5.1.20 起一个 Topic 只出一次：分数带里与已展示命中同 Topic 的条并入那条）；
- 工具齐全，但 recall／cue／rebuild 报以 `memory embedder:` 开头的错误：本地小模型缺失，或 overlay 的 `embeddingModel` 没有指向它（安装指南 3.5）；
- 未授权 session 新出现 Continuity 注入。

旧原文里出现旧格式不等于当前代码仍在执行；要区分“历史记录”与“本次新产生”。模型也可能遵照旧 rules／AGENTS 模仿旧工具，需同时检查真实工具、runtime 新注入和模型可见规则。

---

## 八、🐋只读自查流程

1. 报告实际加载包名、版本、插件数量和工具 schema。
2. 确认面板工具汇总、两个阈值（Recall τ、Cue τ；5.1.20 起没有 Cue δ 滑条，一共六个数值）、两个 hybrid 权重和 recent error。
3. 用一句完整原句做一次 `memory_recall`，记录 Topic／Fact、TopicKey、引用、分数与展示条数（最多 4 条）。
4. 用返回的 turnId／seq 做 `memory_related(before=2, after=2)`，确认候选为原始自然轮。
5. 用 `read_seq_range` 核对原文；截断就缩小范围。
6. 查看最近 cue decision，区分 score、wouldInject、injected 和 injectionMode（`margin` 仍记录，5.1.20 起不参与判定）。
7. 搜索当前可见规则是否仍含旧 rebuild、ABCK、TAG 或 legacy related 参数。
8. 只读报告，不为了自查启动 rebuild、correction、迁移或安装。

报告模板：

```text
一、包与版本：
二、真实工具：齐全／缺失／重复／非本包工具
三、Recall：命中类型、TopicKey、引用、阈值
四、Related：参数、queryChannels、nav、候选类型
五、原文回读：seq、是否截断、是否支持该记忆
六、Cue：tau／delta／hybrid 权重、reasons、wouldInject／injected
七、旧机制：历史残留／当前新产生／未发现
八、结论：结构功能／内容质量／剩余问题分别说明
```
