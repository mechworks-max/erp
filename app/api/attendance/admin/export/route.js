import { prisma } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { createAttendanceReportHandler } from "@/lib/attendance-report";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const GET = createAttendanceReportHandler({
    getUser,
    db: prisma,
    exportReport: async (report) => {
        // Load the workbook implementation inside the handler's error boundary,
        // after authentication and filter validation.
        const { attendanceExportResponse } = await import("@/lib/attendance-export");
        return attendanceExportResponse(report);
    },
});
