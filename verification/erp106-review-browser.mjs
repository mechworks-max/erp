// No route interception: login, decisions and history use the real local APIs.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

export async function runReview({ fixtures, evidence, prisma }) {
    const { base, accounts, expenses } = fixtures;
    assert.equal(new URL(base).hostname, '127.0.0.1');
    assert.equal(fixtures.database.name, 'erp106_review');
    for (const expense of Object.values(expenses)) assert.ok(expense.projectName.startsWith('[ERP106 TEST]'));
    const browser = await chromium.launch(process.env.ERP_CHROMIUM_EXECUTABLE ? { executablePath: process.env.ERP_CHROMIUM_EXECUTABLE } : process.platform === 'win32' ? { channel: 'msedge' } : {});
    const rows = [], contexts = [], snapshots = {};
    let video;
    const shots = join(evidence, 'screenshots');
    await mkdir(shots, { recursive: true });
    const add = (test, details) => { rows.push({ test, status: 'PASS', ...details }); console.log(`PASS: ${test}`); };
    const save = async (page, name) => page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
    async function contextFor(actor, record = false) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...(record ? { recordVideo: { dir: join(evidence, 'video'), size: { width: 1280, height: 900 } } } : {}) });
        contexts.push(context);
        await context.addInitScript(() => localStorage.setItem('permissionsPromptShown', 'true'));
        const login = await context.request.post(base + '/api/login', { data: { phone: accounts[actor].phone, dob: accounts[actor].dob } });
        assert.equal(login.status(), 200, `Real login failed for ${actor}: ${await login.text()}`);
        const verify = await context.request.get(base + '/api/verify');
        assert.equal(verify.status(), 200, 'Local session cookie was not accepted');
        return { context, page: await context.newPage() };
    }
    async function snapshot(key) {
        const r = await prisma.paymentRequest.findUnique({ where: { id: expenses[key].id }, include: { action_history: { orderBy: [{ created_at: 'asc' }, { id: 'asc' }] } } });
        assert.equal(r.project_id, expenses[key].projectId);
        return { status: r.status, version: r.action_version, history: r.action_history };
    }
    async function openDetails(page, actor, key) {
        const path = actor === 'admin' ? '/superadmin/dashboard/approvals' : '/manager/dashboard/approvals';
        await page.goto(base + path, { waitUntil: 'domcontentloaded' });
        const selects = page.locator('select');
        await page.waitForFunction(() => document.querySelector('select')?.options.length > 1 && !document.querySelector('select')?.disabled);
        await selects.nth(1).selectOption('ALL');
        await page.waitForFunction(() => !document.querySelector('select')?.disabled);
        await selects.first().selectOption(String(expenses[key].projectId));
        await page.waitForFunction(() => !document.querySelector('select')?.disabled);
        const card = page.locator('.glass-card').filter({ hasText: expenses[key].projectName }).last();
        await card.getByRole('button', { name: /^Expand/ }).click();
        await card.getByRole('button', { name: /View Details/ }).first().click();
        await page.getByRole('heading', { name: 'Expense Details', exact: true }).waitFor();
        await page.locator('section[aria-label="Action History"] [role="status"]').waitFor({ state: 'hidden' });
    }
    async function clickAction(page, name) {
        await page.getByRole('button', { name }).last().click();
        await page.getByRole('dialog').waitFor();
    }
    async function blocked(page, context, key, action, body, shot) {
        const before = await snapshot(key);
        const input = page.getByLabel('Remarks (required)');
        await input.fill('   ');
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        assert.ok(await input.evaluate(e => !e.checkValidity()), 'Blank remark must be blocked by UI');
        const response = await context.request.patch(`${base}/api/payment-requests/${expenses[key].id}/${action}`, { data: body });
        assert.equal(response.status(), 400, await response.text());
        assert.deepEqual(await snapshot(key), before, 'Invalid request changed stored data');
        await save(page, shot);
        return { httpStatus: response.status(), unchangedStatus: before.status, historyCount: before.history.length };
    }
    async function submit(page, key, action, remarks) {
        await page.locator('textarea[name="remarks"]').fill(remarks);
        const response = page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith(`/${expenses[key].id}/${action}`));
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        const result = await response;
        assert.equal(result.status(), 200, await result.text());
        await page.getByRole('dialog').waitFor({ state: 'hidden' });
        return snapshot(key);
    }
    function checkEntry(state, actor, action, previous, next, remarks, override = false) {
        assert.equal(state.status, next);
        assert.equal(state.history.length, 1);
        const entry = state.history[0];
        assert.equal(entry.actor_id, accounts[actor].id);
        assert.equal(entry.actor_role, accounts[actor].role);
        assert.equal(entry.action, action);
        assert.equal(entry.previous_status, previous);
        assert.equal(entry.new_status, next);
        assert.equal(entry.remarks, remarks || null);
        assert.equal(entry.budget_override, override);
        assert.ok(Number.isFinite(new Date(entry.created_at).getTime()));
    }
    try {
        const manager = await contextFor('manager');
        await openDetails(manager.page, 'manager', 'reject');
        snapshots.rejectBefore = await snapshot('reject');
        await save(manager.page, '01-reject-before');
        await clickAction(manager.page, /Reject All/);
        add('Reject without remark', await blocked(manager.page, manager.context, 'reject', 'reject', { remarks: ' \t' }, '02-reject-blank-blocked'));
        snapshots.rejectAfter = await submit(manager.page, 'reject', 'reject', 'ERP106 TEST: invoice mismatch');
        checkEntry(snapshots.rejectAfter, 'manager', 'REJECT', 'PENDING_PM', 'REJECTED', 'ERP106 TEST: invoice mismatch');
        await openDetails(manager.page, 'manager', 'reject');
        await manager.page.getByText('ERP106 TEST: invoice mismatch', { exact: true }).waitFor();
        await save(manager.page, '03-reject-after');
        add('Reject with remark', { status: 'REJECTED', historyCount: 1 });

        // Record only the short admin sequence, with genuine UI decisions and persisted history.
        const admin = await contextFor('admin', true);
        video = admin.page.video();
        await openDetails(admin.page, 'admin', 'direct');
        snapshots.directBefore = await snapshot('direct');
        await save(admin.page, '04-direct-before');
        await clickAction(admin.page, /Direct Approve/);
        add('Direct Approve without remark', await blocked(admin.page, admin.context, 'direct', 'approve', { remarks: '' }, '05-direct-blank-blocked'));
        snapshots.directAfter = await submit(admin.page, 'direct', 'approve', 'ERP106 TEST: urgent purchase reviewed');
        checkEntry(snapshots.directAfter, 'admin', 'DIRECT_APPROVE', 'PENDING_PM', 'APPROVED', 'ERP106 TEST: urgent purchase reviewed');
        await openDetails(admin.page, 'admin', 'direct');
        await admin.page.getByText('ERP106 TEST: urgent purchase reviewed', { exact: true }).waitFor();
        await save(admin.page, '06-direct-after');
        add('Direct Approve with remark', { status: 'APPROVED', historyCount: 1 });
        const section = admin.page.getByRole('region', { name: 'Action History' });
        const visibleHistory = await section.innerText();
        for (const value of ['DIRECT APPROVE', 'PENDING_PM', 'APPROVED', `Actor #${accounts.admin.id}`, 'SUPER_ADMIN', 'ERP106 TEST: urgent purchase reviewed']) assert.ok(visibleHistory.includes(value), value);
        assert.ok(await section.locator('time').getAttribute('datetime'));
        add('Open Action History', { fields: ['actor', 'role', 'action', 'previous/new status', 'remark', 'timestamp'] });
        await admin.page.reload({ waitUntil: 'domcontentloaded' });
        await openDetails(admin.page, 'admin', 'direct');
        await admin.page.getByText('ERP106 TEST: urgent purchase reviewed', { exact: true }).waitFor();
        assert.deepEqual(await snapshot('direct'), snapshots.directAfter);
        await save(admin.page, '07-history-after-refresh');
        add('Refresh and reopen details', { savedHistoryId: snapshots.directAfter.history[0].id });
        const repeat = await admin.context.request.patch(`${base}/api/payment-requests/${expenses.direct.id}/approve`, { data: { remarks: 'ERP106 TEST retry' } });
        assert.equal(repeat.status(), 400);
        assert.deepEqual(await snapshot('direct'), snapshots.directAfter);
        add('Repeat action', { httpStatus: repeat.status(), historyCount: 1 });

        await openDetails(admin.page, 'admin', 'paid');
        snapshots.paidBefore = await snapshot('paid');
        await save(admin.page, '08-payment-before');
        await clickAction(admin.page, /Mark as Paid/);
        await admin.page.getByLabel('Remarks (optional)').waitFor();
        snapshots.paidAfter = await submit(admin.page, 'paid', 'mark-paid', '');
        checkEntry(snapshots.paidAfter, 'admin', 'MARK_PAID', 'APPROVED', 'PAID', null);
        await openDetails(admin.page, 'admin', 'paid');
        await save(admin.page, '09-payment-after');
        add('Mark as Paid', { status: 'PAID', optionalRemark: true, historyCount: 1 });
        await admin.page.waitForTimeout(800);
        await admin.context.close();
        await video.saveAs(join(evidence, 'expense-audit-review.webm'));
        await video.delete();

        await openDetails(manager.page, 'manager', 'budget');
        snapshots.budgetBefore = await snapshot('budget');
        await save(manager.page, '10-budget-before');
        await clickAction(manager.page, /Approve All/);
        const budgetResponse = manager.page.waitForResponse(r => r.request().method() === 'PATCH' && r.url().endsWith(`/${expenses.budget.id}/approve`));
        await manager.page.getByRole('button', { name: 'Continue', exact: true }).click();
        assert.equal((await budgetResponse).status(), 409);
        await manager.page.getByText('Budget Limit Exceeded!', { exact: true }).waitFor();
        await manager.page.getByRole('button', { name: 'Force Approve', exact: true }).click();
        await manager.page.getByRole('dialog').waitFor();
        add('Budget override without remark', await blocked(manager.page, manager.context, 'budget', 'approve', { overrideBudget: true, remarks: ' ' }, '11-budget-blank-blocked'));
        snapshots.budgetAfter = await submit(manager.page, 'budget', 'approve', 'ERP106 TEST: additional allocation approved');
        checkEntry(snapshots.budgetAfter, 'manager', 'APPROVE', 'PENDING_PM', 'PENDING_ADMIN', 'ERP106 TEST: additional allocation approved', true);
        await openDetails(manager.page, 'manager', 'budget');
        await manager.page.getByText('Budget override', { exact: true }).waitFor();
        await save(manager.page, '12-budget-after');
        add('Budget override with remark', { status: 'PENDING_ADMIN', budgetOverride: true, historyCount: 1 });

        const outsider = await contextFor('outsider');
        const beforeUnauthorized = await snapshot('unauthorized');
        const denied = await outsider.context.request.patch(`${base}/api/payment-requests/${expenses.unauthorized.id}/approve`, { data: { remarks: 'ERP106 TEST unauthorized attempt' } });
        assert.equal(denied.status(), 403);
        const hidden = await outsider.context.request.get(`${base}/api/payment-requests/${expenses.direct.id}/history`);
        assert.equal(hidden.status(), 404);
        assert.deepEqual(await snapshot('unauthorized'), beforeUnauthorized);
        await outsider.page.goto(base + '/supervisor/dashboard/requests', { waitUntil: 'domcontentloaded' });
        await outsider.page.getByText('No payment requests found.', { exact: true }).waitFor();
        await save(outsider.page, '13-unauthorized-account');
        add('Unauthorized account', { actionHttpStatus: 403, historyHttpStatus: 404, unchangedHistoryCount: 0 });
        assert.equal(rows.length, 11);
        await writeFile(join(evidence, 'results.json'), JSON.stringify({ runId: fixtures.runId, realApi: true, database: fixtures.database, passed: rows.length, failed: 0, tests: rows, snapshots }, null, 2));
        await writeFile(join(evidence, 'RESULTS.md'), `ERP-106 local review — ${rows.length}/11 checks passed\n\nReal application APIs and isolated PostgreSQL; no intercepted responses. All records are test fixtures.\n\n| Test | Result |\n| --- | --- |\n${rows.map(r => `| ${r.test} | PASS |`).join('\n')}\n\n| Action | Before | Blank remark blocked | After |\n| --- | --- | --- | --- |\n| Reject | [Before](screenshots/01-reject-before.png) | [Blocked](screenshots/02-reject-blank-blocked.png) | [After](screenshots/03-reject-after.png) |\n| Direct Approve | [Before](screenshots/04-direct-before.png) | [Blocked](screenshots/05-direct-blank-blocked.png) | [After](screenshots/06-direct-after.png) |\n| Budget override | [Before](screenshots/10-budget-before.png) | [Blocked](screenshots/11-budget-blank-blocked.png) | [After](screenshots/12-budget-after.png) |\n| Payment | [Before](screenshots/08-payment-before.png) | Optional | [After](screenshots/09-payment-after.png) |\n\n[History after refresh](screenshots/07-history-after-refresh.png) · [Unauthorized account](screenshots/13-unauthorized-account.png)\n\n[Short recording](expense-audit-review.webm) · [Test accounts and expense IDs](test-data.json) · [Database snapshots and results](results.json)\n`);
        console.log(`All ${rows.length} checks passed. Screenshots and recording: ${evidence}`);
    } catch (error) {
        for (const [i, context] of contexts.entries()) for (const page of context.pages()) await save(page, `failure-${i}`).catch(() => {});
        await writeFile(join(evidence, 'failure.json'), JSON.stringify({ passed: rows.length, completedTests: rows, error: error.message }, null, 2));
        throw error;
    } finally {
        for (const context of contexts) await context.close().catch(() => {});
        await browser.close();
    }
}
