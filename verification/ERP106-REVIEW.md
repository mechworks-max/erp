**ERP-106: repeatable local acceptance review**

**Recorded verification:** [11/11 passing checks and before/after screenshots](../docs/evidence/erp106-live/2026-12-31T13-37-03-262Z-d8f2ed/RESULTS.md), [25-second recording](../docs/evidence/erp106-live/2026-12-31T13-37-03-262Z-d8f2ed/expense-audit-review.webm), and [execution/media checks](../docs/evidence/erp106-live/2026-12-31T13-37-03-262Z-d8f2ed/verification.json). The packaged command exited 0; the manual setup returned HTTP 200 and its stop helper exited 0. The local app/database ports were confirmed closed afterward.

Run from `erp-expense-audit` using Node 24 (Node 22.15+ supported by the existing integration suite), installed dependencies, PostgreSQL 18 and Microsoft Edge on Windows. Other systems can provide ERP106_POSTGRES_BIN and ERP_CHROMIUM_EXECUTABLE.

```powershell
npm run review:erp106 -- --build
```

This creates a separate PostgreSQL cluster under `tmp/erp106-review/pgdata`, bound to 127.0.0.1:55437, and the dedicated `erp106_review` database. It generates the baseline schema and applies the actual ERP-106 migration, then seeds four synthetic accounts and five clearly marked test expenses. It uses a separate app server at **http://127.0.0.1:3107** and leaves an existing localhost:3000 server alone. It never loads the original application's DATABASE_URL or copies its environment files. A remote database URL, another database name, occupied app port, or existing tables without the review marker is rejected.

The browser uses real login, real action endpoints and the real history endpoint; it does not intercept or fabricate API responses. PostgreSQL snapshots verify rejected requests do not change state, successful decisions create one genuine log, history survives reload, retries do not duplicate history, and the unauthorized account cannot change expenses or read another account's history. Optional payment remarks remain optional.

The default run captures before/after screenshots, a short silent WebM recording of the admin review sequence, JSON snapshots and an eleven-row results report under `docs/evidence/erp106-live/<run-id>/`. It then stops the app and database processes it started. Data is retained for review; subsequent runs append fresh test expenses rather than reset immutable history. Use `--build` after application changes; omit it to reuse an already built application. The review build uses Webpack; the initial Turbopack attempt failed in its CSS worker on this Windows environment. This does not change the normal project build command.

**Recording helper:** install only Playwright's recording helper if it is missing:

```powershell
node node_modules/playwright/cli.js install ffmpeg
```

The runner also recognizes the workspace cache at `../.verification/pw-browsers`. Set PLAYWRIGHT_BROWSERS_PATH before running the install and review if using another location.

**Manual checks with fresh data:**

```powershell
npm run review:erp106 -- --prepare-only
```

Open http://127.0.0.1:3107/login. Test-only login credentials are:

| Account | Phone | DOB | Purpose |
| --- | --- | --- | --- |
| ERP106 TEST admin | 9000000101 | 01011990 | Direct approval, payment, history |
| ERP106 TEST manager | 9000000102 | 01011990 | Rejection, budget override |
| ERP106 TEST submitter | 9000000103 | 01011990 | Own expense visibility |
| ERP106 TEST outsider | 9000000104 | 01011990 | Unauthorized action/history checks |

The exact project/expense IDs and current run names are in `tmp/erp106-review/fixtures.json`. Select the appropriate `[ERP106 TEST] reject`, `direct`, `budget` or `paid` project, choose All Requests, expand its card, and open Expense Details. `paid` starts APPROVED, with no invented approval history. `budget` has a budget of 25 against an expense of 100. The other action fixtures start PENDING_PM. All fixture amounts are synthetic, and no storage/image deletion is needed.

`--prepare-only` keeps services running without executing financial actions. `--keep-running` performs the automated checks and leaves services running afterward. Keep that terminal open. In a second terminal, stop retained services with:

```powershell
npm run review:erp106:stop
```

The stop helper checks that the recorded app PID still belongs to this worktree and review port before stopping it, and only stops the dedicated database process started by the runner. It preserves all test data. Run with the same permissions used to start the services.

**Configuration:** ERP106_REVIEW_PORT changes the app port. ERP106_REVIEW_DATABASE_URL must use 127.0.0.1 and the exact database name `erp106_review`; its default is a synthetic local SCRAM password. The auto-initialized cluster expects that same test password on later runs. ERP106_POSTGRES_BIN selects installed PostgreSQL binaries. No deployment, production migration, real payment or production credential is involved.

The review verifies desktop Chromium behavior. Native Android device verification remains separate. This does not configure the ordinary localhost:3000 development server, whose login needs its own approved environment settings.
