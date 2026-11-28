// cyrb128 seed expansion followed by xoshiro128**. All arithmetic is 32-bit.
export function random(seed: string) {
  let a = 1779033703, b = 3144134277, c = 1013904242, d = 2773480762;
  for (let i = 0; i < seed.length; i++) {
    const value = seed.charCodeAt(i);
    a = b ^ Math.imul(a ^ value, 597399067);
    b = c ^ Math.imul(b ^ value, 2869860233);
    c = d ^ Math.imul(c ^ value, 951274213);
    d = a ^ Math.imul(d ^ value, 2716044179);
  }
  if (!(a | b | c | d)) d = 1;
  const rot = (value: number, bits: number) => (value << bits) | (value >>> (32 - bits));
  return () => {
    const value = Math.imul(rot(Math.imul(b, 5), 7), 9) >>> 0;
    const t = b << 9;
    c ^= a; d ^= b; b ^= c; a ^= d; c ^= t; d = rot(d, 11);
    return value;
  };
}

export function shuffle<T>(items: readonly T[], seed: string): T[] {
  const values = [...items];
  const next = random(seed);
  for (let i = values.length - 1; i > 0; i--) {
    const bound = Math.floor(2 ** 32 / (i + 1)) * (i + 1);
    let value = next();
    while (value >= bound) value = next();
    const index = value % (i + 1);
    [values[i], values[index]] = [values[index], values[i]];
  }
  return values;
}
