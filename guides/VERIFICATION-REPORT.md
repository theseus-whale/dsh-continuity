# DSH Continuity 5.1.25 验证记录

本地候选包为 `theseus-whale-dsh-continuity-5.1.25.tgz`。随包的 `SHA256SUMS.txt` 提供整包校验值。包内 `MANIFEST-v5.json` 记录其余文件的大小和 SHA-256。

## 本版验证范围

- 使用本机 DSH 0.3.0-rc.4 的 Electron Node 24.22.3 和 ASAR 中的真实 `Session`、`ArraySessionData`、`SessionQueryEngine` 与压缩基类。测试主目录与真实会话隔离。
- 在合成的 186,867 条事件、821 个表面节点下，连续 10 次无候选检查读取全量历史 0 次。5.1.23 与 5.1.24 各读取 10 次。5.1.25 可处理 `[Facts]` 和 `Facts` 两种标题下的干净裸行，保留复核标记。
- 使用独立的合成样本验证 83,469 帧备份、104 折记忆缓存和 45,015 条原文索引。对同长度替换、损坏帧、并发打开、失败写入与取消分别检查。
- 使用模拟模型和向量服务，在 3,882 轮、186,867 条事件、102 折的合成会话中模拟最后一次读取失败。恢复时复用全部 102 折，零新增模型调用，408 份暂存及尝试记录内容不变。另验证了从 5.1.23 和 5.1.24 各自生成的两折中断任务恢复。
- 未获得原始日志及 14 份完整输出。没有调用真实模型、安装到用户配置、修改网关或测量真实网页重连率。上述测试不能保证特定会话的吞吐率或堆峰值。原有 v31 会话无需重建。

---

# 附：DSH Continuity 5.1.24 历史验证报告

验证对象：`@theseus-whale/dsh-continuity@5.1.24`

正式 tarball：`theseus-whale-dsh-continuity-5.1.24.tgz`（包内文档不内嵌 tarball 自身的字节数与 SHA-256，以随包发布的 `SHA256SUMS.txt` 与 `verify-package` 报告为准）

## 本版：无前缀 Facts 兜底、重试去重、probe 超时/取消/单飞互斥与 rebuild/probe 内存驻留修复

本版同时合并两项修复，**不改**记忆生成 prompt 文本（`citation-fold-shadow-v31-identity`）、`schemaVersion`（`citation-unit/v3`）、`alignmentVersion`（`alignment-v2`）、`citation-shadow/v2` 存储格式、检索/排名/阈值和任何既有 overlay 键；5.1.23 → 5.1.24 **不需要 rebuild，不需要 overlay 迁移**：

- **01-facts 无前缀恢复（逐字不改写）**：`normalizeUnnumberedFacts` 在严格 `parseTopicFacts` 失败后生效，从第 2 次尝试起的非截断解析失败检查独立 `[Facts]` 节下的干净裸行——单行非空事实（`single-line`）或多行且每行以句末标点 `。！？`（可带收尾引号/括号）结尾（`terminated-lines`）；遇到下一个 `[` 节头停止收集，遇到标题 `#`、代码围栏、`>`、`**`、`Activity:/Current:/Next:/Name:/Extends:/Facts:` 字段、`注：/备注：/说明：`、`(none)/无/暂无` 等占位行一律拒绝硬猜。接受时逐字补 `[Fact 1]…[Fact N]` 编号，写 `projection.factPrefixNormalization`、`fact-prefix-normalized` warning 与 review reason（终点 `complete-with-review`），`responseText` 保留模型原始文本。
- **第 3 次纯格式转换 + 全阶段重试输入去重**：`01-facts` 第 3 次非截断重试使用专门的纯格式转换 prompt，chunk 只带 `[待格式转换的上一次输出]\n<上次文本>` 而不重发原文；所有 stage 对 `sha256([prompt, chunk, maxTokens])` 去重，重复时追加 `[重试去重：…]` 与 salt 循环，保证绝不向宿主缓存重发字节相同的请求。`promptOverride` 现在真正作用于 `01-facts` 基础 prompt（占位符照常替换）。
- **probe 超时、取消与互斥**：`probe` 使用生产 `maxAttempts`（默认 3）与 prompt；内部超时预算默认 `600_000` ms（overlay `citationShadow.probeTimeoutMs` 正整数可调），工具 `timeoutMs` 提升到 `900_000` ms（15 分钟）。`signal` 贯通 `llm-adapter`（传给 `ctx.llm.stream` 并在流前/每事件/流后检查 abort）、forgotten 映射 Host 调用与 v31 阶段循环；超时或外部 `exec.signal` 取消会真正中止底层模型流并返回 `status: "failed"`、`aborted: true`、`timeout`（内部超时 `true`，外部取消 `false`）、`budgetMs`、`probeTimeoutMs`、`maxAttempts`、`attempts`。rebuild 活跃时 probe 秒回 `code: "rebuild-in-progress"`，同会话并发 probe 秒回 `code: "probe-in-progress"`（均 `writes: 0`、不读 session、不调 LLM），名额在 `finally` 释放。`start`／`resume` 不绑定工具调用 signal；后台 rebuild 的 `cancel` 保持折间协作取消语义不变。
- **消除堆驻留点（针对 4GB V8 OOM）**：v31 generator 参数对象不再包含全量 `events`／`chunks`；probe 用独立 `selectProbePlan` 函数选完单折即释放全量快照/plans/chunks 引用；rebuild 第一遍 `runPlans` 后释放 `initial` 引用、写盘前释放 `latest` 的 plans/events/chunks，并直接复用 `replaceCitationFoldProjections` 返回的已校验 payload（不再多调一次 `readCitationShadow` 解析整份 state）；`runPlans` 只在 forgotten 条目确实缺内联文本时才读 `state.json` 做 hydrate（不再无条件预读并常驻全量解析结果）；面板诊断 `probeSessionQuery` 优先用 `session.snapshotEvents()`（浅拷贝引用数组）替代每 30 秒全量 `structuredClone`。
- **失败 job 原地 resume 与诚实来源记录**：staging cacheKey 匹配的连续前缀零 provider 调用复用、staging 字节不变；attempt 文件名加入当次 `executionId`，旧 attempt 文件不覆盖；新增 `originProvider`／`originModel`／`mixedProviders`／`lastResumedWith` 字段，换模型 resume 如实标 `mixedProviders: true`；resume 时按当前 home 重算 `shadowRoot`（修复 job 目录复制到其他 home 后 resume 写回旧 home 的问题）。

### 本轮验收记录

| 项目 | 结果 |
|---|---|
| 测试运行时 | 本机安装的 DSH 0.3.0-rc.3 Electron Node（`ELECTRON_RUN_AS_NODE=1`，ASAR 启用，未设 `ELECTRON_NO_ASAR`），`--test-concurrency=1` |
| `npm run check` / `check:citation` / `check:turn-ping` | 全部 exit 0 PASS |
| citation 专项（`test/citation-*.test.mjs`） | **270 tests / 270 pass / 0 fail / 0 skipped** |
| 全量串行测试（`test/*.test.mjs`） | **323 tests / 323 pass / 0 fail / 0 skipped** |
| skipped 说明 | 本环境实测 skipped=0：5.1.23 历史报告里跳过的可选 format doctor 用例在当前工作区环境中实际执行并通过；5.1.23 报告原文在下方历史区保留 |
| 新增测试 | `test/citation-retry-and-probe-5.1.24.test.mjs`，**16/16 PASS**（不入包，`test/` 不在 `pkg.files`） |
| 覆盖点 | `normalizeUnnumberedFacts` 边界；群友报告 6 行原文第 2 次逐字恢复（factCalls=2、文本逐字相等、`factPrefixNormalization` 与 review 字段、attempts 证据）；单行恢复；无句号多行第 2 次不硬猜、第 3 次纯格式转换成功且无 normalization review；第 3 次格式修复后返回可识别裸行再兜底；非前缀阶段重试三次 `(prompt, chunk, maxTokens)` 两两不同且出现 `重试去重`；`promptOverride` 占位替换；`llm-adapter` 原样透传 signal 并在 abort 后关闭流；工具 900s 超时与 probe-only signal；端到端 probe 150ms 内部超时与外部 signal 取消（均验证底层流已终止、`timeout` 标志正确、未写 `state.json`）；probe `maxAttempts`/`promptOverride`；v31 probe 与 rebuild 的 generator 参数均无 `events`/`chunks` 键且结果落盘一致；重复 start/resume 不重复 `readSession`；probe 单飞、rebuild 期间拒绝 probe、结束后名额释放；失败 job resume 复用 fold 1 staging（0 次 provider 调用、staging 字节不变）、旧 attempts 逐字节保留且新 attempts 文件名不同、`fact-prefix-normalized` review、同模型 `mixedProviders=false` 与换模型 `mixedProviders=true`／`originModel`／`lastResumedWith` 记录 |
| tarball 完整性 | **PASS**：tarball 127 个文件；MANIFEST 登记 126 个内容文件，另含 MANIFEST 自身；missing 0、extra 0、mismatch 0、repoMismatch 0、forbidden 0；本次未新增或删除任何 `src/`／`guides/`／入口文件（仅修改既有文件），文件集合与 5.1.23 一致 |

边界：以上测试全部在隔离合成 home 中运行（使用确定性内容哈希 embedder 与 stub provider，超时/取消用例通过真实 `createFullseedLlmProvider` 与 `createHostRebuildService` 配合模拟 `llm.stream` 的 abort 监听验证取消链路）。OOM 驻留根因中的 `structuredClone` 放大与快照文本倍数来自本机合成负载实测，**未**在群友真实的 102 折会话上做升级前后的堆内存对比压测；也**未**将 5.1.24 安装到本机 live profile，未对 live 跑 probe/start/resume/forget，未在群友真实会话上 resume `citation-1797961942875-b1be9f69`。本报告定稿时尚未执行 npm publish、git push 或合并 master。

---

# 附：DSH Continuity 5.1.23 历史验证报告（原文保留）

以下内容是 5.1.23 发布时的历史记录，其中的版本号、tarball 哈希、测试计数（含 1 项 skipped）、live 状态和“本版”均指当时的 5.1.23 环境，不是 5.1.24 的验收结果。

验证对象：`@theseus-whale/dsh-continuity@5.1.23`

正式 tarball：`theseus-whale-dsh-continuity-5.1.23.tgz`

