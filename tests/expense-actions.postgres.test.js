// Uses ONLY an explicitly named, loopback test database and a fresh schema.
// Does not read .env or DATABASE_URL. Run after generating the Prisma client.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { performExpenseAction, parseExpenseIds, getExpenseHistory } from "../lib/expense-actions.js";
import { voucherPeriod, requireVoucherAdmin, voucherFilters } from "../lib/payment-vouchers.js";
import { amountInWords, voucherHtml } from "../lib/voucher-document.js";
import { inspectExpenseSchema, expenseMigrations } from "../lib/expense-schema-status.js";

const connection = process.env.ERP106_TEST_DATABASE_URL;
if (!connection) throw new Error("Set ERP106_TEST_DATABASE_URL to a dedicated loopback database named erp106_test");
const url = new URL(connection);
if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1"].includes(url.hostname)
    || url.pathname !== "/erp106_test" || url.search || url.hash) throw new Error("Only the dedicated local erp106_test database is permitted");
const schema = `erp106_${randomUUID().replaceAll("-", "")}`;
const adminPool = new pg.Pool({ connectionString: connection });
const pool = new pg.Pool({ connectionString: connection, max: 8, options: `-c search_path=${schema}` });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool, { schema }) });
const manager = { id: 2 }, superadmin = { id: 3 }, supervisor = { id: 1 };
let historicalBefore, historicalAfter, schemaBeforeMigration;

before(async () => {
    await adminPool.query(`CREATE SCHEMA "${schema}"`);
    await pool.query(`
        CREATE TYPE "PaymentStatus" AS ENUM ('PENDING_PM','PENDING_ADMIN','APPROVED','PAID','REJECTED');
        CREATE TABLE users (id serial PRIMARY KEY, phone varchar(15) UNIQUE NOT NULL, dob varchar(100) NOT NULL, role varchar(30) NOT NULL, name varchar(100), created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "assignedSiteId" uuid);
        CREATE TABLE projects (id serial PRIMARY KEY, name varchar(100) NOT NULL, description text, status varchar(20) NOT NULL DEFAULT 'ACTIVE', expense_heads text[] NOT NULL DEFAULT '{}', budget decimal(12,2), created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE "_ProjectManagers" ("A" integer NOT NULL REFERENCES projects(id), "B" integer NOT NULL REFERENCES users(id), PRIMARY KEY ("A","B"));
        CREATE TABLE payment_requests (id serial PRIMARY KEY, status "PaymentStatus" NOT NULL DEFAULT 'PENDING_PM', total_amount decimal(10,2) NOT NULL, supervisor_id integer NOT NULL REFERENCES users(id), pm_id integer REFERENCES users(id), pm_bypassed boolean NOT NULL DEFAULT false, project_id integer NOT NULL REFERENCES projects(id), created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE materials (id serial PRIMARY KEY, name varchar(100) NOT NULL, quantity integer NOT NULL, unit_price decimal(10,2) NOT NULL, description text, image_url text, image_file_id text, request_id integer NOT NULL REFERENCES payment_requests(id), worker_id integer);
        CREATE TABLE workers (id serial PRIMARY KEY, name varchar(100) NOT NULL, phone varchar(15), address text, designation varchar(100), joining_date timestamp(3), status varchar(20) NOT NULL DEFAULT 'ACTIVE', notes text, created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE sites (id uuid PRIMARY KEY, name text NOT NULL, latitude double precision NOT NULL DEFAULT 0, longitude double precision NOT NULL DEFAULT 0, radius double precision NOT NULL DEFAULT 30, status text NOT NULL DEFAULT 'ACTIVE', "createdBy" integer NOT NULL, "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
        INSERT INTO workers(id,name) VALUES (1,'Synthetic worker A'),(2,'Synthetic worker B');
        INSERT INTO sites(id,name,"createdBy") VALUES ('00000000-0000-4000-8000-00000000000a','Synthetic Site A',3),('00000000-0000-4000-8000-00000000000b','Synthetic Site B',3);
        CREATE TABLE project_progress (id serial PRIMARY KEY, percentage integer NOT NULL, date varchar(100) NOT NULL, notes text, project_id integer NOT NULL REFERENCES projects(id), user_id integer NOT NULL REFERENCES users(id), created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
        INSERT INTO users(id,phone,dob,role,name) VALUES (1,'001','synthetic','SUPERVISOR','Synthetic submitter'),(2,'002','synthetic','PROJECT_MANAGER','Synthetic manager'),(3,'003','synthetic','SUPER_ADMIN','Synthetic admin'),(4,'004','synthetic','SUPERVISOR','Other submitter'),(5,'005','synthetic','PROJECT_MANAGER','Unassigned manager');
        INSERT INTO projects(name) VALUES ('Historical synthetic project');
        INSERT INTO payment_requests(status,total_amount,supervisor_id,project_id,created_at,updated_at) VALUES ('PAID',12.34,1,1,'2026-01-01','2026-01-02');
    `);
    historicalBefore = (await pool.query("SELECT to_jsonb(r) AS row FROM payment_requests r WHERE id=1")).rows[0].row;
    schemaBeforeMigration = await inspectExpenseSchema(pool);
    await assert.rejects(prisma.site.findMany(), { code: "P2022" });
    await assert.rejects(prisma.paymentRequest.findMany(), { code: "P2022" });
    const migration = await readFile(new URL("../prisma/migrations/20261231090000_erp106_expense_action_history/migration.sql", import.meta.url), "utf8");
    await pool.query(migration);
    await pool.query(await readFile(new URL("../prisma/migrations/20270101090000_erp107_108_payment_vouchers/migration.sql", import.meta.url), "utf8"));
    await pool.query("UPDATE sites SET permanent_code=CASE WHEN name='Synthetic Site A' THEN 'SITE-A' ELSE 'SITE-B' END");
    historicalAfter = (await pool.query("SELECT to_jsonb(r) - 'action_version' AS row FROM payment_requests r WHERE id=1")).rows[0].row;
}, { timeout: 30000 });

