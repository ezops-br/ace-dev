ALTER TABLE users ADD COLUMN suspended boolean NOT NULL DEFAULT false;

-- A credential issuer and an incident responder must agree which one went first.
CREATE FUNCTION staff_active_human(subject integer) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE enabled boolean;
BEGIN
  SELECT NOT h.suspended INTO enabled FROM users u JOIN users h ON h.id = coalesce(u.owner_id,u.id)
    WHERE u.id = subject AND h.kind = 'human' FOR SHARE OF h;
  RETURN coalesce(enabled,false);
END $$;

CREATE FUNCTION staff_guard_credential() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT staff_active_human(NEW.user_id) THEN
    RAISE EXCEPTION 'Account unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER active_token_owner BEFORE INSERT ON tokens FOR EACH ROW EXECUTE FUNCTION staff_guard_credential();
CREATE TRIGGER active_session_owner BEFORE INSERT ON sessions FOR EACH ROW EXECUTE FUNCTION staff_guard_credential();
CREATE TRIGGER active_link_owner BEFORE INSERT OR UPDATE ON email_links FOR EACH ROW EXECUTE FUNCTION staff_guard_credential();

CREATE TABLE staff_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor text NOT NULL,
  action text NOT NULL,
  target text NOT NULL,
  reason text NOT NULL,
  result text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE staff_hosted_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  paused boolean NOT NULL DEFAULT false,
  max_concurrent integer NOT NULL DEFAULT 4 CHECK (max_concurrent BETWEEN 1 AND 100)
);
INSERT INTO staff_hosted_policy DEFAULT VALUES;

-- Human editor reservations live until the editor owner confirms provider cleanup.
CREATE TABLE hosted_editor_slots (session_key text PRIMARY KEY);
CREATE FUNCTION staff_hosted_admission() RETURNS text LANGUAGE plpgsql AS $$
DECLARE policy staff_hosted_policy; occupied bigint;
BEGIN
  SELECT * INTO STRICT policy FROM staff_hosted_policy FOR UPDATE;
  IF policy.paused THEN RETURN 'New hosted launches are paused.'; END IF;
  -- Each reserved run counts once, including a terminal run still awaiting cleanup.
  SELECT (SELECT count(*) FROM sandboxes) +
    (SELECT count(*) FROM runs r WHERE r.start='cloud' AND r.state IN ('queued','running')
      AND NOT EXISTS (SELECT FROM sandboxes s WHERE s.run_id=r.id)) +
    (SELECT count(*) FROM hosted_editor_slots) INTO occupied;
  IF occupied >= policy.max_concurrent THEN RETURN 'Hosted capacity is full.'; END IF;
  RETURN NULL;
END $$;

-- A publisher can execute this append, without membership, session or audit-table access.
CREATE FUNCTION staff_publish_revision(expected integer, subject text, why text, next_content jsonb)
RETURNS TABLE(actor text, action text, target text, result text, "time" timestamptz)
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE current_version integer;
BEGIN
  LOCK TABLE signup_demo_templates IN SHARE ROW EXCLUSIVE MODE;
  SELECT max(version) INTO current_version FROM signup_demo_templates;
  IF current_version IS NULL OR current_version IS DISTINCT FROM expected THEN RETURN; END IF;
  INSERT INTO signup_demo_templates(version,publisher,content) VALUES (current_version+1,subject,next_content);
  RETURN QUERY INSERT INTO staff_audit AS a(actor,action,target,reason,result)
    VALUES(subject,'publish','signup demo',why,'Published revision '||(current_version+1))
    RETURNING a.actor,a.action,a.target,a.result,a.occurred_at;
END $$;

-- Lock the policy through this read-only decision. The customer runtime cannot update the policy.
ALTER FUNCTION staff_hosted_admission() SECURITY DEFINER;
CREATE FUNCTION staff_hosted_launch_open() RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER AS $$
  SELECT NOT paused FROM staff_hosted_policy WHERE singleton FOR SHARE
$$;

-- Pin each definer's name resolution to a trusted schema. A caller's temporary tables come last.
DO $$ DECLARE fn text; BEGIN
  FOREACH fn IN ARRAY ARRAY['staff_publish_revision(integer,text,text,jsonb)','staff_hosted_admission()','staff_hosted_launch_open()']
  LOOP
    EXECUTE format('ALTER FUNCTION %I.%s SET search_path=pg_catalog,%I,pg_temp',current_schema(),fn,current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %I.%s FROM PUBLIC',current_schema(),fn);
  END LOOP;
END $$;
