import { calculateDistance } from "./geolocation.js";
import { getISTAttendanceDayStart } from "./attendance-time.js";

export const ATTENDANCE_ROLE = ["SUPERVISOR", "PROJECT_MANAGER"];
export const GPS_ACCURACY_LIMIT = 300; // Existing action policy; do not change without approval.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN = { status: "CHECKED_IN", checkOutTime: null };

export class AttendanceError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = "AttendanceError";
        this.status = status;
        this.code = code;
    }
}

export function isAttendanceRole(user) {
    return Boolean(user && ATTENDANCE_ROLE.includes(user.role));
}

function requireUser(user) {
    if (!isAttendanceRole(user)) throw new AttendanceError(401, "UNAUTHORIZED", "Unauthorized");
}

function uuid(value, label) {
    if (typeof value !== "string" || !UUID.test(value)) {
        throw new AttendanceError(400, "INVALID_REQUEST", `Valid ${label} required`);
    }
    return value.toLowerCase();
}

export function validateAttendanceLocation(input, accuracyLimit = GPS_ACCURACY_LIMIT) {
    const { latitude, longitude, accuracy } = input ?? {};
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
        !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
        !Number.isFinite(accuracy) || accuracy < 0) {
        throw new AttendanceError(400, "INVALID_LOCATION", "Missing or invalid GPS location");
    }
    if (accuracy > accuracyLimit) {
        throw new AttendanceError(400, "GPS_ACCURACY", `GPS accuracy too low (${Math.round(accuracy)}m). Please move to an open area.`);
    }
    return { latitude, longitude, accuracy };
}

// The archived approved implementation allows both attendance roles to use all
// ACTIVE sites. The schema only has a single assignedSiteId, so restricting to
// it would break approved A->B checkout. Keep the existing policy until Sujal
// confirms the multi-site assignment mapping; use this predicate in every route.
export function activeAttendanceSiteWhere() {
    return { status: "ACTIVE" };
}

// Attendance must not depend on columns introduced by payment/voucher migrations.
export const attendanceSiteSelect = { id: true, name: true, latitude: true, longitude: true, radius: true };

async function verifySite(db, siteId, location) {
    const site = await db.site.findFirst({
        where: { id: siteId, ...activeAttendanceSiteWhere() }, select: attendanceSiteSelect,
    });
    if (!site) throw new AttendanceError(400, "INVALID_SITE", "Selected site is invalid or inactive.");
    if (!Number.isFinite(site.latitude) || Math.abs(site.latitude) > 90 ||
        !Number.isFinite(site.longitude) || Math.abs(site.longitude) > 180 ||
        !Number.isFinite(site.radius) || site.radius < 0) {
        throw new AttendanceError(400, "INVALID_SITE", "Selected site has invalid geofence configuration.");
    }
    const distance = calculateDistance(site.latitude, site.longitude, location.latitude, location.longitude);
    if (!Number.isFinite(distance) || distance > site.radius) {
        throw new AttendanceError(400, "OUTSIDE_GEOFENCE",
            `You are too far from the selected project location. Distance: ${Math.round(distance)}m, Allowed: ${site.radius}m`);
    }
    return site;
}

const uniqueViolation = (error) => error?.code === "P2002";
const conflict = (message) => new AttendanceError(409, "REQUEST_CONFLICT", message);
const result = (data, message, replayed = false) => ({ success: true, message, data, replayed });

async function existingCheckIn(db, userId, requestId, siteId) {
    const row = await db.attendance.findFirst({ where: { userId, checkInRequestId: requestId } });
    if (!row) return null;
    if (row.checkInSiteId !== siteId) throw conflict("This request ID was already used for another site. Refresh attendance.");
    return result(row, "Check-in already recorded.", true);
}

export async function checkInAttendance(db, user, input, now = new Date()) {
    requireUser(user);
    const requestId = uuid(input?.requestId, "request ID");
    const siteId = uuid(input?.siteId, "site ID");

    // Replay the original intent even if it has since been checked out. Do not
    // re-validate a new GPS reading for an attendance action already recorded.
    const replay = await existingCheckIn(db, user.id, requestId, siteId);
    if (replay) return replay;

    const location = validateAttendanceLocation(input);
    await verifySite(db, siteId, location);
    try {
        // The partial unique index is the authoritative guard. A read-before-
        // write check alone cannot prevent concurrent requests from both winning.
        const row = await db.attendance.create({
            data: {
                userId: user.id, siteId, checkInSiteId: siteId, checkInRequestId: requestId,
                checkInTime: now, checkInLatitude: location.latitude,
                checkInLongitude: location.longitude, checkInAccuracy: location.accuracy,
                status: "CHECKED_IN",
            },
        });
        return result(row, "Checked in successfully.");
    } catch (error) {
        if (!uniqueViolation(error)) throw error;
        const concurrentReplay = await existingCheckIn(db, user.id, requestId, siteId);
        if (concurrentReplay) return concurrentReplay;
        throw new AttendanceError(409, "ACTIVE_SESSION", "Already checked in. Please refresh and check out first.");
    }
}

