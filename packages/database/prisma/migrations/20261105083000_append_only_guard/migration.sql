-- DB-01: append-only ở tầng DB cho audit_logs và domain_events (ARCHITECTURE-v0.2 §8, SCHEMA-v0.2 §8.6).
-- Trigger thay vì GRANT vì role dev là chủ bảng; áp dụng cho mọi role kể cả superuser-app.
-- Cửa thoát duy nhất: SET LOCAL phobo.allow_append_only_mutation = 'on' trong transaction (tooling withAppendOnlyBypass),
-- dành cho cleanup test / compensating migration / xóa tenant theo quy trình. Code nghiệp vụ không được dùng.
CREATE OR REPLACE FUNCTION phobo_reject_mutation() RETURNS trigger AS $$
BEGIN
  IF current_setting('phobo.allow_append_only_mutation', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'append-only: % không cho phép % (PhoBo)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION phobo_reject_mutation();

CREATE TRIGGER domain_events_append_only
  BEFORE UPDATE OR DELETE ON "domain_events"
  FOR EACH ROW EXECUTE FUNCTION phobo_reject_mutation();

-- DB-00-REVIEW SHOULD-2: unique (key, organization_id) không chặn trùng khi organization_id IS NULL.
CREATE UNIQUE INDEX "feature_flags_global_key_key"
  ON "feature_flags" ("key") WHERE "organization_id" IS NULL;
