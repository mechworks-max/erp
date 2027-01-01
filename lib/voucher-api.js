import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { requireVoucherAdmin } from "./payment-vouchers.js";
import { ExpenseActionError } from "./expense-action-error.js";

export function voucherApi(handler) {
    return async (...args) => {
        try {
            await requireVoucherAdmin(prisma, await getUser());
            return NextResponse.json(await handler(prisma, ...args), { headers: { "Cache-Control": "private, no-store" } });
        } catch (error) {
            if (!(error instanceof ExpenseActionError)) console.error("Voucher API failed");
            return NextResponse.json({ error: error instanceof ExpenseActionError ? error.message : "Server error" },
                { status: error instanceof ExpenseActionError ? error.status : 500, headers: { "Cache-Control": "private, no-store" } });
        }
    };
}
