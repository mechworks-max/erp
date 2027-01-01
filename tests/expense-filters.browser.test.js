// Start the app locally, set ERP105_BASE_URL, then npm run test:expenses:browser.
// API requests are intercepted with synthetic fixtures; no database is contacted.
import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = process.env.ERP105_BASE_URL || "http://127.0.0.1:3105";
const baseline = process.env.ERP105_BASELINE_URL;
for (const value of [base, baseline].filter(Boolean)) {
    if (!["localhost", "127.0.0.1"].includes(new URL(value).hostname)) throw new Error("Use a loopback test server");
}
const evidence = process.env.ERP105_EVIDENCE_DIR || "docs/evidence/erp105";
let browser;
before(async () => {
    browser = await chromium.launch(process.env.ERP_CHROMIUM_EXECUTABLE
        ? { executablePath: process.env.ERP_CHROMIUM_EXECUTABLE }
        : process.platform === "win32" ? { channel: "msedge" } : {});
    await mkdir(evidence, { recursive: true });
});
after(async () => { await browser?.close(); });

const projects = [{ id: 1, name: "Synthetic Alpha Site with a long project name" }, { id: 2, name: "Synthetic Beta" }];
const statuses = ["PENDING_PM", "PENDING_ADMIN", "APPROVED", "PAID", "REJECTED"];
function fixtures() {
    return projects.flatMap(p => statuses.filter(s => !(p.id === 2 && s === "REJECTED")).map((status, i) => ({
        id: p.id * 100 + i, project_id: p.id, project: p, status, total_amount: "40.00",
        supervisor: { name: `Synthetic user ${p.id}` }, pm: { name: "Synthetic manager" },
        created_at: `2026-12-${String(20 + i).padStart(2, "0")}T12:00:00.000Z`,
        materials: [{ id: p.id * 100 + i, name: `Synthetic item ${status}`, quantity: 1, unit_price: "40.00" }]
    }))).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

async function pageFor(url, path) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultNavigationTimeout(90000);
    await page.addInitScript(() => localStorage.setItem("permissionsPromptShown", "true"));
    let rows = fixtures();
    const queries = [], actions = [];
    await page.route("**/api/**", async route => {
        const request = route.request(), u = new URL(request.url());
        let data = [];
        if (u.pathname === "/api/projects") data = projects;
        else if (u.pathname === "/api/payment-vouchers/context") data = {sites:[{id:'00000000-0000-4000-8000-00000000000a',name:'Synthetic Site',permanent_code:'SITE-A'}],requests:[{id:102,amount:'40.00',project:'Synthetic',expenseHeads:['Labour'],recipients:[{id:1,name:'Synthetic Worker'}]}]};
        else if (u.pathname === "/api/payment-requests") {
            queries.push(u.searchParams.toString());
            data = rows.filter(r => (!u.searchParams.get("project") || String(r.project_id) === u.searchParams.get("project"))
                && (!u.searchParams.get("status") || u.searchParams.get("status") === "ALL" || r.status === u.searchParams.get("status")));
            if (!path.includes("history")) data = data.map(r => ({ ...r, isClubbed: true, clubKey: `group-${r.id}`, requestIds: [r.id],
                subRequests: [r], approvableRequestIds: ["PENDING_PM", "PENDING_ADMIN"].includes(r.status) ? [r.id] : [],
                directApprovableRequestIds: r.status === "PENDING_PM" ? [r.id] : [], payableRequestIds: r.status === "APPROVED" ? [r.id] : [] }));
        } else if (u.pathname.endsWith("/group-details")) data = rows.filter(r => u.searchParams.get("ids").split(",").includes(String(r.id)));
        else if (request.method() === "PATCH") {
            actions.push(u.pathname);
            const parts = u.pathname.split("/");
            const ids = parts.at(-2).split(",").map(Number);
            const action = parts.at(-1);
            rows = rows.map(r => ids.includes(r.id) ? { ...r, status: action === "mark-paid" ? "PAID" : action === "reject" ? "REJECTED" : path.startsWith("/manager") ? "PENDING_ADMIN" : "APPROVED" } : r);
            data = { success: true, bypassedIds: [] };
        }
        await route.fulfill({ json: data });
    });
    await page.goto(url + path, { waitUntil: "domcontentloaded" });
    await page.locator("select").first().waitFor();
    await page.waitForFunction(() => document.querySelector("select")?.options.length > 1 && !document.querySelector("select")?.disabled);
    return { page, queries, actions };
}

async function select(page, index, value) {
    await page.locator("select").nth(index).selectOption(value);
    await page.waitForFunction(() => !document.querySelector("select")?.disabled);
    // Wait for the fixture fetch and React commit, including history's loader timer.
    await page.waitForTimeout(100);
}
async function records(page, path) {
    if (path.includes("history")) return page.locator("tbody tr").allTextContents();
    const values = await page.getByRole("button", { name: /^Expand/ }).evaluateAll(buttons => buttons.map(b => b.closest(".glass-card").innerText));
    return values.length ? values : [await page.locator("main").innerText().then(s => s.includes("No payment requests found") ? "EMPTY" : "UNEXPECTED")];
}

const screens = [
    { name: "manager-approvals", path: "/manager/dashboard/approvals", defaultStatus: "PENDING_PM", status: true },
    { name: "admin-approvals", path: "/superadmin/dashboard/approvals", defaultStatus: "PENDING_ADMIN", status: true },
    { name: "expense-management", path: "/manager/dashboard/requests", defaultStatus: "ALL", status: false },
    { name: "payment-history", path: "/superadmin/history", defaultStatus: "ALL", status: true }
];

