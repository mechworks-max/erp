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
    const updateFilters = changes => {
        const url = new URL(window.location.href);
        if (Object.hasOwn(changes, "selectedProjectId")) {
            if (changes.selectedProjectId === null) url.searchParams.delete("expenseProject");
            else url.searchParams.set("expenseProject", String(changes.selectedProjectId));
        }
        if (Object.hasOwn(changes, "statusFilter")) {
            if (changes.statusFilter === defaultStatus) url.searchParams.delete("expenseStatus");
            else url.searchParams.set("expenseStatus", changes.statusFilter);
        }
        window.history.replaceState(window.history.state, "", url);
        window.dispatchEvent(new Event(changeEvent));
    };
    return {
        selectedProjectId, statusFilter,
        setSelectedProjectId: value => updateFilters({ selectedProjectId: value }),
        setStatusFilter: value => updateFilters({ statusFilter: value }),
        setFilters: updateFilters,
    };
}
