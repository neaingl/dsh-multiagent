/**
 * Multi-agent 协作工作台 —— Client 半（真实包，JSX + ctx.slots + ctx.remote）。
 *
 * 与动态插件版 UI 逻辑一致，差异点：
 * - 用 JSX（tsdown 打包，不再用 React.createElement）。
 * - 槽位用真实 `ctx.slots` 服务（`ctx.slots.inject` / `ctx.slots.register`）。
 * - 客户端↔宿主用 `ctx.remote`（构建期 typert 生成 typed proxy）替代动态版的 `host.call`。
 */
import { Context } from '@deepseek-ai/cordis'
import * as React from 'react'
// 宿主包的 typert 生成产物（跨包 import：@deepseek-ai/dsh-multiagent/remote）
import multiagentRemote from '@deepseek-ai/dsh-multiagent/remote'

const PALETTE = ['#6366f1', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#8b5cf6', '#ec4899', '#14b8a6']
const STATUS_TEXT: Record<string, string> = { queued: '待命', running: '运行中', done: '完成', error: '失败' }

// 极简 store（与动态版一致；真实包可换 @deepseek-ai/dsh-client-runtime 的 defineStore）
function createStore(init: any) {
  let state = { ...init }
  const ls = new Set<() => void>()
  return {
    get: () => state,
    set: (p: any) => { state = { ...state, ...p }; ls.forEach(fn => fn()) },
    subscribe: (fn: () => void) => { ls.add(fn); return () => ls.delete(fn) },
  }
}
function useStore(store: any) {
  const [, force] = React.useState(0)
  React.useEffect(() => store.subscribe(() => force(n => n + 1)), [store])
  return store.get()
}

function Toggle({ store, api, sessionId }: any) {
  const s = useStore(store)
  const on = !!s.open
  return (
    <button className={'mg-toggle' + (on ? ' mg-toggle-on' : '')} title="多智能体协作" onClick={() => {
      if (on) store.set({ open: false })
      else { store.set({ open: true, sessionId }); api.getConfig().then((c: any) => c && store.set({ team: c.team })).catch(() => {}) }
    }}>
      <span className="mg-toggle-ico">◈</span>多智能体
    </button>
  )
}

function AgentWindow({ store, agent, runAgent }: any) {
  const s = useStore(store)
  const fs = s.fontSizes?.[agent.id] || 13
  const status = runAgent?.status || 'queued'
  const output = runAgent?.output || ''
  return (
    <div className="mg-window">
      <div className="mg-window-head">
        <span className="mg-dot" style={{ background: agent.color }} />
        <span className="mg-window-name">{agent.name}</span>
        <span className="mg-badge">{STATUS_TEXT[status] || status}</span>
      </div>
      <div className="mg-window-body" style={{ fontSize: fs + 'px' }}>{output || (status === 'queued' ? '等待任务…' : '')}</div>
      <div className="mg-window-foot">
        <button className="mg-fbtn" onClick={() => store.set({ fontSizes: { ...s.fontSizes, [agent.id]: Math.max(10, fs - 1) } })}>A−</button>
        <button className="mg-fbtn" onClick={() => store.set({ fontSizes: { ...s.fontSizes, [agent.id]: Math.min(22, fs + 1) } })}>A+</button>
        <span className="mg-fsize">{fs}px</span>
        <span className="mg-model">{agent.model || '默认模型'}</span>
      </div>
    </div>
  )
}

function Diagram({ team }: any) {
  const topo = team.topology || { type: 'pipeline' }
  const nameOf = (id: string) => team.agents.find((a: any) => a.id === id)
  const chip = (a: any) => <span className="mg-chip" style={{ borderColor: a.color }}><span className="mg-dot" style={{ background: a.color }} />{a.name}</span>
  const rows: any[] = []
  if (topo.type === 'pipeline') {
    const order = (topo.order?.length ? topo.order : team.agents.map((a: any) => a.id)).map(nameOf).filter(Boolean)
    rows.push(<div className="mg-diagram-row" key="r">{order.map((a: any, i: number) => <span className="mg-diagram-node" key={a.id}>{chip(a)}{i < order.length - 1 ? <span className="mg-arrow">→</span> : null}</span>)}</div>)
  } else if (topo.type === 'parallel') {
    const workers = (topo.workers?.length ? topo.workers : team.agents.map((a: any) => a.id)).map(nameOf).filter(Boolean)
    rows.push(<div className="mg-diagram-row" key="w">{workers.map((a: any) => <span className="mg-diagram-node" key={a.id}>{chip(a)}</span>)}</div>)
  } else if (topo.type === 'orchestrator') {
    const o = nameOf(topo.orchestrator)
    const ws = (topo.workers?.length ? topo.workers : team.agents.filter((a: any) => a.id !== topo.orchestrator).map((a: any) => a.id)).map(nameOf).filter(Boolean)
    if (o) rows.push(<div className="mg-diagram-row" key="o">{chip(o)}</div>)
    rows.push(<div className="mg-diagram-row" key="w">{ws.map((a: any) => <span className="mg-diagram-node" key={a.id}>{chip(a)}</span>)}</div>)
    if (o) rows.push(<div className="mg-diagram-row" key="m">{chip(o)}<span className="mg-muted">（汇总）</span></div>)
  } else if (topo.type === 'debate') {
    const ps = (topo.participants?.length ? topo.participants : team.agents.map((a: any) => a.id)).map(nameOf).filter(Boolean)
    rows.push(<div className="mg-diagram-row" key="d">{ps.map((a: any) => <span className="mg-diagram-node" key={a.id}>{chip(a)}</span>)}<span className="mg-muted"> ↻ {topo.rounds || 2} 轮</span></div>)
  }
  return <div className="mg-section"><div className="mg-label">协作流程</div><div className="mg-diagram">{rows}</div></div>
}

function Board({ store, api }: any) {
  const s = useStore(store)
  if (!s.open) return null
  const team = s.team || { name: '加载中…', agents: [], topology: { type: 'pipeline' } }
  const run = s.run
  const [task, setTask] = React.useState('')
  return (
    <div className="mg-backdrop" onClick={e => { if (e.target === e.currentTarget) store.set({ open: false }) }}>
      <div className="mg-board">
        <div className="mg-header">
          <span className="mg-title">◈ 多智能体协作</span>
          <span className="mg-sub">{team.name}</span>
          <div className="mg-spacer" />
          <button className="mg-close" onClick={() => store.set({ open: false })}>✕</button>
        </div>
        <div className="mg-body">
          <div className="mg-rail">
            <div className="mg-section">
              <div className="mg-label">团队名称</div>
              <input className="mg-input" value={team.name} onChange={e => store.set({ dirty: true, team: { ...team, name: e.target.value } })} onBlur={() => api.saveConfig(store.get().team).then(() => store.set({ dirty: false }))} />
            </div>
            <div className="mg-section">
              <div className="mg-label">Agents（{team.agents.length}）</div>
              {team.agents.map((a: any) => (
                <div className="mg-agentrow" key={a.id}>
                  <span className="mg-dot" style={{ background: a.color }} />
                  <span className="mg-agentrow-name">{a.name}</span>
                  <button className="mg-ico" onClick={() => {
                    const agents = team.agents.filter((x: any) => x.id !== a.id)
                    const next = { ...team, agents }
                    store.set({ team: next, dirty: true })
                    api.saveConfig(next).then(() => store.set({ dirty: false }))
                  }}>✕</button>
                </div>
              ))}
            </div>
            <Diagram team={team} />
            <div className="mg-section">
              <div className="mg-label">协作方式</div>
              {['pipeline', 'parallel', 'orchestrator', 'debate', 'custom'].map(t => (
                <button key={t} className={'mg-type' + (team.topology.type === t ? ' mg-type-on' : '')} onClick={() => store.set({ dirty: true, team: { ...team, topology: { ...team.topology, type: t } } })}>{t}</button>
              ))}
              <button className="mg-save" onClick={() => api.saveConfig(store.get().team).then(() => store.set({ dirty: false }))}>保存配置</button>
            </div>
          </div>
          <div className="mg-main">
            <div className="mg-grid">
              {team.agents.map((a: any) => <AgentWindow key={a.id} store={store} agent={a} runAgent={run?.agents?.[a.id]} />)}
            </div>
            <div className="mg-runbar-wrap">
              {run?.finalOutput ? <div className="mg-final"><div className="mg-label">最终结果</div><div className="mg-final-body">{run.finalOutput}</div></div> : null}
              {run?.error ? <div className="mg-final mg-final-err">{run.error}</div> : null}
              <div className="mg-runbar">
                <textarea className="mg-task" placeholder="输入任务，交给团队协作完成…" value={task} disabled={!!s.running} onChange={e => setTask(e.target.value)} />
                {s.running
                  ? <button className="mg-cancel" onClick={() => { api.cancelRun(s.runId).catch(() => {}); store.set({ running: false }) }}>■ 取消</button>
                  : <button className="mg-run" disabled={!task.trim()} onClick={() => {
                      if (!s.sessionId || !task.trim()) return
                      store.set({ running: true, run: null })
                      api.runTeam({ task, sessionId: s.sessionId }).then((r: any) => r?.runId ? store.set({ runId: r.runId }) : store.set({ running: false })).catch(() => store.set({ running: false }))
                    }}>▶ 运行</button>}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export const name = 'multiagent-client'
export const inject = ['slots', 'remote', 'timer']

export async function apply(ctx: Context) {
  // 挂载 Remote（typert 生成）；之后 ctx.remote.multiagent.* 可调用宿主方法
  await ctx.remote.$mount(multiagentRemote)

  // 注入样式（真实客户端包可直接用 document，等价于动态版的 styles.insert）
  const styleEl = document.createElement('style')
  styleEl.dataset.plugin = '@deepseek-ai/dsh-multiagent'
  styleEl.textContent = CSS
  document.head.appendChild(styleEl)
  ctx.effect(() => () => styleEl.remove())

  const store = createStore({ open: false, sessionId: null, team: null, dirty: false, running: false, runId: null, run: null, fontSizes: {} })
  const api = {
    getConfig: () => (ctx as any).remote.multiagent.getConfig(),
    saveConfig: (team: any) => (ctx as any).remote.multiagent.saveConfig({ team }),
    runTeam: (req: any) => (ctx as any).remote.multiagent.runTeam(req),
    getRunState: (runId: string) => (ctx as any).remote.multiagent.getRunState({ runId }),
    cancelRun: (runId: string) => (ctx as any).remote.multiagent.cancelRun({ runId }),
  }

  // 轮询运行状态 / 配置
  ctx.interval(async () => {
    const s = store.get()
    if (!s.open) return
    if (s.running && s.runId) {
      const r = await api.getRunState(s.runId).catch(() => null)
      if (r) store.set({ run: r, running: r.status === 'running' })
    }
    if (!s.dirty) {
      const c = await api.getConfig().catch(() => null)
      if (c?.team) store.set({ team: c.team })
    }
  }, 700)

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
.mg-close{border:none;background:transparent;color:var(--mg-muted);font-size:16px;cursor:pointer}
.mg-body{flex:1;display:flex;min-height:0}
.mg-rail{width:300px;border-right:1px solid var(--mg-line);overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:12px}
.mg-main{flex:1;display:flex;flex-direction:column;min-width:0}
.mg-grid{flex:1;overflow-y:auto;padding:14px;display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px;align-content:start}
.mg-window{display:flex;flex-direction:column;border:1px solid var(--mg-line);border-radius:12px;background:var(--mg-card);overflow:hidden;min-height:180px}
.mg-window-head{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--mg-line)}
.mg-dot{width:10px;height:10px;border-radius:50%;display:inline-block}
.mg-window-name{font-weight:600;font-size:13px}.mg-badge{margin-left:auto;font-size:10px}
.mg-window-body{flex:1;overflow-y:auto;padding:10px;white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,Menlo,Consolas,monospace;line-height:1.55}
.mg-window-foot{display:flex;align-items:center;gap:6px;padding:6px 10px;border-top:1px solid var(--mg-line);font-size:11px;color:var(--mg-muted)}
.mg-fbtn{border:1px solid var(--mg-line);background:transparent;color:inherit;border-radius:6px;width:22px;height:20px;cursor:pointer}
.mg-fsize{min-width:34px;text-align:center}.mg-model{margin-left:auto;opacity:.8}
.mg-runbar-wrap{padding:10px 14px;border-top:1px solid var(--mg-line);display:flex;flex-direction:column;gap:8px}
.mg-runbar{display:flex;gap:10px;align-items:flex-end}
.mg-task{flex:1;min-height:52px;resize:vertical;border:1px solid var(--mg-line);border-radius:10px;background:var(--mg-card);color:var(--mg-fg);padding:10px;font-family:inherit;font-size:13px}
.mg-run,.mg-cancel,.mg-save{border:none;border-radius:10px;padding:9px 16px;font-size:13px;font-weight:600;cursor:pointer}
.mg-run{background:#6366f1;color:#fff}.mg-run:disabled{opacity:.4}
.mg-cancel{background:#ef4444;color:#fff}
.mg-save{background:rgba(16,185,129,.15);color:#10b981;border:1px solid rgba(16,185,129,.4)}
.mg-final{border:1px solid var(--mg-line);border-radius:10px;padding:10px;background:var(--mg-card)}
.mg-final-err{border-color:#ef4444;color:#ef4444}
.mg-final-body{white-space:pre-wrap;word-break:break-word;font-size:12.5px;max-height:180px;overflow-y:auto;font-family:ui-monospace,Menlo,Consolas,monospace}
.mg-label{font-size:11px;font-weight:650;text-transform:uppercase;letter-spacing:.06em;color:var(--mg-muted);margin-bottom:6px}
.mg-section{display:flex;flex-direction:column;gap:6px}
.mg-input{width:100%;border:1px solid var(--mg-line);border-radius:8px;background:var(--mg-card);color:var(--mg-fg);padding:7px 9px;font-size:12.5px;box-sizing:border-box}
.mg-agentrow{display:flex;align-items:center;gap:7px;padding:6px 8px;border:1px solid var(--mg-line);border-radius:8px;background:var(--mg-card);font-size:12.5px}
.mg-agentrow-name{font-weight:600}.mg-ico{border:none;background:transparent;color:var(--mg-muted);cursor:pointer;margin-left:auto}
.mg-type{border:1px solid var(--mg-line);background:var(--mg-card);color:inherit;border-radius:8px;padding:5px 10px;font-size:12px;cursor:pointer}
.mg-type-on{background:#6366f1;color:#fff;border-color:#6366f1}
.mg-diagram{display:flex;flex-direction:column;gap:6px;padding:8px;border:1px dashed var(--mg-line);border-radius:10px}
.mg-diagram-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.mg-diagram-node{display:inline-flex;align-items:center;gap:4px}
.mg-chip{display:inline-flex;align-items:center;gap:5px;border:1px solid;border-radius:999px;padding:3px 9px;font-size:11.5px;background:var(--mg-card)}
.mg-arrow{color:var(--mg-muted);font-size:13px}.mg-muted{color:var(--mg-muted);font-size:11px}
`
