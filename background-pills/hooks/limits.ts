// The plan's limits, from the figures Claude Code hands its mods: how much of
// the 5-hour and the weekly window is used, when each starts over, and whether
// the 5-hour one, at the pace so far, ends before the work that is running.

import type { Limits, LimitWindow } from '../types'

export const NO_LIMITS: Limits = { windows: [], samples: [] }

export const WARN_AT = 80
export const ALERT_AT = 95

const MINUTE = 60_000
const FIVE_HOURS = 300 * MINUTE
/** How far back the pace is read, and the least that says anything. */
const PACE_MS = 30 * MINUTE
const PACE_MIN_MS = 5 * MINUTE
const WINDOW_MIN_MS = 15 * MINUTE

type Reading = { kind: string; percentUsed: number; resetsAt?: string }

/** A new reading of the limits, with the 5-hour one's last half hour kept for its pace. */
export function takeLimits(before: Limits, readings: readonly Reading[], now: number): Limits {
  const windows: LimitWindow[] = []

  for (const kind of ['five_hour', 'seven_day'] as const) {
    const r = readings.find(x => x.kind === kind)

    if (r === undefined || !Number.isFinite(r.percentUsed)) continue

    const reset = r.resetsAt === undefined ? Number.NaN : Date.parse(r.resetsAt)

    windows.push({ kind, percentUsed: r.percentUsed, ...(Number.isFinite(reset) ? { resetsAt: reset } : {}) })
  }

  const five = windows.find(w => w.kind === 'five_hour')

  if (five === undefined) return { windows, samples: [] }

  const was = before.windows.find(w => w.kind === 'five_hour')
  const last = before.samples[before.samples.length - 1]
  // Less used than before, or a reset time that moved on: a new window.
  const isNew =
    (last !== undefined && five.percentUsed < last.used) ||
    Math.abs((five.resetsAt ?? 0) - (was?.resetsAt ?? five.resetsAt ?? 0)) > PACE_MS
  const kept = isNew ? [] : before.samples.filter(s => now - s.at <= PACE_MS && s.at < now)

  return { windows, samples: [...kept.slice(-59), { at: now, used: five.percentUsed }] }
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

/** `12m`, `2h 10m`, `3d 4h`: time to a reset, rounded up to the minute. */
export function until(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / MINUTE))

  if (minutes < 60) return `${minutes}m`

  const hours = Math.floor(minutes / 60)

  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`
}
