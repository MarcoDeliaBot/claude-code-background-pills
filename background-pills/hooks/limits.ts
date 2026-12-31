// The plan's limits, from the figures Claude Code hands its mods: how much of
// the 5-hour and the weekly window is used, when each starts over, and whether
// one of them, at the pace so far, ends before the work that is running.

import { say } from './lang'
import type { Limits, LimitWindow } from '../types'

export const NO_LIMITS: Limits = { windows: [], samples: [] }

export const WARN_AT = 80
export const ALERT_AT = 95

const MINUTE = 60_000
const FIVE_HOURS = 300 * MINUTE
const DAY = 24 * 60 * MINUTE
const WEEK = 7 * DAY
/** How far back the pace is read, and the least that says anything. */
const PACE_MS = 30 * MINUTE
const PACE_MIN_MS = 5 * MINUTE
const WINDOW_MIN_MS = 15 * MINUTE

type Reading = { kind: string; percentUsed: number; resetsAt?: string }

/** A new reading of the limits, with the last half hour of each kept for its pace. */
export function takeLimits(before: Limits, readings: readonly Reading[], now: number): Limits {
  const windows: LimitWindow[] = []

  for (const kind of ['five_hour', 'seven_day'] as const) {
    const r = readings.find(x => x.kind === kind)

    if (r === undefined || !Number.isFinite(r.percentUsed)) continue

    const reset = r.resetsAt === undefined ? Number.NaN : Date.parse(r.resetsAt)

    windows.push({ kind, percentUsed: r.percentUsed, ...(Number.isFinite(reset) ? { resetsAt: reset } : {}) })
  }

  const week = samplesOf(before, before.week ?? [], windows, 'seven_day', now)

  return {
    windows,
    samples: samplesOf(before, before.samples, windows, 'five_hour', now),
    ...(week.length === 0 ? {} : { week }),
  }
}

/** One window's readings of the last half hour, the new one added. */
function samplesOf(
  before: Limits,
  samples: Limits['samples'],
  windows: readonly LimitWindow[],
  kind: LimitWindow['kind'],
  now: number,
): Limits['samples'] {
  const w = windows.find(x => x.kind === kind)

  if (w === undefined) return []

  const was = before.windows.find(x => x.kind === kind)
  const last = samples[samples.length - 1]
  // Less used than before, or a reset time that moved on: a new window.
  const isNew =
    (last !== undefined && w.percentUsed < last.used) ||
    Math.abs((w.resetsAt ?? 0) - (was?.resetsAt ?? w.resetsAt ?? 0)) > PACE_MS
  const kept = isNew ? [] : samples.filter(s => now - s.at <= PACE_MS && s.at < now)

  return [...kept.slice(-59), { at: now, used: w.percentUsed }]
}

/**
 * The limits an earlier session left in the store, for a new one to show until
 * its first response brings its own. Windows past their reset are left out, and
 * so are those with no reset time: nothing says whether they still hold.
 */
export function rememberedLimits(kept: unknown, now: number): Limits | undefined {
  if (typeof kept !== 'object' || kept === null) return undefined

  const { at, windows } = kept as { at?: unknown; windows?: unknown }

  if (typeof at !== 'number' || at > now || !Array.isArray(windows)) return undefined

  const live = (windows as Array<Partial<LimitWindow> | null>).filter(
    (w): w is LimitWindow =>
      (w?.kind === 'five_hour' || w?.kind === 'seven_day') &&
      typeof w.percentUsed === 'number' &&
      typeof w.resetsAt === 'number' &&
      w.resetsAt > now,
  )

  return live.length === 0 ? undefined : { windows: live, samples: [], readAt: at }
}

/** The windows still running: one past its reset waits for a fresh reading. */
export function liveWindows(l: Limits, now: number): LimitWindow[] {
  return l.windows.filter(w => w.resetsAt === undefined || w.resetsAt > now)
}

/**
 * When the 5-hour limit runs out at the pace so far (an estimate), or undefined
 * when it lasts to its reset or too little is known.
 */
export function runsOutAt(l: Limits, now: number): number | undefined {
  const five = liveWindows(l, now).find(w => w.kind === 'five_hour')
  const first = l.samples[0]
  const last = l.samples[l.samples.length - 1]

  if (five === undefined || first === undefined || last === undefined) return undefined
  if (five.percentUsed >= 100) return now

  const span = last.at - first.at
  let pace: number | undefined

  if (span >= PACE_MIN_MS) pace = (last.used - first.used) / span
  else if (five.resetsAt !== undefined) {
    const elapsed = last.at - (five.resetsAt - FIVE_HOURS)

    if (elapsed >= WINDOW_MIN_MS) pace = last.used / elapsed
  }

  if (pace === undefined || pace <= 0) return undefined

  const out = Math.max(now, last.at + (100 - last.used) / pace)

  return five.resetsAt !== undefined && out >= five.resetsAt ? undefined : out
}

/**
 * When the weekly limit runs out (an estimate), or undefined when it lasts to
 * its reset or too little is known. Its pace is that of the whole week so far,
 * once a day of it has passed: half an hour of hard work says little about a
 * week. `isSoon` asks about the work running now, and takes the last half hour
 * when that is faster.
 */
export function weekRunsOutAt(l: Limits, now: number, isSoon = false): number | undefined {
  const w = liveWindows(l, now).find(x => x.kind === 'seven_day')
  const samples = l.week ?? []
  const first = samples[0]
  const last = samples[samples.length - 1]

  if (w === undefined || first === undefined || last === undefined) return undefined
  if (w.percentUsed >= 100) return now

  const elapsed = w.resetsAt === undefined ? 0 : last.at - (w.resetsAt - WEEK)
  const span = last.at - first.at
  const rise = last.used - first.used
  let pace = elapsed >= DAY ? last.used / elapsed : 0

  // The figure moves by whole points: one step alone is no pace.
  if (isSoon && span >= PACE_MIN_MS && rise >= 2) pace = Math.max(pace, rise / span)
  if (pace <= 0) return undefined

  const out = Math.max(now, last.at + (100 - last.used) / pace)

  return w.resetsAt !== undefined && out >= w.resetsAt ? undefined : out
}

/** The limit that ends first, for work running now. */
export function firstToRunOut(l: Limits, now: number): { name: string; at: number } | undefined {
  const five = runsOutAt(l, now)
  const week = weekRunsOutAt(l, now, true)

  if (week !== undefined && (five === undefined || week < five)) return { name: say('weekLong'), at: week }

  return five === undefined ? undefined : { name: say('fiveLong'), at: five }
}

/** `12m`, `2h 10m`, `3d 4h`: time to a reset, rounded up to the minute. */
export function until(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE))

  const [d, h, m] = [say('d'), say('h'), say('m')]

  if (minutes < 60) return `${minutes}${m}`

  const hours = Math.floor(minutes / 60)

  return hours < 24 ? `${hours}${h} ${minutes % 60}${m}` : `${Math.floor(hours / 24)}${d} ${hours % 24}${h}`
}
