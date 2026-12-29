import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
    SESSION_COOKIE_NAME,
    getClearCookieOptions,
    revokeSessionByToken,
} from "@/lib/auth";

export async function POST() {
    const cookieStore = await cookies();
    const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;

    try {
        if (rawToken) {
            await revokeSessionByToken(rawToken, "LOGOUT");
        }
    } catch (error) {
        console.error("Logout revocation error:", error?.message || "Unknown error");
    }

    const response = NextResponse.json({ message: "Logged out" });
    response.cookies.set(SESSION_COOKIE_NAME, "", getClearCookieOptions());
    return response;
}
