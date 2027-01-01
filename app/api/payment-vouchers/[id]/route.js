import { voucherApi } from "@/lib/voucher-api";
import { parseExpenseIds, ExpenseActionError } from "@/lib/expense-actions";
export const GET = voucherApi(async (db, req, { params }) => {
    const ids = parseExpenseIds((await params).id);
    if (ids.length !== 1) throw new ExpenseActionError("Invalid voucher ID");
    const voucher = await db.paymentVoucher.findUnique({ where: { id: ids[0] } });
    if (!voucher) throw new ExpenseActionError("Voucher not found", 404);
    return voucher;
});
