"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import ResponsiveFilters from "./ResponsiveFilters";
import { printVoucher } from "@/lib/voucher-print";
import { amountInWords } from "@/lib/voucher-document";
import { safeVoucherReturn, voucherReturnLabel } from "@/lib/voucher-navigation";
import styles from "./PaymentVouchers.module.css";

const filterKeys = ["month", "project", "site", "recipient", "expenseHead", "number"];
const apiKeys = [...filterKeys, "requestId", "page", "pageSize"];
const defaults = Object.fromEntries(filterKeys.map(key => [key, ""]));
const suggestions = (items, key) => [...new Set(items.map(item => item[key]).filter(Boolean))].map(value => ({ value, label: value }));

export default function PaymentVouchers({ projects }) {
    return <Suspense fallback={<p>Loading vouchers…</p>}><VoucherContent projects={projects} /></Suspense>;
}
function VoucherContent({ projects: suppliedProjects }) {
    const pathname = usePathname();
    const search = useSearchParams().toString();
    const params = new URLSearchParams(search);
    const [projects, setProjects] = useState([]);
    const [data, setData] = useState(null), [error, setError] = useState(""), [loading, setLoading] = useState(true);
    const [printError, setPrintError] = useState(""), [printing, setPrinting] = useState(false);
    const printingRef = useRef(false);
    const [retry, setRetry] = useState(0);
    const id = params.get("voucher");
    const query = new URLSearchParams();
    for (const key of apiKeys) if (params.has(key)) query.set(key, params.get(key));
    const endpoint = id ? `/api/payment-vouchers/${encodeURIComponent(id)}` : `/api/payment-vouchers?${query}`;

    useEffect(() => {
        if (suppliedProjects) return;
        const controller = new AbortController();
        fetch("/api/projects", { signal: controller.signal }).then(async response => {
            if (response.ok) { const result = await response.json(); if (Array.isArray(result)) setProjects(result); }
        }).catch(() => { /* Voucher snapshots still provide names if project lookup is unavailable. */ });
        return () => controller.abort();
    }, [suppliedProjects]);
    useEffect(() => {
        const controller = new AbortController();
        setLoading(true); setError("");
        fetch(endpoint, { signal: controller.signal }).then(async response => {
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || "Could not load vouchers.");
            setData(result);
        }).catch(e => { if (e.name !== "AbortError") setError(e.message || "Could not load vouchers."); })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [endpoint, retry]);

    const update = (changes, resetPage = true) => {
        const url = new URL(window.location.href);
        for (const [key, value] of Object.entries(changes)) {
            if (value) url.searchParams.set(key, value); else url.searchParams.delete(key);
        }
        if (resetPage) url.searchParams.delete("page");
        // Next copies its internal history state and updates useSearchParams.
        // Passing its private __NA marker would bypass that notification.
        window.history.replaceState(null, "", url);
    };
    const print = async voucher => {
        if (printingRef.current) return;
        printingRef.current = true; setPrinting(true); setPrintError("");
        try { await printVoucher(voucher); } catch (e) { setPrintError(e.message || "Could not open printing. Please try again."); }
        finally { printingRef.current = false; setPrinting(false); }
    };
    const listQuery = new URLSearchParams(search); listQuery.delete("voucher");
    const listHref = `${pathname}${listQuery.size ? `?${listQuery}` : ""}`;
    const historyQuery = new URLSearchParams(listQuery); historyQuery.delete("returnTo"); historyQuery.set("historyTab", "vouchers");
    const historyHref = `/superadmin/history?${historyQuery}`;
    const backHref = params.has("returnTo") ? safeVoucherReturn(params.get("returnTo")) : pathname === "/superadmin/history" ? listHref : historyHref;
    const detailLink = voucher => { const q = new URLSearchParams(search); q.set("voucher", voucher.id); return `${pathname}?${q}`; };
    const items = !id && Array.isArray(data?.items) ? data.items : [];
    const projectNames = new Map(items.map(v => [String(v.project_id), v.project_name]));
    for (const p of suppliedProjects || projects) projectNames.set(String(p.id), p.name);
    const fields = [
        {name:"month",label:"Payment Month",type:"month"},
        {name:"project",label:"Project",type:"select",unknownLabel:"Selected project",options:[{value:"",label:"All Projects"},...Array.from(projectNames, ([value,label]) => ({value,label}))]},
        {name:"site",label:"Site",placeholder:"All Sites",options:suggestions(items,"site_name")},
        {name:"recipient",label:"Paid To",placeholder:"All Recipients",options:suggestions(items,"recipient_name")},
        {name:"expenseHead",label:"Expense Category",placeholder:"All Categories",options:suggestions(items,"expense_head")},
        {name:"number",label:"Voucher Number",placeholder:"Search voucher number"},
    ];
    const total = data?.total || 0, page = data?.page || 1, pageSize = data?.pageSize || 25;
    return <section className={styles.root}>
        <nav className={styles.navigation} aria-label="Voucher navigation">
            <Link className="btn-ghost" href={backHref}>← {voucherReturnLabel(backHref)}</Link>
            {id && pathname !== "/superadmin/history" && <Link className="btn-ghost" href={listHref}>Back to Vouchers</Link>}
        </nav>
        <h2>{id ? "Payment Voucher" : "Payment Vouchers"}</h2>
        {!id && <>
            <ResponsiveFilters label="Voucher filters" fields={fields} values={Object.fromEntries(filterKeys.map(key => [key,params.get(key) || ""]))}
                defaults={defaults} primary={["month","project"]} mobilePrimary={["month"]} deferred busy={loading}
                onApply={next => update(next)} />
            {params.get("requestId") && <aside className={styles.notice}>
                <span>Viewing vouchers for Request #{params.get("requestId")}</span>
                <button className="btn-ghost" disabled={loading} onClick={() => update({requestId:""})}>Show All Vouchers</button>
            </aside>}
        </>}
        {printError && <p role="alert">{printError}</p>}
        {error ? <div role="alert"><p>{error}</p><button className="btn-ghost" disabled={loading} onClick={() => setRetry(value => value + 1)}>Retry</button></div>
            : loading ? <p role="status">Loading vouchers…</p> : id ? data?.number && <div className={styles.detail}>
                <h3>{data.number}</h3>
                <dl>{Object.entries({"Request":`#${data.request_id}`,"Payment Date":data.payment_date?.slice(0,10),"Paid To":data.recipient_name,
                    Project:data.project_name,Site:`${data.site_name} (${data.site_code})`,"Expense Category":data.expense_head,Amount:`${data.currency} ${data.amount}`,
                    "In Words":amountInWords(data.amount),Reference:data.payment_reference,Remarks:data.remarks || "—"}).map(([key,value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
                <button className="btn-primary" disabled={printing} onClick={() => print(data)}>{printing ? "Opening print…" : "Print / Save PDF"}</button>
                <p>Select a printer or Save as PDF in the system print dialog. Availability depends on the browser or installed Android print service.</p>
            </div> : <>
                {!!items.length && <p role="status">Showing {(page-1)*pageSize+1}–{(page-1)*pageSize+items.length} of {total} vouchers</p>}
                <div className={styles.cards}>{items.map(v => <article className={`glass-card ${styles.card}`} key={v.id}>
                    <strong>{v.number}</strong><p>{v.payment_date.slice(0,10)} · {v.recipient_name}</p><p>{v.project_name}</p>
                    <p>{v.expense_head} · {v.currency} {v.amount} · {v.site_name}</p>
                    <div className={styles.cardActions}><Link className="btn-ghost" href={detailLink(v)}>View Voucher</Link>
                        <button className="btn-ghost" disabled={printing} onClick={() => print(v)}>Print / Save PDF</button></div>
                </article>)}</div>
                {!items.length && <div className={styles.empty}><h3>No vouchers found</h3>
                    <p>Try changing or clearing your filters. Legacy paid records without verified payment details remain in All Payment History.</p>
                    {filterKeys.some(key => params.has(key)) && <button className="btn-ghost" onClick={() => update(defaults)}>Reset Filters</button>}
                    {page > 1 && <button className="btn-ghost" onClick={() => update({page:"1"},false)}>First Page</button>}
                </div>}
                {(total > pageSize || page > 1) && <nav className={styles.pagination} aria-label="Voucher pages">
                    <button className="btn-ghost" disabled={loading || page <= 1} onClick={() => update({page:String(page-1)},false)}>Previous</button>
                    <span>Page {page}</span><button className="btn-ghost" disabled={loading || page*pageSize >= total} onClick={() => update({page:String(page+1)},false)}>Next</button>
                </nav>}
            </>}
    </section>;
}