after(async () => {
    if (process.env.ERP107108_DB_EVIDENCE === "true") {
        const outcomes = (await pool.query(`SELECT r.id AS request_id,r.status,r.total_amount::text,r.action_version,v.number AS voucher_number,
            (SELECT count(*)::int FROM payment_vouchers x WHERE x.request_id=r.id) AS voucher_count,
            (SELECT count(*)::int FROM payment_action_logs l WHERE l.request_id=r.id AND l.new_status='PAID') AS financial_audit_count
            FROM payment_requests r LEFT JOIN payment_vouchers v ON v.request_id=r.id ORDER BY r.id`)).rows;
        await mkdir("docs/verification/ERP-107-108/database-evidence",{recursive:true});
        await writeFile("docs/verification/ERP-107-108/database-evidence/postgres-test-outcomes.json",JSON.stringify({testDate:new Date().toISOString(),environment:"isolated random schema, loopback PostgreSQL 18; synthetic records only",outcomes},null,2));
    }
    await prisma.$disconnect();
    if (!pool.ended) await pool.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await adminPool.end();
});

async function fixture({ status = "PENDING_PM", amount = 40, budget = 1000, projectId, materials = 1 } = {}) {
    const project = projectId ? { id: projectId } : await prisma.project.create({ data: { name: "Synthetic project", budget, expense_heads: ["Labour"] } });
    await pool.query('INSERT INTO "_ProjectManagers"("A","B") VALUES ($1,2) ON CONFLICT DO NOTHING', [project.id]);
    return prisma.paymentRequest.create({ data: {
        status, total_amount: amount, project_id: project.id, supervisor_id: 1,
        materials: { create: Array.from({ length: materials }, (_, i) => ({ name: `Synthetic item ${i}`, quantity: 1, unit_price: amount / materials, worker_id: 1 })) }
    }, include: { materials: true } });
}
const paymentBody = (overrides = {}) => ({ payment: { idempotencyKey: randomUUID(), confirmedExternalPayment: true, siteId: "00000000-0000-4000-8000-00000000000a", expenseHead: "Labour", paymentDate: "2026-12-31", reference: "SYNTHETIC-EXTERNAL-REFERENCE", ...overrides } });
const act = (r, who, action, body = {}) => performExpenseAction(prisma, who, [r.id], action, { ...(action === "mark-paid" ? paymentBody() : {}), ...body });
const logs = r => prisma.paymentActionLog.findMany({ where: { request_id: r.id }, orderBy: { id: "asc" } });
const state = r => prisma.paymentRequest.findUnique({ where: { id: r.id } });
const rejectsStatus = (promise, status) => assert.rejects(promise, e => e.status === status);

test("ERP-107/108 schema preflight diagnoses the reported P2022 failures and additive migrations restore both reads", async () => {
    assert.equal(schemaBeforeMigration.ready, false);
    assert.deepEqual(schemaBeforeMigration.missingTables, ["payment_action_logs", "payment_vouchers", "voucher_sequences"]);
    assert.deepEqual(schemaBeforeMigration.missingColumns, ["payment_requests.action_version", "sites.permanent_code"]);
    const client = await pool.connect();
    try {
        await client.query("BEGIN READ ONLY");
        const status = await inspectExpenseSchema(client);
        assert.equal(status.ready, true);
        assert.equal(status.migrationHistory, "untracked");
        assert.deepEqual(status.missingTables, []);
        assert.deepEqual(status.missingColumns, []);
        assert.deepEqual(status.missingTriggers, []);
    } finally { await client.query("ROLLBACK"); client.release(); }
    assert.ok((await prisma.site.findMany()).length);
    assert.ok((await prisma.paymentRequest.findMany()).length);
    assert.deepEqual(historicalAfter, historicalBefore);
});

test("ERP-107/108 schema preflight detects pending/failed deployment history and disabled immutability guards", async () => {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        await client.query("CREATE TABLE _prisma_migrations (migration_name text, finished_at timestamptz, rolled_back_at timestamptz)");
        let status = await inspectExpenseSchema(client);
        assert.equal(status.ready, false);
        assert.deepEqual(status.pendingMigrations, expenseMigrations);
        await client.query("INSERT INTO _prisma_migrations(migration_name) VALUES ($1)", [expenseMigrations[0]]);
        status = await inspectExpenseSchema(client);
        assert.deepEqual(status.failedMigrations, [expenseMigrations[0]]);
        await client.query("UPDATE _prisma_migrations SET finished_at=now()");
        await client.query("INSERT INTO _prisma_migrations(migration_name,finished_at) VALUES ($1,now())", [expenseMigrations[1]]);
        assert.equal((await inspectExpenseSchema(client)).ready, true);
        await client.query("ALTER TABLE payment_vouchers DISABLE TRIGGER payment_vouchers_immutable");
        status = await inspectExpenseSchema(client);
        assert.equal(status.ready, false);
        assert.deepEqual(status.missingTriggers, ["payment_vouchers_immutable"]);
    } finally { await client.query("ROLLBACK"); client.release(); }
});

