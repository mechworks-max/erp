import { prisma } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { createAttendanceReportHandler } from "@/lib/attendance-report";

export const dynamic = "force-dynamic";
export const GET = createAttendanceReportHandler({ getUser, db: prisma });