## 本版：DSH 0.3.0-rc.3 适配

本版只处理 Host 兼容边界，不改记忆主链：

- 七项 DSH peer 范围收窄为 `>=0.3.0-rc.3 <0.4.0`，Cordis 保持 `>=4.1.0 <5`；不宣称继续支持 0.2 Host。
- `src/index.mjs` 新增统一的 `readToolCatalog`：rc3 使用 `ToolsService.getAll(scope)`，旧 `schemas(scope)` 仅作防御回退。面板仍只展示真实观察到的 help、description 和 parameters；PTC 直接目录只有 `run_code`，程序 bindings 不冒充直接工具。
- `cordis.patch.yml` 用 `@deepseek-ai/dsh-tool-registry-ptc` 替换已删除的 `@deepseek-ai/dsh-tool-executor-ptc`。native registry 已由 `dsh-base` 提供，不重复挂载。
- rc3 的 `BasicCompactionEngine.inject` 新增 `sessionProjections`、`compactionAnsweredRoute` 和异步 `Service.init`。Continuity 已复制 BaseEngine 注入依赖并调用 `super.summarize(...)`，生产代码无需另写 Host 路由；新增测试直接验证 answered route → request header → agent options 的优先级与初始 system 保护。

### 本轮验收记录

| 项目 | 结果 |
|---|---|
| 真实 Host | 本机安装的 DSH 0.3.0-rc.3，Electron Node，ASAR 启用 |
| `npm run check` / `check:citation` / `check:turn-ping` | 全部 PASS |
| citation 专项 | **254 tests / 253 pass / 0 fail / 1 skipped** |
| 全量串行测试 | **307 tests / 306 pass / 0 fail / 1 skipped** |
| 新增 rc3 合同测试 | `citation-host-rc3.test.mjs`，**6/6 PASS**；引擎注入与路由、初始 system、`getAll`／回退、PTC 包名、`agent/pre-step`；发布复核修正了测试对 pre-step decision 的模拟形状，生产运行代码无需追加改动 |
| 跳过项 | 既有可选 format doctor 不存在，1 项跳过；不是失败 |
| live 冷安装 | **PASS**（2026-12-17）：5.1.22 → 5.1.23；安装报告位于 `live-backup/install-20261217T230115/install-report.json`；安装快照 127 个包文件、126 条 MANIFEST 内容记录，missing／extra／mismatch／repoMismatch／forbidden 均为 0；overlay 与 citation state 未变 |
| native 冷启动 | **PASS**：13 个 Continuity 工具唯一可见，要求的 10 个 `action=help` 全部通过；citation state 前后均为 37,855,916 bytes，SHA-256 `44e65174bfb939be7318a712de88be20e519f4a35d65fec28fb375be5a4ff01f`；rebuild active=0，最新 job 为 complete-with-review，error=null |
| 面板 | **PASS**：桌面面板显示“引擎已挂载”“宿主 5.1.23” |
| tarball 完整性 | **PASS**：tarball 127 个文件；MANIFEST 登记 126 个内容文件，另含 MANIFEST 自身；missing 0、extra 0、mismatch 0、repoMismatch 0、forbidden 0 |

清单修正：5.1.22 的 MANIFEST 漏登了实际随包的 `guides/README.md`。本版将该既有指南索引补登，因此内容清单由 125 条增至 126 条；不是新增运行时代码。解包副本与发布暂存目录逐文件一致，与工作树内容一致；未改文件保留 5.1.22 的原始换行符，真实改动文件规范化为 LF。`test/`、`node_modules`、`.test-temp`、`*.tgz` 和 `*.bak` 未入包。

边界：live 验收未执行 rebuild、probe、真实 provider 调用或记忆写入。PTC 会话的 direct catalog、真实会话压缩尚未实测；本次主启动日志未找到，因此不能用日志证明启动期不存在所有 mount 错误。合成 Host 合同测试、native 冷启动和包完整性验收不能替代这些场景，也不能替代召回质量验收。本报告写入时尚未执行 npm publish、git commit 或 git push，最终发布状态以 npm 与 Git 的实际结果为准。

---

# 附：DSH Continuity 5.1.22 历史验证报告（原文保留）

以下内容是 5.1.22 发布时的历史记录，其 tarball 哈希、测试计数、live 状态和“本版”均指 5.1.22，不是 5.1.23 的验收结果。

验证对象：`@theseus-whale/dsh-continuity@5.1.22`

正式 tarball：`theseus-whale-dsh-continuity-5.1.22.tgz`

本版是一次修复：**5.1.21 里最后要靠继承式摘要的压缩从不成功**。5.1.21 删除 4.13 机械摘要那一段时，把紧挨在它上面的 `const header = this.headers.get(agent);` 一并删掉了，下面三处用到 `header` 的地方还在。从此 `summarize()` 一走到继承式摘要就抛 `ReferenceError: header is not defined`，在它调用任何东西之前；压缩因此失败，什么都没被压缩，下一次尝试以同样的方式失败，会话一直涨到 provider 拒绝请求（2026-12-08 的一份群友报告：约 79 万 token 的会话、上限 100 万的模型；面板把这条错误列在 `compact` 下）。走到这一步的是每一次最后要靠继承式摘要的压缩：citation 折关着（随包 overlay 的默认值）、这个会话不在它的名单里、这一段里没有它用得上的东西、或者它自己失败后交回继承式摘要。citation 折开着并且每次都成功的安装看不出异常。5.1.21 的验收没有碰到它：两套测试里没有一个用例调用 `summarize()`，维护者本机升级后的验收期间也没有发生过压缩。本版把这一行加回去，此外什么都没改：不改存储格式、生成 prompt、设置、面板路由和工具，不动 overlay 里的任何值，没有迁移，不需要 rebuild。这样的会话没有丢任何东西：失败的压缩只写下开始标记和一个带错误的结束标记，不替换任何内容；升级后的下一次压缩照常进行。详见第三节。

上一版（5.1.21）是一次清理：**退役机制的代码离开包，记忆主链一行没动**。5.1.9 删过一轮谁也到不了的模块，把“已导出但到不了的模块”和“默认关的开关后面的模块”留给以后另行决定；5.1.16 停掉了逐轮摘要 worker。线头工具和标签系统一直没动过。对 5.1.20 正式包做了一次审计——从每个运行时入口（`src/index.mjs`、`client.js`、`cordis.patch.yml` 里的每个工具行和引擎行）出发画 import 图，再对照代码和随包预设——查出 87 个模块（14,365 行）和 3 个模板是出厂安装执行不到的，还有几个没有任何文档提到的配置键。维护者的决定：线头与标签的时代结束了，过时的代码清掉。5.1.21 删除这 90 个文件，把每轮的规则／习惯注入从旧函数里拿出来、改成它自己的名字（`injectContext`，开关 `injection.enabled`），`exports` 随模块减去 38 个子路径。不改存储格式与生成 prompt，不需要 rebuild，不动 overlay 里的任何值。详见第三节。

5.1.20 改的是 recall 与自动提示怎么挑命中、怎么写，以及 cue 的两个默认值，5.1.21 与本版都未改动：**Fact 与 Topic 在同一个顺位里排名**（此前两族分开排，只出最高分更高的一族）；**前两条用同一条规则**——1 选是全场最高分且过 τ，2 选是顺位上下一条过 τ、且和 1 选不在同一个 Topic 的候选，种类不限；**自动提示不再有 margin 拦截**——第二名贴近 1 选不再挡掉整条提示，`cueMaxHits` 默认 2；**Cue δ 退出设置**——它所管的 margin 已经取消，面板滑条移除，旧 overlay 里存的值原样保留、不读不写；**cue 的包默认值改为 τ 0.66／权重 0.78**（维护者本人在面板上用的两个值；此前 0.68、0.8）；**手动 recall 的第 2 条也要过 Recall τ**（此前只判 1 选），最早／最晚两条仍只看 0.04 分数带；**一个 Topic 只出一次**（分数带里与已展示命中同 Topic 的条并入那条，同一结果里没有重复的 Topic 或 Fact，也没有占位行）。改动的源码是 `src/citation/query.mjs`、`presentation.mjs`、`cue.mjs`、`runtime.mjs`、`settings.mjs`（默认值：Cue τ 与 cue 权重）、`settings-route.mjs`（只有注释）与 `memory_recall` 的 help，面板 `client.js` 少了 Cue δ 滑条；不改存储格式与生成 prompt，不需要 rebuild。overlay 里只可能有安装器写的那几处（仍等于旧默认值的 `calibration.tau` → 0.66、`cueHybridWeight` → 0.78），详见第三节。5.1.19 与 5.1.18 的变化原样保留，见第三节后半部分。

5.1.19 只有文档变化，5.1.20 至本版都未改动：**把“本地小模型要在安装时下载”写清楚**——包里不带 `Xenova/bge-small-zh-v1.5`，记忆链也不会自己下载；每台机器在启用记忆前下载一次四个文件（约 24.5 MB）并核对 SHA-256，两份 overlay 的 `embeddingModel` 指向这个目录；没有它就没有向量，而插件能加载、工具都在、冷启动验收也能过。只改随包的文档（`docs/MODEL.md`、`README.md`、`INSTALL.md`、`docs/PORTABILITY.md`、`RELEASE-NOTES.md` 与 `guides/` 下 4 份指南；`docs/API-NOTES.md` 只有标题里的版本号）：不改任何源码、随包配置与 `package.json` 的文件清单，不动 overlay 里的任何值，没有迁移，不需要 rebuild。5.1.18 与 5.1.17 的变化原样保留，见第三节后半部分。

5.1.18 只有一项变化，5.1.19 至本版都未改动：**`session_log` 的 `grep` 输出更安静**——同一个模型步骤里的命中合并成一处、每处一行；只搜对话，运行环境快照、规则／记忆提示这类注入内容、系统提示和它自己以前的 grep 调用都不搜；时间改为短的本地时间，头行不再带完整 session id；新增 `order="newest"`（从新到旧）、`afterSeq`／`beforeSeq`（限定 seq 范围）和 `roles`（只搜某几类）；没显示全时末行写明剩下的怎么取。只改 `grep` 的输出：`index`／`get`／`stats` 不变，不动 overlay 里的任何值；检索、排序、展示、Fact／Topic 生成、存储格式、v31 prompt 都没有变化，不需要 rebuild。