test("ERP-107 combined actions preserve amount, identity, bypass and one financial audit outcome", async () => {
    for (const [status, action, audit] of [["PENDING_PM","direct-approve-and-pay","DIRECT_APPROVE_AND_PAY"], ["PENDING_ADMIN","approve-and-pay","APPROVE_AND_PAY"]]) {
        const r = await fixture({ status, amount: "5000.15", budget: 10000 });
        const result = await act(r, superadmin, action, { ...paymentBody(), remarks: "Verified external payment" });
        assert.equal(result.newStatus,"PAID");
        assert.equal(result.vouchers.length,1);
        const [v] = result.vouchers, [log] = await logs(r);
        assert.equal(v.request_id,r.id); assert.equal(v.amount.toFixed(2),"5000.15"); assert.equal(v.currency,"INR");
        assert.equal(v.recipient_id,1); assert.equal(v.recipient_name,"Synthetic worker A");
        assert.equal(log.action,audit); assert.equal(log.new_status,"PAID"); assert.equal(log.previous_status,status);
        assert.equal(log.details.voucherId,v.id); assert.equal((await state(r)).action_version,1);
        assert.equal((await state(r)).pm_bypassed,status === "PENDING_PM");
        if (status === "PENDING_PM") assert.equal((await state(r)).pm_id,superadmin.id);
    }
});

test("ERP-107 strict current status, DB role, remarks and payment validation", async () => {
    const r = await fixture();
    for (const who of [manager, supervisor, { id: 1, role: "SUPER_ADMIN" }])
        await rejectsStatus(act(r, who, "direct-approve-and-pay", { ...paymentBody(), remarks: "Reviewed" }),403);
    await rejectsStatus(act(r,null,"direct-approve-and-pay",paymentBody()),401);
    await rejectsStatus(act(r,superadmin,"approve-and-pay",paymentBody()),400);
    for (const body of [{}, paymentBody(), { ...paymentBody(), remarks: "   " },
        { ...paymentBody({confirmedExternalPayment:false}),remarks:"Reviewed" },
        { ...paymentBody({paymentDate:"2026-02-30"}),remarks:"Reviewed" },
        { ...paymentBody({paymentDate:"2099-01-01"}),remarks:"Reviewed" },
        { ...paymentBody({currency:"USD"}),remarks:"Reviewed" },
        { ...paymentBody({reference:"  "}),remarks:"Reviewed" }])
        await rejectsStatus(act(r,superadmin,"direct-approve-and-pay",body),400);
    assert.equal((await state(r)).status,"PENDING_PM"); assert.deepEqual(await logs(r),[]);
    for (const status of ["APPROVED","PAID","REJECTED"]) {
        const invalid = await fixture({status});
        await rejectsStatus(act(invalid,superadmin,"approve-and-pay",paymentBody()),400);
    }
});

test("ERP-107 budget overrides require remarks and do not double count PENDING_ADMIN", async () => {
    const within = await fixture({status:"PENDING_ADMIN",amount:60,budget:100});
    await act(within,superadmin,"approve-and-pay",paymentBody());
    const over = await fixture({status:"PENDING_ADMIN",amount:120,budget:100});
    await rejectsStatus(act(over,superadmin,"approve-and-pay",paymentBody()),409);
    await rejectsStatus(act(over,superadmin,"approve-and-pay",{...paymentBody(),overrideBudget:true}),400);
    await act(over,superadmin,"approve-and-pay",{...paymentBody(),overrideBudget:true,remarks:"Reviewed additional allocation"});
    assert.equal((await logs(over))[0].budget_override,true);
});

test("ERP-107 identical concurrent requests and network retries produce one voucher and audit; changed details conflict", async () => {
    const r = await fixture(), body = {...paymentBody(),remarks:"Confirmed"};
    const results = await Promise.allSettled([act(r,superadmin,"direct-approve-and-pay",body),act(r,superadmin,"direct-approve-and-pay",body)]);
    assert.ok(results.some(x => x.status === "fulfilled"));
    for (const x of results.filter(x => x.status === "rejected")) assert.equal(x.reason.status,409);
    const replay = await act(r,superadmin,"direct-approve-and-pay",body);
    assert.equal(replay.replayed,true); assert.equal(replay.vouchers.length,1);
    const upperCaseReplay=await act(r,superadmin,"direct-approve-and-pay",{...body,payment:{...body.payment,idempotencyKey:body.payment.idempotencyKey.toUpperCase(),siteId:body.payment.siteId.toUpperCase()}});
    assert.equal(upperCaseReplay.replayed,true);
    await rejectsStatus(act(r,superadmin,"direct-approve-and-pay",{...body,payment:{...body.payment,reference:"DIFFERENT"}}),409);
    assert.equal(await prisma.paymentVoucher.count({where:{request_id:r.id}}),1); assert.equal((await logs(r)).length,1);
});

test("ERP-107 concurrent conflicting payment keys commit only one financial outcome", async () => {
    const r = await fixture({status:"APPROVED"});
    const results = await Promise.allSettled([act(r,superadmin,"mark-paid"),act(r,superadmin,"mark-paid")]);
    assert.equal(results.filter(x => x.status === "fulfilled").length,1);
    assert.equal((await logs(r)).length,1); assert.equal(await prisma.paymentVoucher.count({where:{request_id:r.id}}),1);
});

