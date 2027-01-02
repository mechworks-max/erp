import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { calculateDistance } from "@/lib/geolocation";
import { validateAttendanceLocation, AttendanceError, activeAttendanceSiteWhere, attendanceSiteSelect } from "@/lib/attendance";

export async function POST(req) {
    try {
        const user = await getUser();
        if (!user || user.role !== "SUPERVISOR") {
            return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
        }

        const body = await req.json();
        // Preserve this older endpoint's approved 20m limit and Supervisor-only role.
        const { latitude, longitude } = validateAttendanceLocation(body, 20);

        const sites = await prisma.site.findMany({
            where: activeAttendanceSiteWhere(), select: attendanceSiteSelect,
        });

        let matchedSite = null;

        for (const site of sites) {
            const distance = calculateDistance(site.latitude, site.longitude, latitude, longitude);
            if (distance <= site.radius) {
                matchedSite = site;
                break;
            }
        }

        if (matchedSite) {
            return NextResponse.json({ success: true, site: { id: matchedSite.id, name: matchedSite.name } });
        } else {
            return NextResponse.json({ success: false, message: "You are not within the geofence of any active site." });
        }

    } catch (error) {
        if (error instanceof AttendanceError) return NextResponse.json({ success: false, code: error.code, message: error.message }, { status: error.status });
        console.error("Verify location error:", error);
        return NextResponse.json({ success: false, message: "Server error" }, { status: 500 });
    }
}
