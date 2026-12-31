import test from "node:test";
import assert from "node:assert/strict";
import { calculateAttendanceReport, calendarDenominator, validateReportFilters, attendancePercentageLabel, createAttendanceReportHandler } from "../lib/attendance-report.js";

const now = new Date("2026-12-15T00:00:00+05:30");
const site = "00000000-0000-4000-8000-000000000001";
const otherSite = "00000000-0000-4000-8000-000000000002";
export const employees = [
    { id: 1, name: "Alice", phone: "001", role: "SUPERVISOR" },
    { id: 2, name: "Bob", phone: "002", role: "SUPERVISOR" },
    { id: 3, name: "Manager", phone: "003", role: "PROJECT_MANAGER" },
    { id: 4, name: "Admin", role: "SUPER_ADMIN" },
];
const filters = (extra = {}) => ({ month: 12, year: 2026, role: "SUPERVISOR", siteId: "all", status: "all", name: "", ...extra });
const row = (extra = {}) => ({ id: "log", userId: 1, user: employees[0], siteId: site, checkInSiteId: site,
    checkInTime: "2026-12-01T09:00:00+05:30", checkOutTime: "2026-12-01T09:01:00+05:30", status: "CHECKED_OUT", ...extra });
const calculate = (records = [], extra = {}, users = employees) => calculateAttendanceReport(users, records, filters(extra), now);

