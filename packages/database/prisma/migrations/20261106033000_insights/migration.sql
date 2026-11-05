CREATE TYPE "insight_metric" AS ENUM (
  'followers_count',
  'post_engagements',
  'media_views',
  'media_views_unique'
);

CREATE TYPE "insight_period" AS ENUM ('day', 'lifetime');
CREATE TYPE "insight_sync_status" AS ENUM ('running', 'ok', 'failed');

CREATE TABLE "page_metric_snapshots" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "facebook_page_id" UUID NOT NULL,
  "metric" "insight_metric" NOT NULL,
  "period" "insight_period" NOT NULL,
  "metric_date" DATE NOT NULL,
  "value" BIGINT NOT NULL,
  "fetched_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "page_metric_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "page_metric_snapshots_id_organization_id_key"
  ON "page_metric_snapshots"("id", "organization_id");
CREATE UNIQUE INDEX "page_metric_snapshots_facebook_page_id_metric_period_metric_date_key"
  ON "page_metric_snapshots"("facebook_page_id", "metric", "period", "metric_date");
CREATE INDEX "page_metric_snapshots_organization_id_facebook_page_id_metric_period_metric_date_idx"
  ON "page_metric_snapshots"("organization_id", "facebook_page_id", "metric", "period", "metric_date");
CREATE INDEX "page_metric_snapshots_organization_id_metric_metric_date_idx"
  ON "page_metric_snapshots"("organization_id", "metric", "metric_date");

ALTER TABLE "page_metric_snapshots"
  ADD CONSTRAINT "page_metric_snapshots_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "page_metric_snapshots"
  ADD CONSTRAINT "page_metric_snapshots_facebook_page_id_organization_id_fkey"
  FOREIGN KEY ("facebook_page_id", "organization_id")
  REFERENCES "facebook_pages"("id", "organization_id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "insight_sync_runs" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "facebook_page_id" UUID NOT NULL,
  "range_start" DATE NOT NULL,
  "range_end" DATE NOT NULL,
  "status" "insight_sync_status" NOT NULL DEFAULT 'running',
  "error" TEXT,
  "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMPTZ,
  CONSTRAINT "insight_sync_runs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "insight_sync_runs_id_organization_id_key"
  ON "insight_sync_runs"("id", "organization_id");
CREATE INDEX "insight_sync_runs_organization_id_facebook_page_id_started_at_idx"
  ON "insight_sync_runs"("organization_id", "facebook_page_id", "started_at" DESC);
CREATE INDEX "insight_sync_runs_organization_id_status_started_at_idx"
  ON "insight_sync_runs"("organization_id", "status", "started_at" DESC);

ALTER TABLE "insight_sync_runs"
  ADD CONSTRAINT "insight_sync_runs_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "insight_sync_runs"
  ADD CONSTRAINT "insight_sync_runs_facebook_page_id_organization_id_fkey"
  FOREIGN KEY ("facebook_page_id", "organization_id")
  REFERENCES "facebook_pages"("id", "organization_id")
  ON DELETE CASCADE ON UPDATE CASCADE;
