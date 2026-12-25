# DSH Continuity 5.1.25 安全自安装与升级指南

适用于🐋在本机安装、升级或回滚 Continuity。目标是：**任何时刻最多只有一个 Continuity 包、一个 Host 引用和一个客户端入口被加载；记忆格式升级与代码安装分开验收。**

本次目标版本与安装包：

```text
@theseus-whale/dsh-continuity@5.1.25
theseus-whale-dsh-continuity-5.1.25.tgz
```

## 5.0.x → 5.1.25：这次变了什么

群友手里的版本可能是 5.0.10，也可能是 npm 上的 5.1.17–5.1.21。5.1.x 换了记忆主体：**从逐块单行摘要（legacy fullseed）改为 Topic + Fact + 原始轮引用（`citation-shadow/v2`）**，旧 fullseed 索引不能直接变成新 Topic / Fact。因此：**从 5.0.x 升级并继续使用记忆，必须做一次全量 rebuild**；只装包、不启用新记忆则不需要。生成 prompt 在 5.1.5 定为 v31，之后没有再变；5.1.1–5.1.4 生成的记忆同样是旧 prompt（v28）的结果，升级后也要重建一次。各版本变化如下：

| 版本 | 变化 | 对升级的影响 |
|---|---|---|
| 5.1.0 | 记忆主体改为 Topic + Fact + 原始轮引用（`citation-shadow/v2`）；`memory_rebuild` 做一次全量重建；选择 Continuity 预设时自动登记当前 session | **5.0.x 用户必须全量 rebuild** |
| 5.1.1 | 显式 Fact 删除与 forgotten 语义排除（已被 5.1.2 的软遗忘取代） | 已被后续版本覆盖 |
| 5.1.2 | `memory_correction` 只负责修正；删除改为独立的 `memory_forget`（软遗忘一条 Fact 或整个 Topic 及其成员） | 工具表多一个工具；旧脚本里的 `action: delete` 不再存在 |
| 5.1.3 | 新增 `memory_restore`（先 `search` 再 `restore`，两阶段恢复软遗忘内容） | 工具表再多一个工具 |
| 5.1.4 | 每个工具有统一的中文 HELP，全部支持 `action="help"`；输出头显示真实检索耗时；页脚改为紧凑索引 | 验收以 `action="help"` 返回的文本为准 |
| 5.1.5 | 生成 prompt 升到 **v31**（Topic／Fact 改为最小充分命题、保留本质特征词、禁止自报统计）；Recall 展示从最多 3 条改为最多 4 条（最高分前 2 条 ＋ 分数带内最早／最晚各 1 条） | **从 5.1.1–5.1.4 升级需要全量 rebuild**；展示层仅是呈现变化 |
| 5.1.6／5.1.7 | 重建：Facts 结构错误带反馈重试；预算复核无效时保留原始 Facts；Topic 超限重试后以 `complete-with-review` 放行；全部折验证后一次原子提交 | 重建更稳，提交前失败不再留下部分写入 |
| 5.1.8 | **默认检索改为 cosine 与 BM25 等权 hybrid**；Recall τ 只判定最佳候选；help 要求 query 保留完整原句 | **老 overlay 必须手动迁移五个字段**（见 7.1），否则仍是旧的纯 cosine／0.9 配置 |
| 5.1.9／5.1.10 | 删除 39 个从任何运行时入口都不可达的旧实验模块与 mood 运行路径；恢复 `./memory/pre-turn` 导出，公开接口与 5.1.1 相同 | 无配置变化；`mood.jsonl` 等旧文件不再增长，数据保留 |
| 5.1.11 | 文档刷新：README／INSTALL／API 说明更新到当前事实；包内附带 4 份指南；面板阈值提示文字修正 | 无代码行为变化 |
| 5.1.12 | 面板：Cue δ 滑条范围改为 0–0.2；新增“Recall hybrid 权重”与“Cue hybrid 权重”两个滑条，保存即时生效；**权重默认值改为 Recall 0.65、Cue 0.8**（Cue：5.1.8–5.1.11 迁移出的 0.5 会让无关输入也通过 Cue 门槛；Recall：0.65 对整句查询零代价，关键词列查询只掉一个名次，0.7 以上关键词开始掉出展示）；`memory_recall` help 加强“用整句表达关系／语义” | 5.1.8–5.1.11 用户把 `hybridWeight` 改为 0.65、`cueHybridWeight` 改为 0.8（面板滑条或手改 overlay）；无记忆链变化 |
| 5.1.13 | **自动 Cue 只注入最佳 1 条**（不再连带四槽；`cueMaxHits = 2` 时第二条须自过 Cue τ 且 Topic 身份不同；不带最早／最晚槽）；**Cue τ 0.64 → 0.70、Cue δ 0.02 → 0.03** | 已有 `calibration` 的 overlay 由安装器迁移 τ／δ，或用面板滑条即时生效；手动 Recall 不变 |
| 5.1.14 | **规则提示 τ／δ 进入面板**（滑条保存即时生效；默认不变 0.56／0.06；规则提示保持纯余弦，无权重）；`rule-cue-log.jsonl` 记录当轮使用的 `tau`／`delta` | 无配置迁移：没有 `ruleCue.tau`／`delta` 的 overlay 继续用默认值；`ruleCue.mode`、`liveSessionIds` 仍手改；无记忆链变化 |
| 5.1.15 | **recall 与 cue 不再附带 TOP 5 排名块**；每条 Fact 命中自带原文 seq 引用；同一 Topic 的多条命中只写一遍 Topic；`memory_recall` 新增 `showMatches`（默认 false；true 时附候选排名，用于调阈值）；**规则提示 δ 默认 0.06 → 0.02**；`citationExpand` 标为旧参数 | 无配置迁移；没有写 `ruleCue.delta` 的 overlay 带宽自动变窄，已写的保持不变；工具输出变短，调用方式不变；无记忆链变化 |
| 5.1.16 | **Cue τ 默认 0.70 → 0.68**；**移除逐轮逐块摘要的后台 worker 及依附它的 coverage／backfill**（不再有每轮一次的 LLM 调用；`fullseedEnqueue`／`fullseedWorker`／`coverage` 被忽略） | 安装器只把仍等于旧默认值（0.64 或 0.70）的 `calibration.tau` 改为 0.68，面板里自己选的值不动；旧 fullseed 库停止增长；不改存储与生成 prompt，不需要 rebuild |
| 5.1.17 | **`session_log` 回到预设里**（5.0.0–5.1.16 只在 `legacyAbcK: true` 时注册，出厂预设没有它，工具汇总页也就没有这一行）；**记忆提示去重不再看时间**：同一条 Fact、或同一个 Topic 的提示还在上下文里就原样保留、不重注（Fact 对 Fact、Topic 对 Topic）；**规则提示的 30 分钟重复窗取消**，τ 默认值 0.56 → 0.66；**新增 `memory_settings`**（查看本 session 的开关与白名单成员，`enroll`／`release` 管理自己的名单项）；**修复重建后第一次压实丢折、`resume` 重跑已完成任务**，新增 `memory_rebuild` 的 `catchup` | 一条迁移：overlay 里 `ruleCue.tau` 仍等于 0.56 或 0.62 时改为 0.66（没有这个键的不写）；不改其他阈值、不需要 rebuild；旧 overlay 里的 `autoRecall.historyWindowMs`、`ruleCue.historyWindowMs` 被忽略。升级后看得出变化的地方：工具汇总页多出 `session_log` 与 `memory_settings`，上一轮的记忆提示不再在下一轮开头被撤掉，规则每轮重新评估 |
| 5.1.18 | **`session_log` 的 `grep` 输出更安静**：同一个模型步骤里的命中合并成一处、每处一行；只搜对话（用户、助手、工具调用、工具结果），运行环境快照、规则／记忆提示这类注入内容、系统提示和它自己以前的 grep 调用都不搜；时间改为短的本地时间，头行不再带完整 session id；新增 `order="newest"`（从新到旧）、`afterSeq`／`beforeSeq`（限定 seq 范围）、`roles`（只搜某几类）；没显示全时末行写明剩下的怎么取 | 没有迁移：不动 overlay 里的任何值，不改存储与生成 prompt，不需要 rebuild；只改 `grep` 的输出，`index`／`get`／`stats` 不变。升级后看得出变化的地方：同一句 `session_log grep` 返回的行数变少、每行时间是 `MM-DD HH:MM`、头行不再带 `session=`、末行不再只说“被截断” |
| 5.1.19 | **纯文档：本地小模型要在安装时下载**。记忆用的 `Xenova/bge-small-zh-v1.5` 包里不带，插件也不会自己下载：每台机器在启用记忆前下载一次四个文件（约 24.5 MB）并核对哈希，两份 overlay 的 `embeddingModel` 指向这个目录（3.5）。没有它就没有向量——插件能加载、工具都在、冷启动验收也能过，recall、自动提示、重建和折投影却在第一次算向量时才报错 | 没有迁移：不改代码，不动 overlay 里的任何值，不需要 rebuild。记忆已经在正常用的机器本来就备好了模型，不用重下；只装包、不启用记忆的机器可以不下 |
| 5.1.20 | **Fact 与 Topic 混排；前两条用同一条规则；自动提示不再有 margin 拦截；Cue δ 退出设置；cue 默认值 τ 0.66／权重 0.78；一个 Topic 只出一次**。Fact 与 Topic 在同一个顺位里排名（此前两族分开排，只出最高分更高的一族）。手动 recall 与自动提示的前两条规则相同：1 选是全场最高分且过 τ；2 选是顺位上下一条过 τ、且和 1 选不在同一个 Topic 的候选，种类不限（Topic 命中带全部成员 Fact），同 Topic 的跳过、没有就不出、不补低分。自动提示：第二名贴近 1 选不再挡掉整条提示（`ambiguous-margin` 取消），Cue δ 不再是设置项（面板没有滑条，旧 overlay 里的值原样保留、不读不写），`cueMaxHits` 默认 2。手动 recall：第 2 条也要过 Recall τ（此前只判 1 选），最早／最晚两条仍只看 0.04 分数带。一个 Topic 只出一次：分数带里的最早／最晚条若与已展示的命中同属一个 Topic，就并进那条——Topic 行还有别的成员 Fact 时取代那个 Fact 命中，否则不展示；合并掉的位不补，结果里没有重复的 Topic 或 Fact，也没有占位行 | 安装器沿用 5.1.12、5.1.16 的先例，只动仍等于旧默认值的值：`calibration.tau` 仍是 0.64、0.68 或 0.70 时改到 0.66（`status` 不变，面板上自己选的值保留）；五个 hybrid 字段照写，其中 `cueHybridWeight` 写 0.78；不再写 `calibration.delta`。不改存储格式与生成 prompt，不需要 rebuild。已写 `cueMaxHits: 1` 的 overlay 仍只出 1 条；没写的从本版起出 2 条 |
| 5.1.21 | **退役机制的代码离开包；每轮的规则／习惯注入保留**。删除的是：线头工具（`continuity`，save／load／tag 等 12 个动作）与标签系统；A/B/C/K 回忆与它的工具（`recall`、`recall_exact`、`memory_repair`、`concept_trial`、`concept_propose`）、B+C 回忆；刻面索引；抽取预处理；4.13 的机械摘要；历史图；学习／训练实验。共 87 个模块和 3 个模板。这些在出厂预设下本来就运行不到——线头工具要 `legacyAbcK: true` 才注册，出厂预设写的是 `false`，所以 5.0.0 起就建不出一个线头——指南里它们只以“旧工具”出现。保留的是每轮注入：`rules.md`／`habits.md` 的摘要与全文（首轮、文件改动后、被折叠后重新给）、关键词选中的技能正文、分叉提醒、规矩体积守卫。它的开关由 `threads.inject` 改名为 `injection.enabled`（预设默认开；`threads.pin`、`threads.pointersOnly` 不再读）。记忆主链——recall、自动提示、规则提示、unified fold、重建——的代码没有变 | 不改存储格式与生成 prompt，不需要 rebuild，不动 overlay 里的任何值，安装器没有新的迁移。**公开接口有变化**：`package.json` 的 `exports` 从 84 个子路径减到 46 个，删掉的 38 个随各自的模块一起走（其中有 5.1.10 恢复过的 `./memory/pre-turn`）；包里、测试和面板都没有用到它们，自己写过脚本去 `import` 这些子路径的要改，要保留只能停留在 5.1.20。十个已注册工具、它们的 schema 与 help、面板用的两个路由不变。旧机制留下的文件不再读也不再写，归档办法见第八节末尾 |
| 5.1.22 | **修复：5.1.21 里继承式摘要一执行就抛错，压缩从不成功**。5.1.21 删 4.13 机械摘要时，把 `summarize()` 里读来源头的那一行（`const header = this.headers.get(agent);`）一并删掉了，下面三处使用还在。从此每一次最后要靠继承式摘要的压缩都抛 `ReferenceError: header is not defined`——citation 折关着（随包 overlay 的默认值）、这个会话不在它的名单里、这一段里没有它用得上的东西、或者折自己失败后交回——什么都没被压缩，会话一直涨到 provider 拒绝请求。citation 折开着并且每次都成功的会话不受影响。本版把这一行加回去。没有丢内容：失败的压缩只写下开始标记和一个带错误的结束标记，不替换任何内容；升级后的下一次压缩照常进行 | 只改 `src/engine.mjs` 的这一行；不改存储格式与生成 prompt，不需要 rebuild，不动 overlay 里的任何值，安装器没有新的迁移。在 5.1.21 上涨过了上下文上限的会话，升级后的第一次压缩检查会去压缩它——只要 provider 接受摘要那一次调用（它的输入只是被压缩那一段的预览）。识别与处理见第九节“压缩从不成功” |
| 5.1.23 | **适配 DSH 0.3.0-rc.3**：七项 DSH peer 范围改为 `>=0.3.0-rc.3 <0.4.0`；面板工具目录改用 `ToolsService.getAll(scope)`，保留旧 `schemas(scope)` 防御回退；PTC 预设包改为 `@deepseek-ai/dsh-tool-registry-ptc`，native registry 继续由 `dsh-base` 提供。压缩继续继承 Host 的 answered route → request header → agent options 路由及初始 system 保护，不另写路由或压缩算法 | 只改 Host 适配层与预设；不改记忆生成、存储、检索、排名和 overlay，不需要 rebuild 或迁移。PTC 直接目录只显示 `run_code`，程序 bindings 不冒充直接工具 |
| 5.1.24 | **修 01-facts 无前缀 Facts 恢复、重试去重、probe 超时/取消/单飞互斥与 rebuild/probe 大快照驻留（4GB OOM）**：干净 `[Facts]` 裸行从第 2 次重试起逐字补 `[Fact N]` 编号并记 `fact-prefix-normalized` 复核；第 3 次非截断重试改为纯格式转换 prompt；所有阶段按 `(prompt, chunk, maxTokens)` 去重，绝不发送字节相同请求；probe 内部预算默认 600000ms、工具上限 900000ms，超时/取消中止底层模型流；rebuild 活跃拒绝 probe（`rebuild-in-progress`），同会话重复 probe 拒绝（`probe-in-progress`）；v31 不再向 generator 传全量 `events/chunks` 并及时释放快照与重复 state 解析；resume 复用 staged 前缀、不覆盖旧 attempts、记录 `originModel`／`mixedProviders`／`lastResumedWith` | 只改重建与 probe 执行层；**不改** v31 prompt、`citation-fold-shadow-v31-identity`、`citation-unit/v3`、`alignment-v2`、`citation-shadow/v2`、检索/排名和 overlay，**不需要 rebuild 或迁移**。5.1.23 失败或中断的 v31 job 升级后直接 `resume` 原 jobId 即可复用已完成折的 staging |
| 5.1.25 | **长会话优化**。在 DSH 0.3.0-rc.4 上使用只读事件快照，逐折生成输入。备份在工作线程逐帧校验，默认每个主目录间隔 60 分钟。缓存一份已校验的只读记忆，分批载入原文索引。兼容独立的 `Facts` 标题。 | 从 5.1.23 或 5.1.24 升级无需重建或迁移。旧的 v31 未完成任务可用原 jobId 恢复。 |

