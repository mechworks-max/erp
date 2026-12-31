// Persist intent, NOT location, so an uncertain request can safely be retried
// after reconnect/reload. Each retry obtains a fresh GPS reading if still needed.
const storageKey = (userId) => `erp102:attendance:pending:${userId}`;

export function getPendingAction(storage, userId) {
    if (userId == null) return null;
    try {
        const value = JSON.parse(storage.getItem(storageKey(userId)) ?? "null");
        if (!value || !["check-in", "check-out"].includes(value.action) ||
            typeof value.requestId !== "string" || typeof value.siteId !== "string" ||
            (value.action === "check-out" && typeof value.attendanceId !== "string")) return null;
        return value;
    } catch {
        return null;
    }
}

export function rememberPendingAction(storage, userId, action) {
    if (userId == null) throw new Error("Attendance status unavailable. Refresh and retry.");
    const { action: type, requestId, siteId, attendanceId } = action;
    storage.setItem(storageKey(userId), JSON.stringify({ action: type, requestId, siteId, attendanceId: attendanceId ?? null }));
}

export function clearPendingAction(storage, userId, requestId) {
    if (getPendingAction(storage, userId)?.requestId === requestId) storage.removeItem(storageKey(userId));
}
