# Trajectory Tree 产品与架构路线图

Trajectory Tree 把 **DSH、Claude Code、Codex、Pi、Antigravity** 五大 Agent 宿主在本机留下的真实运行记录，组织成可缩放探索的执行路径、确定性运行期指标（`Observed / Derived / Diagnosed` 三态分离）、上下文构成剖面与离线诊断报告。

---

## 核心演进主线

### 1. 五宿主新版本同步与统一 CLI / 取证闭环

在单向无环的核心数据层（`lib/` → `analyzers/` → `view/` / `report/` → `bin/` / `plugin/`）之上，打通全部五个宿主的命令行发现、离线视图导出与只读取证查询：

- **各宿主新版协议持续对齐**：跟进 DSH `0.3.x`、Codex CLI、Claude Code、Pi 与 Antigravity (`agy`) 最新版本的事件流、转录格式、SQLite 请求表、压缩/裁短切点与子代理谱系，严守“缺失记为 `unknown`，绝不把未记录补成 `0` 或猜测事实”的证据边界。
- **统一 CLI 与只读会话发现**：一站式环境自检（`doctor`）、跨宿主只读会话检索（`list`）、单会话轨迹树/Eval 打开与导出（`open`）、项目级总览（`overview`）及宿主插件安装（`install`）。
- **Antigravity 诊断 Skill 与 CLI 取证闭环**：
  - 将 `antigravity-records`、`antigravity-store` 与 `antigravity-adapter` 接入便携只读取证服务（`trajectory_inspect / search / read / graph`）；
  - 为 Antigravity 分发带明确数据边界声明的按需诊断 Skill（`trace-analysis`、`context-profile`、`ctx`），并在侧栏 Eval 中接通对象诊断草稿回填闭环。

### 2. Rust 原生桌面应用：本机全 Agent 观测与管控中心（`gpui`）

在浏览器内嵌面板与便携离线 HTML 之外，基于 **Rust + GPUI** 构建原生高性能桌面客户端（`crates/trajectory-core` + `crates/trajectory-app`），将定位升级为本机全 Agent 观测、治理与实验工作台：

1. **Token 用量与订阅额度全景监控**：
   - 跨 5 宿主实时聚合实报输入、前缀缓存读写、输出与推理 Token、缓存命中率曲线、流式吞吐速度与首字等待（TTFT）；
   - **订阅额度与重置窗口联动**：结合各宿主/模型服务商的订阅周期配额（如 5 小时滚动窗口、周/月额度、AI Credits 水位及 API PAYG 折算费用），直观呈现消耗速率与剩余水位。
2. **GPU 加速的跨宿主轨迹深度调查**：
   - 自绘高帧率连续缩放轨迹树与七类上下文 Treemap、工具报错代码帧定位、文件变更 Diff 演进、全库毫秒级全文检索，以及一键唤起原宿主 CLI 续跑会话。
3. **全 Agent 本地数据清理与上下文管控**：
   - **存储体检与安全清理**：扫描 `.dsh`、`~/.claude`、`~/.codex`、`~/.pi`、`~/.gemini/antigravity` 中的过期日志、膨胀 SQLite/Zstd 存储、孤儿 git worktrees 与大体积内联附件，提供预览、脱敏归档与安全清理（自动跳过活跃进程）；
   - **静态上下文治理**：跨宿主统一检视全局与项目的 `AGENTS.md` / `CLAUDE.md` / `GEMINI.md`、Skills、MCP Servers 与工具声明体积，利用 64-char winnowing 重合检测定位重复指令并一键启停或下沉。
4. **自定义轻量 Benchmark 搭建**：
   - 支持用户从真实任务或自定义题集构建本地对照基准，在隔离 git worktree 下对比不同宿主、模型、提示词或 Skill 组合的实际完成质量、耗时与 Token 开销。
5. **面向日常用户的一键专题调查（Guided Investigations）**：
   - 内置开箱即用的诊断专题供用户直接点选运行：
     - *Token 与缓存损耗体检*（揪出低缓存命中会话、常驻未读大体积 Skill、压缩后反复重读未改动文件的会话）；
     - *高频卡壳与报错归因*（Shell/PowerShell 语法与路径坑、工具保护拦截、连续同参死循环重试排行）；
     - *高窗口占用退化分析*（定位上下文膨胀后的错误率拐点与切点后遗症）；
     - *多宿主 / 多模型实战效率周报*（基于本地真实开发记录生成吞吐、一次成活率与等效开销对比）。

---

## 证据与分层原则

| 层次 | 职责与边界 |
| --- | --- |
| **Observed（原生观测）** | 只读解析宿主原生事件、转录与数据库记录，保留原始 `seq`、调用身份、采集来源与覆盖范围 |
| **Derived（确定性推导）** | 在同一冻结切点计算耗时区间并集、Token 分桶、缓存回落、同参恢复与重合度，显式标注口径与分母 |
| **Diagnosed（按需诊断）** | 用户点选问题或专题后，按最小必要证据装配上下文并锚定原文位置，收口到明确的可执行处置出口 |
