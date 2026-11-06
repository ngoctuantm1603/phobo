ALTER TABLE "users"
  ADD COLUMN "mfa_last_used_step" BIGINT;

ALTER TABLE "sessions"
  ADD COLUMN "mfa_verified_at" TIMESTAMPTZ;

CREATE TABLE "mfa_challenges" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "ip" TEXT,
  "user_agent" TEXT,
  "expires_at" TIMESTAMPTZ NOT NULL,
  "consumed_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "mfa_challenges_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mfa_challenges_token_hash_key" ON "mfa_challenges"("token_hash");
CREATE UNIQUE INDEX "mfa_challenges_id_organization_id_key" ON "mfa_challenges"("id", "organization_id");
CREATE INDEX "mfa_challenges_user_id_expires_at_idx" ON "mfa_challenges"("user_id", "expires_at");

ALTER TABLE "mfa_challenges"
  ADD CONSTRAINT "mfa_challenges_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "mfa_challenges"
  ADD CONSTRAINT "mfa_challenges_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
