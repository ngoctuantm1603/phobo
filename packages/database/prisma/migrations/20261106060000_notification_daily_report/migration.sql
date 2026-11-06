ALTER TABLE "notification_channels"
  ADD COLUMN "daily_report_hour" SMALLINT,
  ADD COLUMN "daily_report_last_sent_date" DATE;

ALTER TABLE "notification_channels"
  ADD CONSTRAINT "notification_channels_daily_report_hour_check"
  CHECK ("daily_report_hour" IS NULL OR "daily_report_hour" BETWEEN 0 AND 23);
