import nextEnv from "@next/env";
import pg from "pg";
import { inspectExpenseSchema } from "../lib/expense-schema-status.js";

// Match `next dev` environment precedence, including shell DATABASE_URL overrides.
const { loadedEnvFiles } = nextEnv.loadEnvConfig(process.cwd(), true, { info() {}, error() {} });
const raw = process.env.DATABASE_URL;
if (!raw) {
    console.error("DATABASE_URL is not configured. No database operation was performed.");
    process.exitCode = 1;
} else {
    let pool;
    try {
        const url = new URL(raw);
        const target = ["localhost", "127.0.0.1"].includes(url.hostname) ? "loopback" : "remote";
        pool = new pg.Pool({ connectionString: raw, max: 1, connectionTimeoutMillis: 10000, query_timeout: 10000 });
        const client = await pool.connect();
        let status;
        try {
            await client.query("BEGIN READ ONLY");
            status = await inspectExpenseSchema(client);
            await client.query("ROLLBACK");
        } finally { client.release(); }
        console.log(JSON.stringify({ checkedAt: new Date().toISOString(), target,
            configurationFiles: loadedEnvFiles.map(file => file.path), readOnly: true, ...status }, null, 2));
        if (!status.ready) {
            console.error("Database schema is behind or incomplete. Prisma generate updates the client only; it does not apply migrations.");
            console.error("Confirm the intended database and review the pending SQL in prisma/migrations before applying migrations. No database changes were made.");
            process.exitCode = 1;
        }
    } catch {
        // Drivers may include connection details in errors. Keep them out of diagnostic output.
        console.error("Schema check could not connect or inspect metadata. Check configuration, access and connectivity. No database changes were made.");
        process.exitCode = 1;
    } finally { if (pool) await pool.end(); }
}
