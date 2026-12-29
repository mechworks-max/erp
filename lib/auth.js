import crypto from "crypto";
import { cookies } from "next/headers";
import { prisma } from "@/lib/db";

export const SESSION_COOKIE_NAME = "token";

// 400 days: maximum persistent cookie lifetime allowed by modern browsers (rolled on verify)
export const SESSION_COOKIE_MAX_AGE = 60 * 60 * 24 * 400;

// Rotate opaque session credential every 24 hours of active use
export const ROTATION_INTERVAL_MS = 24 * 60 * 60 * 1000;

// 60-second grace window for concurrent requests using the just-rotated credential
export const ROTATION_GRACE_MS = 60 * 1000;

export function generateOpaqueToken() {
    return crypto.randomBytes(32).toString("base64url");
}

export function hashToken(rawToken) {
    return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function getSessionCookieOptions(maxAge = SESSION_COOKIE_MAX_AGE) {
    return {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge,
    };
}

export function getClearCookieOptions() {
    return getSessionCookieOptions(0);
}

/**
 * Create a new database-backed opaque session for a user.
 * Stores only the SHA-256 hash of the token in the database.
 */
export async function createSession(userId, req) {
    const rawToken = generateOpaqueToken();
    const tokenHash = hashToken(rawToken);
    const userAgent = req?.headers?.get("user-agent")?.slice(0, 255) || null;
    const deviceId = req?.headers?.get("x-device-id")?.slice(0, 128) || null;

    const session = await prisma.session.create({
        data: {
            userId,
            tokenHash,
            userAgent,
            deviceId,
            status: "ACTIVE",
        },
    });

    return { session, rawToken };
}

/**
 * Validate an opaque session token against the database.
 * Distinguishes:
 * - "missing" / "invalid" / "revoked" (caller should return 401 & clear cookie)
 * - "valid" (caller gets user + optional rotated newToken)
 * Database/network errors are thrown so callers can return 500/503 WITHOUT deleting the cookie.
 */
export async function validateSession(rawToken, { rotate = false } = {}) {
    if (!rawToken || typeof rawToken !== "string") {
        return { status: "missing" };
    }

    const tokenHash = hashToken(rawToken);
    const now = new Date();

    const session = await prisma.session.findUnique({
        where: { tokenHash },
        include: {
            user: {
                select: {
                    id: true,
                    phone: true,
                    role: true,
                    name: true,
                },
            },
        },
    });

    if (!session) {
        // Check if this is a previously rotated token (concurrent tab vs. replay attack)
        const prevSession = await prisma.session.findFirst({
            where: { previousTokenHash: tokenHash },
            include: {
                user: {
                    select: {
                        id: true,
                        phone: true,
                        role: true,
                        name: true,
                    },
                },
            },
        });

        if (!prevSession) {
            return { status: "invalid" };
        }

        if (prevSession.status !== "ACTIVE" || !prevSession.user) {
            return { status: "revoked", reason: prevSession.revocationReason || "REVOKED" };
        }

        if (prevSession.previousTokenValidUntil && prevSession.previousTokenValidUntil > now) {
            // Concurrent request within grace window — allow safely without revoking
            return { status: "valid", session: prevSession, user: prevSession.user, newToken: null };
        }

        // Reuse of a rotated credential outside the grace window — revoke as replay
        await prisma.session.update({
            where: { id: prevSession.id },
            data: {
                status: "REVOKED",
                revokedAt: now,
                revocationReason: "TOKEN_REPLAY",
            },
        });

        return { status: "revoked", reason: "TOKEN_REPLAY" };
    }

    if (session.status !== "ACTIVE" || !session.user) {
        return { status: "revoked", reason: session.revocationReason || "REVOKED" };
    }

    let newToken = null;
    const elapsedSinceRotation = now.getTime() - new Date(session.lastRotatedAt).getTime();

    if (rotate && elapsedSinceRotation >= ROTATION_INTERVAL_MS) {
        const candidateToken = generateOpaqueToken();
        const candidateHash = hashToken(candidateToken);
        const graceUntil = new Date(now.getTime() + ROTATION_GRACE_MS);

        // Atomic compare-and-swap so concurrent tabs cannot corrupt each other
        const updated = await prisma.session.updateMany({
            where: {
                id: session.id,
                tokenHash,
                status: "ACTIVE",
            },
            data: {
                tokenHash: candidateHash,
                previousTokenHash: tokenHash,
                previousTokenValidUntil: graceUntil,
                lastRotatedAt: now,
                lastActivityAt: now,
            },
        });

        if (updated.count === 1) {
            newToken = candidateToken;
        }
    } else if (rotate) {
        // Best-effort lastActivityAt update
        await prisma.session.updateMany({
            where: { id: session.id, status: "ACTIVE" },
            data: { lastActivityAt: now },
        });
    }

    return { status: "valid", session, user: session.user, newToken };
}

/**
 * Revoke a session by its raw opaque token.
 */
export async function revokeSessionByToken(rawToken, reason = "LOGOUT") {
    if (!rawToken || typeof rawToken !== "string") return false;
    const tokenHash = hashToken(rawToken);
    const now = new Date();

    const result = await prisma.session.updateMany({
        where: {
            OR: [{ tokenHash }, { previousTokenHash: tokenHash }],
            status: "ACTIVE",
        },
        data: {
            status: "REVOKED",
            revokedAt: now,
            revocationReason: reason,
        },
    });

    return result.count > 0;
}

/**
 * Server-side helper used by protected API routes.
 * Validates session status and live user role against PostgreSQL.
 */
export async function getUser() {
    const cookieStore = await cookies();
    const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (!rawToken) return null;

    // Do NOT catch database/network/Prisma errors here: let them propagate so callers
    // return 5xx instead of misclassifying temporary failures as 401 Unauthorized.
    const result = await validateSession(rawToken, { rotate: false });
    if (result.status !== "valid") return null;

    return {
        id: result.user.id,
        phone: result.user.phone,
        role: result.user.role,
        name: result.user.name,
        sessionId: result.session.id,
    };
}

export function hasRole(user, roles) {
    if (!user) return false;
    if (typeof roles === "string") return user.role === roles;
    return roles.includes(user.role);
}
