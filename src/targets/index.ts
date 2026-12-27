// The five kinds of app, by name: what the config's code_target and the page's kind switch choose from.
import reactTarget from './react.ts'
import alpineTarget from './alpine.ts'
import hotwireTarget from './hotwire.ts'
import preactTarget from './preact.ts'
import plainTarget from './plain.ts'

// (by any name: one that is not a kind finds nothing, and the callers check a name before they use its kind)
export type AppKind = typeof reactTarget | typeof alpineTarget | typeof hotwireTarget | typeof preactTarget | typeof plainTarget
export const TARGETS: Record<string, AppKind> = { react: reactTarget, alpine: alpineTarget, hotwire: hotwireTarget, preact: preactTarget, plain: plainTarget }