5.1.17 有四项变化，5.1.18 至本版都未改动：**`session_log` 回到 Continuity 预设**（5.0.0–5.1.16 的出厂预设里没有它，所以工具汇总页也没有这一行）；**记忆提示的去重不再看时间，只看上下文，并且按命中的种类认人**——Fact 命中只和“以 Fact 命中展示过同一条 Fact”的提示算同一条，Topic 命中只和“以 Topic 命中展示过同一个 Topic”的提示算同一条；**规则提示（Rule Cue）的 30 分钟重复窗一并取消**，默认 τ 从 0.56 提到 0.66；**新增 `memory_settings`**，让会话自己查看插件开关、管理自己的白名单成员，不必去读配置文件；另外修复了一份 bug 报告里的两个问题：重建完成后的第一次压实不再丢折，`resume` 不再把已完成的任务重跑成 `failed`，并新增 `catchup` 补折。检索、排序、展示、Fact／Topic 生成、存储格式、v31 prompt 都没有变化，不需要 rebuild。

对群友而言，起点可能是 5.0.10，也可能是 npm 上的 5.1.17–5.1.21。5.1.x 是记忆主体的一次换代：**从 5.0.x 升级并继续使用记忆必须做一次全量 rebuild**（逐块单行摘要 → Topic + Fact + 原始轮引用），5.1.5 及以后的 5.1.x 之间升级不需要。报告严格区分离线结构验收、真实 Host 测试与现场日志的只读统计；本机之外的实际效果由群友自行验证。

## 一、包完整性

| 项目 | 实际结果 |
|---|---|
| tarball 字节数 | 406557 |
| tarball SHA-256 | `20396d8190dca1e226d4fb0b44414168e8a946e396dbcd98667ecc4de5ee0c89` |
| npm pack 文件数 | 126 |
| manifest 内容记录 | 125 条，另含 `MANIFEST-v5.json` 自身 |
| unpacked size | 1303796 bytes |
| Node CLI | 未暴露，包内无 `bin/` |
| 包内指南 | `guides/` 下 4 份（安装与升级、运行与工具自查、Memory-Rebuild 值守、本报告） |
| 敏感信息与私有数据扫描 | PASS（本机用户名、本机路径、个人姓名／邮箱、token、API key 字面量均无命中） |
| `test/`、`node_modules`、`.test-temp`、`*.tgz`、`.bak` | 均未打入 tarball |

逐文件路径、字节数和 SHA-256 与解包副本一致（`verify-5.1.22/package`，0 mismatch）。5.1.0 至 5.1.21 的既有 tarball 与报告保持独立，未被改写。本版没有新增或删除文件，包内文件仍是 126 个。对两个正式 tarball 逐文件比对：有变化的源码只有 `src/engine.mjs`（1580 → 1584 行：多出且只多出连续的 4 行——1 行代码、3 行注释）；`package.json` 只差版本号；文档是 `README.md`、`INSTALL.md`、`RELEASE-NOTES.md`、`docs/API-NOTES.md`、`docs/PORTABILITY.md` 与 `guides/` 下 4 份指南；另有 `MANIFEST-v5.json`。**其余文件与 5.1.21 逐字节相同**，记忆主链（`src/citation/`、`src/turn-ping/`、`src/fullseed/`、`src/fold/`）一个字节都没有变。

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
| 5.1.19 | **纯文档：本地小模型要在安装时下载**：包里不带 `Xenova/bge-small-zh-v1.5`，记忆链也不会自己下载；每台机器启用记忆前下载一次四个文件（约 24.5 MB）、核对 SHA-256，`embeddingModel` 指向这个目录；没有它就没有向量，而插件能加载、工具都在、冷启动验收也能过 |
| 5.1.20 | **Fact 与 Topic 混排；前两条同规则；自动提示不再有 margin 拦截；Cue δ 退出设置；cue 默认值 τ 0.66／权重 0.78；一个 Topic 只出一次**：Fact 与 Topic 在同一个顺位里排名；1 选是全场最高分且过 τ，2 选是顺位上下一条过 τ、且和 1 选不在同一个 Topic 的候选（种类不限，Topic 命中带全部成员 Fact）；第二名贴近不再挡掉整条提示（`ambiguous-margin` 取消），`cueMaxHits` 默认 2；Cue δ 不再是设置项（面板没有滑条，旧 overlay 里的值原样保留、不读不写）；包默认值改为 Cue τ 0.66、Cue 权重 0.78（维护者本人在面板上用的两个值），安装器只把仍等于旧默认值的 `calibration.tau` 改到 0.66、把 `cueHybridWeight` 写成 0.78；手动 recall 的第 2 条也要过 Recall τ，最早／最晚两条仍只看 0.04 分数带；一个 Topic 只出一次——分数带里与已展示命中同 Topic 的条并入那条（Topic 行还有别的成员 Fact 时取代 Fact 命中，否则不展示），不补位、没有占位行 |
| 5.1.21 | **退役机制的代码离开包；每轮的规则／习惯注入保留**：删除线头工具与标签系统、A/B/C/K 回忆与它的工具、B+C 回忆、刻面、抽取预处理、4.13 机械摘要、历史图、学习／训练实验（87 个模块与 3 个模板，出厂预设下都执行不到）；每轮注入改名 `injectContext`，开关 `threads.inject` → `injection.enabled`（默认开）；`exports` 84 → 46；不改存储格式与生成 prompt，不需要 rebuild，不动 overlay |
| 5.1.22 | **修复：5.1.21 里继承式摘要一执行就抛错，压缩从不成功**。5.1.21 删 4.13 机械摘要时，连带删掉了 `summarize()` 里读来源头的那一行（`const header = this.headers.get(agent);`），下面三处使用还在；从此每一次最后要靠继承式摘要的压缩都抛 `ReferenceError: header is not defined`——citation 折关着（随包 overlay 的默认值）、这个会话不在它的名单里、这一段里没有它用得上的东西、或者折自己失败后交回——什么都没被压缩，会话涨到 provider 拒绝请求。citation 折开着并且每次都成功的会话不受影响。本版把这一行加回去；没有丢内容（失败的压缩不替换任何内容），升级后的下一次压缩照常进行。只改 `src/engine.mjs` 的这一行：不改存储格式、生成 prompt、设置、面板路由和工具，不动 overlay 里的任何值，没有迁移，不需要 rebuild |

## 三、本版变化及其依据

**本版：`summarize()` 里读来源头的那一行加回去；5.1.21 的压缩缺陷到此为止。**

**缺陷是什么。** 引擎的 `summarize()` 有三种作答方式：由 unified fold 的批次作答；由 citation 折生成摘要；否则走继承式摘要——Host 原有的那一次性的摘要调用，引擎只在它外面做两件事：长的工具结果换成带指针的预览（“原文可用 `session_log` 按折范围取回”），摘要顶上加上这一折的来源头（`[gist · log:<session>#seq=A-B …]`）。第三种方式要读 `this.headers.get(agent)`。5.1.21 删除 4.13 机械摘要那一段时，把紧挨在它上面的 `const header = this.headers.get(agent);` 一并删掉了；下面三处用到 `header` 的地方（预览的参数、提前返回的判断、给摘要加标注）都还在。于是第三种方式一进来就抛 `ReferenceError: header is not defined`，在它调用任何东西之前。

**谁会遇到。** 每一次最后要靠继承式摘要的压缩：citation 折关着（随包 overlay 的默认值就是关）、这个会话不在它的名单里、这一段里没有它用得上的东西（折返回没有可用的 citation 单元）、或者折自己失败后交回继承式摘要。citation 折开着并且每次都成功的安装不受影响——成功的折在这几行之前就返回了。这也是 5.1.21 的验收没有拦住它的原因：两套测试里没有一个用例调用 `summarize()`（本版新增的测试文件是第一个），维护者本机升级到 5.1.21 之后、到打出本包也没有发生过一次压缩（第七节）。

**这样的会话经历了什么。** Host 的压缩事务（`dsh-compaction-basic` 的 `compactSurfaceRegion`）先写下 `compaction/start`，再调用摘要；摘要抛错时，它写下一个带 `error` 的 `compaction/end`，不写 `compaction/summary`，不替换任何内容，然后把错误抛出去。所以每一次失败的尝试在会话记录里留下开始、结束一对标记，上下文原样不动——**没有丢任何东西，只是没有被压缩**。每次模型步骤前的压缩检查都重新尝试、重新失败（Host 每次记一行 `step compaction failed: header is not defined; continuing the turn`；群友报告里面板 recentErrors 的 key 是 `compact`），会话一直涨到 provider 因为超出上下文上限拒绝请求为止。5.1.21 期间没有留下别的后果：没有半截的替换，没有待恢复的折叠，citation 库不增不减。

**修复。** 一行代码，连同它的三行注释，加在 `summarize()` 里预览摘要输入之前：

```js
const header = this.headers.get(agent);
```

升级后，下一次压缩检查照常进行：开始标记、带来源头的 `compaction/summary`、替换这一段的检查点消息、不带错误的结束标记。在 5.1.21 上涨过了上限的会话，只要 provider 接受摘要那一次调用（它的输入是被压缩那一段的预览），就在这一次被压缩。

**验证。**

- **回归测试。** 新增一个测试文件 `engine-summarize.test.mjs`（不随包，6 个用例），把走到继承式摘要的三条路各钉一条，加上没有来源头、摘要形状不对、unified fold 批次作答三条边界。同一份测试文件分别对两个正式 tarball 的解包副本运行：对 5.1.21 的源码，6 个里 5 个失败，错误都是 `ReferenceError: header is not defined`（通过的那一个正是批次作答、不经过这几行）；对本包，6 个全过。
- **真实的压缩事务。** 用已安装 DSH（0.2.2-rc.5）自己的压缩模块、在真实 DSH Electron 里，对一个合成会话跑两个引擎的 `compactRegion`（摘要那一次模型调用换成固定回答，不调用 provider）：5.1.21 的引擎两次都抛 `header is not defined`，每次只多出开始、结束一对标记，结束标记带着这条错误，没有 `compaction/summary`，原有事件逐字节不变、表面原样不动，继承式摘要一次也没有被调用；随后换本包的引擎，在同一个会话上（带着前面两对失败的标记）一次成功——开始标记、顶上带来源头的 `compaction/summary`、替换这一段的检查点消息（`source.kind` 为 `compact-checkpoint`）、不带错误的结束标记；继承式摘要被调用一次，它拿到的预览带着指向本折的来源头。
- **只改了这一处。** 两个正式 tarball 逐文件比对：`src/engine.mjs` 多出且只多出连续的 4 行（1 行代码、3 行注释），`package.json` 只差版本号，另有文档与 `MANIFEST-v5.json`；其余文件逐字节相同。
- **没有第二处。** 用 TypeScript 检查器读 5.1.20、5.1.21 和本包的全部模块，找“用了却没有声明”的名字：5.1.21 相对 5.1.20 新增的只有 `engine.mjs` 里这三处 `header`（5.1.20 自己带着的一处在随后被删除的线头模块里）；本包相对 5.1.21 没有新增，这三处消失。

