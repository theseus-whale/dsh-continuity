# DSH Continuity 5.1.25 memory_rebuild 安全操作与值守指南

适用于 DSH Continuity 5.1.25 的 Host `memory_rebuild`，当前生成格式为 **Topic + Fact + 原始自然轮引用**，存储格式为 `citation-shadow/v2`。

不适用于 Coo 同名工具，也不适用于旧版 `bc-relabel`、A／C／K 表或手工索引替换流程。

用户已经明确要求“重建记忆／升级到 5.1.25 新记忆／安装并重建”后，🐋按本指南完成正常路径，不逐站反问。**异常时停止自动流程，保留现场并报告；不能用反复 probe、start、resume 或重启掩盖根因。**

---

## 一、唯一正常流程

```text
确认安装、授权、备份和旧 job
→ status
→ probe 一次
→ 检查 Topic / Fact / references 与 writes=0
→ start 一次并保存 jobId
→ 用同一 jobId 值守
→ complete 或 complete-with-review 的字段验收
→ active citation state 验收
→ memory_recall → memory_related → read_seq_range
→ 分开报告结构验收与内容质量验收
```

最重要的判断：

```text
probe complete                 ≠ rebuild complete
start 返回 running             ≠ rebuild complete
completedFolds = totalFolds    ≠ 单独证明完成
complete-with-review           ≠ 内容质量全通过

job 终态字段合格
+ active citation state 完整
+ recall / related / 原文回读成立
= 结构与功能完成
```

---

## 二、开始前检查

1. 当前 session 是用户明确授权的 session，不按名称猜 UUID。
2. 只有一个 Continuity，版本为 `5.1.25`，第一次冷启动验收已通过。
3. 当前 session 已列入 `memory-resonance.json` 的 `sessionIds`，`citationShadow.enabled = true`。选择 Continuity 预设时，Host 会自动把当前 sessionId 合并进 `memory-resonance.json` 与 `unified-fold.json` 的 `sessionIds` 并同步运行状态；只有两份 overlay 都已 `enabled: true` 才生效。
4. 本地小模型 `Xenova/bge-small-zh-v1.5` 的四个文件齐全、哈希核对过（包里不带、插件也不会自己下载，每台机器下载一次：安装指南 3.5），两份 overlay 的 `embeddingModel` 指向它；Host provider、embedder、sessionQuery 均可用。
5. DSH provider 无 401 或传输故障；凭据由 DSH 管理。
6. profile 与 `~/.dsh/continuity` 已有备份，原始 session 不会被重建修改。
7. 已禁用 legacy fullseed worker 作为新主链，避免双线写入；旧 fullseed base 不删除。
8. 当前没有 `queued / running / cancelling` job，没有另一个 session 的重建在争用同一 Host 资源。
9. 不在 rebuild 期间执行 `memory_correction`；当前实现会拒绝这种并发写入，不应绕过。
10. 不调用外部 CLI、子代理或另一会话来逐折生成摘要；Host 使用自己的 `ctx.llm`。

### 存储位置

当前 session 的 citation 根目录：

```text
~/.dsh/continuity/sessions/<sessionId>/turn-ping/citation-shadow/
```

关键文件：

```text
state.json                         当前可供 recall / cue 读取的 citation state
citation-rebuild-jobs/<jobId>/job.json
citation-rebuild-jobs/<jobId>/folds/
citation-rebuild-jobs/<jobId>/attempts/
cue-decisions.jsonl
 topic-bundles/                    长 Topic 的按需 Facts bundle
```

这些文件用于诊断，**不是给🐋手工编辑的输入接口**。

---

## 三、第 0 步：先看旧 job

```text
memory_rebuild({ action: "status" })
```

| 返回 | 正确动作 |
|---|---|
| `none` | 没有旧 job，进入 probe |
| `queued / running` | 保存 jobId，继续值守；禁止 start／probe |
| `cancelling` | 取消尚未收尾；禁止 start／resume／重复 cancel |
| `interrupted` | 先查明重启原因和版本兼容性；决定继续时才用同一 jobId resume 一次 |
| `failed` | 读取 `error / failure / attempts`；先修根因，不直接 resume 或新建 start |
| `cancelled` | 旧任务未完整激活；用户仍要求全量重建时，从 probe → 新 start 正常进入 |
| `complete / complete-with-review` | 查询状态时做最终验收；明确要求重新全量重建时才新建 job。对它调用 `resume` 只会原样返回该状态（`resumed: false`），不会重跑；终态之后压实过、但 citation state 没有新增折时用 `catchup`（见 8.3） |
| `incompatible-job` | 旧 job 的 schema／alignment／prompt 不兼容；禁止强续、禁止编辑 job.json |
| `not-authorized` | 修当前 session allowlist 并冷启动；不得 start |