test("ERP-108 voucher insertion failure rolls back payment, audit, sequence and entire group", async () => {
    const a = await fixture({status:"APPROVED"}), b = await fixture({status:"APPROVED"});
    const before = await prisma.voucherSequence.findMany();
    await pool.query(`CREATE FUNCTION fail_test_voucher() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.request_id=${b.id} THEN RAISE EXCEPTION 'synthetic voucher failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER test_voucher_failure BEFORE INSERT ON payment_vouchers FOR EACH ROW EXECUTE FUNCTION fail_test_voucher();`);
    try {
        await assert.rejects(performExpenseAction(prisma,superadmin,[a.id,b.id],"mark-paid",paymentBody()));
        for (const r of [a,b]) {
            assert.equal((await state(r)).status,"APPROVED"); assert.equal((await state(r)).action_version,0);
            assert.deepEqual(await logs(r),[]); assert.equal(await prisma.paymentVoucher.count({where:{request_id:r.id}}),0);
        }
        assert.deepEqual(await prisma.voucherSequence.findMany(),before);
    } finally { await pool.query("DROP TRIGGER test_voucher_failure ON payment_vouchers; DROP FUNCTION fail_test_voucher()"); }
});

test("ERP-108 audit failure also rolls back a newly allocated voucher", async () => {
    const r = await fixture({status:"APPROVED"});
    await pool.query(`CREATE FUNCTION fail_financial_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.request_id=${r.id} THEN RAISE EXCEPTION 'synthetic financial audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER test_financial_audit_failure BEFORE INSERT ON payment_action_logs FOR EACH ROW EXECUTE FUNCTION fail_financial_audit();`);
    try {
        await assert.rejects(act(r,superadmin,"mark-paid"));
        assert.equal((await state(r)).status,"APPROVED"); assert.equal(await prisma.paymentVoucher.count({where:{request_id:r.id}}),0);
    } finally { await pool.query("DROP TRIGGER test_financial_audit_failure ON payment_action_logs; DROP FUNCTION fail_financial_audit()"); }
});

test("ERP-108 atomic batches validate all actual IDs and reject missing/multiple recipients and unconfigured mappings", async () => {
    const good = await fixture({status:"APPROVED"}), missing = await fixture({status:"APPROVED"});
    await prisma.material.updateMany({where:{request_id:missing.id},data:{worker_id:null}});
    await assert.rejects(performExpenseAction(prisma,superadmin,[good.id,missing.id],"mark-paid",paymentBody()),/recipient is missing/);
    assert.equal((await state(good)).status,"APPROVED");
    const multi = await fixture({status:"APPROVED",materials:2});
    await prisma.material.update({where:{id:multi.materials[1].id},data:{worker_id:2}});
    await assert.rejects(act(multi,superadmin,"mark-paid"),/multiple recipients/);
    await assert.rejects(act(good,superadmin,"mark-paid",paymentBody({expenseHead:"Invented head"})),/expense head/);
    await assert.rejects(act(good,superadmin,"mark-paid",paymentBody({siteId:randomUUID()})),/permanent code/);
    assert.deepEqual(await logs(good),[]);
});

test("ERP-108 IST month rollover and company-wide sequence across sites", async () => {
    assert.equal(voucherPeriod(new Date("2026-12-31T18:29:59.999Z")),"2026/12");
    assert.equal(voucherPeriod(new Date("2026-12-31T18:30:00.000Z")),"2027/01");
    assert.equal(voucherPeriod(new Date("2027-01-31T18:30:00.000Z")),"2027/02");
    const a = await fixture({status:"APPROVED"}), b = await fixture({status:"APPROVED"});
    const va = (await act(a,superadmin,"mark-paid")).vouchers[0];
    const vb = (await act(b,superadmin,"mark-paid",paymentBody({siteId:"00000000-0000-4000-8000-00000000000b"}))).vouchers[0];
    assert.equal(vb.serial,va.serial+1); assert.equal(va.period,vb.period);
    assert.ok(va.number.endsWith(`/SITE-A/${String(va.serial).padStart(4,"0")}`));
    assert.ok(vb.number.endsWith(`/SITE-B/${String(vb.serial).padStart(4,"0")}`));
});

test("ERP-108 distinct concurrent requests across sites allocate unique serials with safe explicit conflict retry", async () => {
    const rows = await Promise.all(Array.from({length:6},() => fixture({status:"APPROVED"})));
    const bodies = rows.map((_,i) => paymentBody({siteId:`00000000-0000-4000-8000-00000000000${i%2 ? 'b':'a'}`}));
    const run = (r,i) => act(r,superadmin,"mark-paid",bodies[i]);
    const first = await Promise.allSettled(rows.map(run));
    for (let i=0;i<rows.length;i++) if (first[i].status === "rejected") { assert.equal(first[i].reason.status,409, JSON.stringify({code:first[i].reason.code,meta:first[i].reason.meta})); await run(rows[i],i); }
    const vouchers = await prisma.paymentVoucher.findMany({where:{request_id:{in:rows.map(r => r.id)}},orderBy:{serial:"asc"}});
    assert.equal(vouchers.length,6); assert.equal(new Set(vouchers.map(v => v.number)).size,6);
    for (let i=1;i<6;i++) assert.equal(vouchers[i].serial,vouchers[i-1].serial+1);
});

