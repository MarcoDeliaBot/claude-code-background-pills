// background-pills: one row of pills by the message box, one pill for each
// piece of background work of this session, shown only while it runs:
// - the pill fills with colour as the work moves toward its end (a workflow's
//   phases and agents, a command whose length is known), with the percent and
//   the time left; work with no known end shows a pulsing dot and its time;
// - pointing at a pill shows its detail on the same row (phase and agents,
//   what an agent is doing and its tokens, where a command's length comes from);
// - work that ends well turns green with a ✓ for two seconds, then goes; work
//   that fails turns red with a ✗ for thirty;
// - the plan's limits (5 hours, week) have a pill each: while work runs, and
//   from 80% used on at any time (`/pills limits on | off | auto`);
// - its words are in the person's language, one of those in lang.ts (`/pills lang`);
// - pills that do not fit the row are counted in a last «+N».
// The row sits above the message box (the band) or under it, as the person
// picks with `/pills above` or `/pills below`; the pick is kept across
// sessions. `/pills right` draws small outlined pills in the free space beside
// it. Under it, while the band is collapsed and where the right has no room, the
// status line writes the pills as text with small bars. All of it goes when nothing runs.
//
// Sources, all of this session:
// - Workflow tool calls (name and phases from the script's meta, run and task ids);
// - agent.spawn of a workflow's agents, turn.complete of each (done);
//   the phase from the agent's meta file the run writes in its transcript folder;
// - Bash / PowerShell calls answered with a backgroundTaskId, and those Claude waits for
//   (Code Mode's among them) once they last 4 seconds (`/pills commands on | off`);
// - task notifications (prompt.submit, origin task-notification) for each end;
// - classic.Stop's background_tasks, the session's own list of what is in flight;
// - the output file Claude Code names for each background command, for its percent;
// - $.agent.list() for every other running agent, read every second;
// - TodoWrite / TaskCreate / TaskUpdate calls for Claude's and the agents' own task lists;
// - $.session.usage() and session.measure for the limits: no network of its own.
// How long finished commands and workflows took is kept across sessions in
// $.store under a fingerprint of the command, never its words, so the next run
// of the same one gets a countdown.

import { atom, read, update } from 'claude-code'
import type { AgentInfo, EngineInterface, Register } from 'claude-code'

export { sleepMs } from './wait'

import { sha256 } from './hash'
import { ALERT_AT, NO_LIMITS, WARN_AT, firstToRunOut, liveWindows, rememberedLimits, runsOutAt, takeLimits, until, weekRunsOutAt } from './limits'
import { LANGUAGES, languageOf, say, speak } from './lang'
import type { Language } from './lang'
import { cells, characters, clip, isWide, printable } from './text'
import { endOf, readProgress } from './progress'
import { sleepMs } from './wait'
import type {
  FinishedPill,
  GoneTask,
  Limits,
  LimitsMode,
  NotifyMode,
  Place,
  Plan,
  PlanItem,
  ShellProgress,
  Work,
  Live,
  LiveAgent,
  TrackedAgent,
  TrackedOther,
  TrackedShell,
  TrackedWorkflow,
} from '../types'

const EMPTY: Work = { workflows: [], shells: [], others: [], finished: [] }
const NO_LIVE: Live = { now: 0, agents: [] }

const work = atom({ plugin: 'background-pills', key: 'work' } as const, EMPTY, { shape: 'v1' })
const live = atom({ plugin: 'background-pills', key: 'live' } as const, NO_LIVE)
const place = atom({ plugin: 'background-pills', key: 'place' } as const, 'above' as Place)

const limits = atom({ plugin: 'background-pills', key: 'limits' } as const, NO_LIMITS)
const asking = atom({ plugin: 'background-pills', key: 'asking' } as const, { key: '', at: 0 })
const waited = atom({ plugin: 'background-pills', key: 'waited' } as const, true)
const plans = atom({ plugin: 'background-pills', key: 'plans' } as const, [] as Plan[])
const isTurn = atom({ plugin: 'background-pills', key: 'isTurn' } as const, false)
const context = atom({ plugin: 'background-pills', key: 'context' } as const, 0)
const notifyMode = atom({ plugin: 'background-pills', key: 'notifyMode' } as const, 'on' as NotifyMode)
const limitsMode = atom({ plugin: 'background-pills', key: 'limitsMode' } as const, 'auto' as LimitsMode)

const TICK_MS = 1000
/** A workflow whose task id is still unknown is kept this long without the session listing it. */
const UNCONFIRMED_MS = 120_000
/** How long a finished pill stays green. */
const DONE_MS = 2000
/** How long a failed one stays red. */
const FAILED_MS = 30_000
/** How long a task the session no longer lists is kept, for the notification of its end. */
const GONE_MS = 300_000
/** The longest name a pill shows, in terminal cells. */
const NAME_MAX = 24

const HISTORY_KEY = 'durations'
const PLACE_KEY = 'position'
const LIMITS_KEY = 'limits'
const LANGUAGE_KEY = 'language'
const WAITED_KEY = 'commands'
const NOTIFY_KEY = 'notify'
/** Work that ended well is worth a notification from this long on. */
const LONG_MS = 60_000
const READING_KEY = 'reading'
/** The status line waits this long for the row before it speaks. */
const STATUS_GRACE_MS = 2500
const HISTORY_RUNS = 5
const HISTORY_KEYS = 80

/** Output up to this long is read whole; of a longer one, the start and the end. */
const WHOLE_BYTES = 128 * 1024
const HEAD_BYTES = 16 * 1024
const TAIL_BYTES = 64 * 1024
/** A command that was counting and stops, or an agent with no news: said after this long. */
const STILL_MS = 120_000
const AGENT_STILL_MS = 300_000
/** A command Claude waits for has no pill before this: most end sooner. */
const WAITED_MS = 4000
/** How long the first press of Stop waits for the second. */
const SURE_MS = 5000

const FRAMES = ['◐', '◓', '◑', '◒']
const ORANGE = '#d97757'
const AMBER = '#e08a00'
const RED = '#d13c32'
const GREY = '#8a8880'

type Dollar = EngineInterface
type ListedTask = {
  id: string
  type: string
  description: string
  command?: string
  name?: string
}
type History = Record<string, number[]>

// ---------------------------------------------------------------- parsing

/** Index just past the `]` that closes the `[` at `open`, skipping quoted text. */
function closingBracket(text: string, open: number): number {
  let depth = 0
  let quote = ''

  for (let i = open; i < text.length; i++) {
    const c = text[i]

    if (quote !== '') {
      if (c === '\\') i++
      else if (c === quote) quote = ''
      continue
    }

    if (c === '"' || c === "'" || c === '`') quote = c
    else if (c === '[') depth++
    else if (c === ']' && --depth === 0) return i + 1
  }

  return text.length
}