从 5.1.1–5.1.4（生成 prompt v28）升级到 5.1.25 时，旧 job 会按 `incompatible-job` 处理：不要 resume，按本指南从 probe → 新 start 做一次全量重建，才能得到 v31 的 Topic／Fact。从 5.1.5 及以后升级不需要重建。

---

## 四、第 1 步：probe 只调用一次

```text
memory_rebuild({ action: "probe" })
```

正常 probe 读取**首个已完成折**的原始自然轮，执行当前生产生成管线，不写 job、folds 或 active state。它不是当前最后一句话的测试，也不是安装探测器。

**5.1.25 probe 契约（重要）**：
- **与生产一致的参数**：`probe` 走生产 v31 生成器和生产 `maxAttempts`（默认 3），返回 `maxAttempts` 与 `probeTimeoutMs`；只有实验显式传 `promptOverride` 才换提示词，生产操作不要传。
- **内部超时预算**：默认 `600000ms`（10 分钟），可用 overlay 里 `citationShadow.probeTimeoutMs`（正整数毫秒）调整；工具整体 `timeoutMs` 为 `900000ms`（15 分钟）。不会再在 120 秒撞上工具超时后留下一个后台继续烧 token 的孤儿流。
- **超时与外部取消都会中止底层模型流**：超时或取消时返回 `status: "failed"`、`aborted: true`、`timeout`（内部预算超时为 `true`，调用方 `exec.signal` 外部取消为 `false`）、`budgetMs`／`probeTimeoutMs`、`maxAttempts`、已产生的 `attempts`，底层 `llm.stream` 收到同一 `AbortSignal` 并结束流。`start`／`resume` 是后台任务，**不绑定**工具调用的 `exec.signal`。
- **严格单飞与互斥（在读取会话和调用模型之前就拒绝）**：
  - 当前 session 有 `queued/running/cancelling` 的 rebuild job 时调 `probe`：立即返回 `{ status: "failed", code: "rebuild-in-progress", writes: 0, ... }`，**不读 session、不调 LLM**。rebuild 期间不要 probe，查进度用 `status`。
  - 同一 session 已有一个 `probe` 在跑时再次调 `probe`：立即返回 `{ status: "failed", code: "probe-in-progress", writes: 0, ... }`，不重复读快照、不发 LLM 请求。
  - probe 结束、失败、超时或异常退出时都会在 `finally` 释放单飞名额，后续 probe 不受影响。
- **v31 快照驻留消除**：v31 生成器只接收当前折的 `turnDocs`／`sourceView`，不再接收全量 `events`／`chunks`；probe 在独立函数里选完单折即返回，全量快照和全部折 plans 在第一次 LLM 请求前就离开作用域。

生产操作只使用 `action`；不要传入实验参数 `snapshotPath` 或 `promptOverride`，不要为了让输出好看而替换生产 prompt。`foldId` 只用于已明确目标的隔离诊断。

### 合格条件

必须同时满足：

```text
status = complete 或 complete-with-review
writes = 0
acceptedUnits > 0
topics >= 1
invalidReferences = 0
errors = []
summaryText / materializedText 非空
文本使用 [Topic N]，而不是旧 [Background N]
Fact 有完整 bu-* 身份与可验证的 seq / turn 引用
没有 length / max-tokens / 未闭合引用等截断故障
```

`responseText` 是生成侧证据，`materializedText` 是程序对齐后的最终物化文本；验收以实际返回为准，不把 Host 原始输出手工改写后冒充通过。

### `complete-with-review` 怎么处理

它不是结构失败，也不是免审通过。记录并检查：

- `reviewReasons`；
- `reviewUnits`；
- `coverageIncomplete`；
- `warnings / warningCount`。

当前已知的非致命审查包括：

```text
alignment-review
coverage-incomplete
background-budget-review
background-membership-review
topic-structure-review
fact-budget-exceeded
topic-budget-exceeded
fact-budget-review-invalid
```

例如 `fact-budget-exceeded` 表示 Facts 经预算复核后仍超软上限，`topic-budget-exceeded` 表示 Topic 数经一次修正重试后仍超上限，控制器都按设计完整保留后放行并留下审查证据；它们不等于 job failed。`background-too-long` 等 warning 也要记录，不能为了“全绿”而删除。

