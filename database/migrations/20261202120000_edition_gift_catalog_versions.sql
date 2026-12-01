-- Release 3. Apply the entire file in one transaction.
CREATE TABLE public.edition_gift_catalog_managers (
  event_id uuid REFERENCES public.events(id) ON DELETE RESTRICT,
  admin_id uuid REFERENCES public.admin_users(id) ON DELETE RESTRICT,
  can_publish boolean NOT NULL DEFAULT false,
  PRIMARY KEY (event_id, admin_id)
);

CREATE TABLE public.edition_gift_catalog_versions (
  event_id uuid REFERENCES public.events(id) ON DELETE RESTRICT,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  status text NOT NULL CHECK (status IN ('draft','published','superseded','discarded')),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  base_id uuid,
  actor_id uuid REFERENCES public.admin_users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (event_id,id),
  FOREIGN KEY (event_id,base_id) REFERENCES public.edition_gift_catalog_versions(event_id,id)
);
CREATE UNIQUE INDEX edition_gift_catalog_one_draft ON public.edition_gift_catalog_versions(event_id) WHERE status='draft';
CREATE UNIQUE INDEX edition_gift_catalog_one_published ON public.edition_gift_catalog_versions(event_id) WHERE status='published';

CREATE TABLE public.edition_gift_catalog_categories (
  event_id uuid,
  version_id uuid,
  category_id text CHECK (category_id ~ '^[a-z0-9][a-z0-9-]{0,119}$'),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  lead text NOT NULL DEFAULT '' CHECK (length(lead) <= 400),
  position integer NOT NULL CHECK (position >= 0),
  PRIMARY KEY(event_id,version_id,category_id),
  FOREIGN KEY(event_id,version_id) REFERENCES public.edition_gift_catalog_versions(event_id,id) ON DELETE RESTRICT
);

CREATE TABLE public.edition_gift_catalog_items (
  event_id uuid,
  version_id uuid,
  item_id text CHECK (item_id ~ '^[a-z0-9][a-z0-9-]{0,119}$'),
  category_id text NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  position integer NOT NULL CHECK (position >= 0),
  visible boolean NOT NULL DEFAULT false,
  image_ref text CHECK (image_ref IS NULL OR image_ref ~ ('^gift-catalog/' || event_id::text || '/[0-9a-f-]{36}[.]webp$')),
  image_alt text NOT NULL DEFAULT '' CHECK (length(image_alt) <= 160),
  replaces_item_id text,
  family_evidence text CHECK (length(btrim(family_evidence)) BETWEEN 1 AND 350),
  confirmation_pending boolean NOT NULL DEFAULT false,
  stock jsonb CHECK (stock IS NULL OR jsonb_typeof(stock)='object'),
  base_stock_at timestamptz NOT NULL,
  PRIMARY KEY(event_id,version_id,item_id),
  FOREIGN KEY(event_id,version_id,category_id) REFERENCES public.edition_gift_catalog_categories(event_id,version_id,category_id) ON DELETE RESTRICT,
  FOREIGN KEY(event_id,item_id) REFERENCES public.edition_gift_inventory(event_id,item_id) ON DELETE RESTRICT,
  FOREIGN KEY(event_id,replaces_item_id) REFERENCES public.edition_gift_inventory(event_id,item_id) ON DELETE RESTRICT,
  CHECK (item_id IS DISTINCT FROM replaces_item_id),
  CHECK (image_ref IS NULL OR length(btrim(image_alt)) > 0),
  CHECK (NOT (confirmation_pending AND visible))
);

CREATE TABLE public.edition_gift_catalog_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL,
  version_id uuid NOT NULL,
  actor_id uuid REFERENCES public.admin_users(id) ON DELETE RESTRICT,
  operation text NOT NULL CHECK (operation IN ('open','save','publish','rollback','discard')),
  touched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  detail jsonb NOT NULL,
  FOREIGN KEY(event_id,version_id) REFERENCES public.edition_gift_catalog_versions(event_id,id) ON DELETE RESTRICT
);
CREATE INDEX edition_gift_catalog_audit_event ON public.edition_gift_catalog_audit(event_id,id DESC);

