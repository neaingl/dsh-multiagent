/**
 * Multi-agent 协作工作台 —— Client 半（真实包，JSX + ctx.slots + ctx.remote）。
 *
 * - 用 JSX（tsdown 打包，不用 React.createElement）。
 * - 槽位用真实 `ctx.slots` 服务（`ctx.slots.inject` / `ctx.slots.register`）。
 * - 客户端↔宿主用 `ctx.remote`（构建期 typert 生成 typed proxy）。
 * - 面板内含完整编辑器：Agent 编辑（名称/色/模型/token/工具范围/role prompt）、
 *   拓扑编辑（含 custom 阶段的可视编辑）、整团队 JSON 导入导出。
 */
import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'
// 槽位名由声明它们的包通过 SlotMap 合并提供（type-only，运行时擦除）。
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import * as React from 'react'
// 宿主包的 typert 生成产物（跨包 import：@deepseek-ai/dsh-multiagent/remote）
import multiagentRemote from '@deepseek-ai/dsh-multiagent/remote'

const PALETTE = ['#6366f1', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#8b5cf6', '#ec4899', '#14b8a6']
const STATUS_TEXT: Record<string, string> = { queued: '待命', running: '运行中', done: '完成', error: '失败' }
const READONLY_TOOLS = ['read', 'glob', 'grep', 'web_search']

// ---- 与宿主 AgentDef / Topology / Team 对齐的类型 ----
type ToolMode = 'allow' | 'deny' | 'none'
type AgentDef = {
  id: string; name: string; role: string; color: string
  model?: string; maxTokens?: number
  tools?: { mode: ToolMode; list: string[] }
}
type TopologyType = 'pipeline' | 'parallel' | 'orchestrator' | 'debate' | 'custom'
type Topology = {
  type: TopologyType
  order?: string[]; workers?: string[]; orchestrator?: string; merge?: string
  participants?: string[]; rounds?: number; judge?: string; stages?: string[][]
}
type Team = { name: string; agents: AgentDef[]; topology: Topology }

type RunAgentState = { id: string; name: string; status: string; output: string; stopReason?: string; error?: string }
type RunState = { id: string; status: string; task: string; agents: Record<string, RunAgentState>; finalOutput: string; error: string | null }

const TOPO_LABEL: Record<TopologyType, string> = {
  pipeline: '流水线', parallel: '并行', orchestrator: '层级编排', debate: '辩论', custom: '自定义阶段',
}
const TOPO_HINT: Record<TopologyType, string> = {
  pipeline: '上一个 Agent 的输出作为下一个的输入：A → B → C',
  parallel: '全部 Agent 拿到同一任务并行执行，可选一个 Agent 汇总',
  orchestrator: '编排者拆任务 → workers 执行 → 编排者汇总',
  debate: '多轮讨论，每轮所有参与者都能看到完整记录，最后可由裁判收敛',
  custom: '逐阶段串行推进；同一阶段内的多个 Agent 并行。注意：每个阶段只收到「上一阶段的输出」，原始任务不会自动透传，请在 role 里要求承接上下文',
}

// ---- 极简 store ----
type State = {
  open: boolean
  sessionId: string | null
  team: Team | null
  dirty: boolean
  running: boolean
  runId: string | null
  run: RunState | null
  fontSizes: Record<string, number>
  editing: AgentDef | null
  jsonDraft: string | null
  jsonError: string | null
}

function createStore(init: State) {
  let state = init
  const ls = new Set<() => void>()
  return {
    get: () => state,
    set: (p: Partial<State>) => { state = { ...state, ...p }; ls.forEach(fn => fn()) },
    subscribe: (fn: () => void) => { ls.add(fn); return () => { ls.delete(fn) } },
  }
}
type Store = ReturnType<typeof createStore>

function useStore(store: Store): State {
  const [, force] = React.useState(0)
  React.useEffect(() => store.subscribe(() => force(n => n + 1)), [store])
  return store.get()
}

type Api = {
  getConfig: () => Promise<{ team: Team } | null>
  saveConfig: (team: Team) => Promise<unknown>
  runTeam: (req: { task: string; sessionId: string }) => Promise<{ ok: boolean; runId?: string } | null>
  getRunState: (runId: string) => Promise<RunState | null>
  cancelRun: (runId: string) => Promise<unknown>
}

// ---- 纯函数工具 ----
function newAgent(team: Team): AgentDef {
  const color = PALETTE[team.agents.length % PALETTE.length] ?? '#6366f1'
  return { id: 'a' + Date.now().toString(36), name: '', role: '', color }
}

/** 清掉拓扑里指向已不存在 agent 的引用；阶段被清空则整段移除。 */
function pruneTopology(topo: Topology, agents: AgentDef[]): Topology {
  const ok = (x?: string) => !!x && agents.some(a => a.id === x || a.name === x)
  const next: Topology = { ...topo }
  if (topo.order) next.order = topo.order.filter(ok)
  if (topo.workers) next.workers = topo.workers.filter(ok)
  if (topo.participants) next.participants = topo.participants.filter(ok)
  if (topo.stages) next.stages = topo.stages.map(s => s.filter(ok)).filter(s => s.length > 0)
  if (!ok(next.orchestrator)) delete next.orchestrator
  if (!ok(next.merge)) delete next.merge
  if (!ok(next.judge)) delete next.judge
  return next
}

/** 拓扑里引用了但团队里已找不到的名称/id（运行时会被静默跳过，需要提示）。 */
function danglingRefs(team: Team): string[] {
  const t = team.topology
  const known = (x?: string) => !!x && team.agents.some(a => a.id === x || a.name === x)
  const all = [...(t.order ?? []), ...(t.workers ?? []), ...(t.participants ?? []), ...(t.stages ?? []).flat(),
    ...(t.orchestrator ? [t.orchestrator] : []), ...(t.merge ? [t.merge] : []), ...(t.judge ? [t.judge] : [])]
  return [...new Set(all.filter(x => !known(x)))]
}

function Toggle({ store, api, sessionId }: { store: Store; api: Api; sessionId: string }) {
  const s = useStore(store)
  const on = !!s.open
  return (
    <button className={'mg-toggle' + (on ? ' mg-toggle-on' : '')} title="多智能体协作" onClick={() => {
      if (on) store.set({ open: false })
      else { store.set({ open: true, sessionId }); api.getConfig().then(c => c && store.set({ team: c.team })).catch(() => {}) }
    }}>
      <span className="mg-toggle-ico">◈</span>多智能体
    </button>
  )
}

function AgentWindow({ store, agent, runAgent, onEdit }: { store: Store; agent: AgentDef; runAgent: RunAgentState | undefined; onEdit: () => void }) {
  const s = useStore(store)
  const fs = s.fontSizes?.[agent.id] || 13
  const status = runAgent?.status || 'queued'
  const output = runAgent?.output || ''
  return (
    <div className="mg-window">
      <div className="mg-window-head">
        <span className="mg-dot" style={{ background: agent.color }} />
        <span className="mg-window-name">{agent.name || '未命名'}</span>
        <button className="mg-ico mg-ico-edit" title="编辑这个 Agent" onClick={onEdit}>✎</button>
        <span className="mg-badge">{STATUS_TEXT[status] || status}</span>
      </div>
      <div className="mg-window-body" style={{ fontSize: fs + 'px' }}>
        {output || (status === 'queued' ? '等待任务…' : '')}
        {runAgent?.error ? <span className="mg-err-text">{'\n' + runAgent.error}</span> : null}
      </div>
      <div className="mg-window-foot">
        <button className="mg-fbtn" onClick={() => store.set({ fontSizes: { ...s.fontSizes, [agent.id]: Math.max(10, fs - 1) } })}>A−</button>
        <button className="mg-fbtn" onClick={() => store.set({ fontSizes: { ...s.fontSizes, [agent.id]: Math.min(22, fs + 1) } })}>A+</button>
        <span className="mg-fsize">{fs}px</span>
        <span className="mg-model">{agent.model || '默认模型'}{agent.tools?.mode ? ' · 工具' + agent.tools.mode : ''}</span>
      </div>
    </div>
  )
}

function Diagram({ team }: { team: Team }) {
  const topo = team.topology || { type: 'pipeline' }
  const defOf = (id: string) => team.agents.find(a => a.id === id || a.name === id)
  const chip = (a: AgentDef, key: string) => (
    <span className="mg-chip" style={{ borderColor: a.color }} key={key}>
      <span className="mg-dot" style={{ background: a.color }} />{a.name || '未命名'}
    </span>
  )
  const chips = (ids: string[]) => ids.map((id, i) => { const a = defOf(id); return a ? chip(a, id + '-' + i) : null })
  const rows: React.ReactNode[] = []
  const allIds = team.agents.map(a => a.id)

  if (topo.type === 'pipeline') {
    const order = (topo.order?.length ? topo.order : allIds).map(defOf).filter(Boolean) as AgentDef[]
    rows.push(<div className="mg-diagram-row" key="r">{order.map((a, i) => (
      <span className="mg-diagram-node" key={a.id + '-' + i}>{chip(a, a.id + '-c' + i)}{i < order.length - 1 ? <span className="mg-arrow">→</span> : null}</span>
    ))}</div>)
  } else if (topo.type === 'parallel') {
    rows.push(<div className="mg-diagram-row" key="w">{chips(topo.workers?.length ? topo.workers : allIds)}</div>)
    if (topo.merge) rows.push(<div className="mg-diagram-row" key="m">{chips([topo.merge])}<span className="mg-muted">（汇总）</span></div>)
  } else if (topo.type === 'orchestrator') {
    const o = topo.orchestrator ? defOf(topo.orchestrator) : undefined
    const ws = topo.workers?.length ? topo.workers : team.agents.filter(a => a.id !== topo.orchestrator).map(a => a.id)
    if (o) rows.push(<div className="mg-diagram-row" key="o">{chip(o, 'o')}<span className="mg-muted">（拆解）</span></div>)
    rows.push(<div className="mg-diagram-row" key="w">{chips(ws)}</div>)
    if (o) rows.push(<div className="mg-diagram-row" key="m">{chip(o, 'm')}<span className="mg-muted">（汇总）</span></div>)
  } else if (topo.type === 'debate') {
    rows.push(<div className="mg-diagram-row" key="d">{chips(topo.participants?.length ? topo.participants : allIds)}<span className="mg-muted"> ↻ {topo.rounds || 2} 轮</span></div>)
    if (topo.judge) rows.push(<div className="mg-diagram-row" key="j">{chips([topo.judge])}<span className="mg-muted">（裁判）</span></div>)
  } else {
    const stages = topo.stages?.length ? topo.stages : [allIds]
    stages.forEach((ids, i) => rows.push(
      <div className="mg-diagram-row" key={'s' + i}>
        <span className="mg-stage-no">S{i + 1}</span>{chips(ids)}
        {i < stages.length - 1 ? <span className="mg-arrow">↓</span> : null}
      </div>,
    ))
    if (topo.merge) rows.push(<div className="mg-diagram-row" key="m">{chips([topo.merge])}<span className="mg-muted">（汇总）</span></div>)
  }
  return <div className="mg-section"><div className="mg-label">协作流程</div><div className="mg-diagram">{rows}</div></div>
}

// ---- 编辑器零件 ----
function AgentSelect({ agents, value, onChange, placeholder }: { agents: AgentDef[]; value: string | undefined; onChange: (v: string | undefined) => void; placeholder?: string }) {
  return (
    <select className="mg-select" value={value ?? ''} onChange={e => onChange(e.target.value || undefined)}>
      <option value="">{placeholder ?? '（无）'}</option>
      {agents.map(a => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
    </select>
  )
}

function IdListEditor({ agents, ids, onChange, ordered }: { agents: AgentDef[]; ids: string[]; onChange: (v: string[]) => void; ordered?: boolean }) {
  const defOf = (id: string) => agents.find(a => a.id === id || a.name === id)
  const move = (i: number, d: number) => {
    const j = i + d
    if (j < 0 || j >= ids.length) return
    const next = ids.slice()
    const tmp = next[i]!; next[i] = next[j]!; next[j] = tmp
    onChange(next)
  }
  return (
    <div className="mg-list">
      {ids.map((id, i) => {
        const a = defOf(id)
        return (
          <span className={'mg-chip mg-chip-edit' + (a ? '' : ' mg-chip-bad')} key={id + '-' + i} style={a ? { borderColor: a.color } : undefined}>
            <span className="mg-dot" style={{ background: a?.color ?? '#9ca3af' }} />
            {a?.name || id}{a ? '' : '（已失效）'}
            {ordered ? <button className="mg-mini" title="上移" onClick={() => move(i, -1)}>↑</button> : null}
            {ordered ? <button className="mg-mini" title="下移" onClick={() => move(i, 1)}>↓</button> : null}
            <button className="mg-mini" title="移除" onClick={() => onChange(ids.filter((_, k) => k !== i))}>✕</button>
          </span>
        )
      })}
      <select className="mg-select mg-select-add" value="" onChange={e => { if (e.target.value) onChange([...ids, e.target.value]) }}>
        <option value="">+ 添加…</option>
        {agents.map(a => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
      </select>
    </div>
  )
}

function StagesEditor({ agents, stages, onChange }: { agents: AgentDef[]; stages: string[][]; onChange: (v: string[][]) => void }) {
  const moveStage = (i: number, d: number) => {
    const j = i + d
    if (j < 0 || j >= stages.length) return
    const next = stages.slice()
    const tmp = next[i]!; next[i] = next[j]!; next[j] = tmp
    onChange(next)
  }
  return (
    <div className="mg-stages">
      {stages.map((ids, i) => (
        <div className="mg-stage" key={'stage-' + i}>
          <div className="mg-stage-head">
            <span className="mg-stage-no">阶段 {i + 1}</span>
            <button className="mg-mini" title="上移阶段" onClick={() => moveStage(i, -1)}>↑</button>
            <button className="mg-mini" title="下移阶段" onClick={() => moveStage(i, 1)}>↓</button>
            <button className="mg-mini" title="删除阶段" onClick={() => onChange(stages.filter((_, k) => k !== i))}>✕</button>
          </div>
          <IdListEditor agents={agents} ids={ids} ordered onChange={v => onChange(stages.map((s, k) => (k === i ? v : s)))} />
          {ids.length > 1 ? <div className="mg-hint">本阶段 {ids.length} 个 Agent 并行，输出会拼接后交给下一阶段</div> : null}
          {ids.length === 0 ? <div className="mg-hint mg-hint-warn">空阶段会被跳过</div> : null}
        </div>
      ))}
      <button className="mg-add" onClick={() => onChange([...stages, []])}>+ 添加阶段</button>
    </div>
  )
}

function TopologyEditor({ team, onPatch }: { team: Team; onPatch: (t: Topology) => void }) {
  const topo = team.topology
  const agents = team.agents
  // 清掉值为 undefined 的键：留着会被序列化/校验层当成显式空值。
  const set = (p: { [K in keyof Topology]?: Topology[K] | undefined }) => {
    const next = { ...topo, ...p } as Topology
    const bag = next as unknown as Record<string, unknown>
    for (const k of Object.keys(bag)) if (bag[k] === undefined) delete bag[k]
    onPatch(next)
  }
  return (
    <div className="mg-section">
      <div className="mg-label">协作方式</div>
      <div className="mg-types">
        {(Object.keys(TOPO_LABEL) as TopologyType[]).map(t => (
          <button key={t} title={t} className={'mg-type' + (topo.type === t ? ' mg-type-on' : '')} onClick={() => set({ type: t })}>{TOPO_LABEL[t]}</button>
        ))}
      </div>
      <div className="mg-hint">{TOPO_HINT[topo.type]}</div>

      {topo.type === 'pipeline' ? (
        <>
          <div className="mg-label">执行顺序（留空 = 按 Agent 列表顺序）</div>
          <IdListEditor agents={agents} ids={topo.order ?? []} ordered onChange={v => set({ order: v })} />
        </>
      ) : null}

      {topo.type === 'parallel' ? (
        <>
          <div className="mg-label">并行 Workers（留空 = 全部）</div>
          <IdListEditor agents={agents} ids={topo.workers ?? []} onChange={v => set({ workers: v })} />
          <div className="mg-label">汇总 Agent（可选）</div>
          <AgentSelect agents={agents} value={topo.merge} onChange={v => set({ merge: v })} placeholder="（不汇总，直接拼接）" />
        </>
      ) : null}

      {topo.type === 'orchestrator' ? (
        <>
          <div className="mg-label">编排者</div>
          <AgentSelect agents={agents} value={topo.orchestrator} onChange={v => set({ orchestrator: v })} placeholder="（必选）" />
          <div className="mg-label">Workers（留空 = 除编排者外全部）</div>
          <IdListEditor agents={agents} ids={topo.workers ?? []} onChange={v => set({ workers: v })} />
        </>
      ) : null}

      {topo.type === 'debate' ? (
        <>
          <div className="mg-label">参与者（留空 = 全部）</div>
          <IdListEditor agents={agents} ids={topo.participants ?? []} onChange={v => set({ participants: v })} />
          <div className="mg-row">
            <span className="mg-label mg-label-inline">轮数</span>
            <input className="mg-input mg-input-num" type="number" min={1} max={10}
              value={topo.rounds ?? 2}
              onChange={e => set({ rounds: Math.max(1, Number(e.target.value) || 1) })} />
          </div>
          <div className="mg-label">裁判（可选）</div>
          <AgentSelect agents={agents} value={topo.judge} onChange={v => set({ judge: v })} placeholder="（无裁判，输出完整记录）" />
        </>
      ) : null}

      {topo.type === 'custom' ? (
        <>
          <div className="mg-label">阶段（自上而下串行）</div>
          <StagesEditor agents={agents} stages={topo.stages ?? []} onChange={v => set({ stages: v })} />
          <div className="mg-label">汇总 Agent（可选，在所有阶段之后）</div>
          <AgentSelect agents={agents} value={topo.merge} onChange={v => set({ merge: v })} placeholder="（不汇总，末阶段输出即结果）" />
        </>
      ) : null}
    </div>
  )
}

function AgentEditor({ store, api }: { store: Store; api: Api }) {
  const s = useStore(store)
  const draft = s.editing
  const team = s.team
  if (!draft || !team) return null

  const set = (p: { [K in keyof AgentDef]?: AgentDef[K] | undefined }) => store.set({ editing: { ...draft, ...p } as AgentDef })
  const mode: 'all' | ToolMode = draft.tools?.mode ?? 'all'
  const setMode = (m: 'all' | ToolMode) => {
    if (m === 'all') {
      const next = { ...draft }
      delete next.tools
      store.set({ editing: next })
      return
    }
    if (m === 'none') { set({ tools: { mode: 'none', list: [] } }); return }
    set({ tools: { mode: m, list: draft.tools?.list?.length ? draft.tools.list : READONLY_TOOLS } })
  }
  const exists = team.agents.some(a => a.id === draft.id)

  const commit = () => {
    const clean: AgentDef = { ...draft, name: draft.name.trim() || '未命名 Agent' }
    if (!clean.model) delete clean.model
    if (!clean.maxTokens) delete clean.maxTokens
    // settings 层会把缺省的 tools 物化成 { list: [] }（mode 为空），等价于「全部工具」，去掉它。
    if (!clean.tools?.mode) delete clean.tools
    const agents = exists ? team.agents.map(a => (a.id === clean.id ? clean : a)) : [...team.agents, clean]
    const next: Team = { ...team, agents }
    store.set({ team: next, editing: null, dirty: true })
    api.saveConfig(next).then(() => store.set({ dirty: false })).catch(() => {})
  }
  const remove = () => {
    const agents = team.agents.filter(a => a.id !== draft.id)
    const next: Team = { ...team, agents, topology: pruneTopology(team.topology, agents) }
    store.set({ team: next, editing: null, dirty: true })
    api.saveConfig(next).then(() => store.set({ dirty: false })).catch(() => {})
  }

  return (
    <div className="mg-drawer">
      <div className="mg-drawer-head">
        <span className="mg-dot" style={{ background: draft.color }} />
        <span className="mg-drawer-title">{exists ? '编辑 Agent' : '新建 Agent'}</span>
        <div className="mg-spacer" />
        <button className="mg-close" title="关闭（不保存）" onClick={() => store.set({ editing: null })}>✕</button>
      </div>
      <div className="mg-drawer-body">
        <div className="mg-field">
          <div className="mg-label">名称</div>
          <input className="mg-input" value={draft.name} placeholder="例如：缺口审计官·R1" onChange={e => set({ name: e.target.value })} />
        </div>

        <div className="mg-field">
          <div className="mg-label">识别色</div>
          <div className="mg-swatches">
            {PALETTE.map(c => (
              <button key={c} className={'mg-swatch' + (draft.color === c ? ' mg-swatch-on' : '')} style={{ background: c }} title={c} onClick={() => set({ color: c })} />
            ))}
            <input className="mg-input mg-input-color" value={draft.color} onChange={e => set({ color: e.target.value })} />
          </div>
        </div>

        <div className="mg-field mg-field-2">
          <div>
            <div className="mg-label">模型</div>
            <input className="mg-input" value={draft.model ?? ''} placeholder="留空 = 继承默认模型" onChange={e => set({ model: e.target.value })} />
          </div>
          <div>
            <div className="mg-label">最大输出 token</div>
            <input className="mg-input" type="number" min={256} step={256} value={draft.maxTokens ?? ''} placeholder="留空 = 默认"
              onChange={e => set({ maxTokens: e.target.value ? Math.max(1, Number(e.target.value)) : undefined })} />
          </div>
        </div>

        <div className="mg-field">
          <div className="mg-label">工具范围</div>
          <div className="mg-row">
            <select className="mg-select" value={mode} onChange={e => setMode(e.target.value as 'all' | ToolMode)}>
              <option value="all">全部工具（可写文件 / 执行命令）</option>
              <option value="allow">仅允许清单内</option>
              <option value="deny">禁止清单内</option>
              <option value="none">不给任何工具（纯推理）</option>
            </select>
            {mode === 'allow' ? <button className="mg-mini mg-mini-wide" onClick={() => set({ tools: { mode: 'allow', list: READONLY_TOOLS } })}>只读预设</button> : null}
          </div>
          {mode === 'allow' || mode === 'deny' ? (
            <input className="mg-input" value={(draft.tools?.list ?? []).join(', ')} placeholder="read, glob, grep, web_search"
              onChange={e => set({ tools: { mode, list: e.target.value.split(/[,，\s]+/).filter(Boolean) } })} />
          ) : null}
          <div className="mg-hint">只读预设 = read / glob / grep / web_search。需要落盘产出的执行类 Agent 请选「全部工具」。</div>
        </div>

        <div className="mg-field mg-field-grow">
          <div className="mg-label">角色与职责（system prompt）· {draft.role.length} 字</div>
          <textarea className="mg-textarea" value={draft.role} spellCheck={false}
            placeholder={'你是……\n\n【工作方法】\n\n【输出结构】\n\n【输出契约】\n1. 下游只能看到你的输出，必须在开头承接上游全部上下文。'}
            onChange={e => set({ role: e.target.value })} />
          <div className="mg-hint">
            运行时实际发给子代理的是：role + 「【任务/输入】」+ 上一阶段输出。custom 拓扑下原始任务不会自动透传，
            所以建议在 role 里强制要求「原文承接上游上下文」。
          </div>
        </div>
      </div>
      <div className="mg-drawer-foot">
        <button className="mg-run" onClick={commit}>保存 Agent</button>
        <button className="mg-mini mg-mini-wide" onClick={() => store.set({ editing: null })}>取消</button>
        {exists ? <button className="mg-mini mg-mini-wide" onClick={() => store.set({ editing: { ...draft, id: 'a' + Date.now().toString(36), name: draft.name + '·副本' } })}>复制为新 Agent</button> : null}
        <div className="mg-spacer" />
        {exists ? <button className="mg-cancel" onClick={remove}>删除</button> : null}
      </div>
    </div>
  )
}

function JsonEditor({ store, api }: { store: Store; api: Api }) {
  const s = useStore(store)
  if (s.jsonDraft === null) return null
  const apply = () => {
    try {
      const parsed = JSON.parse(s.jsonDraft as string) as Team
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.agents)) throw new Error('缺少 agents 数组')
      if (!parsed.topology?.type) throw new Error('缺少 topology.type')
      const seen = new Set<string>()
      for (const a of parsed.agents) {
        if (!a.id || !a.name) throw new Error('每个 agent 都需要 id 与 name')
        if (seen.has(a.id)) throw new Error('id 重复：' + a.id)
        seen.add(a.id)
        if (!a.color) a.color = PALETTE[seen.size % PALETTE.length] as string
        if (typeof a.role !== 'string') a.role = ''
      }
      const next: Team = { name: parsed.name || '未命名团队', agents: parsed.agents, topology: parsed.topology }
      store.set({ team: next, jsonDraft: null, jsonError: null, dirty: true })
      api.saveConfig(next).then(() => store.set({ dirty: false })).catch(() => {})
    } catch (e) {
      store.set({ jsonError: String((e as Error)?.message || e) })
    }
  }
  return (
    <div className="mg-field">
      <textarea className="mg-textarea mg-textarea-json" spellCheck={false} value={s.jsonDraft}
        onChange={e => store.set({ jsonDraft: e.target.value, jsonError: null })} />
      {s.jsonError ? <div className="mg-hint mg-hint-warn">解析失败：{s.jsonError}</div> : null}
      <div className="mg-row">
        <button className="mg-save" onClick={apply}>应用并保存</button>
        <button className="mg-mini mg-mini-wide" onClick={() => store.set({ jsonDraft: null, jsonError: null })}>取消</button>
      </div>
    </div>
  )
}

function Board({ store, api }: { store: Store; api: Api }) {
  const s = useStore(store)
  // hooks 必须在任何条件返回之前调用，否则开关面板时 hook 数量变化会让 React 抛错。
  const [task, setTask] = React.useState('')
  if (!s.open) return null

  const team: Team = s.team ?? { name: '加载中…', agents: [], topology: { type: 'pipeline' } }
  const loaded = !!s.team
  const run = s.run
  const dangling = loaded ? danglingRefs(team) : []

  const commit = (next: Team) => {
    store.set({ team: next, dirty: true })
    api.saveConfig(next).then(() => store.set({ dirty: false })).catch(() => {})
  }
  const local = (next: Team) => store.set({ team: next, dirty: true })

  return (
    <div className="mg-backdrop" onClick={e => { if (e.target === e.currentTarget) store.set({ open: false }) }}>
      <div className="mg-board">
        <div className="mg-header">
          <span className="mg-title">◈ 多智能体协作</span>
          <span className="mg-sub">{team.name} · {team.agents.length} Agents · {TOPO_LABEL[team.topology.type] ?? team.topology.type}</span>
          <div className="mg-spacer" />
          {s.dirty ? <span className="mg-dirty">● 未保存</span> : null}
          <button className="mg-close" onClick={() => store.set({ open: false })}>✕</button>
        </div>
        <div className="mg-body">
          <div className="mg-rail">
            <div className="mg-section">
              <div className="mg-label">团队名称</div>
              <input className="mg-input" value={team.name} disabled={!loaded}
                onChange={e => local({ ...team, name: e.target.value })}
                onBlur={() => { const t = store.get().team; if (t) commit(t) }} />
            </div>

            <div className="mg-section">
              <div className="mg-label">Agents（{team.agents.length}）</div>
              {team.agents.map(a => (
                <div className="mg-agentrow" key={a.id}>
                  <span className="mg-dot" style={{ background: a.color }} />
                  <span className="mg-agentrow-name" title={a.role.slice(0, 200)}>{a.name || '未命名'}</span>
                  <button className="mg-ico" title="编辑" onClick={() => store.set({ editing: { ...a } })}>✎</button>
                  <button className="mg-ico" title="复制一份" onClick={() => {
                    const copy: AgentDef = { ...a, id: 'a' + Date.now().toString(36), name: a.name + '·副本' }
                    commit({ ...team, agents: [...team.agents, copy] })
                  }}>⎘</button>
                  <button className="mg-ico" title="删除（同时清理拓扑引用）" onClick={() => {
                    const agents = team.agents.filter(x => x.id !== a.id)
                    commit({ ...team, agents, topology: pruneTopology(team.topology, agents) })
                  }}>✕</button>
                </div>
              ))}
              <button className="mg-add" disabled={!loaded} onClick={() => store.set({ editing: newAgent(team) })}>+ 新建 Agent</button>
            </div>

            {loaded ? (
              <>
                <Diagram team={team} />

                {dangling.length ? (
                  <div className="mg-hint mg-hint-warn">拓扑引用了不存在的 Agent：{dangling.join('、')}（运行时会被跳过）</div>
                ) : null}

                <TopologyEditor team={team} onPatch={t => local({ ...team, topology: t })} />

                <div className="mg-section">
                  <div className="mg-row">
                    <button className="mg-save" onClick={() => { const t = store.get().team; if (t) commit(t) }}>
                      保存配置{s.dirty ? ' ●' : ''}
                    </button>
                    <button className="mg-mini mg-mini-wide"
                      onClick={() => store.set({ jsonDraft: s.jsonDraft === null ? JSON.stringify(team, null, 2) : null, jsonError: null })}>
                      {s.jsonDraft === null ? '⇄ JSON 导入/导出' : '收起 JSON'}
                    </button>
                  </div>
                  <JsonEditor store={store} api={api} />
                </div>
              </>
            ) : <div className="mg-hint">正在读取团队配置…</div>}
          </div>

          <div className="mg-main">
            <div className="mg-grid">
              {team.agents.map(a => (
                <AgentWindow key={a.id} store={store} agent={a} runAgent={run?.agents?.[a.id]} onEdit={() => store.set({ editing: { ...a } })} />
              ))}
              {!team.agents.length ? <div className="mg-empty">还没有 Agent。左侧「+ 新建 Agent」开始，或用「⇄ JSON」整团导入。</div> : null}
            </div>
            <div className="mg-runbar-wrap">
              {run?.finalOutput ? <div className="mg-final"><div className="mg-label">最终结果</div><div className="mg-final-body">{run.finalOutput}</div></div> : null}
              {run?.error ? <div className="mg-final mg-final-err">{run.error}</div> : null}
              <div className="mg-runbar">
                <textarea className="mg-task" placeholder="输入任务，交给团队协作完成…" value={task} disabled={!!s.running} onChange={e => setTask(e.target.value)} />
                {s.running
                  ? <button className="mg-cancel" onClick={() => { if (s.runId) api.cancelRun(s.runId).catch(() => {}); store.set({ running: false }) }}>■ 取消</button>
                  : <button className="mg-run" disabled={!task.trim() || !team.agents.length} onClick={() => {
                      if (!s.sessionId || !task.trim()) return
                      store.set({ running: true, run: null })
                      api.runTeam({ task, sessionId: s.sessionId })
                        .then(r => (r?.runId ? store.set({ runId: r.runId }) : store.set({ running: false })))
                        .catch(() => store.set({ running: false }))
                    }}>▶ 运行</button>}
              </div>
            </div>
          </div>

          <AgentEditor store={store} api={api} />
        </div>
      </div>
    </div>
  )
}

export const name = 'multiagent-client'
export const inject = ['slots', 'remote']

export async function apply(ctx: ClientContext) {
  // 挂载 Remote（typert 生成）；之后 ctx.remote.multiagent.* 可调用宿主方法
  await ctx.remote.$mount(multiagentRemote)

  // 注入样式（真实客户端包可直接用 document，等价于动态版的 styles.insert）
  const styleEl = document.createElement('style')
  styleEl.dataset.plugin = '@deepseek-ai/dsh-multiagent'
  styleEl.textContent = CSS
  document.head.appendChild(styleEl)
  ctx.effect(() => () => styleEl.remove())

  const store = createStore({
    open: false, sessionId: null, team: null, dirty: false, running: false,
    runId: null, run: null, fontSizes: {}, editing: null, jsonDraft: null, jsonError: null,
  })
  // 远程方法经传输层返回 { ok, value }，value 才是宿主方法的返回值。
  const remote = ctx.get('remote.multiagent') as {
    getConfig: () => Promise<{ ok: boolean; value?: { team: Team } }>
    saveConfig: (req: { team: Team }) => Promise<{ ok: boolean; value?: unknown }>
    runTeam: (req: { task: string; sessionId: string }) => Promise<{ ok: boolean; value?: { ok: boolean; runId?: string } }>
    getRunState: (req: { runId: string }) => Promise<{ ok: boolean; value?: RunState | null }>
    cancelRun: (req: { runId: string }) => Promise<{ ok: boolean; value?: unknown }>
  }
  if (remote === undefined) throw new Error('remote.multiagent namespace is not mounted')
  const api: Api = {
    getConfig: async () => { const r = await remote.getConfig(); return r.ok && r.value ? r.value : null },
    saveConfig: (team: Team) => remote.saveConfig({ team }).then(() => undefined),
    runTeam: async (req: { task: string; sessionId: string }) => { const r = await remote.runTeam(req); return r.ok && r.value ? r.value : null },
    getRunState: async (runId: string) => { const r = await remote.getRunState({ runId }); return r.ok ? r.value ?? null : null },
    cancelRun: (runId: string) => remote.cancelRun({ runId }).then(() => undefined),
  }

  // 轮询运行状态 / 配置
  const poll = async () => {
    const s = store.get()
    if (!s.open) return
    if (s.running && s.runId) {
      const r = await api.getRunState(s.runId).catch(() => null)
      if (r) store.set({ run: r, running: r.status === 'running' })
    }
    // 有本地未保存改动、或正在编辑 Agent / JSON 时，不要用宿主快照覆盖草稿
    if (!s.dirty && !s.editing && s.jsonDraft === null) {
      const c = await api.getConfig().catch(() => null)
      if (c?.team) store.set({ team: c.team })
    }
  }
  ctx.effect(() => {
    const id = setInterval(() => { void poll() }, 700)
    return () => clearInterval(id)
  })

  ctx.slots.inject('conversation.input.left', () => ctx.slots.register(
    { name: 'conversation.input.left', id: 'multiagent-toggle', order: 10, label: '多智能体' },
    (props: any) => <Toggle store={store} api={api} sessionId={props.sessionId} />,
  ))

  ctx.slots.inject('shell.overlay', () => ctx.slots.register(
    { name: 'shell.overlay', id: 'multiagent-board', order: 50, label: '多智能体协作' },
    () => <Board store={store} api={api} />,
  ))
}

const CSS = `
.mg-toggle{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--mg-line,rgba(128,128,128,.25));background:transparent;color:inherit;border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer}
.mg-toggle-on{background:rgba(99,102,241,.14);border-color:#6366f1;color:#6366f1}
.mg-backdrop{position:fixed;inset:0;background:rgba(8,10,18,.55);backdrop-filter:blur(3px);z-index:9000;display:flex;align-items:center;justify-content:center;padding:16px}
.mg-board{--mg-line:rgba(0,0,0,.1);--mg-muted:#6b7280;--mg-bg:#f7f8fb;--mg-fg:#1b1d24;--mg-card:#fff;position:relative;width:min(1440px,96vw);height:min(90vh,960px);display:flex;flex-direction:column;border-radius:16px;overflow:hidden;box-shadow:0 24px 80px rgba(0,0,0,.45);border:1px solid var(--mg-line);background:var(--mg-bg);color:var(--mg-fg);font-family:system-ui,sans-serif}
@media (prefers-color-scheme: dark){.mg-board{--mg-line:rgba(255,255,255,.1);--mg-muted:#8b93a7;--mg-bg:#141722;--mg-fg:#e8eaf2;--mg-card:rgba(255,255,255,.04)}}
.mg-header{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--mg-line)}
.mg-title{font-size:15px;font-weight:650}.mg-sub{font-size:12px;color:var(--mg-muted)}.mg-spacer{flex:1}
.mg-dirty{font-size:11px;color:#f59e0b}
.mg-close{border:none;background:transparent;color:var(--mg-muted);font-size:16px;cursor:pointer}
.mg-body{flex:1;display:flex;min-height:0;position:relative}
.mg-rail{width:340px;flex:none;border-right:1px solid var(--mg-line);overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:12px}
.mg-main{flex:1;display:flex;flex-direction:column;min-width:0}
.mg-grid{flex:1;overflow-y:auto;padding:14px;display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px;align-content:start}
.mg-empty{grid-column:1/-1;color:var(--mg-muted);font-size:12.5px;padding:24px;text-align:center;border:1px dashed var(--mg-line);border-radius:12px}
.mg-window{display:flex;flex-direction:column;border:1px solid var(--mg-line);border-radius:12px;background:var(--mg-card);overflow:hidden;min-height:180px}
.mg-window-head{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--mg-line)}
.mg-dot{width:10px;height:10px;border-radius:50%;display:inline-block;flex:none}
.mg-window-name{font-weight:600;font-size:13px}.mg-badge{margin-left:auto;font-size:10px}
.mg-ico-edit{font-size:12px;padding:0 2px}
.mg-window-body{flex:1;overflow-y:auto;padding:10px;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,Menlo,Consolas,monospace;line-height:1.55}
.mg-err-text{color:#ef4444}
.mg-window-foot{display:flex;align-items:center;gap:6px;padding:6px 10px;border-top:1px solid var(--mg-line);font-size:11px;color:var(--mg-muted)}
.mg-fbtn{border:1px solid var(--mg-line);background:transparent;color:inherit;border-radius:6px;width:22px;height:20px;cursor:pointer}
.mg-fsize{min-width:34px;text-align:center}.mg-model{margin-left:auto;opacity:.8}
.mg-runbar-wrap{padding:10px 14px;border-top:1px solid var(--mg-line);display:flex;flex-direction:column;gap:8px}
.mg-runbar{display:flex;gap:10px;align-items:flex-end}
.mg-task{flex:1;min-height:52px;resize:vertical;border:1px solid var(--mg-line);border-radius:10px;background:var(--mg-card);color:var(--mg-fg);padding:10px;font-family:inherit;font-size:13px}
.mg-run,.mg-cancel,.mg-save{border:none;border-radius:10px;padding:9px 16px;font-size:13px;font-weight:600;cursor:pointer}
.mg-run{background:#6366f1;color:#fff}.mg-run:disabled{opacity:.4;cursor:not-allowed}
.mg-cancel{background:#ef4444;color:#fff}
.mg-save{background:rgba(16,185,129,.15);color:#10b981;border:1px solid rgba(16,185,129,.4)}
.mg-save:disabled{opacity:.4;cursor:not-allowed}
.mg-final{border:1px solid var(--mg-line);border-radius:10px;padding:10px;background:var(--mg-card)}
.mg-final-err{border-color:#ef4444;color:#ef4444}
.mg-final-body{white-space:pre-wrap;word-break:break-word;font-size:12.5px;max-height:180px;overflow-y:auto;font-family:ui-monospace,Menlo,Consolas,monospace}
.mg-label{font-size:11px;font-weight:650;text-transform:uppercase;letter-spacing:.06em;color:var(--mg-muted);margin-bottom:6px}
.mg-label-inline{margin:0}
.mg-section{display:flex;flex-direction:column;gap:6px}
.mg-input{width:100%;border:1px solid var(--mg-line);border-radius:8px;background:var(--mg-card);color:var(--mg-fg);padding:7px 9px;font-size:12.5px;box-sizing:border-box}
.mg-input:disabled{opacity:.5}
.mg-input-num{width:80px}
.mg-input-color{width:88px;font-family:ui-monospace,Menlo,Consolas,monospace}
.mg-agentrow{display:flex;align-items:center;gap:7px;padding:6px 8px;border:1px solid var(--mg-line);border-radius:8px;background:var(--mg-card);font-size:12.5px}
.mg-agentrow-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mg-ico{border:none;background:transparent;color:var(--mg-muted);cursor:pointer;padding:0 1px}
.mg-agentrow .mg-ico:first-of-type{margin-left:auto}
.mg-ico:hover{color:var(--mg-fg)}
.mg-types{display:flex;flex-wrap:wrap;gap:5px}
.mg-type{border:1px solid var(--mg-line);background:var(--mg-card);color:inherit;border-radius:8px;padding:5px 9px;font-size:12px;cursor:pointer}
.mg-type-on{background:#6366f1;color:#fff;border-color:#6366f1}
.mg-diagram{display:flex;flex-direction:column;gap:6px;padding:8px;border:1px dashed var(--mg-line);border-radius:10px}
.mg-diagram-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.mg-diagram-node{display:inline-flex;align-items:center;gap:4px}
.mg-chip{display:inline-flex;align-items:center;gap:5px;border:1px solid;border-radius:999px;padding:3px 9px;font-size:11.5px;background:var(--mg-card)}
.mg-arrow{color:var(--mg-muted);font-size:13px}.mg-muted{color:var(--mg-muted);font-size:11px}
.mg-list{display:flex;flex-wrap:wrap;gap:5px;align-items:center}
.mg-chip-edit{border-color:var(--mg-line);gap:3px;padding:3px 6px 3px 9px}
.mg-chip-bad{border-color:#ef4444;color:#ef4444}
.mg-mini{border:1px solid transparent;background:transparent;color:var(--mg-muted);cursor:pointer;font-size:11px;padding:0 2px;border-radius:5px}
.mg-mini:hover{color:var(--mg-fg);border-color:var(--mg-line)}
.mg-mini-wide{border:1px solid var(--mg-line);padding:6px 10px;font-size:12px;border-radius:8px;background:var(--mg-card)}
.mg-mini-wide:disabled{opacity:.4;cursor:not-allowed}
.mg-select{border:1px solid var(--mg-line);border-radius:8px;background:var(--mg-card);color:var(--mg-fg);padding:6px 8px;font-size:12px;max-width:100%}
.mg-select-add{border-style:dashed;color:var(--mg-muted)}
.mg-stages{display:flex;flex-direction:column;gap:8px}
.mg-stage{border:1px solid var(--mg-line);border-radius:10px;padding:8px;background:var(--mg-card);display:flex;flex-direction:column;gap:6px}
.mg-stage-head{display:flex;align-items:center;gap:4px}
.mg-stage-no{font-size:11px;font-weight:700;color:var(--mg-muted);margin-right:auto}
.mg-add{border:1px dashed var(--mg-line);background:transparent;color:var(--mg-muted);border-radius:8px;padding:7px;font-size:12px;cursor:pointer}
.mg-add:hover{color:var(--mg-fg)}.mg-add:disabled{opacity:.4;cursor:not-allowed}
.mg-hint{font-size:11px;color:var(--mg-muted);line-height:1.5}
.mg-hint-warn{color:#f59e0b}
.mg-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.mg-drawer{position:absolute;top:0;right:0;bottom:0;width:min(560px,72%);background:var(--mg-bg);border-left:1px solid var(--mg-line);box-shadow:-16px 0 48px rgba(0,0,0,.28);display:flex;flex-direction:column;z-index:5}
.mg-drawer-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--mg-line)}
.mg-drawer-title{font-size:13.5px;font-weight:650}
.mg-drawer-body{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:14px}
.mg-drawer-foot{display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid var(--mg-line)}
.mg-field{display:flex;flex-direction:column;gap:6px}
.mg-field-2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.mg-field-grow{flex:1;min-height:280px}
.mg-textarea{flex:1;min-height:240px;resize:vertical;border:1px solid var(--mg-line);border-radius:10px;background:var(--mg-card);color:var(--mg-fg);padding:10px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;line-height:1.6;box-sizing:border-box}
.mg-textarea-json{min-height:220px;font-size:11.5px}
.mg-swatches{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.mg-swatch{width:20px;height:20px;border-radius:50%;border:2px solid transparent;cursor:pointer}
.mg-swatch-on{border-color:var(--mg-fg)}
`
