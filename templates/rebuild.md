# 5.1.4 记忆重建安全流程

适用：DSH Continuity 5.1.4，Host `memory_rebuild`，目标格式为 **Topic + Fact + 原始自然轮引用**，存储格式为 `citation-shadow/v2`。

本流程不使用外部 CLI，不逐折手工写摘要，不编辑索引或状态 JSON。调用方只控制 Host 任务；Host 使用自己的 `ctx.llm` 与本地 BGE 完成生成、对齐、向量、验证和激活。

## 一、开始前必须满足

1. 用户已明确要求对当前 session 重建或升级到 5.1.4 新记忆。
2. 只有一个 Continuity，实际版本为 `5.1.4`，冷启动与工具目录验收通过。
3. 当前 session 已列入本地 overlay 的 `sessionIds`，且 `citationShadow.enabled = true`。
4. Host provider、sessionQuery 和本地 BGE 可用；没有 401、传输或模型文件错误。
5. profile 与 `~/.dsh/continuity` 已备份；原始 session、旧 fullseed、job、attempts 和日志都保留。
6. legacy fullseed worker 已不作为新主链并行写入；旧 base 仅作兼容与回滚保留。
7. 没有其他 `queued / running / cancelling` job，也不与 `memory_correction` 或 `memory_forget` 并发。

重建源是 `compaction/summary` 标记界定的已完成折及其原始自然轮。没有已完成折时应返回 `no-completed-folds`，不得伪造折或把旧混合摘要改写成 Fact。

### forgotten 生成后映射

若当前 session 的 citation 根目录存在 `forgotten.json`，程序只取与当前 foldId 相同的最新有效操作。软遗忘记录保存身份、来源与操作，不重复保存正文；映射前从旧投影临时取出正文，旧 v1 物理删除记录则使用其已有正文。被遗忘 Topic 不会作为上一折背景进入后续生成。

Host 先按正常流程生成 Facts 与 Topics，不接收“禁止生成”的排除提示。只有当前折存在 forgotten 记录时，才增加一次映射调用：Host 返回严格 JSON，使用 `newUnitId` 或 `newTopicKey`、`matchedForgottenId`、`forgotten: true` 标出语义等价项；无法可靠判断的条目放入 `unresolved`。程序核验所有 ID、kind 与唯一性，再设置 `forgotten=true`、`vector=null` 并执行 Topic 级联，最后才计算有效项向量。

无效 JSON、未知或不匹配的 ID、同一新目标的冲突映射、非空 `unresolved` 都会使该折失败，不得把未确认结果激活到 state。forgotten 摘要与映射协议进入折缓存键，防止复用旧暂存结果。原始 session 不变；软遗忘正文仍保留在投影中，这不是隐私擦除。Host 语义映射仍不是绝对保证；若有效父 Topic 摘要本身残留被遗忘 Fact 的含义，需要单独处理 Topic。

## 二、先检查旧任务

```text
memory_rebuild({ action: "status" })
```

- `none`：进入 probe。
- `queued / running`：保存 jobId，继续值守同一任务；禁止 probe 或重复 start。
- `cancelling`：等待取消收尾；禁止重复 cancel、start 或 resume。
- `interrupted`：先查明重启原因与版本兼容性；只有决定继续时才用同一 jobId resume 一次。
- `failed`：读取 error、failure 和 attempts，先处理根因，不直接续跑。
- `cancelled`：用户仍要求完整重建时，从 probe 正常进入新任务。
- `complete / complete-with-review`：做终态验收；只有明确要求重新全量重建时才新建任务。对已完成任务调用 `resume` 只会原样返回该状态（`resumed: false`），不会重跑。
- 终态之后压实过、但 citation state 没有新增折：先 `memory_rebuild({ action: "catchup" })`。它只用压实事件里已存的摘要和本地 embedding 补折，不调 provider、不改已有折，并按原因列出跳过的标记（`already-present` / `no-range` / `no-raw-text` / `empty-summary`）。同一 session 有任务在跑时它会拒绝。
- `incompatible-job`：禁止强续，禁止编辑 job.json。
- `not-authorized`：修正当前 session allowlist 并冷启动，不得 start。

## 三、probe 一次

```text
memory_rebuild({ action: "probe" })
```

probe 对首个已完成折执行当前生产生成管线，不写 job、folds 或 active state。生产操作只传 `action`，不要传实验快照或 prompt 覆盖参数。

合格条件：

```text
status = complete 或 complete-with-review
writes = 0
acceptedUnits > 0
topics >= 1
invalidReferences = 0
errors = []
summaryText / materializedText 非空
物化文本使用 [Topic N]
Fact 有完整 bu-* 与可验证 seq / turn 引用
没有 max-tokens、length、未闭合引用或结构截断
```

