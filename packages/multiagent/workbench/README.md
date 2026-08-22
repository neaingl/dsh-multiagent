# @deepseek-ai/dsh-multiagent（宿主包）

多智能体协作的**宿主半**：编排引擎 + 工具 + `@Remote` 服务。

## 服务

- `ctx.multiagent`（`MultiagentService extends TypertRemoteService`）

## @Remote 方法（客户端↔宿主）

| 方法 | 说明 |
|---|---|
| `getConfig()` | 读取团队配置 |
| `saveConfig(team)` | 保存团队配置 |
| `runTeam({ task, sessionId })` | 触发一次团队协作 |
| `getRunState({ runId })` | 读取运行状态（轮询） |
| `cancelRun({ runId })` | 取消运行 |

## 工具

- `multiagent_create_agent` — 创建/更新 agent（更新时未给出的字段沿用原值）
- `multiagent_list_agents` — 列出团队（含拓扑详情：顺序 / 阶段 / workers / 裁判 / 汇总）
- `multiagent_remove_agent` — 移除 agent（同步清理拓扑里的悬空引用）
- `multiagent_set_topology` — 设置协作拓扑（对匹配不到的名称给出告警）

> 工具体内一律用闭包捕获的 `self`，**不能用 `this`**：`defineTool` 会摘取
> `options.execute` 后以裸函数调用，`this` 是 `undefined`。

## 配置

- `settings` namespace：`multiagent.team`（schemastery schema）
- 内置默认团队：架构师 / 前端工程师 / 后端工程师 / 测试工程师
- schemastery 注意：**没有 `.optional()`**，字段默认即可选（只有 `.required()` 才必填）；
  未提供的嵌套对象会被物化成 `{}`（例如 agent 的 `tools` 变成 `{ list: [] }`），
  所以判定工具范围要看 `tools?.mode` 而不是 `tools` 是否存在。

## 依赖

`subagents` · `agents` · `settings`

## 协作拓扑

`pipeline` · `parallel` · `orchestrator` · `debate` · `custom`
