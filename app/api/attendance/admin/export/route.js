import { prisma } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { createAttendanceReportHandler } from "@/lib/attendance-report";
import { attendanceExportResponse } from "@/lib/attendance-export";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const GET = createAttendanceReportHandler({ getUser, db: prisma, exportReport: attendanceExportResponse });
