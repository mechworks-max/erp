import test from "node:test";
import assert from "node:assert/strict";
import { saveAttendanceDownload, attendanceReportQuery, readAttendanceExportResponse } from "../lib/attendance-download.js";

function replaceGlobal(t, key, value) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous);
        else delete globalThis[key];
    });
}

test("export accepts an XLSX response and preserves binary bytes for the native saver", async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 3, 4, 0, 0xff]);
    const response = new Response(bytes, { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } });
    const blob = await readAttendanceExportResponse(response);
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
});

test("HTML 500/404 export failures never attempt JSON parsing or return a downloadable file", async () => {
    for (const status of [500, 404]) {
        const response = new Response('<!DOCTYPE html><html>Error</html>', { status, headers: { "Content-Type": "text/html" } });
        response.json = () => assert.fail("HTML must never be parsed as JSON");
        await assert.rejects(readAttendanceExportResponse(response), error => {
            assert.equal(error.status, status);
            assert.doesNotMatch(error.message, /Unexpected token|DOCTYPE/);
            return true;
        });
    }
});

test("export preserves JSON API errors and handles malformed JSON without leaking a parser error", async () => {
    await assert.rejects(readAttendanceExportResponse(Response.json({ error: "Invalid month" }, { status: 400 })), /Invalid month/);
    await assert.rejects(readAttendanceExportResponse(new Response('<!DOCTYPE html>', { status: 500, headers: { "Content-Type": "application/json" } })), /HTTP 500/);
});

test("expired sessions and followed login redirects request sign-in", async () => {
    await assert.rejects(readAttendanceExportResponse(new Response('', { status: 401 })), error => error.status === 401);
    const redirected = new Response('<html>Login</html>', { headers: { "Content-Type": "text/html" } });
    Object.defineProperties(redirected, { redirected: { value: true }, url: { value: "https://example.test/login" } });
    await assert.rejects(readAttendanceExportResponse(redirected), error => error.status === 401);
});

test("successful HTML responses and mislabeled non-XLSX bytes cannot be saved as Excel", async () => {
    await assert.rejects(readAttendanceExportResponse(new Response('<!DOCTYPE html>', { headers: { "Content-Type": "text/html" } })), /did not return an Excel file/);
    await assert.rejects(readAttendanceExportResponse(new Response('<!DOCTYPE html>', { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } })), /invalid Excel file/);
});

test("screen and export query preserves every filter, including special characters", () => {
    const filters = { month: 2, year: 2024, role: "PROJECT_MANAGER", siteId: "all", name: "A & B+", status: "AUTO_CHECKOUT" };
    const parsed = new URLSearchParams(attendanceReportQuery(filters));
    for (const [key, value] of Object.entries(filters)) assert.equal(parsed.get(key), String(value));
});

test("native adapter writes binary as base64 into cache then shares the resulting URI", async t => {
    replaceGlobal(t, "FileReader", class {
        readAsDataURL(blob) {
            blob.arrayBuffer().then(bytes => {
                this.result = `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;
                this.onload();
            });
        }
    });
    const calls = [];
    const filename = "MECHWORKS_Attendance_2026_12.xlsx";
    const native = {
        platform: { isNativePlatform: () => true, isPluginAvailable: () => true },
        loadPlugins: async () => [
            { Directory: { Cache: "CACHE" }, Filesystem: { writeFile: async data => { calls.push(data); return { uri: "file:///cache/report.xlsx" }; } } },
            { Share: { share: async data => calls.push(data) } },
        ],
    };
    await saveAttendanceDownload(new Blob([new Uint8Array([0x50, 0x4b, 0, 0xff])]), filename, native);
    assert.deepEqual(calls[0], { path: filename, directory: "CACHE", data: "UEsA/w==" });
    assert.deepEqual(calls[1].files, ["file:///cache/report.xlsx"]);
});

test("older APK without plugins fails clearly before writing or sharing", async () => {
    await assert.rejects(saveAttendanceDownload(new Blob(), "report.xlsx", {
        platform: { isNativePlatform: () => true, isPluginAvailable: () => false },
        loadPlugins: () => assert.fail("must not load missing plugins"),
    }), /update the Android app/);
});

test("browser adapter creates a download anchor and revokes its Blob URL after use", async t => {
    const blob = new Blob(["workbook"]);
    const anchor = { click() { this.clicked = true; }, remove() { this.removed = true; } };
    replaceGlobal(t, "document", { createElement: tag => { assert.equal(tag, "a"); return anchor; }, body: { appendChild: el => assert.equal(el, anchor) } });
    t.mock.method(URL, "createObjectURL", value => { assert.equal(value, blob); return "blob:report"; });
    let revoked;
    t.mock.method(URL, "revokeObjectURL", value => { revoked = value; });
    let cleanup;
    t.mock.method(globalThis, "setTimeout", (callback, delay) => { assert.equal(delay, 60000); cleanup = callback; });
    await saveAttendanceDownload(blob, "report.xlsx", { platform: { isNativePlatform: () => false } });
    assert.equal(anchor.href, "blob:report");
    assert.equal(anchor.download, "report.xlsx");
    assert.ok(anchor.clicked && anchor.removed);
    assert.equal(revoked, undefined);
    cleanup();
    assert.equal(revoked, "blob:report");
});
