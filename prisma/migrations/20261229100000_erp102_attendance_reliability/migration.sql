-- ERP-102: additive; never deletes, merges, or rewrites historical rows.
-- Run only after preflight/reviewer approval on isolated staging.
BEGIN;
-- Prevent inserts/updates between preflight and constraint creation.
LOCK TABLE "attendances" IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
    IF EXISTS (
        SELECT "userId" FROM "attendances"
        WHERE "status" = 'CHECKED_IN'
        GROUP BY "userId" HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'ERP-102 preflight: multiple CHECKED_IN rows exist; reconcile with decision owner before migrating';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "attendances"
        WHERE ("status" = 'CHECKED_IN' AND "checkOutTime" IS NOT NULL)
           OR ("status" IN ('CHECKED_OUT', 'AUTO_CHECKOUT') AND "checkOutTime" IS NULL)
           OR ("checkOutTime" IS NOT NULL AND "checkOutTime" < "checkInTime")
    ) THEN
        RAISE EXCEPTION 'ERP-102 preflight: inconsistent timestamps/status exist; reconcile before migrating';
    END IF;
END $$;

ALTER TABLE "attendances"
    ADD COLUMN "checkInRequestId" UUID,
    ADD COLUMN "checkOutRequestId" UUID;

CREATE UNIQUE INDEX "attendances_userId_checkInRequestId_key"
    ON "attendances" ("userId", "checkInRequestId");
CREATE UNIQUE INDEX "attendances_userId_checkOutRequestId_key"
    ON "attendances" ("userId", "checkOutRequestId");

-- A user can have any number of closed rows (including on the same day).
CREATE UNIQUE INDEX "attendances_one_open_per_user"
    ON "attendances" ("userId") WHERE "status" = 'CHECKED_IN';

ALTER TABLE "attendances" ADD CONSTRAINT "attendances_consistent_state"
    CHECK (
        ("status" <> 'CHECKED_IN' OR "checkOutTime" IS NULL)
        AND ("status" NOT IN ('CHECKED_OUT', 'AUTO_CHECKOUT') OR "checkOutTime" IS NOT NULL)
        AND ("checkOutTime" IS NULL OR "checkOutTime" >= "checkInTime")
    );

COMMIT;