**边界。** 没有在真实会话上、对着真实 provider 跑过一次压缩：本包没有装到维护者本机（第七节），摘要那一次调用在所有验证里都是固定回答。升级前在 5.1.21 上留下的成对失败标记留在会话记录里，那是历史记录；本包不清理、也不改写它们。

**文档。** `RELEASE-NOTES.md` 新增 5.1.22 一节，5.1.21 一节标为“本版未改动”；`INSTALL.md` 加一段；中文安装指南的版本表加 5.1.22 一行、故障分诊加一条“压缩从不成功”；自查表“需要追查的新内容”加一条——升级后仍有 `header is not defined`，说明加载的还是 5.1.21。

### 5.1.21 的变化（本版未改动，照录）

**5.1.21：退役机制的代码离开包，每轮的规则／习惯注入保留。** 依据是对 5.1.20 正式包的一次审计，决定由维护者做出。

**审计怎么做。** 从每个运行时入口出发画 import 图——`src/index.mjs`、`client.js`、`cordis.patch.yml` 里的每个工具行和引擎行——再对照代码和随包预设逐个核对：一个模块不仅要在图上，还要有一条约出厂配置下真能走到的调用路径。5.1.9 那次清理只删了谁也到不了的模块，并写明“已导出但到不了的模块、默认关的开关后面的模块，留待另行决定”；5.1.16 停掉了逐轮摘要 worker。线头工具和标签系统一直没动过。

**删了什么（90 个文件、14,394 行）。**

| 组 | 文件 | 行数 | 出厂预设下为什么执行不到 |
|---|---|---|---|
| 线头与标签 | 22 个模块 | 5,837 | `/threads-tool` 预设行的 `apply()` 要求 `legacyAbcK === true`，随包预设写的是 `false`——5.0.0 起这个工具没有注册过，线头从未被建出来；标签的写入口全都到不了，读的那一半只会在诊断文件里记 `no-tag` |
| A/B/C/K 回忆与它的工具、B+C 回忆 | 22 个模块 | 4,563 | 同样靠 `legacyAbcK: true`；`memory_repair` 要调的 `bin/bc-relabel.mjs` 不在包里；B+C 回忆默认关，它要的模型也不在包里 |
| 抽取预处理 | 23 个模块 | 2,201 | 随包预设是 `extraction.mode: off`，模型不在包里 |
| 刻面 | 15 个模块 | 1,024 | 要手工放一份 `facet-fold.json` 才启动 |
| 学习／训练、4.13 机械摘要、历史图、摘要索引 | 5 个模块 | 740 | 实验；历史图读的索引没有任何代码去写 |
| 三个模板（`cmap.md`、`concepts.md`、`keywords.md`） | 3 个文件 | 29 | 只属于上面这些机制 |

随模块一起走的还有：`/dsh-continuity/bc.json` 与 `/dsh-continuity/facets.json` 两个路由（面板从不使用）、预设里的 `legacyAbcK`／`safeMode`／`extraction`／`bcRecall`／`mechanicalNote` 五个键，以及 `package.json` 里 `exports`、`scripts`、`files` 三张表里指向它们的条目。`src/engine.mjs` 从 3082 行减到 1580 行，`src/index.mjs` 从 1046 行减到 854 行；`src` 下的模块从 186 个减到 101 个；源码里的工具定义从 19 个变为 13 个，与预设注册的 13 个一一对应。

**保留的是每轮注入，换成它自己的名字。** 每个模型步骤之前，引擎至多追加一条运行时上下文消息：`rules.md`／`habits.md` 的 `##` 摘要，首轮、文件改动后、被折叠后重新给全文；上一条用户消息按关键词选中的技能正文；连续三轮工具回执没有新内容时的分叉提醒；`rules.md` 过大时的体积提醒。5.1.20 及以前它藏在 `injectThreadContext` 里，开关是 `threads.inject`。现在是 `injectContext`，两个小模块（`context-carrier.mjs`、`rules-store.mjs`）放在引擎旁边，开关是预设里的 `injection.enabled`（默认开）；`threads.inject`、`threads.pin`、`threads.pointersOnly` 不再读。它在会话记录里的节名 `continuity:threads` 是已落盘的格式名，原样保留，旧版本写的会话记录照样能读。README 第一次把这段注入写清楚。

**公开接口。** `exports` 子路径从 84 个减到 46 个，删掉的 38 个随各自的模块走：预设行点名的 12 个、客户端入口和其余 33 个原样保留，它们之中没有一个被文档写成 API。包里、测试和面板都没有用到被删的子路径；5.1.9 那次清理为了守住“接口零变化”才把它们留下，这一版就是那个另行决定。自己写过脚本、从本包 `import` 这些子路径的，升到 5.1.21 会断，要保留只能停留在 5.1.20。`continuity`、`recall`、`recall_exact`、`memory_repair`、`concept_trial`、`concept_propose` 六个工具出厂预设本来就从不注册，所以普通安装不会少任何一个工具；在自己的补丁里把 `legacyAbcK` 设成 `true` 的安装会失去它们。十个已注册工具、它们的 schema 与 help、面板用的两个路由、overlay 的键、存储格式和生成 prompt 都没有变。

**行为上的差别。** 记忆主链没有变：recall、自动提示、规则提示、unified fold、重建是同一份代码，不需要 rebuild。差别只有一处，而且是个修复：continuity 根目录里已经有一份 `probe.json` 时，5.1.20 每次引擎启动后的第一步会跳过注入（一段遗留探针里的提前 `return`，排在轮次检查之前），5.1.21 在这一步照常注入。除此之外，把 5.1.20 与 5.1.21 两个引擎并排跑七个场景——全新会话；规则与习惯的改动和折叠；按关键词选中的技能来了又走；连续五轮同样的工具回执；过大的 `rules.md`；带着 `probe.json` 和一个标签的目录；历史图设为 auto——七个场景追加的 carrier 逐字节相同，没有那次跳过的六个场景里 `inject-log.jsonl` 的行也相同。剩下的差别在写出什么，而不在模型看到什么：`probe.json`、`probe2.json`、`probe3.json`、`projection-state.json`、`history-map-probe.json` 不再写；`inject-log.jsonl` 每行的 `news` 字段是布尔值（5.1.20 及以前是一个对象）；carrier 写入失败时的错误键是 `context-inject`（5.1.20 及以前是 `thread-inject`）。另有一处措辞：技能正文的开头说明技能按关键词载入、关键词变化后换下，不再提线头。

**留下的文件。** 退役机制写在 continuity 目录下的文件——出厂 5.1.20 及以前的安装都有上面那五个；用过更早版本的机器上还有 `tags.json`、`tags.md`、`threads.json`、`turn-tags.jsonl`、`bc-index*`、`concepts.md`／`cmap.md`／`keywords.md`、`bootstrap.json`、`training.json`、`audit-state.json` 等——不再被读。5.1.21 不删除任何文件；中文安装指南的清理一节列出它们，规则是只归档、不删除。

**留给以后另行决定的。** 旧版回退检索仍与旧逐轮链共用的读取部分（`pre-step.mjs`）、`read_raw_chunk`、`session_log` 的旧参数、`./citation/turn-align` 与 `./citation/migrate-v2`，以及源码仓库里包之外的历史。

**文档。** `README.md` 新增“Per-step context carrier”与“Retired mechanisms”两节，去掉历史图与首次运行的提法；`PANEL.md`、`docs/API-NOTES.md`（新增“Package exports”一节）、`docs/PORTABILITY.md`、`INSTALL.md` 写明哪些东西走了；中文指南加上 5.1.21 一行和遗留文件清单。

### 5.1.20 的变化（本版未改动，照录）

**5.1.20：Fact 与 Topic 混排，前两条同规则，自动提示不再有 margin 拦截，Cue δ 退出设置，cue 默认值 τ 0.66／权重 0.78，一个 Topic 只出一次。** 前三处偏差都出自同一个来源——代码与维护者的设计不一致，而且没有任何记录说那是刻意决定；后三处是维护者看过回放与现场结果后的决定：

- **自动提示把 Cue δ 当成“第一名至少领先第二名的分差”。** 5.1.0 的 shadow 构建起就是如此：同族的第二名落在 δ 之内，整条提示就记 `ambiguous-margin`、不注入，哪怕第一名远在 Cue τ 之上。维护者的设计里 margin 从来不管第一条显示不显示——Cue τ 决定 1 选，2 选在分数顺位上选另一个 Topic 里最高的那条。维护者主会话的决策日志（只读统计）：228 条有分数的决策里 44 条注入，另有 142 条过了 Cue τ、仅因这一个原因被挡掉；现场的一例是正中的 Topic 排第二，落后一个无关 Topic 0.0135，于是什么都没出。
- **手动 recall 的第 2 条不过 Recall τ。** 5.1.5 起的规则是“Recall τ 只判最佳候选，可用后最高分前 2 条一起给”。维护者的规则是 cue 与 recall 一样：前两条都必须过 τ；带宽是另一回事，只在 recall 里管最早／最晚两槽——从 1 选的分数往下 0.04 以内的所有匹配值里取最早与最晚，不要求过 τ，也不参与 1 选、2 选。
- **Fact 与 Topic 从来不在同一个顺位里。** 两族各排各的，最高分更高的一族整族胜出。按维护者给的例子（Cue τ 0.68，前五名 0.688 topic1 的 fact1、0.685 topic1、0.684 topic2、0.683 topic2 的 fact1、0.683 topic1 的 fact3），旧代码走 Fact 一族，给出 fact1 与 topic2 的 fact1；设计要的是 fact1（topic1）与 topic2 整个 Topic（带它的全部 fact）。

5.1.20 的规则（cue 与 recall 共用，实现在 `selectTemporalHits`）：

