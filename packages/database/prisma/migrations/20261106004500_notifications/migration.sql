CREATE TYPE "notification_kind" AS ENUM ('telegram');

CREATE TABLE "notification_channels" (
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "organization_id" UUID NOT NULL,
  "kind" "notification_kind" NOT NULL DEFAULT 'telegram',
  "config_enc" TEXT NOT NULL,
  "events" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_channels_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "notification_log" (
  "id" UUID NOT NULL DEFAULT uuidv7(),
  "organization_id" UUID NOT NULL,
  "channel_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "dedup_key" TEXT NOT NULL,
  "sent_at" TIMESTAMPTZ,
  "error" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_log_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "notification_channels_organization_id_kind_key" ON "notification_channels"("organization_id", "kind");
CREATE UNIQUE INDEX "notification_channels_id_organization_id_key" ON "notification_channels"("id", "organization_id");
CREATE UNIQUE INDEX "notification_log_channel_id_dedup_key_key" ON "notification_log"("channel_id", "dedup_key");
CREATE UNIQUE INDEX "notification_log_id_organization_id_key" ON "notification_log"("id", "organization_id");
CREATE INDEX "notification_log_organization_id_created_at_idx" ON "notification_log"("organization_id", "created_at" DESC);
CREATE INDEX "notification_log_event_id_organization_id_idx" ON "notification_log"("event_id", "organization_id");

ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_log" ADD CONSTRAINT "notification_log_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_log" ADD CONSTRAINT "notification_log_channel_id_organization_id_fkey" FOREIGN KEY ("channel_id", "organization_id") REFERENCES "notification_channels"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "notification_log" ADD CONSTRAINT "notification_log_event_id_organization_id_fkey" FOREIGN KEY ("event_id", "organization_id") REFERENCES "domain_events"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;
