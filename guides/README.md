# Guides

5.1.15 的四份中文指南，与 npm 包内的 `guides/` 同源（包内副本只把 tarball 自身的字节数／哈希写成“见 SHA256SUMS.txt”）：

1. [安全自安装与升级指南](INSTALL-AND-UPGRADE.md)：冷安装、唯一性检查、overlay 迁移、回滚
2. [运行与工具自查表](TOOLS-AND-RUNTIME-SELFCHECK.md)：当前应加载哪些工具，Recall／Cue／Related／Rebuild 各应看到什么
3. [Memory-Rebuild 安全操作与值守指南](MEMORY-REBUILD-OPERATIONS.md)：status → probe → start → 值守 → 验收，取消与恢复
4. [正式包验证报告](VERIFICATION-REPORT.md)：本版验证了什么、没验证什么

英文概览见 [../README.md](../README.md) 与 [../INSTALL.md](../INSTALL.md)。

[archive/](archive/) 与 [../docs/history/guides-4.9.x/](../docs/history/guides-4.9.x/) 是 4.x／5.0.x 时代的旧指南；它们描述的 A/B/C/K 表、审计、`dsh-continuity` 命令行等机制在 5.x 已不存在，只作历史参考。