必须退役的旧包名：

```text
dsh-continuity
```

## 先看这里：这次为什么需要 rebuild

5.1.25 的记忆主体是 **Topic + Fact + 原始轮引用**，不是 5.0.x 的逐块单行摘要。旧 fullseed 索引不能直接变成新 Topic / Fact，因此：

| 当前情况 | 代码安装后是否需要全量 rebuild | 说明 |
|---|---:|---|
| 4.12.9／5.0.x → 5.1.25，并继续使用新记忆 | **需要** | 从当前 session 的原始历史生成 citation-shadow/v2；旧 fullseed 保留作回滚，不手改旧 JSON |
| 只安装包，不启用新记忆 | 不需要 | 终点是冷启动验收，不自动 probe／start |
| 只修改 recall／cue 阈值或规则文件 | 不需要 | 这些不是记忆格式变更 |
| 5.1.1–5.1.4（生成 prompt v28）→ 5.1.25 | **需要** | 生成 prompt 已升到 v31；旧 state 可读但内容是旧 prompt 的结果；旧 job 为 `incompatible-job`，走 probe → 新 start，不 resume |
| 5.1.5 及以后（已是 v31）→ 5.1.25 | 不需要 | 不改存储格式与生成 prompt；从 5.1.7 或更早升级还需迁移 7.1 的五个 hybrid 字段 |
| 5.1.23／5.1.24 → 5.1.25（含 rebuild failed／OOM 中断现场） | 不需要 | promptVersion／schema／alignment／存储格式与 overlay 全不变；**不要新 start**。直接 `memory_rebuild({ action: "resume", jobId: "<原jobId>" })` 复用已完成折的 staging，旧 attempts 文件不覆盖，中断残留的 `running` 会在状态查询后 reconcile 为 `interrupted` 并允许续跑 |
| 实验 shadow → 正式 5.1.25 | 不承诺直接续用旧 job | 先核对 schema、promptVersion 和 active state；旧 running／failed job 不得盲目 resume |

