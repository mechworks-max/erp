import pg from "pg";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
export function localDemo() {
    if (process.env.ERP107108_DEMO !== "true") throw new Error("Set ERP107108_DEMO=true for isolated synthetic data only");
    const raw = process.env.DATABASE_URL;
    if (!raw) throw new Error("Set DATABASE_URL to the dedicated loopback erp107108_demo database");
    const url = new URL(raw);
    if (!["postgres:","postgresql:"].includes(url.protocol) || !["127.0.0.1","localhost"].includes(url.hostname) || url.pathname !== "/erp107108_demo" || url.search || url.hash)
        throw new Error("Only the dedicated loopback erp107108_demo database is permitted; production and remote databases are refused");
    const pool = new pg.Pool({ connectionString: raw });
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    return { pool, prisma, close: async () => { await prisma.$disconnect(); if (!pool.ended) await pool.end(); } };
}
