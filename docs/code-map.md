# 代码语义地图

## 记录如何到达用户

```mermaid
flowchart LR
  DSH["DSH 会话与工作区"] --> Trace["轨迹与调用投影"]
  Hosts["Pi / Codex / Claude / Antigravity"] --> Adapters["宿主读取器与适配器 (analyzers/)"]
  Adapters --> Cut["便携轨迹与证据切点"]
  Trace --> Tree["轨迹树 (view/trace/)"]
  Cut --> Tree
  Trace --> Eval["单会话 Eval"]
  Cut --> Eval
  Trace --> Overview["项目级 Eval 总览 (view/workspace/)"]
  Cut --> Overview
  Trace --> Query["只读取证查询"]
  Cut --> Query
  Tree --> Draft["选区与诊断草稿"]
  Eval --> Draft
  Overview --> Draft
  Eval --> Tables["同切点 Eval 指标表"]
  Tables --> Report["诊断证据与报告组件 (report/)"]
  Query --> Report
```

## 单向分层结构

仓库核心模块保持严格自底向上的单向无环依赖（由 [architecture-invariants-test.mjs](../test/complexity/architecture-invariants-test.mjs) 守护）：

1. **`design/` & `lib/`**：零向上依赖的基础原语（视觉 Token、双语 i18n、Zstd/有界文件读取、工具报错归因、控制状态与缓存效率公式）。
2. **`analyzers/`**：五大宿主只读记录读取器、会话适配器、DSH 预设与上下文重合分析（仅依赖 `lib/` 及共享模型声明）。
3. **`view/` & `report/`**：正式轨迹树画布（`view/trace/`）、Eval 工作台（`view/workspace/`）、当前上下文侧栏（`view/current-context/`）、便携页面生成与离线 Geist HTML 报告渲染。
4. **`skill/`**：唯一权威诊断与取证 Skill 模板源。
5. **`plugin/` & `scripts/`**：各宿主接入层（`analysis-view`、`trajectory-tools`、`portable-tools`、`antigravity`、`claude`、`codex`）及确定性资产构建、打包与校验脚本。
6. **`test/`**：集中管理的单元、分析器、视图、报告、宿主插件、架构不变量与跨浏览器 Playwright 回归测试。

## 关键入口索引

| 入口 | 关键语义 | 源码位置 |
| --- | --- | --- |
| DSH 路径页 | 用版本化切点加载阶段数据，子会话与细节按需读取 | [宿主路由](../plugin/analysis-view/lib/index.js) · [阶段与资源](../plugin/analysis-view/lib/trace-stages.js) |
| DSH 总览 | 版本化摘要先查缓存，原始记录在低优先级队列中逐个投影；首批即展示，后续批次保留筛选和记录身份 | [总览服务](../plugin/analysis-view/lib/eval/overview/service.mjs) · [数据投影](../plugin/analysis-view/lib/eval/overview/data.mjs) · [分批装配](../plugin/analysis-view/lib/eval/overview/app.js) |
| 便携入口 | Pi 保留分支，Codex 读官方历史并关联匹配的 rollout，Claude 使用明确选中的 transcript | [CLI](../scripts/trajectory-view.mjs) · [单会话装配](../view/generate.mjs) · [项目总览](../view/overview.mjs) |
| 原文与切点 | 读取与查询使用相同快照标识。报错、同参返回和未知结果来自配对的证据 | [便携切点](../plugin/portable-tools/sources.mjs) · [DSH 关联读取](../plugin/trajectory-tools/lib/linked-read.js) |
| 诊断线索与代码执行 | 共用调用和失败证据，按来源、轮次归组；程序提供调查方向，草稿分来源列出取证查询 | [信号规则](../plugin/analysis-view/lib/eval/findings.mjs) · [代码投影](../plugin/analysis-view/lib/eval/code-data.mjs) · [草稿](../plugin/analysis-view/lib/eval/diagnosis.js) |
| 最终报告 | 从冻结的 Eval 表组织结论；流程图的节点和连线显式绑定证据，构成、趋势和表格保留原统计范围 | [指标表](../report/evaluation.mjs) · [流程图](../report/flow.mjs) · [报告写作](../report/WRITING.md) |
| 页面、语言、报告 | 宿主适配放在入口。界面文字和原始日志分开，生成包保留字体、模板和声明的依赖 | [总览装配](../plugin/analysis-view/lib/eval/overview/render.mjs) · [语言运行时](../lib/i18n.mjs) · [报告绑定](../report/AUTHORING.md) |
