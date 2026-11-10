/** US-033 / E31: the owner's access log, as `GET /spaces/:id/access-log` returns it. */
export interface AccessLogEntry {
  id: string;
  at: string;
  who: { id: string; email: string } | null;
  targetKind: 'account' | 'entry' | 'space' | 'seat';
  targetId: string;
  action: string;
  outcome: 'refused' | 'granted' | 'extended' | 'expired' | 'revoked';
  seatExpiresAt: string | null;
}

/** The sentence each entry is told with: a seat by what happened to it, a refusal by what was asked for. */
export function accessLine(e: AccessLogEntry): 'granted' | 'extended' | 'expired' | 'revoked' | 'refused_account' | 'refused_entry' | 'refused_space' {
  if (e.targetKind === 'seat') return e.outcome === 'refused' ? 'refused_space' : e.outcome;
  return e.targetKind === 'account' ? 'refused_account' : e.targetKind === 'entry' ? 'refused_entry' : 'refused_space';
}