如果 probe 的结构合格、引用能回到对应原文、审查原因已理解，用户本次又明确要求重建，则直接 start 一次，不再询问。内容是否足够好仍需在全量后抽样评价。

### probe 不合格

| 结果 | 含义与动作 |
|---|---|
| `failed` / `empty-summary` | 无可用正文；停止，不 start |
| 缺 `[Facts]`、Topic 结构错误、非预期模板文本 | 保存完整 attempt 与 stage；不手工补成合法结构 |
| `invalid citation summary`、`unknown-turn`、`unknown-chunk`、非法 seq | 引用校验失败；停止，不猜坐标 |
| length／max-tokens／输出达到预算 | 保存 `usage / finishReason / maxTokens / stage`；不盲目提高预算或反复 probe |
| `[TRANSPORT]` | 保留原始 error／code／cause；先修 Host 传输 |
| 401 | 修 DSH provider 鉴权，与记忆索引无关 |
| `Host rebuild service unavailable` | 查面板与 gate-errors；冷启动验收后重试一次 probe |
| `not-authorized` | 修 sessionIds，不 start |
| `no-completed-folds` | 当前没有可由 compaction 标记界定的已完成折；不伪造 fold，不改用旧摘要 |

诊断文件：

```text
~/.dsh/continuity/gate-errors.jsonl
~/.dsh/continuity/turn-ping-prestep-debug.jsonl
```

---

## 五、第 2 步：start 只调用一次

```text
memory_rebuild({ action: "start" })
```

保存返回的 `jobId`，之后 status 都带它：

```text
memory_rebuild({ action: "status", jobId: "<保存的 jobId>" })
```

`running` 只表示 Host 已受理后台任务。正常折按以下管线生成：

```text
01 Facts
→ 02 Topic Assignment
→ 03 Topic Update
→ 04 forgotten mapping（仅当存在遗忘记录时，由 Host 做一次折内映射）
```

Facts 超软预算时会增加一次 `01r budget review`；复核两次仍无效则保留原始 Facts 并记录 `fact-budget-review-invalid`；再超限留下 `fact-budget-exceeded` 后放行。Facts 结构错误（缺 `[Facts]`、返回散文等）会带着上一次的错误与输出重试一次；Topic 分配超限会带错误重试一次，仍超限则完整保留并以 `topic-budget-exceeded` 完成（5.1.7）。每步有界重试，所有尝试写入 attempts。Topic 与 Fact 都使用本地 BGE 计算向量。

此时禁止：

- 再次 start 或 probe；
- 另建 session／子代理逐折写摘要；
- 手工编辑 staged fold、attempt、job.json 或 active state；
- 同时执行 correction；
- 用 `memory_search` 或其他实验插件替代正式验收；
- 为了提高速度并发多个 rebuild。

---

## 六、第 3 步：值守同一个 job

不要紧密轮询。长任务每隔数分钟查看一次，或用户询问进度时查看。

| status | 现在该做什么 |
|---|---|
| `queued` | 等待，不重复 start |
| `running`，`completedFolds < totalFolds` | 正常推进或处于一次 Host 调用中；结合文件活动判断 |
| `running`，`completedFolds = totalFolds` | 仍可能追赶最新历史、写入或验证；不能报完成 |
| `complete` | 进入终态与功能验收 |
| `complete-with-review` | 进入同样验收，并完整报告 review |
| `failed` | 停止；读取 error／failure／attempts，并检查 active state 实际是否变化 |
| `cancelling` | 取消请求已写入但尚未消费；不重复 cancel／start／resume |
| `cancelled` | 取消已收尾；生成期部分结果不得当作完整 state |
| `interrupted` | Host 重启后执行体消失；按恢复规则处理 |
| `none` | 核对当前 session 与 jobId，不新建 start |

### 进度字段的真实含义

- `completedFolds / totalFolds`：已完成折数；追赶最新历史时 totalFolds 可变化。
- `acceptedUnits`：已接受 Fact 数，不是 Topic + Fact 总数。
- `invalidReferences`：最终完整 job 必须为 0。
- `latestCheckpoint`：最终追赶到的历史边界。
- `review`：非致命内容／结构审查汇总。
- `updatedAt`：在完成折等持久化节点更新，不是每秒心跳。

一次 Host await 没有返回时，可能没有新 attempt，也没有 updatedAt 变化。**短时间数字不动不等于死锁。**

### 判断停滞时只读收集

