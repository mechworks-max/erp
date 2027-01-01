import { Prisma } from "@prisma/client";
import { ExpenseActionError } from "./expense-action-error.js";
export { ExpenseActionError } from "./expense-action-error.js";
import { paymentActions, paymentInput, paymentFingerprint, paymentReplay, createPaymentVoucher } from "./payment-vouchers.js";

export function parseExpenseIds(value) {
    const parts = String(value).split(",").map(s => s.trim());
    if (parts.some(s => !/^[1-9]\d*$/.test(s) || !Number.isSafeInteger(Number(s)))) {
        throw new ExpenseActionError("Invalid IDs");
    }
    return [...new Set(parts.map(Number))].sort((a, b) => a - b);
}

export function expenseHistoryScope(user) {
    if (user?.role === "SUPER_ADMIN") return {};
    if (user?.role === "PROJECT_MANAGER") return {
        OR: [{ supervisor_id: user.id }, { project: { managers: { some: { id: user.id } } } }]
    };
    if (user?.role === "SUPERVISOR") return { supervisor_id: user.id };
    throw new ExpenseActionError("Unauthorized", 403);
}

export async function getExpenseHistory(prisma, authenticated, ids) {
    if (!authenticated) throw new ExpenseActionError("Unauthorized", 401);
    const user = await prisma.user.findUnique({ where: { id: authenticated.id } });
    const scope = expenseHistoryScope(user);
    const visible = await prisma.paymentRequest.findMany({ where: { id: { in: ids }, ...scope }, select: { id: true } });
    if (visible.length !== ids.length) throw new ExpenseActionError("Expense not found", 404);
    return prisma.paymentActionLog.findMany({
        where: { request_id: { in: ids } }, orderBy: [{ created_at: "asc" }, { id: "asc" }]
    });
}

function remarksFrom(body) {
    if (body.remarks != null && typeof body.remarks !== "string") {
        throw new ExpenseActionError("Remarks must be text");
    }
    return body.remarks?.trim() || null;
}

function requireRemarks(remarks) {
    if (!remarks) throw new ExpenseActionError("Remarks are required for this action");
}

async function record(tx, request, user, action, status, remarks, override = false, details = undefined, changes = {}) {
    const version = request.action_version + 1;
    const updated = await tx.paymentRequest.updateMany({
        where: { id: request.id, status: request.status, action_version: request.action_version },
        data: { action_version: version, status, ...changes }
    });
    if (updated.count !== 1) throw new ExpenseActionError("Expense changed; refresh and try again", 409);
    await tx.paymentActionLog.create({ data: {
        request_id: request.id, version, action,
        previous_status: request.status, new_status: status,
        remarks, actor_id: user.id, actor_role: user.role,
        budget_override: override, details
    } });
}

async function budgetChecks(tx, requests, body, remarks) {
    const overrides = new Set();
    const projectIds = [...new Set(requests.map(r => r.project_id))].sort((a, b) => a - b);
    for (const projectId of projectIds) {
        const project = await tx.project.findUnique({ where: { id: projectId } });
        if (project?.budget == null) continue;
        const committed = await tx.paymentRequest.aggregate({
            where: { project_id: projectId, status: { in: ["PENDING_ADMIN", "APPROVED", "PAID"] } },
            _sum: { total_amount: true }
        });
        const spent = new Prisma.Decimal(committed._sum.total_amount || 0);
        const adding = requests.filter(r => r.project_id === projectId && r.status === "PENDING_PM")
            .reduce((sum, r) => sum.plus(r.total_amount), new Prisma.Decimal(0));
        const budget = new Prisma.Decimal(project.budget);
        if (spent.plus(adding).greaterThan(budget)) {
            if (body.overrideBudget !== true) throw new ExpenseActionError("BUDGET_EXCEEDED", 409, {
                message: "Approving these requests will exceed the project's allocated budget.",
                allocatedBudget: budget.toNumber(), currentExpenses: spent.toNumber(),
                approvingAmount: adding.toNumber(), remainingBudget: budget.minus(spent).toNumber(),
                amountExceeded: spent.plus(adding).minus(budget).toNumber()
            });
            requireRemarks(remarks);
            overrides.add(projectId);
        }
    }
    return overrides;
}

