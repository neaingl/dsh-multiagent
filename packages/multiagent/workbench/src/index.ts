/**
 * Multi-agent 协作工作台 —— Host 半（标准 DSH 插件）。
 *
 * 结构对齐 @deepseek-ai/dsh-tool-subagent（工具）+ @deepseek-ai/dsh-message-feedback（@Remote）。
 * - 工具：`defineTool`（@deepseek-ai/dsh-tools）+ `ctx.tools.register`。
 * - 子代理：`ctx.subagents.start('spawn', request)`（原生 AbortController）。
 * - 父 agent：面板触发走 `@Remote` 传入 sessionId 后 `ctx.agents.get(sessionId)`。
 * - 持久化：`ctx.settings`（durable）。
 * - 客户端↔宿主：`TypertRemoteService` + `@Remote`（typert 构建期生成 codec）。
 */
import { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent'
import type { SubagentStartRequest } from '@deepseek-ai/dsh-subagent'
import z from '@deepseek-ai/schemastery'

import type { AgentDef, RunState, Team, Topology } from './types.ts'
export type { AgentDef, RunAgentState, RunState, Team, Topology } from './types.ts'

const PALETTE = ['#6366f1', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#8b5cf6', '#ec4899', '#14b8a6']

// schemastery 没有 `.optional()`：字段默认即可选，只有 `.required()` 才强制必填。
// 之前写成 `z.string().optional()` 会在模块加载时直接 TypeError，插件根本起不来。
const TeamSchema = z.object({
  name: z.string().default('开发团队'),
  agents: z.array(z.object({
    id: z.string(), name: z.string(), role: z.string().default(''),
    color: z.string().default('#6366f1'), model: z.string(), maxTokens: z.number(),
    tools: z.object({ mode: z.union([z.const('allow'), z.const('deny'), z.const('none')]), list: z.array(z.string()) }),
  })).default([]),
  topology: z.object({
    type: z.union([z.const('pipeline'), z.const('parallel'), z.const('orchestrator'), z.const('debate'), z.const('custom')]).default('pipeline'),
    order: z.array(z.string()), workers: z.array(z.string()), orchestrator: z.string(),
    merge: z.string(), participants: z.array(z.string()), rounds: z.number(),
    judge: z.string(), stages: z.array(z.array(z.string())),
  }),
})

function defaultTeam(): Team {
  return {
    name: '开发团队',
    agents: [
      { id: 'architect', name: '架构师', role: '你是软件架构师。负责：需求澄清、技术选型、系统设计、任务拆解与最终方案汇总。输出结构化、可执行。', color: '#6366f1' },
      { id: 'frontend', name: '前端工程师', role: '你是前端工程师。负责：界面与交互实现（HTML/CSS/JS/组件）、可访问性与性能。给出可直接使用的代码。', color: '#10b981' },
      { id: 'backend', name: '后端工程师', role: '你是后端工程师。负责：API 设计、服务端业务逻辑、数据库与接口实现。给出清晰可用的代码。', color: '#f59e0b' },
      { id: 'qa', name: '测试工程师', role: '你是测试工程师。负责：测试用例设计、边界与异常覆盖、质量把关与缺陷报告。', color: '#ef4444' },
    ],
    topology: { type: 'orchestrator', orchestrator: 'architect', workers: ['frontend', 'backend', 'qa'] },
  }
}

function extractText(blocks: any[]): string {
  let out = ''
  for (const b of blocks || []) if (b && b.type === 'text' && typeof b.text === 'string') out += b.text
  return out.trim()
}

class MultiagentService extends TypertRemoteService {
  static inject = ['subagents', 'agents', 'settings']
  private team: Team = defaultTeam()
  private runs = new Map<string, any>()
  private controllers = new Map<string, AbortController>()

  constructor(ctx: Context) { super(ctx, 'multiagent') }

  protected start() {
    this.ctx.effect(() => () => {
      for (const c of this.controllers.values()) c.abort('plugin stopped')
      this.controllers.clear()
    })
    this.load().catch(() => {})
  }

  private async load() {
    const settings: any = this.ctx.get('settings')
    if (!settings) return
    const stored = settings.get('multiagent.team')
    if (stored) this.team = { ...defaultTeam(), ...stored }
  }
  private async save() {
    const settings: any = this.ctx.get('settings')
    if (settings) await settings.update('multiagent.team', this.team)
  }

  private resolveId(x: string): string | undefined {
    for (const a of this.team.agents) if (a.id === x || a.name === x) return a.id
    return undefined
  }
  private resolveTopology(t: Topology): Topology {
    const ids = (list?: string[]) => (list || []).map(x => this.resolveId(x)).filter(Boolean) as string[]
    const one = (x: string): string | undefined => this.resolveId(x)
    const out: Topology = { type: t.type }
    if (t.order) out.order = ids(t.order)
    if (t.workers) out.workers = ids(t.workers)
    if (t.orchestrator) { const id = one(t.orchestrator); if (id !== undefined) out.orchestrator = id }
    if (t.merge) { const id = one(t.merge); if (id !== undefined) out.merge = id }
    if (t.participants) out.participants = ids(t.participants)
    if (typeof t.rounds === 'number') out.rounds = t.rounds
    if (t.judge) { const id = one(t.judge); if (id !== undefined) out.judge = id }
    if (t.stages) out.stages = t.stages.map(ids).filter(s => s.length)
    return out
  }
  private defOf(id: string) { return this.team.agents.find(a => a.id === id) }
  private nameOf(id: string) { return this.defOf(id)?.name ?? id }

  /** 删除 agent 后清掉拓扑里对它的悬空引用；阶段被清空则整段移除。 */
  private pruneTopologyRefs(removed: AgentDef) {
    const hit = (x?: string) => x === removed.id || x === removed.name
    const t = this.team.topology
    const next: Topology = { ...t }
    if (t.order) next.order = t.order.filter(x => !hit(x))
    if (t.workers) next.workers = t.workers.filter(x => !hit(x))
    if (t.participants) next.participants = t.participants.filter(x => !hit(x))
    if (t.stages) next.stages = t.stages.map(s => s.filter(x => !hit(x))).filter(s => s.length > 0)
    if (hit(t.orchestrator)) delete next.orchestrator
    if (hit(t.merge)) delete next.merge
    if (hit(t.judge)) delete next.judge
    this.team.topology = next
  }

  // ---- @Remote：客户端↔宿主 ----
  @Remote('getConfig')
  async getConfig(): Promise<{ team: Team }> { return { team: this.team } }

  @Remote('saveConfig')
  async saveConfig(req: { team: Team }): Promise<{ ok: boolean; team: Team }> {
    this.team = req.team; await this.save(); return { ok: true, team: this.team }
  }

  @Remote('runTeam')
  async runTeam(req: { task: string; sessionId: string }): Promise<{ ok: boolean; runId?: string }> {
    const runId = 'run-' + Date.now().toString(36)
    this.initRun(runId, req.task)
    void this.orchestrate(runId, req.task, req.sessionId)
    return { ok: true, runId }
  }

  @Remote('getRunState')
  async getRunState(req: { runId: string }): Promise<RunState | null> { return (this.runs.get(req.runId) as RunState | undefined) ?? null }

  @Remote('cancelRun')
  async cancelRun(req: { runId: string }): Promise<{ ok: boolean }> {
    const c = this.controllers.get(req.runId)
    if (c) { c.abort('用户取消'); const r = this.runs.get(req.runId); if (r) r.status = 'cancelled' }
    return { ok: true }
  }

  // ---- 运行状态 ----
  private initRun(runId: string, task: string) {
    const agents: Record<string, any> = {}
    for (const a of this.team.agents) agents[a.id] = { id: a.id, name: a.name, status: 'queued', output: '' }
    this.runs.set(runId, { id: runId, status: 'running', task, agents, finalOutput: '', error: null, startedAt: Date.now() })
  }
  private setAgent(runId: string, id: string, patch: any) {
    const r = this.runs.get(runId); if (!r || !r.agents[id]) return
    r.agents[id] = { ...r.agents[id], ...patch }
  }

  private async runAgent(parent: Agent, def: AgentDef, input: string, runId: string, signal: AbortSignal) {
    this.setAgent(runId, def.id, { status: 'running', output: '' })
    const prompt = (def.role ? def.role + '\n\n' : '') + '【任务/输入】\n' + input + '\n\n请直接以你的角色完成任务并输出结果（不要复述任务，直接给结论/代码）。'
    const opts: AgentOptions = {}
    if (def.model) opts.model = def.model
    if (def.maxTokens) opts.maxTokens = def.maxTokens
    const tf: { allow?: string[]; deny?: string[] } = {}
    if (def.tools?.mode === 'allow') tf.allow = def.tools.list
    else if (def.tools?.mode === 'deny') tf.deny = def.tools.list
    else if (def.tools?.mode === 'none') tf.allow = []
    // SubagentStartRequest 的字段是只读的，只能在字面量里一次性构造。
    const request: SubagentStartRequest = {
      label: def.name,
      prompt: [{ type: 'text', text: prompt }],
      parent,
      signal,
      ...(Object.keys(opts).length ? { agentOptions: opts } : {}),
      ...(tf.allow !== undefined || tf.deny !== undefined ? { toolFilter: tf } : {}),
    }
    try {
      const run = await this.ctx.subagents.start('spawn', request)
      const result = await run.result
      const text = extractText(result.output)
      const ok = result.stopReason === 'completed'
      this.setAgent(runId, def.id, { status: ok ? 'done' : 'error', output: text, stopReason: result.stopReason })
      return { text, ok }
    } catch (e: any) {
      this.setAgent(runId, def.id, { status: 'error', output: '', stopReason: 'error', error: String(e?.message || e) })
      return { text: '', ok: false }
    }
  }

  private async orchestrate(runId: string, task: string, sessionId: string) {
    const parent = this.ctx.agents.get(sessionId as any)
    if (!parent) { const r = this.runs.get(runId); if (r) { r.status = 'error'; r.error = '找不到会话 agent' } return }
    const controller = new AbortController()
    this.controllers.set(runId, controller)
    try {
      const topo = this.resolveTopology(this.team.topology)
      const out = await this.runTopology(parent, topo, task, runId, controller.signal)
      const r = this.runs.get(runId); if (r) { r.status = 'done'; r.finalOutput = String(out || '') }
    } catch (e: any) {
      const r = this.runs.get(runId); if (r) { r.status = 'error'; r.error = String(e?.message || e) }
    } finally { this.controllers.delete(runId) }
  }

  private async runTopology(parent: Agent, topo: Topology, task: string, runId: string, signal: AbortSignal): Promise<string> {
    switch (topo.type) {
      case 'parallel': return this.runParallel(parent, topo, task, runId, signal)
      case 'orchestrator': return this.runOrchestrator(parent, topo, task, runId, signal)
      case 'debate': return this.runDebate(parent, topo, task, runId, signal)
      case 'custom': return this.runCustom(parent, topo, task, runId, signal)
      default: return this.runPipeline(parent, topo, task, runId, signal)
    }
  }

  private async runPipeline(parent: Agent, topo: Topology, task: string, runId: string, signal: AbortSignal) {
    const order = topo.order?.length ? topo.order : this.team.agents.map(a => a.id)
    let input = task
    for (const id of order) {
      if (signal.aborted) return '已取消'
      const def = this.defOf(id); if (!def) continue
      input = (await this.runAgent(parent, def, input, runId, signal)).text || input
    }
    return input
  }

  private async runParallel(parent: Agent, topo: Topology, task: string, runId: string, signal: AbortSignal) {
    const workers = topo.workers?.length ? topo.workers : this.team.agents.map(a => a.id)
    const results = await Promise.all(workers.map(id => {
      if (signal.aborted) return Promise.resolve({ text: '', ok: false })
      const def = this.defOf(id); if (!def) return Promise.resolve({ text: '', ok: false })
      return this.runAgent(parent, def, task, runId, signal)
    }))
    const parts = workers.map((id, i) => `【${this.nameOf(id)}】\n${results[i]?.text ?? ''}`).join('\n\n')
    if (topo.merge) { const m = this.defOf(topo.merge); if (m && !signal.aborted) return (await this.runAgent(parent, m, parts, runId, signal)).text }
    return parts
  }

  private async runOrchestrator(parent: Agent, topo: Topology, task: string, runId: string, signal: AbortSignal) {
    const orch = this.defOf(topo.orchestrator!)
    const workers = topo.workers?.length ? topo.workers : this.team.agents.filter(a => a.id !== topo.orchestrator).map(a => a.id)
    if (!orch) return this.runParallel(parent, { type: 'parallel', workers, ...(topo.orchestrator !== undefined ? { merge: topo.orchestrator } : {}) }, task, runId, signal)
    const planPrompt = '你是编排者。团队 worker：' + workers.map(id => this.nameOf(id)).join('、') + '。\n请把下面的任务拆解成每个 worker 的分工说明（逐条列出"worker名：职责"），并说明最终如何汇总。\n\n任务：' + task
    const plan = await this.runAgent(parent, orch, planPrompt, runId, signal)
    if (signal.aborted) return '已取消'
    const results = await Promise.all(workers.map(id => {
      if (signal.aborted) return Promise.resolve({ text: '', ok: false })
      const def = this.defOf(id); if (!def) return Promise.resolve({ text: '', ok: false })
      const input = '【编排者分工计划】\n' + plan.text + '\n\n【总任务】\n' + task + '\n\n请只完成分配给你的部分，直接输出成果。'
      return this.runAgent(parent, def, input, runId, signal)
    }))
    const parts = workers.map((id, i) => `【${this.nameOf(id)}】\n${results[i]?.text ?? ''}`).join('\n\n')
    return (await this.runAgent(parent, orch, '请综合下面各 worker 的产出，输出最终完整答案。\n\n总任务：' + task + '\n\n' + parts, runId, signal)).text
  }

  private async runDebate(parent: Agent, topo: Topology, task: string, runId: string, signal: AbortSignal) {
    const participants = topo.participants?.length ? topo.participants : this.team.agents.map(a => a.id)
    const rounds = typeof topo.rounds === 'number' && topo.rounds > 0 ? topo.rounds : 2
    let transcript = '【讨论主题】\n' + task + '\n'
    for (let r = 0; r < rounds; r++) {
      if (signal.aborted) return '已取消'
      const results = await Promise.all(participants.map(id => {
        if (signal.aborted) return Promise.resolve({ text: '', ok: false })
        const def = this.defOf(id); if (!def) return Promise.resolve({ text: '', ok: false })
        const input = '这是第 ' + (r + 1) + '/' + rounds + ' 轮讨论。\n\n' + transcript + '\n请从你的角色立场发表或完善观点（直接陈述，可回应他人）。'
        return this.runAgent(parent, def, input, runId, signal)
      }))
      participants.forEach((id, i) => {
        transcript += '\n【' + this.nameOf(id) + ' 第' + (r + 1) + '轮】\n' + (results[i]?.text ?? '') + '\n'
      })
    }
    if (topo.judge) { const j = this.defOf(topo.judge); if (j && !signal.aborted) return (await this.runAgent(parent, j, '请作为裁判综合以下讨论，给出最终结论。\n\n' + transcript, runId, signal)).text }
    return transcript
  }

  private async runCustom(parent: Agent, topo: Topology, task: string, runId: string, signal: AbortSignal) {
    const stages = topo.stages?.length ? topo.stages : [this.team.agents.map(a => a.id)]
    let context = task
    for (const ids of stages) {
      if (signal.aborted) return '已取消'
      const results = await Promise.all(ids.map(id => {
        if (signal.aborted) return Promise.resolve({ text: '', ok: false })
        const def = this.defOf(id); if (!def) return Promise.resolve({ text: '', ok: false })
        return this.runAgent(parent, def, context, runId, signal)
      }))
      context = ids.map((id, i) => `【${this.nameOf(id)}】\n${results[i]?.text ?? ''}`).join('\n\n')
    }
    if (topo.merge) { const m = this.defOf(topo.merge); if (m && !signal.aborted) return (await this.runAgent(parent, m, context, runId, signal)).text }
    return context
  }

  // ---- 工具 ----
  registerTools(ctx: Context) {
    // `defineTool` 摘取 options.execute 后以裸函数调用（this === undefined），
    // 所以工具体内不能用 `this`，必须闭包捕获服务实例。
    const self = this

    ctx.tools.register(defineTool({
      name: 'multiagent_create_agent',
      description: '在 multi-agent 团队中创建或更新一个 agent。当用户用自然语言描述所需角色（如"创建一个后端工程师，负责 API 实现"）时调用。',
      parameters: {
        name: { type: 'string', required: true, description: 'agent 名称（如 后端工程师）。同名则更新。' },
        role: { type: 'string', required: true, description: '该 agent 的角色定位与职责说明，作为其 system prompt 核心。' },
        color: { type: 'string', description: '识别色（hex，如 #10b981）。' },
        model: { type: 'string', description: '该 agent 使用的模型 id，留空继承默认模型。' },
        maxTokens: { type: 'integer', description: '最大输出 token 数。' },
        tools: { type: 'json', description: '工具范围：{ "mode": "all|allow|deny|none", "list": ["read","write"] }。' },
      },
      output: { schema: { type: 'string' }, render: (_a: any, v: any) => [{ type: 'text', text: String(v) }] },
      async execute(args: any) {
        const existing = self.team.agents.find(a => a.name === args.name || a.id === args.name)
        const agent: AgentDef = {
          id: existing?.id ?? ('a' + Date.now().toString(36)),
          name: String(args.name || '').trim(),
          role: String(args.role || ''),
          color: args.color || existing?.color || PALETTE[self.team.agents.length % PALETTE.length],
        }
        // 更新时未显式给出的字段沿用原值，避免改 role 顺手清掉模型/工具设置。
        if (args.model) agent.model = args.model
        else if (existing?.model) agent.model = existing.model
        if (typeof args.maxTokens === 'number' && args.maxTokens > 0) agent.maxTokens = args.maxTokens
        else if (existing?.maxTokens) agent.maxTokens = existing.maxTokens
        if (args.tools?.mode) { if (args.tools.mode !== 'all') agent.tools = args.tools }
        else if (existing?.tools) agent.tools = existing.tools
        self.team.agents = existing ? self.team.agents.map(a => (a.id === existing.id ? agent : a)) : [...self.team.agents, agent]
        await self.save()
        return `已${existing ? '更新' : '创建'} agent「${agent.name}」`
      },
    }))

    ctx.tools.register(defineTool({
      name: 'multiagent_list_agents',
      description: '列出 multi-agent 团队当前的 agent 与协作方式。',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_a: any, v: any) => [{ type: 'text', text: String(v) }] },
      async execute() {
        const lines = self.team.agents.map(a => {
          const bits = [a.id]
          if (a.model) bits.push(a.model)
          if (a.maxTokens) bits.push(a.maxTokens + 'tok')
          bits.push(a.tools ? '工具:' + a.tools.mode : '工具:全部')
          return `- ${a.name}（${bits.join(' / ')}）：${(a.role || '').replace(/\s+/g, ' ').slice(0, 60)}…`
        }).join('\n')
        const t = self.team.topology
        const nm = (x?: string) => (x ? self.nameOf(self.resolveId(x) ?? x) : '（无）')
        const detail: string[] = []
        if (t.order?.length) detail.push('顺序：' + t.order.map(nm).join(' → '))
        if (t.stages?.length) detail.push('阶段：' + t.stages.map((s, i) => `S${i + 1}[${s.map(nm).join('、')}]`).join(' → '))
        if (t.workers?.length) detail.push('workers：' + t.workers.map(nm).join('、'))
        if (t.orchestrator) detail.push('编排者：' + nm(t.orchestrator))
        if (t.participants?.length) detail.push('参与者：' + t.participants.map(nm).join('、'))
        if (typeof t.rounds === 'number') detail.push('轮数：' + t.rounds)
        if (t.judge) detail.push('裁判：' + nm(t.judge))
        if (t.merge) detail.push('汇总：' + nm(t.merge))
        return `团队「${self.team.name}」\n协作方式：${t.type}${detail.length ? '\n' + detail.join('\n') : ''}\nAgents（${self.team.agents.length}）：\n${lines}`
      },
    }))

    ctx.tools.register(defineTool({
      name: 'multiagent_remove_agent',
      description: '从 multi-agent 团队中移除一个 agent。',
      parameters: { name: { type: 'string', required: true, description: '要移除的 agent 名称或 id。' } },
      output: { schema: { type: 'string' }, render: (_a: any, v: any) => [{ type: 'text', text: String(v) }] },
      async execute(args: any) {
        const target = self.team.agents.find(a => a.name === args.name || a.id === args.name)
        if (!target) return `未找到 agent「${args.name}」`
        self.team.agents = self.team.agents.filter(a => a.id !== target.id)
        self.pruneTopologyRefs(target)
        await self.save()
        return `已移除「${target.name}」（拓扑中对它的引用已同步清理）`
      },
    }))

    ctx.tools.register(defineTool({
      name: 'multiagent_set_topology',
      description: '设置 multi-agent 团队的协作方式（拓扑）。',
      parameters: {
        type: { type: 'string', required: true, description: 'pipeline | parallel | orchestrator | debate | custom' },
        order: { type: 'array', items: { type: 'string' }, description: 'pipeline 的 agent 顺序。' },
        workers: { type: 'array', items: { type: 'string' }, description: 'parallel/orchestrator 的 worker 列表。' },
        orchestrator: { type: 'string', description: 'orchestrator 的编排者 agent。' },
        merge: { type: 'string', description: 'parallel/custom 的汇总 agent，留空则拼接。' },
        participants: { type: 'array', items: { type: 'string' }, description: 'debate 的参与者列表。' },
        rounds: { type: 'integer', description: 'debate 轮数。' },
        judge: { type: 'string', description: 'debate 的裁判 agent。' },
        stages: { type: 'array', items: { type: 'array', items: { type: 'string' } }, description: 'custom 的阶段列表。' },
      },
      output: { schema: { type: 'string' }, render: (_a: any, v: any) => [{ type: 'text', text: String(v) }] },
      async execute(args: any) {
        const topo: Topology = { type: args.type }
        for (const k of ['order', 'workers', 'orchestrator', 'merge', 'participants', 'rounds', 'judge', 'stages']) {
          if (args[k] !== undefined) (topo as any)[k] = args[k]
        }
        // 名称/id 拼错时运行期会被静默跳过，这里提前报出来。
        const unknown: string[] = []
        const chk = (x?: string) => { if (x && !self.resolveId(x)) unknown.push(x) }
        for (const x of [...(topo.order ?? []), ...(topo.workers ?? []), ...(topo.participants ?? []), ...(topo.stages ?? []).flat()]) chk(x)
        chk(topo.orchestrator); chk(topo.merge); chk(topo.judge)
        self.team.topology = topo
        await self.save()
        const warn = unknown.length ? `\n⚠ 未匹配到 agent，运行时会被跳过：${[...new Set(unknown)].join('、')}` : ''
        return `已设置协作方式：${topo.type}${warn}`
      },
    }))
  }
}

export const name = 'multiagent-host'
export const inject = ['subagents', 'agents', 'settings', 'tools']

export function apply(ctx: Context) {
  // 注册 settings namespace（先于 service 读取）
  const settings: any = ctx.get('settings')
  if (settings?.register) settings.register('multiagent.team', TeamSchema)

  // 构造即自动 provide('multiagent', ...)
  const svc = new MultiagentService(ctx)
  svc.registerTools(ctx)
}
