# DSH Continuity 5.1.11 运行与工具自查表

这份表用于回答：**当前加载的是不是 5.1.11 的 Topic／Fact 记忆主链，工具和自动记忆是否符合预期？**

判据优先级：真实加载版本与工具 schema > 当前运行返回 > 包内源码或历史原文。旧文件、旧摘要和旧会话内容可以保留，不代表旧机制仍在运行。

## 一、当前主链

```text
Host 完成压缩折
→ 从该折原始自然轮生成 Facts
→ 分配并更新 Topics
→ 本地 BGE 分别生成 Fact / Topic 向量
→ memory_recall 按 cosine 与 BM25 等权 hybrid 寻找 Topic / Fact（query 保留完整原句）
→ memory_related 查找相关原始自然轮邻居
→ read_seq_range 回读确切原文
```

`citation-shadow/v2` 是当前存储格式。Topic 不是旧 fullseed 摘要块，Fact 也不是原文本身；两者都只是带引用的定位层。

选择 Continuity 预设时，Host 会自动把当前 sessionId 加入 `memory-resonance.json` 和 `unified-fold.json` 的 `sessionIds`，并同步运行中的 allowlist。它是当前会话的启用授权，不是跨会话共享记忆；无需额外确认或手动编辑。只有两份 overlay 都已 `enabled: true` 才生效，空白名单可在首次选择时自动补上。

---

## 二、当前工具应该是什么

| 工具 | 5.1.11 的正确用途 | 关键参数与边界 |
|---|---|---|
| `memory_recall` | 主动按 cosine＋BM25 等权 hybrid 寻找 Topic／Fact | `query` 必填且保留完整原句，不拆成孤立关键词；citation 模式不支持 legacy `cursor`；`beforeSeq` 可限制历史边界；最多 4 条；结果是线索，必须回读原文 |
| `memory_related` | 从已知 `turnId`／`seq` 出发，查找前后相关原始自然轮 | citation 用 `before`／`after`，默认各 5，范围 0–20，不能同时为 0；不是 Topic 邻居列表 |
| `memory_rebuild` | 对当前 session 做一次显式全量格式重建，或查询／恢复旧 job | `action = probe / start / status / cancel / resume`；不是例行维护，不逐折由调用方写摘要 |
| `memory_correction` | 只修正一条仍然有效的 Fact，不负责删除或遗忘 | `unitId`（完整 bu-*）、完整替换 `text`、证据 `turnIds` 必填；保留 unitId 与 Topic 归属并重算向量；不想记起改用 `memory_forget`，已遗忘内容用 `memory_restore` |
| `memory_forget` | 软遗忘一条 Fact，或一个 Topic 及其全部成员 Facts | `targetType=fact` 只传完整 `unitId`，`targetType=topic` 只传完整 `topicKey`；`expectedFoldId` 可选作身份核验；保留原文，不是隐私擦除；rebuild 后由 Host 映射等价项再恢复遗忘标记 |
| `memory_restore` | 两阶段恢复软遗忘内容 | `action=search` 只传 `query`，返回最高分一条；确认后 `action=restore` 只传 `forgottenId`；恢复 Fact 会同时恢复父 Topic；不需要 rebuild |
| `read_seq_range` | 按闭区间读取当前 session 原始事件正文 | `fromSeq`、`toSeq`；最多 4096 UTF-8 字节，截断时缩小范围 |
| `read_raw_chunk` | 读取 legacy fullseed active chunk 的字节分段 | `chunkId`、`byteOffset`、`maxBytes`；不是 citation Topic／Fact 的主要回读方式 |
| `session_log` | 只读会话日志、gist 指针或文字检索 | 不是 Topic／Fact 记忆主链，不替代 `memory_recall` |

这些工具在 Continuity preset 中各出现一次即可；DSH 自带的 Bash、文件、目标等工具正常存在，不以工具总数判断安装是否干净。每个工具都支持 `action="help"`，返回与源码同处的中文说明；验收以它为准。

### 不再作为当前主链的旧工具

```text
recall
recall_exact
memory_repair
concept_propose
concept_trial
continuity（旧 save / load / tag 工具）
```

源码目录保留旧模块不等于工具已注册。反过来，若真实 schema 出现这些工具，应检查其他插件、旧 bundle 或实验 preset，不要直接删除记忆数据。

`memory_search` **不是 Continuity 5.1.11 提供的工具**。如果模型总用它绕过 `memory_recall`，先查明其独立插件来源；备份后停用对应测试插件并冷启动，避免验收被另一条检索链污染。

---

## 三、Recall 与 Cue：相同检索，不同门槛

### memory_recall