- `recallCitationShadow` 返回 `ranked`：Fact 与 Topic 在同一个分数顺位里，每行带 `kind`。`matchKind` 现在是最高分那一行的种类；`rankedCandidates`／`rankedTopicCandidates` 仍单独保留两族。
- **1 选**：全场最高分，须过 τ（cue 用 Cue τ，recall 用 Recall τ）。
- **2 选**：顺位上下一条过 τ、且不属于 1 选所在 Topic 的候选，种类不限；同 Topic 的跳过，没有就不出第二条，不补低分。
- **最早／最晚**（只在 recall）：带宽 `[best − 0.04, best]` 内所有匹配值里最早与最晚各 1 条，Fact 与 Topic 一起看，不要求过 τ；与已展示命中同属一个 Topic 的条并入那条（见下文“一个 Topic 只出一次”），不补。
- 展示按槽位顺序、各带自己的格式：Fact 命中带父 Topic 与自己的原文引用，Topic 命中带全部成员 Fact；一个 Topic 只出一次。`memory_recall({ showMatches: true })` 的候选排名是同一个顺位，`T`／`F` 标出种类。
- 自动提示：不再有 `ambiguous-margin`；`cueMaxHits` 默认 2，写 `1` 的 overlay 仍只出 1 条。

离线回放（维护者主会话的索引，只读）：五组典型问题各写一个短版和一个长版，共 10 个有证据的输入，另有 9 组该沉默的输入 18 个；τ 0.60–0.70 × w 0.70–0.80，6×6 设计格点外加细网格。每个格点都由 5.1.20 源码的 `decideCitationCue` 判定；953 个设计格点另用 5.1.20 的 `recallCitationShadow` 端到端核对（喂入存好的 query 向量），0 处不一致。结果：

| 格点（τ / w） | 主集命中（/10） | 该沉默的输入误触发（/18） | 说明 |
|---|---|---|---|
| 0.66 / 0.78（维护者现场值，5.1.20 起的包默认值） | 8 | 1 | 旧规则同一格点 7 个：多出的一条正是过去被 `ambiguous-margin` 挡掉的；误触发不变 |
| 0.68 / 0.80（5.1.16–5.1.19 的包默认值） | 5 | 0 | τ 与 w 提高后，现场值下命中的三个候选落到线下（此处 0.657、0.658、0.675） |
| 0.66 / 0.80 | 6 | 0 | w 到 0.80 再掉两个 0.657–0.658 的候选 |
| 0.64 / 0.78 | 8 | 4 | τ 降低只换来误触发 |

τ 是主杠杆，w 管误触发：长版输入的误触发从 w 0.70 的 7 个降到 w 0.78 的 0 个，命中不掉。2 选救回的主集只有 1 条（1 选是错的 Topic，2 选是正中的 Topic）；混排让 2 条提示同时带了 Fact 与 Topic 两种命中。没命中的两个输入一个最高分只有 0.576，另一个正中的 Topic 只有 0.611，范围内没有不大幅增加误触发的格点能捞到。全部 28 条有证据的输入合起来看，τ 0.66／w 0.78 答对 18 条、误触 1 条，τ 0.68／w 0.80 答对 12 条、误触 0 条。样本小，题目与判定由维护者定，结论只对这份索引成立。

**维护者看完回放后的三个决定（2026-12-03）：**

- **Cue δ 滑条删掉，包默认值用 0.66／0.78。** Cue δ 所管的 margin 已经取消，这个值也就没有设置可留：面板的 Cue δ 滑条移除，设置接口拒绝 `cueDelta`，`memory_settings` 报六个阈值，`citationShadow.calibration.delta` 不读不写——旧 overlay 里存着的值原样保留，保存不会再写出这个键（5.1.19 的安装器还会把它写成 0.03，5.1.20 起不再写）。cue 的包默认值改为 τ 0.66、权重 0.78，即维护者现场的两个值；cue 权重在运行时的回退值跟随包默认值。
- **同一个 Topic 只出一次。** 维护者在 5.1.20 的候选构建上做了一次手动 recall：1 选是一条 Fact，后面又跟着同一个 Topic 的 Topic 块，带着“同…，不重复。”的占位行。他的规则：按 `topicKey` 做全局身份去重，同一个 Topic 只保留信息量更大的一个，找不到不同的 Topic 就只给一条，不输出占位行。查到的原因在最早／最晚两槽：它们此前可以与前两条同 Topic，而身份按“种类：id”算，Fact 与它的父 Topic 行是两个身份；Fact 与父 Topic 行的 BM25 部分通常相同、只差 cosine，所以“Fact 是 1 选、父 Topic 行紧随其后、差不到 0.04”是常态——把 46 条回放输入按 recall 设置（Recall τ 0.55、权重 0.65）过一遍，43 条有命中的结果里 10 条重复同一个 Topic。现在最早／最晚条若与已展示的命中同属一个 Topic（Topic key 相同，或成员 Fact 相交），就并进那条：同 Topic 的另一条 Fact 丢掉；Topic 行只有那一条 Fact 时也丢掉（信息量相同，保留 Fact 命中的外形）；Topic 行还有别的成员 Fact 时取代那个 Fact 命中的位置，因为 Topic 块带着全部成员。合并掉的位不补。同一个结果里不再有重复的 Topic 或 Fact，占位行删除；Topic key 不同但 Topic 文字相同的 Fact 命中，仍按 5.1.15 的规则文字只写一遍、后一处指回。自动提示不受影响——它的两条命中本来就分属不同的 Topic，第二条也跳过列出 1 选那条 Fact 的 Topic 行。同样 46 条输入回放，重复从 10 条降到 0 条（5 条是 Fact 命中被 Topic 块取代，5 条是重复位去掉）。
- **旧库里“双重引用”的单元不用管，正确做法是 rebuild。** 指解析器直接写入的单元：它的 `displayText` 同时带 Topic 文字和 Fact 的 token 形式，所以同一个 Fact 的文字会出现两遍。5.1.20 不为它加处理；维护者的索引里没有这种单元——全部 Fact 都是 `citation-unit/v3`，`displayText` 与 `text` 相同，维护者的日志里注入过的 23 个 Fact Match 块引用都只写一遍。

5.1.20 安装器的改动沿用 5.1.12、5.1.16 的先例，只动仍等于旧默认值的值：五个 hybrid 字段照写，其中 `cueHybridWeight` 现在写 0.78；`calibration.tau` 只在它仍是 0.64、0.68 或 0.70（5.1.12、5.1.16、5.1.13 的默认值）时改到 0.66，`calibration.status` 不变，面板上自己选的值保留；`calibration.delta` 不再写。维护者自己的 overlay 上什么都不动：它本来就运行在 τ 0.66、w 0.78。不改存储格式与生成 prompt，不需要 rebuild。

### 5.1.19 的一项变化（本版未改动，照录）

**5.1.19：纯文档——本地小模型要在安装时下载。** 记忆链的每一个向量都由本地的小模型 `Xenova/bge-small-zh-v1.5` 算出：Fact 与 Topic 的向量、`memory_recall` 的 query 向量、自动提示的匹配、`memory_rebuild` 与 `catchup`、修正与恢复、压缩后的折投影。npm 包里不带这个模型，记忆链也不会自己下载。5.1.18 及以前的文档只写了“权重不随包”并列出四个必需文件，没有一处写从哪里下载、多大、怎么核对、没有它会怎样、每台机器都要在启用记忆前自己备一份。于是很容易漏掉：embedder 只在第一次使用时检查，从不在启动时检查，所以机器上没有模型时插件照样加载、工具照样列出、冷启动验收照样通过，直到第一次算向量才失败。维护者的立场：“默认关闭”说的是要不要给某个会话启用记忆；模型是比它更靠前的前提，没有它就没有向量可用。

5.1.19 只改文档：

- **`docs/MODEL.md`** 围绕下载重写：固定的仓库与 revision、四个文件的大小与 SHA-256、官方地址与镜像地址、目录放在哪里、`embeddingModel` 怎么写、一次调用的模型检查，以及 embedder 实际抛出的三种报错。
- **`README.md`、`INSTALL.md`、`docs/PORTABILITY.md`** 用简短的形式说同一件事；`INSTALL.md` 的冷启动验收一节写明验收本身看不出模型缺失。
- **中文安装指南**：规则第 12 条（装好包不等于记忆可用）、3.5 节（下载并核对）、第六节第 9 项（本地 BGE 检查）、分诊一节的一条、变更表的 5.1.19 一行；**重建指南**的前置条件第 4 条和**自查表**的主链说明指向它。
- **顺手更正**：README 的主链图还把 hybrid 检索写成“等权”，而 5.1.12 起两个权重分别是 0.65 与 0.8。

5.1.19 不改任何源码、随包配置和 `package.json` 的文件清单，不动 overlay 里的任何值，没有迁移，不需要 rebuild。记忆已经在正常用的机器本来就备好了模型，什么都不用做。

模型的身份：仓库 `Xenova/bge-small-zh-v1.5`，revision `75c43b069aac4d136ba6bc1122f995fedcfd2781`；四个文件共 24,451,050 字节，逐个的大小与 SHA-256 见 `docs/MODEL.md`，其中权重文件 `onnx/model_quantized.onnx`（24,010,842 字节）的 SHA-256 为 `15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc`。这四个哈希取自源码仓库的 `models/CHECKSUMS.txt`。

5.1.19 在 2026-12-03 的核对：

- 官方地址 `huggingface.co` 在维护者的网络下连接超时。四个文件从镜像 `hf-mirror.com` 按固定 revision 下载，HTTP 200，逐个与哈希一致（24,010,842 字节的权重文件用了约 6 秒）。
- 下载下来的文件用包里的 `createBgeEmbedder` 加载：输出 512 维、模长为 1 的向量，首次加载约 0.6 秒；放在带空格和中文的路径下结果逐位相同。
- 三种情况各触发一次真实报错：overlay 不写 `embeddingModel`（预设默认路径，四个文件全缺）、绝对路径缺权重文件、不带 `./` 的相对路径——原文与文档所写逐字相同。
- 指南里的 PowerShell 代码块按原文在 Windows PowerShell 5.1 下执行：下载与哈希核对对镜像通过，并列出四个文件的大小；模型检查输出 `BGE check OK: 512 dimensions`；对缺权重文件的目录输出 `BGE check failed: memory embedder: local Xenova model is incomplete; …` 并以退出码 1 结束。对官方地址，下载在第一处连接错误处即停止，与指南的说明一致。sh 版本的代码块在 Git Bash 下对镜像执行，四个文件 `shasum -c` 全部 OK。
- 维护者本机正在使用的模型目录（只读核对）：四个文件的大小与哈希与本报告一致。

