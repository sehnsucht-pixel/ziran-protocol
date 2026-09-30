// A seeded random number generator (SSSSSSS): the same seed gives the same sequence,
// so a run's decisions (who arrives, their types, what each does) can be replayed.
// sfc32 - small, fast, good enough for a simulation (not for anything secret).

export class Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(readonly seed: number) {
    this.a = 0x9e3779b9;
    this.b = 0x243f6a88;
    this.c = 0xb7e15162;
    this.d = seed >>> 0;
    for (let i = 0; i < 15; i++) this.next();
  }

  /** A number in [0, 1). */
  next(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return (t >>> 0) / 4294967296;
  }

  /** An integer in [lo, hi]. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }

  /** Picks a key by weight. */
  weighted<K extends string>(weights: Record<K, number>): K {
    const entries = Object.entries(weights) as [K, number][];
    const total = entries.reduce((s, [, w]) => s + w, 0);
    let r = this.next() * total;
    for (const [k, w] of entries) {
      r -= w;
      if (r < 0) return k;
    }
    return entries[entries.length - 1][0];
  }

  /** An independent generator derived from this seed and a label (e.g. a user's own). */
  fork(label: string | number): Rng {
    let h = this.seed ^ 0x5bd1e995;
    for (const ch of String(label)) h = Math.imul(h ^ ch.charCodeAt(0), 0x5bd1e995) ^ (h >>> 15);
    return new Rng(h >>> 0);
  }
}

/** A fresh random seed (recorded with the run). */
export const randomSeed = () => Math.floor(Math.random() * 2 ** 31);
