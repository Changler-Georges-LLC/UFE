/**
 * US-051: the bills and coins a till is counted in, by currency, in minor units, largest first.
 * A count by denomination must add up to the amount counted, so a typo is caught before it posts.
 */
export const DENOMINATIONS: Readonly<Record<string, readonly number[]>> = {
  // Banco Central de la República Dominicana: RD$2,000–50 bills; RD$25, 10, 5 and 1 coins.
  DOP: [200000, 100000, 50000, 20000, 10000, 5000, 2500, 1000, 500, 100],
  USD: [10000, 5000, 2000, 1000, 500, 200, 100, 25, 10, 5, 1],
};

/** The total of a count by denomination, in minor units; null when a denomination is not one of the currency's. */
export function denominationTotal(currency: string, counts: Readonly<Record<string, number>>): bigint | null {
  const known = DENOMINATIONS[currency];
  if (!known) return null;
  let total = 0n;
  for (const [key, n] of Object.entries(counts)) {
    const value = Number(key);
    if (!known.includes(value) || !Number.isInteger(n) || n < 0) return null;
    total += BigInt(value) * BigInt(n);
  }
  return total;
}