```text
job.json 的 status / updatedAt / completedFolds / failure
folds 目录最新文件与时间
attempts 目录最新文件、stage、usage、finishReason
当前进程 PID 与启动时间
实际加载包版本与安装时间
active state.json 的 bytes / SHA-256 / mtime
```

比较最近多个正常折的耗时，不设死板的“几分钟必死”。没有新文件只能证明当前没有持久化活动，不能单独证明 Host await 永远卡住。

---

## 七、取消、卡住与重启

### 7.1 决定停止时

`cancel` 只请求取消：

```text
memory_rebuild({ action: "cancel", jobId: "<原 jobId>" })
```

- 只调用一次。
- `cancelling` 不是 `cancelled`。
- 当前折的 Host await 若永不恢复，取消标志可能一直没有机会被消费。
- 不重复 cancel，不用 start／resume 试探，不删除 job 目录。

### 7.2 `cancelling` 长时间不变

保留现场并报告。是否重启 DSH 由用户或外部执行者决定，因为：

- 重启会结束当前进程中的所有内存执行体；
- 不只影响这一个 job；
- staging、attempts 与 state 文件仍应保留；
- 重启本身不是“继续重建”的授权。

### 7.3 重启之后

先完成安装唯一性与版本检查，再查询原 job：

```text
memory_rebuild({ action: "status", jobId: "<原 jobId>" })
```

持久化 active 状态在没有内存执行体时会被 reconcile 为 `interrupted`。

- 如果原意是取消并停止：保留 interrupted／staging，**不要 resume**。
- 如果查明只是执行体中断、根因已处理且用户决定继续：同一 jobId `resume` 一次。
- 不新建 start 来代替续跑。

---

## 八、失败分诊与恢复

### 8.1 `interrupted` 的 resume

```text
memory_rebuild({ action: "resume", jobId: "<原 jobId>" })
```

resume 会复用 cacheKey、原始视图、previousContextHash、schema、alignment 和 promptVersion 都匹配的 staged folds，从最早不可复用折继续。下游折可能因上下文链变化而需要重算，这是正常行为。5.1.17 起，续跑点之前若有 staged fold 缺失或缓存身份已变（例如任务完成后遗忘过一条 Fact），这一折会重新生成，而不是让整个任务报 `citation staging missing`；清点与执行用同一套 cacheKey。

**5.1.25 resume 行为**：
- **复用与不覆盖**：cacheKey（含 sourceViewSha256、previousContextHash、promptVersion、forgottenSha256、alignment、schema）匹配的连续 staged 前缀直接复用、**零 provider 调用**；staged 文件字节不被重写。attempts 证据文件名包含当次运行的 `executionId`，resume 的新 attempts 以新文件名写入，**旧 attempts 文件逐字节保留**。
- **模型来源如实记录**：job 状态与 `job.json` 同时带 `originProvider`／`originModel`（最初建任务的模型）、`provider`／`model`（本次运行模型）、`mixedProviders`（布尔）和 `lastResumedWith`（本次 resume 的 provider/model/时间）。同模型 resume 时 `mixedProviders` 为 `false`；**换模型 resume 不禁止，但会标 `mixedProviders: true`**，汇报时必须声明混合模型来源。
- **跨目录恢复安全**：resume 会按当前 home 重算 `shadowRoot` 与 `workRoot`（5.1.23 若 job 目录被复制到别的 home 再 resume，旧 `shadowRoot` 可能写回旧目录，5.1.24 已修）。
- **OOM 或进程崩溃后的现场恢复**：DSH 因 V8 4GB 堆耗尽退出（代码 134）后，staging 与 attempts 已落盘部分仍在，`state.json` 未被部分写入。升级到 5.1.25 并正常启动后：先 `status` 查原 job（残留的 `running` 会 reconcile 为 `interrupted`），确认 `promptVersion` 仍为 `citation-fold-shadow-v31-identity` 后，用同一 `jobId` `resume` 一次即可，**不要新 start**。不要在 rebuild 活跃期间 probe（会被 `rebuild-in-progress` 拒绝）。

只有满足以下条件才执行：

1. 中断原因已经明确；
2. 当前代码与 job 的 schema／alignment／promptVersion 兼容；
3. 没有另一个 active job；
4. 用户决定继续，而不是取消；
5. 本次只 resume 一次，继续观察，不连续重试。

`incompatible-job` 时不得强续。需要新格式时必须走新的完整重建决策，不能编辑 job 字段骗过兼容性检查。

### 8.2 常见错误

