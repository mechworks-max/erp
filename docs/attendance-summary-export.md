# ERP-103 / ERP-104 attendance reporting

Base: `origin/fix/ERP-102-attendance-reliability` at
`aa7d8801294546fba41b06a438354f333b9226c1`.
Branch: `feature/ERP-103-104-attendance-summary-export`.

## Calculation and eligibility

`lib/attendance-report.js` contains the pure calculation and validated filters.
Both GET routes use its loader and handler; the UI renders the returned values.
The export consumes exactly the same report, without pagination.

- Eligible employees are all existing users in the selected attendance role
  (`SUPERVISOR`, `PROJECT_MANAGER`, or both), optionally matched by name.
  Zero-record employees remain in the summary.
- ERP-102 explicitly allows both attendance roles at all active sites. There is
  no employee status field, historical eligibility model, or manager-to-site
  assignment. Therefore site and attendance-status filters restrict records,
  while role and case-insensitive name restrict employees. We do not infer
  eligibility from `assignedSiteId`, account creation date, or site status.
  This preserves existing employees with matching historical site records too.
- Existing site semantics remain: check-in site, falling back to legacy site
  only when check-in site is null. Checkout site does not determine the filter.
- The existing page had no name/status controls. Added name substring and
  attendance-record status controls share identical API/export validation.
  Status means attendance status, not employment/account status.
- A present day needs a `CHECKED_OUT` or `AUTO_CHECKOUT` record with valid
  timestamps and checkout at or after check-in. Zero-minute completed sessions
  qualify; there is no minimum-hours rule. Open, rejected, unknown, missing,
  malformed, and backwards checkout sessions do not qualify.
- Attendance days use the existing 03:00 IST cutoff and month bounds. Several
  sessions on one attendance day count once. Auto-checkout days and valid
  auto-checkout sessions are counted separately; a mixed manual/auto day is one
  present day and one auto-checkout day.
- Percentage = unique present days / calendar denominator * 100. Current-month
  denominator is the IST calendar day number (including today, even before
  03:00); past months use all calendar days including leap days. Future months
  have denominator zero and a null percentage, displayed/exported as
  `N/A (future month)`. The record cutoff and calendar denominator deliberately
  serve different purposes.
- Existing raw logs remain visible, with their original statuses and times.
  Open-session duration still runs to the report time. No attendance writes or
  migrations are needed. `daysWorked` remains as an alias for completed days.

## Workbook and runtime

GET `/api/attendance/admin/export` requires the same `SUPER_ADMIN` session as the
JSON endpoint. Both reject unauthorized requests before querying data. Filters:
`month`, `year`, `siteId`, `role`, `name`, `status`. Omitted date components default
to the current IST calendar month/year; invalid inputs receive HTTP 400.

Workbook: Attendance Summary, Detailed Logs, Applied Filters. Headers are bold,
rows frozen, widths bounded, and autofilters present even on empty sheets.
Times in Detailed Logs are explicitly IST. Filename:
`MECHWORKS_Attendance_YYYY_MM.xlsx`. Personal strings beginning with `= + - @`
(including after whitespace) are prefixed with an apostrophe and stored as
literal strings, never formula objects.

`exceljs-community` is a maintained ExcelJS continuation:
<https://github.com/xcybplx/exceljs-community>. Version 5.4 requires Node >=22.12;
this worktree was developed with Node 24.24.0 / npm 11.21.3 and Next 16.1.6.
Use Node >=22.12 for builds and hosting. Data and workbook are built in memory.
Next loads this server-only library through `serverExternalPackages` so its
unused optional S3 reader is not bundled or required at build time.
Very large monthly exports may require a later streaming/job implementation.
The scoped `readdir-glob` minimatch override selects a patched release for the
new XLSX dependency chain. It does not upgrade the app's unrelated dependencies.
Two separate requests use their own report timestamps and may observe intervening
attendance changes; parity means identical calculation for the same inputs/time.

## Browser and Android download

Browser: authenticated fetch, Blob URL, download anchor, delayed URL revocation.
Android: authenticated WebView fetch preserves the HttpOnly session; write binary
base64 to `Directory.Cache`, then invoke the native share/save chooser with the
file URI using Capacitor Filesystem and Share 8. Cache files may be removed by
the OS and are not automatically saved in public Downloads; the user chooses a
save/share target. Existing Android FileProvider configuration allows cache files.

Official references:
<https://capacitorjs.com/docs/v8/apis/filesystem> and
<https://capacitorjs.com/docs/v8/apis/share>.

An existing APK must be rebuilt after registering the plugins. For a review build:

```powershell
npm ci
npx cap sync android
cd android
.\gradlew.bat assembleDebug
```