/** Name and phase titles from a workflow script's `export const meta = { ... }`. */
export function parseMeta(script: string): { name?: string; phases: string[] } {
  const at = script.search(/export\s+const\s+meta\s*=/)

  if (at < 0) return { phases: [] }

  const block = script.slice(at, at + 12_000)
  const name = /\bname\s*:\s*(['"`])((?:(?!\1)[^\\]|\\.)+)\1/.exec(block)?.[2]
  const phases: string[] = []
  const phasesAt = block.search(/\bphases\s*:\s*\[/)

  if (phasesAt >= 0) {
    const open = block.indexOf('[', phasesAt)
    const list = block.slice(open, closingBracket(block, open))

    for (const m of list.matchAll(/\btitle\s*:\s*(['"`])((?:(?!\1)[^\\]|\\.)+)\1/g)) {
      if (m[2] !== undefined) phases.push(m[2])
    }
  }

  return name === undefined ? { phases } : { name, phases }
}

export type EndedTask = { id: string; status: string; exitCode?: number }

/** The tasks a task notification reports as ended, each with its status. */
export function endedTasks(text: string): EndedTask[] {
  const out: EndedTask[] = []

  for (const block of text.split('<task-notification>')) {
    const id = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(block)?.[1]

    if (id === undefined) continue

    const status = /<status>\s*([^<\s]+)\s*<\/status>/.exec(block)?.[1] ?? ''
    // The last one: the command's own words, quoted before it, may say «exit code» too.
    const code = [...(/<summary>([\s\S]*?)<\/summary>/.exec(block)?.[1] ?? '').matchAll(/exit code (-?\d+)/gi)].pop()?.[1]

    out.push(code === undefined ? { id, status } : { id, status, exitCode: Number(code) })
  }

  return out
}

// ---------------------------------------------------------------- durations kept across sessions

/** The name a duration is kept under: a fingerprint of the whole text, not its words. */
export function historyKey(kind: 'cmd' | 'wf', text: string): string {
  return `${kind}#${sha256(text.replace(/\s+/g, ' ').trim())}`
}

/** The history without the entries of 0.6.0 and before, which held commands as written. */
export function onlyFingerprints(h: History): History {
  return Object.fromEntries(Object.entries(h).filter(([key]) => /^(?:cmd|wf)#[0-9a-f]{64}$/.test(key)))
}

/** The middle of the earlier runs' durations, or undefined when it never ran. */
export function usual(h: History, key: string): number | undefined {
  const runs = h[key]

  if (!Array.isArray(runs) || runs.length === 0) return undefined

  const sorted = [...runs].sort((a, b) => a - b)

  return sorted[Math.floor(sorted.length / 2)]
}

export function remember(h: History, key: string, ms: number): History {
  const next: History = {}
  const others = Object.keys(h).filter(k => k !== key)

  for (const k of others.slice(-(HISTORY_KEYS - 1))) {
    const runs = h[k]

    if (Array.isArray(runs)) next[k] = runs
  }

  next[key] = [...(h[key] ?? []), Math.round(ms)].slice(-HISTORY_RUNS)

  return next
}

// ---------------------------------------------------------------- figures

/** `m:ss`, or `h:mm:ss` past the hour. */
export function clock(ms: number, round: (x: number) => number = Math.floor): string {
  const s = Math.max(0, round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')

  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

/** Time running; `≥` in front when the mod found the work already going. */
function since(isExact: boolean, ms: number): string {
  return `${isExact ? '' : '≥ '}${clock(ms)}`
}

function tokens(n: number): string {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`

  return `${(n / 1_000_000).toFixed(1)}M`
}

/** The phase an agent said it runs in; an empty one counts as unknown. */
function phaseOf(a: TrackedAgent): string | undefined {
  return a.phase === undefined || a.phase.trim() === '' ? undefined : a.phase
}

/** The phase the run has reached: the furthest one any of its agents runs or ran in. */
function currentPhase(w: TrackedWorkflow): string | undefined {
  const seen = Object.values(w.agents)
    .map(phaseOf)
    .filter((p): p is string => p !== undefined)

  if (seen.length === 0) return undefined

  const ranked = seen.filter(p => w.phases.includes(p))

  if (ranked.length === 0) return seen[seen.length - 1]

  return ranked.reduce((a, b) => (w.phases.indexOf(b) > w.phases.indexOf(a) ? b : a))
}

export type WorkflowProgress = {
  /** Share done, 0..0.99, from the phases passed and the current phase's agents; none without phases. */
  fraction?: number
  /** Index of the current phase among the script's, -1 when unknown. */
  phaseIndex: number
  done: number
  started: number
  /** When the share last moved: the last agent's end, or the start. */
  changedAt: number
}

export function workflowProgress(w: TrackedWorkflow): WorkflowProgress {
  const agents = Object.values(w.agents)
  const done = agents.filter(a => a.isDone).length
  const started = agents.length
  const changedAt = Math.max(w.startedAt, ...agents.map(a => a.doneAt ?? 0))
  const phase = currentPhase(w)
  const phaseIndex = phase === undefined ? -1 : w.phases.indexOf(phase)
  const n = w.phases.length

  if (n === 0) return { phaseIndex, done, started, changedAt }

  const index = Math.max(0, phaseIndex)
  const isAnyPlaced = agents.some(a => w.phases.includes(phaseOf(a) ?? ''))
  const here = isAnyPlaced ? agents.filter(a => a.phase === w.phases[index]) : agents
  const share = here.length === 0 ? 0 : here.filter(a => a.isDone).length / here.length

  return { fraction: Math.min(0.99, (index + share) / n), phaseIndex, done, started, changedAt }
}

/** Time left to a workflow's end (negative: past its usual length), or undefined when no estimate holds. */
function workflowLeft(w: TrackedWorkflow, p: WorkflowProgress, now: number): number | undefined {
  if (!w.isExactStart) return undefined
  if (w.usualMs !== undefined) return w.usualMs - (now - w.startedAt)
  if (p.fraction === undefined) return undefined

  const before = p.changedAt - w.startedAt

  if (p.fraction < 0.1 || before < 15_000) return undefined

  const left = p.changedAt + (before * (1 - p.fraction)) / p.fraction - now

  return left > 0 ? left : undefined
}

// ---------------------------------------------------------------- pills

export type Pill = {
  key: string
  kind: 'workflow' | 'command' | 'agent' | 'plan' | 'other' | 'done' | 'failed' | 'limit'
  /** When the work started: pills keep that order, so they never jump. */
  start: number
  name: string
  /** 0..1, how far the fill goes; absent while the end is unknown. */
  fraction?: number
  percent?: string
  /** The time left (`~6:12` estimated, `0:16` exact), over (`+0:40`), or the time running. */
  time: string
  isCountdown: boolean
  /** What pointing at the pill shows. */
  detail: string
  isDone?: boolean
  isFailed?: boolean
  /** Time left as a number, when there is a countdown. */
  leftMs?: number
  /** What `TaskStop` ends it by, when it can be stopped. */
  taskId?: string
  /** How near a limit is: quiet, from 80%, from 95%; `warn` for work that stands still too. */
  tone?: 'calm' | 'warn' | 'alert'
}

function workflowPill(w: TrackedWorkflow, now: number, usd?: number): Pill {
  const p = workflowProgress(w)
  const fraction = p.fraction === undefined ? undefined : Math.max(p.fraction, w.peak ?? 0)
  const spent = now - w.startedAt
  const phase = currentPhase(w)
  const n = w.phases.length
  const detail: string[] = []

  if (p.phaseIndex >= 0) detail.push(say('phaseOf', { n: p.phaseIndex + 1, total: n, name: w.phases[p.phaseIndex] ?? '' }))
  else if (phase !== undefined) detail.push(say('phase', { name: phase }))
  else if (n > 0) detail.push(say('phases', { n }))

  detail.push(p.started === 0 ? say('starting') : say('agents', { n: p.done, total: p.started }))
  detail.push(say('running', { time: since(w.isExactStart, spent) }))

  const left = workflowLeft(w, p, now)
  let time = since(w.isExactStart, spent)
  let isCountdown = false

  if (left !== undefined && left > 0) {
    time = `~${clock(left, Math.ceil)}`
    isCountdown = true
  } else if (left !== undefined) {
    time = `+${clock(-left)}`
    detail.push(say('over'))
  }

  if (usd !== undefined && usd > 0) detail.push(say('cost', { usd: dollars(usd) }))

  return {
    key: `w-${w.runId}`,
    kind: 'workflow',
    start: w.startedAt,
    name: clip(w.name, NAME_MAX),
    ...(fraction === undefined ? {} : { fraction, percent: `${Math.floor(fraction * 100)}%` }),
    time,
    isCountdown,
    ...(isCountdown && left !== undefined ? { leftMs: left } : {}),
    ...(w.taskId === undefined ? {} : { taskId: w.taskId }),
    detail: detail.join(' · '),
  }
}

/** `0.43`, `12.10`; less than a cent is `0.01`, never nothing. */
function dollars(usd: number): string {
  return Math.max(0.01, usd).toFixed(2)
}

/** `claude-haiku-5-5-20261001` as people say it: `haiku 5.5`. */
export function modelName(id: string): string {
  const m = /^(?:.*[./])?claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?![\d])/.exec(id)

  return m === null ? id : `${m[1]} ${m[2]}${m[3] === undefined ? '' : `.${m[3]}`}`
}

/** The time left by what the command prints: its own forecast, else its pace so far. */
function leftByOutput(p: ShellProgress, now: number): number | undefined {
  if (p.fraction >= 1) return undefined
  if (p.endsAt !== undefined) return p.endsAt - now

  const span = p.at - p.first.at
  const moved = p.fraction - p.first.fraction

  if (span < 5000 || moved < 0.03) return undefined

  return p.at + ((1 - p.fraction) * span) / moved - now
}

/** A command that says how far it is: its own percent, before any guess. */
function countingPill(s: TrackedShell, p: ShellProgress, pill: Pill, now: number): Pill {
  const fraction = Math.min(0.99, p.fraction)
  const quiet = now - Math.max(p.at, s.grewAt ?? 0)
  const isStill = quiet >= STILL_MS && p.fraction < 1
  const known = leftByOutput(p, now)
  const usualLeft = s.expectedMs === undefined || !s.isExactStart ? undefined : s.expectedMs - (now - s.startedAt)
  const left = isStill ? undefined : (known ?? usualLeft)
  const detail = [
    clip(commandName(s.command), 80),
    ...(p.count === undefined ? [] : [p.count]),
    say('read'),
    ...(isStill ? [say('still', { time: clock(quiet) })] : []),
    say('running', { time: since(s.isExactStart, now - s.startedAt) }),
  ]

  return {
    ...pill,
    fraction,
    percent: `${Math.floor(fraction * 100)}%`,
    detail: detail.join(' · '),
    ...(left !== undefined && left > 0 ? { time: `~${clock(left, Math.ceil)}`, isCountdown: true, leftMs: left } : {}),
    ...(isStill ? { time: `⚠ ${clock(quiet)}`, tone: 'warn' as const } : {}),
  }
}

/** The command without the change of folder in front, which says nothing of what it does. */
export function commandName(command: string): string {
  const rest = command.replace(/^\s*(?:cd|Set-Location|pushd)\s+(?:\/d\s+)?(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;|\r?\n)\s*/i, '')

  return rest.trim() === '' ? command : rest
}

/** Whether a command has a pill yet. */
function isShown(s: TrackedShell, now: number): boolean {
  return s.isWaited !== true || now - s.startedAt >= WAITED_MS
}

function shellPill(s: TrackedShell, now: number): Pill {
  const spent = now - s.startedAt
  const expected = s.expectedMs !== undefined && s.expectedMs > 0 ? s.expectedMs : undefined
  const how =
    s.expectedFrom === 'command'
      ? say('stated')
      : s.expectedFrom === 'history' && expected !== undefined
        ? say('usually', { time: clock(expected) })
        : say('unknown')
  const pill: Pill = {
    key: `c-${s.id}`,
    kind: 'command',
    start: s.startedAt,
    name: clip(commandName(s.command), NAME_MAX),
    time: since(s.isExactStart, spent),
    isCountdown: false,
    ...(s.isWaited === true ? {} : { taskId: s.id }),
    detail: `${clip(commandName(s.command), 80)} · ${how} · ${say('running', { time: since(s.isExactStart, spent) })}`,
  }

  if (s.progress !== undefined) return countingPill(s, s.progress, pill, now)

  if (expected === undefined || !s.isExactStart) return pill

  const left = expected - spent

  if (left <= 0) {
    // Well over its usual time and silent: worth a look. One that never ran before may just be quiet.
    const quiet = now - (s.grewAt ?? s.startedAt)
    const isStill = s.expectedFrom === 'history' && spent > expected * 1.5 && quiet >= STILL_MS

    return {
      ...pill,
      time: isStill ? `⚠ +${clock(-left)}` : `+${clock(-left)}`,
      ...(isStill ? { tone: 'warn' as const } : {}),
      detail: `${pill.detail} · ${say('over')}${isStill ? ` · ${say('still', { time: clock(quiet) })}` : ''}`,
    }
  }

  const fraction = Math.min(0.99, spent / expected)

  return {
    ...pill,
    fraction,
    percent: `${Math.floor(fraction * 100)}%`,
    time: `${s.expectedFrom === 'history' ? '~' : ''}${clock(left, Math.ceil)}`,
    isCountdown: true,
    leftMs: left,
  }
}

/** Where a task list is: the share done, and the item at hand. */
export function planStep(plan: Plan | undefined): { fraction: number; done: number; total: number; name: string } | undefined {
  const items = plan?.items ?? []

  // One item is no plan.
  if (items.length < 2) return undefined

  const done = items.filter(x => x.status === 'completed').length
  const now = items.find(x => x.status === 'in_progress') ?? items.find(x => x.status === 'pending') ?? items[items.length - 1]

  return { fraction: done / items.length, done, total: items.length, name: now?.name ?? '' }
}

/** A task list after one call of the tools that keep it. */
export function takePlan(all: readonly Plan[], owner: string, tool: string, input: unknown, result: unknown, now: number): Plan[] {
  const e = input as { todos?: unknown; subject?: unknown; activeForm?: unknown; taskId?: unknown; status?: unknown }
  const isStatus = (x: unknown): x is PlanItem['status'] => x === 'pending' || x === 'in_progress' || x === 'completed'
  const put = (items: PlanItem[]): Plan[] => {
    const was = all.find(p => p.owner === owner)
    const rest = all.filter(p => p.owner !== owner)

    return items.length === 0 ? rest : [...rest, { owner, startedAt: was?.startedAt ?? now, items }]
  }

  if (tool === 'TodoWrite') {
    const todos = Array.isArray(e.todos) ? (e.todos as Array<{ content?: unknown; status?: unknown } | null>) : []

    return put(
      todos.flatMap((x, i) =>
        typeof x?.content === 'string' && isStatus(x.status) ? [{ id: String(i), name: x.content, status: x.status }] : [],
      ),
    )
  }

  if (tool === 'TaskCreate') {
    const id = (result as { task?: { id?: unknown } } | undefined)?.task?.id

    if (id === undefined || typeof e.subject !== 'string') return [...all]

    const had = all.find(p => p.owner === owner)?.items ?? []
    // The list before was all done: this one starts another.
    const kept = had.every(x => x.status === 'completed') ? [] : had

    return put([...kept.filter(x => x.id !== String(id)), { id: String(id), name: e.subject, status: 'pending' }])
  }

  // An update names its task wherever it was made.
  return all
    .map(p => ({
      ...p,
      items: p.items.flatMap(x => {
        if (x.id !== String(e.taskId)) return [x]
        if (e.status === 'deleted') return []

        return [
          {
            ...x,
            ...(typeof e.subject === 'string' ? { name: e.subject } : {}),
            ...(isStatus(e.status) ? { status: e.status } : {}),
          },
        ]
      }),
    }))
    .filter(p => p.items.length > 0)
}

/** Claude's own task list: how much of it is done, and what is at hand. */
function planPill(plan: Plan | undefined): Pill | undefined {
  const step = planStep(plan)

  if (plan === undefined || step === undefined || step.done === step.total) return undefined

  return {
    key: 'plan',
    kind: 'plan',
    start: plan.startedAt,
    name: clip(step.name, NAME_MAX),
    fraction: step.fraction,
    percent: `${Math.floor(step.fraction * 100)}%`,
    time: `${step.done}/${step.total}`,
    isCountdown: false,
    detail: say('phaseOf', { n: Math.min(step.done + 1, step.total), total: step.total, name: clip(step.name, 100) }),
  }
}

function agentPill(a: LiveAgent, now: number, plan?: Plan): Pill {
  const step = planStep(plan)
  const lines = a.label.split('\n').map(x => x.trim()).filter(x => x !== '')
  const latest = lines[lines.length - 1]
  const doing = latest !== undefined && latest !== a.description ? clip(latest, 100) : undefined
  const quiet = a.newsAt === undefined ? 0 : now - a.newsAt
  const isStill = quiet >= AGENT_STILL_MS

  return {
    key: `a-${a.id}`,
    kind: 'agent',
    start: a.startTime,
    name: clip(a.description, NAME_MAX),
    time: isStill ? `⚠ ${clock(quiet)}` : since(a.isExactStart !== false, now - a.startTime),
    isCountdown: false,
    taskId: a.id,
    ...(isStill ? { tone: 'warn' as const } : {}),
    // The share of its own task list, when it keeps one.
    ...(step === undefined ? {} : { fraction: Math.min(0.99, step.fraction), percent: `${Math.floor(Math.min(0.99, step.fraction) * 100)}%` }),
    detail: [
      step === undefined
        ? undefined
        : say('phaseOf', { n: Math.min(step.done + 1, step.total), total: step.total, name: clip(step.name, 60) }),
      doing,
      isStill ? say('still', { time: clock(quiet) }) : undefined,
      a.model === undefined ? undefined : modelName(a.model),
      a.tokenCount > 0 ? say('tokens', { n: tokens(a.tokenCount) }) : say('starting'),
      a.usd === undefined || a.usd <= 0 ? undefined : say('cost', { usd: dollars(a.usd) }),
    ]
      .filter((x): x is string => x !== undefined)
      .join(' · '),
  }
}

function donePill(f: FinishedPill): Pill {
  return {
    key: f.key,
    kind: f.isFailed === true ? 'failed' : 'done',
    start: f.start,
    name: f.name,
    ...(f.isFailed === true
      ? {
          time: say('failed'),
          isCountdown: false,
          detail: f.exitCode === undefined ? say('failed') : `${say('failed')} · ${say('exit', { n: f.exitCode })}`,
          isFailed: true,
        }
      : { time: say('done'), isCountdown: false, detail: say('done'), isDone: true }),
  }
}

/** Whether an ended pill still shows: a moment when it went well, longer when it failed. */
function isFresh(f: FinishedPill, now: number): boolean {
  return now - f.at < (f.isFailed === true ? FAILED_MS : DONE_MS)
}

/**
 * Every pill, in the order the work started; empty when nothing runs. Other
 * background tasks (monitors, live updates) wait rather than work: no pill.
 */
export function buildPills(l: Work, lv: Live, now: number, tasks: readonly Plan[] = [], isAtWork = false): Pill[] {
  const own = isAtWork ? planPill(tasks.find(p => p.owner === '')) : undefined
  const pills = [
    ...(own === undefined ? [] : [own]),
    ...l.workflows.map(w => workflowPill(w, now, lv.workflowUsd?.[w.runId])),
    ...lv.agents.map(a => agentPill(a, now, tasks.find(p => p.owner === a.id))),
    ...l.shells.filter(s => isShown(s, now)).map(s => shellPill(s, now)),
    ...(l.finished ?? []).filter(f => isFresh(f, now)).map(donePill),
  ]

  return pills.sort((a, b) => a.start - b.start)
}

const LIMIT_NAMES = {
  five_hour: { short: 'five', long: 'fiveLong' },
  seven_day: { short: 'week', long: 'weekLong' },
} as const

/** The limits' pills: `auto` shows them while work runs, and at any time from 80% used. */
export function limitPills(l: Limits, mode: LimitsMode, isBusy: boolean, now: number): Pill[] {
  if (mode === 'off') return []

  return liveWindows(l, now)
    .filter(w => mode === 'on' || isBusy || w.percentUsed >= WARN_AT)
    .map(w => {
      const { short, long } = LIMIT_NAMES[w.kind]
      // From an earlier session: a figure to be confirmed.
      const percent = `${l.readAt === undefined ? '' : '~'}${Math.floor(w.percentUsed)}%`
      const left = w.resetsAt === undefined ? undefined : until(w.resetsAt - now)
      const out = w.kind === 'five_hour' ? runsOutAt(l, now) : weekRunsOutAt(l, now)
      const detail = [say('used', { name: say(long), percent })]

      if (left !== undefined) detail.push(say('resets', { time: left }))
      if (l.readAt !== undefined) detail.push(say('readAgo', { time: until(now - l.readAt) }))
      if (out !== undefined && w.percentUsed < 100) {
        detail.push(say('pace', { time: until(out - now) }))
      }

      return {
        key: `l-${w.kind}`,
        kind: 'limit' as const,
        start: 0,
        name: say(short),
        fraction: Math.max(0, Math.min(1, w.percentUsed / 100)),
        percent,
        time: left ?? '',
        isCountdown: false,
        detail: detail.join(' · '),
        tone: w.percentUsed >= ALERT_AT ? ('alert' as const) : w.percentUsed >= WARN_AT ? ('warn' as const) : ('calm' as const),
      }
    })
}

/** The context window, once it is nearly full: Claude will soon have to sum up the conversation. */
export function contextPill(percentUsed: number, mode: LimitsMode): Pill[] {
  if (mode === 'off' || percentUsed < WARN_AT) return []

  const percent = `${Math.floor(percentUsed)}%`

  return [
    {
      key: 'l-context',
      kind: 'limit',
      start: 0,
      name: say('context'),
      fraction: Math.min(1, percentUsed / 100),
      percent,
      time: '',
      isCountdown: false,
      detail: say('used', { name: say('context'), percent }),
      tone: percentUsed >= ALERT_AT ? 'alert' : 'warn',
    },
  ]
}

/** Says, in the detail of work that ends after a limit does, that the limit comes first. */
export function withLimitWarning(pills: readonly Pill[], l: Limits, now: number): Pill[] {
  const first = firstToRunOut(l, now)

  return pills.map(p =>
    first === undefined || p.leftMs === undefined || now + p.leftMs <= first.at
      ? p
      : {
          ...p,
          detail:
            first.at <= now
              ? `${p.detail} · ${say('reached', { name: first.name })}`
              : `${p.detail} · ${say('first', { name: first.name, time: until(first.at - now) })}`,
        },
  )
}

/**
 * A row of work, then limits. Work comes first: a quiet limit gives up its
 * place, the weekly one before the other, when some work would not show.
 */
export function fitRow(
  pills: readonly Pill[],
  limitsShown: readonly Pill[],
  budget: number,
  widthOf: (p: Pill) => number,
  gap: number,
  moreWidth: number,
): { shown: Pill[]; hidden: Pill[] } {
  let kept = [...limitsShown]

  for (;;) {
    const room = kept.reduce((sum, p) => sum + widthOf(p) + gap, 0)
    const { shown, hidden } = fitPills(pills, budget - room, widthOf, gap, moreWidth)
    const used = shown.reduce((sum, p) => sum + widthOf(p) + gap, room - gap)
    const calm = kept.map(p => p.tone).lastIndexOf('calm')

    if (calm < 0 || (hidden.length === 0 && used <= budget)) return { shown: [...shown, ...kept], hidden }

    kept = kept.filter((_, i) => i !== calm)
  }
}

/** The most pills beside the message box: as tall as the box and its footer. */
const BESIDE_ROWS = 3
const BESIDE_MIN_COLUMNS = 20

export type BesideRow = { key: string; mark: string; name: string; percent: string; time: string; pill: Pill }

/**
 * The pills for the space beside the message box, one a row, or undefined when
 * there is no room. The bars go first when it is tight, then the end of names.
 */
export function besideRows(
  pills: readonly Pill[],
  limitsShown: readonly Pill[],
  columns: number,
  frame: string,
): { rows: BesideRow[]; hidden: number } | undefined {
  if (columns < BESIDE_MIN_COLUMNS || pills.length + limitsShown.length === 0) return undefined

  const { shown, hidden } = fitRow(pills, limitsShown, BESIDE_ROWS, () => 1, 0, 1)
  // An outline and its padding, both sides.
  const room = columns - 4
  const markOf = (p: Pill) =>
    p.isDone === true ? '✓' : p.isFailed === true ? '✗' : p.fraction === undefined ? frame : textBar(p.fraction)
  const width = (mark: string, p: Pill) =>
    [mark, p.percent ?? '', p.time].filter(x => x !== '').reduce((sum, x) => sum + cells(x) + 1, 0)
  const hasBars = shown.every(p => width(markOf(p), p) + cells(p.name) <= room)

  return {
    rows: shown.map(p => {
      const isBar = p.fraction !== undefined && p.isDone !== true && p.isFailed !== true
      const mark = isBar && !hasBars ? '' : markOf(p)

      return {
        key: p.key,
        mark,
        name: clip(p.name, Math.max(4, room - width(mark, p))),
        percent: p.percent ?? '',
        time: p.time,
        pill: p,
      }
    }),
    hidden: hidden.length,
  }
}

/** Cells a pill takes on the terminal: its words, its bar or glyph, the gap. */
export function cellWidth(p: Pill): number {
  const percent = p.percent === undefined ? 0 : p.percent.length + 1

  return 7 + cells(p.name) + percent + 1 + cells(p.time)
}

/**
 * The pills that fit a row `budget` wide (cells on the terminal, pixels on the
 * desktop), the rest to count in «+N», whose own room is kept while any is left.
 */
export function fitPills(
  pills: readonly Pill[],
  budget: number,
  widthOf: (p: Pill) => number,
  gap: number,
  moreWidth: number,
): { shown: Pill[]; hidden: Pill[] } {
  const shown: Pill[] = []
  let used = 0

  for (const [i, p] of pills.entries()) {
    const width = widthOf(p) + (shown.length > 0 ? gap : 0)
    const reserve = i < pills.length - 1 ? gap + moreWidth : 0

    if (shown.length > 0 && used + width + reserve > budget) break

    used += width
    shown.push(p)
  }

  return { shown, hidden: pills.slice(shown.length) }
}

/** The pills as one line of text: a bar or a turning glyph, the name, the figures. */
export function statusText(pills: readonly Pill[], now: number, limitsShown: readonly Pill[] = []): string | undefined {
  if (pills.length + limitsShown.length === 0) return undefined

  const frame = FRAMES[Math.floor(now / 1000) % 4] ?? '◐'
  const word = (p: Pill) =>
    p.isDone === true
      ? `✓ ${p.name} ${say('done')}`
      : p.isFailed === true
        ? `✗ ${p.name} ${say('failed')}`
        : p.fraction === undefined
          ? `${frame} ${p.name} ${p.time}`
          : `${p.name} ${textBar(p.fraction)} ${p.percent ?? ''} ${p.time}`.replace(/\s+/g, ' ').trim()
  const { shown, hidden } = fitRow(pills, limitsShown, 120, p => cells(word(p)), 7, 3)

  return [...shown.map(word), ...(hidden.length === 0 ? [] : [`+${hidden.length}`])].join('   ·   ')
}

/** A text bar for the terminal, which draws no fill: ▰▰▰▱▱▱. */
export function textBar(fraction: number, cells = 6): string {
  const on = Math.max(0, Math.min(cells, Math.round(fraction * cells)))

  return `${'▰'.repeat(on)}${'▱'.repeat(cells - on)}`
}

// The desktop draws each pill as a picture of its own, so it looks the same
// everywhere: a rounded pill with no background of its own (the band's shows
// through), the fill clipped to it, the words on top. Its colours follow the
// light or dark scheme the app runs in.

/** A pill picture's measures: height, side padding, font size, text baseline. */
export type PillSize = { h: number; pad: number; font: number; base: number }

/** The size the README pictures use. */
export const BAND_SIZE: PillSize = { h: 26, pad: 11, font: 12.5, base: 17.5 }
export const PILL_HEIGHT = BAND_SIZE.h
const PILL_GAP = 5

function svgStyle(font: number): string {
  return SVG_STYLE.replace('font-size:12.5px', `font-size:${font}px`)
}

const SVG_STYLE =
  '<style>' +
  '.bg{fill:none}.bd{fill:none;stroke:#d9d7cf}.tx{fill:#1f1e1d}.dim{fill:#6f6d67}.acc{fill:#c4623f}' +
  '.okbg{fill:#e3f3e9}.okbd{fill:none;stroke:#2f9e5b}.ok{fill:#2f9e5b}' +
  '.nobg{fill:#fbe6e3}.nobd{fill:none;stroke:#c5352b}.no{fill:#9c1f17}.wrbd{fill:none;stroke:#e08a00}.wr{fill:#7d4a00}.cal{fill:#57554f}' +
  '@media (prefers-color-scheme: dark){.bd{stroke:#4a4944}.tx{fill:#ecebe6}.dim{fill:#a3a19a}' +
  '.acc{fill:#e5876a}.okbg{fill:#1f3a2a}.okbd{stroke:#3fb96f}.ok{fill:#3fb96f}' +
  '.nobg{fill:#3f1f1c}.nobd{stroke:#ef6b60}.no{fill:#ff938a}.wrbd{stroke:#d98f1f}.wr{fill:#f2b552}.cal{fill:#c4c2ba}}' +
  'text{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:12.5px}' +
  '.b{font-weight:600}.n{font-variant-numeric:tabular-nums}' +
  '</style>'

function esc(text: string): string {
  return printable(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** About how wide a text is at 12.5px in the system font, a little generous so nothing is cut. */
export function textWidth(text: string, isBold = false, font = 12.5): number {
  let w = 0

  for (const c of characters(text)) {
    if (isWide(c) || c === '⚠') w += 12.8
    // Cyrillic and Greek run wider than Latin; so do Devanagari, Thai and Arabic.
    else if (/[\u0370-\u052f]/.test(c)) w += /\p{Lu}/u.test(c) ? 9.2 : 7.6
    else if (/[\u0900-\u097f]/.test(c)) w += 9.6
    else if (/[\u0e00-\u0e7f]/.test(c)) w += 8
    else if (/[\u0600-\u06ff]/.test(c)) w += 7.8
    else if (/[ilIj.,:;!|'’ ]/.test(c)) w += 3.7
    else if (/[mwMW@%]/.test(c)) w += 10.4
    else if (/[0-9~+]/.test(c)) w += 7.3
    else if (/[A-Z]/.test(c)) w += 8.3
    else w += 6.4
  }

  return Math.ceil((isBold ? w * 1.07 : w) * (font / 12.5))
}

/** How each tone looks: fill, border and time on the desktop, colour on the terminal. */
const TONES = {
  calm: { fill: GREY, border: 'bd', text: 'cal n', term: undefined },
  warn: { fill: AMBER, border: 'wrbd', text: 'wr n', term: 'warning' },
  alert: { fill: RED, border: 'nobd', text: 'no n', term: 'error' },
} as const

/** The words of a pill, left to right, with where each goes. */
function pillWords(
  p: Pill,
  size: PillSize,
): { words: Array<{ text: string; cls: string; x: number }>; width: number } {
  const k = size.font / 12.5
  const marks = p.isDone === true || p.isFailed === true || p.fraction === undefined ? Math.round(14 * k) : 0
  const words: Array<{ text: string; cls: string; x: number }> = []
  let x = size.pad + marks

  words.push({ text: p.name, cls: 'tx b', x })
  x += textWidth(p.name, true, size.font) + Math.round(8 * k)

  if (p.percent !== undefined) {
    words.push({ text: p.percent, cls: 'tx n', x })
    x += textWidth(p.percent, false, size.font) + Math.round(8 * k)
  }

  if (p.time === '') return { words, width: Math.ceil(x - Math.round(8 * k) + size.pad) }

  const cls = p.isDone === true ? 'ok b' : p.isFailed === true ? 'no b' : p.tone === undefined ? 'acc n' : TONES[p.tone].text

  words.push({ text: p.time, cls, x })
  x += textWidth(p.time, p.isFailed === true, size.font)

  return { words, width: Math.ceil(x + size.pad) }
}

/** How wide a pill's picture is, in pixels. */
export function pillPixels(p: Pill, size: PillSize = BAND_SIZE): number {
  return pillWords(p, size).width
}

/** One pill as an SVG picture: border, fill or passing light, dot or ✓, words. */
export function pillSvg(p: Pill, size: PillSize = BAND_SIZE): string {
  const { words, width: w } = pillWords(p, size)
  const h = size.h
  const k = size.font / 12.5
  const isDone = p.isDone === true
  const isFailed = p.isFailed === true
  const tone = p.tone === undefined ? undefined : TONES[p.tone]
  // Ids of its own, in case a surface ever draws the pictures in one page.
  const id = p.key.replace(/[^A-Za-z0-9_-]/g, '_')
  const shape = `x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="${(h - 1) / 2}"`
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    svgStyle(size.font),
    '<defs>',
    `<clipPath id="k-${id}"><rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="${(h - 2) / 2}"/></clipPath>`,
    `<linearGradient id="g-${id}" x1="0" x2="1"><stop offset="0" stop-color="${ORANGE}" stop-opacity="0"/>` +
      `<stop offset="0.5" stop-color="${ORANGE}" stop-opacity="0.38"/><stop offset="1" stop-color="${ORANGE}" stop-opacity="0"/></linearGradient>`,
    '</defs>',
    `<rect class="${isDone ? 'okbg' : isFailed ? 'nobg' : 'bg'}" ${shape}/>`,
  ]

  if (!isDone && !isFailed && p.fraction !== undefined) {
    const fill = Math.max(0, Math.min(1, p.fraction)) * w

    parts.push(`<rect clip-path="url(#k-${id})" x="0" y="0" width="${fill.toFixed(1)}" height="${h}" fill="${tone?.fill ?? ORANGE}" fill-opacity="0.3"/>`)
  } else if (!isDone && !isFailed) {
    const band = Math.round(w * 0.45)

    parts.push(
      `<rect clip-path="url(#k-${id})" x="${-band}" y="0" width="${band}" height="${h}" fill="url(#g-${id})">` +
        `<animate attributeName="x" from="${-band}" to="${w}" dur="2.2s" repeatCount="indefinite"/></rect>`,
      `<circle cx="${(size.pad + 4 * k).toFixed(1)}" cy="${h / 2}" r="${(3.4 * k).toFixed(1)}" fill="${ORANGE}">` +
        `<animate attributeName="opacity" values="1;0.45;1" dur="1.6s" repeatCount="indefinite"/></circle>`,
    )
  }

  parts.push(`<rect class="${isDone ? 'okbd' : isFailed ? 'nobd' : (tone?.border ?? 'bd')}" ${shape}/>`)

  if (isDone) parts.push(`<text x="${size.pad}" y="${size.base}" class="ok b">✓</text>`)
  if (isFailed) parts.push(`<text x="${size.pad}" y="${size.base}" class="no b">✗</text>`)

  for (const word of words) {
    parts.push(`<text x="${word.x}" y="${size.base}" class="${word.cls}">${esc(word.text)}</text>`)
  }

  parts.push('</svg>')

  return parts.join('')
}

/** What a pill says, read out where its picture cannot be seen. */
export function pillAlt(p: Pill): string {
  return [p.name, p.percent, p.time].filter((x): x is string => x !== undefined && x !== '').join(' · ')
}

/** The «+N» pill: dashed, quiet. */
export function moreSvg(count: number, size: PillSize = BAND_SIZE): { source: string; width: number } {
  const text = `+${count}`
  const w = size.pad * 2 + textWidth(text, false, size.font)
  const h = size.h

  return {
    width: w,
    source:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${svgStyle(size.font)}` +
      `<rect class="bd" x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="${(h - 1) / 2}" stroke-dasharray="3 3"/>` +
      `<text x="${size.pad}" y="${size.base}" class="dim n">${text}</text></svg>`,
  }
}

/** A pill's colour on the terminal, from the theme. */
function termColor(p: Pill) {
  if (p.isDone === true) return 'success'
  if (p.isFailed === true) return 'error'

  return p.tone === undefined ? 'claude' : TONES[p.tone].term
}

// ---------------------------------------------------------------- the tracker

function withWorkflow(
  t: Work,
  runId: string,
  create: () => TrackedWorkflow,
  change: (w: TrackedWorkflow) => TrackedWorkflow,
): Work {
  const had = t.workflows.some(w => w.runId === runId)
  const workflows = had
    ? t.workflows.map(w => (w.runId === runId ? change(w) : w))
    : [...t.workflows, change(create())]

  return { ...t, workflows }
}

/** Drops every task whose id is in `ended`: shells, workflows (by task id), others. */
export function dropTasks(t: Work, ended: ReadonlySet<string>): Work {
  return {
    ...t,
    workflows: t.workflows.filter(w => w.taskId === undefined || !ended.has(w.taskId)),
    shells: t.shells.filter(s => !ended.has(s.id)),
    others: t.others.filter(o => !ended.has(o.id)),
    gone: (t.gone ?? []).filter(g => !ended.has(g.shell?.id ?? g.workflow?.taskId ?? '')),
  }
}

function withFinished(t: Work, more: readonly FinishedPill[], now: number): Work {
  const keep = (t.finished ?? []).filter(f => isFresh(f, now) && !more.some(m => m.key === f.key))

  return { ...t, finished: [...keep, ...more] }
}

/**
 * Makes one of the two entries a workflow can have: the one its agents made
 * (a run id, no task id) and the one the session's list made (a task id, no
 * agents). Paired in the order they started.
 */
function joinWorkflows(workflows: readonly TrackedWorkflow[]): TrackedWorkflow[] {
  const byStart = (a: TrackedWorkflow, b: TrackedWorkflow) => a.startedAt - b.startedAt
  const spawned = workflows.filter(w => w.taskId === undefined).sort(byStart)
  const fromList = workflows
    .filter(w => w.taskId !== undefined && w.taskId === w.runId && Object.keys(w.agents).length === 0)
    .sort(byStart)
  const joined = new Map<TrackedWorkflow, TrackedWorkflow>()
  const gone = new Set<TrackedWorkflow>()

  for (const [i, w] of spawned.entries()) {
    const other = fromList[i]

    if (other === undefined) break

    gone.add(other)
    joined.set(w, {
      ...w,
      ...(other.taskId === undefined ? {} : { taskId: other.taskId }),
      name: other.name,
      startedAt: Math.min(w.startedAt, other.startedAt),
      isExactStart: w.isExactStart && w.startedAt <= other.startedAt,
    })
  }

  return workflows.filter(w => !gone.has(w)).map(w => joined.get(w) ?? w)
}

/** Brings the tracker in line with the session's own list of background work. */
export function reconcile(t: Work, listed: readonly ListedTask[], now: number): Work {
  const ids = new Set(listed.map(x => x.id))
  const isShell = (x: ListedTask) => x.type === 'shell' || x.command !== undefined
  const isWorkflow = (x: ListedTask) => x.type === 'workflow'

  const workflows = t.workflows.filter(w =>
    w.taskId === undefined ? now - w.startedAt < UNCONFIRMED_MS : ids.has(w.taskId),
  )
  const known = new Set(workflows.map(w => w.taskId))

  for (const x of listed) {
    if (isWorkflow(x) && !known.has(x.id)) {
      workflows.push({
        runId: x.id,
        taskId: x.id,
        name: x.name ?? x.description,
        phases: [],
        startedAt: now,
        isExactStart: false,
        agents: {},
      })
    }
  }

  const shells: TrackedShell[] = t.shells.filter(s => ids.has(s.id))
  const tracked = new Set(shells.map(s => s.id))

  for (const x of listed) {
    if (isShell(x) && !isWorkflow(x) && !tracked.has(x.id)) {
      shells.push({ id: x.id, command: x.command ?? x.description, startedAt: now, isExactStart: false })
    }
  }

  const others: TrackedOther[] = listed
    .filter(x => !isShell(x) && !isWorkflow(x) && x.type !== 'subagent')
    .map(x => ({
      id: x.id,
      type: x.type,
      description: x.description,
      startedAt: t.others.find(o => o.id === x.id)?.startedAt ?? now,
    }))

  // The notification of an end often comes after the list has dropped the task.
  const gone: GoneTask[] = [
    ...(t.gone ?? []).filter(g => now - g.at < GONE_MS),
    ...t.shells.filter(s => !ids.has(s.id) && s.isWaited !== true).map(shell => ({ at: now, shell })),
    ...t.workflows.filter(w => w.taskId !== undefined && !ids.has(w.taskId)).map(workflow => ({ at: now, workflow })),
  ].slice(-20)

  return { ...t, workflows: joinWorkflows(workflows), shells, others, gone }
}

function joinPath(dir: string, name: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'

  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`
}

// ---------------------------------------------------------------- the mod

// Module state: a reload starts these over; what the band draws lives in $.state.
let timer: { cancel: () => void } | undefined
let ticks = 0
let shownStatus: string | undefined
let hasShownStatus = false
/** When the band last drew pills on screen, and whether it is collapsed. */
let bandDrawnAt = 0
/** When the pills were last drawn beside the message box; 0 where they do not fit. */
let besideDrawnAt = 0
let isBandCollapsed = false
/** Since when something has been running, 0 while nothing is. */
let busySince = 0
/** What the limits' pills last said, so an idle row is drawn again only when it changes. */
let limitsSaid = ''
/** How many times each workflow agent's meta file was looked for. */
const metaTries = new Map<string, number>()

async function readHistory($: Dollar): Promise<History> {
  try {
    const value = await $.store.get(HISTORY_KEY)

    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as History) : {}
  } catch {
    return {}
  }
}

async function saveDurations($: Dollar, durations: ReadonlyArray<readonly [string, number]>): Promise<void> {
  let h = await readHistory($)

  for (const [key, ms] of durations) h = remember(h, key, ms)

  await $.store.set(HISTORY_KEY, h)
}

/** The folder Claude Code writes the outputs of this session's commands to, once one is named. */
let outputDir: string | undefined

/** The outputs in that folder when each command Claude waits for began: its own is the one that is new. */
const outputsBefore = new Map<string, ReadonlySet<string>>()
/** When each of them really began, after any question for permission. */
const beganAt = new Map<string, number>()

/** Finds the folder of the outputs, `<temporary>/claude…/<project>/<session>/tasks`, before a task names it. */
async function findOutputDir($: Dollar): Promise<string | undefined> {
  if (outputDir !== undefined) return outputDir

  const id = await $.session.id()
  const roots = [await $.env.get('TMPDIR'), await $.env.get('TEMP'), await $.env.get('TMP'), '/tmp']

  for (const root of new Set(roots)) {
    if (root === undefined || root === '') continue

    for (const top of await $.fs.list(root).catch(() => [])) {
      if (top.kind !== 'dir' || !top.name.startsWith('claude')) continue

      for (const project of await $.fs.list(joinPath(root, top.name)).catch(() => [])) {
        if (project.kind !== 'dir') continue

        const dir = joinPath(joinPath(joinPath(joinPath(root, top.name), project.name), id), 'tasks')
        const found = await $.fs.stat(dir).catch(() => undefined)

        if (found?.kind === 'dir') return (outputDir = dir)
      }
    }
  }

  return undefined
}

async function outputNames($: Dollar): Promise<Set<string>> {
  const dir = outputDir ?? (await findOutputDir($).catch(() => undefined))
  const entries = dir === undefined ? [] : await $.fs.list(dir).catch(() => [])

  return new Set(entries.filter(x => x.kind === 'file' && /^b[a-z0-9]+\.output$/.test(x.name)).map(x => x.name))
}

/**
 * Gives each command Claude waits for its output file: the one new since it
 * began, the latest command first. Where two could be it, none is taken: no
 * percent is better than another command's.
 */
export function matchOutputs(
  commands: ReadonlyArray<{ id: string; startedAt: number }>,
  before: ReadonlyMap<string, ReadonlySet<string>>,
  names: ReadonlySet<string>,
  held: ReadonlySet<string>,
): Map<string, string> {
  const taken = new Set(held)
  const found = new Map<string, string>()

  for (const c of [...commands].sort((a, b) => b.startedAt - a.startedAt)) {
    const old = before.get(c.id)
    const fresh = old === undefined ? [] : [...names].filter(n => !old.has(n) && !taken.has(n))

    if (fresh.length !== 1 || fresh[0] === undefined) continue

    taken.add(fresh[0])
    found.set(c.id, fresh[0])
  }

  return found
}

async function claimOutputs($: Dollar): Promise<void> {
  const { shells } = await read($, work)
  const now = await $.clock.now()
  const open = shells.filter(s => s.isWaited === true && s.outputFile === undefined && s.expectedFrom !== 'command')

  if (!open.some(s => isShown(s, now))) return

  const names = await outputNames($)
  const dir = outputDir

  if (dir === undefined) return

  const held = new Set(shells.flatMap(s => (s.outputFile === undefined ? (s.isWaited === true ? [] : [`${s.id}.output`]) : [s.outputFile.replace(/^.*[\\/]/, '')])))
  const found = matchOutputs(open, outputsBefore, names, held)

  if (found.size === 0) return

  await update($, work, t => ({
    ...t,
    shells: t.shells.map(s => {
      const name = found.get(s.id)

      return name === undefined ? s : { ...s, outputFile: joinPath(dir, name) }
    }),
  }))
}

/** A command as tracked from its start: how long it should take, when anything says so. */
async function newShell($: Dollar, id: string, command: string, startedAt: number): Promise<TrackedShell> {
  const slept = sleepMs(command)
  const before = slept === undefined ? usual(await readHistory($), historyKey('cmd', command)) : undefined

  return {
    id,
    command,
    startedAt,
    isExactStart: true,
    ...(slept !== undefined
      ? { expectedMs: slept, expectedFrom: 'command' as const }
      : before !== undefined
        ? { expectedMs: before, expectedFrom: 'history' as const }
        : {}),
  }
}

/** The end of a command Claude waited for: its mark if it had a pill, its time kept if it went well. */
async function endWaited($: Dollar, id: string, ran: { isError?: boolean; text?: string; result?: unknown } | undefined): Promise<void> {
  outputsBefore.delete(id)

  const now = await $.clock.now()
  const shell = (await read($, work)).shells.find(s => s.id === id)

  if (shell === undefined) return

  const answer = ran?.result as { interrupted?: boolean; backgroundTaskId?: string } | undefined
  // Stopped by the person, or gone on in the background: no end to mark.
  const isOver = ran !== undefined && answer?.interrupted !== true && typeof answer?.backgroundTaskId !== 'string'
  const code = /^Exit code (\d+)/.exec(ran?.text ?? '')?.[1]
  const isFailed = ran?.isError === true
  const done: FinishedPill[] =
    isOver && isShown(shell, now) && (!isFailed || code !== undefined)
      ? [
          {
            key: `c-${id}`,
            name: clip(commandName(shell.command), NAME_MAX),
            start: shell.startedAt,
            at: now,
            ...(isFailed ? { isFailed, exitCode: Number(code) } : {}),
          },
        ]
      : []

  await update($, work, t => withFinished({ ...t, shells: t.shells.filter(s => s.id !== id) }, done, now))

  // Short ones would push the long ones, whose time is worth knowing, out of the history.
  if (isOver && !isFailed && isShown(shell, now) && shell.expectedFrom !== 'command') {
    await saveDurations($, [[historyKey('cmd', shell.command), now - shell.startedAt]]).catch(() => undefined)
  }
}

/** The file a background command's answer says its output goes to. */
export function outputFileOf(result: unknown, text: string | undefined): string | undefined {
  const named = (result as { backgroundOutputPath?: unknown } | undefined)?.backgroundOutputPath

  if (typeof named === 'string' && named !== '') return named

  return /Output is being written to: (.+?\.output)\b/.exec(text ?? '')?.[1]
}

/**
 * Background commands whose output says they ended. Claude Code's own word of it
 * waits until Claude is free, which can be minutes later.
 */
async function endShells(
  $: Dollar,
  shells: readonly TrackedShell[],
  ended: ReadonlyMap<string, { how: number | 'killed'; at: number }>,
): Promise<void> {
  const done: FinishedPill[] = []
  const durations: Array<readonly [string, number]> = []
  const now = await $.clock.now()

  for (const s of shells) {
    const end = ended.get(s.id)

    if (end === undefined || end.how === 'killed') continue

    const isFailed = end.how !== 0

    done.push({
      key: `c-${s.id}`,
      name: clip(commandName(s.command), NAME_MAX),
      start: s.startedAt,
      at: end.at,
      ...(isFailed ? { isFailed, exitCode: end.how } : {}),
    })

    if (!isFailed && s.isExactStart && sleepMs(s.command) === undefined) {
      durations.push([historyKey('cmd', s.command), end.at - s.startedAt])
    }
  }

  // Gone from the list: the notification that comes later finds nothing left to mark.
  await update($, work, t => withFinished(dropTasks(t, new Set(ended.keys())), done, now))
  if (durations.length > 0) await saveDurations($, durations).catch(() => undefined)
  await tell($, done)
}

/** Reads what the running commands printed since the last look, for how far they are. */
async function readOutputs($: Dollar): Promise<void> {
  const { shells } = await read($, work)
  const seen = new Map<string, Partial<TrackedShell>>()
  const ended = new Map<string, { how: number | 'killed'; at: number }>()

  for (const s of shells.slice(-12)) {
    const file = s.outputFile ?? (outputDir === undefined || s.isWaited === true ? undefined : joinPath(outputDir, `${s.id}.output`))

    if (file === undefined) continue

    try {
      const { size } = await $.fs.stat(file)

      if (size === s.size) continue

      const isWhole = size <= WHOLE_BYTES
      const text = await $.fs.read(file, isWhole ? { offset: 0, length: WHOLE_BYTES } : { offset: size - TAIL_BYTES, length: TAIL_BYTES })
      const head = isWhole ? '' : await $.fs.read(file, { offset: 0, length: HEAD_BYTES })
      const now = await $.clock.now()
      const how = s.isWaited === true ? undefined : endOf(text)

      if (how !== undefined) {
        ended.set(s.id, { how, at: now })
        continue
      }

      // A wait's end is exact already.
      const r = s.expectedFrom === 'command' ? undefined : readProgress(text, head)
      const was = s.progress

      seen.set(s.id, {
        size,
        grewAt: now,
        progress:
          r === undefined
            ? undefined
            : {
                fraction: r.fraction,
                ...(r.count === undefined ? {} : { count: r.count }),
                at: now,
                ...(r.leftMs === undefined ? {} : { endsAt: now + r.leftMs }),
                // Less than before: another part of the command, with a pace of its own.
                first: was === undefined || r.fraction < was.fraction ? { at: now, fraction: r.fraction } : was.first,
              },
      })
    } catch {
      // Not there yet, or gone: the pill goes by the clock.
    }
  }

  if (ended.size > 0) await endShells($, shells, ended)
  if (seen.size === 0) return

  await update($, work, t => ({
    ...t,
    shells: t.shells.map(s => {
      const news = seen.get(s.id)

      if (news === undefined) return s

      const { progress: _, ...rest } = s
      const { progress, ...more } = news

      return { ...rest, ...more, ...(progress === undefined ? {} : { progress }) }
    }),
  }))
}

/** A native notification of what ended, for a person looking elsewhere. */
async function tell($: Dollar, ended: readonly FinishedPill[]): Promise<void> {
  const mode = await read($, notifyMode)

  if (mode === 'off') return

  for (const f of ended) {
    const isFailed = f.isFailed === true

    if (!isFailed && (mode !== 'all' || f.at - f.start < LONG_MS)) continue

    const how = isFailed ? [say('failed'), ...(f.exitCode === undefined ? [] : [say('exit', { n: f.exitCode })])] : [say('done')]

    await $.ui
      .notify(`${isFailed ? '✗' : '✓'} ${f.name} · ${[...how, clock(f.at - f.start)].join(' · ')}`, { title: 'Background Pills', key: f.key })
      .catch(() => undefined)
  }
}

/** Stops a piece of work the way Claude would. */
async function stopTask($: Dollar, taskId: string): Promise<boolean> {
  try {
    const ran = await $.tool.call({ tool: 'TaskStop', task_id: taskId })
    const isStopped = ran.deny === undefined && ran.isError !== true

    // This plugin's own hook does not hear its own call.
    if (isStopped) await update($, work, t => dropTasks(t, new Set([taskId])))

    return isStopped
  } catch {
    return false
  } finally {
    soon($)
  }
}

/** A press on a pill's Stop: the first one asks, the second one stops. */
async function pressStop($: Dollar, p: Pill): Promise<void> {
  if (p.taskId === undefined) return

  const now = await $.clock.now()
  const asked = await read($, asking)

  if (asked.key !== p.key || now - asked.at > SURE_MS) {
    await update($, asking, () => ({ key: p.key, at: now }))

    return
  }

  await update($, asking, () => ({ key: '', at: 0 }))

  if (!(await stopTask($, p.taskId))) $.ui.toast(say('notStopped', { name: p.name }))
}

async function refresh($: Dollar): Promise<void> {
  await claimOutputs($).catch(() => undefined)
  await readOutputs($).catch(() => undefined)

  const l = await read($, work)
  let listed: AgentInfo[] = []

  try {
    listed = await $.agent.list()
  } catch {
    listed = []
  }

  const now = await $.clock.now()
  const before = await read($, live)
  const inWorkflows = new Set(l.workflows.flatMap(w => Object.keys(w.agents)))
  const agents: LiveAgent[] = listed
    .filter(
      a =>
        a.kind === 'local_agent' &&
        (a.taskStatus === 'running' || a.taskStatus === 'pending') &&
        !inWorkflows.has(a.id),
    )
    .map(a => {
      const isKnown = typeof a.startTime === 'number' && a.startTime > 0
      const had = before.agents.find(x => x.id === a.id)

      return {
        id: a.id,
        description: a.description || a.type,
        label: typeof a.label === 'string' ? a.label : '',
        // No start given: from when the mod first saw it, and the time says «≥».
        startTime: isKnown ? (a.startTime as number) : (had?.startTime ?? now),
        ...(isKnown ? {} : { isExactStart: false }),
        tokenCount: typeof a.tokenCount === 'number' ? a.tokenCount : 0,
        tokenSamples: Array.isArray(a.tokenSamples) ? a.tokenSamples.slice(-16) : [],
        ...(typeof a.model === 'string' ? { model: a.model } : {}),
        ...(typeof a.cost?.usd === 'number' ? { usd: a.cost.usd } : {}),
        newsAt: had !== undefined && had.tokenCount === a.tokenCount && had.label === a.label ? (had.newsAt ?? now) : now,
      }
    })

  const workflowUsd: Record<string, number> = {}

  for (const w of l.workflows) {
    const usd = listed.reduce((sum, a) => sum + (w.agents[a.id] === undefined ? 0 : (a.cost?.usd ?? 0)), 0)

    if (usd > 0) workflowUsd[w.runId] = usd
  }

  // An agent that left the running list turns green for a moment, or red when it failed.
  const running = new Set(agents.map(a => a.id))
  const justDone: FinishedPill[] = before.agents
    .filter(a => !running.has(a.id))
    .flatMap(a => {
      const status: string | undefined = listed.find(x => x.id === a.id)?.taskStatus
      const pill = { key: `a-${a.id}`, name: clip(a.description, NAME_MAX), start: a.startTime, at: now }

      return status === 'completed' ? [pill] : status === 'failed' ? [{ ...pill, isFailed: true }] : []
    })
  const finished = (l.finished ?? []).filter(f => isFresh(f, now))
  const isStale = finished.length !== (l.finished ?? []).length

  // A workflow's fill never goes back when new agents join its phase.
  const peaks = new Map<string, number>()

  for (const w of l.workflows) {
    const f = workflowProgress(w).fraction

    if (f !== undefined && f > (w.peak ?? 0)) peaks.set(w.runId, f)
  }

  if (justDone.length > 0 || isStale || peaks.size > 0) {
    await update($, work, t => ({
      ...withFinished(t, justDone, now),
      workflows: t.workflows.map(w => {
        const peak = peaks.get(w.runId)

        return peak === undefined || peak <= (w.peak ?? 0) ? w : { ...w, peak }
      }),
    }))
  }

  if (justDone.length > 0) await tell($, justDone)

  const tasks = await read($, plans)
  const isAtWork = await read($, isTurn)

  // An agent's list goes with it.
  if (tasks.some(p => p.owner !== '' && !running.has(p.owner))) {
    await update($, plans, all => all.filter(p => p.owner === '' || running.has(p.owner)))
  }

  const isBusy =
    l.workflows.length + l.shells.filter(s => isShown(s, now)).length + agents.length + finished.length + justDone.length > 0 ||
    (isAtWork && planPill(tasks.find(p => p.owner === '')) !== undefined)

  const plan = await read($, limits)
  const mode = await read($, limitsMode)
  const shownLimits = [...limitPills(plan, mode, isBusy, now), ...contextPill(await read($, context), mode)]
  const said = shownLimits.map(p => `${pillAlt(p)} ${p.detail} ${p.tone ?? ''}`).join('|')
  const isShowing = isBusy || shownLimits.length > 0

  // The clock only runs while work does: an idle band is drawn again only when
  // a limit's pill has something new to say.
  if (isBusy || before.agents.length > 0 || before.now === 0 || said !== limitsSaid) {
    limitsSaid = said
    await update($, live, () => ({ now, agents, workflowUsd }))
  }

  busySince = isShowing ? (busySince === 0 ? now : busySince) : 0

  const where = await read($, place)
  // Drawn at the last clock written, which stands still while only a limit shows.
  const isBandShown = !isBandCollapsed && before.now - bandDrawnAt < 3000
  // Under the message box it is always the status line: the desktop app takes a
  // picture for its hint line there, and shows nothing of it.
  const isBesideShown = before.now - besideDrawnAt < 3000
  const isDrawn = where === 'right' ? isBesideShown : isBandShown
  const isInText = where === 'below' || (!isDrawn && now - busySince >= STATUS_GRACE_MS)
  const text =
    isShowing && isInText
      ? statusText(buildPills(l, { now, agents, workflowUsd }, now, tasks, isAtWork), now, shownLimits)
      : undefined

  if (!hasShownStatus || text !== shownStatus) {
    $.ui.status(text)
    shownStatus = text
    hasShownStatus = true
  }
}

/** Reads the phase of workflow agents whose meta file was not read yet. */
async function fillPhases($: Dollar): Promise<void> {
  const t = await read($, work)
  const found: Array<{ runId: string; agentId: string; phase: string; label?: string }> = []

  for (const w of t.workflows) {
    if (w.transcriptDir === undefined) continue

    for (const [agentId, a] of Object.entries(w.agents)) {
      const tries = metaTries.get(agentId) ?? 0

      if (phaseOf(a) !== undefined || tries >= 6 || found.length >= 12) continue

      metaTries.set(agentId, tries + 1)

      try {
        const text = await $.fs.read(joinPath(w.transcriptDir, `agent-${agentId}.meta.json`))
        const meta = JSON.parse(text) as { workflowPhase?: unknown; description?: unknown }
        const phase = typeof meta.workflowPhase === 'string' ? meta.workflowPhase.trim() : ''
        const label = typeof meta.description === 'string' ? meta.description : undefined

        // No phase in it: still unknown, and looked at again for a while.
        if (phase === '') continue

        found.push(label === undefined ? { runId: w.runId, agentId, phase } : { runId: w.runId, agentId, phase, label })
      } catch {
        // Not written yet: a later tick looks again.
      }
    }
  }

  if (found.length === 0) return

  await update($, work, t2 => ({
    ...t2,
    workflows: t2.workflows.map(w => {
      const mine = found.filter(f => f.runId === w.runId && w.agents[f.agentId] !== undefined)

      if (mine.length === 0) return w

      const agents = { ...w.agents }

      for (const f of mine) {
        const had = agents[f.agentId]

        if (had === undefined) continue

        agents[f.agentId] = {
          ...had,
          phase: f.phase,
          ...(f.label === undefined ? {} : { label: f.label }),
        }
      }

      return { ...w, agents }
    }),
  }))
}

async function tick($: Dollar): Promise<void> {
  ticks += 1

  if (ticks % 2 === 1) {
    try {
      await fillPhases($)
    } catch {
      // A phase stays unknown; the band still draws.
    }
  }

  try {
    await refresh($)
  } catch {
    // The next tick tries again.
  }
}

function ensureTimer($: Dollar): void {
  if (timer !== undefined) return

  timer = $.clock.every(TICK_MS, () => {
    void tick($)
  })
}

function soon($: Dollar): void {
  ensureTimer($)
  void tick($)
}

/**
 * The language to speak: the one picked with `/pills lang`, else the one Claude
 * Code is set to answer in, else the computer's; English when none is known.
 */
async function pickLanguage($: Dollar): Promise<Language> {
  const asked = [
    () => $.store.get(LANGUAGE_KEY),
    () => $.settings.read({ key: 'language' }),
    () => $.env.get('LC_ALL'),
    () => $.env.get('LC_MESSAGES'),
    () => $.env.get('LANG'),
    async () => Intl.DateTimeFormat().resolvedOptions().locale,
  ]

  for (const ask of asked) {
    const found = languageOf(await ask().catch(() => undefined))

    if (found !== undefined) return found
  }

  return 'en'
}

async function registerCommand($: Dollar): Promise<void> {
  await $.command.register({
    name: 'pills',
    description: say('about'),
    argumentHint: '[above | below | right | limits on|off|auto | commands on|off | notify on|all|off | stop | lang <code>|auto]',
  })
}

/** Takes the plan's limits as Claude Code last read them. */
async function readLimits($: Dollar, readings: Parameters<typeof takeLimits>[1]): Promise<void> {
  const now = await $.clock.now()

  await update($, limits, l => takeLimits(l, readings, now))

  const { windows } = await read($, limits)

  // Kept for the next session, which has no figures before its first response.
  if (windows.length > 0) await $.store.set(READING_KEY, { at: now, windows }).catch(() => undefined)
}

/** What the row shows now: the work, and the limits. */
async function row($: Dollar): Promise<{ now: number; pills: Pill[]; limitsShown: Pill[] }> {
  const l = await read($, work)
  const lv = await read($, live)
  const plan = await read($, limits)
  const mode = await read($, limitsMode)
  const now = lv.now > 0 ? lv.now : await $.clock.now()
  const pills = buildPills(l, lv, now, await read($, plans), await read($, isTurn))

  return {
    now,
    pills: mode === 'off' ? pills : withLimitWarning(pills, plan, now),
    limitsShown: [...limitPills(plan, mode, pills.length > 0, now), ...contextPill(await read($, context), mode)],
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)

    try {
      speak(await pickLanguage($))
    } catch {
      // English.
    }

    try {
      // Up to 0.6.0 the history held commands as written: those entries go.
      const old = await readHistory($)
      const clean = onlyFingerprints(old)

      if (Object.keys(clean).length < Object.keys(old).length) await $.store.set(HISTORY_KEY, clean)
    } catch {
      // Tried again at the next session.
    }

    try {
      const { rateLimits, context: filled } = await $.session.usage()

      await update($, context, () => filled?.percent ?? 0)

      if (rateLimits.length > 0) await readLimits($, rateLimits)
      else {
        const kept = rememberedLimits(await $.store.get(READING_KEY), await $.clock.now())

        if (kept !== undefined) await update($, limits, l => (l.windows.length === 0 ? kept : l))
      }
    } catch {
      // No figures yet: session.measure brings them.
    }

    try {
      const mode = await $.store.get(LIMITS_KEY)

      await update($, limitsMode, () => (mode === 'on' || mode === 'off' ? mode : 'auto'))

      const commands = await $.store.get(WAITED_KEY)

      await update($, waited, () => commands !== 'off')

      const told = await $.store.get(NOTIFY_KEY)

      await update($, notifyMode, () => (told === 'all' || told === 'off' ? told : 'on'))

      const kept = await $.store.get(PLACE_KEY)

      await update($, place, () => (kept === 'below' || kept === 'right' ? kept : 'above'))
      await registerCommand($)
    } catch {
      // The pills stay above; the command can be missing.
    }

    timer?.cancel()
    timer = undefined
    soon($)

    return started
  })

  // The limits moved: Claude Code says so after a response.
  on('session.measure', async ($, e, next) => {
    try {
      await update($, context, () => e.context?.percent ?? 0)
      await readLimits($, e.rateLimits)
      soon($)
    } catch {
      // The next reading comes with the next response.
    }

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    timer?.cancel()
    timer = undefined
    $.ui.status(undefined)
    shownStatus = undefined
    hasShownStatus = false

    return next(e)
  })

  // The band above the message box: one row of pills.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, place)) !== 'above') return next(e)

    const { now, pills, limitsShown } = await row($)

    if (pills.length + limitsShown.length === 0) return next(e)

    isBandCollapsed = e.props.isCollapsed
    bandDrawnAt = now

    const table = $.ui.resolve(e)
    const { Box, Button, Text } = table
    const asked = await read($, asking)
    const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined
    const frame = FRAMES[Math.floor(now / 1000) % 4] ?? '◐'

    // The terminal: no pictures, so a text bar or a turning glyph.
    if (Svg === undefined) {
      const { shown, hidden } = fitRow(pills, limitsShown, Math.max(20, e.props.bodyColumns), cellWidth, 2, 4)

      return (
        <Box flexDirection="row" flexWrap="nowrap" overflow="hidden" gap={2}>
          {shown.map(p => (
            <Box key={p.key} flexShrink={0} flexDirection="row" gap={1}>
              <Text color={termColor(p)}>
                {p.isDone === true ? '✓' : p.isFailed === true ? '✗' : p.fraction === undefined ? frame : textBar(p.fraction)}
              </Text>
              <Text bold>{p.name}</Text>
              {p.percent === undefined ? null : <Text>{p.percent}</Text>}
              {p.time === '' ? null : <Text color={termColor(p)}>{p.time}</Text>}
            </Box>
          ))}
          {hidden.length === 0 ? null : <Text dimColor>{`+${hidden.length}`}</Text>}
        </Box>
      )
    }

    // About 8 pixels to a cell of the band, the desktop's own measure.
    const { shown, hidden } = fitRow(pills, limitsShown, Math.max(160, e.props.bodyColumns * 8), pillPixels, PILL_GAP, 44)
    const more = hidden.length === 0 ? undefined : moreSvg(hidden.length)

    return (
      <Box flexDirection="row" flexWrap="nowrap" overflow="hidden" alignItems="center" gap="xs">
        {shown.map(p => (
          <Box key={p.key} flexShrink={0} flexDirection="row" alignItems="center" gap="xs">
            <Svg source={pillSvg(p)} alt={pillAlt(p)} width={pillPixels(p)} height={PILL_HEIGHT} />
            <Box display="none" hover={{ display: 'flex' }}>
              <Text dimColor wrap="truncate-end">
                {p.detail}
              </Text>
              {p.taskId === undefined ? null : (
                <Button
                  key={`stop-${p.key}`}
                  plain
                  label={say(asked.key === p.key && now - asked.at <= SURE_MS ? 'sure' : 'stop')}
                  onPress={() => pressStop($, p)}
                />
              )}
            </Box>
          </Box>
        ))}
        {more === undefined ? null : (
          <Box key="more" flexShrink={0} flexDirection="row" alignItems="center" gap="xs">
            <Svg source={more.source} alt={say('more', { n: hidden.length })} width={more.width} height={PILL_HEIGHT} />
            <Box display="none" hover={{ display: 'flex' }}>
              <Text dimColor wrap="truncate-end">
                {hidden.map(p => p.name).join(', ')}
              </Text>
            </Box>
          </Box>
        )}
      </Box>
    )
  })

  // The free space beside the message box: outlined pills, one a row, with no
  // panel behind them. Boxes and text alone draw there, and nothing hovers.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if ((await read($, place)) !== 'right') return next(e)

    const { now, pills, limitsShown } = await row($)
    const frame = FRAMES[Math.floor(now / 1000) % 4] ?? '◐'
    const fit = besideRows(pills, limitsShown, e.props.maxColumns, frame)

    if (fit === undefined) {
      // No room: the status line takes over at once.
      if (besideDrawnAt !== 0) {
        besideDrawnAt = 0
        soon($)
      }

      return next(e)
    }

    besideDrawnAt = now

    const { Box, Text } = $.ui.resolve(e)
    // On the terminal an outline costs two rows, more than the prompt has.
    const isTerminal = e.surface === 'terminal'
    const outline = isTerminal ? {} : { borderStyle: 'round', paddingX: 1 }
    // A limit with nothing to warn about stays quieter than the message box: grey
    // bar and time, and a dimmed outline. The terminal's `subtle` is too dark to read.
    const toneOf = (p: Pill) => termColor(p) ?? (isTerminal ? undefined : 'subtle')

    return (
      <Box flexDirection="column" alignItems="flex-start">
        {fit.rows.map(r => (
          <Box
            key={r.key}
            flexDirection="row"
            gap={1}
            {...outline}
            {...(isTerminal ? {} : { borderColor: toneOf(r.pill), borderDimColor: termColor(r.pill) === undefined })}
          >
            {r.mark === '' ? null : <Text color={toneOf(r.pill)}>{r.mark}</Text>}
            <Text bold>{r.name}</Text>
            {r.percent === '' ? null : <Text>{r.percent}</Text>}
            {r.time === '' ? null : <Text color={toneOf(r.pill)}>{r.time}</Text>}
          </Box>
        ))}
        {fit.hidden === 0 ? null : <Text dimColor>{`+${fit.hidden}`}</Text>}
      </Box>
    )
  })

  // `/pills above`, `below`, `right`: where the row sits; `/pills limits …`: when the
  // limits show; `/pills lang …`: the language. All kept for later sessions.
  on('command.run', { command: 'pills' }, async ($, e) => {
    const word = e.args.trim().toLowerCase().replace(/\s+/g, ' ')
    const answer = (text: string) => ({ text, isTextDisplayOnly: true }) as const

    if (word === 'above' || word === 'below' || word === 'right') {
      await update($, place, () => word)
      await $.store.set(PLACE_KEY, word).catch(() => undefined)
      soon($)

      return answer(`${say(word)} ${say('kept')}`)
    }

    const mode = /^limits(?:\s+(on|off|auto))?$/.exec(word)

    if (mode !== null) {
      const picked = mode[1] as LimitsMode | undefined

      if (picked !== undefined) {
        await update($, limitsMode, () => picked)
        await $.store.set(LIMITS_KEY, picked).catch(() => undefined)
        soon($)
      }

      return answer(`${say(picked ?? (await read($, limitsMode)))}\n/pills limits on | off | auto`)
    }

    const told = /^notify(?:\s+(on|all|off))?$/.exec(word)

    if (told !== null) {
      const picked = told[1] as NotifyMode | undefined

      if (picked !== undefined) {
        await update($, notifyMode, () => picked)
        await $.store.set(NOTIFY_KEY, picked).catch(() => undefined)
      }

      const says = { on: 'notifyOn', all: 'notifyAll', off: 'notifyOff' } as const

      return answer(`${say(says[picked ?? (await read($, notifyMode))])}\n/pills notify on | all | off`)
    }

    const commands = /^commands(?:\s+(on|off))?$/.exec(word)

    if (commands !== null) {
      if (commands[1] !== undefined) {
        const isOn = commands[1] === 'on'

        await update($, waited, () => isOn)
        await $.store.set(WAITED_KEY, commands[1]).catch(() => undefined)
        if (!isOn) await update($, work, t => ({ ...t, shells: t.shells.filter(s => s.isWaited !== true) }))
        soon($)
      }

      return answer(`${say((await read($, waited)) ? 'waitedOn' : 'waitedOff')}\n/pills commands on | off`)
    }

    const stop = /^(?:stop|list)(?:\s+(\d+))?$/.exec(word)

    if (stop !== null) {
      const { pills } = await row($)
      const running = pills.filter(p => p.taskId !== undefined)

      if (running.length === 0) return answer(say('idle'))

      const picked = stop[1] === undefined ? undefined : running[Number(stop[1]) - 1]

      if (picked?.taskId !== undefined) {
        return answer(say((await stopTask($, picked.taskId)) ? 'stopped' : 'notStopped', { name: picked.name }))
      }

      return answer(
        [...running.map((p, i) => `${i + 1}. ${pillAlt(p)}\n   ${p.detail}`), `${say('stop')}: /pills stop ${running.length === 1 ? '1' : `<1-${running.length}>`}`].join('\n'),
      )
    }

    const lang = /^lang(?:uage)?(?:\s+(.+))?$/.exec(word)

    if (lang !== null) {
      const picked = lang[1] === 'auto' ? 'auto' : languageOf(lang[1])

      if (picked === undefined) {
        const codes = Object.keys(LANGUAGES).join(', ')

        return answer(lang[1] === undefined ? `/pills lang auto | ${codes}` : `${say('noLanguage')} ${codes}`)
      }

      await $.store.set(LANGUAGE_KEY, picked).catch(() => undefined)
      speak(picked === 'auto' ? await pickLanguage($) : picked)
      await registerCommand($).catch(() => undefined)
      soon($)

      return answer(`${say('language')} ${say('kept')}`)
    }

    const usage = await $.session.usage().catch(() => undefined)
    const spent = usage?.cost?.usd
    const filled = usage?.context?.percent

    return answer(
      [
        say(await read($, place)),
        `${say('place')}: /pills above | below | right`,
        `${say('limits')}: /pills limits on | off | auto`,
        `${say('waited')}: /pills commands on | off`,
        `${say('notify')}: /pills notify on | all | off`,
        `${say('stop')}: /pills stop`,
        `${say('languages')}: /pills lang auto | it | es | fr | de | …`,
        ...(filled === undefined ? [] : [say('used', { name: say('context'), percent: `${Math.floor(filled)}%` })]),
        ...(spent === undefined ? [] : [say('cost', { usd: dollars(spent) })]),
      ].join('\n'),
    )
  })

  // A workflow starts: its name and phases, its run and task ids.
  on('tool.call', { tool: 'Workflow' }, async ($, e, next) => {
    let meta: { name?: string; phases: string[] } = { phases: [] }

    try {
      meta = parseMeta(typeof e.script === 'string' ? e.script : '')
    } catch {
      meta = { phases: [] }
    }

    const ran = await next(e)

    try {
      if (ran.deny !== undefined || ran.isError === true || ran.result === undefined) return ran

      const r = ran.result as {
        taskId?: string
        runId?: string
        workflowName?: string
        transcriptDir?: string
        scriptPath?: string
      }

      if (typeof r.taskId !== 'string' || r.taskId === '') return ran

      if (meta.phases.length === 0 && typeof r.scriptPath === 'string') {
        meta = parseMeta(await $.fs.read(r.scriptPath).catch(() => ''))
      }

      const now = await $.clock.now()
      const runId = typeof r.runId === 'string' && r.runId !== '' ? r.runId : r.taskId
      const taskId = r.taskId
      const name =
        r.workflowName ?? meta.name ?? (typeof e.name === 'string' ? e.name : undefined) ?? 'workflow'
      const usualMs = usual(await readHistory($), historyKey('wf', name))

      await update($, work, t =>
        withWorkflow(
          // The session's list may have named this run before its call answered.
          { ...t, workflows: t.workflows.filter(w => w.taskId !== taskId || w.runId === runId) },
          runId,
          () => ({ runId, name, phases: [], startedAt: now, isExactStart: true, agents: {} }),
          w => ({
            ...w,
            taskId,
            name,
            phases: meta.phases.length > 0 ? meta.phases : w.phases,
            ...(typeof r.transcriptDir === 'string' ? { transcriptDir: r.transcriptDir } : {}),
            ...(usualMs === undefined ? {} : { usualMs }),
          }),
        ),
      )
      soon($)
    } catch {
      // The run still goes on; the band shows less.
    }

    return ran
  }).catch(($, e, next) => next(e))

  // A workflow's agent starts.
  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)
    const wf = e.workflow

    try {
      if (wf === undefined || wf.runId === '' || spawned.deny !== undefined) return spawned

      const agentId = spawned.agentId

      if (agentId === undefined) return spawned

      const now = await $.clock.now()
      const runId = wf.runId

      await update($, work, t =>
        withWorkflow(
          t,
          runId,
          () => ({ runId, name: 'workflow', phases: [], startedAt: now, isExactStart: true, agents: {} }),
          w => ({ ...w, agents: { ...w.agents, [agentId]: { isDone: false } } }),
        ),
      )
      soon($)
    } catch {
      // Counted at the next start or end.
    }

    return spawned
  }).catch(($, e, next) => next(e))

  // An agent's run ends: a workflow's agent is done.
  on('turn.complete', async ($, e, next) => {
    const agentId = e.agentId

    // An interrupted turn too: Claude is no longer at its list.
    if (agentId === undefined) await update($, isTurn, () => false).catch(() => undefined)

    try {
      if (agentId !== undefined) {
        const t = await read($, work)

        if (t.workflows.some(w => w.agents[agentId] !== undefined)) {
          const now = await $.clock.now()

          await update($, work, t2 => ({
            ...t2,
            workflows: t2.workflows.map(w => {
              const had = w.agents[agentId]

              return had === undefined || had.isDone
                ? w
                : { ...w, agents: { ...w.agents, [agentId]: { ...had, isDone: true, doneAt: now } } }
            }),
          }))
        }

        soon($)
      }
    } catch {
      // The tick catches up.
    }

    return next(e)
  })

  // A command Claude waits for, once it is allowed to run: Code Mode's scripts run theirs this way too.
  // A subagent's is left to the subagent's own pill.
  on('tool.run', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    const id = e.tool_use_id
    let isTracked = false

    try {
      const now = await $.clock.now()

      beganAt.set(id, now)

      if (e.run_in_background !== true && e.agentId === undefined && (await read($, waited))) {
        const shell = await newShell($, id, typeof e.command === 'string' ? e.command : '', now)

        outputsBefore.set(id, await outputNames($))
        await update($, work, t => ({ ...t, shells: [...t.shells, { ...shell, isWaited: true }] }))
        ensureTimer($)
        isTracked = true
      }
    } catch {
      // It runs all the same, with no pill.
    }

    let ran: Awaited<ReturnType<typeof next>> | undefined

    try {
      ran = await next(e)

      return ran
    } finally {
      if (isTracked) {
        await endWaited($, id, ran).catch(() => undefined)
        soon($)
      }
    }
  }).catch(($, e, next) => next(e))

  // A shell command goes to the background (run_in_background, or ctrl+b).
  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    const ran = await next(e)

    try {
      if (ran.deny !== undefined || ran.isError === true || ran.result === undefined) return ran

      const id = (ran.result as { backgroundTaskId?: string }).backgroundTaskId

      if (typeof id !== 'string' || id === '') return ran

      const now = await $.clock.now()
      const command = typeof e.command === 'string' ? e.command : ''
      const outputFile = outputFileOf(ran.result, ran.text)
      // One that Claude waited for first, and that then went on by itself, began before.
      const shell: TrackedShell = {
        ...(await newShell($, id, command, beganAt.get(e.tool_use_id) ?? now)),
        ...(outputFile === undefined ? {} : { outputFile }),
      }

      if (outputFile !== undefined) outputDir = outputFile.replace(/[\\/][^\\/]*$/, '')

      await update($, work, t =>
        t.shells.some(s => s.id === id) ? t : { ...t, shells: [...t.shells, shell] },
      )
      soon($)
    } catch {
      // Found again at the next turn's end.
    } finally {
      beganAt.delete(e.tool_use_id)
    }

    return ran
  }).catch(($, e, next) => next(e))

  // Claude, or an agent, keeps its task list: how much of it is done.
  on('tool.call', { tool: ['TodoWrite', 'TaskCreate', 'TaskUpdate'] }, async ($, e, next) => {
    const ran = await next(e)

    try {
      if (ran.deny === undefined && ran.isError !== true) {
        const now = await $.clock.now()
        const owner = e.agentId ?? ''

        await update($, plans, all => takePlan(all, owner, e.tool, e, ran.result, now))
        if (owner === '') await update($, isTurn, () => true)
        soon($)
      }
    } catch {
      // The next change of the list says it again.
    }

    return ran
  }).catch(($, e, next) => next(e))

  // Claude stops a background task: it goes, with no ✓.
  on('tool.call', { tool: 'TaskStop' }, async ($, e, next) => {
    const ran = await next(e)

    try {
      const id = e.task_id ?? e.shell_id

      if (ran.deny === undefined && ran.isError !== true && typeof id === 'string') {
        await update($, work, t => dropTasks(t, new Set([id])))
        soon($)
      }
    } catch {
      // The notification ends it too.
    }

    return ran
  }).catch(($, e, next) => next(e))

  // A background task's end reaches the session: its pill turns green if it
  // ended well, red if it failed, then goes; how long it took is kept for the next run.
  on('prompt.submit', async ($, e, next) => {
    await update($, isTurn, () => true).catch(() => undefined)

    try {
      if (e.origin?.kind === 'task-notification') {
        const ended = endedTasks(e.text)

        if (ended.length > 0) {
          const now = await $.clock.now()
          const t = await read($, work)
          const durations: Array<readonly [string, number]> = []
          const done: FinishedPill[] = []

          for (const x of ended) {
            const isFailed = x.status === 'failed'

            // Stopped on purpose: it goes, with no mark.
            if (!isFailed && x.status !== 'completed') continue

            const past = (t.gone ?? []).find(g => g.shell?.id === x.id || g.workflow?.taskId === x.id)
            const shell = t.shells.find(s => s.id === x.id) ?? past?.shell
            const run = t.workflows.find(w => w.taskId === x.id) ?? past?.workflow
            const mark = isFailed
              ? { at: now, isFailed, ...(x.exitCode === undefined ? {} : { exitCode: x.exitCode }) }
              : { at: now }
            const endedAt = past?.at ?? now

            if (shell !== undefined) {
              done.push({ key: `c-${shell.id}`, name: clip(commandName(shell.command), NAME_MAX), start: shell.startedAt, ...mark })

              if (!isFailed && shell.isExactStart && sleepMs(shell.command) === undefined) {
                durations.push([historyKey('cmd', shell.command), endedAt - shell.startedAt])
              }
            }

            if (run !== undefined) {
              done.push({ key: `w-${run.runId}`, name: clip(run.name, NAME_MAX), start: run.startedAt, ...mark })

              if (!isFailed && run.isExactStart) durations.push([historyKey('wf', run.name), endedAt - run.startedAt])
            }
          }

          await update($, work, t2 => withFinished(dropTasks(t2, new Set(ended.map(x => x.id))), done, now))
          soon($)
          await tell($, done)

          if (durations.length > 0) await saveDurations($, durations).catch(() => undefined)
        }
      }
    } catch {
      // classic.Stop's list settles it.
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // At each turn's end the session lists what is still in flight.
  on('classic.Stop', async ($, e, next) => {
    await update($, isTurn, () => false).catch(() => undefined)

    try {
      const listed = e.background_tasks

      if (Array.isArray(listed)) {
        const now = await $.clock.now()

        await update($, work, t => reconcile(t, listed, now))
        soon($)
      }
    } catch {
      // The tracker keeps what the events said.
    }

    return next(e)
  }).catch(($, e, next) => next(e))
}
