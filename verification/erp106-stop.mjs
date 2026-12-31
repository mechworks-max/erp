import { readFile, unlink } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const file = join(root, 'tmp/erp106-review/services.json');
const services = JSON.parse(await readFile(file, 'utf8'));
const port = Number(new URL(services.base).port);
if (!Number.isSafeInteger(services.appPid) || services.appPid <= 0 || !Number.isInteger(port)) throw new Error('Invalid review service metadata');
if (process.platform === 'win32') {
    const script = `
        $task = Get-CimInstance Win32_Process -Filter "ProcessId = $env:ERP106_REVIEW_PID"
        if ($null -ne $task) {
            $expected = Join-Path $env:ERP106_REVIEW_ROOT 'node_modules\\next\\dist\\bin\\next'
            if (!$task.CommandLine.Contains($expected) -or !$task.CommandLine.Contains('--port ' + $env:ERP106_REVIEW_PORT)) { throw 'PID no longer belongs to the review app; refusing to stop it.' }
            taskkill /PID $env:ERP106_REVIEW_PID /T /F
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
    `;
    await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, env: { ...process.env, ERP106_REVIEW_PID: String(services.appPid), ERP106_REVIEW_PORT: String(port), ERP106_REVIEW_ROOT: root } });
} else {
    const { stdout } = await exec('ps', ['-p', String(services.appPid), '-o', 'args=']).catch(() => ({ stdout: '' }));
    if (stdout) {
        if (!stdout.includes(root) || !stdout.includes(`--port ${port}`)) throw new Error('PID no longer belongs to the review app');
        process.kill(services.appPid, 'SIGTERM');
    }
}
if (services.postgresPid) {
    const bin = process.env.ERP106_POSTGRES_BIN || 'C:/Program Files/PostgreSQL/18/bin';
    const command = join(bin, process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl');
    const data = join(root, 'tmp/erp106-review/pgdata');
    const running = await exec(command, ['-D', data, 'status'], { windowsHide: true }).then(() => true, error => {
        if (error.code === 3) return false;
        throw error;
    });
    if (running) await exec(command, ['-D', data, '-m', 'fast', '-w', 'stop'], { windowsHide: true });
}
await unlink(file);
console.log('Review services stopped. Test data and evidence are retained.');
