# 代码状态

<!-- 由 scripts/code-status.mjs 生成，请勿手改。 -->

快照：2026-12-07 · 提交 `84123dd`

源码面：466 个文件 · 68,371 行 · 14,939 个函数或方法

依赖：759 对文件级值依赖 · 40 组跨模块方向 · 13 组模块内部方向

复杂度：圈复杂度合计 55,543，其中手写部分 41,144 · 中位数 1 · 最高 253

## 模块

| 模块 | 文件 | 行 | 函数 | 圈复杂度 | 单文件最高 | 扇入 | 扇出 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `plugin/analysis-view` | 136 | 24,196 | 5,640 | 20,774 | 4,428 | 110 | 71 |
| `plugin/antigravity` | 53 | 15,015 | 2,981 | 11,617 | 4,428 | 29 | 19 |
| `docs/demo/layout-review` | 46 | 5,747 | 1,573 | 5,055 | 398 | 6 | 7 |
| `scripts` | 76 | 4,809 | 936 | 2,302 | 154 | 14 | 52 |
| `analyzers` | 36 | 4,705 | 894 | 4,213 | 590 | 30 | 20 |
| `plugin/trajectory-tools` | 21 | 3,943 | 622 | 3,020 | 613 | 20 | 7 |
| `lib` | 20 | 3,059 | 210 | 1,152 | 392 | 19 | 6 |
| `docs/demo/preset-context` | 24 | 1,895 | 832 | 3,022 | 407 | 22 | 12 |
| `view` | 15 | 1,752 | 370 | 1,165 | 245 | 7 | 6 |
| `report` | 16 | 1,690 | 526 | 1,875 | 381 | 14 | 13 |
| `plugin/portable-tools` | 11 | 1,023 | 290 | 1,129 | 313 | 10 | 10 |
| `experiments` | 7 | 443 | 54 | 181 | 91 | 2 | 3 |
| `design` | 1 | 45 | 5 | 19 | 19 | 1 | 0 |
| `plugin/codex` | 2 | 32 | 6 | 19 | 14 | 1 | 2 |
| `plugin/claude` | 1 | 11 | 0 | 0 | 0 | 0 | 0 |
| `skill` | 1 | 6 | 0 | 0 | 0 | 1 | 0 |
| **合计** | **466** | **68,371** | **14,939** | **55,543** | | | |

扇入、扇出按文件计：模块内至少有一个文件被别的文件依赖，或被依赖，就计一次。

轨迹页及模型/共享资源、Eval workspace 与当前上下文安装资源是生成副本，计入发行体量，但不进手写函数与文件排名。正式 UI 的 `docs/demo/layout-review/` 与 `docs/demo/preset-context/` 源码参与排名。

## 模块依赖

```mermaid
graph LR
  m_plugin_analysis_view["plugin/analysis-view<br/>136 文件"]
  m_plugin_antigravity["plugin/antigravity<br/>53 文件"]
  m_docs_demo_layout_review["docs/demo/layout-review<br/>46 文件"]
  m_scripts["scripts<br/>76 文件"]
  m_analyzers["analyzers<br/>36 文件"]
  m_plugin_trajectory_tools["plugin/trajectory-tools<br/>21 文件"]
  m_lib["lib<br/>20 文件"]
  m_docs_demo_preset_context["docs/demo/preset-context<br/>24 文件"]
  m_view["view<br/>15 文件"]
  m_report["report<br/>16 文件"]
  m_plugin_portable_tools["plugin/portable-tools<br/>11 文件"]
  m_experiments["experiments<br/>7 文件"]
  m_design["design<br/>1 文件"]
  m_plugin_codex["plugin/codex<br/>2 文件"]
  m_plugin_claude["plugin/claude<br/>1 文件"]
  m_skill["skill<br/>1 文件"]
  m_scripts -->|57| m_plugin_analysis_view
  m_scripts -->|30| m_analyzers
  m_scripts -->|15| m_report
  m_analyzers -->|14| m_plugin_analysis_view
  m_analyzers -->|13| m_lib
  m_scripts -->|13| m_lib
  m_view -->|11| m_plugin_analysis_view
  m_scripts -->|11| m_view
  m_plugin_portable_tools -->|10| m_analyzers
  m_plugin_portable_tools -->|10| m_plugin_trajectory_tools
  m_view -->|9| m_plugin_portable_tools
  m_scripts -->|9| m_plugin_trajectory_tools
  m_report -->|7| m_lib
  m_scripts -->|7| m_design
  m_report -->|6| m_plugin_analysis_view
  m_view -->|6| m_lib
  m_view -->|6| m_analyzers
  m_lib -->|6| m_analyzers
  m_docs_demo_layout_review -->|6| m_lib
  m_scripts -->|6| m_plugin_portable_tools
  m_scripts -->|6| m_docs_demo_layout_review
  m_scripts -->|5| m_experiments
  m_plugin_portable_tools -->|5| m_view
  m_report -->|4| m_design
  m_report -->|4| m_plugin_trajectory_tools
  m_analyzers -->|4| m_plugin_trajectory_tools
  m_plugin_codex -->|4| m_plugin_portable_tools
  m_plugin_codex -->|4| m_view
  m_plugin_portable_tools -->|3| m_plugin_analysis_view
  m_plugin_portable_tools -->|2| m_lib
  m_experiments -->|2| m_plugin_trajectory_tools
  m_lib -->|2| m_scripts
  m_scripts -->|2| m_skill
  m_analyzers -->|2| m_plugin_antigravity
```

