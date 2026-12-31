import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { isAttendanceRole } from "@/lib/attendance";
import { getISTAttendanceDayBounds } from "@/lib/attendance-time";

export const dynamic = "force-dynamic";
const SITE = { select: { id: true, name: true } };

export async function GET(req) {
    try {
        const user = await getUser();
        if (!isAttendanceRole(user)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        const now = new Date();
        const { start, end } = getISTAttendanceDayBounds(now);
        // Read the day, active session, and optional reconciliation from one
        // database snapshot to avoid contradictory status across a cron race.
        const requestUrl = new URL(req.url);
        const requestId = requestUrl.searchParams.get("requestId");
        const requestAction = requestUrl.searchParams.get("requestAction");
        const validRequest = requestId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId) &&
            ["check-in", "check-out"].includes(requestAction);
        const requestField = requestAction === "check-in" ? "checkInRequestId" : "checkOutRequestId";
        const [todaySessions, activeSession, requestRow] = await prisma.$transaction([
            prisma.attendance.findMany({
                where: { userId: user.id, checkInTime: { gte: start, lt: end } },
                include: { checkInSite: SITE, site: SITE },
                orderBy: { checkInTime: "asc" },
            }),
            // The active row may predate the cutoff if cron has not executed.
            prisma.attendance.findFirst({
                where: { userId: user.id, status: "CHECKED_IN", checkOutTime: null },
                include: { checkInSite: SITE, site: SITE },
                orderBy: { checkInTime: "desc" },
            }),
            ...(validRequest ? [prisma.attendance.findFirst({
                where: { userId: user.id, [requestField]: requestId }, select: { id: true },
            })] : []),
        ], { isolationLevel: "RepeatableRead" });
        let totalMinutesToday = 0;
        const sessions = todaySessions.map((s) => {
            const minutes = Math.max(0, Math.floor(((s.checkOutTime ?? now) - s.checkInTime) / 60000));
            totalMinutesToday += minutes;
            return { id: s.id, site: s.checkInSite ?? s.site, checkInTime: s.checkInTime, checkOutTime: s.checkOutTime, status: s.status, minutes };
        });
        const requestRecorded = Boolean(requestRow);
        return NextResponse.json({
            userId: user.id,
            checkedIn: Boolean(activeSession),
            canCheckIn: !activeSession,
            canCheckout: Boolean(activeSession),
            activeSessionId: activeSession?.id ?? null,
            activeSite: activeSession?.checkInSite ?? activeSession?.site ?? null,
            sessions, totalMinutesToday, sessionCountToday: sessions.length, requestRecorded,
        });
    } catch (error) {
        console.error("Attendance status error:", error?.code ?? error?.name ?? "Unknown error");
        return NextResponse.json({ error: "Server error" }, { status: 500 });
    }
}
