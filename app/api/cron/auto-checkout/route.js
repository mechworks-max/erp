import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { autoCheckoutAttendance } from "@/lib/attendance";

export const dynamic = "force-dynamic";

export async function GET(req) {
    try {
        // Missing configuration must not expose an unauthenticated mutation API.
        if (!process.env.CRON_SECRET) {
            return NextResponse.json({ success: false, message: "Cron is not configured" }, { status: 503 });
        }
        if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
            return NextResponse.json({ success: false, message: "Unauthorized" }, { status: 401 });
        }
        const { updatedCount, cutoff } = await autoCheckoutAttendance(prisma);
        return NextResponse.json({
            success: true, message: `Auto-checkout applied to ${updatedCount} session(s).`,
            updatedCount, cutoff: cutoff.toISOString(),
        });
    } catch (error) {
        console.error("Auto-checkout cron error:", error?.code ?? error?.name ?? "Unknown error");
        return NextResponse.json({ success: false, message: "Server error" }, { status: 500 });
    }
}