图上画 34 组至少两对文件的跨模块依赖；下表按文件对列出前 12 组。

另有 6 组只有一对文件，未画入图：`lib → plugin/trajectory-tools`、`scripts → plugin/antigravity`、`lib → plugin/analysis-view`、`analyzers → experiments`、`lib → docs/demo/layout-review`、`scripts → docs/demo/preset-context`。

| 依赖 | 文件对 | 见证 | 例子 |
| --- | ---: | ---: | --- |
| `scripts` → `plugin/analysis-view` | 57 | 350 | `scripts/build-readme-media.mjs → plugin/analysis-view/lib/index.js`；`scripts/build-readme-media.mjs → plugin/analysis-view/lib/trace/fonts.mjs` |
| `scripts` → `analyzers` | 30 | 314 | `scripts/dsh-management-config.mjs → analyzers/preset-current.mjs`；`scripts/preset-source-inventory.mjs → analyzers/static-declaration.mjs` |
| `scripts` → `report` | 15 | 74 | `scripts/build-readme-media.mjs → report/compile.mjs`；`scripts/build-readme-media.mjs → report/render.mjs` |
| `analyzers` → `plugin/analysis-view` | 14 | 200 | `analyzers/cr-pwsh.mjs → plugin/analysis-view/lib/trace/shared/pwsh-observer.mjs`；`analyzers/eval-insights.mjs → plugin/analysis-view/lib/eval/diagnostic-rules.mjs` |
| `analyzers` → `lib` | 13 | 64 | `analyzers/claude-adapter.mjs → lib/tool-control.mjs`；`analyzers/claude-reader.mjs → lib/bounded-file.mjs` |
| `scripts` → `lib` | 13 | 54 | `scripts/dsh-management.mjs → lib/dsh-skill-catalog.mjs`；`scripts/dsh-management.mjs → lib/lifecycle-observation.mjs` |
| `view` → `plugin/analysis-view` | 11 | 58 | `view/eval.mjs → plugin/analysis-view/lib/eval/data.mjs`；`view/eval.mjs → plugin/analysis-view/lib/eval/render.mjs` |
| `scripts` → `view` | 11 | 42 | `scripts/trajectory-report.mjs → view/eval.mjs`；`scripts/trajectory-report.mjs → view/overview.mjs` |
| `plugin/portable-tools` → `analyzers` | 10 | 112 | `plugin/portable-tools/analysis.mjs → analyzers/codex-adapter.mjs`；`plugin/portable-tools/runtime.mjs → analyzers/codex-reader.mjs` |
| `plugin/portable-tools` → `plugin/trajectory-tools` | 10 | 66 | `plugin/portable-tools/analysis.mjs → plugin/trajectory-tools/lib/io-outcome.js`；`plugin/portable-tools/analysis.mjs → plugin/trajectory-tools/lib/tool-intervals.js` |
| `view` → `plugin/portable-tools` | 9 | 48 | `view/eval.mjs → plugin/portable-tools/sources.mjs`；`view/eval.mjs → plugin/portable-tools/usage.mjs` |
| `scripts` → `plugin/trajectory-tools` | 9 | 34 | `scripts/report-fixture-source.mjs → plugin/trajectory-tools/lib/index.js`；`scripts/build-preserved-demo.mjs → plugin/trajectory-tools/lib/tool-attribution.js` |

模块内部依赖 452 对，占全部文件对的 60%。

