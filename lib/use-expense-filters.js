"use client";

import { useSyncExternalStore } from "react";

const statuses = ["ALL", "PENDING_PM", "PENDING_ADMIN", "APPROVED", "PAID", "REJECTED"];
const changeEvent = "expense-filters-change";
const snapshot = () => window.location.search;
const serverSnapshot = () => "";
function subscribe(callback) {
    window.addEventListener("popstate", callback);
    window.addEventListener(changeEvent, callback);
    return () => {
        window.removeEventListener("popstate", callback);
        window.removeEventListener(changeEvent, callback);
    };
}

// Keep view state in the URL so data refreshes and browser reloads agree.
// This changes no API query names or filtering rules.
export default function useExpenseFilters(defaultStatus, allowedStatuses = statuses) {
    const search = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
    const params = new URLSearchParams(search);
    const project = params.get("expenseProject");
    const status = params.get("expenseStatus");
    const selectedProjectId = project && /^[1-9]\d*$/.test(project) && Number.isSafeInteger(Number(project)) ? Number(project) : null;
    const statusFilter = allowedStatuses.includes(status) ? status : defaultStatus;
    const update = (key, value, defaultValue) => {
        const url = new URL(window.location.href);
        if (value === null || value === defaultValue) url.searchParams.delete(key);
        else url.searchParams.set(key, String(value));
        window.history.replaceState(window.history.state, "", url);
        window.dispatchEvent(new Event(changeEvent));
    };
    return {
        selectedProjectId, statusFilter,
        setSelectedProjectId: value => update("expenseProject", value, null),
        setStatusFilter: value => update("expenseStatus", value, defaultStatus)
    };
}
