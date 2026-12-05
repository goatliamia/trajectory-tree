# 2026-11-16 代码扫描复核

本轮重新观察当前受版本管理的 JS / MJS 源码，替换 11 月 11 日的旧读数。固定范围、提交、模块图、复杂度分布与最高单元见[代码状态](code-status.md)。

## 范围与扫描链路

纳入 `analyzers`、`design`、`experiments`、`lib`、`plugin`、`report`、`scripts`、`skill`、`view`，以及正式 UI 的 `docs/demo/layout-review` 和 `docs/demo/preset-context`。测试文件、fixtures、依赖目录和构建输出不纳入该源码面；法则与验收 CLI 作为维护入口保留。

生成的轨迹资源、模型、Eval workspace 与当前上下文安装资源计入发行体量，排除出手写函数/文件排名。浏览器拼装片段的全局关系与宿主动态调用仍需要运行世界，不能从独立源码上下文推出它们不存在。

CR 先解析完整静态模块清单，再按消费者的所选静态 import/export 闭包分批观察。每批一次收集文件值依赖、未读绑定、未读导入、初始化调用与 rest 排除角色，不导出完整关系模型。初始整批运行触及原生观察器默认 4GB 上限，分批后完成；扫描只在显式运行维护脚本时发生。

修正了扫描器自身的三个问题：

- 旧源码面漏掉正式 UI 源码，现在一并观察。
- 旧缓存只依赖文件名单、引擎提交和未提交 diff；同路径的新提交可能命中旧图。现在校验实际源码字节、编译器、配置与收集脚本，分批缓存同样以来源哈希绑定上下文。
- 快照日期改为实际扫描日期，不再取最后一次提交的日期；相对引擎路径按调用目录解析。

## 确认并处理的线索

六处未使用的导入已清理：

| 文件 | 绑定 |
| --- | --- |
| [当前预设采集](../lib/dsh-current-preset.mjs) | `configuredEnablement` |
| [注入研究构建](../scripts/build-injection-study.mjs) | `createHash` |
| [工具研究构建](../scripts/build-tool-study.mjs) | `dirname` |
| [诊断夹具查询](../scripts/query-diagnostic-fixtures.mjs) | `join` |
| [路径页检查](../scripts/check-trace-page.mjs) | `readFileSync` |
| [Eval 资源同步](../scripts/sync-eval-workspace.mjs) | `existsSync` |

[Skill 页面](demo/preset-context/skill-manager.js)移除了三个结果不再被消费的遍历：列表重复段计数，以及详情中的旧文本对、重复段查询。显示内容仍由既有图表、当前正文和上下文重合入口提供。

2026-11-17 增量复核：将工作区尚未暂存的非忽略源码（`lib/tool-control.mjs`、`bash-observer.mjs`、`tool-control.js`、`trace-symbols.js` 等）一并纳入 `selectSources`（共 403 个文件、688 对依赖），并清理本轮新增与改动文件中的 4 处未读绑定：

| 文件 | 绑定 | 处理 |
| --- | --- | --- |
| [便携分析入口](../plugin/portable-tools/analysis.mjs) | `session`、`turnIds` | 移除 `inspectData` 解构中未消费的两个字段 |
| [路径子代理布局](demo/layout-review/geist-actors.js) | `tight`、`compact` | 移除 `geistActionGeometry` 改为自适应图区高度后遗留的闲置阈值变量 |
| [路径工具枝条](demo/layout-review/geist-tools.js) | `sign` | 移除 `geistResultBranchBody` 抽离后未再使用的方向符号变量 |
| [上下文重合视图](demo/preset-context/context-overlap-view.js) | `data` | 移除 `renderScope` 未消费的首个参数并同步调用端 |

未读绑定中的占位参数、捕获参数、rest 字段剔除和具有初始化调用的声明，分别检查其语义。未读名字本身不是删除初始化、改变回调签名或移除浏览器拼装全局的依据。

## 旧摘要与解读接口的口径

`digest / interpret` 曾把连续调用写成冗余，把错误结果写成目标未达成，把缺少调用/消息记录写成未推进；客户端降级路径也存在同样结论。现统一到[共用观察模块](../plugin/analysis-view/lib/incident-facts.js)：

- 保留检测计数与证据序号，将必要性、任务结果和推进情况列为待核对。
- 错误与重复调用的关联使用明确的调用身份，取消相邻三个 seq 的推测。
- 缺少调用或助手消息的轮次提供轮次起点作为证据锚点，不判断整轮没有推进。
- 错误标记不能证明模型看到了哪些上下文，也不能证明 Harness 没有处理。
- 解读提示允许“无需进一步处置”，不强制形成实现改动。兼容字段 `severity` 用于信号排序，界面显示为信号权重。

V1 冻结输入与历史输出保持原样。迁移检查保留检测计数、类型与原始证据；不再要求新接口逐字重复旧的影响断言。新增回归直接检查必要轮询、换路径完成、未闭合/中止轮次、相邻无关错误，以及实际解读请求的提示与证据。形状、差分及迁移的 15 项变异均被检测到。

## 如何使用读数

`projectPresetContext`、`adaptPiSession` 和 Codex 事件分派仍是较复杂的维护点。圈复杂度描述分支结构，不能作为卡顿或无效工作的证明；本轮没有按数值机械拆分它们。

当前依赖数字是所选编译上下文中的文件值引用。指向 Node 内建库、宿主 SDK 或未纳入来源的模块请求，继续保留边界说明，不按缺陷数统计。程序调用名称的词法检查另行核对手写模块；真实宿主、浏览器和打包路径由对应回归验证。

复跑：`node scripts/code-status.mjs --engine <engine-root> --refresh`。关系引擎不在仓库内，路径由维护者本地提供。

详细来源哈希、每批结果与复核记录保存在本机 `.dsh/code-status/`，不随包分发。
