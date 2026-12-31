-- Additive only: existing expense rows get a concurrency counter, not invented history.
ALTER TABLE "payment_requests" ADD COLUMN "action_version" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "payment_action_logs" (
    "id" SERIAL PRIMARY KEY,
    "request_id" INTEGER NOT NULL REFERENCES "payment_requests"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    "version" INTEGER NOT NULL CHECK ("version" > 0),
    "action" VARCHAR(40) NOT NULL,
    "previous_status" "PaymentStatus",
    "new_status" "PaymentStatus" NOT NULL,
    "remarks" TEXT,
    "actor_id" INTEGER NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    "actor_role" VARCHAR(30) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "budget_override" BOOLEAN NOT NULL DEFAULT false,
    "details" JSONB,
    CONSTRAINT "payment_action_logs_remarks_required" CHECK (
        NOT ("action" IN ('REJECT', 'PARTIAL_REJECT', 'DIRECT_APPROVE') OR "budget_override")
        OR ("remarks" IS NOT NULL AND "remarks" ~ '[^[:space:]]')
    )
);
CREATE UNIQUE INDEX "payment_action_logs_request_id_version_key" ON "payment_action_logs"("request_id", "version");
CREATE INDEX "payment_action_logs_request_id_created_at_id_idx" ON "payment_action_logs"("request_id", "created_at", "id");

CREATE FUNCTION prevent_expense_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Expense action history is immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER "payment_action_logs_immutable"
BEFORE UPDATE OR DELETE OR TRUNCATE ON "payment_action_logs"
FOR EACH STATEMENT EXECUTE FUNCTION prevent_expense_audit_mutation();
