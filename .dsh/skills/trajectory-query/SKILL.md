---
name: trajectory-query
description: "查证历史动作、反馈和结果。"
whenToUse: "手头只有会话、文件名或报错等线索，需要找到可引用的记录。"
---

先确定目标范围与要查证的事情：用 `trajectory_search` 按文件（`file`）、报错码（`errorCode`）、结果态（`outcome`）、压缩遮蔽（`surface: "shadowed"`）或关键词/扩展词（`terms`）找候选轮次，再沿返回的 `read` 指针用 `trajectory_read` 核对前提、反馈和后续结果。

核对命中的 `turnOutcome` 与检索范围（当前会话／工作区权限），勿将失败试错误判为生效方案；需要解释替换链或父子会话演变时再用 `trajectory_graph`。给出可核对的原文位置，区分未检索到与证据已排除。
