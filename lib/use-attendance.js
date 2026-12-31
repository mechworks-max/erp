"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Geolocation } from "@capacitor/geolocation";
import { toast } from "react-hot-toast";
import { getPendingAction, rememberPendingAction, clearPendingAction } from "./attendance-client";

const gpsOptions = { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 };
const RECOVERY_TOAST_ID = "attendance-recovery";

async function requestLocation() {
    if (Capacitor.isNativePlatform()) {
        let permissions = await Geolocation.checkPermissions();
        if (permissions.location !== "granted" && permissions.coarseLocation !== "granted") {
            permissions = await Geolocation.requestPermissions({ permissions: ["location"] });
        }
        if (permissions.location !== "granted" && permissions.coarseLocation !== "granted") {
            throw new Error("Location permission denied. Enable location permission and try again.");
        }
        const position = await Geolocation.getCurrentPosition(gpsOptions);
        const { latitude, longitude, accuracy } = position.coords;
        return { latitude, longitude, accuracy };
    }
    if (!navigator.geolocation) throw new Error("Geolocation is not supported by your browser");
    return new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
            ({ coords: { latitude, longitude, accuracy } }) => resolve({ latitude, longitude, accuracy }),
            (error) => reject(new Error(error.message || "Location unavailable. Enable GPS and try again.")),
            gpsOptions,
        );
    });
}

async function request(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
        const res = await fetch(url, { ...options, signal: controller.signal, cache: "no-store" });
        return { res, data: await res.json() };
    } finally {
        clearTimeout(timer);
    }
}

