// SHA-256, so the store can tell one command from another without keeping its
// words: a command line may hold a password or a key.

const PRIMES: number[] = []

for (let n = 2; PRIMES.length < 64; n++) if (PRIMES.every(p => n % p !== 0)) PRIMES.push(n)

const fraction = (x: number) => ((x - Math.floor(x)) * 2 ** 32) | 0
const K = PRIMES.map(p => fraction(Math.cbrt(p)))
const START = PRIMES.slice(0, 8).map(p => fraction(Math.sqrt(p)))

function utf8(text: string): number[] {
  const out: number[] = []

  for (const c of text) {
    const n = c.codePointAt(0) ?? 0

    if (n < 0x80) out.push(n)
    else if (n < 0x800) out.push(0xc0 | (n >> 6), 0x80 | (n & 63))
    else if (n < 0x10000) out.push(0xe0 | (n >> 12), 0x80 | ((n >> 6) & 63), 0x80 | (n & 63))
    else out.push(0xf0 | (n >> 18), 0x80 | ((n >> 12) & 63), 0x80 | ((n >> 6) & 63), 0x80 | (n & 63))
  }

  return out
}

const turn = (x: number, by: number) => (x >>> by) | (x << (32 - by))

export function sha256(text: string): string {
  const bytes = utf8(text)
  const bits = bytes.length * 8

  bytes.push(0x80)
  while (bytes.length % 64 !== 56) bytes.push(0)
  for (const word of [Math.floor(bits / 2 ** 32), bits >>> 0]) {
    bytes.push(word >>> 24, (word >>> 16) & 255, (word >>> 8) & 255, word & 255)
  }

  const state = [...START]
  const at = (list: number[], i: number) => list[i] ?? 0

  for (let block = 0; block < bytes.length; block += 64) {
    const w: number[] = []

    for (let i = 0; i < 64; i++) {
      if (i < 16) {
        const b = block + i * 4

        w.push((at(bytes, b) << 24) | (at(bytes, b + 1) << 16) | (at(bytes, b + 2) << 8) | at(bytes, b + 3))
      } else {
        const x = at(w, i - 15)
        const y = at(w, i - 2)
        const s0 = turn(x, 7) ^ turn(x, 18) ^ (x >>> 3)
        const s1 = turn(y, 17) ^ turn(y, 19) ^ (y >>> 10)

        w.push((at(w, i - 16) + s0 + at(w, i - 7) + s1) | 0)
      }
    }

    let [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = state

    for (let i = 0; i < 64; i++) {
      const t1 = (h + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + at(K, i) + at(w, i)) | 0
      const t2 = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0

      h = g
      g = f
      f = e
      e = (d + t1) | 0
      d = c
      c = b
      b = a
      a = (t1 + t2) | 0
    }

    for (const [i, x] of [a, b, c, d, e, f, g, h].entries()) state[i] = (at(state, i) + x) | 0
  }

  return state.map(x => (x >>> 0).toString(16).padStart(8, '0')).join('')
}
