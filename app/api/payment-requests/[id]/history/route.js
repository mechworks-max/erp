import { prisma } from "@/lib/db";
import { getUser } from "@/lib/auth";
import { NextResponse } from "next/server";
import { ExpenseActionError, getExpenseHistory, parseExpenseIds } from "@/lib/expense-actions";

export const dynamic = "force-dynamic";

// Read-only: no update or delete endpoints exist for audit entries.
export async function GET(req, { params }) {
    try {
        const authenticated = await getUser();
        if (!authenticated) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        const ids = parseExpenseIds((await params).id);
        const history = await getExpenseHistory(prisma, authenticated, ids);
        return NextResponse.json(history, { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) {
        if (error instanceof ExpenseActionError) return NextResponse.json({ error: error.message }, { status: error.status });
        console.error("Expense history error:", error);
        return NextResponse.json({ error: "History unavailable" }, { status: 500 });
    }
}
