import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs-community";
import { buildAttendanceWorkbook, attendanceExportResponse, safeSpreadsheetValue, XLSX_CONTENT_TYPE } from "../lib/attendance-export.js";
import { calculateAttendanceReport, attendancePercentageLabel, createAttendanceReportHandler } from "../lib/attendance-report.js";
import { attendanceReportQuery } from "../lib/attendance-download.js";

const now = new Date("2026-12-15T10:00:00+05:30");
const filters = { month: 12, year: 2026, siteId: "all", role: "SUPERVISOR", status: "all", name: "" };
const users = [
    { id: 1, name: "=HYPERLINK(\"bad\")", phone: "+123", role: "SUPERVISOR" },
    { id: 2, name: "Zero attendance", phone: "001", role: "SUPERVISOR" },
];
const records = Array.from({ length: 155 }, (_, i) => ({ id: `record-${i}`, userId: 1, user: users[0],
    checkInTime: "2026-12-01T09:00:00+05:30", checkOutTime: "2026-12-01T10:00:00+05:30", status: i === 1 ? "AUTO_CHECKOUT" : "CHECKED_OUT",
    checkInSite: { name: "@Site" }, site: { name: "Legacy" }, checkOutSite: { name: "-Site" },
}));
async function read(bytes) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);
    return book;
}
const db = { user: { findMany: async () => users }, attendance: { findMany: async () => records } };
const options = { db, getUser: async () => ({ role: "SUPER_ADMIN" }), clock: () => now };

test("workbook round trip: required sheets, exact API summary values, complete logs, filters and formatting", async () => {
    const query = attendanceReportQuery(filters);
    const api = createAttendanceReportHandler(options);
    const report = await (await api(new Request(`https://local/api/attendance/admin?${query}`))).json();
    const endpoint = createAttendanceReportHandler({ ...options, exportReport: attendanceExportResponse });
    const response = await endpoint(new Request(`https://local/api/attendance/admin/export?${query}`));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), XLSX_CONTENT_TYPE);
    assert.equal(response.headers.get("content-disposition"), 'attachment; filename="MECHWORKS_Attendance_2026_12.xlsx"');
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const book = await read(Buffer.from(await response.arrayBuffer()));
    assert.deepEqual(book.worksheets.map(s => s.name), ["Attendance Summary", "Detailed Logs", "Applied Filters"]);
    const summary = book.getWorksheet("Attendance Summary");
    for (const [i, s] of report.summary.entries()) {
        assert.deepEqual(summary.getRow(i + 2).values.slice(1), [s.user.id, safeSpreadsheetValue(s.user.name), safeSpreadsheetValue(s.user.phone), s.user.role,
            s.daysPresent, s.denominator, attendancePercentageLabel(s.attendancePercentage), s.autoCheckoutDays, s.autoCheckoutSessions, s.sessionCount, s.totalMinutesWorked]);
    }
    assert.equal(book.getWorksheet("Detailed Logs").rowCount, 156);
    assert.deepEqual(book.getWorksheet("Detailed Logs").getColumn(1).values.slice(2), records.map(r => r.id));
    const applied = book.getWorksheet("Applied Filters");
    for (const [key, value] of Object.entries(filters)) {
        const row = applied.getRows(2, applied.rowCount - 1).find(r => r.getCell(1).value === key);
        assert.equal(row.getCell(2).value ?? "", value);
    }
    for (const ws of book.worksheets) {
        assert.ok(ws.autoFilter);
        assert.equal(ws.getRow(1).font.bold, true);
        assert.ok(ws.columns.every(c => c.width >= 16 && c.width <= 48));
        assert.equal(ws.views[0].state, "frozen");
    }
});
test("formula-like input remains escaped text in all three sheets after reading workbook", async () => {
    for (const value of ["=1+1", "+1", "-1", "@SUM(A1)", "  =1", "\t+1"]) assert.equal(safeSpreadsheetValue(value), `'${value}`);
    const report = calculateAttendanceReport(users, records, filters, now);
    const book = await read(await buildAttendanceWorkbook({ ...report, filters: { ...report.filters, name: "=FILTER" } }));
    assert.equal(book.getWorksheet(1).getCell("B2").value, "'=HYPERLINK(\"bad\")");
    assert.equal(book.getWorksheet(1).getCell("C2").value, "'+123");
    assert.equal(book.getWorksheet(2).getCell("F2").value, "'@Site");
    assert.equal(book.getWorksheet(2).getCell("G2").value, "'-Site");
    assert.equal(book.getWorksheet(3).getCell("B7").value, "'=FILTER");
    for (const ws of book.worksheets) ws.eachRow(row => row.eachCell(cell => assert.equal(cell.formula, undefined)));
});
test("empty, zero-attendance and future-month workbooks remain valid with headers and filters", async () => {
    for (const employees of [[], users]) {
        const report = calculateAttendanceReport(employees, [], { ...filters, year: 2027, month: 2 }, now);
        const book = await read(await buildAttendanceWorkbook(report));
        assert.equal(book.getWorksheet(1).rowCount, employees.length + 1);
        assert.equal(book.getWorksheet(2).rowCount, 1);
        assert.equal(book.worksheets.length, 3);
        if (employees.length) {
            assert.equal(book.getWorksheet(1).getCell("E2").value, 0);
            assert.equal(book.getWorksheet(1).getCell("F2").value, 0);
            assert.equal(book.getWorksheet(1).getCell("G2").value, "N/A (future month)");
        }
    }
});
test("export rejects missing/wrong roles and invalid filters before querying data or creating a workbook", async () => {
    for (const user of [null, { role: "SUPERVISOR" }, { role: "PROJECT_MANAGER" }]) {
        const handler = createAttendanceReportHandler({ db: null, getUser: async () => user, exportReport: () => assert.fail("must not export") });
        assert.equal((await handler(new Request("https://local/api/attendance/admin/export"))).status, 401);
    }
    const handler = createAttendanceReportHandler({ ...options, db: null, exportReport: () => assert.fail("must not export") });
    assert.equal((await handler(new Request("https://local/api/attendance/admin/export?month=99"))).status, 400);
});
test("combined name/status filters produce the same rows and summary for JSON and XLSX", async () => {
    const query = attendanceReportQuery({ ...filters, name: "Zero", status: "AUTO_CHECKOUT" });
    const json = await (await createAttendanceReportHandler(options)(new Request(`https://local/?${query}`))).json();
    const response = await createAttendanceReportHandler({ ...options, exportReport: attendanceExportResponse })(new Request(`https://local/?${query}`));
    const book = await read(Buffer.from(await response.arrayBuffer()));
    assert.equal(json.summary.length, 1);
    assert.equal(book.getWorksheet(1).rowCount, 2);
    assert.equal(book.getWorksheet(1).getCell("B2").value, json.summary[0].user.name);
    assert.equal(book.getWorksheet(1).getCell("E2").value, 0);
    assert.equal(book.getWorksheet(2).rowCount, 1);
});
