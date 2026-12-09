// Cross-section state for the host panel's nested menu (issue #7): reactive
// fields are exposed through getters, so reads in section templates stay
// tracked; op-runner helpers (wrap/fail/done) arrive as stable function
// props. Sections declare their own data props; anything that must stay
// consistent while any section runs an op lives in HostPanel.
export interface HostCtx {
  busy: boolean
  error: string | null
  notice: string | null
  minutes: number
  activeLimits: { soft: number; hard: number }
  teamLabel: (teamId: string) => string
  taskTitle: (taskId: string) => string
}

export interface HostOps {
  wrap: (fn: () => Promise<void>) => () => Promise<void>
  fail: (msg: string) => void
  done: (msg: string) => void
}