**“5.0.x 升级后需要 rebuild”指新记忆启用流程，不是每轮维护，也不是每次启动都重建。**重建期间由🐋持续值守，完整流程见《Memory-Rebuild-5.1.25-安全操作与值守指南》。

---

## 一、不可违反的规则

1. **先完整关闭，再修改安装。**关闭所有使用该 profile 或同一 `.dsh` 数据目录的 DSH、Harness 和 Host 进程；不在运行中覆盖 `node_modules`。
2. **先备份，再改动。**备份 profile 和 `~/.dsh/continuity`；绝不删除原始 session、历史、旧索引、`rules.md` 或 `habits.md`。
3. **先检查旧 job。**已有 `queued / running / cancelling` 重建时，不升级、不并发 start；先按重建指南处理到明确终态。
4. **只使用指定包。**使用审核过的本地 `.tgz`；禁止 `npm update` 和 `latest`。
5. **只允许新包名。**依赖、lockfile、profile bundles 和前端请求中不得再出现旧 `dsh-continuity`。
6. **一次只改一层。**不要同时升级插件、改 provider、换模型、改鉴权和调阈值。格式升级所需的 rebuild 单独作为下一阶段。
7. **安装成功不等于记忆升级成功。**冷启动验收通过后才能 probe；新记忆必须通过 rebuild 与原文回读验收。
8. **异常即停。**重复插件、版本不符、工具重复、Host 服务缺失、401、非法引用时，不反复重装或重建。
9. **不发布、不推送。**自安装不包含 `npm publish`、git commit 或 git push。
10. **不泄露凭据。**不把 API Key 写入 overlay、日志或截图；provider 凭据由 DSH 自己管理。
11. **不无差别杀进程。**只关闭确认属于相关 DSH／Host 的进程，不对全部 `node.exe` 强制结束。
12. **装好包不等于记忆可用。**本地小模型 `Xenova/bge-small-zh-v1.5` 包里不带，插件也不会自己下载：每台机器在启用记忆前下载一次四个文件并核对哈希（3.5）。缺了它，安装验收照样能过，只是没有向量。

### 🐋的执行边界

如果🐋运行在待升级的 DSH 内，它不能亲自完成“关闭自己 → 离线安装 → 冷启动”的全过程：

1. 🐋完成只读预检、备份和命令准备。
2. 用户或独立外部执行器关闭 DSH 并完成离线切换。
3. 冷启动后，🐋继续做唯一性、版本、工具、面板和功能验收。
4. 不启动无人监督的后台安装进程冒充安全自动化。

---

## 二、准备变量

以下使用 Windows PowerShell。替换为本机真实路径，并在同一个 PowerShell 窗口执行：

```powershell
$ProfileRoot = 'C:\Users\<你的用户名>\.dsh\profiles\desktop'
$Package = 'C:\path\to\theseus-whale-dsh-continuity-5.1.25.tgz'
$ExpectedVersion = '5.1.25'
$ModelRoot = Join-Path $env:LOCALAPPDATA 'dsh-models\Xenova\bge-small-zh-v1.5'

if (-not (Test-Path -LiteralPath $ProfileRoot -PathType Container)) {
  throw "Profile 不存在：$ProfileRoot"
}
if (-not (Test-Path -LiteralPath $Package -PathType Leaf)) {
  throw "安装包不存在：$Package"
}
Set-Location -LiteralPath $ProfileRoot
```

最后一行是本地小模型要放的目录，3.5 会用到；想放在别处就改这一行。确认当前目录确实是 DSH profile：

```powershell
Get-Location
Get-Content -Raw -LiteralPath (Join-Path $ProfileRoot 'package.json') |
  ConvertFrom-Json |
  Select-Object -ExpandProperty dsh
```

没有 DSH profile 配置就停止，不在源码目录、桌面或用户根目录试装。

---

## 三、安装前预检与备份

### 3.1 记录当前包和引用

```powershell
npm ls dsh-continuity @theseus-whale/dsh-continuity --all
```

`npm ls` 在包缺失或依赖异常时可能返回非零；保留输出，不用反复安装覆盖现场。

```powershell
node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));console.log(JSON.stringify({dependencies:p.dependencies,devDependencies:p.devDependencies,bundles:p.dsh?.profile?.bundles},null,2))"
```

检查：

- 新旧包名是否同时存在；
- `dsh.profile.bundles` 是否重复引用；
- 是否有 `file:` 指向旧 tgz 或实验源码；
- 是否有嵌套副本；
- 是否存在 `@local/*-lab`、preset probe 等测试插件。它们不是 Continuity 5.1.25 的组成部分，不能用其输出替代正式工具验收。

### 3.2 检查旧重建任务

在每个已授权、准备升级的 session 中调用：

```text
memory_rebuild({ action: "status" })
```

- `none / complete / complete-with-review / failed / cancelled / interrupted`：记录 jobId 和状态，不自动处理旧 failed／interrupted。
- `queued / running / cancelling`：停止升级流程，先按重建指南处理；不得通过重启或覆盖包“清掉”任务。

### 3.3 核对安装包哈希

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath $Package
```

与本次发布随附的 `SHA256SUMS.txt` 对照。哈希不一致就停止，不使用另一个 shadow 包的哈希代替。

### 3.4 完整关闭后备份

```powershell
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Backup = Join-Path $env:USERPROFILE "DSH-continuity-backups\$Stamp"
$ContinuityHome = Join-Path $env:USERPROFILE '.dsh\continuity'

