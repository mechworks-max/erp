// Uses ONLY an explicitly named, loopback test database and a fresh schema.
// Does not read .env or DATABASE_URL. Run after generating the Prisma client.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { performExpenseAction, parseExpenseIds, getExpenseHistory } from "../lib/expense-actions.js";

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
let historicalBefore, historicalAfter;

before(async () => {
    await adminPool.query(`CREATE SCHEMA "${schema}"`);
    await pool.query(`
        CREATE TYPE "PaymentStatus" AS ENUM ('PENDING_PM','PENDING_ADMIN','APPROVED','PAID','REJECTED');
        CREATE TABLE users (id serial PRIMARY KEY, phone varchar(15) UNIQUE NOT NULL, dob varchar(100) NOT NULL, role varchar(30) NOT NULL, name varchar(100), created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "assignedSiteId" uuid);
        CREATE TABLE projects (id serial PRIMARY KEY, name varchar(100) NOT NULL, description text, status varchar(20) NOT NULL DEFAULT 'ACTIVE', expense_heads text[] NOT NULL DEFAULT '{}', budget decimal(12,2), created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE "_ProjectManagers" ("A" integer NOT NULL REFERENCES projects(id), "B" integer NOT NULL REFERENCES users(id), PRIMARY KEY ("A","B"));
        CREATE TABLE payment_requests (id serial PRIMARY KEY, status "PaymentStatus" NOT NULL DEFAULT 'PENDING_PM', total_amount decimal(10,2) NOT NULL, supervisor_id integer NOT NULL REFERENCES users(id), pm_id integer REFERENCES users(id), pm_bypassed boolean NOT NULL DEFAULT false, project_id integer NOT NULL REFERENCES projects(id), created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE materials (id serial PRIMARY KEY, name varchar(100) NOT NULL, quantity integer NOT NULL, unit_price decimal(10,2) NOT NULL, description text, image_url text, image_file_id text, request_id integer NOT NULL REFERENCES payment_requests(id), worker_id integer);
        CREATE TABLE project_progress (id serial PRIMARY KEY, percentage integer NOT NULL, date varchar(100) NOT NULL, notes text, project_id integer NOT NULL REFERENCES projects(id), user_id integer NOT NULL REFERENCES users(id), created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
        INSERT INTO users(id,phone,dob,role,name) VALUES (1,'001','synthetic','SUPERVISOR','Synthetic submitter'),(2,'002','synthetic','PROJECT_MANAGER','Synthetic manager'),(3,'003','synthetic','SUPER_ADMIN','Synthetic admin'),(4,'004','synthetic','SUPERVISOR','Other submitter'),(5,'005','synthetic','PROJECT_MANAGER','Unassigned manager');
        INSERT INTO projects(name) VALUES ('Historical synthetic project');
        INSERT INTO payment_requests(status,total_amount,supervisor_id,project_id,created_at,updated_at) VALUES ('PAID',12.34,1,1,'2026-01-01','2026-01-02');
    `);
    historicalBefore = (await pool.query("SELECT to_jsonb(r) AS row FROM payment_requests r WHERE id=1")).rows[0].row;
    const migration = await readFile(new URL("../prisma/migrations/20261231090000_erp106_expense_action_history/migration.sql", import.meta.url), "utf8");
    await pool.query(migration);
    historicalAfter = (await pool.query("SELECT to_jsonb(r) - 'action_version' AS row FROM payment_requests r WHERE id=1")).rows[0].row;
}, { timeout: 30000 });

after(async () => {
    await prisma.$disconnect();
    if (!pool.ended) await pool.end();
    await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await adminPool.end();
});

async function fixture({ status = "PENDING_PM", amount = 40, budget = 1000, projectId, materials = 1 } = {}) {
    const project = projectId ? { id: projectId } : await prisma.project.create({ data: { name: "Synthetic project", budget } });
    await pool.query('INSERT INTO "_ProjectManagers"("A","B") VALUES ($1,2) ON CONFLICT DO NOTHING', [project.id]);
    return prisma.paymentRequest.create({ data: {
        status, total_amount: amount, project_id: project.id, supervisor_id: 1,
        materials: { create: Array.from({ length: materials }, (_, i) => ({ name: `Synthetic item ${i}`, quantity: 1, unit_price: amount / materials })) }
    }, include: { materials: true } });
}
const act = (r, who, action, body = {}) => performExpenseAction(prisma, who, [r.id], action, body);
const logs = r => prisma.paymentActionLog.findMany({ where: { request_id: r.id }, orderBy: { id: "asc" } });
const state = r => prisma.paymentRequest.findUnique({ where: { id: r.id } });
const rejectsStatus = (promise, status) => assert.rejects(promise, e => e.status === status);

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

test("standard approval, admin approval and payment remain separate; remarks optional", async () => {
    const r = await fixture();
    await act(r, manager, "approve");
    await act(r, superadmin, "approve");
    await act(r, superadmin, "mark-paid");
    await rejectsStatus(act(r, superadmin, "mark-paid"), 400);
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
        if (["@/lib/expense-actions", "@/lib/expense-action-route"].includes(specifier)) {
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