test("ERP-108 stored snapshots survive rename; SQL prevents update, delete, truncate and code changes", async () => {
    const r = await fixture({status:"APPROVED"}), v = (await act(r,superadmin,"mark-paid")).vouchers[0];
    await prisma.site.update({where:{id:v.site_id},data:{name:"Renamed synthetic site"}});
    assert.deepEqual(await prisma.paymentVoucher.findUnique({where:{id:v.id}}),v);
    for (const sql of [`UPDATE payment_vouchers SET recipient_name='Changed' WHERE id=${v.id}`,`DELETE FROM payment_vouchers WHERE id=${v.id}`,"TRUNCATE payment_vouchers"])
        await assert.rejects(pool.query(sql),/immutable/);
    await assert.rejects(pool.query("UPDATE sites SET permanent_code='CHANGED' WHERE id=$1",[v.site_id]),/Permanent site code/);
    assert.equal(await prisma.paymentVoucher.count({where:{request_id:1}}),0);
});

test("ERP-108 voucher authorization, filters, precision, words and escaped print document", async () => {
    await rejectsStatus(requireVoucherAdmin(prisma,null),401);
    await rejectsStatus(requireVoucherAdmin(prisma,{id:1,role:"SUPER_ADMIN"}),403);
    assert.equal((await requireVoucherAdmin(prisma,superadmin)).id,3);
    const r = await fixture({status:"APPROVED"}), v = (await act(r,superadmin,"mark-paid",{...paymentBody(),remarks:"<script>bad()</script>"})).vouchers[0];
    const {where} = voucherFilters(new URLSearchParams({requestId:String(r.id),month:"2026-12",recipient:"worker a",expenseHead:"Labour",number:v.number,project:String(r.project_id)}));
    assert.equal(await prisma.paymentVoucher.count({where}),1);
    assert.equal(await prisma.paymentVoucher.count({where:voucherFilters(new URLSearchParams({recipient:"Does not exist"})).where}),0);
    assert.throws(() => voucherFilters(new URLSearchParams({page:"-1"})));
    assert.equal(amountInWords("5000.15"),"Indian rupees five thousand and fifteen paise only");
    assert.equal(amountInWords("99999999.99"),"Indian rupees nine crore ninety nine lakh ninety nine thousand nine hundred ninety nine and ninety nine paise only");
    const html = voucherHtml({...v,payment_date:v.payment_date.toISOString()});
    assert.ok(!html.includes("<script>")); assert.ok(html.includes("&lt;script&gt;")); assert.ok(html.includes(v.number));
});

test("migration preserves real historical fields and creates no backfilled history", async () => {
    assert.deepEqual(historicalAfter, historicalBefore);
    assert.deepEqual(await getExpenseHistory(prisma, superadmin, [1]), []);
});

test("strict IDs reject partial numbers and deduplicate bulk IDs", () => {
    assert.deepEqual(parseExpenseIds("3,2,2"), [2, 3]);
    for (const id of ["", "1junk", "1,", "-1", "0", "1.5", "9007199254740992"]) assert.throws(() => parseExpenseIds(id));
});

test("rejection commits exactly one immutable, truthful audit row", async () => {
    const r = await fixture();
    const beforeAction = Date.now();
    await act(r, { ...manager, role: "SUPER_ADMIN" }, "reject", { remarks: "  Invoice mismatch  ", actor_id: 999, actor_role: "SUPER_ADMIN", budget_override: true });
    assert.equal((await state(r)).status, "REJECTED");
    const [entry] = await logs(r);
    assert.equal(entry.action, "REJECT");
    assert.equal(entry.previous_status, "PENDING_PM");
    assert.equal(entry.new_status, "REJECTED");
    assert.equal(entry.remarks, "Invoice mismatch");
    assert.equal(entry.actor_id, manager.id);
    assert.equal(entry.actor_role, "PROJECT_MANAGER");
    assert.equal(entry.budget_override, false);
    assert.ok(entry.created_at instanceof Date);
    assert.ok(entry.created_at.getTime() >= beforeAction - 1 && entry.created_at.getTime() <= Date.now(), "audit timestamp represents the actual server instant regardless of server timezone");
    await rejectsStatus(act(r, manager, "reject", { remarks: "Retry" }), 400);
    assert.equal((await logs(r)).length, 1);
});

test("standard approval, admin approval and payment remain separate; remarks optional with explicit payment confirmation", async () => {
    const r = await fixture();
    await act(r, manager, "approve");
    await act(r, superadmin, "approve");
    await act(r, superadmin, "mark-paid");
    await rejectsStatus(act(r, superadmin, "mark-paid"), 409);
    assert.equal((await state(r)).status, "PAID");
    const history = await getExpenseHistory(prisma, superadmin, [r.id]);
    assert.deepEqual(history.map(e => [e.action, e.previous_status, e.new_status]), [
        ["APPROVE", "PENDING_PM", "PENDING_ADMIN"], ["APPROVE", "PENDING_ADMIN", "APPROVED"], ["MARK_PAID", "APPROVED", "PAID"]
    ]);
    assert.deepEqual(history.map(e => e.version), [1, 2, 3]);
    assert.ok(history.every(e => e.remarks === null));
});

test("direct approval requires remarks, records bypass, and still awaits payment", async () => {
    const r = await fixture();
    await rejectsStatus(act(r, superadmin, "approve"), 400);
    await act(r, superadmin, "approve", { remarks: "Urgent purchase reviewed" });
    assert.equal((await state(r)).status, "APPROVED");
    assert.equal((await state(r)).pm_bypassed, true);
    assert.equal((await logs(r))[0].action, "DIRECT_APPROVE");
    await act(r, superadmin, "mark-paid");
    assert.equal((await logs(r)).length, 2);
});

