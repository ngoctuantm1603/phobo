-- CreateEnum
CREATE TYPE "meta_connection_status" AS ENUM ('active', 'expired', 'revoked', 'needs_reconnect');

-- CreateEnum
CREATE TYPE "facebook_page_status" AS ENUM ('active', 'disconnected', 'limited');

-- CreateEnum
CREATE TYPE "page_grant_permission" AS ENUM ('view', 'publish', 'approve', 'analytics');

-- CreateTable
CREATE TABLE "meta_connections" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "connected_by_user_id" UUID NOT NULL,
    "provider_user_id" TEXT NOT NULL,
    "provider_app_id" TEXT NOT NULL,
    "user_token_enc" TEXT NOT NULL,
    "token_expires_at" TIMESTAMPTZ,
    "granted_scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "meta_connection_status" NOT NULL DEFAULT 'active',
    "last_checked_at" TIMESTAMPTZ,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "meta_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "facebook_pages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "brand_id" UUID,
    "meta_connection_id" UUID NOT NULL,
    "provider_page_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "picture_url" TEXT,
    "page_token_enc" TEXT NOT NULL,
    "tasks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "capabilities" JSONB NOT NULL DEFAULT '{}',
    "capability_checked_at" TIMESTAMPTZ,
    "status" "facebook_page_status" NOT NULL DEFAULT 'active',
    "imported_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "archived_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "facebook_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "page_grants" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "facebook_page_id" UUID NOT NULL,
    "permissions" "page_grant_permission"[] DEFAULT ARRAY[]::"page_grant_permission"[],
    "granted_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "page_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "meta_connections_organization_id_status_idx" ON "meta_connections"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "meta_connections_id_organization_id_key" ON "meta_connections"("id", "organization_id");

-- CreateIndex
CREATE INDEX "facebook_pages_organization_id_status_id_idx" ON "facebook_pages"("organization_id", "status", "id");

-- CreateIndex
CREATE UNIQUE INDEX "facebook_pages_organization_id_provider_page_id_key" ON "facebook_pages"("organization_id", "provider_page_id");

-- CreateIndex
CREATE UNIQUE INDEX "facebook_pages_id_organization_id_key" ON "facebook_pages"("id", "organization_id");

-- CreateIndex
CREATE INDEX "page_grants_organization_id_facebook_page_id_idx" ON "page_grants"("organization_id", "facebook_page_id");

-- CreateIndex
CREATE UNIQUE INDEX "page_grants_membership_id_facebook_page_id_key" ON "page_grants"("membership_id", "facebook_page_id");

-- AddForeignKey
ALTER TABLE "meta_connections" ADD CONSTRAINT "meta_connections_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "facebook_pages" ADD CONSTRAINT "facebook_pages_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "facebook_pages" ADD CONSTRAINT "facebook_pages_brand_id_organization_id_fkey" FOREIGN KEY ("brand_id", "organization_id") REFERENCES "brands"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "facebook_pages" ADD CONSTRAINT "facebook_pages_meta_connection_id_organization_id_fkey" FOREIGN KEY ("meta_connection_id", "organization_id") REFERENCES "meta_connections"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_grants" ADD CONSTRAINT "page_grants_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_grants" ADD CONSTRAINT "page_grants_membership_id_organization_id_fkey" FOREIGN KEY ("membership_id", "organization_id") REFERENCES "memberships"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_grants" ADD CONSTRAINT "page_grants_facebook_page_id_organization_id_fkey" FOREIGN KEY ("facebook_page_id", "organization_id") REFERENCES "facebook_pages"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;
