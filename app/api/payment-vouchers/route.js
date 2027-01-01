import { voucherApi } from "@/lib/voucher-api";
import { voucherFilters } from "@/lib/payment-vouchers";
export const GET = voucherApi(async (db, req) => {
    const { where, skip, take, page, pageSize } = voucherFilters(new URL(req.url).searchParams);
    const [items, total] = await db.$transaction([
        db.paymentVoucher.findMany({ where, skip, take, orderBy: [{ payment_date: "desc" }, { id: "desc" }] }),
        db.paymentVoucher.count({ where })
    ]);
    return { items, total, page, pageSize };
});
