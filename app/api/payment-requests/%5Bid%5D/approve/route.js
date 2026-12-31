// Keep the legacy encoded path on the same validation and audit implementation.
import { expenseActionHandler } from "@/lib/expense-action-route";

export const PATCH = expenseActionHandler("approve");
