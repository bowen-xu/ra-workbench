# 旧版 SQL 迁移夹具

来源为 Workbench `c54f79601cc6bd5fb778b939535a4ef95dd32d70`。
父仓 `scripts/prepare-sqlite-baseline.mts` 从已验证归档生成这些文件，
`manifest.json` 保存版本、原文件、SHA-256 和原外键关闭策略。

230 个 SQL 文件及原内联迁移 1 组成 231 项实际序列，最新版本为 232，214 已退役。
这些文件保留原字节，包括 0150、0153、0231 的末尾空行。
本目录的 Git whitespace 属性只豁免该不可变输入的末尾空行检查。
原迁移的升级或修正通过后续编号实施，夹具一致性由逐文件 SHA-256 验证。
