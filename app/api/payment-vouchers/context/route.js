import { voucherApi } from "@/lib/voucher-api";
import { parseExpenseIds, ExpenseActionError } from "@/lib/expense-actions";
export const GET = voucherApi(async (db, req) => {
    const ids = parseExpenseIds(new URL(req.url).searchParams.get("ids") || "");
    const requests = await db.paymentRequest.findMany({ where: { id: { in: ids } },
        include: { materials: { include: { worker: { select: { id: true, name: true } } } }, project: true } });
    if (requests.length !== ids.length) throw new ExpenseActionError("Requests not found", 404);
    return {
        sites: await db.site.findMany({ where: { status: "ACTIVE", permanent_code: { not: null } },
            select: { id: true, name: true, permanent_code: true } }),
        requests: requests.map(r => ({ id: r.id, status: r.status, amount: r.total_amount,
            project: r.project.name, expenseHeads: r.project.expense_heads,
            recipients: [...new Map(r.materials.map(m => [m.worker_id, m.worker])).values()] }))
    };
});
