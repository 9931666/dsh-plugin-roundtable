# AGENTS.md · RoundTable 插件

开始任何工作前，先读：

- [docs/SPECIAL-POINTERS.md](docs/SPECIAL-POINTERS.md) —— 插件现状、关键文件地图、少读上下文的入口、红线、目录与验证命令。
- 如果用户正在让你做 `1.0.0-rc.21` 升级，再读当前升级计划：
  `F:\AI\DSH\1changyong\maintenance\roundtable-upgrade-plan-v2.md`
  （v2 是权威设计；旧的 `roundtable-upgrade-plan.md` 已过时）。

要求：
- 不要整仓通读；先看地图，再按功能 grep 少量文件。不要读 `node_modules`、`lib`、生成的 logo 文件。
- 不要改写用户真实会话/会议数据来测试。
- 不要 push、不要 npm publish；除非用户明确要求，否则只做本地改动并准备交付物。
- 改完代码后按地图里的命令跑 typecheck、测试、构建；更新文档时同步更新 `docs/SPECIAL-POINTERS.md`。
