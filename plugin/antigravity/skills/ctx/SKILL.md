---
name: ctx
description: Antigravity：查看当前会话的实时上下文窗口占用、7 类提示构成、缓存命中率与订阅配额余量，并提供一键打开轨迹树侧栏面板的胶囊入口。当用户输入 /ctx 或询问当前对话用了多少 Token、配额还剩多少、上下文里装了什么时使用。
---

# 当前上下文与订阅配额快照（/ctx）

1. 从 `<user_information>` 读取当前 `Conversation ID` 与工作区路径，用 Node 运行本技能目录相对路径 `../../../../bin/trajectory-tree.mjs ctx --session <conversation-id> --workspace "<工作区路径>" --json`。
2. 用精炼的结构化要点汇报实测结果（缺失字段保持未记录，不编造零值）：
   - **窗口水位与吞吐**：当前窗口占用（`used / capacity` 及百分比）、缓存命中率、轮次数与流式吐字速度（tok/s）；
   - **最近请求 7 类构成**：按体积排序指出主要占用来源（如工具输出、模型输出、技能内容、工具定义、系统提示、运行时注入）及体积最大的前 3 个条目；
   - **订阅配额余量**（当 `quota.available` 为 `true` 时）：列出各模型组的剩余百分比与重置时间。
3. 在回复末尾附上侧栏面板胶囊链接，方便用户在右侧辅助栏打开完整可视化看板（树图、执行路径与单对话 Eval）：
   - `[轨迹树](sidecar://trajectory-tree/context_board/)`
