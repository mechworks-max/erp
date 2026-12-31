import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { ExpenseActionError, parseExpenseIds, performExpenseAction } from "@/lib/expense-actions";

export function expenseActionHandler(action) {
    return async function PATCH(req, { params }) {
        try {
            const user = await getUser();
            if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
            const { id } = await params;
            const ids = parseExpenseIds(id);
            const body = await req.json().catch(() => ({}));
            if (!body || Array.isArray(body) || typeof body !== "object") {
                throw new ExpenseActionError("Invalid request body");
            }
            const { fileIds = [], ...result } = await performExpenseAction(prisma, user, ids, action, body);
            // External side effects happen only after the audited transaction commits.
            if (fileIds.length) {
                try {
                    const { imagekit } = await import("@/lib/imagekit");
                    await Promise.allSettled([...new Set(fileIds)].map(async fileId => imagekit.deleteFile(fileId)));
                } catch (error) {
                    console.error("Expense image cleanup unavailable:", error);
                }
            }
            return NextResponse.json(result);
        } catch (error) {
            if (error instanceof ExpenseActionError) return NextResponse.json({
                error: error.message, ...error.details
            }, { status: error.status });
            console.error(`Expense ${action} error:`, error);
            return NextResponse.json({ error: "Server error" }, { status: 500 });
        }
    };
}