// All state checks, status changes and audit inserts share one serializable
// transaction. A conflict is returned to the caller; it is never silently retried.
export async function performExpenseAction(prisma, authenticatedUser, ids, action, body = {}) {
    if (!authenticatedUser) throw new ExpenseActionError("Unauthorized", 401);
    const remarks = remarksFrom(body);
    const paying = paymentActions.has(action);
    if (body.overrideBudget != null && typeof body.overrideBudget !== "boolean") {
        throw new ExpenseActionError("overrideBudget must be a boolean");
    }
    try {
        return await prisma.$transaction(async tx => {
            const user = await tx.user.findUnique({ where: { id: authenticatedUser.id } });
            if (!user || !["PROJECT_MANAGER", "SUPER_ADMIN"].includes(user.role)) {
                throw new ExpenseActionError("Unauthorized role", 403);
            }
            if (paying && user.role !== "SUPER_ADMIN") {
                throw new ExpenseActionError("Only Super Admin can mark requests as paid", 403);
            }
            const requests = await tx.paymentRequest.findMany({
                where: { id: { in: ids } }, include: { materials: true }, orderBy: { id: "asc" }
            });
            if (requests.length !== ids.length || !requests.length) throw new ExpenseActionError("Requests not found", 404);
            const payment = paying ? paymentInput(body) : null;
            const fingerprint = paying ? paymentFingerprint(ids, action, payment, remarks, user.id, body.overrideBudget) : null;
            if (paying) {
                const existing = await paymentReplay(tx, requests, payment, fingerprint);
                if (existing) return { success: true, requestIds: ids, newStatus: "PAID", vouchers: existing, replayed: true };
            }
            if (action === "approve-partial") {
                if (ids.length !== 1 || user.role !== "PROJECT_MANAGER") throw new ExpenseActionError("Unauthorized role", 403);
                return partialDecision(tx, user, requests[0], body, remarks);
            }
            const allowed = action === "approve"
                ? (user.role === "PROJECT_MANAGER" ? ["PENDING_PM"] : ["PENDING_PM", "PENDING_ADMIN"])
                : action === "reject"
                    ? (user.role === "PROJECT_MANAGER" ? ["PENDING_PM"] : ["PENDING_ADMIN", "APPROVED"])
                    : action === "mark-paid" ? ["APPROVED"]
                    : action === "approve-and-pay" ? ["PENDING_ADMIN"]
                    : action === "direct-approve-and-pay" ? ["PENDING_PM"] : [];
            if (requests.some(r => !allowed.includes(r.status))) throw new ExpenseActionError("Invalid expense transition");
            const bypassed = (action === "approve" || action === "direct-approve-and-pay") && user.role === "SUPER_ADMIN"
                ? requests.filter(r => r.status === "PENDING_PM") : [];
            if (action === "reject" || bypassed.length || body.overrideBudget === true) requireRemarks(remarks);
            const enteringBudget = action === "approve" || (paying && action !== "mark-paid") ? requests : [];
            const overridden = await budgetChecks(tx, enteringBudget, body, remarks);
            const newStatus = action === "reject" ? "REJECTED" : paying ? "PAID"
                : user.role === "PROJECT_MANAGER" ? "PENDING_ADMIN" : "APPROVED";
            const vouchers = [];
            for (const request of requests) {
                const bypass = bypassed.some(r => r.id === request.id);
                const financialAction = action === "direct-approve-and-pay" ? "DIRECT_APPROVE_AND_PAY" : action === "approve-and-pay" ? "APPROVE_AND_PAY" : "MARK_PAID";
                const voucher = paying ? await createPaymentVoucher(tx, request, user, financialAction, payment, fingerprint, remarks) : null;
                if (voucher) vouchers.push(voucher);
                await record(tx, request, user, paying ? financialAction : bypass ? "DIRECT_APPROVE" : action === "approve" ? "APPROVE"
                    : "REJECT", newStatus, remarks, overridden.has(request.project_id), voucher ? { voucherId: voucher.id, voucherNumber: voucher.number, paymentReference: voucher.payment_reference } : undefined, {
                    ...(action === "reject" || bypass || (action === "approve" && user.role === "PROJECT_MANAGER") ? { pm_id: user.id } : {}),
                    ...(bypass ? { pm_bypassed: true } : {})
                });
            }
            if (action === "reject") {
                // Preserve the existing rejection progress-reversion rule, atomically.
                await tx.projectProgress.deleteMany({ where: {
                    project_id: { in: [...new Set(requests.map(r => r.project_id))] },
                    created_at: { gte: new Date(Math.min(...requests.map(r => r.created_at.getTime()))) }
                } });
            }
            const fileIds = action === "reject" ? requests.flatMap(r => r.materials.map(m => m.image_file_id)).filter(Boolean)
                : action === "approve" && user.role === "SUPER_ADMIN" && Array.isArray(body.deleteFileIds)
                    ? requests.flatMap(r => r.materials.filter(m => body.deleteFileIds.includes(m.image_file_id)).map(m => m.image_file_id)).filter(Boolean) : [];
            if (action === "approve" && fileIds.length) await tx.material.updateMany({
                where: { request_id: { in: ids }, image_file_id: { in: fileIds } },
                data: { image_url: null, image_file_id: null }
            });
            return { success: true, requestIds: ids, newStatus, bypassedIds: bypassed.map(r => r.id), fileIds, ...(paying ? { vouchers } : {}) };
        }, { isolationLevel: "Serializable", timeout: 30000 });
    } catch (error) {
        if (error.code === "P2034" || error.code === "P2002" ||
            (error.code === "P2010" && ["40001", "40P01"].includes(error.meta?.code || error.meta?.driverAdapterError?.cause?.originalCode))) {
            throw new ExpenseActionError("Expense changed; refresh and try again", 409);
        }
        throw error;
    }
}

