// Embedded, disposable PostgreSQL 17 (PGlite). This test never reads DATABASE_URL,
// .env, or remote/staging credentials. Socket binds to loopback with an OS-assigned port.
// PGlite serializes connections; Promise.all tests interleaved application
// requests and actual SQL constraints, not multi-connection load testing.
import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as Module from "node:module";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { checkInAttendance, checkOutAttendance, autoCheckoutAttendance } from "../lib/attendance.js";
import { loadAttendanceReport } from "../lib/attendance-report.js";
import { getISTAttendanceDateKey } from "../lib/attendance-time.js";

const migration = await readFile(new URL("../prisma/migrations/20261229100000_erp102_attendance_reliability/migration.sql", import.meta.url), "utf8");
const schema = `
CREATE TYPE "AttendanceStatus" AS ENUM ('CHECKED_IN','CHECKED_OUT','AUTO_CHECKOUT','REJECTED');
CREATE TABLE "users" ("id" integer PRIMARY KEY, "phone" varchar(15) UNIQUE, "name" varchar(100), "role" varchar(30) NOT NULL, "dob" varchar(100) NOT NULL DEFAULT 'synthetic', "created_at" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "assignedSiteId" uuid);
CREATE TABLE "sites" (
  "id" uuid PRIMARY KEY, "name" text NOT NULL, "latitude" double precision NOT NULL,
  "longitude" double precision NOT NULL, "radius" double precision NOT NULL DEFAULT 30,
  "status" text NOT NULL DEFAULT 'ACTIVE', "createdBy" integer NOT NULL REFERENCES "users"("id"),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "attendances" (
  "id" uuid PRIMARY KEY, "userId" integer NOT NULL REFERENCES "users"("id"),
  "siteId" uuid NOT NULL REFERENCES "sites"("id"),
  "checkInSiteId" uuid REFERENCES "sites"("id"), "checkOutSiteId" uuid REFERENCES "sites"("id"),
  "checkInTime" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "checkOutTime" timestamp(3),
  "checkInLatitude" double precision NOT NULL, "checkInLongitude" double precision NOT NULL,
  "checkInAccuracy" double precision NOT NULL,
  "checkOutLatitude" double precision, "checkOutLongitude" double precision, "checkOutAccuracy" double precision,
  "durationMinutes" integer, "status" "AttendanceStatus" NOT NULL DEFAULT 'CHECKED_IN',
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "users" ("id","phone","name","role") VALUES (1,'001','Synthetic supervisor','SUPERVISOR'), (2,'002','Synthetic manager','PROJECT_MANAGER'), (3,'003','Synthetic admin','SUPER_ADMIN');
`;
const A = { id: "00000000-0000-4000-8000-00000000000a", latitude: 21.1, longitude: 79.1 };
const B = { id: "00000000-0000-4000-8000-00000000000b", latitude: 21.2, longitude: 79.2 };
const supervisor = { id: 1, role: "SUPERVISOR" };
const manager = { id: 2, role: "PROJECT_MANAGER" };
const startTime = new Date("2026-12-26T09:00:00+05:30");
const endTime = new Date("2026-12-26T18:00:00+05:30");
const cutoff = new Date("2026-12-27T03:00:00+05:30");
const gps = (site) => ({ latitude: site.latitude, longitude: site.longitude, accuracy: 6 });
const inBody = (site = A) => ({ siteId: site.id, requestId: randomUUID(), ...gps(site) });
const outBody = (id, site = B) => ({ attendanceId: id, checkoutSiteId: site.id, requestId: randomUUID(), ...gps(site) });

async function createFixture(db) {
    await db.exec(schema);
    for (const [site, name] of [[A, "Synthetic A"], [B, "Synthetic B"]]) {
        await db.query('INSERT INTO "sites" ("id","name","latitude","longitude","createdBy") VALUES ($1,$2,$3,$4,3)', [site.id, name, site.latitude, site.longitude]);
    }
}

