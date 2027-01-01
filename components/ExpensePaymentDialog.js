"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export default function ExpensePaymentDialog({ ids, action, onClose, onSuccess }) {
    const [context, setContext] = useState(null), [error, setError] = useState("");
    const [busy, setBusy] = useState(false), [override, setOverride] = useState(false);
    const locked = useRef(false), retryBody = useRef(null);
    const [retryPending, setRetryPending] = useState(false);
    const key = useRef(null);
    const close = useRef(onClose);
    useEffect(() => { close.current = onClose; });
    useEffect(() => {
        key.current = crypto.randomUUID();
        const controller = new AbortController();
        fetch(`/api/payment-vouchers/context?ids=${ids.join(",")}`, { signal: controller.signal })
            .then(async r => { const data = await r.json(); if (!r.ok) throw new Error(data.error); setContext(data); })
            .catch(e => { if (e.name !== "AbortError") setError(e.message); });
        const cancel = event => { if (!locked.current) { event.preventDefault(); close.current(); } else event.preventDefault(); };
        window.addEventListener("erp-payment-back", cancel);
        return () => { controller.abort(); window.removeEventListener("erp-payment-back", cancel); };
    }, [ids]);

    const submit = async event => {
        event.preventDefault();
        if (locked.current || !context) return;
        const form = event.currentTarget;
        const remarks = form.elements.remarks.value.trim();
        if ((action === "direct-approve-and-pay" || override) && !remarks && !retryPending) { setError("Enter a non-blank remark."); return; }
        // Once an outcome is uncertain, retry the exact payload and key, even after a timeout.
        const body = retryBody.current || { remarks, overrideBudget: override, payment: {
            idempotencyKey: key.current, siteId: form.elements.site.value,
            expenseHead: form.elements.head.value, paymentDate: form.elements.date.value,
            reference: form.elements.reference.value.trim(), confirmedExternalPayment: form.elements.confirm.checked
        } };
        locked.current = true; setBusy(true); setError("");
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);
        try {
            const response = await fetch(`/api/payment-requests/${ids.join(",")}/${action}`, {
                method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: controller.signal
            });
            const data = await response.json();
            if (!response.ok) {
                if (response.status >= 500) throw new Error("Payment result is uncertain. Retry the same confirmation or refresh to inspect vouchers.");
                retryBody.current = null; setRetryPending(false);
                if (data.error === "BUDGET_EXCEEDED") { setOverride(true); setError(data.message + " Confirm the override below and enter remarks."); }
                else setError(data.error || "Payment was not recorded. Refresh and retry.");
                return;
            }
            retryBody.current = null; setRetryPending(false);
            onSuccess(data);
        } catch (e) {
            retryBody.current = body; setRetryPending(true);
            setError(`${e.message} Use Retry same payment to safely check the result.`);
        } finally { clearTimeout(timeout); locked.current = false; setBusy(false); }
    };
    const requests = context?.requests || [];
    const heads = requests[0]?.expenseHeads.filter(h => requests.every(r => r.expenseHeads.includes(h))) || [];
    const invalidRecipient = requests.some(r => r.recipients.length !== 1 || !r.recipients[0]);
    return createPortal(<div style={{ position: "fixed", inset: 0, background: "#0009", zIndex: 2100000, padding: 12, overflowY: "auto" }}>
        <form role="dialog" aria-modal="true" aria-labelledby="payment-confirm-title" onSubmit={submit}
            onKeyDown={e => {
                if (e.key === "Escape" && !busy) onClose();
                if (e.key === "Tab") {
                    const items = e.currentTarget.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)');
                    const first = items[0], last = items[items.length - 1];
                    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
                    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
                }
            }} style={{ boxSizing: "border-box", maxWidth: 560, width: "100%", margin: "12px auto", padding: 20, borderRadius: 16, background: "white", color: "#18283d", maxHeight: "calc(100dvh - 48px)", overflowY: "auto", overflowWrap: "anywhere" }}>
            <h2 id="payment-confirm-title">{action === "direct-approve-and-pay" ? "Direct Approve & Paid" : action === "approve-and-pay" ? "Approve & Paid" : "Mark as Paid"}</h2>
            <p>This records an externally completed payment. No bank or UPI transfer occurs.</p>
            {!context && !error && <p>Loading verified payment details…</p>}
            {requests.map(r => <p key={r.id}>Request #{r.id} · {r.project} · INR {r.amount}<br/>Recipient: {r.recipients.map(w => w?.name || "Missing recipient").join(", ") || "Missing recipient"}</p>)}
            {invalidRecipient && <p role="alert">Payment blocked: missing or multiple recipients. A verified single worker is required; vendor mapping and multiple-recipient splitting require review.</p>}
            {context && (!context.sites.length || !heads.length) && <p role="alert">Payment blocked: configure a permanent site code and a shared project expense head before continuing.</p>}
            <fieldset disabled={busy || retryPending} style={{ border: 0, padding: 0, display: "grid", gap: 12, minWidth: 0 }}>
                <label>Site<select aria-label="Site" name="site" className="input-field" required defaultValue=""><option value="" disabled>Select the payment site</option>{context?.sites.map(s => <option key={s.id} value={s.id}>{s.name} ({s.permanent_code})</option>)}</select></label>
                <label>Expense head<select aria-label="Expense head" name="head" className="input-field" required defaultValue=""><option value="" disabled>Select the verified expense head</option>{heads.map(h => <option key={h}>{h}</option>)}</select></label>
                <label>External payment date<input name="date" className="input-field" type="date" required /></label>
                <label>External payment reference<input name="reference" className="input-field" required maxLength={200} /></label>
                <label>Remarks ({action === "direct-approve-and-pay" || override ? "required" : "optional"})<textarea name="remarks" className="input-field" rows={3} required={action === "direct-approve-and-pay" || override} /></label>
                {override && <label><input type="checkbox" required /> I confirm the budget override for every request in this batch.</label>}
                <label><input name="confirm" type="checkbox" required /> I confirm payment to the shown recipient(s) was completed externally.</label>
            </fieldset>
            {error && <p role="alert" style={{ color: "#b42318" }}>{error}</p>}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 16 }}>
                <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>Cancel</button>
                <button className="btn-primary" disabled={busy || !context || invalidRecipient || !heads.length || !context.sites.length} style={{ flex: "1 1 180px", whiteSpace: "normal" }}>
                    {busy ? "Recording payment…" : retryPending ? "Retry same payment" : "Confirm payment"}
                </button>
            </div>
        </form>
    </div>, document.body);
}
