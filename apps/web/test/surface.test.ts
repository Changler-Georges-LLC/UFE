import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOCALES } from '@ufe/shared';
import { MESSAGES } from '@/lib/i18n';
import { NAV, NAV_GROUPS, NAV_KEYS, navFor } from '@/lib/nav';

/**
 * US-070 / FR-140: the web is the full surface. Two checks keep it so as UFE grows: every page is in
 * the menu, and every API capability is reached from the web — or named here with the reason it is not.
 */
const WEB = join(__dirname, '..');
const API = join(__dirname, '../../api/src');

function walk(dir: string, keep: (path: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules' || name === '.next' || name === 'test') return [];
    return statSync(path).isDirectory() ? walk(path, keep) : keep(path) ? [path] : [];
  });
}

/** Pages that are reached another way: signing in and out, onboarding, one record, a download. */
const NOT_IN_MENU: Record<string, string> = {
  '/': 'the landing page',
  '/inicio': 'home itself',
  '/menu': 'the menu itself',
  '/entrar': 'signed out',
  '/registro': 'signed out',
  '/recuperar': 'signed out',
  '/restablecer': 'from the reset email',
  '/verificar': 'from the verification email',
  '/invitacion': 'from the invitation email',
  '/bienvenida': 'onboarding, offered on Inicio',
  '/espacios/nuevo': 'the create buttons on Inicio',
  '/cuenta/eliminar': 'in Ajustes',
  '/espacio/eliminar': 'in Ajustes',
  '/libro/cuentas/nueva': 'from the ledger, beside the accounts',
  '/planes/pagar': 'from the price page and Ajustes',
  '/avisos': 'from the header, on every screen',
  '/conexiones/nueva': 'the consent screen, reached from a provider on /conexiones',
};