const historicalId = "00000000-0000-4000-8000-00000000001a";
let db, socket, pool, prisma, historicalBefore, historicalAfter, adminPool, scratchSchema, scratchCreated = false;
before(async () => {
    const external = process.env.ERP102_TEST_DATABASE_URL;
    if (external) {
        const url = new URL(external);
        if (!["postgresql:", "postgres:"].includes(url.protocol) ||
            !["127.0.0.1", "localhost"].includes(url.hostname) ||
            url.pathname !== "/erp102_test" || url.search || url.hash) {
            throw new Error("Only a dedicated local PostgreSQL database named erp102_test is allowed.");
        }
        // Explicit opt-in; create and later remove ONLY the new randomized schema.
        adminPool = new pg.Pool({ connectionString: external, max: 1 });
        scratchSchema = `erp102_${randomUUID().replaceAll("-", "")}`;
        await adminPool.query(`CREATE SCHEMA "${scratchSchema}"`);
        scratchCreated = true;
        pool = new pg.Pool({ connectionString: external, max: 8, options: `-c search_path=${scratchSchema}` });
        db = { exec: sql => pool.query(sql), query: (sql, values) => pool.query(sql, values) };
    } else {
        db = await PGlite.create();
    }
    await createFixture(db);
    await db.query(`INSERT INTO "attendances" ("id","userId","siteId","checkInSiteId","checkOutSiteId","checkInTime","checkOutTime","checkInLatitude","checkInLongitude","checkInAccuracy","durationMinutes","status")
        VALUES ($1,1,$2,$2,$2,'2026-12-25 03:30','2026-12-25 12:30',21.1,79.1,6,540,'CHECKED_OUT')`, [historicalId, A.id]);
    const oldFields = '"id","userId","siteId","checkInSiteId","checkOutSiteId","checkInTime","checkOutTime","durationMinutes","status"';
    historicalBefore = (await db.query(`SELECT ${oldFields} FROM "attendances" WHERE "id"=$1`, [historicalId])).rows[0];
    await db.exec(migration);
    historicalAfter = (await db.query(`SELECT ${oldFields} FROM "attendances" WHERE "id"=$1`, [historicalId])).rows[0];

    if (!external) {
        socket = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0 });
        await socket.start();
        pool = new pg.Pool({ host: "127.0.0.1", port: socket.port, user: "postgres", database: "postgres", max: 1 });
    }
    prisma = new PrismaClient({ adapter: new PrismaPg(pool, scratchSchema ? { schema: scratchSchema } : undefined) });
    await prisma.$connect();
}, { timeout: 30000 });

after(async () => {
    await prisma?.$disconnect();
    if (pool && !pool.ended) await pool.end();
    await socket?.stop();
    if (adminPool) {
        try { if (scratchCreated) await adminPool.query(`DROP SCHEMA "${scratchSchema}" CASCADE`); }
        finally { await adminPool.end(); }
    } else await db?.close?.();
});
beforeEach(async () => {
    // Preserve the historical fixture in every case.
    await pool.query('DELETE FROM "attendances" WHERE "id" <> $1', [historicalId]);
});

test("migration preserves historical rows exactly and adds nullable keys", async () => {
    assert.deepEqual(historicalAfter, historicalBefore);
    const row = await prisma.attendance.findFirst({ where: { id: historicalId } });
    assert.equal(row.checkInRequestId, null);
    assert.equal(row.checkOutRequestId, null);
    assert.equal(row.status, "CHECKED_OUT");
});

test("attendance check-in/out works without voucher-only site columns", async () => {
    // Attendance must work on its own schema before the optional voucher migration.
    // An unrestricted Prisma Site read also selects permanent_code and used to fail P2022.
    const columns = await pool.query(`SELECT column_name FROM information_schema.columns
        WHERE table_schema=current_schema() AND table_name='sites' AND column_name='permanent_code'`);
    assert.equal(columns.rows.length, 0);
    for (const user of [supervisor, manager]) {
        const body = inBody();
        const first = await checkInAttendance(prisma, user, body, startTime);
        assert.equal(first.data.status, "CHECKED_IN");
        assert.equal(first.data.userId, user.id);
        const retry = await checkInAttendance(prisma, user, body, startTime);
        assert.equal(retry.data.id, first.data.id);
        const closed = await checkOutAttendance(prisma, user, outBody(first.data.id), endTime);
        assert.equal(closed.data.status, "CHECKED_OUT");
        assert.equal(closed.data.checkInSiteId, A.id);
        assert.equal(closed.data.checkOutSiteId, B.id);
        assert.equal(closed.data.durationMinutes, 540);
        assert.equal(await prisma.attendance.count({ where: { userId:user.id, checkInRequestId:body.requestId } }), 1);
    }
});

