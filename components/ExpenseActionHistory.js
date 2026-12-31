"use client";

import { useEffect, useState } from "react";

export default function ExpenseActionHistory({ request }) {
    const ids = (request.isClubbed ? request.requestIds || [] : [request.id]).join(",");
    const [state, setState] = useState({ loading: true, entries: [], error: false });
    useEffect(() => {
        const controller = new AbortController();
        fetch(`/api/payment-requests/${ids}/history`, { cache: "no-store", signal: controller.signal })
            .then(async response => {
                if (!response.ok) throw new Error("History unavailable");
                const entries = await response.json();
                setState({ loading: false, entries, error: false });
            })
            .catch(error => { if (error.name !== "AbortError") setState({ loading: false, entries: [], error: true }); });
        return () => controller.abort();
    }, [ids]);

    return <section aria-label="Action History">
        <h3>Action History</h3>
        {state.loading ? <p role="status">Loading action history...</p>
            : state.error ? <p role="status">Action history is currently unavailable.</p>
                : !state.entries.length ? <p>No action history is available for this expense. Earlier actions may not have been recorded.</p>
                    : <ol style={{ paddingLeft: 20 }}>
                        {state.entries.map(entry => <li key={entry.id} style={{ marginTop: 12, overflowWrap: "anywhere" }}>
                            <strong>{entry.action.replaceAll("_", " ")}</strong>
                            <div>Expense #{entry.request_id}: {entry.previous_status || "New split expense"} → {entry.new_status}</div>
                            <div>Actor #{entry.actor_id} ({entry.actor_role}) · <time dateTime={entry.created_at}>{new Date(entry.created_at).toLocaleString()}</time></div>
                            {entry.budget_override && <strong>Budget override</strong>}
                            <p style={{ whiteSpace: "pre-wrap" }}>{entry.remarks || "No remarks recorded."}</p>
                            {entry.details?.sourceRequestId && <p>Split from expense #{entry.details.sourceRequestId}</p>}
                        </li>)}
                    </ol>}
    </section>;
}
