-- CAMPAIGN-01: Idempotency-Key is a 24h lease, not a permanent uniqueness
-- property of immutable campaign generation history.
DROP INDEX "campaign_generations_organization_id_idempotency_key_key";

CREATE INDEX "campaign_generations_organization_id_idempotency_key_created_at_idx"
  ON "campaign_generations"("organization_id", "idempotency_key", "created_at" DESC);
