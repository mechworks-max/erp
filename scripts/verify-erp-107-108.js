import { mkdir,writeFile } from "node:fs/promises";
import { localDemo } from "./erp-107-108-local.js";
const db=localDemo();
try {
    const client=await db.pool.connect();
    let result;
    try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const checks={};
        checks.paid_without_voucher=(await client.query(`SELECT r.id FROM payment_requests r LEFT JOIN payment_vouchers v ON v.request_id=r.id WHERE r.status='PAID' AND r.action_version>0 AND v.id IS NULL`)).rows;
        checks.amount_status_or_audit_mismatch=(await client.query(`SELECT v.request_id FROM payment_vouchers v JOIN payment_requests r ON r.id=v.request_id WHERE r.status<>'PAID' OR r.total_amount<>v.amount OR v.currency<>'INR' OR NOT EXISTS (SELECT 1 FROM payment_action_logs l WHERE l.request_id=r.id AND l.new_status='PAID' AND l.action=v.action AND (l.details->>'voucherId')::int=v.id AND l.actor_id=v.actor_id)`)).rows;
        checks.financial_outcome_without_voucher=(await client.query(`SELECT l.request_id FROM payment_action_logs l LEFT JOIN payment_vouchers v ON v.request_id=l.request_id WHERE l.new_status='PAID' AND (l.action IN ('APPROVE_AND_PAY','DIRECT_APPROVE_AND_PAY') OR l.details ? 'voucherId') AND v.id IS NULL`)).rows;
        checks.duplicate_numbers=(await client.query("SELECT number FROM payment_vouchers GROUP BY number HAVING count(*)>1")).rows;
        checks.duplicate_requests=(await client.query("SELECT request_id FROM payment_vouchers GROUP BY request_id HAVING count(*)>1")).rows;
        checks.duplicate_financial_outcomes=(await client.query("SELECT v.request_id FROM payment_vouchers v JOIN payment_action_logs l ON l.request_id=v.request_id AND l.new_status='PAID' GROUP BY v.request_id HAVING count(*)<>1")).rows;
        checks.sequence_totals=(await client.query("SELECT s.period FROM voucher_sequences s LEFT JOIN payment_vouchers v ON v.period=s.period GROUP BY s.period,s.last_serial HAVING s.last_serial<>count(v.id) OR s.last_serial<>max(v.serial) OR min(v.serial)<>1")).rows;
        checks.sequence_errors=(await client.query(`SELECT v.id FROM payment_vouchers v LEFT JOIN voucher_sequences s ON s.period=v.period WHERE s.period IS NULL OR s.last_serial<v.serial OR v.period<>to_char(v.created_at AT TIME ZONE 'Asia/Kolkata','YYYY/MM') OR v.number<>v.period||'/'||v.site_code||'/'||lpad(v.serial::text,greatest(4,length(v.serial::text)),'0')`)).rows;
        const legacy=(await client.query("SELECT r.id FROM payment_requests r LEFT JOIN payment_vouchers v ON v.request_id=r.id WHERE r.status='PAID' AND r.action_version=0 AND v.id IS NULL")).rows;
        const vouchers=(await client.query("SELECT v.request_id,v.number,v.amount::text,v.currency,r.status,(SELECT count(*)::int FROM payment_vouchers x WHERE x.request_id=r.id) AS voucher_count,(SELECT count(*)::int FROM payment_action_logs l WHERE l.request_id=r.id AND l.new_status='PAID') AS financial_audit_count,v.action FROM payment_vouchers v JOIN payment_requests r ON r.id=v.request_id ORDER BY v.id")).rows;
        result={testDate:new Date().toISOString(),environment:"dedicated loopback synthetic demo database",readOnly:true,status:Object.values(checks).every(rows=>!rows.length)?"PASS":"FAIL",checks,legacyIncomplete:legacy,vouchers};
        await client.query("COMMIT");
    } catch(e) { await client.query("ROLLBACK"); throw e; } finally {client.release();}
    await mkdir("docs/verification/ERP-107-108/database-evidence",{recursive:true});
    await writeFile("docs/verification/ERP-107-108/database-evidence/verification.json",JSON.stringify(result,null,2));
    console.log(`ERP-107/108 ${result.status}: ${result.vouchers.length} vouchers checked; ${result.legacyIncomplete.length} legacy incomplete records reported separately.`);
    for (const [key,rows] of Object.entries(result.checks)) console.log(`${key}: ${rows.length} issue(s)`);
    if(result.status!=="PASS") process.exitCode=1;
} catch(e) { console.error("Verification failed; inspect local database setup. No connection details are logged."); process.exitCode=1; }
finally {await db.close();}
