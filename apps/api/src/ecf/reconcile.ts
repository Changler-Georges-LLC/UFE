import { sql } from 'drizzle-orm';
import type { Database } from '../db/database';

/**
 * US-096 / FR-205, INV-23: an accepted e-CF against the revenue its sale posted. What the documents say —
 * the invoice less any accepted credit note — is compared with what the books hold for the sale: the
 * income and the tax it raised, net of any reversal. Within the tolerance, it matches.
 */
export interface EcfReconciliation {
  documentId: string;
  saleId: string;
  encf: string;
  issuedOn: string;
  documentMinor: string;
  postedMinor: string;
  varianceMinor: string;
  matched: boolean;
}

type Db = Pick<Database, 'execute'>;

export async function reconcileEcf(db: Db, spaceId: string, toleranceMinor: bigint, upTo: string | null = null): Promise<EcfReconciliation[]> {
  const rows = await db.execute(sql`
    with latest as (
      select distinct on (document_id) document_id, to_state from ecf_transitions where space_id = ${spaceId} order by document_id, seq desc
    ), accepted as (
      select d.* from ecf_documents d join latest l on l.document_id = d.id where d.space_id = ${spaceId} and l.to_state = 'accepted'
    ), notes as (
      select corrects_id, sum((payload->>'totalMinor')::bigint) as total from accepted where corrects_id is not null group by corrects_id
    ), posted as (
      select s.id as sale_id, sum(case when l.direction = 'credit' then l.amount_minor else -l.amount_minor end) as posted
        from sales s
        join journal_entries e on e.id = s.entry_id or e.reverses_entry_id = s.entry_id
        join journal_lines l on l.entry_id = e.id
        join accounts a on a.id = l.account_id
       where s.space_id = ${spaceId} and a.type in ('income', 'liability')
       group by s.id
    )
    select i.id, i.sale_id, i.encf, i.payload->>'issuedOn' as issued_on,
           ((i.payload->>'totalMinor')::bigint - coalesce(n.total, 0))::text as document,
           coalesce(p.posted, 0)::text as posted
      from accepted i
      left join notes n on n.corrects_id = i.id
      left join posted p on p.sale_id = i.sale_id
     where i.corrects_id is null and (${upTo}::date is null or (i.payload->>'issuedOn')::date <= ${upTo}::date)
     order by i.payload->>'issuedOn', i.encf
  `);
  return (rows.rows as { id: string; sale_id: string; encf: string; issued_on: string; document: string; posted: string }[]).map((r) => {
    const variance = BigInt(r.document) - BigInt(r.posted);
    return {
      documentId: r.id,
      saleId: r.sale_id,
      encf: r.encf,
      issuedOn: r.issued_on,
      documentMinor: r.document,
      postedMinor: r.posted,
      varianceMinor: variance.toString(),
      matched: (variance < 0n ? -variance : variance) <= toleranceMinor,
    };
  });
}