- 由🐋主动调用，用于“我要找哪段历史”。
- 当前 citation state 可用时走 citation-only；错误显式返回，不静默退回 legacy。
- 排序默认是 cosine 与 BM25 等权 hybrid（`hybridWeight = 0.5`），Fact 的词项证据包含其所属 Topic（`topicWeight = 0.35`）；query 保留完整原句比拆成关键词更有效。
- Recall τ 只判定最佳候选是否可用；可用后依次展示最高分前 2 条，再从 `[best − 0.04, best]` 分数带补最早与最晚各 1 条；身份重复只显示一次，不用较弱候选补满。
- 候选池上限 48，最多 4 个展示命中；不足 4 个是正常结果。Fact 命中末尾附 TOP 5 候选的 score／cosine／bm25 作证据，须回读原文核对。
- Topic 命中给 Topic 与其成员 Facts；长 Topic 可给 `topic-bundle/v2` 路径。Fact 命中给所属 Topic 与该 Fact，并带 `TopicKey`。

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
+ Cue τ 与 Cue δ 通过
+ 非 recent-duplicate 等其他门槛
```

默认 `record-only` 只记录 decision，不应自动注入。日志中：

- `wouldInject`：质量与校准决策认为可以注入；
- `injected`：hook 实际追加了消息；
- `injectionMode`：本次是 live 还是 record-only。

有 decision 日志不等于已注入；hook 返回消息也不等于已经独立证明下游 provider 请求包含它。

### 三个阈值不是一个滑条

| 控件 | 当前起始值 | 作用 |
|---|---:|---|
| Recall τ | 0.55 | 手动 recall 最佳候选的过滤线（hybrid 分数） |
| Cue τ | 0.64 | 自动 cue 的最低分 |
| Cue δ | 0.02 | 自动 cue 第一名与第二名的最小分差 |

这些值是当前验证起点，不是所有 session 的永久最优值。Cue 内部还有固定的 0.55 presentation prefilter；Recall 没有 δ。面板保存阈值不应启动 rebuild、provider 或原文写入。

5.1.8 起 Cue 也默认等权 hybrid（`cueRankBy = hybrid`、`cueHybridWeight = 0.5`）。面板上“hybrid 0.90”的提示文字是过期文案，以 overlay 为准；从 5.1.7 或更早版本升级且未迁移 overlay 时，Cue 仍是 0.9 权重、Recall 仍是纯 cosine。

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

详细操作与恢复见《Memory-Rebuild-5.1.11-安全操作与值守指南》。

---

## 七、上下文里什么正常、什么可疑

### 正常可能出现

- `[Topic Match]`、`[Fact Match]`、`TopicKey`；
- 输出头“回忆了 N 秒”与 Fact 命中末尾的 `TOP 5 (evidence and scores; verify against raw text)`；
- Topic 的 `Activity / Current / Next`；
- Fact 的 `bu-*`、seq／turn 引用；
- 长 Topic 的 `topic-bundle/v2` 路径；
- `[规则提示·相关条目]` 与规则／习惯全文 carrier；
- cue decision 的 `ambiguous-margin`、`recent-duplicate`；
- 合法无命中、cue 不注入、related 空候选；
- `mood.jsonl`、`mood-scan-state.json` 不再增长（5.1.9 起 mood 运行路径已移除，旧数据保留）。

### 需要追查的新内容

- 新物化压缩结果仍写 `[Background N]`；
- 当前运行新生成 ABCK、TAG 归位、`concept_*`、`memory_repair` 工作流；
- 用旧 `window` 指导 citation related；
- 用旧单行摘要、`formatErrors`、`liveBaseId` 指导 5.1.11 rebuild；
- 用 `memory_search` 代替正式 recall 验收；
- help 文本仍是旧版（纯 cosine、最多 3 条），或短词查询持续漏掉已知记忆而 overlay 仍是 `rankBy: cosine`；
- 未授权 session 新出现 Continuity 注入。

旧原文里出现旧格式不等于当前代码仍在执行；要区分“历史记录”与“本次新产生”。模型也可能遵照旧 rules／AGENTS 模仿旧工具，需同时检查真实工具、runtime 新注入和模型可见规则。

---

## 八、🐋只读自查流程

1. 报告实际加载包名、版本、插件数量和工具 schema。
2. 确认面板工具汇总、三项阈值和 recent error。
3. 用一句完整原句做一次 `memory_recall`，记录 Topic／Fact、TopicKey、引用、分数与展示条数（最多 4 条）。
4. 用返回的 turnId／seq 做 `memory_related(before=2, after=2)`，确认候选为原始自然轮。
5. 用 `read_seq_range` 核对原文；截断就缩小范围。
6. 查看最近 cue decision，区分 score、margin、wouldInject、injected 和 injectionMode。
7. 搜索当前可见规则是否仍含旧 rebuild、ABCK、TAG 或 legacy related 参数。
8. 只读报告，不为了自查启动 rebuild、correction、迁移或安装。

报告模板：

```text
一、包与版本：
二、真实工具：齐全／缺失／重复／非本包工具
三、Recall：命中类型、TopicKey、引用、阈值
四、Related：参数、queryChannels、nav、候选类型
五、原文回读：seq、是否截断、是否支持该记忆
六、Cue：tau／delta、reasons、wouldInject／injected
七、旧机制：历史残留／当前新产生／未发现
八、结论：结构功能／内容质量／剩余问题分别说明
```
