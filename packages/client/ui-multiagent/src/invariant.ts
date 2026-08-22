const PACKAGE_NAME = '@deepseek-ai/dsh-client-ui-multiagent'

export const name = 'client-ui-multiagent-invariant'
export const inject = ['invariants']

// No runtime invariant: this presentation package has no independent lifecycle stream.
const install = () => {}

export const apply = (ctx: any) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
