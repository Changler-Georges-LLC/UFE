/**
 * US-070 / FR-140: the web is the full surface — every part of UFE is listed here, grouped, and shown
 * where it applies (a sale only in a business). A web test checks that every page is in this list.
 */
export type NavKind = 'personal' | 'household' | 'business';

export interface NavSpace {
  id: string;
  kind: NavKind;
  role: string;
}

export interface NavItem {
  key: string;
  href: string | ((space: NavSpace) => string);
  when?: (space: NavSpace) => boolean;
}

const business = (s: NavSpace) => s.kind === 'business';
const manager = (s: NavSpace) => s.kind !== 'personal' && (s.role === 'owner' || s.role === 'administrator');

export const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'day',
    items: [
      { key: 'capture', href: '/capturar' },
      { key: 'ledger', href: '/libro' },
      { key: 'available', href: '/disponible' },
      { key: 'spending', href: '/gastos' },
      { key: 'income', href: '/ingresos', when: (s) => s.kind === 'personal' },
      { key: 'obligations', href: '/compromisos' },
      { key: 'debts', href: '/deudas' },
      { key: 'documents', href: '/documentos' },
    ],
  },
  {
    group: 'plan',
    items: [
      { key: 'position', href: '/mi-situacion' },
      { key: 'budget', href: '/presupuesto' },
      { key: 'goals', href: '/metas' },
      { key: 'assets', href: '/bienes' },
      { key: 'netWorth', href: '/patrimonio' },
      { key: 'forecast', href: '/pronostico' },
      { key: 'scenarios', href: '/escenarios' },
      { key: 'combined', href: '/hogar-y-negocio' },
      { key: 'credit', href: '/credito', when: (s) => s.kind === 'personal' },
      { key: 'insurance', href: '/seguros' },
      { key: 'retirement', href: '/pension', when: (s) => s.kind === 'personal' },
    ],
  },
  {
    group: 'family',
    items: [
      { key: 'household', href: '/hogar', when: (s) => s.kind === 'household' },
      { key: 'dependents', href: '/dependientes', when: (s) => s.kind !== 'business' },
    ],
  },
  {
    group: 'business',
    items: [
      { key: 'sales', href: '/ventas', when: business },
      { key: 'ecf', href: '/ventas/e-cf', when: business },
      { key: 'customers', href: '/clientes', when: business },
      { key: 'receivables', href: '/cobros', when: business },
      { key: 'purchases', href: '/compras', when: business },
      { key: 'suppliers', href: '/proveedores', when: business },
      { key: 'inventory', href: '/inventario', when: business },
      { key: 'valuation', href: '/valuacion', when: business },
      { key: 'landedCost', href: '/costos-de-importacion', when: business },
      { key: 'locations', href: '/ubicaciones', when: business },
      { key: 'fixedAssets', href: '/activos-fijos', when: business },
      { key: 'accruals', href: '/devengos', when: business },
      { key: 'fx', href: '/moneda-extranjera', when: business },
      { key: 'dimensions', href: '/centros-de-costo', when: business },
      { key: 'consolidation', href: '/consolidado', when: business },
      { key: 'pettyCash', href: '/caja-chica', when: business },
      { key: 'payroll', href: '/nomina', when: business },
      { key: 'taxProfile', href: '/perfil-fiscal', when: business },
      { key: 'taxCalendar', href: '/calendario-fiscal', when: business },
      { key: 'taxClaims', href: '/calendario-fiscal/saldos-a-favor', when: business },
      { key: 'dgiiFormats', href: '/calendario-fiscal/formatos', when: business },
      { key: 'reconciliation', href: '/conciliacion', when: business },
      { key: 'till', href: '/cuadre', when: business },
      { key: 'myClients', href: '/mis-clientes', when: (s) => s.role === 'professional' },
    ],
  },
  {
    group: 'periods',
    items: [
      { key: 'monthSummary', href: '/resumen' },
      { key: 'yearReview', href: '/ano' },
      { key: 'rollover', href: '/traspaso' },
      { key: 'periodClose', href: '/cierre', when: business },
      { key: 'review', href: '/revision', when: business },
    ],
  },
  {
    group: 'records',
    items: [
      { key: 'notebook', href: '/cuaderno' },
      { key: 'fileImport', href: '/importar' },
      { key: 'categories', href: '/libro/categorias' },
      { key: 'evidence', href: '/evidencia' },
    ],
  },
  {
    group: 'learn',
    items: [
      { key: 'help', href: '/ayuda' },
      { key: 'glossary', href: '/ayuda/glosario' },
      { key: 'guides', href: '/guias' },
      { key: 'rules', href: '/reglas' },
      { key: 'figures', href: '/cifras' },
      { key: 'holidays', href: '/feriados' },
      { key: 'assistant', href: '/asistente' },
    ],
  },
  {
    group: 'settings',
    items: [
      { key: 'members', href: (s) => `/espacios/${s.id}/miembros`, when: manager },
      { key: 'audit', href: '/auditoria', when: (s) => s.role === 'owner' },
      { key: 'accessLog', href: '/accesos', when: (s) => s.role === 'owner' },
      { key: 'connections', href: '/conexiones' },
      { key: 'exportData', href: '/exportar' },
      { key: 'plans', href: '/planes' },
      { key: 'settings', href: '/ajustes' },
      { key: 'feedback', href: '/comentarios' },
    ],
  },
];

/** What the menu shows for this space: groups with at least one item that applies. */
export function navFor(space: NavSpace): { group: string; items: { key: string; href: string }[] }[] {
  return NAV.map((g) => ({
    group: g.group,
    items: g.items.filter((i) => !i.when || i.when(space)).map((i) => ({ key: i.key, href: typeof i.href === 'function' ? i.href(space) : i.href })),
  })).filter((g) => g.items.length > 0);
}

export const NAV_KEYS = NAV.flatMap((g) => g.items.map((i) => i.key));
export const NAV_GROUPS = NAV.map((g) => g.group);
