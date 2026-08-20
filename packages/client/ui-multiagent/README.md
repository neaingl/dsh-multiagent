# @deepseek-ai/dsh-client-ui-multiagent（客户端包）

多智能体协作的**客户端半**：面板 UI + 槽位注册。

## 槽位

| 槽位 | 内容 |
|---|---|
| `conversation.input.left` | 「◈ 多智能体」开关 |
| `shell.overlay` | 协作工作台面板（多窗口 + 拓扑图 + 运行栏） |

## Remote

- 挂载 `@deepseek-ai/dsh-multiagent/remote`（宿主包 typert 生成产物）

## 交互

- 每窗口独立字号 `A− / A+`（10–22px）
- 运行/取消、实时状态轮询
- 5 种拓扑可视化

## 依赖

`slots` · `remote` · `timer` · `@deepseek-ai/dsh-multiagent`