Check the generated diff before committing: only Filesystem/Share plugin
registration belongs to this change. Do not copy local server URLs or unrelated
Android IDE/Gradle changes from the original checkout. Test authenticated export
on Android with a non-empty report, zero attendance, cancellation, and a missing
or expired session. Confirm Excel/LibreOffice can open the saved file. Browser
download, physical-device chooser behavior, Android build, and staging behavior
must be reported separately from automated Node tests; they are not implied by
passing workbook tests. Do not apply migrations or deploy for this feature.

## Verification commands

```powershell
npm run test:attendance
npm run lint -- next.config.mjs lib/attendance-report.js lib/attendance-export.js lib/attendance-download.js app/api/attendance/admin/route.js app/api/attendance/admin/export/route.js app/superadmin/attendance/page.js tests/attendance-report.test.js tests/attendance-export.test.js tests/attendance-download.test.js tests/attendance.postgres.test.js
npx prisma validate
npx prisma generate
npm run build
git diff --check
git status --short
```

Attendance database tests use disposable embedded PostgreSQL, never application
credentials. Prisma validation/generation do not apply migrations. When no local
application configuration exists, a syntactically valid localhost DATABASE_URL
can be used for schema/build checks; do not connect to staging or production.

## Verification results

These results cover the attendance/export implementation before the DOB
follow-up described below.

| Check | Result |
| --- | --- |
| Full attendance suite | 41 passed, 0 failed, 0 skipped; includes disposable PostgreSQL and real route handlers |
| ESLint, all changed JS/config/test files | Exit 0, no errors or warnings |
| Prisma validation / generation | Schema valid; Prisma Client 7.4.2 generated; no schema edits |
| `npm run build` | Exit 0; compiled successfully; 39/39 static pages generated; export route included |
| Built local server smoke check | JSON and export routes return 401 without a session, including malformed export filters |
| `npx cap sync android` | Passed; only Filesystem/Share registration changed in tracked Android files |
| Android debug build | BUILD SUCCESSFUL in 4m 8s; 233 tasks, 139 executed / 94 up-to-date |
| npm dependency audit | 61 existing advisories, matching base counts; no additional reports after scoped override |
| Git diff / status review | Original checkout preserved; no unrelated Android/config files, secrets, or schema changes in feature scope |

The production build used `DATABASE_URL` pointing to a nonexistent localhost
build-only database and these synthetic, nonfunctional ImageKit values:
`NEXT_PUBLIC_IMAGEKIT_PUBLIC_KEY=public_build_placeholder`,
`IMAGEKIT_PRIVATE_KEY=private_build_placeholder`, and
`NEXT_PUBLIC_IMAGEKIT_URL_ENDPOINT=https://ik.imagekit.io/build-placeholder`.
No `.env` was copied, and no application database or ImageKit service was used.
The existing Google font build fetch required network access.

Android Studio's bundled JDK 25 is incompatible with this Gradle version. The
successful build used an already installed JDK 21, with command-line options:

```powershell
.\gradlew.bat assembleDebug --no-daemon --max-workers=1 '-Dorg.gradle.jvmargs=-Xmx768m -XX:+UseSerialGC' '-Pkotlin.compiler.execution.strategy=in-process'
```

The default parallel Kotlin build exhausted local memory before this successful
retry. No JDK, Gradle, Android SDK, or Capacitor server configuration was changed.
Existing AGP/compileSdk and Gradle deprecation warnings remain.

Not performed: physical-device/emulator export flow, manual browser download,
Excel/LibreOffice GUI open, or staging checks. Automated tests cover binary
workbook readback, browser/native adapters, filters, and authorization; they do
not replace those end-to-end checks. This is ready for code review, with those
runtime checks still outstanding. The APK was built but not installed or deployed.

## Follow-up: direct DOB entry

The login DOB control now accepts numeric `DDMMYYYY` entry or `DD/MM/YYYY`
instead of opening the Android WebView's calendar. ISO autofill values are also
accepted. Calendar validation rejects incomplete or impossible dates and handles
leap years. The API still receives exactly the existing `DDMMYYYY` credential;
authentication and stored DOB hashes are unchanged. No native plugin is needed.

Focused checks: `node --test tests/login-dob.test.js` (2 passed). The login page,
helper, and tests are included in the follow-up lint check. Physical Android
keyboard interaction remains a manual check.

## Branch delivery

The implementation and task report are prepared for the authorized push to
`feature/ERP-103-104-attendance-summary-export`.
See [ERP-103 / ERP-104 implementation report](ERP-103-104-implementation-report.md)
for task scope, video-link status, and delivery limitations.

Attendance tests were rerun on 30 December 2026: 41 passed, 0 failed,
0 skipped. DOB tests: 2 passed, 0 failed. These checks used disposable
PostgreSQL and did not apply migrations to the application database.
