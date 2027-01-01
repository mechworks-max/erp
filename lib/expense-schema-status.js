// Metadata only. The caller can run this inside a READ ONLY transaction.
export const expenseMigrations = [
    "20261231090000_erp106_expense_action_history",
    "20270101090000_erp107_108_payment_vouchers",
];

const requiredColumns = {
    payment_requests: ["id", "status", "total_amount", "action_version"],
    sites: ["id", "name", "permanent_code"],
    payment_action_logs: ["id", "request_id", "version", "action", "previous_status", "new_status", "remarks", "actor_id", "actor_role", "created_at", "budget_override", "details"],
    payment_vouchers: ["id", "number", "request_id", "payment_date", "recipient_id", "recipient_type", "recipient_name", "project_id", "project_name", "site_id", "site_name", "site_code", "expense_head", "amount", "currency", "actor_id", "payment_reference", "remarks", "action", "batch_key", "fingerprint", "period", "serial", "created_at"],
    voucher_sequences: ["period", "last_serial"],
};
const requiredTriggers = {
    payment_action_logs_immutable: "payment_action_logs",
    payment_vouchers_immutable: "payment_vouchers",
    sites_permanent_code_immutable: "sites",
};

export async function inspectExpenseSchema(client) {
    const { rows: columns } = await client.query(`
        SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`,
    [[...Object.keys(requiredColumns), "_prisma_migrations"]]);
    const tables = new Map();
    for (const { table_name: table, column_name: column } of columns) {
        if (!tables.has(table)) tables.set(table, new Set());
        tables.get(table).add(column);
    }
    const missingTables = Object.keys(requiredColumns).filter(table => !tables.has(table));
    const missingColumns = Object.entries(requiredColumns).flatMap(([table, required]) =>
        tables.has(table) ? required.filter(column => !tables.get(table).has(column)).map(column => `${table}.${column}`) : []);
    const { rows: triggers } = await client.query(`
        SELECT t.tgname AS name, c.relname AS table_name
        FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema() AND NOT t.tgisinternal AND t.tgenabled <> 'D'
        AND t.tgname = ANY($1::text[])`, [Object.keys(requiredTriggers)]);
    const missingTriggers = Object.entries(requiredTriggers).filter(([name, table]) =>
        !triggers.some(trigger => trigger.name === name && trigger.table_name === table)).map(([name]) => name);
    let migrationHistory = "untracked", pendingMigrations = [...expenseMigrations], failedMigrations = [];
    if (tables.has("_prisma_migrations")) {
        migrationHistory = "tracked";
        const { rows } = await client.query(`
            SELECT migration_name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back
            FROM _prisma_migrations WHERE migration_name = ANY($1::text[])`, [expenseMigrations]);
        pendingMigrations = expenseMigrations.filter(name => !rows.some(row => row.migration_name === name && row.finished && !row.rolled_back));
        failedMigrations = rows.filter(row => !row.finished && !row.rolled_back).map(row => row.migration_name);
    }
    return {
        ready: !missingTables.length && !missingColumns.length && !missingTriggers.length && !failedMigrations.length
            && (migrationHistory === "untracked" || !pendingMigrations.length),
        missingTables, missingColumns, missingTriggers, migrationHistory, pendingMigrations, failedMigrations,
    };
}