test("blank, whitespace and malformed remarks cannot change status or history", async () => {
    for (const remarks of [undefined, "", "  \n\t ", "\u2003", 123, {}]) {
        const r = await fixture();
        await rejectsStatus(act(r, manager, "reject", { remarks }), 400);
        await rejectsStatus(act(r, superadmin, "approve", { remarks }), 400);
        assert.equal((await state(r)).status, "PENDING_PM");
        assert.deepEqual(await logs(r), []);
    }
});

test("budget overrides need remarks, and the flag reflects actual server budget", async () => {
    const r = await fixture({ amount: 120, budget: 100 });
    await rejectsStatus(act(r, manager, "approve"), 409);
    await rejectsStatus(act(r, manager, "approve", { overrideBudget: true, remarks: "  " }), 400);
    await rejectsStatus(act(r, manager, "approve", { overrideBudget: "true", remarks: "Reason" }), 400);
    assert.deepEqual(await logs(r), []);
    await act(r, manager, "approve", { overrideBudget: true, remarks: "Approved additional allocation" });
    assert.equal((await logs(r))[0].budget_override, true);
    const within = await fixture();
    await act(within, manager, "approve", { overrideBudget: true, remarks: "Reviewed" });
    assert.equal((await logs(within))[0].budget_override, false);
});

test("bulk approval evaluates every project budget and rolls back the entire group", async () => {
    const a = await fixture(), b = await fixture({ amount: 120, budget: 100 });
    await rejectsStatus(performExpenseAction(prisma, manager, [a.id, b.id], "approve"), 409);
    assert.equal((await state(a)).status, "PENDING_PM");
    assert.deepEqual(await logs(a), []);
    assert.deepEqual(await logs(b), []);
});

test("an allocated zero budget still requires an explicit documented override", async () => {
    const r = await fixture({ amount: 40, budget: 0 });
    await rejectsStatus(act(r, manager, "approve"), 409);
    assert.deepEqual(await logs(r), []);
    await act(r, manager, "approve", { overrideBudget: true, remarks: "Approved initial allocation" });
    assert.equal((await logs(r))[0].budget_override, true);
});

test("unauthorized actors and invalid transitions leave state and history untouched", async () => {
    const r = await fixture();
    await rejectsStatus(act(r, null, "approve"), 401);
    await rejectsStatus(act(r, { ...supervisor, role: "SUPER_ADMIN" }, "approve", { remarks: "Forged role" }), 403);
    await rejectsStatus(act(r, manager, "mark-paid"), 403);
    await rejectsStatus(act(r, superadmin, "mark-paid"), 400);
    await rejectsStatus(act(r, superadmin, "reject", { remarks: "Wrong stage" }), 400);
    await rejectsStatus(performExpenseAction(prisma, manager, [r.id, 999999], "approve"), 404);
    assert.equal((await state(r)).status, "PENDING_PM");
    assert.deepEqual(await logs(r), []);
});

test("an audit insert failure rolls back the status, version and progress reversion", async () => {
    const r = await fixture();
    const first = await fixture();
    const second = await fixture();
    const progress = await prisma.projectProgress.create({ data: {
        project_id: r.project_id, user_id: manager.id, percentage: 10, date: "synthetic date", notes: "Synthetic progress"
    } });
    await pool.query(`CREATE FUNCTION fail_test_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.remarks = 'fail audit' THEN RAISE EXCEPTION 'synthetic insert failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER test_audit_failure BEFORE INSERT ON payment_action_logs FOR EACH ROW EXECUTE FUNCTION fail_test_audit();`);
    try {
        await assert.rejects(act(r, manager, "reject", { remarks: "fail audit" }));
        assert.equal((await state(r)).status, "PENDING_PM");
        assert.equal((await state(r)).action_version, 0);
        assert.deepEqual(await logs(r), []);
        assert.ok(await prisma.projectProgress.findUnique({ where: { id: progress.id } }));
        await pool.query(`CREATE FUNCTION fail_second_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.request_id = ${second.id} THEN RAISE EXCEPTION 'synthetic second insert failure'; END IF; RETURN NEW; END $$;
            CREATE TRIGGER test_second_audit_failure BEFORE INSERT ON payment_action_logs FOR EACH ROW EXECUTE FUNCTION fail_second_audit();`);
        try {
            await assert.rejects(performExpenseAction(prisma, manager, [first.id, second.id], "approve"));
            assert.equal((await state(first)).status, "PENDING_PM");
            assert.equal((await state(first)).action_version, 0);
            assert.deepEqual(await logs(first), []);
            assert.deepEqual(await logs(second), []);
        } finally {
            await pool.query("DROP TRIGGER test_second_audit_failure ON payment_action_logs; DROP FUNCTION fail_second_audit()");
        }
    } finally {
        await pool.query("DROP TRIGGER test_audit_failure ON payment_action_logs; DROP FUNCTION fail_test_audit()");
    }
});

test("concurrent identical actions and subsequent retries create one transition/log", async () => {
    const r = await fixture();
    const results = await Promise.allSettled([act(r, manager, "approve"), act(r, manager, "approve")]);
    assert.equal(results.filter(x => x.status === "fulfilled").length, 1);
    assert.equal((await logs(r)).length, 1);
    await rejectsStatus(act(r, manager, "approve"), 400);
    assert.equal((await logs(r)).length, 1);
});

