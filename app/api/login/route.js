import { prisma } from "@/lib/db";
import { loginSchema } from "@/lib/validators/loginSchema";
import {
    createSession,
    SESSION_COOKIE_NAME,
    getSessionCookieOptions,
} from "@/lib/auth";
import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(req) {
    try {
        const body = await req.json();

        // Zod validation
        const result = loginSchema.safeParse(body);
        if (!result.success) {
            return NextResponse.json(
                { error: result.error.issues[0].message },
                { status: 400 }
            );
        }

        const { phone, dob } = result.data;

        // Look up user by phone using Prisma Client
        const user = await prisma.user.findUnique({
            where: {
                phone: phone,
            },
        });

        if (!user) {
            return NextResponse.json(
                { error: "Invalid phone number or date of birth" },
                { status: 401 }
            );
        }

        // Compare DOB against bcrypt hash stored in DB
        const passwordMatch = await bcrypt.compare(dob, user.dob);
        if (!passwordMatch) {
            return NextResponse.json(
                { error: "Invalid phone number or date of birth" },
                { status: 401 }
            );
        }

        // Create revocable DB-backed opaque session (stores SHA-256 hash only)
        const { rawToken } = await createSession(user.id, req);

        // Build response with HttpOnly persistent cookie
        const response = NextResponse.json({
            message: "Login successful",
            role: user.role,
            name: user.name,
        });

        response.cookies.set(
            SESSION_COOKIE_NAME,
            rawToken,
            getSessionCookieOptions()
        );

        return response;
    } catch (error) {
        console.error("Login error:", error?.message || "Unknown error");
        return NextResponse.json({ error: "Server error" }, { status: 500 });
    }
}
