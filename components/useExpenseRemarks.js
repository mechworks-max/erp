"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export default function useExpenseRemarks() {
    const [dialog, setDialog] = useState(null);
    const resolveRef = useRef(null);
    useEffect(() => () => resolveRef.current?.(null), []);

    const finish = value => {
        resolveRef.current?.(value);
        resolveRef.current = null;
        setDialog(null);
    };
    const requestRemarks = options => new Promise(resolve => {
        resolveRef.current?.(null);
        resolveRef.current = resolve;
        setDialog(options);
    });
    const remarksDialog = dialog ? createPortal(
        <div style={{ position: "fixed", inset: 0, zIndex: 2000000, background: "rgba(0,0,0,0.6)", display: "grid", placeItems: "center", padding: 16 }}>
            <form role="dialog" aria-modal="true" aria-labelledby="expense-remarks-title"
                style={{ background: "white", padding: 24, borderRadius: 16, width: "100%", maxWidth: 440 }}
                onKeyDown={event => {
                    if (event.key === "Escape") finish(null);
                    if (event.key === "Tab") {
                        const controls = event.currentTarget.querySelectorAll("textarea, button");
                        const first = controls[0], last = controls[controls.length - 1];
                        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
                    }
                }}
                onSubmit={event => {
                    event.preventDefault();
                    const input = event.currentTarget.elements.remarks;
                    const value = input.value.trim();
                    if (dialog.required && !value) {
                        input.setCustomValidity("Enter a non-blank remark.");
                        input.reportValidity();
                        return;
                    }
                    finish(value);
                }}>
                <h3 id="expense-remarks-title">{dialog.title || "Expense action remarks"}</h3>
                <label htmlFor="expense-action-remarks">Remarks ({dialog.required ? "required" : "optional"})</label>
                <textarea id="expense-action-remarks" name="remarks" className="input-field" rows={4}
                    autoFocus required={dialog.required} defaultValue={dialog.initialValue || ""}
                    onChange={event => event.target.setCustomValidity("")}
                    style={{ marginTop: 8, width: "100%" }} />
                <div style={{ display: "flex", gap: 12, justifyContent: "flex-end", marginTop: 16 }}>
                    <button type="button" className="btn-ghost" onClick={() => finish(null)}>Cancel</button>
                    <button type="submit" className="btn-primary">Continue</button>
                </div>
            </form>
        </div>, document.body
    ) : null;
    return { requestRemarks, remarksDialog };
}