test("concurrent conflicting approval/rejection can commit only one decision", async () => {
    const r = await fixture();
    const results = await Promise.allSettled([act(r, manager, "approve"), act(r, manager, "reject", { remarks: "Mismatch" })]);
    assert.equal(results.filter(x => x.status === "fulfilled").length, 1);
    assert.equal((await logs(r)).length, 1);
    assert.equal((await state(r)).status, (await logs(r))[0].new_status);
});

test("concurrent approvals of different expenses cannot silently overspend a project", async () => {
    const a = await fixture({ amount: 60, budget: 100 });
    const b = await fixture({ amount: 60, projectId: a.project_id });
    const results = await Promise.allSettled([act(a, manager, "approve"), act(b, manager, "approve")]);
    assert.equal(results.filter(x => x.status === "fulfilled").length, 1);
    assert.equal((await logs(a)).length + (await logs(b)).length, 1);
});

test("partial approvals validate material ownership, rejection remarks, and replay", async () => {
    const r = await fixture({ amount: 90, materials: 3 });
    const [a, b] = r.materials.map(m => m.id);
    for (const body of [
        { approvedMaterialIds: [a], rejectedMaterialIds: [a], remarks: "Reason" },
        { approvedMaterialIds: [999999] },
        { rejectedMaterialIds: [b], remarks: "  " }
    ]) await rejectsStatus(act(r, manager, "approve-partial", body), 400);
    assert.deepEqual(await logs(r), []);
    await act(r, manager, "approve-partial", { approvedMaterialIds: [a], rejectedMaterialIds: [b], remarks: "Reject damaged item" });
    assert.equal((await state(r)).status, "PENDING_PM");
    assert.equal(Number((await state(r)).total_amount), 30);
    const history = await logs(r);
    assert.equal(history[0].action, "PARTIAL_REJECT");
    assert.equal(history[0].previous_status, "PENDING_PM");
    assert.equal(history[0].new_status, "PENDING_PM");
    const splits = await prisma.paymentRequest.findMany({ where: { project_id: r.project_id, id: { not: r.id } } });
    assert.equal(splits.length, 2);
    for (const split of splits) assert.equal((await logs(split))[0].details.sourceRequestId, r.id);
    await rejectsStatus(act(r, manager, "approve-partial", { approvedMaterialIds: [a], rejectedMaterialIds: [b], remarks: "Retry" }), 400);
    assert.equal((await logs(r)).length, 1);
});

test("concurrent partial decisions cannot duplicate splits while the source remains pending", async () => {
    const r = await fixture({ amount: 90, materials: 3 });
    const body = { approvedMaterialIds: [r.materials[0].id] };
    const results = await Promise.allSettled([act(r, manager, "approve-partial", body), act(r, manager, "approve-partial", body)]);
    assert.equal(results.filter(x => x.status === "fulfilled").length, 1);
    assert.equal((await state(r)).status, "PENDING_PM");
    assert.equal((await logs(r)).length, 1);
    assert.equal(await prisma.paymentRequest.count({ where: { project_id: r.project_id } }), 2);
});

test("full per-material decisions and budget checks use the same atomic audit path", async () => {
    const a = await fixture({ materials: 2, amount: 120, budget: 100 });
    const ids = a.materials.map(m => m.id);
    await rejectsStatus(act(a, manager, "approve-partial", { approvedMaterialIds: ids }), 409);
    await act(a, manager, "approve-partial", { approvedMaterialIds: ids, overrideBudget: true, remarks: "Extra allocation" });
    assert.equal((await logs(a))[0].budget_override, true);
    const b = await fixture({ materials: 2 });
    await act(b, manager, "approve-partial", { rejectedMaterialIds: b.materials.map(m => m.id), remarks: "Invalid items" });
    assert.equal((await state(b)).status, "REJECTED");
    assert.equal((await logs(b)).length, 1);
});

test("history uses stable chronological order and existing visibility rules", async () => {
    const r = await fixture();
    await act(r, manager, "approve", { remarks: "<script>unsafe()</script>" });
    await act(r, superadmin, "approve");
    for (const who of [supervisor, manager, superadmin]) {
        const history = await getExpenseHistory(prisma, who, [r.id]);
        assert.deepEqual(history.map(e => e.version), [1, 2]);
        assert.equal(history[0].remarks, "<script>unsafe()</script>");
    }
    await rejectsStatus(getExpenseHistory(prisma, null, [r.id]), 401);
    await rejectsStatus(getExpenseHistory(prisma, { id: 4 }, [r.id]), 404);
    await rejectsStatus(getExpenseHistory(prisma, { id: 5 }, [r.id]), 404);
});

test("database forbids audit updates/deletes/truncation and duplicate versions", async () => {
    const r = await fixture();
    await act(r, manager, "approve");
    const [entry] = await logs(r);
    for (const sql of [
        `UPDATE payment_action_logs SET remarks='changed' WHERE id=${entry.id}`,
        `DELETE FROM payment_action_logs WHERE id=${entry.id}`,
        "TRUNCATE payment_action_logs"
    ]) await assert.rejects(pool.query(sql), /immutable/);
    await assert.rejects(pool.query(`INSERT INTO payment_action_logs(request_id,version,action,previous_status,new_status,actor_id,actor_role)
        VALUES ($1,1,'APPROVE','PENDING_PM','PENDING_ADMIN',2,'PROJECT_MANAGER')`, [r.id]), e => e.code === "23505");
    await assert.rejects(pool.query("DELETE FROM payment_requests WHERE id=$1", [r.id]), e => e.code === "23503");
    assert.deepEqual(await logs(r), [entry]);
});

