import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getUser, hasRole } from "@/lib/auth";
import { getISTAttendanceDayBounds } from "@/lib/attendance-time";
import { getISTHour } from "@/lib/utils";

export const dynamic = "force-dynamic";

export async function GET() {
    try {
        const user = await getUser();
        if (!user || !hasRole(user, ["SUPER_ADMIN", "SUPERADMIN", "ADMIN"])) {
            return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
        }

        const { start: startOfDay, end: endOfDay } = getISTAttendanceDayBounds();

        // 1. Total Supervisors
        const totalSupervisors = await prisma.user.count({
            where: { role: "SUPERVISOR" }
        });

        // 2. Attendance Records Today
        const attendancesToday = await prisma.attendance.findMany({
            where: {
                user: { role: "SUPERVISOR" },
                checkInTime: {
                    gte: startOfDay,
                    lt: endOfDay
                }
            },
            include: { user: { select: { id: true, name: true, role: true, phone: true } }, checkInSite: true }
        });

        const presentTodayIds = new Set(attendancesToday.map(a => a.userId));
        const presentToday = presentTodayIds.size;
        const absentToday = totalSupervisors - presentToday;

        let totalDurationMinutes = 0;
        let checkoutCount = 0;
        let lateCheckIns = 0;
        let autoCheckouts = 0;

        // Assuming check in after 10:00 AM is late (example criteria)
        // Adjust logic according to actual requirement

        // A user can have several check-in/check-out rows today. We recompute
        // each row's duration ourselves from its raw checkInTime/checkOutTime
        // (JS math, not a stored/derived DB value) and sum them, so the total
        // reflects every session rather than just one.
        attendancesToday.forEach(record => {
            if (record.checkOutTime) {
                const minutes = Math.max(0, Math.floor(
                    (new Date(record.checkOutTime) - new Date(record.checkInTime)) / (1000 * 60)
                ));
                totalDurationMinutes += minutes;
                checkoutCount++;
            }
            if (record.status === "AUTO_CHECKOUT") {
                autoCheckouts++;
            }

            const checkInDate = new Date(record.checkInTime);
            // Example: Late check in is after 10 AM local time
            if (getISTHour(checkInDate) >= 10) {
                lateCheckIns++;
            }
        });

        const averageWorkingHours = checkoutCount > 0 
            ? (totalDurationMinutes / 60 / checkoutCount).toFixed(1) 
            : 0;
            
        const attendancePercentage = totalSupervisors > 0 
            ? ((presentToday / totalSupervisors) * 100).toFixed(1) 
            : 0;

        return NextResponse.json({
            success: true,
            stats: {
                totalSupervisors,
                presentToday,
                absentToday,
                averageWorkingHours,
                lateCheckIns,
                autoCheckouts,
                attendancePercentage
            },
            records: attendancesToday
        });

    } catch (error) {
        console.error("Attendance stats error:", error);
        return NextResponse.json({ success: false, message: "Server error" }, { status: 500 });
    }
}
