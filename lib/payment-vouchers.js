import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { ExpenseActionError } from "./expense-action-error.js";

export const paymentActions = new Set(["mark-paid", "approve-and-pay", "direct-approve-and-pay"]);
export function voucherPeriod(now = new Date()) {
    return new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 7).replace("-", "/");
}
export function paymentInput(body) {
    const p = body.payment;
    if (!p || typeof p !== "object" || Array.isArray(p) || p.confirmedExternalPayment !== true)
        throw new ExpenseActionError("Confirm that payment was completed externally. No funds are transferred by this action.");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(p.idempotencyKey || ""))
        throw new ExpenseActionError("A valid payment retry key is required");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.paymentDate || "") || Number.isNaN(Date.parse(p.paymentDate)) || new Date(p.paymentDate).toISOString().slice(0,10) !== p.paymentDate)
        throw new ExpenseActionError("Enter a valid external payment date");
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0,10);
    if (p.paymentDate > today) throw new ExpenseActionError("External payment date cannot be in the future");
    if (typeof p.siteId !== "string" || !/^[0-9a-f-]{36}$/i.test(p.siteId)) throw new ExpenseActionError("Select a valid site");
    if (typeof p.expenseHead !== "string" || !p.expenseHead.trim() || p.expenseHead.length > 100)
        throw new ExpenseActionError("Select a valid expense head");
    if (typeof p.reference !== "string" || !p.reference.trim() || p.reference.length > 200)
        throw new ExpenseActionError("Enter the external payment reference (maximum 200 characters)");
    if (p.currency != null && p.currency !== "INR") throw new ExpenseActionError("Only INR payments are supported by the existing expense workflow");
    return { idempotencyKey: p.idempotencyKey.toLowerCase(), paymentDate: p.paymentDate, siteId: p.siteId.toLowerCase(),
        expenseHead: p.expenseHead.trim(), reference: p.reference.trim(), currency: "INR" };
}

export function paymentFingerprint(ids, action, payment, remarks, actorId, overrideBudget) {
    return createHash("sha256").update(JSON.stringify({ ids, action, payment, remarks, actorId, overrideBudget: !!overrideBudget })).digest("hex");
}

export async function paymentReplay(tx, requests, payment, fingerprint) {
    const vouchers = await tx.paymentVoucher.findMany({ where: {
        OR: [{ request_id: { in: requests.map(r => r.id) } }, { batch_key: payment.idempotencyKey }]
    }, orderBy: { request_id: "asc" } });
    if (!vouchers.length) return null;
    if (vouchers.length !== requests.length || requests.some(r => r.status !== "PAID") ||
        vouchers.some(v => v.fingerprint !== fingerprint || v.batch_key !== payment.idempotencyKey))
        throw new ExpenseActionError("Payment already recorded with different details. Refresh and view the existing voucher.", 409);
    return vouchers;
}

export async function createPaymentVoucher(tx, request, user, action, payment, fingerprint, remarks) {
    // Recipient is derived from every line, never inferred from the submitter.
    const workerIds = [...new Set(request.materials.map(m => m.worker_id))];
    if (!request.materials.length || workerIds.includes(null) || workerIds.includes(undefined))
        throw new ExpenseActionError(`Request ${request.id}: payment recipient is missing. A verified worker mapping is required; vendor mapping is not configured.`);
    if (workerIds.length !== 1) throw new ExpenseActionError(`Request ${request.id}: multiple recipients require an approved splitting rule before payment.`);
    const [worker, site, project] = await Promise.all([
        tx.worker.findUnique({ where: { id: workerIds[0] } }),
        tx.site.findUnique({ where: { id: payment.siteId } }),
        tx.project.findUnique({ where: { id: request.project_id } })
    ]);
    if (!worker?.name) throw new ExpenseActionError(`Request ${request.id}: verified worker not found`);
    if (!site || site.status !== "ACTIVE" || !/^[A-Z0-9][A-Z0-9-]{0,39}$/.test(site.permanent_code || ""))
        throw new ExpenseActionError("Select an active site with an administrator-configured permanent code");
    if (!project?.expense_heads.includes(payment.expenseHead)) throw new ExpenseActionError(`Request ${request.id}: select an expense head configured on its project`);
    if (!new Prisma.Decimal(request.total_amount).greaterThan(0)) throw new ExpenseActionError("Payment amount must be positive");
    // Use one database issuance instant for both numbering and the snapshot.
    // A transaction spanning midnight must not mix its start month with issuance.
    const [{ issued_at: issuedAt }] = await tx.$queryRaw`SELECT clock_timestamp()::timestamptz(3) AS issued_at`;
    const period = voucherPeriod(issuedAt);
    const [sequence] = await tx.$queryRaw`
        INSERT INTO voucher_sequences (period, last_serial) VALUES (${period}, 1)
        ON CONFLICT (period) DO UPDATE SET last_serial = voucher_sequences.last_serial + 1
        RETURNING last_serial`;
    const serial = sequence.last_serial;
    return tx.paymentVoucher.create({ data: {
        number: `${period}/${site.permanent_code}/${String(serial).padStart(4, "0")}`,
        request_id: request.id, payment_date: new Date(`${payment.paymentDate}T00:00:00Z`),
        recipient_id: worker.id, recipient_type: "WORKER", recipient_name: worker.name,
        project_id: project.id, project_name: project.name, site_id: site.id, site_name: site.name,
        site_code: site.permanent_code, expense_head: payment.expenseHead,
        amount: request.total_amount, currency: payment.currency, actor_id: user.id,
        payment_reference: payment.reference, remarks, action, batch_key: payment.idempotencyKey,
        fingerprint, period, serial, created_at: issuedAt
    } });
}

export async function requireVoucherAdmin(prisma, authenticated) {
    if (!authenticated) throw new ExpenseActionError("Unauthorized", 401);
    const user = await prisma.user.findUnique({ where: { id: authenticated.id } });
    if (user?.role !== "SUPER_ADMIN") throw new ExpenseActionError("Unauthorized role", 403);
    return user;
}

export function voucherFilters(params) {
    const positive = (name, fallback) => {
        const raw = params.get(name);
        if (raw === null || raw === "") return fallback;
        if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new ExpenseActionError(`Invalid ${name}`);
        return Number(raw);
    };
    const page = positive("page", 1), pageSize = Math.min(positive("pageSize", 25), 100);
    const where = {};
    if (params.get("month")) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(params.get("month"))) throw new ExpenseActionError("Invalid month");
        const start = new Date(`${params.get("month")}-01T00:00:00Z`), end = new Date(start);
        end.setUTCMonth(end.getUTCMonth() + 1);
        where.payment_date = { gte: start, lt: end };
    }
    for (const [param, field] of [["number","number"],["recipient","recipient_name"],["site","site_name"],["expenseHead","expense_head"]]) {
        if (params.get(param)) where[field] = { contains: params.get(param).slice(0,200), mode: "insensitive" };
    }
    const projectId = positive("project", undefined);
    if (projectId) where.project_id = projectId;
    const requestId = positive("requestId", undefined);
    if (requestId) where.request_id = requestId;
    return { where, skip: (page - 1) * pageSize, take: pageSize, page, pageSize };
}