| 错误／现象 | 处理 |
|---|---|
| 401 | 修 DSH provider；不重建、不降级凭据安全 |
| transport 失败 | 修 Host 网络／provider；保留 cause，不连续 resume |
| 连续 max-tokens | 查看失败 stage 与输出；由维护者处理生成／预算问题，不无限加 maxTokens |
| 缺 `[Facts]`、只返回模板、异常短输入 | 5.1.7 起会带上一次错误自动重试一次；仍失败则保存 attempts、usage、finishReason 与原文范围，不手工伪造折 |
| 01-facts 只给无编号裸行（如 6 行事实不带 `[Fact N]`） | 5.1.25 第 2 次尝试带上次错误与格式示例；若仍是干净的 `[Facts]` 或 `Facts` 裸行（单行任意非空文本，或多行每行有句末标点 `。！？` 且不含标题／字段标签／`(none)`／`无` 占位），程序**逐字补 `[Fact N]` 编号、不改写文本**并接受，记 review `fact-prefix-normalized`（任务为 `complete-with-review`）。第 3 次非截断重试改用纯格式转换 prompt（只转换上次输出、不重读原文），若第 3 次仍输出可识别的干净裸行同样兜底接受。含标题/备注/无句号断行等非干净形态不会硬猜，保持失败关闭 |
| Markdown Facts／01r JSON 解析失败 | Facts 一次带反馈重试；01r 复核两次无效则保留原始 Facts（`fact-budget-review-invalid`）。不要用文本替换绕过 parser |
| invalid references／未知 turn／未知 chunk | 停止；由维护者检查生成与对齐，不猜一个合法地址 |
| invalid vector／模型缺失 | 报错以 `memory embedder:` 开头就是模型目录的问题：按安装指南 3.5 核对四个文件的大小与哈希，不对就重新下载；向量未修复前不 resume |
| `no-completed-folds` | 当前没有已完成折；保留原始历史，不制造 compaction 标记 |
| `fact-budget-exceeded` | 非致命 review，不是 failed；记录并抽样检查 Facts 是否过碎／过多 |
| `topic-budget-exceeded` | 非致命 review：Topic 数经一次修正重试后仍超上限，全部保留并以 complete-with-review 完成 |
| `coverage-incomplete` | 非致命 review，但代表覆盖缺口；最终报告中必须保留，不宣称内容全覆盖 |

### 8.3 激活阶段失败不能只看状态词

生成阶段使用 staging。5.1.7 起全部折先在内存中验证，再一次性原子写入 active `state.json`；提交前任何失败都保持旧 state 字节不变，不存在逐折部分写入。但提交阶段本身失败时，仍必须读取实际文件和哈希，不得只说“failed 所以旧 state 一定没变”。

不手工回滚单个 JSON。保留故障 state、备份、job 与 staging，由维护者按存储布局处理。

---

### 8.3 压实后缺折：catchup

5.1.16 及以前，重建完成后落在尚未压实的尾部里的第一次压实会被丢掉（折的 checkpoint 低于 state 的 checkpoint，写入被拒绝），只留一行 warn。5.1.17 起这种折照常写入；已经丢掉的折用 `catchup` 补：

```text
memory_rebuild({ action: "catchup" })
```

它不接 jobId：列出本 session 的每一个 `compaction/summary` 标记，citation state 里缺的、且带范围、原文和已存摘要的，用摘要原文补写折（只用本地 embedding，不调 provider，不改已有折）；其余按原因列出——`already-present`、`no-range`（标记没有范围）、`no-raw-text`（范围里没有原文）、`empty-summary`。返回 `status` 为 `complete`／`partial`／`failed`／`nothing-to-do`。同一 session 有任务在跑时它返回 `rebuild-in-progress`；还没有 citation state 时返回 `no-citation-state`。每次压实现在都会记进 `citation-shadow/fold-observations.jsonl`（`projected`／`skipped`／`error`），缺折时先看这个文件。

## 九、第 4 步：终态字段验收

对同一 job 的 status，必须看到：

```text
status = complete 或 complete-with-review
completedFolds = totalFolds
acceptedUnits > 0
invalidReferences = 0
latestCheckpoint 非空
completedAt 非空
error = null
failure = null
```

旧 fullseed 的以下字段不再作为 citation 验收条件：

```text
completedChunks
totalChunks
liveBaseId
```

citation rebuild 不激活 legacy fullseed base；它写入并验证独立的 citation state，供 citation recall／cue 使用。

### active state 核验

只读检查：

