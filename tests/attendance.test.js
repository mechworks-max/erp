import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
    checkInAttendance, checkOutAttendance, autoCheckoutAttendance,
    validateAttendanceLocation, AttendanceError,
} from "../lib/attendance.js";
import {
    getISTAttendanceDayStart, getISTAttendanceDateKey, getISTAttendanceMonthBounds,
} from "../lib/attendance-time.js";
import { getPendingAction, rememberPendingAction, clearPendingAction } from "../lib/attendance-client.js";

const supervisor = { id: 1, role: "SUPERVISOR" };
const manager = { id: 2, role: "PROJECT_MANAGER" };
const admin = { id: 3, role: "SUPER_ADMIN" };
const siteA = { id: randomUUID(), name: "Site A", latitude: 21.1, longitude: 79.1, radius: 30, status: "ACTIVE" };
const siteB = { id: randomUUID(), name: "Site B", latitude: 21.2, longitude: 79.2, radius: 30, status: "ACTIVE" };
const inactive = { ...siteB, id: randomUUID(), status: "INACTIVE" };
const time = (s) => new Date(s);
const checkInTime = time("2026-12-26T09:00:00+05:30");
const checkOutTime = time("2026-12-26T18:00:00+05:30");
const loc = (site) => ({ latitude: site.latitude, longitude: site.longitude, accuracy: 10 });
const inBody = (site = siteA) => ({ siteId: site.id, requestId: randomUUID(), ...loc(site) });
const outBody = (id, site = siteB) => ({ checkoutSiteId: site.id, attendanceId: id, requestId: randomUUID(), ...loc(site) });
const failure = (status, code) => (e) => e instanceof AttendanceError && e.status === status && e.code === code;

// Deterministic single-row atomicity model; the PostgreSQL suite separately
// tests the real migration and Prisma/SQL behaviour.
function fakePrisma() {
    const rows = [];
    const sites = [siteA, siteB, inactive];
    const matches = (r, where = {}) => Object.entries(where).every(([k, v]) => {
        if (v && typeof v === "object" && !(v instanceof Date)) {
            if ("lt" in v) return r[k] < v.lt;
            throw Error("Unexpected predicate: " + k);
        }
        return r[k] === v;
    });
    const clone = (r) => r ? structuredClone(r) : null;
    const uniqueError = () => Object.assign(new Error("unique"), { code: "P2002" });
    return {
        rows,
        site: {
            findFirst: async ({ where }) => clone(sites.find(s => matches(s, where))),
        },
        attendance: {
            findFirst: async ({ where }) => clone(rows.find(r => matches(r, where))),
            findMany: async ({ where }) => rows.filter(r => matches(r, where)).map(clone),
            create: async ({ data }) => {
                if (rows.some(r => r.userId === data.userId && (r.status === "CHECKED_IN" || r.checkInRequestId === data.checkInRequestId))) throw uniqueError();
                const row = { id: randomUUID(), checkOutTime: null, checkOutSiteId: null, checkOutLatitude: null, checkOutLongitude: null, checkOutAccuracy: null, checkOutRequestId: null, ...data };
                rows.push(row);
                return clone(row);
            },
            updateMany: async ({ where, data }) => {
                const found = rows.filter(r => matches(r, where));
                if (data.checkOutRequestId && rows.some(r => !found.includes(r) && r.userId === where.userId && r.checkOutRequestId === data.checkOutRequestId)) throw uniqueError();
                for (const r of found) Object.assign(r, data);
                return { count: found.length };
            },
        },
    };
}
const start = (db, payload = inBody(), user = supervisor, now = checkInTime) => checkInAttendance(db, user, payload, now);
const stop = (db, payload, user = supervisor, now = checkOutTime) => checkOutAttendance(db, user, payload, now);