test("calendar denominator uses elapsed IST calendar days, past/full, future/zero and leap February", () => {
    assert.equal(calendarDenominator(2026, 12, now), 15);
    assert.equal(calendarDenominator(2026, 11, now), 30);
    assert.equal(calendarDenominator(2027, 1, now), 0);
    assert.equal(calendarDenominator(2024, 2, now), 29);
    assert.equal(calendarDenominator(2025, 2, now), 28);
    assert.equal(calendarDenominator(2026, 12, new Date("2026-12-15T18:30:00Z")), 16);
    assert.equal(calendarDenominator(2027, 1, new Date("2027-01-01T00:01:00+05:30")), 1);
    assert.equal(calendarDenominator(2026, 12, new Date("2027-01-01T00:01:00+05:30")), 31);
});
test("zero-attendance employees remain and future percentage is safely N/A", () => {
    const report = calculate();
    assert.equal(report.summary.length, 2);
    assert.ok(report.summary.every(s => s.daysPresent === 0 && s.attendancePercentage === 0));
    assert.equal(calculate([], { year: 2027, month: 1 }).summary[0].attendancePercentage, null);
    assert.equal(attendancePercentageLabel(null), "N/A (future month)");
    assert.equal(attendancePercentageLabel(0), "0.0%");
    assert.equal(calculate([], {}, []).summary.length, 0);
});
test("leap February and year rollover assign the final pre-cutoff session to the prior month", () => {
    const leap = calculate([
        row({ checkInTime: "2024-02-29T23:00:00+05:30", checkOutTime: "2024-02-29T23:01:00+05:30" }),
        row({ checkInTime: "2024-03-01T02:59:59+05:30", checkOutTime: "2024-03-01T03:00:00+05:30" }),
        row({ checkInTime: "2024-03-01T03:00:00+05:30", checkOutTime: "2024-03-01T03:01:00+05:30" }),
    ], { year: 2024, month: 2 });
    assert.equal(leap.rawRecords.length, 2);
    assert.equal(leap.summary[0].daysPresent, 1);
    assert.equal(leap.summary[0].attendancePercentage, 1 / 29 * 100);
    const rollover = calculate([
        row({ checkInTime: "2026-01-01T02:59:59+05:30", checkOutTime: "2026-01-01T03:00:00+05:30" }),
        row({ checkInTime: "2026-01-01T03:00:00+05:30", checkOutTime: "2026-01-01T03:01:00+05:30" }),
    ], { year: 2025, month: 12 });
    assert.equal(rollover.rawRecords.length, 1);
    assert.equal(rollover.summary[0].daysPresent, 1);
    assert.equal(rollover.denominator, 31);
    const future = calculate([row({ checkInTime: "2027-01-01T09:00:00+05:30", checkOutTime: "2027-01-01T09:01:00+05:30" })], { year: 2027, month: 1 });
    assert.equal(future.summary[0].daysPresent, 1);
    assert.equal(future.summary[0].attendancePercentage, null);
});
test("3 AM month/day boundaries, duplicates and auto-checkouts count unique days without minimum hours", () => {
    const report = calculate([
        row({ id: "before", checkInTime: "2026-12-01T02:59:59.999+05:30" }),
        row({ id: "at", checkInTime: "2026-12-01T03:00:00+05:30" }), row(),
        row({ id: "auto", status: "AUTO_CHECKOUT" }),
        row({ id: "auto2", status: "AUTO_CHECKOUT", checkInTime: "2026-12-02T02:59:59+05:30", checkOutTime: "2026-12-02T03:00:00+05:30" }),
        row({ id: "next", checkInTime: "2026-12-02T03:00:00+05:30", checkOutTime: "2026-12-02T03:00:00+05:30" }),
        row({ id: "end", checkInTime: "2027-01-01T03:00:00+05:30" }),
    ]);
    const s = report.summary[0];
    assert.equal(s.daysPresent, 2);
    assert.equal(s.daysWorked, 2);
    assert.equal(s.autoCheckoutDays, 1);
    assert.equal(s.autoCheckoutSessions, 2);
    assert.equal(s.sessionCount, 5);
    assert.equal(s.attendancePercentage, 2 / 15 * 100);
});
test("invalid/open/rejected sessions never count as present; raw logs and inputs remain intact", () => {
    const records = [row({ status: "CHECKED_IN", checkOutTime: null }), row({ status: "REJECTED" }),
        row({ checkOutTime: null }), row({ checkOutTime: "garbage" }),
        row({ checkOutTime: "2026-11-30T09:00:00+05:30" }), row({ status: "AUTO_CHECKOUT", checkOutTime: null }),
        row({ status: "UNKNOWN" }), row({ checkInTime: "invalid" })];
    const snapshot = structuredClone(records);
    const report = calculate(records);
    assert.equal(report.summary[0].daysPresent, 0);
    assert.equal(report.summary[0].autoCheckoutSessions, 0);
    assert.equal(report.rawRecords.length, 7);
    assert.ok(Number.isFinite(report.summary[0].totalMinutesWorked));
    assert.deepEqual(records, snapshot);
});
test("combined filters preserve check-in site / legacy fallback, roles, case-insensitive name and record status", () => {
    const records = [row(), row({ id: "legacy", checkInSiteId: null }),
        row({ id: "other", checkInSiteId: otherSite }), row({ status: "AUTO_CHECKOUT" }),
        row({ userId: 3, user: employees[2] })];
    const report = calculate(records, { siteId: site, status: "CHECKED_OUT", name: "ALI" });
    assert.equal(report.summary.length, 1);
    assert.equal(report.rawRecords.length, 2);
    assert.equal(report.summary[0].daysPresent, 1);
    assert.equal(calculate(records, { siteId: site, name: "Bob" }).summary[0].daysPresent, 0);
    assert.equal(calculate(records, { role: "PROJECT_MANAGER" }).rawRecords.length, 1);
    assert.equal(calculate(records, { role: "all" }).summary.length, 3);
    assert.equal(calculate(records, { name: "absent" }).summary.length, 0);
});
test("validated filters reject malformed dates, role, status and site", () => {
    for (const query of ["month=0", "month=13", "year=abc", "month=1.5", "year=999", "role=SUPER_ADMIN", "status=UNKNOWN", "siteId=bad"]) {
        assert.throws(() => validateReportFilters(new URLSearchParams(query), now), RangeError);
    }
    assert.equal(validateReportFilters(new URLSearchParams(), now).month, 12);
});
test("API uses the shared calculation and rejects unauthorized requests before reading data", async () => {
    const records = [row()];
    const db = { user: { findMany: async () => employees }, attendance: { findMany: async () => records } };
    const handler = createAttendanceReportHandler({ db, getUser: async () => ({ role: "SUPER_ADMIN" }), clock: () => now });
    const response = await handler(new Request("https://local/api/attendance/admin?year=2026&month=12&role=SUPERVISOR"));
    assert.deepEqual(await response.json(), calculate(records));
    for (const user of [null, { role: "SUPERVISOR" }, { role: "PROJECT_MANAGER" }]) {
        const reject = createAttendanceReportHandler({ db: null, getUser: async () => user });
        assert.equal((await reject(new Request("https://local/api/attendance/admin"))).status, 401);
    }
    assert.equal((await handler(new Request("https://local/api/attendance/admin?month=13"))).status, 400);
});
