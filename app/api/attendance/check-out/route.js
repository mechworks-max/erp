import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { checkOutAttendance, AttendanceError, isAttendanceRole } from "@/lib/attendance";

export const dynamic = "force-dynamic";

export async function POST(req) {
    try {
        const user = await getUser();
        if (!isAttendanceRole(user)) return NextResponse.json({ success: false, code: "UNAUTHORIZED", message: "Unauthorized" }, { status: 401 });
        let body;
        try { body = await req.json(); } catch {
            return NextResponse.json({ success: false, code: "INVALID_REQUEST", message: "Invalid request body" }, { status: 400 });
        }
        return NextResponse.json(await checkOutAttendance(prisma, user, body));
    } catch (error) {
        if (error instanceof AttendanceError) {
            return NextResponse.json({ success: false, code: error.code, message: error.message }, { status: error.status });
        }
        console.error("Check-out error:", error?.code ?? error?.name ?? "Unknown error");
        return NextResponse.json({ success: false, message: "Server error" }, { status: 500 });
    }
}