async function partialDecision(tx, user, original, body, remarks) {
    if (original.status !== "PENDING_PM") throw new ExpenseActionError("Request is not PENDING_PM");
    const { approvedMaterialIds = [], rejectedMaterialIds = [] } = body;
    const allIds = original.materials.map(m => m.id);
    if (![approvedMaterialIds, rejectedMaterialIds].every(a => Array.isArray(a) && a.every(Number.isSafeInteger))) {
        throw new ExpenseActionError("Invalid material IDs");
    }
    const decisions = [...approvedMaterialIds, ...rejectedMaterialIds];
    if (!decisions.length || new Set(decisions).size !== decisions.length || decisions.some(id => !allIds.includes(id))) {
        throw new ExpenseActionError("Invalid or overlapping material decisions");
    }
    if (rejectedMaterialIds.length || body.overrideBudget === true) requireRemarks(remarks);
    const approved = original.materials.filter(m => approvedMaterialIds.includes(m.id));
    const rejected = original.materials.filter(m => rejectedMaterialIds.includes(m.id));
    const pending = original.materials.filter(m => !decisions.includes(m.id));
    const total = materials => materials.reduce((sum, m) => sum.plus(new Prisma.Decimal(m.unit_price).times(m.quantity)), new Prisma.Decimal(0));
    const overridden = approved.length ? await budgetChecks(tx, [{ ...original, total_amount: total(approved) }], body, remarks) : new Set();
    const override = overridden.has(original.project_id);
    const fullApprove = approved.length === allIds.length;
    const fullReject = rejected.length === allIds.length;
    const newStatus = fullApprove ? "PENDING_ADMIN" : fullReject || !pending.length ? "REJECTED" : "PENDING_PM";
    await record(tx, original, user, fullApprove ? "APPROVE" : fullReject ? "REJECT" : rejected.length ? "PARTIAL_REJECT" : "PARTIAL_APPROVE",
        newStatus, remarks, override, { approvedMaterialIds, rejectedMaterialIds });
    if (fullApprove || fullReject) {
        await tx.paymentRequest.update({ where: { id: original.id }, data: {
            status: newStatus, ...(fullApprove ? { pm_id: user.id } : {})
        } });
        return { success: true, action: fullApprove ? "full_approve" : "full_reject" };
    }
    const createSplit = async (materials, status, action) => {
        const split = await tx.paymentRequest.create({ data: {
            project_id: original.project_id, supervisor_id: original.supervisor_id, pm_id: user.id,
            total_amount: total(materials), status, action_version: 1,
            materials: { create: materials.map(m => ({
                name: m.name, quantity: m.quantity, unit_price: m.unit_price,
                description: m.description, image_url: m.image_url, image_file_id: m.image_file_id, worker_id: m.worker_id
            })) }
        } });
        await tx.paymentActionLog.create({ data: {
            request_id: split.id, version: 1, action, previous_status: null, new_status: status,
            remarks, actor_id: user.id, actor_role: user.role, budget_override: status === "PENDING_ADMIN" && override,
            details: { sourceRequestId: original.id, materialIds: materials.map(m => m.id) }
        } });
    };
    if (approved.length) await createSplit(approved, "PENDING_ADMIN", "PARTIAL_APPROVE");
    if (rejected.length && pending.length) await createSplit(rejected, "REJECTED", "PARTIAL_REJECT");
    await tx.material.deleteMany({ where: { request_id: original.id, id: { in: pending.length ? decisions : approvedMaterialIds } } });
    await tx.paymentRequest.update({ where: { id: original.id }, data: { status: newStatus, total_amount: total(pending.length ? pending : rejected) } });
    return { success: true, action: pending.length ? "partial_with_pending" : "partial_approve" };
}
