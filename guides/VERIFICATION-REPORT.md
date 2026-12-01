# DSH Continuity 5.1.11 正式包验证报告

验证对象：`@theseus-whale/dsh-continuity@5.1.11`

正式 tarball：`theseus-whale-dsh-continuity-5.1.11.tgz`

本版是文档与指南版本：**代码逻辑与 5.1.10 完全相同**，只刷新了 README／INSTALL／API 说明中停留在 5.1.4 的内容，包内附带 4 份指南，并修正面板阈值提示里过期的“hybrid 0.90”文字。记忆生成、检索、遗忘／恢复与原文回读主链没有行为变化。

对群友而言，上一版是 5.0.10，5.1.x 是记忆主体的一次换代：**从 5.0.x 升级并继续使用记忆必须做一次全量 rebuild**（逐块单行摘要 → Topic + Fact + 原始轮引用）。报告严格区分离线结构验收、真实 Host 测试与维护者本机部署；本机之外的现场效果由群友自行验证。

## 一、包完整性

| 项目 | 实际结果 |
|---|---|
| tarball 字节数 | 512671 |
| tarball SHA-256 | `3e12c044818ab4681c094ba48fd8c7eee174e420a80d2db60276e2ca08e4ce90` |
| npm pack 文件数 | 226 |
| manifest 内容记录 | 225 条，另含 `MANIFEST-v5.json` 自身 |
| unpacked size | 1776301 bytes |
| Node CLI | 未暴露，包内无 `bin/` |
| 包内指南 | `guides/` 下 4 份（安装与升级、运行与工具自查、Memory-Rebuild 值守、本报告） |
| 敏感信息与私有数据扫描 | PASS（本机用户名、本机路径、个人姓名／邮箱、token、API key 字面量均无命中） |
| `test/`、`node_modules`、`.test-temp`、`*.tgz`、`.bak` | 均未打入 tarball |

逐文件路径、字节数和 SHA-256 与解包副本一致（`verify-5.1.11/package`，0 mismatch）。5.1.0 至 5.1.10 的既有 tarball 与报告保持独立，未被改写。

## 二、功能范围（相对群友上一版 5.0.10）

| 版本 | 变化 |
|---|---|
| 5.1.0 | 记忆主体改为 Topic + Fact + 原始轮引用（`citation-shadow/v2`）；`memory_rebuild` 做一次全量重建；选择 Continuity 预设时自动登记当前 session |
| 5.1.1 | 显式 Fact 删除与 forgotten 语义排除（已被 5.1.2 的软遗忘取代） |
| 5.1.2 | `memory_correction` 只负责修正一条 Fact；删除改为独立的 `memory_forget`（软遗忘 Fact 或 Topic 及其成员，rebuild 后由 Host 映射等价项） |
| 5.1.3 | 新增 `memory_restore`（`search` → `restore` 两阶段恢复软遗忘内容） |
| 5.1.4 | 每个工具有统一的中文 HELP，全部支持 `action="help"`；输出头显示真实检索耗时；页脚改为紧凑索引 |
| 5.1.5 | 生成 prompt 升到 **v31**（Topic／Fact 改为最小充分命题、保留本质特征词、禁止自报统计）；Recall 展示改为最多 4 条（最高分前 2 条 ＋ `[best − 0.04, best]` 带内最早／最晚各 1 条，不足不补） |
| 5.1.6／5.1.7 | 重建：Facts 结构错误带反馈重试；预算复核无效时保留原始 Facts；Topic 超限重试后以 `complete-with-review` 放行；全部折验证后一次原子提交；共享原子写入（Windows `EPERM`／`EBUSY` 有界重试） |
| 5.1.8 | 默认检索改为 cosine 与 BM25 等权 hybrid（`topicWeight = 0.35`）；Recall τ 只判定最佳候选；修复 v3 Fact 的 Topic 词项通道与中文分词边界；help 要求 query 保留完整原句。**老 overlay 必须手动迁移五个字段** |
| 5.1.9／5.1.10 | 删除 39 个不可达模块与 mood 运行路径；恢复 `./memory/pre-turn` 导出；修剪 16 个指向不存在测试的 `test:*` 脚本 |
| 5.1.11 | 文档刷新；包内附带 4 份指南；面板阈值提示文字修正。无代码行为变化 |

## 三、源码与静态检查

| 检查 | 结果 |
|---|---|
| `npm run check` | PASS |
| `npm run check:citation` | PASS |
| 全量 `npm test`（串行） | **232/232 PASS**，0 failed |
| citation 专项 | **210/210 PASS**，0 failed |
| 可达性审计（与 5.1.7 审计同法，先在 5.1.7 解包上复算并逐项一致） | 199 模块／180 可达／16 不可达但导出 ＋ 2 个有意保留（`facets/worker.mjs` 被导出 `./facets/service` 引用；`memory/load-gate.mjs` 是 `./memory/pre-turn` 的私有依赖） |
| 代码差异（相对 5.1.10） | 仅 `client.js` 三条阈值提示字符串；`src/` 与 `test/` 的逻辑未变（版本断言与文档断言除外） |

测试环境：真实 DSH Electron Node（Electron 44.7.0 / Node 24.21.0，ASAR 启用），在最终源码上重跑。

## 四、tarball 解包验收

仅从正式 tarball 解包副本加载，结果 PASS：

- 解包副本与工作副本逐文件一致；MANIFEST 225/225；无 `.bak`／`test/`／`node_modules`。
- `guides/` 下 4 份指南与发布到群友的版本内容一致（tarball 字节数与哈希以本报告所在分享包的 `SHA256SUMS.txt` 为准）。
- `import('./src/memory/pre-turn.mjs')` 在真实 Electron Node 下加载并导出 `PreTurnController`。
- `memory_recall` 的 help 文本包含“默认将 cosine 与 BM25 等权融合”“最多 4 条”“保留当前完整原句”。

机器结果：`theseus-whale-dsh-continuity-5.1.11.verification.json`、`PACKAGE-VERIFICATION-5.1.11.json`。

## 五、隔离安装

`install-5.1.11.ps1` 在独立目录以假 profile 与假 pnpm 执行，结果 PASS：`installedVersion = 5.1.11`，五项 hybrid 值正确，`unrelatedConfigPreserved = true`。安装器校验 tarball 哈希、备份 profile／包／配置，失败时自动回滚。

## 六、真实环境边界

- **5.1.11 未安装到维护者本机。**本机运行的是代码相同的 5.1.10（2026-12-01 20:07:43 冷安装 PASS，冷启动核验 PASS，插件加载、`state.json` 不变）。
- 5.1.9 下的观测：自动 Cue 正常注入；`mood.jsonl` 在 28 个 pre-step 后字节不变（mood 运行路径已移除，数据文件保留）。
- **未执行真实 rebuild、probe、forget、correction 或 restore**；开发测试全部在隔离合成 home 中运行，没有触碰真实记忆。
- 已知问题：DSH 0.2.2-rc.5 桌面壳在本机偶发启动期 `fetch failed / ECONNRESET` 崩溃，重启即可；与 Continuity 无关（宿主侧代码无任何 `fetch` 调用；5.1.7／5.1.8 时代同样发生）。
- 未执行 `npm publish`、git commit 或 git push。

## 七、分享包

分享 zip 只包含正式 tarball、三份指南、本报告和 `SHA256SUMS.txt`，不包含真实记忆、forgotten 文件、测试临时目录、node_modules、日志或临时监听配置。
