-- No inferred site codes, historical payment dates or backfilled financial records.
ALTER TABLE sites ADD COLUMN permanent_code VARCHAR(40);
CREATE UNIQUE INDEX sites_permanent_code_key ON sites(permanent_code);
ALTER TABLE sites ADD CONSTRAINT sites_permanent_code_format CHECK (permanent_code ~ '^[A-Z0-9][A-Z0-9-]{0,39}$');
CREATE FUNCTION protect_permanent_site_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.permanent_code IS NOT NULL AND NEW.permanent_code IS DISTINCT FROM OLD.permanent_code THEN
    RAISE EXCEPTION 'Permanent site code cannot be changed';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER sites_permanent_code_immutable BEFORE UPDATE ON sites FOR EACH ROW EXECUTE FUNCTION protect_permanent_site_code();

CREATE TABLE voucher_sequences (
  period VARCHAR(7) PRIMARY KEY CHECK (period ~ '^\d{4}/(0[1-9]|1[0-2])$'),
  last_serial INTEGER NOT NULL CHECK (last_serial > 0)
);
CREATE TABLE payment_vouchers (
  id SERIAL PRIMARY KEY,
  number VARCHAR(100) NOT NULL UNIQUE,
  request_id INTEGER NOT NULL UNIQUE REFERENCES payment_requests(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  payment_date DATE NOT NULL,
  recipient_id INTEGER NOT NULL,
  recipient_type VARCHAR(20) NOT NULL CHECK (recipient_type = 'WORKER'),
  recipient_name VARCHAR(100) NOT NULL,
  project_id INTEGER NOT NULL,
  project_name VARCHAR(100) NOT NULL,
  site_id UUID NOT NULL,
  site_name TEXT NOT NULL,
  site_code VARCHAR(40) NOT NULL,
  expense_head VARCHAR(100) NOT NULL,
  amount DECIMAL(10,2) NOT NULL CHECK (amount > 0),
  currency VARCHAR(3) NOT NULL CHECK (currency = 'INR'),
  actor_id INTEGER NOT NULL,
  payment_reference VARCHAR(200) NOT NULL,
  remarks TEXT,
  action VARCHAR(40) NOT NULL,
  batch_key UUID NOT NULL,
  fingerprint VARCHAR(64) NOT NULL,
  period VARCHAR(7) NOT NULL,
  serial INTEGER NOT NULL CHECK (serial > 0),
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(period,serial)
);
CREATE INDEX payment_vouchers_payment_date_id_idx ON payment_vouchers(payment_date,id);
CREATE TRIGGER payment_vouchers_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON payment_vouchers
FOR EACH STATEMENT EXECUTE FUNCTION prevent_expense_audit_mutation();