export function useAttendance() {
    const [status, setStatus] = useState(null);
    const [loading, setLoading] = useState(true);
    const [sites, setSites] = useState([]);
    const [selectedSiteId, setSelectedSiteId] = useState("");
    const [locationError, setLocationError] = useState(null);
    const [gpsStatus, setGpsStatus] = useState("Idle");
    const [pendingAction, setPendingAction] = useState(null);
    const busy = useRef(false);
    const errorTimer = useRef(null);

    const refresh = useCallback(async (recovering = false) => {
        try {
            const first = await request("/api/attendance/status");
            if (!first.res.ok) throw new Error(first.data.error || "Failed to load attendance status");
            let snapshot = first.data;
            let pending = getPendingAction(window.localStorage, snapshot.userId);
            if (pending) {
                const query = new URLSearchParams({ requestId: pending.requestId, requestAction: pending.action });
                const reconciled = await request(`/api/attendance/status?${query}`);
                if (!reconciled.res.ok || reconciled.data.userId !== snapshot.userId) {
                    throw new Error("Could not verify pending attendance. Reconnect and retry.");
                }
                snapshot = reconciled.data;
                if (snapshot.requestRecorded) {
                    clearPendingAction(window.localStorage, snapshot.userId, pending.requestId);
                    pending = null;
                    toast.success("Previous attendance action verified.", { id: RECOVERY_TOAST_ID });
                } else {
                    toast.error("Previous attendance action not yet verified. Retry the same action.", { id: RECOVERY_TOAST_ID });
                }
            } else if (recovering) {
                toast.success("Attendance status refreshed.", { id: RECOVERY_TOAST_ID });
            }
            const list = await request("/api/attendance/sites");
            if (!list.res.ok || !Array.isArray(list.data)) throw new Error("Failed to load sites");
            setStatus(snapshot);
            setSites(list.data);
            setPendingAction(pending);
            setSelectedSiteId((old) => pending?.siteId ?? (list.data.some(site => site.id === old) ? old : list.data[0]?.id ?? ""));
            return true;
        } catch (error) {
            // Never let stale status start a fresh action after a failed refresh.
            setStatus(null);
            toast.error(error.message || "Could not refresh attendance. Reconnect and try again.");
            return false;
        }
    }, []);

    useEffect(() => {
        const reload = async () => {
            if (busy.current) return;
            busy.current = true;
            setLoading(true);
            try { await refresh(); }
            finally { busy.current = false; setLoading(false); }
        };
        reload();
        window.addEventListener("focus", reload);
        window.addEventListener("online", reload);
        return () => {
            window.removeEventListener("focus", reload);
            window.removeEventListener("online", reload);
            clearTimeout(errorTimer.current);
        };
    }, [refresh]);

    const handleAction = async (actionType) => {
        if (busy.current) return;
        if (!status) {
            // Recovery after an interrupted refresh; never guess a session.
            busy.current = true;
            setLoading(true);
            try { await refresh(); }
            finally { busy.current = false; setLoading(false); }
            return;
        }
        // Ref is synchronous: React state alone cannot guard rapid taps.
        busy.current = true;
        setLoading(true);
        let submitted = false;
        try {
            let action = getPendingAction(window.localStorage, status.userId);
            if (!action) {
                if (!selectedSiteId) throw new Error("Please select the site you are currently at.");
                if (actionType === "check-out" && !status.activeSessionId) throw new Error("No active attendance session. Refresh and try again.");
                action = {
                    action: actionType,
                    requestId: crypto.randomUUID(),
                    siteId: selectedSiteId,
                    attendanceId: actionType === "check-out" ? status.activeSessionId : null,
                };
            }
            // A pending request always keeps its original action, site, and
            // target row; a replay must never become a new attendance action.
            setGpsStatus("Fetching location...");
            let location;
            try {
                location = await requestLocation();
                setGpsStatus(`Accuracy: ${Math.round(location.accuracy)}m`);
            } catch (error) {
                setGpsStatus("Location unavailable");
                throw error;
            }
            rememberPendingAction(window.localStorage, status.userId, action);
            setPendingAction(action);
            setSelectedSiteId(action.siteId);
            const payload = {
                ...location, requestId: action.requestId,
                ...(action.action === "check-in"
                    ? { siteId: action.siteId }
                    : { checkoutSiteId: action.siteId, attendanceId: action.attendanceId }),
            };
            submitted = true;
            const { res, data } = await request(`/api/attendance/${action.action}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            if (res.ok && data.success) {
                clearPendingAction(window.localStorage, status.userId, action.requestId);
                setPendingAction(null);
                setLocationError(null);
                toast.success(data.message, { id: RECOVERY_TOAST_ID });
                await refresh();
            } else {
                // A definitive client/validation conflict ends this intent.
                // Auth, timeout, rate-limit and server errors remain ambiguous.
                if ([400, 403, 404, 409, 422].includes(res.status)) {
                    clearPendingAction(window.localStorage, status.userId, action.requestId);
                    setPendingAction(null);
                }
                const msg = data.message || "Attendance could not be verified.";
                const distanceMatch = msg.match(/Distance:\s*(\d+)m.*Allowed:\s*(\d+)m/);
                if (distanceMatch) {
                    setLocationError({ distance: Number(distanceMatch[1]), allowed: Number(distanceMatch[2]), message: msg });
                    clearTimeout(errorTimer.current);
                    errorTimer.current = setTimeout(() => setLocationError(null), 8000);
                } else {
                    toast.error(msg);
                }
                // A conflict may mean another tab or cron closed the session.
                if (res.status === 409 || res.status >= 500) await refresh();
            }
        } catch (error) {
            if (submitted) {
                toast.loading("Attendance response interrupted. Checking saved attendance...", { id: RECOVERY_TOAST_ID });
                if (!(await refresh(true))) {
                    toast.error("Reconnect and retry the same attendance action; duplicate records are prevented.", { id: RECOVERY_TOAST_ID });
                }
            } else {
                toast.error(error.message || "Location unavailable or attendance could not be prepared.", { id: RECOVERY_TOAST_ID });
            }
        } finally {
            busy.current = false;
            setLoading(false);
        }
    };

    return { status, loading, sites, selectedSiteId, setSelectedSiteId, locationError, setLocationError, gpsStatus, pendingAction, handleAction };
}
