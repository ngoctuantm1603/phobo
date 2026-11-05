-- Preserve the remaining 24h lease for generations created before the
-- lease-backed repository was deployed. Keep only the newest generation for
-- each tenant/key; expired history remains solely in campaign_generations.
INSERT INTO "idempotency_keys" (
  "id",
  "organization_id",
  "scope",
  "key",
  "request_hash",
  "resource_id",
  "response_status",
  "response_body",
  "expires_at",
  "completed_at",
  "created_at"
)
SELECT
  (md5(g."id"::text || ':campaign.generate'))::uuid,
  g."organization_id",
  'campaign.generate',
  g."idempotency_key",
  encode(sha256(convert_to(g."campaign_id"::text, 'UTF8')), 'hex'),
  g."id",
  201,
  jsonb_build_object('campaignId', g."campaign_id", 'generationId', g."id"),
  g."created_at" + INTERVAL '24 hours',
  g."created_at",
  g."created_at"
FROM (
  SELECT DISTINCT ON ("organization_id", "idempotency_key") *
  FROM "campaign_generations"
  WHERE "created_at" + INTERVAL '24 hours' > CURRENT_TIMESTAMP
  ORDER BY "organization_id", "idempotency_key", "created_at" DESC, "id" DESC
) g
ON CONFLICT ("organization_id", "scope", "key") DO NOTHING;