5.1.19 没有验证的：官方地址或其他网络下的下载；Node 22、23 下的模型检查（只在 Windows 的 Node 24.21 上跑过）。模型检查证明的是文件与这个 profile 的运行环境；端到端的证明仍是重建之后真实的 `memory_recall`。

### 5.1.18 的一项变化（本版未改动，照录）

**5.1.18：`session_log` 的 `grep` 输出更安静。** 5.1.17 把 `session_log` 放回预设后的第一次真机使用（维护者主会话，2026-12-02 22:12，`grep` 带 `context: 1, limit: 10`，查的是用户很多轮之前贴过的一个编号）得到的结论是“能用，但输出太杂”：25 个匹配、显示 10 个，每个带一行 `before`、一行 `after`，而邻行大多是内部事件（`session-log-deepseek/delivery-accepted`、`job/registered`、步骤标记）或被下一行重复的工具调用；模型在推理里说了一遍这个词、接着写进命令里，就连出两行；头行带完整 session id，每行是毫秒级 UTC 时间；显示的 10 行是最早的 10 个，最新的一批被截掉，末行只能要求把词写得更具体。`grep` 的代码自工具写成以来没有改过——5.1.17 只是注册了它、重写了 help。

5.1.18 的改动（只改输出）：

- **一处一行。** 同一个模型步骤里的命中——助手消息、它发出的工具调用和这些调用的结果——合成一处、一行：`seq=77915,77916 [assistant→tool-call] 11-04 14:29: …`；超过三个 seq 时写成区间 `seq=20…24 (5 hits)`。用户消息、折叠摘要这类没有步骤号的事件单独成行。事后在那一轮结束后的日志窗口上回放（窗口因此多含两处后来的提及）：旧代码报 27 个匹配，新代码读作 21 个命中、16 处。5.1.18 装上后的第一次真机调用（2026-12-02 23:20，模型自己选了 `limit: 8`、没传 `context`）返回 22 个命中、17 处，共 10 行、约 2.1k 字符，末行给出 `afterSeq=80074`。两次真机调用（5.1.17 与 5.1.18）都用了 11.6 秒——读 115 MB 会话日志的时间，不是搜索本身。
- **只搜对话。** 搜的是：用户说的话、助手的回复与工具调用、工具结果。不搜：以 user 角色进来的注入内容（运行环境快照、时间、规则提示、记忆提示）、系统提示、内部事件，以及这个工具自己以前的 grep 调用（调用、参数和结果）——否则每次搜索都会搜到上一次搜索的参数。折叠摘要（`gist`）和 developer 消息只在 `roles=gist`／`roles=developer` 时才搜。
- **短本地时间，头行不带 session id。** `MM-DD HH:MM`，宿主本地时间（只有命中跨年时才带年份）：`session_log grep · query="…" · 21 hits in 16 places · times are local`。
- **从新到旧与翻页。** `order="newest"` 最新的在前；`afterSeq`／`beforeSeq` 限定 seq 范围。列表被截断时末行写明怎么取剩下的：`[showing 10 places, oldest first; 6 newer places not shown: raise limit (max 100), order=newest, or afterSeq=137177]`。`roles` 或 seq 范围把命中全挡掉时，会说明原因，而不是只给一句 `no matches`。
- **`roles`。** 逗号分隔，取 `user, assistant, tool-call, tool, gist, developer` 的子集，默认前四类。未知的名字、错误的 `order`、非整数的边界都会被拒绝，并写明合法的取值。
- **`context`** 现在只附对话事件，跳过内部事件；默认仍是 0，help 里要求先用 0 看位置、再用 `get` 读完整事件。

同一个窗口上的输出大小（只读回放：把那次调用的参数原样喂给新旧两版的 `grepRange`）：同样的参数（`context: 1, limit: 10`）前后都是 32 行——`context: 1` 本来就是每处附两行——但邻行现在是对话，不再是投递回执和任务登记；默认参数（`context` 0）是 16 处、共 17 行、约 4.0k 字符；`order: "newest", limit: 5` 是 7 行、约 1.4k 字符，末行给 `beforeSeq=137187` 用来往回翻；`roles=user` 只剩一条命中——用户自己的那句话。

5.1.18 不动 overlay 里的任何值，没有迁移，不需要 rebuild。工具清点不变：源码里 19 个工具定义，预设注册 13 个。

### 5.1.17 的四项变化（记忆提示“何时撤掉”的一句已由 5.1.20 改写，其余未改动，照录）

**1. `session_log` 回到预设。** 面板的“工具汇总”只列出实际观测到的 Continuity 工具 schema，没有注册的工具不会出现。`session_log` 一直在包里，但 5.0.0 的发布提交（2026-11-18）把它的注册放到了 `legacyAbcK === true` 之后，而随包的预设补丁写的是 `legacyAbcK: false`；从那次提交到 v5.1.16，这道门一直在源码里。结果是从 5.0.0 到 5.1.16 的每个版本里，Continuity 预设都没有关键词检索：`read_seq_range` 按 seq 读、`memory_recall` 是语义检索，宿主自带的文件 grep 搜的是磁盘文件，而会话记录在磁盘上是 zstd 压缩帧。维护者主会话的日志里，最后一次 `session_log` 调用停在 2026-11-18 04:16（seq 99715），此后再没有。

5.1.17 去掉这道门，`session_log` 无条件注册，help 重写：它搜的是会话原文本身，不替代 `memory_recall`，适合已经知道准确说法（人名、文件名、报错、某个词）时要看它在本会话里出现在哪里；`grep` 的 `query` 是至少 2 个字符的字面文本（不分大小写、不是正则），逐个事件搜索用户、助手、工具调用与结果，跳过系统提示，返回 seq、角色、时间和前后片段；`context` 0–10 附前后事件的一行预览；`get` 按 seq 读、`index` 列折叠、`stats` 看上下文占比；`session` 默认当前会话。recall 与 cue 的页脚、`memory_recall` 的 help 都指向它。

5.1.17 时的已知限制：`grep` 按时间先后列出匹配，默认 20 条、最多 100 条；一个词出现很多次时，最新的一批可能被截掉。**5.1.18 起已解决**（见本节 5.1.18 部分）。

工具清点：源码里共 19 个工具定义。预设现在注册 13 个——`session_log`、`session_asset`、`child_asset`、`ptc_handoff`、`read_seq_range`、`read_raw_chunk`、`memory_recall`、`memory_related`、`memory_rebuild`、`memory_correction`、`memory_forget`、`memory_restore`、`memory_settings`。其余 6 个（`continuity`、`recall`、`recall_exact`、`memory_repair`、`concept_trial`、`concept_propose`）是 5.0.0 起刻意不再注册的旧工具，模块留在源码里，不进预设，所以也不进工具汇总页（5.1.21 起这些模块离开包，见第三节 5.1.21 一节）。

**2. 记忆提示去重只看上下文，身份按命中的种类。** 5.1.16 及以前有两层机制叠在一起：每个真实用户轮次开头，pre-step 先把上一轮的提示从会话表面撤掉；随后决策日志对 30 分钟内注入过的同一条记忆一律记 `recent-duplicate`，不再注入。两层都是按时间或按轮次处理，没有一层看提示是否还在上下文里。维护者主会话的日志（只读统计）：会话记录里有 196 条 `memory-cue` 事件和 197 条 `memory-cue-retired` 事件，几乎每条提示都被撤过一次，存活时间就是到下一个用户轮次——例如 seq 136763 注入、64 秒后 seq 136774 撤掉，seq 136735 注入、137 秒后撤掉；2026-11-27 至 2026-12-02 的决策日志有 249 条决策，其中 3 条被 `recent-duplicate` 拦下（2 条仅因时间窗）。维护者的意见是：用时间来限制这件事没有道理——提示刚过一次折叠，这条记忆就既不在上下文里也不允许回来。

5.1.17 的规则：

- 上一轮的提示留在会话表面。每个真实用户轮次，决策都会拿到仍在表面上的提示（`visibleCueTexts`），每条 decision 记录它展示了什么（`presented`）。
- **身份按命中的种类算**（维护者对初稿的更正——初稿只按 Topic 比较）：Fact 命中只和“当时以 Fact 命中展示了同一条 Fact”的提示算同一条记忆；Topic 命中只和“当时以 Topic 命中展示了同一个 Topic”的提示算同一条记忆。两者是或的关系：Fact–Fact 相同，或 Topic–Topic 相同。
- 两种命中互不顶替：Topic 提示里列出的成员 Facts 不算“展示过这些 Fact 命中”，Fact 提示里带出的父 Topic 也不算“展示过这个 Topic 命中”。Topic 提示之后，命中其成员 Fact 仍是一条新提示；Fact 提示之后，命中其父 Topic 仍是新提示。
- 最佳命中已在上下文里时，提示原地保留、本轮不注入：decision 带 `keptInContext: true`，原因只有 `already-in-context`，`wouldInject` 与 `injected` 都是 false。
- 最佳命中换成同类里的另一条记忆，或者没有候选过 Cue τ（5.1.19 及以前还要过 δ；5.1.20 起 δ 不再参与），旧提示才被撤掉。保留只在 live 投递被允许时发生；关掉 `boundaries.allowLiveInjection` 后下一轮照旧撤掉。
- 提示只要离开了上下文——被折叠，或被别的记忆替换——下一轮就可以再注入，不管隔了多久。`recent-duplicate`、`recentCitationUnitIds` 与 `autoRecall.historyWindowMs` 都不再存在。
- 没有 citation state 的会话走的旧版回退检索同理：只对仍在上下文里的指针不重复；最佳命中已在上下文里时原提示保留（`withheldTop`），不让次优记忆顶替，否则两条提示会逐轮互换。

**规则提示同样取消时间窗，τ 默认 0.56 → 0.66。** 规则提示是另一条链：提示只活一轮，下一个真实用户轮次先撤掉上一条。5.1.16 及以前，某条规则只要在 30 分钟内展示过就会被压住（`ruleCue.historyWindowMs`）；按同样的道理，这一层也是按时间处理而没有看上下文。5.1.17 把它一并取消：规则只看它是否适用于本轮，上一轮展示过的规则，下一轮只要仍在带宽内就再次展示；`ruleCue.historyWindowMs` 被接受并忽略。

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