describe('US-070 the web is the full surface', () => {
  it('every menu item and group has words, in every language', () => {
    for (const locale of LOCALES) {
      expect(Object.keys(MESSAGES[locale].nav.items).sort()).toEqual([...NAV_KEYS].sort());
      expect(Object.keys(MESSAGES[locale].nav.groups).sort()).toEqual([...NAV_GROUPS].sort());
    }
  });

  it('shows each space what applies to it — a sale only in a business, members only to who manages them', () => {
    const keys = (kind: 'personal' | 'household' | 'business', role = 'owner') => navFor({ id: 's1', kind, role }).flatMap((g) => g.items.map((i) => i.key));
    expect(keys('personal')).toContain('income');
    expect(keys('personal')).not.toContain('sales');
    expect(keys('personal')).not.toContain('members');
    expect(keys('business')).toEqual(expect.arrayContaining(['sales', 'customers', 'suppliers', 'periodClose', 'members', 'audit']));
    expect(keys('household')).toEqual(expect.arrayContaining(['household', 'dependents', 'members']));
    expect(keys('household', 'contributor')).not.toContain('members');
    expect(keys('household', 'contributor')).not.toContain('audit');
    expect(navFor({ id: 's1', kind: 'business', role: 'owner' }).flatMap((g) => g.items).find((i) => i.key === 'members')?.href).toBe('/espacios/s1/miembros');
  });

  it('every page is in the menu, or reached another way for a named reason', () => {
    const pages = walk(join(WEB, 'app'), (p) => p.endsWith('page.tsx'))
      .map((p) => `/${relative(join(WEB, 'app'), p).replace(/\/?page\.tsx$/, '')}`.replace(/\/$/, '') || '/')
      .filter((route) => !route.includes('['));
    const inMenu = new Set(NAV.flatMap((g) => g.items.map((i) => (typeof i.href === 'string' ? i.href : null))).filter(Boolean));
    const missing = pages.filter((route) => !inMenu.has(route) && !(route in NOT_IN_MENU));
    expect(missing).toEqual([]);
    // And nothing listed here is stale.
    for (const route of Object.keys(NOT_IN_MENU)) expect(pages, route).toContain(route);
  });

  it('every API route is used by the web, or named here with the reason', () => {
    const routes: string[] = [];
    for (const file of walk(API, (p) => p.endsWith('.controller.ts'))) {
      const src = readFileSync(file, 'utf8');
      for (const block of src.split(/(?=@Controller\()/).slice(1)) {
        const prefix = /^@Controller\((?:'([^']*)')?\)/.exec(block)?.[1] ?? '';
        for (const m of block.matchAll(/@(Get|Post|Put|Patch|Delete)\((?:'([^']*)')?\)/g)) {
          const path = [prefix, m[2] ?? ''].filter(Boolean).join('/').replace(/:\w+/g, ':p');
          routes.push(`${m[1]!.toUpperCase()} /v1/${path}`);
        }
      }
    }
    const webSource = walk(WEB, (p) => /\.(ts|tsx)$/.test(p) && !p.includes('/test/')).map((p) => readFileSync(p, 'utf8'));
    const used = new Set<string>();
    for (const src of webSource) for (const m of src.matchAll(/[`'"](\/v1\/[^`'"\s?#]*)/g)) used.add(m[1]!.replace(/\$\{[^}]*\}/g, ':p').replace(/\$\{[^}]*$/, '').replace(/\/$/, ''));
    const matches = (route: string, u: string) => {
      const a = route.split('/');
      const b = u.split('/');
      return a.length === b.length && a.every((seg, i) => seg === b[i] || seg === ':p' || b[i] === ':p' || b[i]!.endsWith(':p'));
    };
    const allSource = webSource.join('\n');
    const unreached = routes.filter((r) => {
      const path = r.split(' ')[1]!;
      if ([...used].some((u) => matches(path, u))) return false;
      const reason = UNREACHED[r];
      if (!reason) return true;
      // A URL built in code must still show its own segment somewhere in the web.
      if (reason.startsWith('built:')) return !allSource.includes(reason.slice('built:'.length));
      return false;
    });
    expect(unreached).toEqual([]);
    for (const r of Object.keys(UNREACHED)) expect(routes, r).toContain(r);
  });
});

/**
 * Routes the scan above cannot see, each with its reason. "built:" names the piece of the URL that the
 * web assembles in code (`${base}/${action}`); the rest are reached another way.
 */
const UNREACHED: Record<string, string> = {
  'GET /v1/health': 'for the load balancer, not people',
  'POST /v1/internal/reminders/run': 'called by the worker',
  'POST /v1/internal/deletions/run': 'called by the worker',
  'POST /v1/internal/connections/sync': 'called by the worker, once a day',
  'POST /v1/internal/ecf/resend': 'called by the worker, once a day: e-CF issued in contingency, sent again',
  'GET /v1/internal/feedback': 'for the team reading every message, with the internal token',
  'POST /v1/internal/connections/:p/revoke': 'for a provider or the platform ending a connection, with the internal token',
  'POST /v1/me/notifications/:p/open': 'built:/v1/me/notifications/${id}/open',
  'GET /v1/spaces/:p/declaration-drafts/:p/export.pdf': 'built:${base}/export.pdf',
  'GET /v1/spaces/:p/declaration-drafts/:p/export.json': 'built:${base}/export.json',
  'GET /v1/spaces/:p/dgii-formats/:p/file': 'built:/dgii-formats/${f.format}/file',
  'GET /v1/internal/guidance': 'for guidance editors, with the internal token',
  'POST /v1/internal/guidance': 'for guidance editors, with the internal token',
  'PUT /v1/internal/guidance/:p': 'for guidance editors, with the internal token',
  'POST /v1/internal/guidance/:p/publish': 'for guidance editors, with the internal token',
  'POST /v1/internal/guidance/:p/withdraw': 'for guidance editors, with the internal token',
  'GET /v1/internal/rule-sets': 'for rule-set editors, with the internal token',
  'POST /v1/internal/rule-sets': 'for rule-set editors, with the internal token',
  'POST /v1/internal/rule-sets/:p/sources': 'for rule-set editors, with the internal token',
  'POST /v1/internal/rule-sets/:p/activate': 'for rule-set editors, with the internal token',
  'POST /v1/internal/rule-sets/:p/reviews': 'for rule-set editors entering a reviewer’s signature, with the internal token',
  'POST /v1/internal/rule-sets/:p/withdraw': 'for rule-set editors, with the internal token',
  'POST /v1/internal/rule-sets/:p/incidents': 'for rule-set editors opening a defect (it contains the set), with the internal token',
  'GET /v1/internal/rule-incidents': 'for rule-set editors following the remediation protocol, with the internal token',
  'POST /v1/internal/rule-incidents/:p/assess': 'remediation protocol step, with the internal token',
  'POST /v1/internal/rule-incidents/:p/notify': 'remediation protocol step, with the internal token',
  'POST /v1/internal/rule-incidents/:p/correct': 'remediation protocol step, with the internal token',
  'POST /v1/internal/rule-incidents/:p/review': 'remediation protocol step, with the internal token',
  'GET /v1/spaces/:p/payroll-runs/:p': 'one run; /nomina lists every run in full',
  'GET /v1/spaces/:p/rule-figures/:p': 'one figure; the list on /cifras carries every figure with its correction',
  'GET /v1/spaces/:p/rule-figures/:p/replay': 'a check that a past figure reproduces exactly (AC-21.3), for audit',
  'GET /v1/internal/commercial/conversion': 'for the people who set prices, with the internal token',
  'POST /v1/internal/commercial/promotions': 'for the people who set prices, with the internal token',
  'POST /v1/invitations/accept': 'built:invitations/${action}',
  'POST /v1/invitations/decline': 'built:invitations/${action}',
  'GET /v1/spaces/:p/accounts/:p/lines.csv': 'built:.csv?lang=',
  'POST /v1/spaces/:p/accounts/:p/archive': "built:'unarchive' : 'archive'",
  'POST /v1/spaces/:p/accounts/:p/unarchive': "built:'unarchive' : 'archive'",
  'DELETE /v1/spaces/:p/categories/:p': 'built:`categories/${category.id}`',
  'PATCH /v1/spaces/:p/categories/:p': 'built:`categories/${category.id}`',
  'POST /v1/spaces/:p/categories/:p/merge': 'built:/merge',
  'POST /v1/spaces/:p/dependents/:p/archive': 'built:archive',
  'POST /v1/spaces/:p/dependents/:p/unarchive': 'built:unarchive',
  'POST /v1/spaces/:p/assets/:p/dispose': "built:lifecycle('dispose'",
  'POST /v1/spaces/:p/assets/:p/restore': "built:lifecycle('restore'",
  'POST /v1/spaces/:p/goals/:p/:p': 'built:${base}/${id}/${action}',
  'POST /v1/spaces/:p/evidence': 'built:/evidence`',
  'POST /v1/spaces/:p/income-rules': 'built:income-rules',
  'POST /v1/spaces/:p/income-rules/:p/instances/:p/receive': 'built:receive',
  'POST /v1/spaces/:p/expected-income/:p/skip': 'built:skip',
  'POST /v1/spaces/:p/obligations/:p/instances/:p/mark-paid': 'built:mark-paid',
  'POST /v1/spaces/:p/obligations/:p/instances/:p/skip': 'built:skip',
  'POST /v1/spaces/:p/reconciliations/:p/carry': 'built:carry',
  'POST /v1/spaces/:p/reconciliations/:p/recheck': 'built:recheck',
  'POST /v1/spaces/:p/statement-lines/:p/confirm': 'built:confirm',
  'POST /v1/spaces/:p/statement-lines/:p/unmatch': 'built:unmatch',
  'GET /v1/spaces/:p/obligations/:p/attachments': 'built:${t.kind}s/${t.id}/attachments',
  'POST /v1/spaces/:p/obligations/:p/attachments': 'built:${t.kind}s/${t.id}/attachments',
  'GET /v1/spaces/:p/assets/:p/attachments': 'built:${t.kind}s/${t.id}/attachments',
  'POST /v1/spaces/:p/assets/:p/attachments': 'built:${t.kind}s/${t.id}/attachments',
  'GET /v1/spaces/:p/documents': 'built:/documents?',
  // One record by id: every list the web shows already carries all of it.
  'GET /v1/spaces/:p/sales/:p': 'the sales list holds each sale in full',
  'GET /v1/spaces/:p/bills/:p': 'the bills list holds each bill in full',
  'GET /v1/spaces/:p/customers/:p': 'the customers list holds each customer in full',
  'GET /v1/spaces/:p/suppliers/:p': 'the suppliers list holds each supplier in full',
  'GET /v1/spaces/:p/items/:p': 'the stock list holds each item in full',
  'GET /v1/spaces/:p/assets/:p': 'the asset register holds each asset in full',
  'GET /v1/spaces/:p/obligations/:p': 'the commitments list holds each one in full',
  'GET /v1/spaces/:p/payslips/:p': 'the income page holds each payslip in full',
};