DO $acl$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['managers','versions','categories','items','audit'] LOOP
    EXECUTE format('ALTER TABLE public.edition_gift_catalog_%I ENABLE ROW LEVEL SECURITY',name);
    EXECUTE format('ALTER TABLE public.edition_gift_catalog_%I FORCE ROW LEVEL SECURITY',name);
    EXECUTE format('REVOKE ALL ON TABLE public.edition_gift_catalog_%I FROM PUBLIC, haxrweb_runtime, haxr_aylla_gift_issuer, haxr_aylla_gift_runtime, haxr_aylla_gift_admin',name);
  END LOOP;
END;
$acl$;

CREATE FUNCTION public.gift_catalog_permissions(p_event uuid, p_actor uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor_role text; grant_publish boolean;
BEGIN
  SELECT a.role::text INTO actor_role FROM public.admin_users a WHERE a.id=p_actor AND a.status='active';
  IF actor_role IN ('OWNER','ADMIN') THEN
    RETURN true;
  END IF;
  IF actor_role='EVENT_MANAGER' THEN
    SELECT m.can_publish INTO grant_publish FROM public.edition_gift_catalog_managers m
      WHERE m.event_id=p_event AND m.admin_id=p_actor;
    IF FOUND THEN RETURN grant_publish; END IF;
  END IF;
  RAISE EXCEPTION 'gift_catalog_event_forbidden' USING ERRCODE='42501';
END;
$$;

CREATE FUNCTION public.gift_catalog_document(p_event uuid, p_version uuid, p_public boolean) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object(
    'id',v.id,'revision',v.revision,'status',v.status,'baseId',v.base_id,
    'categories',coalesce((SELECT jsonb_agg(jsonb_build_object(
      'id',c.category_id,'title',c.title,'lead',c.lead,'position',c.position
    ) ORDER BY c.position,c.category_id) FROM public.edition_gift_catalog_categories c
      WHERE c.event_id=v.event_id AND c.version_id=v.id),'[]'::jsonb),
    'items',coalesce((SELECT jsonb_agg((jsonb_build_object(
      'id',i.item_id,'categoryId',i.category_id,'name',i.name,'description',i.description,
      'position',i.position,'imageRef',i.image_ref,'imageAlt',i.image_alt,'visible',i.visible
    ) || CASE WHEN p_public THEN '{}'::jsonb ELSE jsonb_build_object(
      'confirmationPending',i.confirmation_pending,'familyEvidence',i.family_evidence,'replacesItemId',i.replaces_item_id,'stock',i.stock,
      'liveStock',jsonb_build_object('familyApproved',s.family_approved,'approvedQuantity',s.approved_quantity,
        'specificationsComplete',s.specifications_complete,'childSafetyValidated',s.child_safety_validated,'enabled',s.enabled)
    ) END) ORDER BY i.position,i.item_id)
    FROM public.edition_gift_catalog_items i JOIN public.edition_gift_inventory s USING(event_id,item_id)
    WHERE i.event_id=v.event_id AND i.version_id=v.id AND (NOT p_public OR i.visible)),'[]'::jsonb)
  ) FROM public.edition_gift_catalog_versions v WHERE v.event_id=p_event AND v.id=p_version;
$$;

CREATE FUNCTION public.read_gift_catalog_manager(p_event uuid,p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE can_publish boolean;
BEGIN
  can_publish := public.gift_catalog_permissions(p_event,p_actor);
  RETURN jsonb_build_object(
    'canPublish',can_publish,
    'draft',public.gift_catalog_document(p_event,(SELECT id FROM public.edition_gift_catalog_versions WHERE event_id=p_event AND status='draft'),false),
    'published',public.gift_catalog_document(p_event,(SELECT id FROM public.edition_gift_catalog_versions WHERE event_id=p_event AND status='published'),false),
    'versions',coalesce((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.created_at DESC) FROM (
      SELECT id,status,revision,created_at FROM public.edition_gift_catalog_versions WHERE event_id=p_event AND status IN ('published','superseded') ORDER BY created_at DESC LIMIT 20
    ) v),'[]'::jsonb),
    'history',coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id DESC) FROM (
      SELECT id,version_id,actor_id,operation,touched_at FROM public.edition_gift_catalog_audit WHERE event_id=p_event ORDER BY id DESC LIMIT 35
    ) a),'[]'::jsonb)
  );