- `show`（只读）：记忆共振（是否启用、模式、本 session 能否 recall、memory 工具是否授权、白名单数量、是否允许 live、provider 与 model）、citation shadow（是否启用、cue 模式、本 session 是否 live、calibration、是否已有 citation state、七个阈值；5.1.20 起为六个，`cueDelta` 退出设置）、规则提示（模式、本 session 是否 live、τ、δ）、unified fold（本 session 是否允许、citation fold 是否允许）、两份 overlay 的状态与本 session 是否在名单里，以及现在能否 `enroll`／`release`（不能时给原因）。其他 session 只给数量，不返回 overlay 路径。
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
| 全量 `npm test`（串行） | **301/301 PASS**，0 failed |
| citation 专项 | **248/248 PASS**，0 failed |
| 新增覆盖（5.1.22） | `engine-summarize`（新，一个测试文件，6 个用例，不随包）：走到继承式摘要的三条路——这个 agent 没有 citation 折、这一段里没有 citation 折用得上的东西、折自己失败（只告警一次，`citation fold … failed; using inherited summary`）——每条都只调用一次继承式摘要，长工具结果的预览带着指向本折的来源头，结果顶上加上来源头；agent 没有来源头时结果原样返回；摘要不是内容块列表时不加标注；在 unified fold 批次里的 agent 由批次作答，不调用继承式摘要。同一份测试文件对 5.1.21 正式包的源码运行，6 个里 5 个失败，错误都是 `ReferenceError: header is not defined`（第五节）。`citation-release`：发布说明有 5.1.22 一节，5.1.21 一节标为“本版未改动”。5.1.21、5.1.20、5.1.19、5.1.18 与 5.1.17 的覆盖全部保留并通过 |
| 用了却没有声明的名字（TypeScript 检查器读全部模块） | 5.1.21 相对 5.1.20 新增 3 处，都在 `engine.mjs`：`header`（本版修复）；5.1.20 自己带着的一处（`threads-core.mjs` 的 `eventText`）随该模块在 5.1.21 离开。本包相对 5.1.21 新增 0 处，那三处消失；剩下的只有运行环境的全局名（`Buffer`、`setImmediate`），检查器不认识它们而已。机器结果：`undefined-names-5.1.22.json` |
| 5.1.21 覆盖（保留） | `citation-protected-head`（重写，4 个用例）：受保护头的判定规则；没有受保护头时 `injectContext` 不追加任何消息；头出现后注入一次、同一轮不重复；真实的 step → system → carrier 序列通过格式检查器（检查器不在时跳过）。`context-carrier`（新，8 个用例）：新会话第一次拿到 `rules.md`／`habits.md` 全文、摘要和路径；没有这两个文件时从包里的模板补上；改了 `rules.md` 后原位替换 carrier、不出现第二条；carrier 被折叠出上下文后带着全文重新注入；上一条用户消息按关键词选中的技能连同正文注入、之后只留一行；连续三轮工具回执没有新内容时分叉提醒；`rules.md` 过大时体积提醒只出一次；每一步在 `inject-log.jsonl` 记一行，写明做了什么、为什么。`citation-release`：列出全部 90 个已删除路径并断言它们既不在包里也不在工作副本里；`src/index.mjs`、`cordis.patch.yml`、`src/engine.mjs` 和 `exports` 表里不再有线头工具、`legacyAbcK`、`safeMode`、历史图、刻面的名字；两份预设都用 `injection.enabled` 开关每轮注入；46 个 `exports` 子路径各自指向包里的文件；README 有“Per-step context carrier”与“Retired mechanisms”两节；发布说明里 5.1.20 一节标为“本版未改动”（这条断言随版本保留）。5.1.20、5.1.19、5.1.18 与 5.1.17 的覆盖全部保留并通过 |
| 5.1.20 覆盖（保留） | `citation-cue-presentation`（重写，8 个用例）：1 选加另一个 Topic 里的 2 选，手动 recall 保留四槽；第二名贴近不再静音、Cue δ 不读（δ 0.03／0／0.5 结论相同，τ 仍然把关）；维护者的五条例子（0.702／0.695／0.689／0.681／0.680，τ 0.68 → 出 0.702 与 0.681）；2 选必须过 τ 且换 Topic；永不带最早／最晚；**混排**——维护者的例子（0.688 topic1 的 fact1、0.685 topic1、0.684 topic2……，τ 0.68 → 出 fact1 与 topic2 整个 Topic），Topic 最高分在前、Fact 第二的反向混排，手动 recall 从同一个顺位取槽位；runtime 默认 2 条、`1` 只出 1 条、其他值回落 2。`citation-four-slot-presentation`、`citation-topic-presentation`、`citation-recall-quality-regression` 改到新规则：2 选要过 τ、要换 Topic，带宽内最早／最晚不过 τ 也给（维护者的例子：τ 0.55、1 选 0.57、带宽 0.04、2 选 0.56、最早 0.53、最晚 0.54）；同 Topic 的成员不再当 2 选，也不经时间槽重复出现。`citation-four-slot-presentation` 另加一例：**一个 Topic 只出一次**——1 选的 Fact 与同 Topic 的 Topic 行同为带宽内最早且最晚时只出一条、没有占位行；Topic 行还有别的成员 Fact 时取代 Fact 命中并列出两条；同 Topic 的 Fact 在带宽里不占位而别的 Topic 照出，不补位；Topic 命中在前时它在带宽里的成员 Fact 不占位（内联与 bundle 两种）；自动提示的第二条跳过列出 1 选那条 Fact 的 Topic 行。`citation-cue-presentation`、`citation-topic-presentation`、`citation-presentation-noise` 同步改到“带宽里与已展示命中同 Topic 的条并入那条”。`citation-query-cue`：δ 为 2、缺失或非数字都不再影响判定，τ 非数字才是 `invalid-calibration`。`citation-threshold-settings`：包默认值 τ 0.66／权重 0.78，设置模型里没有 `cueDelta`（带它的请求被拒绝；已存的 `calibration.delta` 原样带着、从不新建），面板没有 Cue δ 控件与提示、共六个数值，cue 权重的运行时回退值跟随包默认值。`citation-presentation-noise`、`citation-release`：候选排名带 `T`／`F`，文档与发布说明写明三条规则、两个新默认值与“一个 Topic 只出一次”，`cue.mjs` 的代码里不再有 `ambiguous-margin`、δ 只剩日志一处，`client.js` 里没有 Cue δ 控件。5.1.19、5.1.18 与 5.1.17 的覆盖全部保留并通过 |
| 5.1.19 覆盖（保留） | 一个测试文件 `citation-model-docs`（不随包，4 个用例）：`docs/MODEL.md` 固定仓库、revision、四个文件的大小与哈希、两个下载地址，文档里不再出现其他哈希；中文安装指南带同一份身份和同样的两条命令；包里没有模型文件（`package.json` 的 `files` 与 MANIFEST 都没有 `models/`）；三份入口文档都把模型写成单独下载；文档里的两条报错与 embedder 实际抛出的一致。5.1.18 与 5.1.17 的覆盖全部保留并通过 |
| 5.1.18 覆盖（保留） | `grep` 的头行不带 session id、一处一行；同一模型步骤里的命中合并、长区间写成跨度；注入内容与内部事件不被搜索；`context` 的邻行只有对话；`order`、`afterSeq`／`beforeSeq` 的翻页提示，`roles` 过滤及其两种无命中提示，三个参数校验错误；一次搜索搜不到自己以前的 grep 调用（助手消息里的调用块、调用事件、结果都被跳过，而同一消息里的其他文字和 `get` 的结果仍可搜到）。5.1.17 的覆盖全部保留并通过：身份按命中种类、`keptInContext`、规则提示 τ 0.66、`memory_settings` 的边界、漏折与 `resume` 修复、`catchup` |
| 5.1.17 覆盖（保留） | 预设入口在 `legacyAbcK: false` 下注册 `session_log`，两份预设都注册 `memory_settings`；`grep` 是字面检索（`H.P` 不当正则）、不分大小写、跳过系统消息、按时间先后列出、少于 2 个字符被拒；**身份按命中种类**：同一条 Fact 被 Fact 提示拦下而不被 Topic 提示拦下，同一个 Topic 被 Topic 提示拦下而不被 Fact 提示拦下，同一 Topic 下的另一条 Fact 会替换提示；pre-step 保留同一条、撤掉不再过门槛的那条、换成别的记忆，live 不被允许时不保留；`recent-duplicate`／`recentCitationUnitIds`／`historyWindowMs` 不再出现在 cue、runtime、quiet、host、config 与规则提示里，规则提示的历史记录函数已从模块中删除；规则提示 τ 默认 0.66，overlay 里显式的值和 `ruleCue.historyWindowMs` 都按约定处理；`memory_settings` 的输出不含其他 session 的 id，`enroll`／`release` 只改本 session 且同时落在文件和运行中的对象上，最后一个 session 拒绝 `release`，第二次写入失败时回滚，`autoEnroll: false` 时不执行；checkpoint 低于 state 的折被写入且 state 的 checkpoint 不动；观察器记录 projected／skipped／failed 三类结果并在日志里带 id；对已完成任务的 `resume` 不运行（包括完成后遗忘过 Fact 的情况）；过期的 staged fold 被重新生成而不是报 `staging missing`；`catchup` 不调 provider 就补上漏掉的折并报告跳过的标记，同一 session 有任务在跑时拒绝；overlay 上字符串 `provider` 被当作路由读取 |

测试环境：真实 DSH Electron Node（Electron 44.7.0 / Node 24.21.0，ASAR 启用），在最终源码上重跑。

## 五、tarball 解包验收

仅从正式 tarball 解包副本加载，结果 PASS：

