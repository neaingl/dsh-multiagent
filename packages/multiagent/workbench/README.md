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

- `multiagent_create_agent` — 创建/更新 agent
- `multiagent_list_agents` — 列出团队
- `multiagent_remove_agent` — 移除 agent
- `multiagent_set_topology` — 设置协作拓扑

## 配置

- `settings` namespace：`multiagent.team`（schemastery schema）
- 内置默认团队：架构师 / 前端工程师 / 后端工程师 / 测试工程师

## 依赖

`subagents` · `agents` · `settings`

## 协作拓扑

`pipeline` · `parallel` · `orchestrator` · `debate` · `custom`
