/**
 * E32 / FR-315: the assistant may repeat a number it was shown; it may not produce one. Every run of
 * digits in its words must appear, as written, in the evidence it was handed — otherwise the answer is
 * withheld, so a generated figure never reaches a person as if it were the product's.
 */
export function ungroundedNumbers(answer: string, evidence: string): string[] {
  const pattern = /\d+(?:[.,   ]\d+)*/g;
  const shown = new Set(evidence.match(pattern) ?? []);
  return [...new Set(answer.match(pattern) ?? [])].filter((t) => !shown.has(t));
}

/** Citations must name records it was shown — at least one, and none invented. */
export function badCitations(cited: string[], refs: string[]): string[] | null {
  if (cited.length === 0) return [];
  const unknown = cited.filter((c) => !refs.includes(c));
  return unknown.length ? unknown : null;
}