- 解包副本与工作副本逐文件一致；MANIFEST 125/125；无 `.bak`／`test/`／`node_modules`。
- 5.1.22 的修复，从解包副本核对：（1）把 `engine-summarize.test.mjs` 放在解包副本的源码旁边运行（真实 DSH Electron），6 个用例全过；同一份测试文件放在 5.1.21 正式 tarball 的解包副本旁边运行，6 个里 5 个失败，错误都是 `ReferenceError: header is not defined`；（2）用已安装 DSH 自己的压缩模块，对一个合成会话跑真实的压缩事务（`compactRegion`，摘要那一次模型调用换成固定回答）：5.1.21 的引擎两次都抛 `header is not defined`，每次只多出开始、结束一对标记，没有摘要，原有事件与表面原样不动；本包的引擎在同一个会话上一次提交成功——开始标记、顶上带来源头的 `compaction/summary`、替换这一段的检查点消息、不带错误的结束标记；（3）两个正式 tarball 里的 `src/engine.mjs` 逐行比对，只多出连续的 4 行（1 行代码、3 行注释）；
- 5.1.21 的清理（本版未改动），从解包副本再次核对：90 个已删除路径一个都不在包里；`cordis.patch.yml` 与 `src/index.mjs` 里不再有线头工具、`legacyAbcK`、`safeMode`、历史图、`bc.json`、`facets.json` 的名字，两份预设都用 `injection.enabled` 开关每轮注入；46 个 `exports` 子路径各自指向包里的文件；用解包副本自己的引擎在合成会话上跑 `injectContext`——首轮注入一条带 `rules.md` 全文的 carrier（`source.kind` 为 `runtime-context`，节名仍是 `continuity:threads`），同一轮第二步不重复，改动 `rules.md` 后原位替换、表面仍只有一条，临时目录里没有写出 `probe*.json` 与 `projection-state.json`；
- `guides/` 下 4 份指南与发布到群友的版本内容一致（tarball 字节数与哈希以本报告所在分享包的 `SHA256SUMS.txt` 为准）。
- 面板六个控件（Recall τ、Cue τ、Recall hybrid 权重、Cue hybrid 权重、规则提示 τ、规则提示 δ）存在，没有 Cue δ 控件；5.1.20 改了 Cue τ、Cue hybrid 权重、Recall τ 三个控件的提示文字（Cue τ 的提示写明第一条和第二条都要达到，Cue hybrid 权重的提示以 0.78 为起始值）；规则提示 τ 的默认值显示为 0.66；工具汇总页的 `session_log` 与 `memory_settings` 两行来自实际观测到的 schema。
- 从解包副本加载 `createBgeEmbedder`：对缺权重文件的目录与不带 `./` 的相对路径，报错原文与 `docs/MODEL.md` 所写逐字相同；`docs/MODEL.md` 与安装指南里的下载、核对和模型检查命令取自解包副本的文档原文，在 Windows PowerShell 5.1 下执行通过（模型检查经维护者本机已安装的包模块运行，`host-adapters.mjs` 与本包逐字节相同）。下载那一条按原文从官方站 `huggingface.co` 执行——打包当天（2026-12-08）镜像站 `hf-mirror.com` 对所有模型路径返回 308、指向官方站，而 Windows PowerShell 5.1 的 `Invoke-WebRequest` 不跟随这种重定向，所以没有经镜像站验证；
- 从解包副本加载 `decideCitationCue`、`selectTemporalHits`（cue 与 recall 共用的选择函数）与 `recallCitationShadow`，按 5.1.20 的规则（本版未改动）逐条核对：维护者的两个例子（五条过 0.68 的候选 → 出 0.702 与 0.681；混排例子 → 出 fact1 与 topic2 整个 Topic）、2 选须过 τ 且换 Topic、带宽内最早／最晚不过 τ 也给、第二名贴近不再静音、Cue δ 不读；再在一份合成索引上跑 `recallCitationShadow`，确认返回的 `ranked` 把 Fact 与 Topic 排在同一个顺位里、每行带 `kind`；
- 一个 Topic 只出一次：从解包副本加载 `buildCitationPresentation`，三例——1 选的 Fact 与同 Topic 的 Topic 行同为带宽内最早且最晚时只出一条、没有占位行；Topic 行还有别的成员 Fact 时取代 Fact 命中、块里列出两条；Topic 命中在前时它在带宽里的成员 Fact 不占位；
- 包默认值：从解包副本加载 `DEFAULT_CITATION_THRESHOLDS`，Cue τ 为 0.66、cue 权重为 0.78、没有 `cueDelta`；解包副本的 `client.js` 里没有 Cue δ 控件（`memory-cue-delta`），设置接口的源码不再接受 `cueDelta`。

机器结果：`theseus-whale-dsh-continuity-5.1.22.verification.json`、`PACKAGE-VERIFICATION-5.1.22.json`、`5.1.22-scan.json`、`unpacked-rule-check.json`、`unpacked-regression.json`、`undefined-names-5.1.22.json`。

## 六、隔离安装

`install-5.1.22.ps1` 在独立目录以假 profile 与假 pnpm 执行，结果 PASS：`installedVersion = 5.1.22`，`unrelatedConfigPreserved = true`，安装目录的 125 个文件逐一核对。

本版没有新的迁移规则：安装器只换了版本号、包哈希和依赖路径，overlay 规则一条没变。保留下来的规则里，5.1.20 的三处会动 overlay，都只动仍等于旧默认值的值：`calibration.tau` 仍是 0.64、0.68 或 0.70 时改到 0.66（`status` 不变，面板上自己选的值保留；没有 `tau` 的 calibration 对象写上 0.66）；五个 hybrid 字段照写，其中 `cueHybridWeight` 写 0.78；`calibration.delta` 不再写（旧值原样保留，没有这个键也不新建）。5.1.17 的那条规则保留：overlay 里 `ruleCue.tau` 仍等于 0.56 或 0.62 时改为 0.66；没有这个键的 overlay 不写入（跟随默认值），其他值保留。隔离测试跑了三遍：第一遍的 overlay 带 `ruleCue.tau = 0.56`，装后为 0.66，`mode` 与 `liveSessionIds` 不变；第二遍带 0.62，装后为 0.66；第三遍带 0.6，装后仍为 0.6。cue 的规则另跑七个 overlay，每个都核对安装后的值、`status`、安装器报告与“无关配置未变”：`calibration.tau` 0.68、0.70、0.64 各自改到 0.66；面板上选的 0.72 保留；没有 `tau` 的 calibration 对象写上 0.66；`cueHybridWeight` 0.8 与 0.5 都写成 0.78；`calibration.delta` 0.02、0.03、0.05 原样不动（0.02 不再像 5.1.13–5.1.19 那样被改成 0.03），没有这个键的装后仍没有。不读也不写 `autoRecall`——隔离测试里 overlay 的 `autoRecall` 前后一致。

安装器保留 5.1.16 起的两项保护：依赖路径指向 `analysis/release-5.1.22/`，与上一版不同，迫使 pnpm 重新解析；装完后从 tgz 里直接读出 `MANIFEST-v5.json`，比对安装目录的 MANIFEST 哈希并逐文件核对全部条目，不一致就抛错回滚。

隔离测试含一个反向用例：假 profile 里预先放旧构建、pnpm 为空操作时，安装器必须拒绝并回滚，回滚后目录里仍是 5.1.21（按代码标记核对：旧构建的 `src/engine.mjs` 里没有读来源头的那一行），overlay 里的 `ruleCue.tau` 也保持原值。结果 PASS。

## 七、真实环境边界

- **打包与隔离测试完成时，本构建尚未安装到维护者本机**；维护者本机运行的是 5.1.21。本构建的修复只在隔离环境里验证过：两套测试、对两个正式 tarball 解包副本的回归测试，以及用已安装 DSH 的压缩模块在合成会话上跑的压缩事务（第五节）。所有验证里摘要那一次模型调用都是固定回答，没有调用 provider；真实会话上的一次压缩还没有跑过。维护者本机随后装上本构建的结果记在源码仓库的发布记录里，不在本报告内。
- **维护者本机没有遇到这个缺陷。** 本机自 2026-12-07 14:43 装上 5.1.21 到打出本包时，只有主会话有写入，其中没有任何压缩标记：5.1.21 期间本机没有尝试过压缩。
- **5.1.21 已于 2026-12-07 安装到维护者本机并通过验收**：离线核对与模型检查 PASS，overlay 的值零变化；启动验收 PASS（14:51，插件加载，没有新的崩溃日志）。
- **5.1.20 已于 2026-12-03 安装到维护者本机并通过验收**（含“一个 Topic 只出一次”）：离线核对与模型检查 PASS；启动验收 PASS（插件加载，没有新的崩溃日志）。
- **5.1.19 已于 2026-12-03 02:16 安装到维护者本机并通过验收**：离线核对与模型检查 PASS；启动验收 PASS（09:06 插件加载，没有新的崩溃日志）。
- **5.1.18 已于 2026-12-02 23:03 安装到维护者本机并通过验收。** 启动验收（23:04）：进程晚于安装完成时间启动，插件 23:04:10 加载，主会话 23:04:17 重开，没有新的崩溃日志，配置、citation state 与 app.asar 的哈希与安装前一致。第一轮（23:19–23:20）：`session_log grep` 返回新头行——22 个命中、17 处、共 10 行、约 2.1k 字符；同一轮里 **`keptInContext` 路径第一次在真机出现**：上一轮注入的 Topic 提示仍在上下文里，本轮最佳命中是同一个 Topic，提示原样保留、没有重注；规则提示 τ 0.66，最高分 0.625 未过线、没有注入。当时装到本机的是修正文档前的 5.1.18 构建：代码与 5.1.18 正式包逐字节相同，只有 `RELEASE-NOTES.md` 与报告的措辞不同（正式包把 5.1.17 那次调用的匹配数由 27 更正为 25）。尚未在真机上遇到触发条件的只剩 `fold-observations.jsonl`（重建完成后的第一次压实）。
- **漏折修复只在合成数据上验证**：报告者的 state 没有被改动，`catchup` 也没有在那份会话上执行过。装上 5.1.17 或之后的版本后，对该会话调用一次 `memory_rebuild({ action: "catchup" })` 即可补上缺的折——它不调 provider。
- **未执行真实 rebuild、probe、forget、correction、restore 或 resume**；开发测试全部在隔离合成 home 中运行。
- 已知问题：DSH 0.2.2-rc.5 桌面壳在本机偶发启动期 `fetch failed / ECONNRESET` 崩溃，重启即可；与 Continuity 无关。
- 未执行 `npm publish`、git commit 或 git push。

## 八、分享包

分享 zip 只包含正式 tarball、三份指南、本报告和 `SHA256SUMS.txt`，不包含真实记忆、forgotten 文件、测试临时目录、node_modules、日志或临时监听配置。