for (const screen of screens) {
    test(`${screen.name}: desktop/mobile layout, combinations, empty results, reset and baseline`, { timeout: 120000 }, async () => {
        const { page, queries } = await pageFor(base, screen.path);
        try {
            const snapshots = [];
            const combinations = screen.status ? [["", "ALL"], ["1", "ALL"], ["", "PAID"], ["1", "PAID"], ["2", "REJECTED"]] : [[""], ["1"], ["2"]];
            for (const [project, status] of combinations) {
                await select(page, 0, project);
                if (status) await select(page, 1, status);
                snapshots.push({ project, status, records: await records(page, screen.path) });
            }
            if (screen.status) assert.ok(snapshots.at(-1).records.join(" ").match(/EMPTY|No payment requests found/));
            await page.reload({ waitUntil: "domcontentloaded" });
            await page.waitForFunction(() => document.querySelector("select")?.value === "2" && !document.querySelector("select")?.disabled);
            assert.equal(await page.locator("select").first().inputValue(), "2", "project survives browser reload");
            if (screen.status) assert.equal(await page.locator("select").nth(1).inputValue(), "REJECTED", "status survives browser reload");
            await page.getByRole("button", { name: "Reset Filters", exact: true }).click();
            assert.equal(await page.locator("select").first().inputValue(), "");
            if (screen.status) assert.equal(await page.locator("select").nth(1).inputValue(), screen.defaultStatus);
            assert.equal(new URL(page.url()).searchParams.has("expenseProject"), false);
            assert.equal(new URL(page.url()).searchParams.has("expenseStatus"), false);
            for (const width of [1440, 768, 390, 320]) {
                await page.setViewportSize({ width, height: 1000 });
                const geometry = await page.locator(".expense-filters").evaluate(element => {
                    const controls = [...element.querySelectorAll("[data-filter-primary] select,[data-filter-actions] button")].filter(e => e.getClientRects().length).map(e => {
                        const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
                    });
                    return { controls, right: element.getBoundingClientRect().right, viewport: innerWidth, scroll: element.scrollWidth, width: element.clientWidth };
                });
                assert.ok(geometry.scroll <= geometry.width + 1, `${width}: filter overflow`);
                for (const r of geometry.controls) assert.ok(r.left >= 0 && r.right <= width + 1, `${width}: clipped control`);
                if (width === 1440) assert.ok(geometry.controls.every(r => Math.abs(r.bottom - geometry.controls[0].bottom) <= 1), "desktop bottom alignment");
                if (width <= 390) assert.ok(geometry.controls.every((r,i,a)=>a.every((s,j)=>i===j || r.right<=s.left || s.right<=r.left || r.bottom<=s.top || s.bottom<=r.top)), "mobile controls do not overlap");
                if ([1440, 390].includes(width)) await page.screenshot({ path: `${evidence}/${screen.name}-${width}.png`, fullPage: true });
            }
            if (baseline) {
                const before = await pageFor(baseline, screen.path);
                try {
                    const originals = [];
                    for (const [project, status] of combinations) {
                        await select(before.page, 0, project);
                        if (status) await select(before.page, 1, status);
                        originals.push({ project, status, records: await records(before.page, screen.path) });
                    }
                    assert.deepEqual(snapshots, originals, "matching records and order must match Development");
                    await before.page.screenshot({ path: `${evidence}/${screen.name}-baseline.png`, fullPage: true });
                } finally { await before.page.close(); }
            }
            await writeFile(`${evidence}/${screen.name}-records.json`, JSON.stringify({ baselineCompared: Boolean(baseline), snapshots, queries }, null, 2));
        } finally { await page.close(); }
    });
}

test("selected filters survive approval/payment, delayed refresh and switching filters during the delay", { timeout: 120000 }, async () => {
    for (const [path, action, status] of [["/manager/dashboard/approvals", "Approve", "PENDING_PM"], ["/superadmin/dashboard/approvals", "Mark as Paid", "APPROVED"]]) {
        const { page, queries, actions } = await pageFor(base, path);
        try {
            await select(page, 0, "1");
            await select(page, 1, status);
            await page.getByRole("button", { name: /^Expand/ }).first().click();
            await page.getByRole("button", { name: new RegExp(action), exact: false }).last().click();
            if (action === "Mark as Paid") {
                await page.getByLabel("Site", {exact:true}).selectOption('00000000-0000-4000-8000-00000000000a');
                await page.getByLabel("Expense head", {exact:true}).selectOption('Labour');
                await page.getByLabel("External payment date").fill('2026-12-31');
                await page.getByLabel("External payment reference").fill('SYNTHETIC');
                await page.getByRole("checkbox").check();
                await page.getByRole("button", {name:"Confirm payment",exact:true}).click();
            } else {
                await page.getByRole("button", {name:"Continue",exact:true}).click();
            }
            await page.waitForFunction(() => !document.querySelector("select")?.disabled);
            await page.waitForTimeout(200);
            assert.equal(actions.length, 1);
            assert.equal(await page.locator("select").first().inputValue(), "1");
            assert.equal(await page.locator("select").nth(1).inputValue(), status);
            await select(page, 0, "2");
            await select(page, 1, "PAID");
            await page.waitForTimeout(1300);
            const latest = new URLSearchParams(queries.at(-1));
            assert.equal(latest.get("project"), "2");
            assert.equal(latest.get("status"), "PAID");
            assert.equal(await page.locator("select").first().inputValue(), "2");
            assert.equal(await page.locator("select").nth(1).inputValue(), "PAID");
        } finally { await page.close(); }
    }
});