```text
顶层 formatVersion = citation-shadow/v2
payload.formatVersion = citation-shadow/v2
payloadSha256 与 payload 内容一致
payload.checkpoint = job.latestCheckpoint
payload.folds.length = job.totalFolds
每折 foldId 唯一，Facts 有 unitId，Topics 有 topicKey
```

记录 state 的 bytes、SHA-256、mtime、folds、Facts、Topics。文件变大或变小本身不是真假判据；必须是本次完整产物且 hash／invariants 合格。

---

## 十、第 5 步：功能与内容验收

### 10.1 原文闭环

选择一个历史中确定存在、有辨识度的事实：

1. `memory_recall({ query: "<完整原句>" })`（5.1.8 起 query 保留完整原句，比拆成关键词更有效）。
2. 检查返回为 `[Fact Match]` 或 `[Topic Match]`，带 TopicKey、Topic 摘要和可回读引用；最多 4 条命中，每条 Fact 自带可回读的 seq 引用（5.1.15 起默认不带候选排名，需要时 `memory_recall({ query, showMatches: true })`）。
3. 用返回的 `turnId` 或 `seq` 调用：
   ```text
   memory_related({ turnId: "<锚点>", before: 2, after: 2 })
   ```
   候选应是原始自然轮；`nav.prev/next` 仍是时间导航。
4. 用 `read_seq_range({ fromSeq, toSeq })` 回读引用范围，确认 Fact／Topic 与原文相符。
5. 若返回截断，缩小范围继续读，不把未读部分编出来。

`read_raw_chunk` 主要服务 legacy fullseed chunk；citation 主验收使用自然轮与 seq，不把旧 chunk 参数强加给 `memory_related`。

### 10.2 长 Topic bundle

若 Topic + Facts 较长，结果可给出 `topic-bundle/v2` JSON 路径。抽查：

- 路径属于当前 session 的 citation-shadow；
- `topicKey` 与展示一致；
- bundle 只含该 Topic 的成员 Facts，不是全库 Facts；
- Facts 正文与 references 非空。

### 10.3 cue 验收

先在 `record-only` 下输入不同程度样本，查看 `cue-decisions.jsonl`：

- 无关新话题可以不注入；
- 5.1.20 起没有 `ambiguous-margin`：1 选过 Cue τ 即可注入，2 选是顺位上下一条过 τ、且换 Topic 的候选（种类不限），`margin` 只记录；Cue δ 不再是设置项，包默认值为 Cue τ 0.66、Cue 权重 0.78；
- `wouldInject` 与 `injected` 分开；
- record-only 日志不等于 live 已投递；
- 不使用 `memory_search` 代替正式路径。

通过样本评测后，才按安装指南开启 live。Recall τ、Cue τ、Recall hybrid 权重、Cue hybrid 权重，以及规则提示 τ／δ（5.1.14 起）是六个独立值（Cue δ 自 5.1.20 起不再是设置项：面板没有滑条，旧 overlay 里存的值原样保留、不读不写）；Recall 没有 δ，规则提示没有权重。

### 10.4 结构通过不等于内容全通过

至少分开报告：

1. **结构**：folds、references、vectors、state hash。
2. **检索功能**：recall、related、原文回读可用。
3. **内容质量**：召回是否真的回答问题，Topic 是否串线，Facts 是否漏掉关键因果。
4. **自动注入质量**：cue 的误注入与漏注入，而不只是 decision 有记录。

冻结样本的旧分数只能作基线，不能因版本更新就宣称提升。已知误配要写成剩余问题，不包装成全量质量通过。

---

## 十一、最终报告模板

```text
任务：仅 probe／全量重建／中断恢复
当前 session：
安装版本与唯一性：
备份路径：
probe：未运行／complete／complete-with-review／failed
probe foldId、Topics、Facts、writes、invalidReferences：
probe review / warnings：
jobId：
最终 status：
completedFolds / totalFolds：
acceptedUnits：
invalidReferences：
checkpoint / latestCheckpoint：
completedAt：
error / failure：
review.reasons / reviewUnits / coverageIncomplete / warningCount：
active state：bytes / SHA-256 / formatVersion / folds / Facts / Topics：
memory_recall 验收：
memory_related 验收：
read_seq_range 原文验收：
cue 验收：record-only／live、阈值、decision：
结构结论：未完成／进行中／通过／带审查通过
内容质量结论：单独列样本与剩余问题
异常与证据：
```

只有终态字段、active state 和原文闭环全部通过，才能把“结构与功能”写为完成；内容质量另列，不用一句“全部通过”覆盖。