async function existingCheckOut(db, userId, requestId, attendanceId, siteId) {
    const row = await db.attendance.findFirst({ where: { userId, checkOutRequestId: requestId } });
    if (!row) return null;
    if (row.id !== attendanceId || row.checkOutSiteId !== siteId) {
        throw conflict("This request ID was already used for another checkout. Refresh attendance.");
    }
    return result(row, "Checkout already recorded.", true);
}

export async function checkOutAttendance(db, user, input, now = new Date()) {
    requireUser(user);
    const requestId = uuid(input?.requestId, "request ID");
    const attendanceId = uuid(input?.attendanceId, "attendance session ID");
    const siteId = uuid(input?.checkoutSiteId, "checkout site ID");

    const replay = await existingCheckOut(db, user.id, requestId, attendanceId, siteId);
    if (replay) return replay;

    // Never resolve "latest session" on checkout: delayed requests must not
    // accidentally close a different, newer session.
    const current = await db.attendance.findFirst({ where: { id: attendanceId, userId: user.id } });
    if (!current) throw new AttendanceError(404, "SESSION_NOT_FOUND", "Attendance session not found.");
    if (current.status !== "CHECKED_IN" || current.checkOutTime !== null) {
        const finishedReplay = await existingCheckOut(db, user.id, requestId, attendanceId, siteId);
        if (finishedReplay) return finishedReplay;
        throw new AttendanceError(409, "SESSION_CLOSED", "This attendance session is already closed. Please refresh.");
    }
    const location = validateAttendanceLocation(input);
    await verifySite(db, siteId, location);
    if (now < new Date(current.checkInTime)) {
        throw new AttendanceError(409, "INVALID_TIME", "Checkout cannot precede check-in.");
    }

    try {
        const updated = await db.attendance.updateMany({
            where: { id: attendanceId, userId: user.id, ...OPEN },
            data: {
                checkOutRequestId: requestId, checkOutSiteId: siteId, checkOutTime: now,
                checkOutLatitude: location.latitude, checkOutLongitude: location.longitude,
                checkOutAccuracy: location.accuracy,
                durationMinutes: Math.floor((now - new Date(current.checkInTime)) / 60000),
                status: "CHECKED_OUT",
            },
        });
        if (updated.count === 1) {
            const row = await db.attendance.findFirst({ where: { id: attendanceId, userId: user.id } });
            return result(row, "Checked out successfully.");
        }
    } catch (error) {
        if (!uniqueViolation(error)) throw error;
    }

    // The cron or another manual request might have won. The same action may
    // replay successfully; a different request gets a conflict, not a second write.
    const concurrentReplay = await existingCheckOut(db, user.id, requestId, attendanceId, siteId);
    if (concurrentReplay) return concurrentReplay;
    const latest = await db.attendance.findFirst({ where: { id: attendanceId, userId: user.id } });
    if (latest?.status === "CHECKED_IN" && latest.checkOutTime === null) {
        throw conflict("Request ID was already used. Refresh attendance.");
    }
    throw new AttendanceError(409, "SESSION_CLOSED", "This attendance session is already closed. Please refresh.");
}

export async function autoCheckoutAttendance(db, now = new Date()) {
    const cutoff = getISTAttendanceDayStart(now);
    const expired = await db.attendance.findMany({
        where: { ...OPEN, checkInTime: { lt: cutoff } },
        select: { id: true, checkInTime: true },
    });
    let updatedCount = 0;
    for (const session of expired) {
        const updated = await db.attendance.updateMany({
            where: { id: session.id, ...OPEN, checkInTime: { lt: cutoff } },
            data: {
                status: "AUTO_CHECKOUT", checkOutTime: cutoff,
                durationMinutes: Math.floor((cutoff - new Date(session.checkInTime)) / 60000),
                checkOutRequestId: null, checkOutSiteId: null, checkOutLatitude: null,
                checkOutLongitude: null, checkOutAccuracy: null,
            },
        });
        updatedCount += updated.count;
    }
    return { updatedCount, cutoff };
}