New-Item -ItemType Directory -Path $Backup -Force | Out-Null
Copy-Item -LiteralPath $ProfileRoot -Destination (Join-Path $Backup 'profile') -Recurse -Force
if (Test-Path -LiteralPath $ContinuityHome -PathType Container) {
  Copy-Item -LiteralPath $ContinuityHome -Destination (Join-Path $Backup 'continuity') -Recurse -Force
}
Write-Host "备份位置：$Backup"
```

备份未完成、空间不足或复制报错时停止。保留备份目录，不覆盖上一次已知良好备份。

### 3.5 准备本地小模型（每台机器一次）

Continuity 的记忆靠本地的小模型 `Xenova/bge-small-zh-v1.5` 算向量：Fact 和 Topic 的向量、`memory_recall` 的 query 向量、自动提示的匹配、`memory_rebuild` 与 `catchup`、修正与恢复、压缩后的折投影，都要用它。**npm 包里不带这个模型，插件也不会自己下载。**所以装好包还不算完：每台机器在启用记忆前要把四个文件（共 24,451,050 字节，约 24.5 MB）下载一次、核对哈希，再把两份 overlay 的 `embeddingModel` 指向这个目录。几个 profile 可以共用同一个目录。

没有它时会发生什么，先说清楚，免得装完才发现——**检查发生在第一次算向量的时候，不在启动时**，所以第六节的冷启动验收看不出模型缺失：

- overlay 里没写 `embeddingModel`：预设的默认值是 `./models/Xenova/bge-small-zh-v1.5`，指向安装目录里一个包里根本没有的目录。第一次算向量时报 `memory embedder: local Xenova model is incomplete; obtain Xenova/bge-small-zh-v1.5 before enabling memory features (missing: config.json, tokenizer.json, tokenizer_config.json, onnx/model_quantized.onnx)`。
- 写了绝对路径，但目录里缺文件或文件没下完：同一条报错，只列缺的那一个，例如 `memory embedder: local Xenova model is incomplete; obtain Xenova/bge-small-zh-v1.5 before enabling memory features (missing: onnx/model_quantized.onnx)`。检查只看文件在不在，所以下完要核对哈希。
- 写成了相对路径（开头没有 `./`）：报 `memory embedder: provide an absolute local directory for Xenova/bge-small-zh-v1.5; see INSTALL.md`。

三种情况结果一样：没有向量，recall、自动提示、重建和折投影都跑不了。`read_seq_range`、`read_raw_chunk`、`session_log` 读的是会话原文，不需要模型，照常可用。“默认是关着的”说的是要不要给某个会话启用记忆；模型是启用之前就得备好的东西。

目录放哪里：任何**绝对路径**都行，只有两处不要放——profile 的 `node_modules` 里（每次安装、升级都会被替换），和 `~/.dsh/continuity` 下（会话守卫会拦住🐋的文件工具，下载命令写不进去）。本指南用 `%LOCALAPPDATA%\dsh-models\Xenova\bge-small-zh-v1.5`，也就是第二节里的 `$ModelRoot`；想放别处就改 `$ModelRoot`。路径里有空格或中文都可以。

模型是 `Xenova/bge-small-zh-v1.5`，revision 固定为 `75c43b069aac4d136ba6bc1122f995fedcfd2781`。四个文件：`config.json`（716 字节）、`tokenizer.json`（439,125 字节）、`tokenizer_config.json`（367 字节）、`onnx/model_quantized.onnx`（24,010,842 字节）。下载并核对（PowerShell。官方地址 `huggingface.co` 连不上时，把 `$Base` 那一行的域名换成 `hf-mirror.com`，路径相同。镜像只是转发同一个仓库的文件，下载后照样核对哈希，所以走哪个域名都不影响安全）：

```powershell
$ModelRoot = Join-Path $env:LOCALAPPDATA 'dsh-models\Xenova\bge-small-zh-v1.5'
$Revision = '75c43b069aac4d136ba6bc1122f995fedcfd2781'
$Base = "https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/$Revision"  # unreachable: use https://hf-mirror.com instead
$ProgressPreference = 'SilentlyContinue'
New-Item -ItemType Directory -Force -Path (Join-Path $ModelRoot 'onnx') | Out-Null
foreach ($File in @('config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx')) {
  Invoke-WebRequest -Uri "$Base/$File" -OutFile (Join-Path $ModelRoot ($File -replace '/', '\')) -UseBasicParsing -ErrorAction Stop
}

$Expected = [ordered]@{
  'config.json' = 'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f'
  'tokenizer.json' = '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26'
  'tokenizer_config.json' = 'e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a'
  'onnx/model_quantized.onnx' = '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc'
}
foreach ($File in $Expected.Keys) {
  $Actual = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $ModelRoot ($File -replace '/', '\'))).Hash.ToLower()
  if ($Actual -ne $Expected[$File]) { throw "model file hash mismatch, delete it and download again: $File ($Actual)" }
}
Get-ChildItem -LiteralPath $ModelRoot -Recurse -File | Select-Object Name, Length
```

哈希对不上就不要用：多半是没下完。把那个文件删掉重下，四个都对了才往下走。revision 写死在地址里，只要上游仓库不删这个版本，下到的就是这四个文件。维护者在 2026-12-03 从镜像下载过一遍，四个文件哈希一致，并用包里的 embedder 代码加载成功（512 维）；官方地址在维护者的网络下连不上，所以指南同时写了镜像。

已经在正常用记忆的机器（例如从 5.1.18 升级）不用重下：模型本来就在，核对一遍哈希即可。

---

## 四、干净升级

### 4.1 移除旧包名

在已关闭 DSH 的 profile 根目录执行：

```powershell
Set-Location -LiteralPath $ProfileRoot
npm uninstall dsh-continuity --ignore-scripts --no-audit --no-fund
```

检查 profile `package.json`，确保旧引用不存在：

```text
dependencies.dsh-continuity
devDependencies.dsh-continuity
dsh.profile.bundles 中的 dsh-continuity
```

不要误删 `@theseus-whale/dsh-continuity`。

`cordis.patch.yml` 中下面的写法正常：

```yaml
- id: dsh-continuity
  name: '@theseus-whale/dsh-continuity'
```

`id` 是稳定 patch 行标识，不能为了“看起来对齐”而修改它。

### 4.2 安装唯一的新包

```powershell
npm install "$Package" --ignore-scripts --no-audit --no-fund
```

不要添加 `--force`，不要用 `--legacy-peer-deps` 绕过错误。出现 peer dependency 错误时保留完整输出并停止。

### 4.3 保证 profile 只引用 scoped 包

`dsh.profile.bundles` 应恰好包含一次：

```text
@theseus-whale/dsh-continuity
```

若安装器没有修正该字段，先确认备份，再只编辑这一处引用；不修改 overlay 或会话数据。

---

## 五、启动前硬性验收

### 5.1 引用唯一

```powershell
node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));const bundles=p.dsh?.profile?.bundles??[];const deps={...p.dependencies,...p.devDependencies,...p.optionalDependencies};if(Object.hasOwn(deps,'dsh-continuity')||bundles.includes('dsh-continuity'))throw Error('旧 dsh-continuity 仍存在');if(!Object.hasOwn(deps,'@theseus-whale/dsh-continuity'))throw Error('新 scoped 依赖缺失');if(bundles.filter(x=>x==='@theseus-whale/dsh-continuity').length!==1)throw Error('新 scoped bundle 必须恰好出现一次');console.log('profile package identity: OK')"
```

### 5.2 实际版本正确

```powershell
$env:EXPECTED_VERSION = $ExpectedVersion
node -e "const fs=require('fs');const path=require('path');const file=path.join('node_modules','@theseus-whale','dsh-continuity','package.json');const p=JSON.parse(fs.readFileSync(file,'utf8'));if(p.name!=='@theseus-whale/dsh-continuity')throw Error('包名错误：'+p.name);if(p.version!==process.env.EXPECTED_VERSION)throw Error('版本不符：'+p.version);console.log(p.name+'@'+p.version)"
```

```powershell
npm ls dsh-continuity @theseus-whale/dsh-continuity --all
```

### 5.3 旧目录不直接删除

```powershell
$LegacyDir = Join-Path $ProfileRoot 'node_modules\dsh-continuity'
if (Test-Path -LiteralPath $LegacyDir) {
  Write-Host "仍存在旧目录：$LegacyDir"
}
```

只有 profile 与 lockfile 已无旧引用时，才把残留目录移动到备份：

```powershell
if (Test-Path -LiteralPath $LegacyDir) {
  Move-Item -LiteralPath $LegacyDir -Destination (Join-Path $Backup 'legacy-dsh-continuity')
}
```

---

## 六、第一次冷启动：只验收安装

完整冷启动，不用热更新代替。依次检查：

1. 插件列表只有一个 Continuity，版本为 `5.1.25`。
2. Cordis 树只有一个 Continuity 实例，引擎正常挂载。
3. 工具目录中以下工具各出现一次：
   - `memory_recall`
   - `memory_related`
   - `memory_rebuild`
   - `memory_correction`
   - `memory_forget`
   - `memory_restore`
   - `read_seq_range`
   - `read_raw_chunk`
   - `session_log`（5.1.17 起）
   - `memory_settings`（5.1.17 起）
4. 面板可打开，“工具汇总”、Recall τ／Cue τ 两个阈值，以及“Recall hybrid 权重”“Cue hybrid 权重”两个滑条可见（5.1.12 起；两个权重滑条各带“余弦 x% · BM25 y%”读数），以及“规则提示 τ”“规则提示 δ”两个滑条（5.1.14 起；δ 滑条范围 0–0.2；规则提示没有权重滑条；5.1.15 起其默认值为 0.02）。面板上一共六个数值，**不应再有 Cue δ 滑条**（5.1.20 起移除；仍有着说明加载的是 5.1.19 及以前）。再调用一次 `memory_recall({ action: "help" })`：返回文本应包含“默认将 cosine 与 BM25 加权融合”“最多 4 条”“用一句完整的话写出要找的关系或语义”“showMatches=true”，这是 5.1.17 起的说明；若仍是旧文本（例如还写着“等权融合”或 `citationExpand` 的旧说明），说明加载的不是 5.1.17 及以后的版本。再调用一次 `session_log({ action: "help" })`：返回文本应以“grep：query 是至少 2 个字符的字面文本”开头，并包含“同一步里的命中合并成一处”“要看最近的用 order=newest”——这两句是 5.1.18 加的，没有它们说明加载的还是旧的 grep；面板“工具汇总”里应有 `session_log` 一行（5.1.17 起；5.0.0–5.1.16 的预设没有注册它，所以没有这一行）。5.1.20 起自动提示可以同时带一条 Fact 命中和一条 Topic 命中（Fact 与 Topic 同一个顺位），且第二名贴近时不再整条不出现；`memory_recall` 的 help 应包含“Fact 与 Topic 在同一个顺位里排名”。安装后新产生的 decision 里不再有 `ambiguous-margin`（旧日志里的条目是历史），升级后仍新出现它，说明加载的是 5.1.19 及以前。再调用一次 `memory_settings({ action: "show" })`：只读，返回本 session 的开关状态与白名单成员，不需要也不应该去读配置文件（会话守卫会拦）。
5. 控制台没有：
   ```text
   duplicate factory registration
   bundle executed twice without invalidate
   ```
6. Network 只请求：
   ```text
   @theseus-whale/dsh-continuity/client.js
   ```
   不得同时请求旧 `dsh-continuity/client.js`。
7. 未授权 session 不出现 Continuity memory cue、Rule Cue 或规则／习惯 carrier。
8. `runtime-context`、`skill-catalog`、`time-context` 是 DSH 基础上下文，不误判为 Continuity。
9. 要启用记忆时，本地 BGE 检查通过（5.1.19 起写明做法）。上面 1–8 项在有模型、没模型的机器上表现完全一样，所以模型要单独查。先确认 3.5 的四个文件哈希都对，再执行下面三行：它是一个独立的 Node 进程，让包自己的 embedder 把四个文件加载一遍，不影响 DSH。
   ```powershell
   $env:CONTINUITY_PKG = Join-Path $ProfileRoot 'node_modules\@theseus-whale\dsh-continuity'
   $env:MODEL_DIR = $ModelRoot
   node --input-type=module -e "const { pathToFileURL } = await import('node:url'); try { const { createBgeEmbedder } = await import(pathToFileURL(process.env.CONTINUITY_PKG + '/src/turn-ping/host-adapters.mjs').href); const vector = await createBgeEmbedder({ model: process.env.MODEL_DIR })('model check', 'query'); if (vector.length !== 512) throw new Error('dimensions: ' + vector.length); console.log('BGE check OK: 512 dimensions') } catch (error) { console.error('BGE check failed: ' + error.message); process.exit(1) }"
   ```
   输出 `BGE check OK: 512 dimensions` 即通过，证明四个文件能被这个 profile 的运行环境加载；输出以 `BGE check failed:` 开头就是没通过，后面跟着的原因是 3.5 列出的报错之一。端到端的证明仍是重建之后在这个会话上做一次真实的 `memory_recall`。只装包、不启用记忆的，这一项可以跳过。

任何一项失败：停止，不进入 overlay 启用或 rebuild。

`session_log` 是 5.1.17 起回到预设的只读工具，5.1.18 起 `grep` 的输出更安静：`action="grep"` 按字面关键词（至少 2 个字符、不分大小写、不是正则）只检索当前会话原文里的对话——用户说的话、助手的回复与工具调用、工具结果；运行环境快照、规则提示、记忆提示这类注入内容不搜，系统提示不搜，它自己以前做过的 grep 调用也不搜（否则每次搜索都会搜到上一次搜索的参数）。同一个模型步骤里的命中合并成一处、每处一行，带 seq、角色、本地时间和片段；默认按时间先后给最早的 20 处（最多 100 处），要看最近的用 `order="newest"`，`afterSeq`／`beforeSeq` 限定 seq 范围，`roles` 只搜某几类（`user`、`assistant`、`tool-call`、`tool`，另有可选的 `gist`、`developer`）；没显示全时末行写明剩下的怎么取。`context` 0–10 附每处前后各 N 条对话的一行预览，先用 0 看位置，再用 `get` 读完整事件；它搜的是会话原文，不是 Topic／Fact 记忆主链，不替代 `memory_recall`；`memory_search` 不是本包工具。如果其他插件提供 `memory_search`，验收正式 recall 时要识别其来源并隔离干扰，不能用它代替 `memory_recall`。

---

## 七、启用 citation 记忆的安全配置

公开默认仍为 off。完成安装与冷启动验收后，在目标会话选择 Continuity，Host 会**自动把当前 sessionId 合并进两份 overlay 的 `sessionIds`，并同步更新运行中的 allowlist**，不需要额外确认、手动编辑 JSON 或再次重启。重复选择是幂等的；只修改 `sessionIds`，其他配置与 citation state 不变。

仅当两份 overlay 都已 `enabled: true` 时自动授权；`sessionIds: []` 也可用于首次启用。缺文件、disabled 或 `autoEnroll: false` 时保持 off。第二份写入失败会回滚第一份。以下是用于理解配置和必要人工核对的示例；只有手工修改 overlay 时才需要备份并冷启动，不要把真实 session ID、模型路径或凭据写入分享包。

### 7.1 `local/memory-resonance.json`

以下是**新装或转入 citation-only**的最小示例。已有 overlay 先备份，再逐项合并，不整段覆盖无关配置：

```json
{
  "enabled": true,
  "mode": "opt-in",
  "boundaries": {
    "allowDefaultEnable": true,
    "allowLiveInjection": false
  },
  "provider": "deepseek-official",
  "model": "deepseek-flash",
  "embeddingModel": "<绝对本地模型目录>",
  "sessionIds": ["<当前 session ID>"],
  "citationShadow": {
    "enabled": true,
    "cueEnabled": true,
    "cueMode": "record-only",
    "rankBy": "hybrid",
    "hybridWeight": 0.65,
    "topicWeight": 0.35,
    "cueRankBy": "hybrid",
    "cueHybridWeight": 0.78,
    "recallTau": 0.55,
    "calibration": {
      "status": "un-calibrated",
      "tau": 0.66
    }
  }
}
```

说明：

- `sessionIds` 必须显式列出，不会自动扩展到所有会话。
- 初次升级关闭 legacy fullseed worker，避免旧逐轮摘要与新管线并行写入。
- `allowLiveInjection: false` 与 `record-only` 用于重建和检索验收；此时只记录 cue，不向模型上下文自动注入。
- `embeddingModel` 填 3.5 里的模型目录（绝对路径，即 `$ModelRoot`）；`unified-fold.json` 及其 `citationShadow` 里也填同一个。目录必须包含 `config.json`、`tokenizer.json`、`tokenizer_config.json`、`onnx/model_quantized.onnx`。模型权重不随包提供，插件也不会自己下载——不写这个键，用的是预设里指向安装目录的默认路径，那里没有文件，第一次算向量就会报 3.5 列出的错。
- `provider` 与 `model` 使用 DSH Host 已有配置；不添加 `credentials`、endpoint 或插件专用 API Key。
- `0.55 / 0.66` 是当前验证起始值（Cue τ 自 5.1.20 起为 0.66，Cue 权重 0.78），不是所有会话永久最优值。先保留，完成样本评测后再调。
- **从 5.1.7 或更早版本升级：**已有 overlay 里显式写的 `rankBy`、`hybridWeight`、`topicWeight`、`cueRankBy`、`cueHybridWeight` 会覆盖包默认值，升级包不会替你改。先备份，再只把这五个字段改成上面的值（`rankBy = "hybrid"`、`hybridWeight = 0.65`、`topicWeight = 0.35`、`cueRankBy = "hybrid"`、`cueHybridWeight = 0.78`（5.1.12–5.1.19 为 0.8）；两个权重都不是 5.1.8 时的 0.5，原因见变更表 5.1.12），其余配置原样保留，改完冷启动。未迁移的表现是短关键词查询仍像旧版一样漏掉已知记忆；Cue 权重停在 0.5 的表现是无关输入也频繁触发自动注入；Recall 权重停在 0.5 则关键词式 query 更容易牵出无关高分命中。迁移字段本身不需要 rebuild（但 5.1.1–5.1.4 用户的全量 rebuild 是另一件必做的事，见前表），也不要靠调低 Recall τ 补救。**5.1.20 的两条默认值变化：**Cue τ `0.66`、Cue 权重 `0.78`（此前 0.68、0.8）。安装器把仍是旧默认值的 `calibration.tau`（0.64、0.68、0.70）改到 0.66，`calibration.status` 不变，面板上自己选的值保留；`cueHybridWeight` 随五个 hybrid 字段一起写成 0.78。Cue δ 不再是设置项：面板没有滑条，旧 overlay 里的 `calibration.delta` 原样保留、不读不写，安装器也不再写它。

### 7.2 `local/unified-fold.json`

需要后续压缩折自动进入新记忆时，配置同一 session 与模型：

```json
{
  "enabled": true,
  "sessionIds": ["<当前 session ID>"],
  "providerId": "deepseek-official",
  "model": "deepseek-flash",
  "embeddingModel": "<绝对本地模型目录>",
  "citationShadow": {
    "enabled": true,
    "embeddingModel": "<绝对本地模型目录>"
  }
}
```

observer 消费 Host 已返回的折叠摘要，不为“想起”额外发起 LLM 调用；它会计算 Fact 与 Topic 向量。没有有效 Topic／引用结构时记录缺口，不把普通摘要伪造成 citation 结果。

修改 overlay 后再次冷启动，检查面板 recent error 与：

```text
~/.dsh/continuity/gate-errors.jsonl
~/.dsh/continuity/turn-ping-prestep-debug.jsonl
```

Host rebuild service、provider、embedder 或 sessionQuery 任一不可用，都先修安装与配置，不用 probe 反复试探。

---

## 五之补充：5.1.23 rebuild 失败或 4GB OOM 后升到 5.1.25 的原地恢复

适用于 5.1.23 在 rebuild 期间出现以下两类事故的机器（例如 102 折任务在第 26 折因 6 行无编号 Facts 三次失败、或宿主进程 4GB V8 堆耗尽退出码 134）：

1. **先确认数据边界**：5.1.23 在全部折内存校验通过并原子提交前**不会部分写** `citation-shadow/state.json`；rebuild 失败或进程 OOM 退出不会破坏已提交的旧 state，也不会重写 session 原始历史（raw 只追加）。已完成折的 staging（`citation-rebuild-jobs/<jobId>/folds/`）和 attempts 证据都在磁盘上。
2. **正常退出 DSH**：窗口关闭或托盘 Quit，确认任务管理器里没有 `DeepSeek Harness` 进程；不要强杀正在写盘的进程。
3. **可选备份**：把 `~/.dsh/continuity/sessions/<sessionId>/turn-ping/citation-shadow/citation-rebuild-jobs/<原jobId>/` 整个目录复制到备份位置（保留现场，不删除、不手工改 `job.json` 或 staging JSON）。
4. **冷安装 5.1.25**：按本指南第二节用 `theseus-whale-dsh-continuity-5.1.25.tgz` 安装并核对版本为 `5.1.25`，然后正常启动 DSH 回到同一个 session。
5. **核对后直接 resume 原 job，不要新 start、不必先 probe、不换模型**：

```text
memory_rebuild({ action: "status", jobId: "<原jobId>" })
memory_rebuild({ action: "resume", jobId: "<原jobId>" })
```

- 若状态仍是 `failed`／`cancelled`／`interrupted`（5.1.23 留下的 `running` 落盘状态在查询时会自动 reconcile 为 `interrupted`），且 `promptVersion` 为 `citation-fold-shadow-v31-identity`，`resume` 会直接受理。
- **staging 前缀零 provider 调用复用**：cacheKey（sourceViewSha256、previousContextHash、promptVersion、alignment、schema、forgotten 摘要）匹配的连续前 N 折直接读 staging，不重跑模型（例如前 25 折不会重跑）。
- **证据不覆盖**：每次运行的 attempt 文件名带当次 `executionId`，resume 产生的新 attempts 用新文件名追加，5.1.23 的旧 attempt 文件逐字节保留。
- **不要中途换 provider／model**：同一模型原地 resume 会得到 `originModel` 与 `model` 一致、`mixedProviders: false`。若明确决定换模型续跑，任务仍可完成，但会如实标记 `mixedProviders: true` 并记录 `originModel` 与 `lastResumedWith`，最终报告里必须写明这是混合模型产物。
- **`fact-prefix-normalized` 是预期复核标记，不是失败**：若某折模型仍只给 `[Facts]` 或 `Facts` 下无编号裸行，5.1.25 从第 2 次尝试起逐字补 `[Fact N]` 编号（不改写句子文本），该折以 `complete-with-review` 接受，job 的 `review.reasons` 会带 `fact-prefix-normalized`、projection 带 `factPrefixNormalization`（mode 为 `single-line` 或 `terminated-lines`）。验收时抽查这些折的 Fact 文本是否确实逐字来自该折原文即可。
- **本版对 OOM 的防护**：v31 生成器不再接触全量 `events/chunks`（只吃当前折的 `turnDocs/sourceView`）；probe 选完单折后立即脱离全量快照作用域；rebuild 两遍之间和写盘前主动释放全量 plans/events/chunks；写盘校验复用 `replaceCitationFoldProjections` 已返回的结果，不再多解析一遍 `state.json`；没有待解析文本的 forgotten 记录时不预读整份 `state.json`；面板诊断优先用 `session.snapshotEvents()` 浅拷贝数组而不是每 30 秒全量 `structuredClone`。这些是确定性消除驻留点，不是把 Node 默认 4GB 堆上限调大来硬扛。
- **不要做的事**：不要为了绕过失败去改 `job.json` 的 `promptVersion`／`schemaVersion`（不兼容会直接返回 `incompatible-job`），不要反复 `probe`（现在同会话同时只能跑一个 probe），不要在 rebuild 运行时调 `probe`（会被 `rebuild-in-progress` 拒绝）。

## 八、进入重建与最终启用

从 5.0.x 升级并启用新记忆，或从 5.1.1–5.1.4（v28）升级到 5.1.25 时，按《Memory-Rebuild-5.1.25-安全操作与值守指南》执行一次全量重建：

```text
status
→ probe 一次并检查 Topic / Fact / references
→ start 一次
→ 同一 jobId 值守
→ complete 或 complete-with-review 的字段验收
→ active citation state 验收
→ recall → related → read_seq_range 闭环
→ record-only cue 样本验收
→ 再决定是否开启 live injection
```

不要再用旧指南的 `formatErrors`、`completedChunks`、`totalChunks`、`liveBaseId` 或“单行第三人称摘要”作为 5.1.25 验收条件。

### 开启自动 cue 的额外条件

只有在重建、检索和 record-only 样本均已验收后，才为明确 session 开启：

```json
{
  "boundaries": {
    "allowLiveInjection": true
  },
  "citationShadow": {
    "cueMode": "live",
    "liveSessionIds": ["<当前 session ID>"],
    "calibration": {
      "status": "ready",
      "tau": 0.66
    }
  }
}
```

`wouldInject` 是质量决策，`injected` 是 hook 实际投递，两者不能混为一谈；日志有记录也不等于 provider 请求一定包含该消息。阈值面板只修改 Recall τ、Cue τ、两个 hybrid 权重与规则提示 τ／δ（Cue δ 的滑条 5.1.20 起移除），不会替用户开启 live，也不会改 `ruleCue.mode` 或 `ruleCue.liveSessionIds`。

5.1.13 起自动 cue 与手动 Recall 的展示分开，永远不带最早／最晚槽。**5.1.20 起 Fact 与 Topic 在同一个顺位里排名**（此前两族分开排，只出最高分更高的一族），前两条用同一条规则：1 选是全场最高分且过 Cue τ；2 选是顺位上下一条过 Cue τ、且和 1 选不在同一个 Topic 的候选，种类不限——Fact 后面可以跟一个带全部成员 Facts 的 Topic，反过来也一样；同 Topic 的跳过，没有就不出第二条，不补低分。默认（`cueMaxHits` 不写或为 2）出两条，写 1 只出一条。手动 Recall 的前两条规则相同，只是 τ 换成 Recall τ（第 2 条也要过线），再补 0.04 分数带内最早与最晚各 1 条。第二名贴近 1 选不再挡掉整条提示（5.1.19 及以前记 `ambiguous-margin`）。**一个 Topic 只出现一次**：分数带里的最早／最晚条若与已展示的命中同属一个 Topic，就并进那条——Topic 行还有别的成员 Fact 时取代那个 Fact 命中（Topic 块信息量更大），否则不展示；合并掉的位不补。所以同一结果里没有重复的 Topic 或 Fact，也没有“同…，不重复。”的占位行。**Cue δ 自 5.1.20 起不再是设置项**：面板没有它的滑条，设置接口不再接受它，旧 overlay 里存着的 `calibration.delta` 原样保留、不读不写。**包默认值自 5.1.20 起为 Cue τ 0.66、Cue 权重 0.78**（5.1.16–5.1.19 的 τ 为 0.68、5.1.12–5.1.19 的权重为 0.8），是维护者本人在面板上用的两个值。在维护者日志的离线回放上（28 条带证据的输入、18 条应保持沉默的输入），τ 0.66／w 0.78 答对 18 条、误触 1 条，τ 0.68／w 0.80 答对 12 条、误触 0 条——τ 决定问题能不能过线，权重决定无关输入进来多少（长句：w 0.70 误触 7 条，w 0.78 为 0，都在 τ 0.66 下）。安装器把仍是旧默认值的 `calibration.tau`（0.64、0.68、0.70）改到 0.66，`calibration.status` 不变，面板上自己选的值保留；`cueHybridWeight` 随五个 hybrid 字段一起写成 0.78。更早的来历：冻结快照上无关输入在 0.64 时已不触发，而 τ 0.70 把相关 query 的触发压到约 5/10；τ 0.70 在现场把一条明显相关的提问卡掉（得分 0.686，离 τ 差 0.014），5.1.16 因此把默认改为 0.68。现场若仍觉得该来的没来，先微调 Cue τ，不要动权重。

5.1.17 起记忆提示只在“同一条记忆还在上下文里”时不重复，没有时间窗；身份按命中的种类算。上一轮的提示是一条 user 角色的 memory-cue 消息，留在会话表面。每个真实用户轮次，决策都会拿到仍在表面上的提示（`visibleCueTexts`），并按**命中的种类**认人：Fact 命中只和“当时以 Fact 命中展示了同一条 Fact”的提示算同一条记忆，Topic 命中只和“当时以 Topic 命中展示了同一个 Topic”的提示算同一条记忆；两者是或的关系（Fact–Fact 相同，或 Topic–Topic 相同）。Topic 提示里列出的成员 Facts 不算“展示过这些 Fact 命中”，Fact 提示里带出的父 Topic 也不算“展示过这个 Topic 命中”：Topic 提示之后，命中其成员 Fact 仍是一条新提示；Fact 提示之后，命中其父 Topic 仍是新提示。每条 decision 记录它展示了什么（`presented`）。最佳命中已在上下文里时，这条提示原地保留、本轮不注入新内容——decision 里 `keptInContext: true`，原因只有 `already-in-context`，`wouldInject` 与 `injected` 都是 false；最佳命中换成同类里的另一条记忆，或者没有候选过 Cue τ，旧提示才被撤掉。只有在 live 投递被允许时才会保留；把 `boundaries.allowLiveInjection` 关掉后，下一轮照旧撤掉。

5.1.16 及以前相反：每轮开头先把上一轮的提示撤掉，决策日志再对 30 分钟内注入过的同一条记忆一律记 `recent-duplicate`。提示刚过一次折叠，这条记忆就既不在上下文里，也不允许回来，要等窗口过期。现在提示只要离开了上下文（被折叠，或被别的记忆替换），下一轮就可以再注入，不管隔了多久。没有 citation state 的会话走的旧版回退检索同理：只对仍在上下文里的指针不重复；最佳命中已在上下文里时原提示保留，不让次优记忆顶替（否则两条提示会逐轮互换）。

规则提示（Rule Cue）是另一条链，5.1.17 起同样没有时间窗：它的提示只活一轮，下一个真实用户轮次先撤掉上一条；此前某条规则只要在 30 分钟内展示过就会被压住（`ruleCue.historyWindowMs`），现在这个键被忽略，规则只看它是否适用于本轮——上一轮展示过的规则，下一轮只要仍在带宽内就再次展示。没有了时间窗，能拦住一条规则每轮都回来的只剩它与本轮的匹配分，所以 τ 默认值从 0.56 提到 0.66（维护者本机 240 轮回放：无窗时 τ 0.56 有 67% 的轮次触发、每轮 1.30 条，0.62 为 52%、0.98 条，0.66 为 30%、0.43 条——与带窗 τ 0.62 的每轮 0.40 条相当；带窗的 0.56 为 34%、0.63 条）。维护者的取舍是：挡掉一些规则没关系，重复的信息不要每轮都出现，所以要控制的是语义匹配的质量。安装器只在 overlay 里 `ruleCue.tau` 仍等于 0.56（5.1.16 及以前的默认值）或 0.62（维护者在本版之前面板里用的值）时把它改成 0.66；没有这个键的 overlay 跟随默认值，面板里自己选的其他值保留。

规则提示（`[规则提示·相关条目]`）是另一条链：它把用户输入与 `rules.md`／`habits.md` 的逐条规则做**纯余弦**比较，注入分数 ≥ max(τ, 最高分 − δ) 的全部条目，所以 τ 决定多久触发一次、δ 决定一轮带几条；它没有权重滑条，也不应该有（原因见验证报告第三节）。维护者本机 237 轮、按当轮完整规则库回放：τ 0.56 时 66% 的轮次触发（0.62：52%，0.66：31%），δ 0.06 时平均每次 4.35 条、66% 带 4 条以上，δ 0.02 时 1.88 条、15%。5.1.15 起 δ 默认 0.02（5.1.14 为 0.06）。规则提示的最高分跟消息长度相关而不是跟话题相关——300 字以上的消息几乎必然过线——所以觉得触发太频繁调 τ，觉得一次带得太多调 δ。规则全文已在上下文时规则提示不评估。自查日志 `rule-cue-log.jsonl` 从 5.1.14 起带 `tau`／`delta`，用来核对当轮实际使用的门槛。5.1.17 起没有 30 分钟重复窗，日志里不再有 `recentRuleIds`；默认 τ 为 0.66。

5.1.16 起不再有逐轮摘要的后台任务：旧版 fullseed 库不再增长，overlay 里的 `fullseedEnqueue`／`fullseedWorker`／`coverage` 即使还写着也会被忽略。只有尚无 citation state 的会话才会走旧版回退检索，它读的是升级前已写入的摘要；回滚到 5.0.x 会恢复那个版本自己的 worker。

5.1.15 起 recall 与 cue 都不再附带 TOP 5 排名块：每条 Fact 命中自带 `[seq a-b｜turn-…]` 原文引用，同一 Topic 的多条命中只写一遍 Topic。需要看候选排名与分数（调 τ／δ／权重）时调用 `memory_recall({ query, showMatches: true })`，结果末尾附最多 10 条候选（分数、原文引用、内容摘录，`*` 为已展示）；自动 cue 永远不带排名。

### 升级后清理已移除机制的遗留数据

插件升级不会删除自己早期版本留下的数据。已移除的机制不再运行，但留下的文件还在磁盘上，其中一些还会在面板刷新时被读取。装机的🐋应在启动验收通过后按本节清理，否则这些开销和误导会一直留着。**只归档，不直接删除**：移到工作区里一个带 `SHA256SUMS.txt` 的目录，核对哈希后才算完成；出问题可以原样移回。

| 机制 | 移除于 | 留下的东西 | 清理条件 |
|---|---|---|---|
| mood（情绪注入） | 5.1.9 | continuity 根目录（`~/.dsh/continuity/`）下的 `mood*.json`、`mood*.jsonl` 及其 `.bak`，以及当年做实验留下的 `mood-*.mjs`、`moodctl.mjs` | 无条件：运行路径已不存在，包里没有任何代码读它们 |
| 逐轮逐块摘要 worker 与 coverage／backfill | 5.1.16 | 会话目录 `turn-ping/fullseed/` 下的 `bases/`（旧版摘要与向量库）、`staging/`（worker 暂存，可达数十 MB）、`active.json`、`increment-queue.jsonl`、`provider-calls-root.json`；overlay 里的 `fullseedEnqueue`、`fullseedWorker`、`coverage` | **仅当该会话已有 citation state**（`turn-ping/citation-shadow/state.json` 存在且重建已完成）。此时旧版回退检索永远不会触发，这些文件没有任何读者。没有 citation state 的会话仍靠旧版库做回退，不要清 |
| 线头与标签、A/B/C/K 与 B+C 回忆、刻面、抽取、历史图等退役机制 | 5.1.21 | 出厂 5.1.20 及以前每次运行都会写的：continuity 根目录下的 `probe.json`、`probe2.json`、`probe3.json`、`projection-state.json`，以及会话目录下的 `history-map-probe.json`。用过更早版本的机器上还可能留着：根目录下的 `tags.json`、`tags.md`、`threads.json`、`turn-tags.jsonl`、`history-map-mode`、`recheck-state.json`、`bootstrap.json`、`training.json`、`audit-state.json`、`bc-index*`、`relabel-log.jsonl`、`a-versions.jsonl`、`t0-decisions.jsonl`、`t0-override.json`、`tag-reject.json`、`facet-*.json`、`expand-hint.*`、`recent-review.json`、`auto-log.jsonl`、`turns.jsonl`，以及 `concepts.md`、`cmap.md`、`keywords.md` | 无条件：包里没有任何代码再读它们，也不再写。`rules.md`、`habits.md`、`skills/`、`inject-log.jsonl` 不在其中，仍在每轮使用。回滚到 5.1.20 及以前时，根目录下的四个诊断文件会被重新写出来；归档走的旧数据不会自动回来 |

不要动的：`turn-ping/raw-index/`（`memory_related`、`read_seq_range`、`read_raw_chunk` 用的原始索引，由另一个组件持续写入）、`turn-ping/citation-shadow/`（当前记忆）、`turn-ping/fullseed/host-rebuild-jobs/`（`memory_rebuild` 的任务记录目录，其中的历史任务是过去重建的证据，是否归档由维护者决定）。

做法（DSH 退出后）：

1. 先列清单并计量：mood 文件在 continuity 根目录；worker 产物在每个会话的 `turn-ping/fullseed/` 下。逐个会话确认它有 citation state，再决定是否清。
2. 整体归档：`active.json` 与 `bases/` 必须一起移走。只移走一部分，`active.json` 会指向不存在的文件，面板状态接口随之报错。两者都不在时插件按“没有旧版库”处理，这是全新安装的常态，不会出错。
3. 生成 `SHA256SUMS.txt` 并核对，记录归档位置与大小。
4. 重启后看面板：“已有向量”应等于该会话 citation state 的 Fact 数与 Topic 数之和（5.1.16 起面板统计的是 citation state，旧版库只在没有 citation state 时才计入）；`turn-ping/fullseed/` 下不再出现新的 `staging/` 目录。
5. 5.1.21 留下的文件同理：根目录下的四个诊断文件，每台装过 5.1.20 及以前的机器都有；会话目录下的 `history-map-probe.json` 每个用过 Continuity 预设的会话一份。按上表第三行列清单，整体归档并核对哈希。重启后 continuity 根目录下不应再新写出 `probe*.json` 与 `projection-state.json`，会话目录下不应再新写出 `history-map-probe.json`；仍在写，说明加载的还是 5.1.20 及以前。

overlay 里的 `fullseedEnqueue`／`fullseedWorker`／`coverage` 被忽略，留着无害；想让配置干净可以删掉。

---

## 九、故障分诊

### 两个 Continuity／duplicate factory registration

检查新旧包名、profile bundles、lockfile、嵌套依赖和两条 `client.js` 请求。不要通过删除记忆数据解决。

### 401

这是 DSH provider 鉴权问题。检查 DSH 自己的 provider 和凭据；不删插件、不重建、不分享 API Key。

### 引擎未挂载／工具缺失／Host rebuild service unavailable

先确认实际包名、版本、Host peer、overlay 和启动日志；查看面板 recent error 与 `gate-errors.jsonl`。`tgz` 存在不等于 Host 服务已注册。

### rebuild 前 recall 仍走旧结果

5.0.x 旧 fullseed 可以在过渡阶段保留。完成新重建前，不把 legacy 命中当成 5.1.25 验收；新 citation state 启用后，recall 应为 citation-only，错误不得静默回退 legacy。

### 未授权 session 出现记忆

区分当前新增注入、旧原文残留、共用 `.dsh`／profile／Host，以及 DSH 基础上下文。没有原始事件与加载路径证据，不归因为跨实例注入，也不删除历史。

### 短关键词查询找不到已知记忆，或 Recall 像旧版一样漏

5.1.8 起默认检索是 hybrid（5.1.12 起加权：`hybridWeight = 0.65`、`cueHybridWeight = 0.78`），但老 overlay 里显式写的 `rankBy`、`hybridWeight`、`topicWeight`、`cueRankBy`、`cueHybridWeight` 会覆盖包默认值。按 7.1 只迁移这五个字段（两者都改为 `hybrid`，`hybridWeight = 0.65`、`cueHybridWeight = 0.78`、`topicWeight = 0.35`），其余配置不动，冷启动后用一句完整原句再试。不要为此 rebuild，也不要先调低 Recall τ。

### 无关输入也频繁出现自动记忆

这是 Cue 权重停在 0.5 的典型表现（见自查表第三节的扫描数据）。在面板把“Cue hybrid 权重”调到 0.78（5.1.20 起的默认值，此前 0.8）并保存，即时生效；不要先调高 Cue τ。

### 测试工具干扰验收

`memory_search` 来自独立插件，不属于 Continuity 5.1.25。若模型绕过 `memory_recall` 使用它，先记录工具来源；备份后停用对应测试插件并冷启动，不删除其他插件源码或共享数据。

### 工具都在，recall／自动提示／重建却报模型错误

报错以 `memory embedder:` 开头，就是本地小模型的问题，不是 provider、鉴权或记忆数据的问题：按 3.5 核对四个文件的大小与哈希，以及两份 overlay 的 `embeddingModel` 是否写成了这个目录的绝对路径。只是补齐了文件的不用重启；改了 overlay 要冷启动。修好后按第六节第 9 项再检查一次。不要为此 rebuild，也不要去动 `citation-shadow/` 下的文件。
### 压缩从不成功：`header is not defined`（5.1.21 的缺陷，5.1.22 修复）

现象：日志里每个模型步骤前都有一行 `step compaction failed: header is not defined; continuing the turn`；面板 recentErrors 里这条错误的 key 是 `compact`；上下文不断上涨，直到 provider 以超出上下文上限为由拒绝请求。

原因：加载的是 5.1.21。它的 `summarize()` 丢了读来源头的那一行（`const header = this.headers.get(agent);`），最后要靠继承式摘要的压缩——citation 折关着、会话不在它的名单里、这一段里没有它用得上的东西、或者折自己失败后交回——一执行就抛错，什么都没被压缩。citation 折开着并且每次都成功的会话不受影响。

处理：按本指南冷装 5.1.25（或更高）版本。**不需要 rebuild，不需要清理，不要删会话，也不要动 citation state**：失败的压缩只写下开始标记和一个带错误的结束标记，不替换任何内容，没有东西丢失；升级后的下一次压缩检查照常进行。先在插件列表里确认版本是 5.1.25；升级之后，新的压缩不应再出现上面那一行。

---

## 十、安全回滚

1. 完整关闭相关 DSH／Harness／Host。
2. 保留故障现场、job、attempts 和日志，另存当前 profile；不覆盖最初备份。
3. 只从已知良好备份恢复 profile 的 `package.json`、lockfile 和对应 `node_modules`。
4. 若回滚到旧包名时代，最终仍只能有一个包和一个 bundle 引用。
5. 不删除 `.dsh/continuity`、原始 session、旧 fullseed 或 citation state。
6. 代码回滚与记忆 state 回滚是两件事；已激活 citation state 的恢复交给熟悉存储布局的人处理，不手改 `state.json` 或 `job.json`。
7. 完整冷启动，重新执行第六节全部验收。

禁止把“再装一个旧版覆盖上去”当作回滚。

---

## 十一、🐋报告模板

```text
目标版本：5.1.25
安装包路径：
SHA-256：
ProfileRoot：
备份路径：
旧 job 状态：
关闭的 DSH／Host：
发现的旧包名及引用：
启动前唯一性检查：
冷启动插件数量与版本：
client.js 请求：
控制台错误：
引擎与工具状态：
overlay 启用范围：
本地 BGE 检查（3.5 的四文件哈希；第六节第 9 项的输出）：
任务终点：仅安装／安装并升级记忆
probe：未运行／结果与 foldId
rebuild jobId 与最终状态：
active citation state：formatVersion / checkpoint / folds
recall → related → read_seq_range：
cue：record-only／live，阈值与实际 decision
内容审查项与剩余质量问题：
异常与证据：
```

没有对应检查输出时，不写“应该好了”。只完成安装时不宣称新记忆已升级；只有重建与原文闭环完成后，才报告 5.1.25 记忆可用。
