-- CreateTable
CREATE TABLE IF NOT EXISTS "email"."dkim_selectors" (
    "id" TEXT NOT NULL,
    "domain_id" TEXT NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "state" VARCHAR(16) NOT NULL DEFAULT 'active',
    "published_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "public_confirmed_at" TIMESTAMPTZ,
    "retired_at" TIMESTAMPTZ,
    "deleted_at" TIMESTAMPTZ,

    CONSTRAINT "dkim_selectors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dkim_selectors_domain_id_name_key" ON "email"."dkim_selectors" ("domain_id", "name");

-- CreateIndex
CREATE INDEX "dkim_selectors_domain_id_state_idx" ON "email"."dkim_selectors" ("domain_id", "state");

-- AddForeignKey
ALTER TABLE "email"."dkim_selectors" ADD CONSTRAINT "dkim_selectors_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "email"."domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;