END;
$$;

CREATE FUNCTION public.mutate_gift_catalog(p_event uuid,p_actor uuid,p_op text,p_version uuid,p_expected integer,p_doc jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  can_publish boolean; registry text; live_id uuid; v public.edition_gift_catalog_versions;
  entry record; prior jsonb;
BEGIN
  can_publish := public.gift_catalog_permissions(p_event,p_actor);
  IF p_op IN ('publish','rollback') AND NOT can_publish THEN
    RAISE EXCEPTION 'gift_catalog_publish_forbidden' USING ERRCODE='42501';
  END IF;
  SELECT coalesce(nullif(edition_registry_key,''),'event-'||id::text) INTO registry FROM public.events WHERE id=p_event FOR NO KEY UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'gift_catalog_event_missing' USING ERRCODE='22023'; END IF;
  SELECT id INTO live_id FROM public.edition_gift_catalog_versions WHERE event_id=p_event AND status='published';
  IF p_op='open' THEN
    SELECT * INTO v FROM public.edition_gift_catalog_versions WHERE event_id=p_event AND status='draft';
    IF FOUND THEN RETURN public.read_gift_catalog_manager(p_event,p_actor); END IF;
    INSERT INTO public.edition_gift_catalog_versions(event_id,status,base_id,actor_id)
      VALUES(p_event,'draft',live_id,p_actor) RETURNING * INTO v;
    INSERT INTO public.edition_gift_catalog_categories
      SELECT event_id,v.id,category_id,title,lead,position FROM public.edition_gift_catalog_categories WHERE event_id=p_event AND version_id=live_id;
    INSERT INTO public.edition_gift_catalog_items
      SELECT c.event_id,v.id,c.item_id,c.category_id,c.name,c.description,c.position,c.visible,c.image_ref,c.image_alt,
             c.replaces_item_id,c.family_evidence,c.confirmation_pending,NULL,i.updated_at
      FROM public.edition_gift_catalog_items c JOIN public.edition_gift_inventory i USING(event_id,item_id)
      WHERE c.event_id=p_event AND c.version_id=live_id;
  ELSE
    SELECT * INTO v FROM public.edition_gift_catalog_versions WHERE event_id=p_event AND id=p_version FOR UPDATE;
    IF NOT FOUND OR v.revision IS DISTINCT FROM p_expected OR
      (p_op='rollback' AND (v.status<>'superseded' OR live_id IS DISTINCT FROM (p_doc->>'expectedPublishedId')::uuid)) OR
      (p_op<>'rollback' AND (v.status<>'draft' OR (p_op<>'discard' AND v.base_id IS DISTINCT FROM live_id)))
    THEN RAISE EXCEPTION 'gift_catalog_stale_revision' USING ERRCODE='40001'; END IF;
    prior := public.gift_catalog_document(p_event,v.id,false);
  END IF;

  IF p_op='save' THEN
    IF jsonb_typeof(p_doc->'categories') IS DISTINCT FROM 'array' OR jsonb_typeof(p_doc->'items') IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_doc->'categories')>60 OR jsonb_array_length(p_doc->'items')>400
    THEN RAISE EXCEPTION 'gift_catalog_invalid_document' USING ERRCODE='22023'; END IF;
    INSERT INTO public.edition_gift_catalog_categories
      SELECT p_event,v.id,x.id,x.title,x.lead,x.pos FROM jsonb_to_recordset(p_doc->'categories') x(id text,title text,lead text,pos int)
      ON CONFLICT(event_id,version_id,category_id) DO UPDATE SET title=excluded.title,lead=excluded.lead,position=excluded.position;
    FOR entry IN SELECT * FROM jsonb_to_recordset(p_doc->'items') x(
      id text,category text,name text,description text,pos int,visible boolean,image text,alt text,
      replaces text,evidence text,pending boolean,stock jsonb
    ) LOOP
      -- A replacement remains bound to one prior identity, including after rollback.
      IF EXISTS(SELECT 1 FROM public.edition_gift_catalog_items old
        JOIN public.edition_gift_catalog_versions ov ON (ov.event_id,ov.id)=(old.event_id,old.version_id)
        WHERE old.event_id=p_event AND old.item_id=entry.id AND ov.status IN ('published','superseded')
        AND old.replaces_item_id IS DISTINCT FROM entry.replaces) THEN
        RAISE EXCEPTION 'gift_catalog_replacement_identity' USING ERRCODE='22023';
      END IF;
      INSERT INTO public.edition_gift_inventory(event_id,registry_key,item_id) VALUES(p_event,registry,entry.id)
        ON CONFLICT(event_id,item_id) DO NOTHING;
      INSERT INTO public.edition_gift_catalog_items(event_id,version_id,item_id,category_id,name,description,position,visible,image_ref,image_alt,replaces_item_id,family_evidence,confirmation_pending,stock,base_stock_at)
        SELECT p_event,v.id,entry.id,entry.category,entry.name,entry.description,entry.pos,entry.visible,entry.image,entry.alt,
          entry.replaces,entry.evidence,entry.pending,nullif(entry.stock,'null'::jsonb),s.updated_at
        FROM public.edition_gift_inventory s WHERE s.event_id=p_event AND s.item_id=entry.id
        ON CONFLICT(event_id,version_id,item_id) DO UPDATE SET
          category_id=excluded.category_id,name=excluded.name,description=excluded.description,position=excluded.position,
          visible=excluded.visible,image_ref=excluded.image_ref,image_alt=excluded.image_alt,replaces_item_id=excluded.replaces_item_id,
          family_evidence=excluded.family_evidence,confirmation_pending=excluded.confirmation_pending,stock=excluded.stock;
    END LOOP;
    DELETE FROM public.edition_gift_catalog_items c WHERE c.event_id=p_event AND c.version_id=v.id
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_doc->'items') j WHERE j->>'id'=c.item_id);
    DELETE FROM public.edition_gift_catalog_categories c WHERE c.event_id=p_event AND c.version_id=v.id
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_doc->'categories') j WHERE j->>'id'=c.category_id);
    UPDATE public.edition_gift_catalog_versions SET revision=revision+1 WHERE event_id=p_event AND id=v.id;
  ELSIF p_op IN ('publish','rollback') THEN
    IF p_op='publish' AND NOT EXISTS(
      SELECT 1 FROM public.edition_gift_catalog_items WHERE event_id=p_event AND version_id=v.id AND visible
    ) THEN RAISE EXCEPTION 'gift_catalog_no_visible_items' USING ERRCODE='23514'; END IF;
    -- The existing reservation RPC locks the same inventory row before INSERT.
    -- Taking these locks in order serializes visibility changes against new reservations.
    PERFORM 1 FROM public.edition_gift_inventory WHERE event_id=p_event ORDER BY item_id FOR UPDATE;
    IF EXISTS(
      SELECT 1 FROM public.edition_gift_reservations_v2 r WHERE r.event_id=p_event AND r.status IN ('reserved','purchased')
      AND NOT EXISTS(SELECT 1 FROM public.edition_gift_catalog_items i
                      WHERE i.event_id=p_event AND i.version_id=v.id AND i.item_id=r.item_id AND i.visible)
    ) THEN RAISE EXCEPTION 'gift_catalog_open_reservations' USING ERRCODE='23514'; END IF;
    IF p_op='publish' THEN
      FOR entry IN SELECT c.*,s.updated_at AS current_stock_at,s.family_approved AS approved_now
        FROM public.edition_gift_catalog_items c JOIN public.edition_gift_inventory s USING(event_id,item_id)
        WHERE c.event_id=p_event AND c.version_id=v.id AND c.stock IS NOT NULL
      LOOP
        IF entry.base_stock_at IS DISTINCT FROM entry.current_stock_at THEN
          RAISE EXCEPTION 'gift_catalog_stock_changed' USING ERRCODE='40001';
        END IF;
        IF (entry.stock->>'familyApproved')::boolean AND NOT entry.approved_now AND (entry.family_evidence IS NULL OR entry.confirmation_pending) THEN
          RAISE EXCEPTION 'gift_catalog_family_evidence_required' USING ERRCODE='22023';
        END IF;
        IF (entry.stock->>'enabled')::boolean AND (
          NOT entry.visible OR NOT (entry.stock->>'familyApproved')::boolean OR NOT (entry.stock->>'specificationsComplete')::boolean
          OR NOT (entry.stock->>'childSafetyValidated')::boolean OR (entry.stock->>'approvedQuantity') IS NULL
        ) THEN RAISE EXCEPTION 'gift_catalog_stock_requirements' USING ERRCODE='23514'; END IF;
        IF coalesce((entry.stock->>'approvedQuantity')::integer,0) < (
          SELECT coalesce(sum(r.quantity),0) FROM public.edition_gift_reservations_v2 r
          WHERE r.event_id=p_event AND r.item_id=entry.item_id AND r.status IN ('reserved','purchased','delivered')
        ) THEN RAISE EXCEPTION 'gift_catalog_stock_already_used' USING ERRCODE='23514'; END IF;
        UPDATE public.edition_gift_inventory SET family_approved=(entry.stock->>'familyApproved')::boolean,
          approved_quantity=(entry.stock->>'approvedQuantity')::integer,
          specifications_complete=(entry.stock->>'specificationsComplete')::boolean,
          child_safety_validated=(entry.stock->>'childSafetyValidated')::boolean,
          enabled=(entry.stock->>'enabled')::boolean, updated_at=clock_timestamp()
        WHERE event_id=p_event AND item_id=entry.item_id;
      END LOOP;
    END IF;
    UPDATE public.edition_gift_catalog_versions SET status='superseded' WHERE event_id=p_event AND id=live_id;
    UPDATE public.edition_gift_catalog_versions SET status='published',revision=revision+1 WHERE event_id=p_event AND id=v.id;
  ELSIF p_op='discard' THEN
    UPDATE public.edition_gift_catalog_versions SET status='discarded',revision=revision+1 WHERE event_id=p_event AND id=v.id;
  ELSIF p_op<>'open' THEN
    RAISE EXCEPTION 'gift_catalog_operation_invalid' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.edition_gift_catalog_audit(event_id,version_id,actor_id,operation,detail)
    VALUES(p_event,v.id,p_actor,p_op,jsonb_build_object('before',prior,'after',public.gift_catalog_document(p_event,v.id,false)));
  RETURN public.read_gift_catalog_manager(p_event,p_actor);
