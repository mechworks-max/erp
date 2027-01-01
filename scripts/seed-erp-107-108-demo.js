// Does not load .env. Only an explicitly configured, dedicated local demo DB is accepted.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { localDemo } from "./erp-107-108-local.js";
import { performExpenseAction } from "../lib/expense-actions.js";
const db = localDemo();
try {
    if (process.argv.includes("--init")) {
        const { rows } = await db.pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public'");
        if (rows.length) throw new Error("Initialization requires an empty dedicated demo database");
        await mkdir("tmp",{recursive:true});
        const baseline = execFileSync("git",["show","8589004:prisma/schema.prisma"],{encoding:"utf8"});
        await writeFile("tmp/erp107108-baseline.prisma",baseline);
        const ddl = execFileSync(process.execPath,["node_modules/prisma/build/index.js","migrate","diff","--from-empty","--to-schema","tmp/erp107108-baseline.prisma","--script"],{encoding:"utf8",stdio:["ignore","pipe","pipe"]});
        const audit = await readFile("prisma/migrations/20261231090000_erp106_expense_action_history/migration.sql","utf8");
        const vouchers = await readFile("prisma/migrations/20270101090000_erp107_108_payment_vouchers/migration.sql","utf8");
        const client = await db.pool.connect();
        try { await client.query("BEGIN"); await client.query(ddl); await client.query(audit.slice(audit.indexOf("CREATE FUNCTION"))); await client.query(vouchers); await client.query("COMMIT"); }
        catch(e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
        console.log("Initialized empty synthetic demo database from integrated baseline plus additive voucher migration.");
    }
    const dob = process.env.ERP107108_DEMO_DOB;
    if (!/^\d{8}$/.test(dob || "")) throw new Error("Set ERP107108_DEMO_DOB to an eight-digit synthetic DDMMYYYY login credential; it will not be printed");
    const existing = await db.prisma.project.findFirst({where:{name:"ERP107108 SYNTHETIC DEMO"}});
    if (existing) { console.log("Demo already exists. Existing records and financial outcomes were preserved. Use a fresh dedicated database to restart."); }
    else {
        const hash = await bcrypt.hash(dob,10);
        const manifest = await db.prisma.$transaction(async tx => {
            const admin = await tx.user.create({data:{phone:"9901071001",name:"SYNTHETIC Voucher Admin",dob:hash,role:"SUPER_ADMIN"}});
            const pm = await tx.user.create({data:{phone:"9901071002",name:"SYNTHETIC Voucher PM",dob:hash,role:"PROJECT_MANAGER"}});
            const supervisor = await tx.user.create({data:{phone:"9901071003",name:"SYNTHETIC Submitter",dob:hash,role:"SUPERVISOR"}});
            const project = await tx.project.create({data:{name:"ERP107108 SYNTHETIC DEMO",budget:100000,expense_heads:["Labour","Materials"],managers:{connect:{id:pm.id}}}});
            const overrideProject = await tx.project.create({data:{name:"ERP107108 SYNTHETIC OVERRIDE",budget:0,expense_heads:["Labour"]}});
            const sites = [];
            for (const label of ["A","B"]) sites.push(await tx.site.create({data:{name:`SYNTHETIC Site ${label}`,permanent_code:`DEMO-${label}`,latitude:0,longitude:0,createdBy:admin.id}}));
            const workers = [];
            for (const label of ["A","B"]) workers.push(await tx.worker.create({data:{name:`SYNTHETIC Worker ${label}`}}));
            const requests = [];
            for (const [label,status,amount] of [["DEMO-107-001","PENDING_PM",5000],["DEMO-107-002","PENDING_ADMIN",8500],["DEMO-107-003","APPROVED",3200],["DEMO-107-004","REJECTED",1500],["DEMO-107-005","PENDING_PM",500],["DEMO-108-001","APPROVED",1200],["DEMO-MISSING","APPROVED",100],["DEMO-MULTIPLE","PENDING_PM",100],["DEMO-LEGACY-INCOMPLETE","PAID",100]]) {
                const multi = label === "DEMO-MULTIPLE";
                const r = await tx.paymentRequest.create({data:{status,total_amount:amount,project_id:label === "DEMO-107-005" ? overrideProject.id:project.id,supervisor_id:supervisor.id,
                    materials:{create:Array.from({length:multi?2:1},(_,i) => ({name:"Labour",quantity:1,unit_price:multi?amount/2:amount,description:label,worker_id:label === "DEMO-MISSING" || label === "DEMO-LEGACY-INCOMPLETE" ? null:workers[i].id}))}}});
                requests.push({label,id:r.id,status});
            }
            return {adminId:admin.id,pmId:pm.id,siteIds:sites.map(s=>s.id),requests};
        });
        await writeFile("tmp/erp107108-demo-manifest.json",JSON.stringify(manifest,null,2));
        console.log("Created isolated synthetic fixtures; IDs in tmp/erp107108-demo-manifest.json. No credentials printed.");
    }
    // Resume safely if the seed was interrupted after fixture creation.
    const admin = await db.prisma.user.findUnique({where:{phone:"9901071001"}});
    const sample = await db.prisma.paymentRequest.findFirst({where:{materials:{some:{description:"DEMO-108-001"}}}});
    if (sample?.status === "APPROVED") {
        const site = await db.prisma.site.findUnique({where:{permanent_code:"DEMO-A"}});
        await performExpenseAction(db.prisma,admin,[sample.id],"mark-paid",{payment:{idempotencyKey:randomUUID(),confirmedExternalPayment:true,siteId:site.id,expenseHead:"Labour",paymentDate:new Date(Date.now()+330*60000).toISOString().slice(0,10),reference:"SYNTHETIC-ALREADY-PAID"}});
        console.log("DEMO-108-001 paid through the supported transactional service.");
    }
    console.log("Month rollover is verified with explicit UTC instants in the database test suite; no historical voucher issuance was fabricated.");
} catch(error) { console.error("Demo seed failed:",error.message.replace(/postgres(?:ql)?:\/\/\S+/gi,"[redacted]")); process.exitCode=1; }
finally { await db.close(); }
