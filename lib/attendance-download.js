import { Capacitor } from "@capacitor/core";

export function attendanceReportQuery({ month, year, siteId, role, name, status }) {
    return new URLSearchParams({ month, year, siteId, role, name, status }).toString();
}

export async function readAttendanceExportResponse(response) {
    const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const loginRedirect = response.redirected && new URL(response.url).pathname === "/login";
    const fail = (message, status = response.status) => {
        const error = new Error(message);
        error.status = status;
        throw error;
    };
    if (response.status === 401 || loginRedirect) fail("Please sign in again to export attendance.", 401);
    if (!response.ok) {
        let message;
        if (contentType === "application/json" || contentType.endsWith("+json")) {
            try {
                const body = await response.json();
                if (typeof body.error === "string") message = body.error;
            } catch { /* Hosting error pages can have incorrect JSON headers. */ }
        }
        fail(message || (response.status === 404
            ? "Attendance export is not available in this server version. Please contact support."
            : `Attendance export failed on the server (HTTP ${response.status}). Please try again or contact support.`));
    }
    if (!["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/octet-stream"].includes(contentType)) {
        fail("The server did not return an Excel file. Please sign in again or contact support.");
    }
    const blob = await response.blob();
    const signature = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    if (signature.length !== 4 || signature[0] !== 0x50 || signature[1] !== 0x4b || signature[2] !== 3 || signature[3] !== 4) {
        fail("The server returned an invalid Excel file. Please try again or contact support.");
    }
    return blob;
}

function blobBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("Could not read export file"));
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.readAsDataURL(blob);
    });
}

// Fetch in the WebView to reuse the authenticated HttpOnly session cookie.
// Native networking/downloader plugins would otherwise need a copied credential.
export async function saveAttendanceDownload(blob, filename, native = {
    platform: Capacitor,
    loadPlugins: () => Promise.all([import("@capacitor/filesystem"), import("@capacitor/share")]),
}) {
    if (native.platform.isNativePlatform()) {
        if (!native.platform.isPluginAvailable("Filesystem") || !native.platform.isPluginAvailable("Share")) {
            throw new Error("Please update the Android app to download attendance exports.");
        }
        const [{ Filesystem, Directory }, { Share }] = await native.loadPlugins();
        const { uri } = await Filesystem.writeFile({ path: filename, directory: Directory.Cache, data: await blobBase64(blob) });
        await Share.share({ title: filename, files: [uri], dialogTitle: "Save or share attendance workbook" });
        return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}
