/**
 * INV-14: splits `total` minor units in proportion to `weights` so the parts sum exactly to the
 * total. Each part gets the whole units of its exact share; the units left over go one each to
 * the parts with the largest remainders, ties to the earlier part. A three-way split of
 * RD$1,000.00 is 333.34 / 333.33 / 333.33 — never three 333.33 and a lost cent.
 */
export function allocate(total: bigint, weights: bigint[]): bigint[] {
  if (weights.length === 0) throw new Error('allocate: no weights');
  if (weights.some((w) => w <= 0n)) throw new Error('allocate: weights must be positive');
  if (total < 0n) throw new Error('allocate: total must not be negative');
  const sum = weights.reduce((s, w) => s + w, 0n);
  const parts = weights.map((w) => (total * w) / sum);
  let left = total - parts.reduce((s, p) => s + p, 0n);
  const order = weights
    .map((w, i) => ({ i, remainder: (total * w) % sum }))
    .sort((a, b) => (a.remainder === b.remainder ? a.i - b.i : a.remainder > b.remainder ? -1 : 1));
  for (const { i } of order) {
    if (left === 0n) break;
    parts[i]! += 1n;
    left -= 1n;
  }
  return parts;
}
