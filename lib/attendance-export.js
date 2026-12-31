import { getISTAttendanceDateKey } from "./attendance-time.js";
import { attendancePercentageLabel } from "./attendance-report.js";

export const XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const attendanceExportFilename = ({ year, month }) => `MECHWORKS_Attendance_${year}_${String(month).padStart(2, "0")}.xlsx`;

// Use literal strings, never formula objects, and prefix risky text so it also
// remains safe if a spreadsheet user later copies or exports it as CSV.
export function safeSpreadsheetValue(value) {
    return typeof value === "string" && /^[\s]*[=+@-]/.test(value) ? `'${value}` : value;
}

function sheet(workbook, name, headers, rows) {
    const ws = workbook.addWorksheet(name);
    ws.addRow(headers);
    for (const row of rows) ws.addRow(row.map(v => safeSpreadsheetValue(v ?? "")));
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF24476B" } };
    ws.views = [{ state: "frozen", ySplit: 1 }];
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, ws.rowCount), column: headers.length } };
    ws.columns.forEach((column, index) => {
        let width = headers[index].length;
        column.eachCell(cell => { width = Math.max(width, String(cell.value ?? "").length); });
        column.width = Math.min(48, Math.max(16, width + 2));
    });
    return ws;
}

const timestampIST = value => value ? new Date(new Date(value).getTime() + 330 * 60000).toISOString().replace("T", " ").replace("Z", " IST") : "";

export async function buildAttendanceWorkbook(report) {
    // The self-contained workbook bundle avoids optional Node readers and
    // external-package tracing failures in serverless deployments.
    const { default: ExcelJS } = await import("exceljs-community/dist/exceljs.min.js");
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "MECHWORKS";
    sheet(workbook, "Attendance Summary", ["Employee ID", "Name", "Phone", "Role", "Days Present", "Calendar Days", "Attendance", "Auto Checkout Days", "Auto Checkout Sessions", "Sessions", "Minutes Worked"],
        report.summary.map(s => [s.user.id, s.user.name, s.user.phone, s.user.role, s.daysPresent, s.denominator,
            attendancePercentageLabel(s.attendancePercentage), s.autoCheckoutDays, s.autoCheckoutSessions, s.sessionCount, s.totalMinutesWorked]));
    sheet(workbook, "Detailed Logs", ["Record ID", "Attendance Day (3 AM IST)", "Employee ID", "Name", "Phone", "Check-In Site", "Check-Out Site", "Check-In (IST)", "Check-Out (IST)", "Status"],
        report.rawRecords.map(r => [r.id, getISTAttendanceDateKey(r.checkInTime), r.userId, r.user?.name, r.user?.phone,
            r.checkInSite?.name || r.site?.name, r.status === "AUTO_CHECKOUT" ? "" : r.checkOutSite?.name,
            timestampIST(r.checkInTime), timestampIST(r.checkOutTime), r.status]));
    sheet(workbook, "Applied Filters", ["Filter", "Value"], [
        ...Object.entries(report.filters), ["Calendar Days", report.denominator],
        ["Calculated At (UTC)", report.calculatedAt], ["Attendance Day", "03:00 IST to next 03:00 IST"],
        ["Eligibility", "All users in selected attendance role/name; site/status restrict records"],
        ["Present Day", "At least one valid CHECKED_OUT or AUTO_CHECKOUT; no minimum hours"],
    ]);
    return workbook.xlsx.writeBuffer();
}

export async function attendanceExportResponse(report) {
    return new Response(await buildAttendanceWorkbook(report), {
        headers: {
            "Content-Type": XLSX_CONTENT_TYPE,
            "Content-Disposition": `attachment; filename="${attendanceExportFilename(report.filters)}"`,
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    });
}