END;
$$;

CREATE FUNCTION public.read_aylla_published_gift_catalog() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.gift_catalog_document(v.event_id,v.id,true)
  FROM public.edition_gift_catalog_versions v
  JOIN public.events e ON e.id=v.event_id AND e.is_active
  WHERE v.event_id='a0f6b5a9-4d8c-4501-81b6-52929fa9da38'::uuid AND e.edition_registry_key='baby-aylla-couture' AND v.status='published';
$$;

CREATE FUNCTION public.guard_gift_catalog_reservation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  -- Re-lock for paths other than the existing RPC. No change to legacy events without a version.
  PERFORM 1 FROM public.edition_gift_inventory WHERE event_id=NEW.event_id AND item_id=NEW.item_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM public.edition_gift_catalog_versions WHERE event_id=NEW.event_id AND status='published')
     AND NOT EXISTS(
       SELECT 1 FROM public.edition_gift_catalog_items c
       JOIN public.edition_gift_catalog_versions v ON (v.event_id,v.id)=(c.event_id,c.version_id)
       WHERE c.event_id=NEW.event_id AND c.item_id=NEW.item_id AND c.visible AND v.status='published'
     ) THEN RAISE EXCEPTION 'gift_catalog_not_published' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER edition_gift_catalog_reservation_guard BEFORE INSERT ON public.edition_gift_reservations_v2
  FOR EACH ROW EXECUTE FUNCTION public.guard_gift_catalog_reservation();

REVOKE ALL ON FUNCTION public.gift_catalog_permissions(uuid,uuid), public.gift_catalog_document(uuid,uuid,boolean),
  public.read_gift_catalog_manager(uuid,uuid), public.mutate_gift_catalog(uuid,uuid,text,uuid,integer,jsonb),
  public.read_aylla_published_gift_catalog(), public.guard_gift_catalog_reservation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_gift_catalog_manager(uuid,uuid),
  public.mutate_gift_catalog(uuid,uuid,text,uuid,integer,jsonb) TO haxr_aylla_gift_admin;
GRANT EXECUTE ON FUNCTION public.read_aylla_published_gift_catalog() TO haxr_aylla_gift_runtime;
