-- CreateTable
CREATE TABLE IF NOT EXISTS "email"."ip_reputation_samples" (
    "id" TEXT NOT NULL,
    "ip_address" VARCHAR(45) NOT NULL,
    "blocklist" VARCHAR(120) NOT NULL,
    "listed" BOOLEAN NOT NULL DEFAULT false,
    "response" VARCHAR(64),
    "checked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ip_reputation_samples_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ip_reputation_samples_ip_address_blocklist_checked_at_idx" ON "email"."ip_reputation_samples" ("ip_address", "blocklist", "checked_at");
