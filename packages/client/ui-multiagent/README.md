# @deepseek-ai/dsh-client-ui-multiagent（客户端包）

多智能体协作的**客户端半**：面板 UI + 槽位注册。

> 本包同时含一个**宿主半空壳**（`src/index.ts`，`apply` 为空）：只为让插件能出现在
> 宿主 `cordis.yml` / Loader 里；浏览器半由 `package.json` 的 `dsh.client` 从
> `exports['./client']` 装载。缺了它 `main: lib/index.js` 会指向不存在的文件。

## 槽位

| 槽位 | 内容 |
|---|---|
| `conversation.input.left` | 「◈ 多智能体」开关 |
| `shell.overlay` | 协作工作台面板（多窗口 + 拓扑图 + 编辑器 + 运行栏） |

## Remote

- 挂载 `@deepseek-ai/dsh-multiagent/remote`（宿主包 typert 生成产物）

## 编辑器

| 面板位置 | 能编辑什么 |
|---|---|
| Agents 列表 `✎ / ⎘ / ✕` | 编辑 / 复制一份 / 删除（删除会同步清理拓扑里的悬空引用） |
| Agent 抽屉 | 名称、识别色（调色板 + hex）、模型、最大输出 token、工具范围（全部 / 允许清单 / 禁止清单 / 无 + 只读预设）、role prompt 长文本 |
| 协作方式 | 5 种拓扑；按类型给出对应字段：`order` / `workers` / `orchestrator` / `participants` + `rounds` + `judge` / `stages` + `merge` |
| 阶段编辑器（custom） | 增删阶段、阶段上下移、阶段内增删 Agent 并排序；同阶段多 Agent 会提示「并行」 |
| `⇄ JSON 导入/导出` | 整团队 JSON 双向编辑，导入时校验 id 唯一、必填字段与 `topology.type` |

## 交互

- 每窗口独立字号 `A− / A+`（10–22px），窗口标题栏 `✎` 直接编辑该 Agent
- 运行/取消、实时状态轮询；有未保存改动时标题栏显示「● 未保存」
- 拓扑引用了已删除的 Agent 时，左栏给出黄色告警（运行时这些引用会被跳过）
- 编辑中（抽屉打开 / JSON 打开 / 有未保存改动）会暂停用宿主快照覆盖本地草稿

## 依赖

`slots` · `remote` · `timer` · `@deepseek-ai/dsh-multiagent`
