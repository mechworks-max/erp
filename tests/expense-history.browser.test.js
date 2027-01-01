import { chromium } from 'playwright';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';

const evidence = process.env.ERP106_EVIDENCE_DIR || 'tmp/erp106-browser-evidence';
const base = process.env.ERP106_BASE_URL || 'http://127.0.0.1:3106';
if (!['localhost','127.0.0.1'].includes(new URL(base).hostname)) throw new Error('Use a loopback test server');
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch(process.env.ERP_CHROMIUM_EXECUTABLE ? { executablePath: process.env.ERP_CHROMIUM_EXECUTABLE } : process.platform === 'win32' ? { channel: 'msedge' } : {});
const results = [];
async function scenario({ role = 'SUPER_ADMIN', status = 'PENDING_PM', history = [], fail = false } = {}) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultNavigationTimeout(90000);
    await page.addInitScript(() => localStorage.setItem('permissionsPromptShown', 'true'));
    const project = { id: 1, name: 'Synthetic Audit Project' };
    const request = { id: 41, status, project_id: 1, project, total_amount: '40.00',
        supervisor: { name: 'Synthetic submitter' }, created_at: '2026-12-20T12:00:00Z',
        materials: [{ id: 10, name: 'Synthetic material', unit_price: '40.00', quantity: 1 }] };
    const group = { ...request, isClubbed: true, clubKey: 'audit-41', requestIds: [41], subRequests: [request],
        approvableRequestIds: [41], directApprovableRequestIds: status === 'PENDING_PM' ? [41] : [], payableRequestIds: status === 'APPROVED' ? [41] : [] };
    const actions = [];
    await page.route('**/api/**', async route => {
        const r = route.request(), u = new URL(r.url());
        let data = [], code = 200;
        if (u.pathname === '/api/projects') data = [project];
        else if (u.pathname === '/api/payment-vouchers/context') data = { sites: [{id:'00000000-0000-4000-8000-00000000000a', name:'Synthetic Site',permanent_code:'SITE-A'}],requests:[{id:41,amount:'40.00',project:'Synthetic Audit Project',expenseHeads:['Labour'],recipients:[{id:1,name:'Synthetic worker'}]}] };
        else if (u.pathname === '/api/payment-requests') data = [group];
        else if (u.pathname.endsWith('/group-details')) data = [request];
        else if (u.pathname.endsWith('/history')) data = history;
        else if (r.method() === 'PATCH') { actions.push(JSON.parse(r.postData())); data = fail ? { error: 'Synthetic action failed' } : { success: true, bypassedIds: [41] }; code = fail ? 400 : 200; }
        await route.fulfill({ status: code, json: data });
    });
    await page.goto(`${base}/${role === 'SUPER_ADMIN' ? 'superadmin' : 'manager'}/dashboard/approvals`, { waitUntil: 'domcontentloaded' });
    await page.locator('select').nth(1).selectOption('ALL');
    await page.getByRole('button', { name: /^Expand/ }).first().click();
    await page.getByRole('button', { name: /View Details/ }).click();
    await page.getByRole('heading', { name: 'Action History' }).waitFor();
    return { page, actions };
}
test('required and optional remarks, safe action history and failure handling', { timeout: 120000 }, async () => {
try {
    const history = [{ id: 1, request_id: 41, action: 'DIRECT_APPROVE', previous_status: 'PENDING_PM', new_status: 'APPROVED',
        actor_id: 3, actor_role: 'SUPER_ADMIN', created_at: '2026-12-20T12:00:00Z', budget_override: true,
        remarks: '<script>window.__expenseXss = true</script> Reviewed allocation' }];
    const direct = await scenario({ history });
    try {
        await direct.page.getByText(history[0].remarks, { exact: true }).waitFor();
        assert.equal(await direct.page.evaluate(() => window.__expenseXss), undefined);
        await direct.page.getByText('Budget override', { exact: true }).waitFor();
        await direct.page.screenshot({ path: `${evidence}/action-history-desktop.png`, fullPage: true });
        await direct.page.getByRole('button', { name: /Direct Approve$/ }).last().click();
        await direct.page.getByRole('dialog').waitFor();
        const input = direct.page.getByLabel('Remarks (required)');
        await input.fill('   ');
        await direct.page.getByRole('button', { name: 'Continue', exact: true }).click();
        assert.equal(direct.actions.length, 0);
        await input.fill('Verified urgent purchase');
        await direct.page.getByRole('button', { name: 'Continue', exact: true }).click();
        await direct.page.waitForTimeout(300);
        assert.equal(direct.actions.length, 1);
        assert.equal(direct.actions[0].remarks, 'Verified urgent purchase');
        results.push('Direct approval: required non-blank remarks, history rendering and escaped HTML passed');
    } finally { await direct.page.close(); }
    const rejected = await scenario({ role: 'PROJECT_MANAGER', fail: true });
    try {
        await rejected.page.getByText(/No action history is available/).waitFor();
        await rejected.page.setViewportSize({ width: 390, height: 844 });
        await rejected.page.screenshot({ path: `${evidence}/empty-history-mobile.png`, fullPage: true });
        await rejected.page.getByRole('button', { name: /Reject All/ }).click();
        await rejected.page.getByRole('dialog').waitFor();
        await rejected.page.getByLabel('Remarks (required)').fill('Wrong invoice');
        await rejected.page.screenshot({ path: `${evidence}/required-remarks-mobile.png`, fullPage: true });
        await rejected.page.getByRole('button', { name: 'Continue', exact: true }).click();
        await rejected.page.waitForTimeout(300);
        assert.equal(rejected.actions[0].remarks, 'Wrong invoice');
        await rejected.page.getByRole('heading', { name: 'Expense Details', exact: true }).waitFor();
        results.push('Rejection: required remarks submitted; failed action preserves details modal; genuine empty history displayed');
    } finally { await rejected.page.close(); }
    const standard = await scenario({ role: 'SUPER_ADMIN', status: 'APPROVED' });
    try {
        await standard.page.getByRole('button', { name: /Mark as Paid/ }).last().click();
        await standard.page.getByLabel('Remarks (optional)').waitFor();
        await standard.page.getByLabel('Site', {exact:true}).selectOption('00000000-0000-4000-8000-00000000000a');
        await standard.page.getByLabel('Expense head', {exact:true}).selectOption('Labour');
        await standard.page.getByLabel('External payment date').fill('2026-12-31');
        await standard.page.getByLabel('External payment reference').fill('SYNTHETIC');
        await standard.page.getByRole('checkbox').check();
        await standard.page.getByRole('button', { name: 'Confirm payment', exact: true }).click();
        await standard.page.waitForTimeout(300);
        assert.equal(standard.actions.length, 1);
        assert.equal(standard.actions[0].remarks, '');
        results.push('Standard payment: optional remarks remain optional with explicit external payment details');
    } finally { await standard.page.close(); }
    await writeFile(`${evidence}/browser-results.json`, JSON.stringify(results, null, 2));
    console.log(results.join('\n'));
} finally { await browser.close(); }
});
