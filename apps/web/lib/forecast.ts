import type { AssumptionFlag, AssumptionKind } from '@ufe/shared';

/** E29 / US-125: a projection and its baseline, as `GET /forecast` returns them. */
export interface Forecast {
  asOf: string;
  months: string[];
  currentCashMinor: string;
  history: { month: string; netMinor: string }[];
  baseline: { method: 'mean_monthly_change'; monthsUsed: string[]; monthlyChangeMinor: string; series: string[] } | null;
  projection: { series: string[] } | null;
  /** US-126 / FR-298: how the forecast did against the baseline on the last full months. */
  evaluation: {
    months: { month: string; actualMinor: string; baselineMinor: string; forecastMinor: string }[];
    forecastErrorMinor: string | null;
    baselineErrorMinor: string | null;
    verdict: 'beats_baseline' | 'withdrawn';
    reason: 'does_not_beat_baseline' | 'untested' | null;
  };
  assumptions: {
    id: string;
    kind: AssumptionKind;
    label: string | null;
    monthly: string[];
    totalMinor: string;
    sharePercent: number;
    rank: number;
    flags: AssumptionFlag[];
    basis: Record<string, string | number>;
    override: { excluded: boolean; percent: number };
  }[];
}

/**
 * FR-292, AC-29.2, INV-38: a projection is shown only with its baseline series beside it. This is the one
 * gate every projection surface goes through; without a baseline, the answer is no.
 */
export function canRender(f: Pick<Forecast, 'baseline' | 'projection'>): f is { baseline: NonNullable<Forecast['baseline']>; projection: NonNullable<Forecast['projection']> } {
  return f.baseline !== null && f.projection !== null && f.baseline.series.length > 0 && f.baseline.series.length === f.projection.series.length;
}

/** A forecast URL with one input changed — left out, back in, or scaled — and every other choice kept. */
export function withOverride(current: { months: number; exclude: string[]; scale: Record<string, number> }, id: string, change: { exclude?: boolean; percent?: number }): string {
  const exclude = new Set(current.exclude);
  const scale = { ...current.scale };
  if (change.exclude === true) exclude.add(id);
  if (change.exclude === false) exclude.delete(id);
  if (change.percent !== undefined) {
    exclude.delete(id);
    if (change.percent === 100) delete scale[id];
    else scale[id] = change.percent;
  }
  const q = new URLSearchParams({ meses: String(current.months) });
  if (exclude.size) q.set('excluir', [...exclude].join(','));
  const s = Object.entries(scale).map(([k, v]) => `${k}=${v}`);
  if (s.length) q.set('ajustar', s.join(','));
  return `/pronostico?${q.toString()}`;
}

/** Points for a line through a series, scaled into a box — integers only, so nothing drifts. */
export function linePoints(series: string[], min: bigint, max: bigint, width: number, height: number): string {
  const span = max - min || 1n;
  const step = series.length > 1 ? width / (series.length - 1) : 0;
  return series.map((v, i) => `${Math.round(i * step)},${height - Number(((BigInt(v) - min) * BigInt(height)) / span)}`).join(' ');
}
