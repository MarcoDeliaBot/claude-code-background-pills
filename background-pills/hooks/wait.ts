// How long a command waits, when waiting is all it does. A loop, a variable or
// any real work in it means its length is not known from its words.

type Item = { text: string; op: string }

/** The command cut at its operators, quotes respected; undefined for syntax not read here. */
function split(command: string): Item[] | undefined {
  const items: Item[] = []
  let text = ''
  let quote = ''

  const push = (op: string) => {
    items.push({ text: text.trim(), op })
    text = ''
  }

  for (let i = 0; i < command.length; i++) {
    const c = command[i] ?? ''
    const next = command[i + 1] ?? ''

    if (quote !== '') {
      if (quote === '"' && (c === '`' || (c === '$' && next === '('))) return undefined
      if (quote === '"' && c === '\\') text += command[i++] ?? ''
      else if (c === quote) quote = ''

      text += command[i] ?? ''
      continue
    }

    if (c === '"' || c === "'") {
      quote = c
      text += c
    } else if ('(){}`'.includes(c)) return undefined
    else if (c === '\\') {
      if (next !== '\n') text += c + next
      i++
    } else if (c === '#' && /(?:^|\s)$/.test(text)) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++
    } else if (c === '&' && (/>$/.test(text) || next === '>')) text += c
    else if ((c === '&' || c === '|') && next === c) {
      push(c + c)
      i++
    } else if (c === ';' || c === '\n' || c === '&' || c === '|') push(c === '\n' ? ';' : c)
    else text += c
  }

  if (quote !== '') return undefined

  push(';')

  return items
}

const UNITS: Record<string, number> = { '': 1000, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }

/** How long one simple command takes: its wait, 0 for one that only prints or lists, else undefined. */
function simple(raw: string): number | undefined {
  const text = raw.replace(/\s+(?:\d|&)?>{1,2}\s*(?:&\d|\S+)/g, '').trim()

  if (/^(?:"[^"]*"|'[^']*')$/.test(text)) return 0 // PowerShell prints a bare string
  if (/^(?:echo|printf|true|:|date|pwd|ls|Write-(?:Host|Output)|Get-Date)(?:\s|$)/i.test(text)) return 0

  const sleep = /^sleep((?:\s+\d+(?:\.\d+)?[smhd]?)+)$/.exec(text)

  if (sleep !== null) {
    return (sleep[1] ?? '')
      .trim()
      .split(/\s+/)
      .reduce((sum, x) => sum + Number.parseFloat(x) * (UNITS[x.replace(/[\d.]/g, '')] ?? 0), 0)
  }

  const shell = /^(?:Start-Sleep|sleep)(?:\s+-(Seconds|Milliseconds|ms|s|m))?\s+(\d+(?:\.\d+)?)$/i.exec(text)

  if (shell !== null) return Number(shell[2]) * (/^m/i.test(shell[1] ?? '') ? 1 : 1000)

  const timeout = /^timeout(?:\.exe)?\s+\/t\s+(\d+)(?:\s+\/nobreak)?$/i.exec(text)

  return timeout === null ? undefined : Number(timeout[1]) * 1000
}

/**
 * How long a command takes, when it is made of waits alone (and of what prints a
 * word around them); undefined for any other. Waits side by side (`&`, `|`)
 * count once, the longest.
 */
export function sleepMs(command: string): number | undefined {
  const items = split(command)

  if (items === undefined) return undefined

  /** The time reached, and the latest end among what runs in the background. */
  let at = 0
  let backgroundEnd = 0
  /** The `&&` chain being read, and the pipe at its end. */
  let chain = 0
  let pipe = 0
  let isAlternative = false

  for (const [i, { text, op }] of items.entries()) {
    if (text === '') {
      // Nothing between two operators: an empty line, or syntax not read here.
      if (op === ';' && chain === 0 && pipe === 0) continue
      return undefined
    }

    if (text === 'wait') {
      if (op !== ';' && op !== '&&') return undefined
      // `a & b && wait`: the chain so far comes first.
      at = Math.max(at + chain, backgroundEnd)
      chain = 0
      continue
    }

    const ms = simple(text)

    if (ms === undefined) return undefined
    // `sleep 5 || sleep 9`: the second runs only if the first fails.
    if (isAlternative && ms > 0) return undefined

    pipe = Math.max(pipe, ms)

    if (op === '|') continue

    chain += pipe
    pipe = 0
    isAlternative = op === '||'

    if (op === '&&' || op === '||') {
      if (i === items.length - 1) return undefined
      continue
    }

    if (op === '&') backgroundEnd = Math.max(backgroundEnd, at + chain)
    else at += chain

    chain = 0
  }

  at += chain

  return at > 0 ? Math.round(at) : undefined
}
