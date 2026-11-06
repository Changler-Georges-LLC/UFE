-- Hand-written. US-040: when a member leaves a household, no account stays shared with them by name.
-- Shares are only removable by an account's owner under row-level security, and a departing member is
-- usually removed by someone else, so this runs as the table owner — and only for a membership that has
-- already ended in that space.
CREATE FUNCTION ufe_forget_departed_shares(space uuid, member uuid) RETURNS integer
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
  DECLARE
    v_gone integer;
  BEGIN
    IF EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = space AND m.user_id = member AND m.status = 'active') THEN
      RAISE EXCEPTION 'member % still belongs to space %', member, space USING ERRCODE = 'UF012';
    END IF;
    DELETE FROM account_shares s USING accounts a WHERE a.id = s.account_id AND a.space_id = space AND s.user_id = member;
    GET DIAGNOSTICS v_gone = ROW_COUNT;
    RETURN v_gone;
  END
  $$;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION ufe_forget_departed_shares(uuid, uuid) TO ufe_app;
