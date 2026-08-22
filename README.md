<div align="center">

# 🧩 dsh-multiagent

**多智能体协作工作台** · DeepSeek Harness 标准插件

在输入框一键开启多智能体模式，自定义 Agent 与协作拓扑，以**真实子代理**编排任务，在中心区以多窗口可视化协作。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6)]()
[![React](https://img.shields.io/badge/React-18-61dafb)]()
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-plugin-6366f1)]()

</div>

---

## ✨ 特性

- **输入框一键开启** —— 会话输入框左侧的「◈ 多智能体」开关，开/关即用
- **自定义 Agent** —— 名称、识别色、角色与职责（system prompt）、模型、最大输出 token、工具范围（全部 / 只读 / 无）
- **面板内置编辑器** —— Agent 全字段可视编辑（含 role prompt 长文本框）、拓扑按类型给出对应字段、`custom` 阶段可增删排序、整团队 `⇄ JSON` 导入导出
- **5 种协作拓扑** —— 流水线 · 并行 · 层级编排 · 多智能体辩论 · 自定义阶段
- **真实子代理编排** —— 每个 Agent 是独立上下文、可调用工具的真正子代理（`spawn` provider），能真正写代码/文件
- **多窗口可视化** —— 中心区按网格展示每个 Agent 的窗口，实时状态（待命/运行中/完成/失败）与产出
- **每窗口独立调字号** —— 每个 Agent 窗口 `A− / A+` 独立缩放（10–22px）
- **对话创建 Agent** —— 在对话里说「创建一个 XX Agent」，模型自动调用工具
- **配置持久化** —— 团队配置写入 `settings`，刷新/重启不丢

## 🧭 协作拓扑

| 拓扑 | 说明 | 流转 |
|---|---|---|
| `pipeline` 流水线 | 上一个 Agent 的输出作为下一个的输入 | `A → B → C` |
| `parallel` 并行 | 拆解后并行派发，最后汇总 | `A、B、C ⇉ 汇总` |
| `orchestrator` 层级编排 | 编排者拆任务 → worker 执行 → 编排者汇总 | `O → {A,B,C} → O` |
| `debate` 辩论 | 多轮讨论，裁判收敛结论 | `A/B/C ↻ N 轮 → 裁判` |
| `custom` 自定义 | 逐阶段串行推进，阶段内并行 | `S1 → S2 → … → 可选汇总` |

> `custom` / `pipeline` 的重要语义：下一环只收到**上一环的输出**，原始任务不会自动透传。
> 需要长链路时，请在每个 Agent 的 role 里要求它「原文承接上游上下文」。

## 🏗️ 架构

按 DSH 单仓规范拆分为**宿主包 + 客户端包**（对齐官方 `dsh-message-feedback` / `dsh-client-ui-message-feedback`）。

```
packages/
├── multiagent/workbench/          # 宿主包：工具 + 编排引擎 + @Remote 服务
│   └── src/{index.ts, invariant.ts}
└── client/ui-multiagent/          # 客户端包：面板 UI + 编辑器 + 槽位 + Remote 挂载
    └── src/{index.ts, client.tsx}   # index.ts = 宿主半空壳，client.tsx = 浏览器半
```

| 能力 | 机制 |
|---|---|
| 工具 | `defineTool` + `ctx.tools.register` |
| 子代理 | `ctx.subagents.start('spawn', …)` |
| 客户端 ↔ 宿主 RPC | `TypertRemoteService` + `@Remote` → typert 生成 → 客户端 `ctx.remote.$mount` |
| 客户端插件 | `package.json` 的 `dsh.client` |
| 持久化 | `ctx.settings`（schemastery schema） |

## 🚀 安装（进单仓，含面板）

> 前置：Node ≥18、pnpm、git

```bash
# 1) 克隆单仓
git clone https://github.com/deepseek-ai/deepseek-harness.git
cd deepseek-harness

# 2) 复制两个包进去
#    packages/multiagent/workbench → deepseek-harness/packages/multiagent/workbench
#    packages/client/ui-multiagent → deepseek-harness/packages/client/ui-multiagent

# 3) 根 tsconfig 注册引用
#    tsconfig.host.json   的 references 加 { "path": "./packages/multiagent/workbench" }
#    tsconfig.client.json 的 references 加 { "path": "./packages/client/ui-multiagent" }

# 4) 构建
pnpm install
pnpm run constraints && pnpm run typecheck && pnpm run lint
pnpm run build && pnpm run hygiene

# 5) 从源码运行
pnpm dsh --profile demo --dump-config
pnpm dsh --profile demo
```

预设补丁见 [`cordis.patch.yml`](./cordis.patch.yml)。

## 📁 目录结构

```
dsh-multiagent/
├── packages/
│   ├── multiagent/workbench/      # 宿主包
│   └── client/ui-multiagent/      # 客户端包
├── cordis.patch.yml               # 预设补丁
├── LICENSE                        # MIT
└── README.md
```

## ⚙️ 配置项

- **Agent 字段**：名称/识别色、角色与职责、模型、最大输出 token、工具范围
- **拓扑**：`pipeline` / `parallel` / `orchestrator` / `debate` / `custom`
- **配置入口**（三种，等价写入 `settings` 的 `multiagent.team`）：
  1. 面板编辑器（推荐）：`✎` 改 Agent、拓扑区改流程、`⇄ JSON` 整团导入导出
  2. 对话工具：`multiagent_create_agent` / `multiagent_set_topology` 等
  3. 直接编辑 `<DSH_HOME>/settings.yaml` 的 `multiagent.team:` 段（需重启，插件只在启动时读一次）

## 🧷 实现约束（改代码前必读）

| 约束 | 说明 |
|---|---|
| 工具体内不能用 `this` | `defineTool` 摘取 `options.execute` 后裸调用，`this === undefined`；用闭包 `const self = this` |
| schemastery 没有 `.optional()` | 字段默认即可选，只有 `.required()` 必填；误用会在模块加载期直接 TypeError |
| 嵌套对象会被物化 | 未提供的 `tools` 会变成 `{ list: [] }`，判定要看 `tools?.mode` |
| `SubagentStartRequest` 字段只读 | `agentOptions` / `toolFilter` 必须在对象字面量里一次性构造 |
| React hooks 顺序 | 面板组件的 `useState` 必须在 `if (!open) return null` 之前调用 |

## 📄 License

[MIT](./LICENSE)
