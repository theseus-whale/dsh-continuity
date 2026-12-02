# DSH Continuity 5.1.14 正式包验证报告

验证对象：`@theseus-whale/dsh-continuity@5.1.14`

正式 tarball：`theseus-whale-dsh-continuity-5.1.14.tgz`

本版是规则提示（Rule Cue）的门槛版本：**规则提示 τ 与规则提示 δ 进入面板**，与 Recall／Cue 的五个值并列，保存只写入改动过的值并即时作用于当前进程；规则提示每一轮重新读取这两个门槛。默认值不变（τ 0.56、δ 0.06），没有安装迁移。规则提示仍只用余弦，没有 hybrid 权重。记忆生成、存储格式、v31 prompt、自动 Cue 的展示与门槛、遗忘／恢复与原文回读主链都没有变化，不需要 rebuild。

对群友而言，上一版是 5.0.10，5.1.x 是记忆主体的一次换代：**从 5.0.x 升级并继续使用记忆必须做一次全量 rebuild**（逐块单行摘要 → Topic + Fact + 原始轮引用）。报告严格区分离线结构验收、真实 Host 测试与冻结快照实验；本机之外的现场效果由群友自行验证。

## 一、包完整性

| 项目 | 实际结果 |
|---|---|
| tarball 字节数 | 524620 |
| tarball SHA-256 | `a47974c1fb792181f8aabaac5704db98370efd2c30377d2b4b1a2b89e022a41e` |
| npm pack 文件数 | 226 |
| manifest 内容记录 | 225 条，另含 `MANIFEST-v5.json` 自身 |
| unpacked size | 1807613 bytes |
| Node CLI | 未暴露，包内无 `bin/` |
| 包内指南 | `guides/` 下 4 份（安装与升级、运行与工具自查、Memory-Rebuild 值守、本报告） |
| 敏感信息与私有数据扫描 | PASS（本机用户名、本机路径、个人姓名／邮箱、token、API key 字面量均无命中） |
| `test/`、`node_modules`、`.test-temp`、`*.tgz`、`.bak` | 均未打入 tarball |

逐文件路径、字节数和 SHA-256 与解包副本一致（`verify-5.1.14/package`，0 mismatch）。5.1.0 至 5.1.13 的既有 tarball 与报告保持独立，未被改写。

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
| 5.1.14 | **规则提示 τ／δ 进入面板**（默认不变：0.56／0.06），保存即时生效；规则提示保持纯余弦、无权重；`rule-cue-log.jsonl` 新增 `tau`、`delta` 字段 |

## 三、为什么把规则提示的门槛放进面板、为什么不给它权重

规则提示（`[规则提示·相关条目]`）用本地 BGE 把当前用户输入与 `rules.md`／`habits.md` 的逐条规则做余弦比较，取“分数 ≥ max(τ, 最高分 − δ)”的全部条目注入。它与记忆 Cue 的区别在于**选择方式**：记忆 Cue 只取最佳 1 条，规则提示取整条带宽——所以 δ 直接决定一轮带几条。

**数据。** 对维护者本机 live 日志的回放（412 行，其中 234 轮实际评估、108 次注入；其余 176 轮因规则全文已在上下文而跳过）：最高分的中位数是 0.63，泛用条目在无关轮次也能拿到 0.57–0.61。τ 决定触发频率——0.56 时 67.5% 的轮次过线，0.62 时 53.4%，0.66 时 31.2%；δ 决定条数——δ 0.06 时平均每次注入 3.16 条、42% 带 4 条以上（最多 8 条），δ 0.03 时 2.17 条、18%。回放只按分数重新切分已记录的候选，没有重算近期去重，所以是近似值。

**不加 hybrid 权重。** 规则提示要判断的是“某条行为规则是否适用于当前任务”，这是语义判断。本项目的 BM25 按每次查询的最大值归一化，每条候选都有 (1 − w) 的分数下限；规则库只有几十条，任务消息与某条规则共用几个词（“安装”“会话”“版本”）就足以把词项证据顶到最高分，再由带宽把它的邻居一起带进来。live 数据显示问题出在带宽而不是排序函数，所以正确的调节量是 τ 与 δ。

## 四、源码与静态检查

| 检查 | 结果 |
|---|---|
| `npm run check` | PASS |
| `npm run check:citation` | PASS |
| 全量 `npm test`（串行） | **240/240 PASS**，0 failed |
| citation 专项 | **218/218 PASS**，0 failed |
| 新增覆盖 | 规则提示门槛写入 overlay 顶层 `ruleCue`（保留 `mode`、`liveSessionIds`），没有该对象时创建；保存后 live 对象身份不变且余弦带宽随之变化；只改 τ 不动 δ；不含规则提示值的保存不新增 `ruleCue`；`ruleCue` 不是对象时拒绝写入；逐轮重读门槛而 `mode`／`liveSessionIds` 保持安装时值；面板七个控件 id |

测试环境：真实 DSH Electron Node（Electron 44.7.0 / Node 24.21.0，ASAR 启用），在最终源码上重跑。

## 五、tarball 解包验收

仅从正式 tarball 解包副本加载，结果 PASS：

- 解包副本与工作副本逐文件一致；MANIFEST 225/225；无 `.bak`／`test/`／`node_modules`。
- `guides/` 下 4 份指南与发布到群友的版本内容一致（tarball 字节数与哈希以本报告所在分享包的 `SHA256SUMS.txt` 为准）。
- 面板七个控件（Recall τ、Cue τ、Cue δ、Recall hybrid 权重、Cue hybrid 权重、规则提示 τ、规则提示 δ）存在。

机器结果：`theseus-whale-dsh-continuity-5.1.14.verification.json`、`PACKAGE-VERIFICATION-5.1.14.json`、`rule-cue-gate-replay.json`（本版的日志回放）。

## 六、隔离安装

`install-5.1.14.ps1` 在独立目录以假 profile 与假 pnpm 执行，结果 PASS：`installedVersion = 5.1.14`，五项 hybrid 值正确（0.65 / 0.8）；**安装器不写规则提示的任何值**——没有 `ruleCue.tau`／`delta` 的 overlay 继续用默认值，`unrelatedConfigPreserved = true`。5.1.13 的 Cue τ／δ 迁移逻辑原样保留（仅当 overlay 已有 `calibration` 对象时写 0.70／0.03，`status` 不变）。

## 七、真实环境边界

- **打包时 5.1.14 未安装到维护者本机。**本机运行的是 5.1.13（2026-12-02 08:45:57 冷安装 PASS，重启后插件加载）。
- **未执行真实 rebuild、probe、forget、correction 或 restore**；开发测试全部在隔离合成 home 中运行，日志回放只读 `rule-cue-log.jsonl`，没有触碰真实记忆。
- 已知问题：DSH 0.2.2-rc.5 桌面壳在本机偶发启动期 `fetch failed / ECONNRESET` 崩溃，重启即可；与 Continuity 无关。
- 未执行 `npm publish`、git commit 或 git push。

## 八、分享包

分享 zip 只包含正式 tarball、三份指南、本报告和 `SHA256SUMS.txt`，不包含真实记忆、forgotten 文件、测试临时目录、node_modules、日志或临时监听配置。
