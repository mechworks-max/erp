**ERP-106 — Immutable expense action history**

**Problem.** Existing approval, rejection, payment and partial-decision routes did not keep an immutable action history; state checks and writes could race. No existing PaymentActionLog or equivalent was present on Development.

**Implemented.** An additive PaymentActionLog table records expense ID, action, previous/new statuses, trimmed remarks, authenticated actor ID, database-derived role, database timestamp, actual budget-override flag and per-expense version. TIMESTAMPTZ preserves the actual instant on non-UTC servers. Financial decisions and logs commit in one serializable transaction. Conditional version/status updates and a unique database index prevent duplicate transitions; conflicting requests return 409, and completed-transition retries fail validation without another log. Per-material retries validate remaining material ownership, including cases where the source stays PENDING_PM.

Reject, direct approval, partial decisions containing rejection and requested budget overrides require non-blank remarks on the server and in the UI. Standard approval and Mark as Paid keep remarks optional. Budgets use exact decimal arithmetic, check every affected project, preserve zero-budget enforcement and include the partial-approval path. Override flags are derived from actual committed expenses and budget, not copied from the request. Actor IDs, roles, timestamps and status transitions cannot be selected by the client.

Canonical and legacy encoded approval/rejection routes use the same audited handler. Image deletion runs after commit and is restricted to files belonging to affected requests. Existing progress reversion runs inside the transaction. Expense deletion is transactional so the audit foreign-key restriction cannot leave materials deleted after a failed expense deletion.

History has a read-only, no-store endpoint and is displayed in Expense Details in ascending timestamp/ID order. Visibility follows existing expense-detail rules: admins, assigned managers or the manager creator, and the supervisor creator. Remarks render as escaped React text. Genuine empty history and unavailable history have separate states. No historical action rows were fabricated.

**Database protection.** Migration `20261231090000_erp106_expense_action_history` adds a default-zero concurrency counter and the new log table. Restrictive foreign keys preserve referenced expenses and actors. A trigger rejects UPDATE, DELETE and TRUNCATE of audit entries, including zero-row mutations. Required remarks also have a database constraint. New split expenses use a null previous status and a genuine source-expense reference in details. Existing expenses receive no invented audit rows. A privileged database owner can alter database protections; production grants/ownership were not inspected or changed. Application APIs expose no audit mutation methods.

**Files changed.** Canonical approve/reject/mark-paid/approve-partial routes; their two legacy encoded aliases; the expense DELETE transaction; the new history endpoint; `lib/expense-actions.js` and `lib/expense-action-route.js`; `PaymentRequestList`, `ExpenseDetailModal`, `ExpenseActionHistory`, and `useExpenseRemarks`; Prisma schema and the additive migration; package files; focused database/browser tests; and this report/evidence. Playwright 1.65.1 is an exact development-only addition, with existing dependency versions preserved.

**Verification.** Twenty PostgreSQL integration tests pass on a disposable PostgreSQL 18.1 instance bound to 127.0.0.1:55436. Each run creates a random schema in the dedicated erp106_test database and drops only that schema. Tests cover existing workflows, direct approval then separate payment, whitespace/malformed remarks, unauthorized roles, invalid transitions, partial/full material decisions, real database rollback, a failing later bulk audit insert, retries, concurrent identical/conflicting actions, concurrent budget spending, zero budget, split replay, history scope/order, immutable rows, historical migration preservation, HTTP handlers/legacy aliases, and atomic rejection of deleting a reviewed expense with its materials intact.

One automated browser test covers three UI scenarios: direct approval with non-blank remarks and escaped history; rejection/failure retention with empty history; and standard payment with optional remarks. Actual desktop/mobile screenshots were captured and visually reviewed. Prisma schema validation, client generation and the production build passed. Full-project lint matches nine pre-existing baseline errors, with zero changed-code lint errors. The PostgreSQL tests also verify the real server timestamp in a non-UTC timezone and preserve the successful financial response when simulated storage cleanup fails.

**Evidence.** `docs/evidence/erp106/database-tests.txt`, `browser-tests.txt`, `browser-results.json`, three PNG screenshots, `build.txt`, `lint-summary.json` and `lint-changed.json`. All data and credentials used for verification are synthetic. No production database was queried or migrated.

**Reproduction commands.** Generate the Prisma client against this branch before tests. The integration test never reads DATABASE_URL or .env; it explicitly requires a loopback database named erp106_test and verifies that guard. Use an isolated test server, not an existing application database:

```powershell
$env:ERP106_TEST_DATABASE_URL = 'postgresql://postgres@127.0.0.1:55436/erp106_test'
npm run test:expenses:db
npm run start -- -p 3106
# In another terminal, with the local server running:
$env:ERP106_BASE_URL = 'http://127.0.0.1:3106'
npm run test:expenses:history
npm run lint -- --format json --output-file lint-results.json
npm run build
git diff --check
```

Verification used Node 24.24.0; the HTTP test module hooks require Node 22.15 or newer. Prisma checks were `npx --no-install prisma validate` and `npx --no-install prisma generate`, using a synthetic loopback DATABASE_URL and the existing local schema-engine binary. Build used temporary synthetic ImageKit/JWT settings and network access for the repository's existing Google font. The browser test intercepts API requests with fixtures; transaction/authentication behavior is tested separately by the real PostgreSQL suite. Windows uses installed Edge; other environments can set ERP_CHROMIUM_EXECUTABLE or install Playwright's browser. Initial development-server UI attempts timed out during cold compilation/font download; the production-server run passed.

**Branch/base.** `feature/ERP-106-expense-audit-trail` in `erp-expense-audit`, independently based on fetched `origin/Development` at `dbf7393`. Existing ERP-102/103/104 branches and Android working changes were preserved. No applicable AGENTS.md was found. A `git merge-tree --write-tree --name-only` preview of the two task branches completed without conflicts. Each branch was verified independently. Test scripts have distinct names so both remain available after integration.

**Business decisions / gaps for Sujal.** The user explicitly confirmed that Direct Approve and Mark as Paid must remain separate. Direct Approve & Paid is an unresolved proposal; it was not introduced. Submission/merge/edit workflows retain their existing behavior; this audit begins with financial decisions and does not invent submission/history events. Confirm any future ERP-108 payment-history redesign separately; no ERP-108 reference was found in fetched history. Native Android, real ImageKit deletion failures, production database ownership/grants, and staged application of the migration to an approved deployment database remain unverified. Migration SQL and preservation were tested in isolation. No production operations or deployment approval are implied, and no deadline/sign-off claim is made.

**Suggested PR.** `feat(ERP-106): persist immutable transactional expense action history`

Description: Record current expense decisions atomically with immutable audit entries and enforce required remarks for rejection, direct approval and budget overrides. Show authorized chronological history in Expense Details, including genuine empty-history states. Preserve separate approval/payment steps and protect partial decisions and retries from duplicate transitions. Validation: twenty real PostgreSQL integration tests, one browser test with three scenarios, Prisma checks and recorded build/lint results. Review the additive migration and complete native-device/deployment-environment verification before rollout.

**Final status: Partially verified** — core implementation and isolated database/browser verification complete; deployment-environment and native-device verification and final reviewer sign-off remain open.
