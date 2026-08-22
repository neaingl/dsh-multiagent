/** Shared wire types for the multi-agent workbench (@Remote boundary). */

export type AgentDef = {
  id: string; name: string; role: string; color: string
  model?: string; maxTokens?: number
  tools?: { mode: 'allow' | 'deny' | 'none'; list: string[] }
}

export type Topology = {
  type: 'pipeline' | 'parallel' | 'orchestrator' | 'debate' | 'custom'
  order?: string[]; workers?: string[]; orchestrator?: string; merge?: string
  participants?: string[]; rounds?: number; judge?: string; stages?: string[][]
}

export type Team = { name: string; agents: AgentDef[]; topology: Topology }

export type RunAgentState = {
  id: string; name: string; status: string; output: string
  stopReason?: string; error?: string
}

export type RunState = {
  id: string; status: string; task: string
  agents: Record<string, RunAgentState>
  finalOutput: string; error: string | null; startedAt: number
}
