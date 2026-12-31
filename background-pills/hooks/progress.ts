// How far a command is, from what it prints. Each reader knows the shape one
// program writes when its output goes to a file; the last line any of them
// knows wins. Nothing else is taken for progress: «85% coverage» is not.

export type Reading = {
  /** 0..1, the program's own figure. */
  fraction: number
  /** What it counts, when it says: `340/1200`. */
  count?: string
  /** The time left the program itself gives. */
  leftMs?: number
}

const LINES = 200
const PERCENT = '(\\d{1,3}(?:\\.\\d+)?)\\s?%'

function percent(text: string | undefined): number {
  return Number(text) / 100
}

function whole(text: string | undefined): number {
  return Number((text ?? '').replace(/[,.](?=\d{3}\b)/g, ''))
}

/** `n` of `m`; `isStarting` when the program says which one it begins, not which it ended. */
function part(n: string | undefined, m: string | undefined, isStarting = false): Reading | undefined {
  const [a, b] = [whole(n), whole(m)]

  if (!(b > 0) || a > b) return undefined

  return { fraction: (isStarting ? Math.max(0, a - 1) : a) / b, count: `${a}/${b}` }
}

/** `01:02`, `1:02:03`, `1m2s`, `12s`; undefined for `?` and `--:--:--`. */
export function duration(text: string | undefined): number | undefined {
  if (text === undefined) return undefined
  if (/^\d+(?::\d+){1,2}(?:\.\d+)?$/.test(text)) {
    return text.split(':').reduce((sum, x) => sum * 60 + Number(x), 0) * 1000
  }

  const m = /^(?:(\d+)d)?\s?(?:(\d+)h)?\s?(?:(\d+)m)?\s?(?:(\d+(?:\.\d+)?)s)?$/.exec(text)

  if (m === null || text === '') return undefined

  return (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 60 + Number(m[4] ?? 0)) * 1000
}

function timed(fraction: number, left: string | undefined, count?: string): Reading {
  const leftMs = duration(left)

  return { fraction, ...(count === undefined ? {} : { count }), ...(leftMs === undefined ? {} : { leftMs }) }
}

type Reader = readonly [RegExp, (m: RegExpExecArray, before: readonly string[]) => Reading | undefined]

