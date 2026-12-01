-- Resolve email-only Aylla guests when phone is stored as an empty string.
-- Preserve function signatures, ownership, privileges and eligibility checks.

CREATE OR REPLACE FUNCTION public.resolve_baby_aylla_guest_by_id(p_guest_id uuid)
RETURNS TABLE (
  id uuid, event_id uuid, name text, contact text, status guest_status,
  guest_source guest_source, archived_at timestamptz, deleted_at timestamptz, is_incorrect boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT g.id, g.event_id, g.name, COALESCE(NULLIF(btrim(g.phone), ''), NULLIF(btrim(g.email), ''), g.name), g.status,
         g.guest_source, g.archived_at, g.deleted_at, g.is_incorrect
  FROM public.guests AS g
  WHERE g.event_id = 'a0f6b5a9-4d8c-4501-81b6-52929fa9da38'::uuid
    AND g.id = p_guest_id
    AND g.archived_at IS NULL
    AND g.deleted_at IS NULL
    AND g.is_incorrect = false;
$$;

CREATE OR REPLACE FUNCTION public.resolve_baby_aylla_guest_session(
  p_session_id uuid,
  p_secret_proof text
) RETURNS TABLE (
  session_id uuid,
  event_id uuid,
  guest_id uuid,
  expires_at timestamptz,
  guest_name text,
  guest_contact text,
  guest_status guest_status,
  guest_source guest_source,
  guest_archived boolean,
  guest_deleted boolean,
  guest_incorrect boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_session public.edition_guest_sessions;
  v_guest public.guests;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF p_session_id IS NULL OR length(COALESCE(p_secret_proof, '')) < 32 OR length(p_secret_proof) > 256 THEN
    RETURN;
  END IF;

  SELECT s.* INTO v_session
  FROM public.edition_guest_sessions AS s
  WHERE s.id = p_session_id
    AND s.secret_hash = encode(sha256(p_secret_proof::bytea), 'hex')
    AND s.expires_at > v_now
    AND s.revoked_at IS NULL;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT g.* INTO v_guest
  FROM public.guests AS g
  WHERE g.id = v_session.guest_id;

  IF NOT FOUND
     OR v_guest.event_id <> v_session.event_id
     OR v_guest.event_id <> 'a0f6b5a9-4d8c-4501-81b6-52929fa9da38'::uuid
     OR v_guest.status <> 'confirmed'
     OR v_guest.guest_source <> 'edition_rsvp'
     OR v_guest.archived_at IS NOT NULL
     OR v_guest.deleted_at IS NOT NULL
     OR v_guest.is_incorrect = true THEN
    UPDATE public.edition_guest_sessions AS s
    SET revoked_at = v_now
    WHERE s.id = v_session.id
      AND s.revoked_at IS NULL;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT v_session.id, v_session.event_id, v_guest.id, v_session.expires_at,
         v_guest.name, COALESCE(NULLIF(btrim(v_guest.phone), ''), NULLIF(btrim(v_guest.email), ''), v_guest.name),
         v_guest.status, v_guest.guest_source,
         (v_guest.archived_at IS NOT NULL), (v_guest.deleted_at IS NOT NULL), v_guest.is_incorrect;
END;
$$;
