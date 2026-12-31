/** One agent of a workflow run, keyed by its agentId. */
export type TrackedAgent = {
  /** The workflow phase it runs in (`workflowPhase` of its meta file). */
  phase?: string
  /** What the script called it, when known. */
  label?: string
  isDone: boolean
  /** When the mod saw it end, ms since the epoch. */
  doneAt?: number
}

/** A workflow run in progress, keyed by its runId. */
export type TrackedWorkflow = {
  runId: string
  /** The background task id the Workflow tool answered, which its end notification names. */
  taskId?: string
  name: string
  /** Phase titles from the script's `meta.phases`, in order. */
  phases: string[]
  /** Where the run writes its agents' transcripts and meta files. */
  transcriptDir?: string
  startedAt: number
  /** False when the mod found the run already going: `startedAt` is then when it saw it. */
  isExactStart: boolean
  /** How long the earlier runs of this workflow took (ms), when it ran before. */
  usualMs?: number
  /** The highest share done the band has shown, so the bar never goes back. */
  peak?: number
  agents: Record<string, TrackedAgent>
}

/** A shell command running in the background. */
export type TrackedShell = {
  id: string
  command: string
  startedAt: number
  isExactStart: boolean
  /** How long it should take: from the command itself (a sleep) or from its earlier runs. */
  expectedMs?: number
  expectedFrom?: 'command' | 'history'
  /** The file Claude Code writes its output to, its size as last seen and since when it has not grown. */
  outputFile?: string
  size?: number
  grewAt?: number
  progress?: ShellProgress
  /** Claude waits for its end: `id` is then the call's, and no task to stop. */
  isWaited?: boolean
}

/** How far a command said it is, and from where its pace is counted. */
export type ShellProgress = {
  fraction: number
  count?: string
  at: number
  /** The end the program itself foresees. */
  endsAt?: number
  first: { at: number; fraction: number }
}

/** Any other background task the session lists (a monitor, a remote agent). */
export type TrackedOther = { id: string; type: string; description: string; startedAt: number }

/** A piece of work that just ended: green with a ✓ for a moment, or red when it failed. */
export type FinishedPill = {
  key: string
  name: string
  start: number
  at: number
  /** It failed: red with a ✗, for longer. */
  isFailed?: boolean
  exitCode?: number
}

/** A task the session stopped listing, kept until the notification of its end. */
export type GoneTask = { at: number; shell?: TrackedShell; workflow?: TrackedWorkflow }

export type Work = {
  workflows: TrackedWorkflow[]
  shells: TrackedShell[]
  others: TrackedOther[]
  finished?: FinishedPill[]
  gone?: GoneTask[]
}

/** A running agent outside any workflow, as the last tick read it. */
export type LiveAgent = {
  id: string
  description: string
  label: string
  startTime: number
  /** False when the session gave no start: `startTime` is then when the mod saw it. */
  isExactStart?: boolean
  tokenCount: number
  tokenSamples: number[]
  model?: string
  /** What Claude Code counts for its requests, in dollars at API prices. */
  usd?: number
  /** Since when its words and tokens have been the same. */
  newsAt?: number
}

/** One item of the task list Claude, or an agent, keeps for itself. */
export type PlanItem = { id: string; name: string; status: 'pending' | 'in_progress' | 'completed' }

/** A task list as its tools last left it: `owner` is an agent's id, or empty for the main conversation. */
export type Plan = { owner: string; startedAt: number; items: PlanItem[] }

/** When a native notification comes: when work fails, also when long work ends well, never. */
export type NotifyMode = 'on' | 'all' | 'off'

/** What changes every second: the clock the pills draw by, and the running agents. */
export type Live = { now: number; agents: LiveAgent[]; workflowUsd?: Record<string, number> }

/** Where the row of pills sits: above the message box (the band) or under it (the hint line). */
export type Place = 'above' | 'below' | 'right'

/** One window of the plan's limits; `resetsAt` in ms since the epoch. */
export type LimitWindow = { kind: 'five_hour' | 'seven_day'; percentUsed: number; resetsAt?: number }

/** The limits as last read, and the last half hour of readings: the 5-hour one's in `samples`, the weekly one's in `week`. */
export type Limits = {
  windows: LimitWindow[]
  samples: Array<{ at: number; used: number }>
  week?: Array<{ at: number; used: number }>
  /** Set while they are those of an earlier session: when they were read. */
  readAt?: number
}

/** When the limits' pills show. */
export type LimitsMode = 'on' | 'off' | 'auto'

declare module 'claude-code' {
  interface PluginState {
    'background-pills': {
      work: Shaped<Work>
      live: Live
      place: Place
      limits: Limits
      limitsMode: LimitsMode
      /** Whether the commands Claude waits for have a pill too. */
      waited: boolean
      plans: Plan[]
      /** Whether Claude is at work: its own task list shows only then. */
      isTurn: boolean
      /** How full the context window is, in percent. */
      context: number
      notifyMode: NotifyMode
      /** The pill whose Stop was pressed once, waiting for the second press. */
      asking: { key: string; at: number }
    }
  }
}
