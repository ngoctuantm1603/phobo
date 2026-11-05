CREATE TYPE "publication_status" AS ENUM ('scheduled','queued','processing','published','failed_retryable','failed_permanent','unknown','reconciling','needs_review','cancelled');
CREATE TYPE "publication_attempt_outcome" AS ENUM ('ok','not_sent','sent_unknown','permission','fatal');
CREATE TYPE "seed_comment_status" AS ENUM ('pending','posted','failed','skipped');

ALTER TABLE "approvals" ADD CONSTRAINT "approvals_id_organization_id_content_version_id_key"
  UNIQUE ("id", "organization_id", "content_version_id");

CREATE TABLE "publications" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "campaign_id" UUID,
  "campaign_generation_id" UUID,
  "content_item_id" UUID NOT NULL,
  "content_version_id" UUID NOT NULL,
  "content_variant_id" UUID,
  "approval_id" UUID NOT NULL,
  "facebook_page_id" UUID NOT NULL,
  "scheduled_at" TIMESTAMPTZ NOT NULL,
  "status" "publication_status" NOT NULL DEFAULT 'scheduled',
  "generation" INTEGER NOT NULL DEFAULT 1,
  "rendered_payload" JSONB NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "attempts_count" INTEGER NOT NULL DEFAULT 0,
  "next_retry_at" TIMESTAMPTZ,
  "provider_post_id" TEXT,
  "provider_permalink" TEXT,
  "published_at" TIMESTAMPTZ,
  "last_error_class" TEXT,
  "last_error_message" TEXT,
  "needs_review_reason" TEXT,
  "created_by" UUID NOT NULL,
  "paused_at" TIMESTAMPTZ,
  "cancelled_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL,
  CONSTRAINT "publications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "publications_id_organization_id_key" ON "publications" ("id", "organization_id");
CREATE UNIQUE INDEX "publications_active_schedule_unique"
  ON "publications" ("facebook_page_id", "content_version_id", "scheduled_at")
  WHERE "status" <> 'cancelled'::"publication_status";
CREATE INDEX "publications_status_scheduled_at_idx" ON "publications" ("status", "scheduled_at");
CREATE INDEX "publications_fingerprint_idx" ON "publications" ("fingerprint");
CREATE INDEX "publications_campaign_id_idx" ON "publications" ("campaign_id");
CREATE INDEX "publications_organization_id_facebook_page_id_scheduled_at_idx"
  ON "publications" ("organization_id", "facebook_page_id", "scheduled_at");
ALTER TABLE "publications" ADD CONSTRAINT "publications_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "publications" ADD CONSTRAINT "publications_content_item_id_organization_id_fkey"
  FOREIGN KEY ("content_item_id", "organization_id") REFERENCES "content_items"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "publications" ADD CONSTRAINT "publications_content_version_id_organization_id_fkey"
  FOREIGN KEY ("content_version_id", "organization_id") REFERENCES "content_versions"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "publications" ADD CONSTRAINT "publications_content_variant_id_organization_id_fkey"
  FOREIGN KEY ("content_variant_id", "organization_id") REFERENCES "content_variants"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "publications" ADD CONSTRAINT "publications_approval_id_organization_id_content_version_id_fkey"
  FOREIGN KEY ("approval_id", "organization_id", "content_version_id")
  REFERENCES "approvals"("id", "organization_id", "content_version_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "publications" ADD CONSTRAINT "publications_facebook_page_id_organization_id_fkey"
  FOREIGN KEY ("facebook_page_id", "organization_id") REFERENCES "facebook_pages"("id", "organization_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "publications" ADD CONSTRAINT "publications_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "publication_attempts" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "publication_id" UUID NOT NULL,
  "attempt_no" INTEGER NOT NULL,
  "generation" INTEGER NOT NULL,
  "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMPTZ,
  "outcome" "publication_attempt_outcome",
  "request_summary" JSONB NOT NULL DEFAULT '{}',
  "response_summary" JSONB NOT NULL DEFAULT '{}',
  "provider_error_code" TEXT,
  "provider_error_subcode" TEXT,
  "latency_ms" INTEGER,
  CONSTRAINT "publication_attempts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "publication_attempts_publication_id_attempt_no_key"
  ON "publication_attempts" ("publication_id", "attempt_no");
CREATE INDEX "publication_attempts_organization_id_publication_id_attempt_no_idx"
  ON "publication_attempts" ("organization_id", "publication_id", "attempt_no");
ALTER TABLE "publication_attempts" ADD CONSTRAINT "publication_attempts_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "publication_attempts" ADD CONSTRAINT "publication_attempts_publication_id_organization_id_fkey"
  FOREIGN KEY ("publication_id", "organization_id") REFERENCES "publications"("id", "organization_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TRIGGER publication_attempts_append_only
  BEFORE UPDATE OR DELETE ON "publication_attempts"
  FOR EACH ROW EXECUTE FUNCTION phobo_reject_mutation();

CREATE TABLE "seed_comments" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "publication_id" UUID NOT NULL,
  "sort_order" INTEGER NOT NULL,
  "body" TEXT NOT NULL,
  "status" "seed_comment_status" NOT NULL DEFAULT 'pending',
  "provider_comment_id" TEXT,
  "error" TEXT,
  CONSTRAINT "seed_comments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "seed_comments_publication_id_sort_order_key"
  ON "seed_comments" ("publication_id", "sort_order");
CREATE INDEX "seed_comments_organization_id_publication_id_idx"
  ON "seed_comments" ("organization_id", "publication_id");
ALTER TABLE "seed_comments" ADD CONSTRAINT "seed_comments_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "seed_comments" ADD CONSTRAINT "seed_comments_publication_id_organization_id_fkey"
  FOREIGN KEY ("publication_id", "organization_id") REFERENCES "publications"("id", "organization_id")
  ON DELETE CASCADE ON UPDATE CASCADE;
