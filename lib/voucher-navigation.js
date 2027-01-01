const allowedOrigins = new Set(["/superadmin/dashboard", "/superadmin/dashboard/approvals", "/superadmin/history"]);
export function safeVoucherReturn(value, fallback = "/superadmin/history") {
    if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u001f\u007f]/.test(value) || value.length > 4096) return fallback;
    try {
        const url = new URL(value, "https://erp.invalid");
        return url.origin === "https://erp.invalid" && allowedOrigins.has(url.pathname) ? url.pathname + url.search + url.hash : fallback;
    } catch { return fallback; }
}
export function voucherRequestHref(requestId, origin) {
    const returnTo = safeVoucherReturn(origin);
    return `/superadmin/vouchers?${new URLSearchParams({ requestId: String(requestId), returnTo })}`;
}
export function currentVoucherOrigin() {
    return typeof window === "undefined" ? "/superadmin/history" : window.location.pathname + window.location.search;
}
export function voucherReturnLabel(path) {
    if (path.startsWith("/superadmin/dashboard/approvals")) return "Back to Expense Approvals";
    if (path.startsWith("/superadmin/dashboard")) return "Back to Dashboard";
    return "Back to Payment History";
}
