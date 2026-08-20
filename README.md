# dsh-multiagent — 多智能体协作工作台

在输入框开启多智能体模式，自定义 agent 与协作拓扑（流水线 / 并行 / 层级编排 / 辩论 / 自定义），以**真实子代理**（`ctx.subagents` 的 `spawn` provider）编排，并在中心区以多窗口可视化协作；每窗口可独立调字号；支持用对话创建/管理 agent。

按 DeepSeek Harness 单仓规范拆分：**宿主包 + 客户端包**（对齐官方 `dsh-message-feedback` / `dsh-client-ui-message-feedback` 的拆法）。

## 目录结构

```
dsh-multiagent/
├── packages/
│   ├── multiagent/workbench/          # 宿主包：工具 + 编排引擎 + @Remote 服务
│   │   ├── package.json / tsconfig.json
│   │   └── src/{index.ts, invariant.ts}
│   └── client/ui-multiagent/          # 客户端包：面板 UI + 槽位 + Remote 挂载
│       ├── package.json / tsconfig.json
│       └── src/client.tsx
├── cordis.patch.yml                   # 预设补丁（会话组合要加载的两个包）
├── LICENSE
└── README.md
```

## 一、放入单仓并构建（一次到位）

前置：Node ≥18、pnpm、git，已 `git clone https://github.com/deepseek-ai/deepseek-harness.git`。

### 1. 复制两个包进单仓

- 把 `packages/multiagent/workbench` → `deepseek-harness/packages/multiagent/workbench`
- 把 `packages/client/ui-multiagent` → `deepseek-harness/packages/client/ui-multiagent`

### 2. 在根 tsconfig 注册引用（各一条）

- 宿主包：在根 `tsconfig.host.json` 的 `references` 里加 `{ "path": "./packages/multiagent/workbench" }`
- 客户端包：在根 `tsconfig.client.json` 的 `references` 里加 `{ "path": "./packages/client/ui-multiagent" }`

### 3. 构建（官方命令，来自 docs/cookbook/adding-a-package.md）

```bash
cd deepseek-harness
pnpm install            # 注册 workspace
pnpm run constraints && pnpm run typecheck && pnpm run lint
pnpm run build && pnpm run hygiene
```

> 客户端包还会走共享 tsdown 预设 `packages/client/tsdown.client.ts`（单仓内已有）；宿主包的 `@Remote` 注解由单仓的 typert 生成器产出 `lib/typert.host.js` / `lib/typert.remote-client.js`。

### 4. 装成预设并运行

```bash
# 从单仓源码运行 dsh（docs/user/develop/basic/publish.md 的 run-from-source 方式）
pnpm dsh --profile demo --dump-config   # 应看到本包层
pnpm dsh --profile demo
```

预设补丁见本仓库 `cordis.patch.yml`（两条 `- insert:` 行）；客户端半由 `package.json` 的 `dsh.client` 自动扫描。

### 5. 验证

- 挂载校验：`agentPresets.standingKeyFor("<preset-id>")` 返回正常。
- 开新会话：输入框出现「◈ 多智能体」开关；工具列表出现 `multiagent_create_agent` 等 4 个工具。

## 二、关键机制

| 能力 | 机制 |
|---|---|
| 工具 | `defineTool` + `ctx.tools.register` |
| 子代理 | `ctx.subagents.start('spawn', ...)`（原生 AbortController） |
| 客户端↔宿主 RPC | 宿主 `TypertRemoteService` + `@Remote` → typert 生成 → 客户端 `ctx.remote.$mount` |
| 客户端插件 | `package.json` 的 `dsh.client` |
| 持久化 | `ctx.settings`（schemastery schema） |

## 三、配置项

- **Agent 字段**：名称/识别色、角色与职责、模型、最大输出 token、工具范围（全部 / 只读 / 无）。
- **拓扑**：`pipeline`、`parallel`、`orchestrator`、`debate`、`custom`。

> 说明：`tsconfig.json` 与 `package.json` 已按官方 invariants 写好（private、version 对齐、cordis 双声明、schemastery 进 dependencies、files 精确列表）。若单仓 `pnpm run constraints` 报出与模板差异，直接对照 `packages/core/tools`（宿主模板）和 `packages/client/ui-theme`（客户端模板）微调即可——这两份是官方给的参照。