const READERS: readonly Reader[] = [
  // tqdm, and what draws like it: Hugging Face, many training scripts.
  [/(\d{1,3})%\|[^|]*\|\s*(\S+?)\/(\S+)\s+\[[\d:]+<([\d:?]+)/, m => timed(percent(m[1]), m[4], `${m[2]}/${m[3]}`)],
  // Keras: a step of the epoch, inside the epochs.
  [
    /^\s*(\d+)\/(\d+)\s+(?:[━=]|\[[=>.]+\])/,
    (m, before) => {
      const step = part(m[1], m[2])
      const epoch = /^Epoch (\d+)\/(\d+)/.exec(before.findLast(x => /^Epoch \d+\/\d+/.test(x)) ?? '')

      if (step === undefined || epoch === null) return step

      return { fraction: (Number(epoch[1]) - 1 + step.fraction) / Number(epoch[2]), count: `${epoch[1]}/${epoch[2]}` }
    },
  ],
  // pytest, alone or with workers.
  [/\[\s*(\d{1,3})%\]\s*$/, m => ({ fraction: percent(m[1]) })],
  [/^\[gw\d+\]\s+\[\s*(\d{1,3})%\]/, m => ({ fraction: percent(m[1]) })],
  // make with CMake.
  [/^\[\s*(\d{1,3})%\]\s/, m => ({ fraction: percent(m[1]) })],
  // ninja, Bazel, Playwright's lines; yarn's few steps, each named as it starts.
  [/^\s*\[\s*([\d,]+)\s*\/\s*([\d,]+)\s*\]/, m => part(m[1], m[2], whole(m[2]) <= 10)],
  // cargo with its bar.
  [/^\s*Building \[[=> ]*\]\s+(\d+)\/(\d+)/, m => part(m[1], m[2])],
  // Docker's plain output: `#8 [build 3/7] RUN …`, stage by stage.
  [
    /^#\d+ \[(?:\S+ )*\d+\/\d+\] /,
    (m, before) => {
      const stages = new Map<string, [number, number]>()

      for (const line of [...before, m.input]) {
        const s = /^#\d+ \[((?:\S+ )*)(\d+)\/(\d+)\] /.exec(line)

        if (s !== null) stages.set(s[1] ?? '', [Math.max(Number(s[2]), stages.get(s[1] ?? '')?.[0] ?? 0), Number(s[3])])
      }

      const all = [...stages.values()]

      return part(String(all.reduce((n, s) => n + s[0], 0)), String(all.reduce((n, s) => n + s[1], 0)), true)
    },
  ],
  // git, when asked for its progress.
  [
    /^(?:remote: )?(?:Counting objects|Compressing objects|Receiving objects|Resolving deltas|Writing objects|Updating files|Filtering content):\s+(\d{1,3})% \((\d+)\/(\d+)\)/,
    m => part(m[2], m[3]),
  ],
  // curl's table, then its bar.
  [
    /^\s*(\d{1,3})\s+([\d.]+[kMGTP]?)\s+\d{1,3}\s+[\d.]+[kMGTP]?\s+\d{1,3}\s+[\d.]+[kMGTP]?\s+\S+\s+\S+\s+[\d:-]+\s+[\d:-]+\s+([\d:-]+)\s+\S+\s*$/,
    m => (Number.parseFloat(m[2] ?? '0') === 0 ? undefined : timed(percent(m[1]), m[3])),
  ],
  [new RegExp(`^[#=O>\\-\\s]*[#=]\\s*${PERCENT}\\s*$`), m => ({ fraction: percent(m[1]) })],
  // wget, to a file and with its bar.
  [/^\s*\d+[KMG]?\s[.,\s]*\.\s+(\d{1,3})%\s+\S+\s+(\S+)\s*$/, m => timed(percent(m[1]), m[2])],
  [/\s(\d{1,3})%\[[=+> ]*\].*?(?:eta\s+(.+?))?\s*$/, m => timed(percent(m[1]), m[2])],
  // yt-dlp, rclone, rsync.
  [new RegExp(`^\\[download\\]\\s+${PERCENT} of .*?(?:ETA\\s+(\\S+))?\\s*$`), m => timed(percent(m[1]), m[2])],
  [new RegExp(`^\\s*Transferred:\\s.*,\\s*${PERCENT},.*?(?:ETA\\s+(\\S+))?\\s*$`), m => timed(percent(m[1]), m[2])],
  [
    /^\s*[\d,.]+[KMGT]?\s+(\d{1,3})%\s+\S+\/s\s+([\d:]+)(?:\s+\(.*to-chk=(\d+)\/(\d+)\))?/,
    m => (m[4] === undefined ? timed(percent(m[1]), m[2]) : part(String(Number(m[4]) - Number(m[3])), m[4])),
  ],
  // webpack, Next.js, Gradle.
  [/\[webpack\.Progress\]\s+(\d{1,3})%/, m => ({ fraction: percent(m[1]) })],
  [/Generating static pages.*\((\d+)\/(\d+)\)/, m => part(m[1], m[2])],
  [/^<[=-]+>\s+(\d{1,3})%\s+(?:EXECUTING|CONFIGURING|INITIALIZING)/, m => ({ fraction: percent(m[1]) })],
  // 7-Zip, robocopy, and scripts that print the percent alone or say what it is.
  [new RegExp(`^\\s*${PERCENT}(?:\\s+\\d+)?(?:\\s+[-+UT=]\\s.*)?\\s*$`), m => ({ fraction: percent(m[1]) })],
  [new RegExp(`\\bprogress\\b[^%\\d]{0,12}${PERCENT}`, 'i'), m => ({ fraction: percent(m[1]) })],
  [new RegExp(`(?:^|\\s)${PERCENT} (?:complete|completed|done)\\b`, 'i'), m => ({ fraction: percent(m[1]) })],
  [/^\W*(?:processed|completed|finished|done)\s*:?\s*([\d,]+)\s*(?:\/|of)\s*([\d,]+)\b/i, m => part(m[1], m[2])],
  [
    /^\W*(?:step|epoch|batch|processing|file|chunk|item|page|frame|iteration|iter|task|test)s?\s*:?\s*#?([\d,]+)\s*(?:\/|\s+of\s+)\s*([\d,]+)\b/i,
    m => part(m[1], m[2], true),
  ],
]

/**
 * How a background command ended, from the line Claude Code writes under its
 * output: its exit code, `killed`, or undefined while it runs.
 */
export function endOf(text: string): number | 'killed' | undefined {
  const m = /(?:^|\n)\[(?:exited with code (-?\d+)|(killed))\]\s*$/.exec(text)

  return m === null ? undefined : m[2] === undefined ? Number(m[1]) : 'killed'
}

/** Runners that say how many tests there are first, then one line for each. */
function countedTests(lines: readonly string[]): Reading | undefined {
  const at = lines.findLastIndex(x => /^running \d+ tests?$/i.test(x.trim()) || /^Running \d+ tests? using \d+ worker/.test(x))

  if (at < 0) return undefined

  const total = /\d+/.exec(lines[at] ?? '')?.[0]
  const after = lines.slice(at + 1)

  // Its summary is there: that round is over.
  if (after.some(x => /^test result: |^\s+\d+ passed\b/.test(x))) return undefined

  const done = after.filter(x => /^test .+ \.\.\. \S/.test(x) || /^\s+\S+\s+\d+ .*›/.test(x)).length

  return done === 0 ? undefined : part(String(Math.min(done, Number(total))), total)
}

/** ffmpeg: where it is, out of how long its longest input lasts. */
function encoded(lines: readonly string[], head: string): Reading | undefined {
  const at = lines.findLastIndex(x => /\btime=\d+:\d+:\d+/.test(x))

  if (at < 0 || lines.slice(at + 1).some(x => /^(?:\[out#|video:)/.test(x))) return undefined

  const lengths = [...`${head}\n${lines.join('\n')}`.matchAll(/\bDuration: (\d+:\d+:\d+(?:\.\d+)?)/g)].map(m => duration(m[1]) ?? 0)
  const total = Math.max(0, ...lengths)
  const now = duration(/\btime=(\d+:\d+:\d+(?:\.\d+)?)/.exec(lines[at] ?? '')?.[1])

  return total === 0 || now === undefined ? undefined : { fraction: Math.min(1, now / total) }
}

/** What Windows Terminal and others are told: `ESC ] 9 ; 4 ; 1 ; 45`. */
const SIGNAL = /\u001b\]9;4;([0-4])(?:;(\d{1,3}))?/g
const CODES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?)/g

/**
 * How far the command that printed this is, or undefined when nothing says so.
 * `text` is all of it, or its end when it is long; `head` is then its start.
 */
export function readProgress(text: string, head = ''): Reading | undefined {
  const signal = [...text.matchAll(SIGNAL)].pop()

  if (signal?.[1] === '1' && signal[2] !== undefined) return { fraction: Math.min(1, percent(signal[2])) }

  // Bars are redrawn over one line, after a return or, in some, after deletes.
  const lines = text.replace(CODES, '').split(/\r\n|\r|\n|\u0008+/).filter(x => x.trim() !== '')
  const counted = countedTests(lines) ?? encoded(lines, head)

  if (counted !== undefined) return counted

  for (let i = lines.length - 1; i >= Math.max(0, lines.length - LINES); i--) {
    const line = (lines[i] ?? '').slice(0, 400)

    for (const [shape, read] of READERS) {
      const m = shape.exec(line)
      const reading = m === null ? undefined : read(m, lines.slice(0, i))

      if (reading === undefined || !(reading.fraction >= 0 && reading.fraction <= 1)) continue

      // That part ended and the command went on: its figure says nothing now.
      return reading.fraction >= 1 && i < lines.length - 1 ? undefined : reading
    }
  }

  return undefined
}