test("actual Prisma reporting: zero-attendance users, site/role filters and read-only summaries", async () => {
    const filters = { year: 2026, month: 12, role: "all", siteId: "all", status: "all", name: "" };
    const beforeRows = await prisma.attendance.findMany();
    const report = await loadAttendanceReport(prisma, filters, cutoff);
    assert.equal(report.summary.length, 2);
    assert.equal(report.summary.find(s => s.user.id === 1).daysPresent, 1);
    assert.equal(report.summary.find(s => s.user.id === 2).daysPresent, 0);
    assert.equal(report.denominator, 27);
    const otherSite = await loadAttendanceReport(prisma, { ...filters, siteId: B.id }, cutoff);
    assert.equal(otherSite.rawRecords.length, 0);
    assert.equal(otherSite.summary.length, 2);
    assert.ok(otherSite.summary.every(s => s.daysPresent === 0));
    const managerReport = await loadAttendanceReport(prisma, { ...filters, role: "PROJECT_MANAGER", name: "MANAGER", status: "AUTO_CHECKOUT" }, cutoff);
    assert.equal(managerReport.summary.length, 1);
    assert.equal(managerReport.summary[0].user.id, 2);
    assert.equal(managerReport.rawRecords.length, 0);
    assert.deepEqual(await prisma.attendance.findMany(), beforeRows);
});
test("actual Prisma + SQL: concurrent distinct check-ins allow one open row", async () => {
    const results = await Promise.allSettled([
        checkInAttendance(prisma, supervisor, inBody(), startTime),
        checkInAttendance(prisma, supervisor, inBody(), startTime),
    ]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    const rejected = results.find(r => r.status === "rejected");
    assert.equal(rejected.reason.code, "ACTIVE_SESSION");
    assert.equal(await prisma.attendance.count({ where: { userId: 1, status: "CHECKED_IN" } }), 1);
});
test("actual Prisma + SQL: repeated check-in and checkout return original row; A->B", async () => {
    const body = inBody();
    const [one, two] = await Promise.all([checkInAttendance(prisma, supervisor, body, startTime), checkInAttendance(prisma, supervisor, body, startTime)]);
    assert.equal(one.data.id, two.data.id);
    const checkout = outBody(one.data.id);
    const [first, retry] = await Promise.all([checkOutAttendance(prisma, supervisor, checkout, endTime), checkOutAttendance(prisma, supervisor, checkout, endTime)]);
    assert.equal(first.data.id, retry.data.id);
    assert.equal(first.data.checkInSiteId, A.id);
    assert.equal(first.data.checkOutSiteId, B.id);
    assert.equal(first.data.durationMinutes, 540);
    assert.equal(first.data.status, "CHECKED_OUT");
    const stored = await prisma.attendance.findFirst({ where: { id: first.data.id } });
    const storedCount = await prisma.attendance.count({ where: { userId: supervisor.id, checkInRequestId: body.requestId } });
    assert.equal(storedCount, 1);
    console.log("SYNTHETIC ROW EVIDENCE", JSON.stringify({
        rowCount: storedCount, checkInSiteId: stored.checkInSiteId, checkOutSiteId: stored.checkOutSiteId,
        checkInTime: stored.checkInTime, checkOutTime: stored.checkOutTime,
        status: stored.status, durationMinutes: stored.durationMinutes,
    }));
    const replay = await checkInAttendance(prisma, supervisor, body, endTime);
    assert.equal(replay.data.id, first.data.id);
    const newer = await checkInAttendance(prisma, supervisor, inBody(), endTime);
    assert.notEqual(newer.data.id, first.data.id);
    await checkOutAttendance(prisma, supervisor, checkout, cutoff);
    assert.equal((await prisma.attendance.findFirst({ where: { id: newer.data.id } })).status, "CHECKED_IN");
});
test("actual Prisma + SQL: cron/manual race leaves first terminal update unchanged", async () => {
    const open = (await checkInAttendance(prisma, supervisor, inBody(), startTime)).data;
    await Promise.allSettled([checkOutAttendance(prisma, supervisor, outBody(open.id), cutoff), autoCheckoutAttendance(prisma, cutoff)]);
    const row = await prisma.attendance.findFirst({ where: { id: open.id } });
    assert.ok(["CHECKED_OUT", "AUTO_CHECKOUT"].includes(row.status));
    assert.equal((await autoCheckoutAttendance(prisma, cutoff)).updatedCount, 0);
    assert.deepEqual(await prisma.attendance.findFirst({ where: { id: open.id } }), row);
    if (row.status === "AUTO_CHECKOUT") {
        assert.equal(row.checkOutSiteId, null);
        assert.equal(row.checkOutLatitude, null);
    } else {
        assert.equal(row.checkOutSiteId, B.id);
        assert.equal(row.checkOutLatitude, B.latitude);
    }
});
test("actual Prisma + SQL: cutoff excludes check-ins exactly at 03:00; no fabricated GPS", async () => {
    const old = (await checkInAttendance(prisma, supervisor, inBody(), new Date(cutoff.getTime() - 1))).data;
    const current = (await checkInAttendance(prisma, manager, inBody(), cutoff)).data;
    assert.equal((await autoCheckoutAttendance(prisma, cutoff)).updatedCount, 1);
    const closed = await prisma.attendance.findFirst({ where: { id: old.id } });
    assert.equal(closed.status, "AUTO_CHECKOUT");
    assert.equal(+closed.checkOutTime, +cutoff);
    for (const field of ["checkOutSiteId", "checkOutLatitude", "checkOutLongitude", "checkOutAccuracy", "checkOutRequestId"]) assert.equal(closed[field], null);
    assert.equal((await prisma.attendance.findFirst({ where: { id: current.id } })).status, "CHECKED_IN");
    console.log("SYNTHETIC CRON EVIDENCE", JSON.stringify({
        status: closed.status, checkOutTime: closed.checkOutTime, checkOutSiteId: closed.checkOutSiteId,
        checkOutLatitude: closed.checkOutLatitude, checkOutLongitude: closed.checkOutLongitude,
        checkOutAccuracy: closed.checkOutAccuracy,
    }));
});
test("actual Prisma + SQL: GPS failure and wrong owner leave row untouched", async () => {
    await assert.rejects(checkInAttendance(prisma, supervisor, { ...inBody(), ...gps(B) }, startTime), { code: "OUTSIDE_GEOFENCE" });
    const row = (await checkInAttendance(prisma, supervisor, inBody(), startTime)).data;
    await assert.rejects(checkOutAttendance(prisma, manager, outBody(row.id), endTime), { code: "SESSION_NOT_FOUND" });
    await assert.rejects(checkOutAttendance(prisma, supervisor, { ...outBody(row.id), ...gps(A) }, endTime), { code: "OUTSIDE_GEOFENCE" });
    assert.deepEqual(await prisma.attendance.findFirst({ where: { id: row.id } }), row);
});
test("hard DB guard rejects a second open row even outside attendance service", async () => {
    await checkInAttendance(prisma, supervisor, inBody(), startTime);
    const insert = `INSERT INTO "attendances" ("id","userId","siteId","checkInLatitude","checkInLongitude","checkInAccuracy") VALUES ($1,1,$2,21.1,79.1,6)`;
    await assert.rejects(pool.query(insert, [randomUUID(), A.id]), { code: "23505" });
    assert.equal(await prisma.attendance.count({ where: { userId: 1, status: "CHECKED_IN" } }), 1);
});
test("migration aborts on pre-existing duplicate opens without deleting or changing rows", async () => {
    const isolated = await PGlite.create();
    try {
        await createFixture(isolated);
        const insert = `INSERT INTO "attendances" ("id","userId","siteId","checkInLatitude","checkInLongitude","checkInAccuracy") VALUES ($1,1,$2,21.1,79.1,6)`;
        await isolated.query(insert, [randomUUID(), A.id]);
        await isolated.query(insert, [randomUUID(), A.id]);
        await assert.rejects(isolated.exec(migration), /multiple CHECKED_IN/);
        await isolated.exec("ROLLBACK");
        assert.equal((await isolated.query('SELECT COUNT(*)::int AS count FROM "attendances"')).rows[0].count, 2);
        const columns = (await isolated.query("SELECT column_name FROM information_schema.columns WHERE table_name='attendances'")).rows;
        assert.equal(columns.some(r => r.column_name === "checkInRequestId"), false);
    } finally {
        await isolated.close();
    }
});

test("actual route handlers: JSON contracts, active session ID, replay, admin and cron auth", { skip: typeof Module.registerHooks !== "function" ? "requires Node 22.15+ route import hooks" : false }, async () => {
    // Only authentication and the DB singleton are injected. NextResponse,
    // route handlers, attendance service and all Prisma queries are real.
    const key = "__ERP102_ROUTE_TEST__";
    globalThis[key] = { prisma, user: supervisor };
    const injectDb = "data:text/javascript,export const prisma=globalThis." + key + ".prisma";
    const injectAuth = "data:text/javascript,export const getUser=async()=>globalThis." + key + ".user;export const hasRole=(u,r)=>!!u&&(Array.isArray(r)?r.includes(u.role):u.role===r)";
    const hook = Module.registerHooks({
        resolve(specifier, context, nextResolve) {
            if (specifier === "@/lib/db") return { url: injectDb, shortCircuit: true };
            if (specifier === "@/lib/auth") return { url: injectAuth, shortCircuit: true };
            if (specifier.startsWith("@/")) return nextResolve(new URL("../" + specifier.slice(2) + ".js", import.meta.url).href, context);
            if (specifier === "next/server") return nextResolve("next/server.js", context);
            return nextResolve(specifier, context);
        },
    });
    const oldSecret = process.env.CRON_SECRET;
    try {
        const { POST: cin } = await import("../app/api/attendance/check-in/route.js");
        const { POST: cout } = await import("../app/api/attendance/check-out/route.js");
        const { GET: sites } = await import("../app/api/attendance/sites/route.js");
        const { POST: locate } = await import("../app/api/attendance/verify-location/route.js");
        const { GET: status } = await import("../app/api/attendance/status/route.js");
        const { GET: admin } = await import("../app/api/attendance/admin/route.js");
        const { GET: exportAttendance } = await import("../app/api/attendance/admin/export/route.js");
        const { GET: cron } = await import("../app/api/cron/auto-checkout/route.js");
        const req = (path, payload) => new Request("http://localhost/api/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
        const available = await sites();
        assert.equal(available.status, 200);
        assert.ok((await available.json()).some(site => site.id === A.id));
        const located = await locate(req("attendance/verify-location", gps(A)));
        assert.equal(located.status, 200);
        assert.equal((await located.json()).site.id, A.id);
        assert.equal((await locate(req("attendance/verify-location", {...gps(A),accuracy:21}))).status, 400);
        const body = inBody();
        const first = await cin(req("attendance/check-in", body));
        assert.equal(first.status, 200);
        const row = (await first.json()).data;
        const state = await (await status(new Request("http://localhost/api/attendance/status?requestId=" + body.requestId + "&requestAction=check-in"))).json();
        assert.equal(state.activeSessionId, row.id);
        assert.equal(state.requestRecorded, true);
        const replay = await (await cin(req("attendance/check-in", body))).json();
        assert.equal(replay.data.id, row.id);
        assert.equal(replay.replayed, true);
        globalThis[key].user = manager;
        assert.equal((await locate(req("attendance/verify-location",gps(A)))).status, 401);
        assert.equal((await cout(req("attendance/check-out", outBody(row.id)))).status, 404);
        globalThis[key].user = supervisor;
        assert.equal((await cout(req("attendance/check-out", { ...outBody(row.id), ...gps(A) }))).status, 400);
        assert.equal((await cout(req("attendance/check-out", outBody(row.id)))).status, 200);
        assert.equal((await admin(new Request("http://localhost/api/attendance/admin"))).status, 401);
        assert.equal((await exportAttendance(new Request("http://localhost/api/attendance/admin/export"))).status, 401);
        globalThis[key].user = null;
        assert.equal((await exportAttendance(new Request("http://localhost/api/attendance/admin/export"))).status, 401);
        globalThis[key].user = { id: 3, role: "SUPER_ADMIN" };
        const [reportYear, reportMonth] = getISTAttendanceDateKey(row.checkInTime).split("-");
        const reportQuery = `?year=${reportYear}&month=${reportMonth}`;
        const report = await (await admin(new Request("http://localhost/api/attendance/admin" + reportQuery))).json();
        const recorded = report.rawRecords.find(x => x.id === row.id);
        assert.equal(recorded.checkInSite.name, "Synthetic A");
        assert.equal(recorded.checkOutSite.name, "Synthetic B");
        const exported = await exportAttendance(new Request("http://localhost/api/attendance/admin/export" + reportQuery));
        assert.equal(exported.status, 200);
        const { default: ExcelJS } = await import("exceljs-community");
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(Buffer.from(await exported.arrayBuffer()));
        assert.deepEqual(workbook.worksheets.map(s => s.name), ["Attendance Summary", "Detailed Logs", "Applied Filters"]);
        assert.equal(workbook.getWorksheet(1).rowCount, report.summary.length + 1);
        assert.equal(workbook.getWorksheet(2).rowCount, report.rawRecords.length + 1);
        for (const [i, summary] of report.summary.entries()) assert.equal(workbook.getWorksheet(1).getRow(i + 2).getCell(5).value, summary.daysPresent);
        delete process.env.CRON_SECRET;
        assert.equal((await cron(new Request("http://localhost/api/cron/auto-checkout"))).status, 503);
        process.env.CRON_SECRET = "synthetic-test-secret";
        assert.equal((await cron(new Request("http://localhost/api/cron/auto-checkout"))).status, 401);
        assert.equal((await cron(new Request("http://localhost/api/cron/auto-checkout", { headers: { Authorization: "Bearer synthetic-test-secret" } }))).status, 200);
    } finally {
        if (oldSecret === undefined) delete process.env.CRON_SECRET;
        else process.env.CRON_SECRET = oldSecret;
        hook.deregister();
        delete globalThis[key];
    }
});