test("ATT-01: two different concurrent check-ins create one active row", async () => {
    const db = fakePrisma();
    const results = await Promise.allSettled([start(db), start(db)]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(results.filter(r => r.status === "rejected").length, 1);
    assert.equal(db.rows.length, 1);
});
test("ATT-02/03: double tap/retry same request returns the same row, even after closure", async () => {
    const db = fakePrisma(), payload = inBody();
    const results = await Promise.all([start(db, payload), start(db, payload)]);
    assert.equal(results[0].data.id, results[1].data.id);
    await stop(db, outBody(results[0].data.id));
    const replay = await start(db, payload);
    assert.equal(replay.data.id, results[0].data.id);
    assert.equal(replay.replayed, true);
    assert.equal(db.rows.length, 1);
    await start(db, inBody(), supervisor, checkOutTime);
    assert.equal(db.rows.length, 2, "a new intentional session after checkout is allowed");
});
test("reusing a check-in key with another site conflicts", async () => {
    const db = fakePrisma(), body = inBody();
    await start(db, body);
    await assert.rejects(start(db, { ...body, siteId: siteB.id, ...loc(siteB) }), failure(409, "REQUEST_CONFLICT"));
});
test("ATT-04: GPS input validation rejects invalid and denied/missing readings", () => {
    for (const input of [{}, { latitude: "21", longitude: 79, accuracy: 5 }, { latitude: 91, longitude: 79, accuracy: 5 }, { latitude: 21, longitude: 181, accuracy: 5 }, { latitude: 21, longitude: 79, accuracy: -1 }, { latitude: 21, longitude: 79, accuracy: 301 }, { latitude: NaN, longitude: 79, accuracy: 1 }]) {
        assert.throws(() => validateAttendanceLocation(input), AttendanceError);
    }
    assert.doesNotThrow(() => validateAttendanceLocation({ latitude: 0, longitude: 0, accuracy: 0 }));
});
test("ATT-05: outside radius rejected without mutation on either action", async () => {
    const db = fakePrisma();
    await assert.rejects(start(db, { ...inBody(), ...loc(siteB) }), failure(400, "OUTSIDE_GEOFENCE"));
    assert.equal(db.rows.length, 0);
    const row = (await start(db)).data;
    await assert.rejects(stop(db, { ...outBody(row.id), ...loc(siteA) }), failure(400, "OUTSIDE_GEOFENCE"));
    assert.equal(db.rows[0].status, "CHECKED_IN");
});
test("ATT-06: Site A check-in / Site B checkout is one row and 9 hours", async () => {
    const db = fakePrisma(), row = (await start(db)).data;
    const { data } = await stop(db, outBody(row.id));
    assert.equal(db.rows.length, 1);
    assert.equal(data.checkInSiteId, siteA.id);
    assert.equal(data.checkOutSiteId, siteB.id);
    assert.equal(data.durationMinutes, 540);
    assert.equal(data.status, "CHECKED_OUT");
});
test("ATT-07: inactive site rejected on both actions", async () => {
    const db = fakePrisma();
    await assert.rejects(start(db, inBody(inactive)), failure(400, "INVALID_SITE"));
    const row = (await start(db)).data;
    await assert.rejects(stop(db, outBody(row.id, inactive)), failure(400, "INVALID_SITE"));
});
test("ATT-08/09: 3AM IST boundary incl. month/year rollover", () => {
    assert.equal(getISTAttendanceDayStart(time("2026-12-27T02:59:59.999+05:30")).toISOString(), "2026-12-25T21:30:00.000Z");
    assert.equal(getISTAttendanceDayStart(time("2026-12-27T03:00:00+05:30")).toISOString(), "2026-12-26T21:30:00.000Z");
    assert.equal(getISTAttendanceDateKey(time("2027-01-01T02:59:59.999+05:30")), "2026-12-31");
    const bounds = getISTAttendanceMonthBounds(2026, 12);
    assert.equal(bounds.start.toISOString(), "2026-11-30T21:30:00.000Z");
    assert.equal(bounds.end.toISOString(), "2026-12-31T21:30:00.000Z");
});
test("ATT-10: cron acts only before cutoff; repeated cron has no effect", async () => {
    const db = fakePrisma();
    const cutoff = time("2026-12-27T03:00:00+05:30");
    await start(db, inBody(), supervisor, time("2026-12-27T02:59:59.999+05:30"));
    await start(db, inBody(), manager, cutoff);
    const early = await autoCheckoutAttendance(db, time("2026-12-27T02:59:59.999+05:30"));
    assert.equal(early.updatedCount, 0);
    assert.equal((await autoCheckoutAttendance(db, cutoff)).updatedCount, 1);
    assert.equal((await autoCheckoutAttendance(db, cutoff)).updatedCount, 0);
    assert.equal(db.rows[0].status, "AUTO_CHECKOUT");
    for (const field of ["checkOutSiteId", "checkOutLatitude", "checkOutLongitude", "checkOutAccuracy"]) assert.equal(db.rows[0][field], null);
    assert.equal(+db.rows[0].checkOutTime, +cutoff);
    assert.equal(db.rows[1].status, "CHECKED_IN");
});
test("ATT-11: manual/cron race cannot overwrite first close", async () => {
    for (const order of ["manual", "cron"]) {
        const db = fakePrisma(), row = (await start(db)).data;
        const cutoff = time("2026-12-27T03:00:00+05:30");
        const manual = () => stop(db, outBody(row.id), supervisor, cutoff);
        const cron = () => autoCheckoutAttendance(db, cutoff);
        const [a, b] = order === "manual" ? [manual, cron] : [cron, manual];
        const winner = await a();
        const snapshot = structuredClone(db.rows[0]);
        await Promise.allSettled([b(), autoCheckoutAttendance(db, cutoff)]);
        assert.deepEqual(db.rows[0], snapshot);
        assert.ok(winner);
    }
    const db = fakePrisma(), row = (await start(db)).data;
    const cutoff = time("2026-12-27T03:00:00+05:30");
    await Promise.allSettled([stop(db, outBody(row.id), supervisor, cutoff), autoCheckoutAttendance(db, cutoff)]);
    const snapshot = structuredClone(db.rows[0]);
    await autoCheckoutAttendance(db, cutoff);
    assert.deepEqual(db.rows[0], snapshot);
    assert.ok(["CHECKED_OUT", "AUTO_CHECKOUT"].includes(snapshot.status));
});
test("ATT-12: checkout retry cannot close a newer session", async () => {
    const db = fakePrisma(), row = (await start(db)).data, payload = outBody(row.id);
    const first = await stop(db, payload);
    const newRow = (await start(db, inBody(), supervisor, checkOutTime)).data;
    const replay = await stop(db, payload);
    assert.equal(replay.data.id, first.data.id);
    assert.equal(replay.replayed, true);
    assert.equal(db.rows.find(r => r.id === newRow.id).status, "CHECKED_IN");
});
test("ATT-13: same site and historical record regression", async () => {
    const db = fakePrisma(), row = (await start(db)).data;
    await stop(db, outBody(row.id, siteA));
    const history = structuredClone(db.rows[0]);
    await autoCheckoutAttendance(db, time("2026-12-27T03:00:00+05:30"));
    assert.deepEqual(db.rows[0], history);
});
test("ATT-14: roles and ownership enforced", async () => {
    const db = fakePrisma();
    await assert.rejects(start(db, inBody(), admin), failure(401, "UNAUTHORIZED"));
    await assert.rejects(start(db, inBody(), null), failure(401, "UNAUTHORIZED"));
    const row = (await start(db, inBody(), manager)).data;
    await assert.rejects(stop(db, outBody(row.id), supervisor), failure(404, "SESSION_NOT_FOUND"));
    assert.equal((await stop(db, outBody(row.id), manager)).data.status, "CHECKED_OUT");
});
test("ATT-15: pending action survives a reload, is scoped to user and excludes GPS", () => {
    const mem = new Map();
    const storage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) };
    const action = { action: "check-in", requestId: randomUUID(), siteId: siteA.id, attendanceId: null };
    rememberPendingAction(storage, supervisor.id, action);
    assert.deepEqual(getPendingAction(storage, supervisor.id), action);
    assert.equal(getPendingAction(storage, manager.id), null);
    clearPendingAction(storage, supervisor.id, action.requestId);
    assert.equal(getPendingAction(storage, supervisor.id), null);
});
