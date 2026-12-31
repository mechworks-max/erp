import { Capacitor } from "@capacitor/core";

export function attendanceReportQuery({ month, year, siteId, role, name, status }) {
    return new URLSearchParams({ month, year, siteId, role, name, status }).toString();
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
