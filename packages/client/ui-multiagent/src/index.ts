/** Node-half entry for the multi-agent UI package; the browser half lives in src/client/. */
import type { Context } from '@deepseek-ai/cordis'

export function apply(_ctx: Context): void {
  // The node half contributes nothing at runtime; the browser half registers the slots.
}
