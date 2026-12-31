// Real local app + PostgreSQL review. Never uses a remote DATABASE_URL.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile, writeFile, access, unlink, open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = join(root, 'tmp/erp106-review');
const keep = process.argv.includes('--keep-running');
const prepareOnly = process.argv.includes('--prepare-only');
const connection = process.env.ERP106_REVIEW_DATABASE_URL || 'postgresql://postgres:erp106_local_review@127.0.0.1:55437/erp106_review';
const url = new URL(connection);
if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' || url.pathname !== '/erp106_review' || url.search || url.hash) {
    throw new Error('Review requires 127.0.0.1 and a dedicated database named erp106_review, without query parameters.');
}
const port = Number(process.env.ERP106_REVIEW_PORT || 3107);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid review port');
const base = `http://127.0.0.1:${port}`;
const runId = new Date().toISOString().replaceAll(/[:.]/g, '-') + '-' + randomUUID().slice(0, 6);
const evidence = join(root, 'docs/evidence/erp106-live', runId);
const exists = p => access(p).then(() => true, () => false);
const listening = p => new Promise(resolve => {
    const s = net.createConnection({ host: '127.0.0.1', port: p });
    const done = value => { s.destroy(); resolve(value); };
    s.once('connect', () => done(true)); s.once('error', () => done(false)); s.setTimeout(1000, () => done(false));
});
async function waitPort(p) {
    for (let i = 0; i < 100; i++) {
        if (await listening(p)) return;
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`Local service did not start on ${p}`);
}
async function launch(file, args, name, env = process.env) {
    const out = await open(join(scratch, `${name}-out.log`), 'a');
    const err = await open(join(scratch, `${name}-error.log`), 'a');
    const child = spawn(file, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', out.fd, err.fd] });
    await out.close(); await err.close();
    return child;
}

await mkdir(scratch, { recursive: true });
await mkdir(evidence, { recursive: true });
if (await listening(port)) throw new Error(`Port ${port} is occupied. Choose ERP106_REVIEW_PORT; existing servers are never stopped.`);
let databaseProcess, appProcess, prisma, prismaPool, pgBin, completed = false;
try {
    const dbPort = Number(url.port || 5432);
    if (!await listening(dbPort)) {
        pgBin = process.env.ERP106_POSTGRES_BIN || (process.platform === 'win32' ? 'C:/Program Files/PostgreSQL/18/bin' : '');
        if (!pgBin) throw new Error('Start the dedicated local PostgreSQL instance or set ERP106_POSTGRES_BIN.');
        const suffix = process.platform === 'win32' ? '.exe' : '';
        const data = join(scratch, 'pgdata');
        if (!await exists(join(data, 'PG_VERSION'))) {
            const password = join(scratch, 'init-password.txt');
            await writeFile(password, decodeURIComponent(url.password) + '\n', { mode: 0o600 });
            try {
                await exec(join(pgBin, 'initdb' + suffix), ['-D', data, '-U', decodeURIComponent(url.username), '-A', 'scram-sha-256', '--pwfile', password, '--no-locale', '-E', 'UTF8'], { windowsHide: true });
            } finally { await unlink(password); }
        }
        databaseProcess = await launch(join(pgBin, 'postgres' + suffix), ['-D', data, '-h', '127.0.0.1', '-p', String(dbPort)], 'postgres');
        await waitPort(dbPort);
    }
    const maintenance = new URL(connection); maintenance.pathname = '/postgres';
    const admin = new pg.Pool({ connectionString: maintenance.href });
    try {
        for (let attempt = 0; ; attempt++) {
            try { await admin.query('SELECT 1'); break; }
            catch (error) {
                if (attempt >= 99 || !['57P03', 'ECONNREFUSED', 'ECONNRESET'].includes(error.code)) throw error;
                await new Promise(r => setTimeout(r, 200));
            }
        }
        if (!(await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', ['erp106_review'])).rowCount) await admin.query('CREATE DATABASE erp106_review');
    } finally { await admin.end(); }
    const pool = new pg.Pool({ connectionString: connection });
    try {
        const marker = (await pool.query("SELECT to_regclass('public.erp106_review_metadata') AS marker")).rows[0].marker;
        if (!marker) {
            const tables = await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public'");
            if (tables.rowCount) throw new Error('Database has tables without the review marker; refusing to change it.');
            const schema = (await readFile(join(root, 'prisma/schema.prisma'), 'utf8'))
                .replace(/model PaymentActionLog \{[\s\S]*?\n\}/, '')
                .replace(/^\s*(expense_actions|action_history|action_version)\s+[^\r\n]*/gm, '');
            const baseline = join(scratch, 'baseline.prisma');
            await writeFile(baseline, schema);
            const engine = process.env.PRISMA_SCHEMA_ENGINE_BINARY || join(root, '../erp/node_modules/@prisma/engines/schema-engine-windows.exe');
            const env = { ...process.env, DATABASE_URL: connection, ...(await exists(engine) ? { PRISMA_SCHEMA_ENGINE_BINARY: engine } : {}) };
            const { stdout } = await exec(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'diff', '--from-empty', '--to-schema', baseline, '--script'], { cwd: root, env, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
            const migration = await readFile(join(root, 'prisma/migrations/20261231090000_erp106_expense_action_history/migration.sql'), 'utf8');
            await pool.query('BEGIN;\n' + stdout + '\n' + migration + "\nCREATE TABLE erp106_review_metadata (fixture_tag text NOT NULL); INSERT INTO erp106_review_metadata VALUES ('ERP106_LOCAL_REVIEW_V1'); COMMIT;");
        } else {
            const tag = (await pool.query('SELECT fixture_tag FROM erp106_review_metadata')).rows;
            if (tag.length !== 1 || tag[0].fixture_tag !== 'ERP106_LOCAL_REVIEW_V1') throw new Error('Unrecognized review database marker');
        }
    } finally { await pool.end(); }
    prismaPool = new pg.Pool({ connectionString: connection });
    prismaPool.on('error', error => console.error('Local review pool error:', error.code));
    prisma = new PrismaClient({ adapter: new PrismaPg(prismaPool) });
    const accounts = {};
    for (const [key, phone, role] of [['admin', '9000000101', 'SUPER_ADMIN'], ['manager', '9000000102', 'PROJECT_MANAGER'], ['submitter', '9000000103', 'SUPERVISOR'], ['outsider', '9000000104', 'SUPERVISOR']]) {
        const data = { name: `ERP106 TEST ${key}`, role, dob: await bcrypt.hash('01011990', 10) };
        const user = await prisma.user.upsert({ where: { phone }, create: { ...data, phone }, update: data });
        accounts[key] = { id: user.id, phone, dob: '01011990', role, name: data.name };
    }
    const expenses = {};
    for (const [key, status, budget] of [['reject', 'PENDING_PM', 1000], ['direct', 'PENDING_PM', 1000], ['budget', 'PENDING_PM', 25], ['paid', 'APPROVED', 1000], ['unauthorized', 'PENDING_PM', 1000]]) {
        const project = await prisma.project.create({ data: { name: `[ERP106 TEST] ${key} ${runId}`.slice(0, 100), budget, managers: { connect: { id: accounts.manager.id } } } });
        const request = await prisma.paymentRequest.create({ data: { project_id: project.id, supervisor_id: accounts.submitter.id, pm_id: status === 'APPROVED' ? accounts.manager.id : null, status, total_amount: 100,
            materials: { create: { name: `ERP106 TEST ${key} item`, quantity: 1, unit_price: 100 } } } });
        expenses[key] = { id: request.id, projectId: project.id, projectName: project.name, initialStatus: status, amount: 100, budget };
    }
    const fixtures = { runId, base, accounts, expenses, database: { host: url.hostname, port: dbPort, name: 'erp106_review' } };
    await writeFile(join(scratch, 'fixtures.json'), JSON.stringify(fixtures, null, 2));
    await writeFile(join(evidence, 'test-data.json'), JSON.stringify(fixtures, null, 2));
    const env = { ...process.env, DATABASE_URL: connection, JWT_SECRET: 'erp106-isolated-review-only', NEXT_PUBLIC_IMAGEKIT_PUBLIC_KEY: 'synthetic-public', IMAGEKIT_PRIVATE_KEY: 'synthetic-private', NEXT_PUBLIC_IMAGEKIT_URL_ENDPOINT: 'https://ik.imagekit.io/synthetic', NEXT_PUBLIC_APP_URL: base };
    if (process.argv.includes('--build') || !await exists(join(root, '.next/BUILD_ID'))) {
        const engine = join(root, '../erp/node_modules/@prisma/engines/schema-engine-windows.exe');
        if (!env.PRISMA_SCHEMA_ENGINE_BINARY && await exists(engine)) env.PRISMA_SCHEMA_ENGINE_BINARY = engine;
        console.log('Building the local review app with isolated test settings...');
        await exec(process.execPath, [require.resolve('prisma/build/index.js'), 'generate'], { cwd: root, env, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
        await exec(process.execPath, [require.resolve('next/dist/bin/next'), 'build', '--webpack'], { cwd: root, env, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    }
    appProcess = await launch(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)], 'app', env);
    await waitPort(port);
    console.log(`Local review app: ${base}\nTest accounts and expense IDs: ${join(scratch, 'fixtures.json')}\nEvidence: ${evidence}`);
    const cache = resolve(root, '../.verification/pw-browsers');
    if (!process.env.PLAYWRIGHT_BROWSERS_PATH && await exists(cache)) process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
    if (!prepareOnly) {
        const { runReview } = await import('./erp106-review-browser.mjs');
        await runReview({ fixtures, evidence, prisma });
    }
    completed = true;
    if (keep || prepareOnly) {
        await writeFile(join(scratch, 'services.json'), JSON.stringify({ appPid: appProcess.pid, postgresPid: databaseProcess?.pid || null, base, pgData: join(scratch, 'pgdata') }, null, 2));
        console.log('Review services remain running for manual checks. Keep this terminal open; run review:erp106:stop in another terminal when finished.');
    }
} finally {
    await prisma?.$disconnect();
    if (prismaPool && !prismaPool.ended) await prismaPool.end();
    if (!completed || (!keep && !prepareOnly)) {
        if (appProcess) {
            if (process.platform === 'win32') await exec('taskkill', ['/PID', String(appProcess.pid), '/T', '/F'], { windowsHide: true }).catch(() => {});
            else appProcess.kill('SIGTERM');
        }
        if (databaseProcess && pgBin) await exec(join(pgBin, process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl'), ['-D', join(scratch, 'pgdata'), '-m', 'fast', '-w', 'stop'], { windowsHide: true }).catch(() => {});
    }
}
