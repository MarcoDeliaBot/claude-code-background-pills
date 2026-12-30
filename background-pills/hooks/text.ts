// Text measured and cut by whole characters: an emoji is one, a Chinese or
// Japanese character takes two cells, and codes no picture may hold are gone.

type Segmenter = { segment: (text: string) => Iterable<{ segment: string }> }

function segmenter(): Segmenter | undefined {
  try {
    return new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  } catch {
    return undefined
  }
}

const SEGMENTER = segmenter()

/** The characters as a person counts them: an emoji with its modifiers is one. */
export function characters(text: string): string[] {
  return SEGMENTER === undefined ? Array.from(text) : Array.from(SEGMENTER.segment(text), s => s.segment)
}

const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\ufe0f/u

export function isWide(character: string): boolean {
  return WIDE.test(character)
}

/** Cells a text takes on the terminal. */
export function cells(text: string): number {
  let n = 0

  for (const c of characters(text)) n += isWide(c) ? 2 : /^\p{M}+$/u.test(c) ? 0 : 1

  return n
}

// Terminal colour and title sequences, whole, so no `[31m` stays behind.
const SEQUENCES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?)/g
// What XML refuses: control codes (tab and line ends aside), halves of a character.
const FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]|\p{Cs}/gu

export function printable(text: string): string {
  return text.replace(SEQUENCES, '').replace(FORBIDDEN, '')
}

/** One line of at most `max` cells, never cut inside a character. */
export function clip(text: string, max: number): string {
  const flat = printable(text).replace(/\s+/g, ' ').trim()

  if (cells(flat) <= max) return flat

  let out = ''
  let used = 0

  for (const c of characters(flat)) {
    const width = cells(c)

    if (used + width > max - 1) break

    out += c
    used += width
  }

  return `${out}…`
}
