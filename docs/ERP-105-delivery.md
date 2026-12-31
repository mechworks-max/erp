**ERP-105 — Responsive expense filters**

**Problem.** Project and status controls had inconsistent geometry and no Reset control. Delayed action refreshes could reuse an older filter selection.

**Implemented.** Shared responsive CSS aligns labels, selects and Reset on desktop and stacks controls below 640px. Labels identify their selects. Reset restores the existing defaults: all projects, PENDING_PM for manager approvals, PENDING_ADMIN for admin approvals, and ALL for payment history and own requests. Valid selections are retained in `expenseProject` / `expenseStatus` URL parameters, including browser reload and back navigation. Other URL parameters are preserved. Delayed refreshes use current filters, and outdated responses cannot replace newer results.

**Scope decisions.** Manager own requests still have only a project selector. Payment History keeps its original status choices, 2000-record limit, sorting, exports and scrolling table. Approval status options, grouped records, pagination and all backend filters are unchanged. No shared visual component was needed.

**Files changed.** `components/PaymentRequestList.js`, `app/superadmin/history/page.js`, `app/globals.css`, `lib/use-expense-filters.js`, `tests/expense-filters.browser.test.js`, `package.json`, `package-lock.json`, and this report/evidence. Playwright 1.65.1 is an exact, development-only addition; existing dependency versions were preserved.

**Verification.** Five browser tests pass using installed Microsoft Edge/Chromium and intercepted synthetic API fixtures. They cover all four screen variants at widths 1440, 768, 390 and 320; project/status combinations; empty results; reset; full browser reload; approval/payment retention; and changing filters before delayed refresh. An unmodified worktree of the fetched Development commit returned identical rendered records and ordering for the same fixture combinations. Prisma validation and generation passed. The production build passed. Changed-file lint has zero errors; the full project has the same nine pre-existing errors as the baseline.

**Evidence.** See `docs/evidence/erp105/`: `browser-tests.txt`, `*-records.json` (including `baselineCompared: true`), desktop/mobile and baseline PNGs, `build.txt`, `lint-summary.json`, and `lint-changed.json`. Screenshots were visually reviewed. Browser baselines used the fallback font when sandbox font downloads were unavailable; the final production build downloaded its existing font successfully.

**Commands.** Both worktrees used `npm ci --offline --no-audit --no-fund`. Prisma checks used `npx --no-install prisma validate` and `npx --no-install prisma generate` with a synthetic loopback DATABASE_URL and the existing local Prisma schema engine. Browser verification used `npm run start -- -p 3105`, an unmodified baseline server at port 3104, and:

```powershell
$env:ERP105_BASE_URL = 'http://127.0.0.1:3105'
$env:ERP105_BASELINE_URL = 'http://127.0.0.1:3104'
npm run test:expenses:browser
npm run lint -- --format json --output-file lint-results.json
npm run build
git diff --check
```

On Windows the browser test uses installed Edge. On other systems install the Playwright browser or set `ERP_CHROMIUM_EXECUTABLE` to an approved installed Chromium executable. Omit ERP105_BASELINE_URL for routine tests without a separate baseline server. The first cold development-server attempts timed out during compilation/font download; final tests against the production build passed all five checks.

**Branch/base.** `fix/ERP-105-expense-filters` in `erp-expense-filters`, independently based on `origin/Development` at `dbf7393`. The actual remote branch uses a capital D; no lowercase development branch exists. Origin was fetched before branching. Existing ERP-102/103/104 worktrees and uncommitted Android changes were preserved. No applicable AGENTS.md was found in the inspected ancestry or repository.

**Remaining verification.** Narrow Chromium rendering is verified; no Android emulator or physical WebView was used. ERP-108 was not referenced in fetched branches/commit messages, and its ticket details were unavailable, so its planned overlap still needs reviewer confirmation. Device verification and final reviewer sign-off remain outstanding. No claim is made about the original 27 December deadline.

**Suggested PR.** `fix(ERP-105): align expense filters and retain selections across refreshes`

Description: Align the existing expense filter controls across expense management, approvals and payment history; restore per-screen defaults with Reset and retain selections across action refreshes and browser reloads. Backend filtering and result behavior are preserved. Validation: five browser tests including Development fixture comparison and responsive screenshots, Prisma checks and production build passed; full lint retains nine baseline errors. Android device verification remains pending.

**Final status: Partially verified** — implementation and desktop/mobile browser verification complete; native Android verification and reviewer sign-off remain open.