## 复杂度

分布与排名只看手写单元。

| 圈复杂度 | 函数 |
| --- | ---: |
| 1–5 | 9,684 |
| 6–10 | 791 |
| 11–20 | 462 |
| 21–40 | 175 |
| 41+ | 93 |

最高的函数或方法：

| 单元 | 位置 | 圈复杂度 | 行 |
| --- | --- | ---: | ---: |
| `buildAntigravityDataset` | `analyzers/antigravity-adapter.mjs:483` | 253 | 541 |
| `buildAntigravityDataset` | `plugin/antigravity/sidecars/context_board/native/antigravity-adapter.mjs:483` | 253 | 541 |
| `analyzeDshCacheCompaction` | `lib/dsh-cache-compaction.mjs:156` | 241 | 563 |
| `analyzeDshCacheCompaction` | `plugin/antigravity/sidecars/context_board/native/trace/shared/dsh-cache-compaction.mjs:156` | 241 | 563 |
| `projectPresetContext` | `analyzers/preset-context.mjs:20` | 190 | 148 |
| `adaptPiSession` | `analyzers/pi-adapter.mjs:78` | 184 | 100 |
| `<匿名>` | `analyzers/codex-adapter.mjs:203` | 161 | 118 |
| `bindFigure` | `report/contract.mjs:40` | 130 | 86 |
| `describeCall` | `docs/demo/layout-review/step-insight.mjs:43` | 127 | 110 |
| `describeCall` | `plugin/antigravity/sidecars/context_board/native/trace/models/step-insight.mjs:44` | 127 | 110 |
| `describeCall` | `plugin/antigravity/sidecars/context_board/native/trace/page.js:1266` | 127 | 110 |
| `renderOverview` | `docs/demo/layout-review/base/branches.js:36` | 112 | 153 |

复杂度合计最高的文件：

| 文件 | 函数 | 合计 | 行 |
| --- | ---: | ---: | ---: |
| `plugin/antigravity/sidecars/context_board/native/trace/page.js` | 1355 | 4,428 | 4,953 |
| `plugin/analysis-view/lib/client.js` | 299 | 941 | 1,928 |
| `plugin/analysis-view/lib/eval/overview/app.js` | 382 | 931 | 1,301 |
| `plugin/antigravity/sidecars/context_board/app.js` | 211 | 809 | 981 |
| `plugin/trajectory-tools/lib/index.js` | 100 | 613 | 1,334 |
| `analyzers/antigravity-adapter.mjs` | 84 | 590 | 1,097 |
| `plugin/antigravity/sidecars/context_board/native/antigravity-adapter.mjs` | 84 | 590 | 1,097 |
| `plugin/analysis-view/lib/index.js` | 87 | 486 | 835 |
| `analyzers/codex-adapter.mjs` | 66 | 463 | 342 |
| `plugin/trajectory-tools/lib/inspect.js` | 125 | 449 | 411 |

## 口径与边界

- 源码面是 git 跟踪的 `analyzers/`、`design/`、`experiments/`、`lib/`、`plugin/`、`report/`、`scripts/`、`skill/`、`view/`、`docs/demo/layout-review/`、`docs/demo/preset-context/` 下的 `.js` 与 `.mjs`，排除测试、fixtures、dist、node_modules 与 `tmp-*`。
- 依赖取 `ts_file_value_dependencies`：值引用经声明落到文件，见证数表示支撑该文件对的引用条数。模块请求与投影路径另计，不并入这里。
- 圈复杂度按 ESLint classic 口径：每个函数以 1 为基线，显式判定、逻辑运算、可选链和带初值的参数各加一。嵌套函数单独计算。
- 「手写部分」指排除生成副本后的圈复杂度合计，与函数排名使用同一批单元。
- 本次生成前用引擎基线核对了 10 个单元，口径一致才写出本页。
- 另有 449 条静态模块请求指向外部或未纳入的来源（`partial-interpretation`），包括 Node 内建库与宿主 SDK；不是 449 个缺陷，也不表示不存在依赖。
- CR 按每个消费者的完整所选静态 import/export 闭包分批观察；动态分派和浏览器拼装脚本的运行时全局关系未供给。未读绑定只是复核线索，不直接判定可删除。
- 分析只读源码，不执行项目代码。

复跑：

```sh
node scripts/code-status.mjs --engine ../code-relations
```

本页是显式运行脚本得到的固定快照，不在 Eval 打开或宿主启动时扫描。
