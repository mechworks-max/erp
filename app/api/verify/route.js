import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
    SESSION_COOKIE_NAME,
    getSessionCookieOptions,
    getClearCookieOptions,
    validateSession,
} from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET() {
    const cookieStore = await cookies();
    const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;

    if (!rawToken) {
        return NextResponse.json({ authenticated: false }, { status: 401 });
    }

    try {
        const result = await validateSession(rawToken, { rotate: true });

        if (result.status !== "valid") {
            // Only clear the cookie when the session is definitively invalid or revoked
            const response = NextResponse.json(
                { authenticated: false, reason: result.status },
                { status: 401 }
            );
            response.cookies.set(SESSION_COOKIE_NAME, "", getClearCookieOptions());
            return response;
        }

        const response = NextResponse.json({
            authenticated: true,
            role: result.user.role,
            name: result.user.name,
        });

        // Set rotated credential if rotated, or roll persistent cookie expiry
        response.cookies.set(
            SESSION_COOKIE_NAME,
            result.newToken || rawToken,
            getSessionCookieOptions()
        );

        return response;
    } catch (error) {
        // Temporary server or database failure: do NOT clear the cookie!
        console.error("Verify session error:", error?.message || "Unknown error");
        return NextResponse.json(
            { authenticated: null, error: "Temporary verification failure" },
            { status: 503 }
        );
    }
}
