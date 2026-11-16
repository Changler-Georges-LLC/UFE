/** E29 / US-127: saved scenarios, as `GET /scenarios` returns them. */
export interface ScenarioView {
  id: string;
  name: string;
  createdAt: string;
  versions: {
    version: number;
    asOf: string;
    note: string | null;
    startCashMinor: string;
    overrides: { exclude: string[]; scale: Record<string, number> };
    assumptions: { id: string; kind: string; label: string | null; totalMinor: string; flags: string[]; excluded: boolean; percent: number }[];
    comparison: { month: string; scenarioMinor: string; baselineMinor: string; actualMinor: string | null; complete: boolean }[];
    createdAt: string;
  }[];
}

export const SCENARIO_ERRORS = ['baseline_required', 'scenario_not_found', 'version_conflict', 'validation_failed', 'generic'] as const;
