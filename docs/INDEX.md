# 功能索引

Trajectory Tree 把 DSH、Pi、Codex、Claude Code 与 Antigravity 的会话记录组织成执行路径、Eval 和可复核的诊断证据。

| 模块 | 用途 | 入口与实现 |
| --- | --- | --- |
| 统一只读 CLI | 跨五宿主扫描本地会话、检查宿主状态、查询取证、查看配额与静态上下文重合 | [CLI 入口](../bin/trajectory-tree.mjs) · [实现](../scripts/cli.mjs) · [宿主发现](../analyzers/host-discovery.mjs) |
| 宿主接入 | 读取宿主原生记录并保留分支、事件定位和数据粒度 | [各宿主命令与打包](host-entrypoints.md) · [能力与语言](host-compatibility.md) · [适配器](../analyzers/) |
| 轨迹树 | 浏览行动路径、工具反馈、文件、目标和上下文变化；回合收尾可跳到该轮，上下文抽屉给出该轮花费 | [路径页](analysis-view-design.md) · [统计口径](metric-framework.md) · [页面源码](../view/trace/) · [页面装配](../view/render.mjs) · [DSH 加载](../plugin/analysis-view/lib/trace-stages.js) |
| 当前上下文侧栏 | 按轨迹七类缩放查看当前保留内容，压缩后以保留面为准，正文按需读取 | [数据、交互、性能与源码](current-context-sidebar.md) |
| Antigravity 侧栏与技能 | 缩放查看最近请求中的系统分段、工具定义、Skill 与消息，配套三项按需技能（`ctx` / `trace-analysis` / `context-profile`）与只读 CLI | [安装与数据边界](../plugin/antigravity/README.md) · [原生请求读取](../analyzers/antigravity-records.mjs) · [会话与快照](../analyzers/antigravity-store.mjs) |
| 单会话 Eval | 在同一切点查看轮次耗时、用量、工具和报错，按选区生成诊断草稿 | [统计口径](metric-framework.md) · [数据模型](../plugin/analysis-view/lib/eval/data.mjs) · [便携入口](../view/eval.mjs) |
| Eval 总览 | 按预设查看当前配置、Skill 使用、诊断和窗口表现；保留历史证据与跨重启缓存 | [总览入口](host-entrypoints.md#eval-总览) · [首页设计](eval-home.md) · [工作台源码](../view/workspace/) · [正式服务](../plugin/analysis-view/lib/eval/workspace-service.mjs) |
| 取证查询 | 从摘要下钻到原始记录、关联调用、文件或统计切点 | [DSH 工具](../plugin/trajectory-tools/README.md) · [便携 CLI / MCP / Pi](../plugin/portable-tools/README.md) · [字段](trajectory-fields.md) |
| 代码执行分析 | 在 Eval 单列命令与 PTC 失败信号、原代码、执行链和后续结果，按记录装填根因诊断 | [命令取证](host-entrypoints.md#命令诊断) · [代码执行方法](../skill/trace-analysis/references/code-execution.md) · [通用处置](../skill/trace-analysis/references/disposition.md) |
| 工具摘要与错误位置 | 共用增删行数、读取量和字符量；在详情定位报错行列与原因，保持 PTC 层级 | [口径、排版与性能](tool-feedback.md) · [共用实现](../lib/tool-feedback.mjs) |
| 诊断方法 | 把用户的关注点变成可执行的取证步骤，并给出可核查的改法与诊断出口 | [诊断入口与方法索引](diagnostic-prompts.md) · [过程诊断](../skill/trace-analysis/SKILL.md) · [静态剖面](../skill/context-profile/SKILL.md) |
| 诊断判定规则 | 识别反馈与执行层，直接生成四类处置线索；图、详情和装填共用依据与调查指南 | [规则与验收](diagnostic-rules.md) · [独立处置规则](../plugin/analysis-view/lib/eval/diagnostic-rules.mjs) |
| 上下文重合指标 | 在当前预设跨系统提示、项目指令、工具说明、Skill 与注入片段比较相同文本，展示原句、来源、加载位置与覆盖比例 | [指标口径与入口](context-overlap.md) · [分析器](../analyzers/context-overlap.mjs) |
| 加载项管理 | 右侧抽屉汇总 Skill 使用情况，按预设独立停用与恢复；工具、插件明确作用范围与缓存影响 | [交互与原生路径](capability-management.md) · [策略组件](../plugin/analysis-view/lib/skill-policy.js) |
| 报告 | 从 Eval 同切点指标组织结论、交叉分布、证据流程图与构成图，装配为独立 HTML | [写作规范](../report/WRITING.md) · [组件与绑定](../report/AUTHORING.md) · [流程图](../report/flow.mjs) · [编写流程](report-authoring-workflow.md) · [渲染入口](../scripts/trajectory-report.mjs) |
| 架构与测试校验 | 单向分层不变量、关键时序保证、全量原生/浏览器回归及归档包验收 | [代码语义地图](code-map.md) · [不变量测试](../test/complexity/architecture-invariants-test.mjs) · [全量测试入口](../scripts/run-tests.mjs) · [包验收](../scripts/test-trajectory-packages.mjs) |

维护与下一阶段目标见[路线图](ROADMAP.md)。

## 构建与源码归属

| 路径 | 维护方式 |
| --- | --- |
| `plugin/analysis-view/lib/trace/page.html`、`page.js` 和轨迹模型 | [轨迹页构建脚本](../scripts/build-trace-page.mjs)从 `view/trace/` 确定性生成（支持 `--check`） |
| `plugin/analysis-view/lib/trace/shared/` | [共享资源脚本](../scripts/sync-view-assets.mjs)从 `lib/`、`analyzers/` 与视图资源同步 |
| `plugin/analysis-view/lib/eval/workspace/` | [Eval 同步脚本](../scripts/sync-eval-workspace.mjs)从 `view/workspace/` 及 `analyzers/` 生成安装资源 |
| `plugin/analysis-view/lib/current-context/` | [共享资源脚本](../scripts/sync-view-assets.mjs)从 `view/current-context/` 与 `view/workspace/` 生成 |
| `plugin/antigravity/sidecars/context_board/app.js`、`styles.css` 与 `native/` | [Antigravity 同步脚本](../scripts/sync-antigravity.mjs)从 `analyzers/`、`lib/` 与 `view/` 生成；[安装器](../scripts/install-antigravity.mjs)仅分发前端运行文件 |
| 各宿主的诊断 skill | [Skill 同步脚本](../scripts/sync-host-skills.mjs)从 `skill/` 分发正文、资源和宿主元数据 |
| `dist/trajectory-tree-*` | [宿主打包脚本](../scripts/package-trajectory.mjs)按入口依赖和资源清单生成 |
| `.dsh/` 与 `report/out/` | 本地运行缓存、检查和导出产物 |
