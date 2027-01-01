"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SlidersHorizontal, X } from "lucide-react";
import styles from "./ResponsiveFilters.module.css";

const normalize = (fields, values) => Object.fromEntries(fields.map(f => [f.name, String(values[f.name] ?? "")]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function Field({ field, value, onChange, scope, disabled }) {
    const id = `${scope}-${field.name}`;
    const options = field.options || [];
    return <div className={styles.field} data-filter-field={field.name}>
        <label htmlFor={id}>{field.label}</label>
        {field.type === "select" ? <select id={id} className="input-field" value={value} disabled={disabled || field.disabled}
            title={options.find(o => String(o.value) === value)?.label} onChange={e => onChange(e.target.value)}>
            {!options.some(o => String(o.value) === value) && <option value={value} disabled>{value ? field.unknownLabel || "Selected option" : field.emptyLabel || `Select ${field.label}`}</option>}
            {options.map(o => <option key={String(o.value)} value={o.value}>{o.label}</option>)}
        </select> : <>
            <input id={id} className="input-field" type={field.type || "search"} value={value} disabled={disabled || field.disabled}
                placeholder={field.placeholder} maxLength={field.maxLength} autoComplete="off"
                list={options.length ? `${id}-options` : undefined} onChange={e => onChange(e.target.value)} />
            {!!options.length && <datalist id={`${id}-options`}>{options.map(o => <option key={String(o.value)} value={o.value}>{o.label}</option>)}</datalist>}
        </>}
    </div>;
}

function valueLabel(field, value) {
    if (field.type === "select") return field.options?.find(o => String(o.value) === value)?.label || field.unknownLabel || "Selected option";
    if (field.type === "month" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value))
        return new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}-01T12:00:00Z`));
    return value;
}

function FilterDialog({ fields, draft, setDraft, defaults, onFinish, marker, busy }) {
    const form = useRef(null), closing = useRef(false), result = useRef(null);
    const finishRef = useRef(onFinish);
    useEffect(() => { finishRef.current = onFinish; });
    const finish = value => {
        if (closing.current) return;
        closing.current = true; result.current = value;
        if (window.history.state?.erpFilterDialog === marker) window.history.back();
        else finishRef.current(value);
    };
    useEffect(() => {
        const previousFocus = document.activeElement, previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        form.current?.focus({ preventScroll: true });
        const pop = () => {
            if (window.history.state?.erpFilterDialog !== marker) finishRef.current(result.current);
        };
        const back = event => { event.preventDefault(); finish(null); };
        window.addEventListener("popstate", pop);
        window.addEventListener("erp-filter-back", back);
        return () => {
            window.removeEventListener("popstate", pop); window.removeEventListener("erp-filter-back", back);
            document.body.style.overflow = previousOverflow;
            if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
        };
    // The marker identifies this one dialog lifetime. Callbacks use refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [marker]);
    return createPortal(<div className={styles.backdrop} onMouseDown={e => { if (e.target === e.currentTarget) finish(null); }}>
        <form ref={form} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={`${marker}-title`} aria-describedby={`${marker}-help`}
            className={styles.dialog} onSubmit={e => { e.preventDefault(); if (!busy) finish(draft); }}
            onKeyDown={e => {
                if (e.key === "Escape") { e.preventDefault(); finish(null); }
                if (e.key === "Tab") {
                    const controls = [...e.currentTarget.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled)')];
                    const first = controls[0], last = controls.at(-1);
                    if (e.shiftKey && (document.activeElement === first || document.activeElement === form.current)) { e.preventDefault(); last?.focus(); }
                    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
                }
            }}>
            <header className={styles.dialogHeader}>
                <div><h2 id={`${marker}-title`}>Filters</h2><p id={`${marker}-help`}>Choose your filters, then select Apply Filters.</p></div>
                <button type="button" className={styles.close} aria-label="Close Filters" onClick={() => finish(null)}><X size={20} aria-hidden="true" /></button>
            </header>
            <div className={styles.dialogBody}>{fields.map(field => <Field key={field.name} field={field} value={draft[field.name]}
                scope={`${marker}-dialog`} onChange={value => setDraft(previous => ({ ...previous, [field.name]: value }))} />)}</div>
            <footer className={styles.dialogFooter}>
                <button type="button" className="btn-ghost" onClick={() => setDraft({ ...defaults })}>Reset Filters</button>
                <button type="button" className="btn-ghost" onClick={() => finish(null)}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={busy}>Apply Filters</button>
            </footer>
        </form>
    </div>, document.body);
}

export default function ResponsiveFilters({ fields, values, defaults, ...props }) {
    const applied = normalize(fields, values), reset = normalize(fields, defaults);
    // URL/back changes reset drafts without a synchronization effect or stale edits.
    return <FilterEditor key={JSON.stringify([applied, reset])} fields={fields} applied={applied} defaults={reset} {...props} />;
}

function FilterEditor({ fields, applied, defaults, onApply, label = "Filters", primary, mobilePrimary, deferred = false, disabled = false, busy = false, showChips = true, className = "" }) {
    const id = useId();
    const desktopKeys = primary || fields.slice(0, 2).map(f => f.name);
    const mobileKeys = mobilePrimary || desktopKeys.slice(0, 1);
    const [draft, setDraft] = useState(applied), [open, setOpen] = useState(false), [applying, setApplying] = useState(false), [error, setError] = useState("");
    const submitting = useRef(false);
    const active = fields.filter(f => applied[f.name] !== defaults[f.name]);
    const dirty = !same(draft, applied);
    const commit = async next => {
        if (submitting.current || same(next, applied)) return;
        submitting.current = true; setApplying(true); setError("");
        try { await onApply(next); }
        catch { setError("Could not apply filters. Please try again."); }
        finally { submitting.current = false; setApplying(false); }
    };
    const openDialog = () => {
        if (disabled || applying || open) return;
        // Push only from the user event, never from an effect (Strict Mode safe).
        window.history.pushState({ ...window.history.state, erpFilterDialog: id }, "", window.location.href);
        setOpen(true);
    };
    const extraDesktop = fields.some(f => !desktopKeys.includes(f.name));
    const extraMobile = fields.some(f => !mobileKeys.includes(f.name));
    return <section aria-label={label} className={`${styles.root} expense-filters ${className}`}>
        <div className={styles.toolbar}>
            {fields.filter(f => desktopKeys.includes(f.name) || mobileKeys.includes(f.name)).map(field =>
                <div key={field.name} className={`${styles.primary} ${mobileKeys.includes(field.name) ? "" : styles.desktopOnly} ${desktopKeys.includes(field.name) ? "" : styles.mobileOnly}`} data-filter-primary={field.name}>
                    <Field field={field} scope={id} value={deferred ? draft[field.name] : applied[field.name]} disabled={disabled || applying}
                        onChange={value => deferred ? setDraft(previous => ({ ...previous, [field.name]: value })) : commit({ ...applied, [field.name]: value })} />
                </div>)}
            <div className={styles.actions} data-filter-actions>
                {(extraDesktop || extraMobile) && <button type="button" className={`btn-ghost ${extraDesktop ? "" : styles.mobileOnly} ${extraMobile ? "" : styles.desktopOnly}`}
                    onClick={openDialog} disabled={disabled || applying} aria-haspopup="dialog" aria-expanded={open}>
                    <SlidersHorizontal size={16} aria-hidden="true" /> <span className={styles.desktopOnly}>More Filters</span><span className={styles.mobileOnly}>Filters</span>{active.length ? ` (${active.length})` : ""}
                </button>}
                {deferred && <button type="button" className={`btn-primary ${dirty ? "" : styles.hideOnMobile}`} onClick={() => commit(draft)} disabled={disabled || busy || applying || !dirty}>Apply Filters</button>}
                <button type="button" className={`btn-ghost ${styles.desktopOnly}`} disabled={disabled || applying || !active.length && !dirty}
                    onClick={() => { setDraft({ ...defaults }); commit(defaults); }}>Reset Filters</button>
            </div>
        </div>
        {showChips && !!active.length && <div className={styles.chips} aria-label="Active filters">{active.map(field => {
            const text = `${field.label}: ${valueLabel(field, applied[field.name])}`;
            return <button type="button" key={field.name} className={styles.chip} title={text} aria-label={`Remove ${field.label} filter`} disabled={disabled || applying}
                onClick={() => commit({ ...applied, [field.name]: defaults[field.name] })}><span>{text}</span><X size={14} aria-hidden="true" /></button>;
        })}<button type="button" className={`${styles.clear} ${styles.mobileOnly}`} disabled={disabled || applying} onClick={() => commit(defaults)}>Clear All</button></div>}
        {error && <p role="alert">{error}</p>}
        {open && <FilterDialog marker={id} fields={fields} draft={draft} setDraft={setDraft} defaults={defaults} busy={busy || applying}
            onFinish={next => { setOpen(false); if (next) commit(next); else setDraft(applied); }} />}
    </section>;
}