`responseText` 是生成证据，`materializedText` 是程序对齐后的最终物化文本。不得手工修补 Host 输出后冒充有效折。

`complete-with-review` 表示结构完成并带审查证据，不是内容质量全通过。保留并理解 `alignment-review`、`coverage-incomplete`、`background-budget-review`、`topic-structure-review`、`fact-budget-exceeded` 等原因与 warnings，再按用户既有重建授权进入 start；不要反复 probe 追求“全绿”。

若 probe failed、引用非法、输出截断、Host 服务不可用或 provider 失败，停止并保留原始 attempt、stage、usage、finishReason 和诊断日志。

## 四、start 一次并值守同一 jobId

```text
memory_rebuild({ action: "start" })
memory_rebuild({ action: "status", jobId: "<保存的 jobId>" })
```

正常折：

```text
01 Facts
→ 02 Topic Assignment
→ 03 Topic Update
```

Facts 超软预算时插入一次 `01r budget review`；仍超限可留下 `fact-budget-exceeded` 后放行。所有尝试写入 attempts，Topic 与 Fact 都计算并验证本地 BGE 向量。

禁止重复 start／probe、另开会话逐折写摘要、编辑 staging／job／state、并行 correction 或用其他检索插件代替正式验收。

不要紧密轮询。`completedFolds = totalFolds` 时仍可能追赶、写入或验证，不能提前报完成。`updatedAt` 只在持久化节点更新，一次 Host await 中数字不变不等于死锁。

判断停滞时只读比较：job.json、最新 folds 与 attempts、stage／usage／finishReason、进程启动时间、实际包版本、active state 的 bytes／SHA-256／mtime，以及最近正常折耗时。

## 五、取消、重启与恢复

决定停止时只调用一次：

```text
memory_rebuild({ action: "cancel", jobId: "<原 jobId>" })
```

`cancelling` 不是 `cancelled`；卡住的 await 可能永不消费取消请求。不要重复 cancel，不删除任务目录，不用 start／resume 试探。

重启会影响所有内存任务，必须由用户或外部执行者决定。重启后先验收安装与版本，再查询原 job。若持久化任务变为 `interrupted`：

- 原意是停止：保留 interrupted 与现场，不 resume。
- 根因明确、schema／alignment／promptVersion 兼容且用户决定继续：同一 jobId `resume` 一次。
- `incompatible-job`：不得强续或修改 JSON 绕过检查。

生成阶段失败通常不触碰 active state；最终写入／验证阶段失败必须读取实际 state 和哈希，不得只凭 failed 状态宣称旧 state 完全未变。

## 六、终态与 active state 验收

终态必须为 `complete` 或 `complete-with-review`，并同时满足：

```text
completedFolds = totalFolds
acceptedUnits > 0
invalidReferences = 0
latestCheckpoint 非空
completedAt 非空
error = null
failure = null
```

保留 review.reasons、reviewUnits、coverageIncomplete 和 warningCount。

active citation state 只读核对：

```text
顶层与 payload.formatVersion = citation-shadow/v2
payloadSha256 与 payload 内容一致
payload.checkpoint = job.latestCheckpoint
payload.folds.length = job.totalFolds
foldId 唯一；Fact 有 unitId；Topic 有 topicKey
```

记录 state bytes、SHA-256、mtime、folds、Facts 和 Topics。citation rebuild 不激活 legacy fullseed base；完整验证后会写入并启用独立的 `citation-shadow/state.json`，供 citation recall／cue 使用。

## 七、原文闭环与质量边界

1. 用确定存在的历史事实调用 `memory_recall({ query })`，检查 `[Topic Match]` 或 `[Fact Match]`、TopicKey、摘要和引用。
2. 用返回锚点调用 `memory_related({ turnId, before: 2, after: 2 })`；候选必须是原始自然轮，`nav.prev/next` 只是时间导航。
3. 用 `read_seq_range({ fromSeq, toSeq })` 核对原文；截断时缩小范围，不编造未读内容。
4. 长 Topic 可返回 `topic-bundle/v2` 路径；核对 topicKey 与成员 Facts，确认不是全库 Facts。
5. 先在 `record-only` 下验收 cue，区分 score、wouldInject、injected 和 injectionMode（Cue τ 单独决定 1 选；`margin` 仍记录在案，但 5.1.20 起不参与判定）；通过样本评测后才考虑 live。

分别报告：

- 包完整性；
- folds、references、vectors、state hash 等结构验收；
- recall／related／原文回读功能；
- Topic 串线、Fact 漏因果、召回误配与 cue 误注入／漏注入等内容质量。

结构通过不等于内容质量全通过，旧冻结样本分数也不能自动当作本次结果。
