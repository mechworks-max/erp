const small = ["zero","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve","thirteen","fourteen","fifteen","sixteen","seventeen","eighteen","nineteen"];
function words(n) {
    if (n < 20) return small[n];
    if (n < 100) return ["","","twenty","thirty","forty","fifty","sixty","seventy","eighty","ninety"][Math.floor(n/10)] + (n%10 ? ` ${words(n%10)}` : "");
    for (const [size, label] of [[10000000,"crore"],[100000,"lakh"],[1000,"thousand"],[100,"hundred"]])
        if (n >= size) return `${words(Math.floor(n/size))} ${label}${n%size ? ` ${words(n%size)}` : ""}`;
}
export function amountInWords(amount) {
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(String(amount))) throw new Error("Invalid INR amount");
    const [whole, fraction = ""] = String(amount).split(".");
    const paise = Number(fraction.padEnd(2,"0"));
    return `Indian rupees ${words(Number(whole))}${paise ? ` and ${words(paise)} paise` : ""} only`;
}
export const escapeVoucherHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
export function voucherHtml(v) {
    const rows = [["Voucher",v.number],["Request ID",v.request_id],["Payment date",String(v.payment_date).slice(0,10)],
        ["Recipient",`${v.recipient_name} (${v.recipient_type} #${v.recipient_id})`], ["Project",`${v.project_name} (#${v.project_id})`],
        ["Site",`${v.site_name} (${v.site_code})`],["Expense head",v.expense_head],["Amount",`${v.currency} ${v.amount}`],
        ["In words",amountInWords(v.amount)],["External payment reference",v.payment_reference],["Remarks",v.remarks || "—"],
        ["Recorded by",`User #${v.actor_id}`],["Issued (UTC)",v.created_at]];
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeVoucherHtml(v.number)}</title><style>body{font:16px sans-serif;color:#18283d;margin:24px}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{padding:12px 8px;text-align:left;border-bottom:1px solid #ddd;overflow-wrap:anywhere}th{width:32%}h1{font-size:24px}</style></head><body><h1>MECHWORKS · Payment Voucher</h1><p>Record of externally completed payment</p><table>${rows.map(([k,value]) => `<tr><th>${escapeVoucherHtml(k)}</th><td>${escapeVoucherHtml(value)}</td></tr>`).join("")}</table></body></html>`;
}