test("HTTP action/history handlers enforce validation and keep encoded aliases audited", async () => {
    const key = `erp106_route_${randomUUID().replaceAll("-", "")}`;
    const deletedFiles = [];
    globalThis[key] = { prisma, user: null, imagekit: { deleteFile: async id => { deletedFiles.push(id); } } };
    const dataModule = source => `data:text/javascript,${encodeURIComponent(source)}`;
    const hook = registerHooks({ resolve(specifier, context, nextResolve) {
        if (specifier === "@/lib/db") return { url: dataModule(`export const prisma=globalThis.${key}.prisma`), shortCircuit: true };
        if (specifier === "@/lib/auth") return { url: dataModule(`export async function getUser(){return globalThis.${key}.user} export function hasRole(user,roles){return !!user && (typeof roles === 'string' ? user.role === roles : roles.includes(user.role))}`), shortCircuit: true };
        if (specifier === "@/lib/imagekit") return { url: dataModule(`globalThis.${key}.imagekitLoaded=true; export const imagekit=globalThis.${key}.imagekit`), shortCircuit: true };
        if (["@/lib/expense-actions", "@/lib/expense-action-route", "@/lib/payment-vouchers", "@/lib/voucher-api"].includes(specifier)) {
            return { url: new URL(`../lib/${specifier.split("/").at(-1)}.js`, import.meta.url).href, shortCircuit: true };
        }
        if (specifier === "next/server") return nextResolve("next/server.js", context);
        return nextResolve(specifier, context);
    } });
    try {
        const { PATCH: reject } = await import("../app/api/payment-requests/[id]/reject/route.js");
        const { PATCH: approve } = await import("../app/api/payment-requests/%5Bid%5D/approve/route.js");
        const history = await import("../app/api/payment-requests/[id]/history/route.js");
        const { DELETE: deleteExpense } = await import("../app/api/payment-requests/[id]/route.js");
        const r = await fixture();
        await prisma.material.update({ where: { id: r.materials[0].id }, data: { image_file_id: "synthetic-file" } });
        const params = { params: Promise.resolve({ id: String(r.id) }) };
        const req = body => new Request("http://localhost/api/payment-requests", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        assert.equal((await reject(req({ remarks: "Reason" }), params)).status, 401);
        assert.equal(globalThis[key].imagekitLoaded, undefined);
        globalThis[key].user = manager;
        assert.equal((await reject(req({ remarks: " \t" }), params)).status, 400);
        assert.equal(deletedFiles.length, 0);
        assert.equal(globalThis[key].imagekitLoaded, undefined);
        assert.equal((await reject(req({ remarks: "Wrong invoice" }), params)).status, 200);
        assert.deepEqual(deletedFiles, ["synthetic-file"]);
        assert.equal((await logs(r)).length, 1);
        assert.equal((await reject(req({ remarks: "Retry" }), params)).status, 400);
        assert.equal(deletedFiles.length, 1);
        const storageFailure = await fixture();
        await prisma.material.update({ where: { id: storageFailure.materials[0].id }, data: { image_file_id: "synthetic-failed-file" } });
        globalThis[key].imagekit.deleteFile = () => { throw new Error("Synthetic storage failure"); };
        assert.equal((await reject(req({ remarks: "Invoice mismatch" }), { params: Promise.resolve({ id: String(storageFailure.id) }) })).status, 200);
        assert.equal((await state(storageFailure)).status, "REJECTED");
        assert.equal((await logs(storageFailure)).length, 1);
        globalThis[key].user = { id: 4 };
        assert.equal((await history.GET(new Request("http://localhost/history"), params)).status, 404);
        globalThis[key].user = superadmin;
        const response = await history.GET(new Request("http://localhost/history"), params);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("Cache-Control"), "private, no-store");
        assert.equal((await response.json()).length, 1);
        assert.equal(history.PATCH, undefined);
        assert.equal(history.DELETE, undefined);
        const direct = await fixture();
        const directParams = { params: Promise.resolve({ id: String(direct.id) }) };
        assert.equal((await approve(req({}), directParams)).status, 400);
        assert.equal((await approve(req({ remarks: "Reviewed urgently" }), directParams)).status, 200);
        assert.equal((await logs(direct))[0].action, "DIRECT_APPROVE");
        const reviewed = await fixture();
        await act(reviewed, manager, "approve");
        globalThis[key].user = { id: supervisor.id, role: "SUPERVISOR" };
        const savedError = console.error;
        let deletion;
        let deletionError;
        try {
            console.error = (...args) => { deletionError = args[1]; };
            deletion = await deleteExpense(new Request("http://localhost/expense", { method: "DELETE" }), { params: Promise.resolve({ id: String(reviewed.id) }) });
        } finally { console.error = savedError; }
        assert.equal(deletion.status, 409, JSON.stringify({ message: deletionError?.message, code: deletionError?.code, cause: deletionError?.cause }));
        assert.equal((await state(reviewed)).status, "PENDING_ADMIN");
        assert.equal(await prisma.material.count({ where: { request_id: reviewed.id } }), 1);
        assert.equal((await logs(reviewed)).length, 1);
    } finally {
        hook.deregister();
        delete globalThis[key];
    }
});
