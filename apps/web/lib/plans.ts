import type { Capability, Plan } from '@ufe/shared';

/** US-074: what a space is on, as GET /v1/spaces/:id/plan says. */
export interface SpacePlan {
  plan: Plan;
  paidPlan: Exclude<Plan, 'gratis'>;
  status: 'trial' | 'active' | 'free';
  paidThrough: string | null;
  trialEndsAt: string | null;
  trialDaysLeft: number;
  capabilities: Capability[];
  kind: 'personal' | 'household' | 'business';
}

/**
 * The pages whose new records a plan unlocks. On Gratis they stay open — the person's data is the
 * preview (FR-154) — with a line saying what adding needs.
 */
export const PAGE_CAPABILITY: Record<string, Capability> = {
  '/ventas': 'business',
  '/clientes': 'business',
  '/cobros': 'business',
  '/compras': 'business',
  '/proveedores': 'business',
  '/inventario': 'business',
  '/valuacion': 'business',
  '/costos-de-importacion': 'business',
  '/ubicaciones': 'business',
  '/activos-fijos': 'business',
  '/devengos': 'business',
  '/moneda-extranjera': 'business',
  '/centros-de-costo': 'business',
  '/caja-chica': 'business',
  '/conciliacion': 'business',
  '/cuadre': 'business',
  '/cierre': 'business',
  '/presupuesto': 'budgets',
  '/metas': 'goals',
  '/bienes': 'assets',
  '/importar': 'imports',
  '/cuaderno': 'imports',
  '/documentos': 'documents',
  '/hogar': 'household',
  '/dependientes': 'dependents',
};

/** Whether this page is a preview for this space: the capability exists here, and the plan lacks it. */
export function previewOn(path: string, p: Pick<SpacePlan, 'capabilities' | 'kind'>, kinds: Record<Capability, readonly string[]>): Capability | null {
  const cap = PAGE_CAPABILITY[path];
  if (!cap || !kinds[cap].includes(p.kind) || p.capabilities.includes(cap)) return null;
  return cap;
}
