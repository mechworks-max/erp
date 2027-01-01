// Real local server, real sessions, real synthetic PostgreSQL data. No production access.
import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import {chromium} from "playwright";
import {localDemo} from "../scripts/erp-107-108-local.js";
const base=process.env.ERP107108_BASE_URL || "http://127.0.0.1:3107";
if (!["localhost","127.0.0.1"].includes(new URL(base).hostname)) throw new Error("Use a loopback test server");
const evidence=process.env.ERP107108_EVIDENCE_DIR || "docs/verification/ERP-107-108/android";
test("ERP-107/108 live desktop and mobile payment, retry, vouchers, filters, sessions and read-only history",{timeout:300000},async()=>{
    const db=localDemo();
    const browser=await chromium.launch({channel:"msedge"});
    const results=[];
    const record=(name,viewport,expected,actual,screenshot=null)=>results.push({name,viewport,testDate:new Date().toISOString(),browserVersion:browser.version(),expected,actual,status:"PASS",screenshot});
    try {
        await mkdir(`${evidence}/screenshots`,{recursive:true});
        const admin=await db.prisma.user.findUnique({where:{phone:"9901071001"}});
        const worker=await db.prisma.worker.findFirst({where:{name:"SYNTHETIC Worker A"}});
        const site=await db.prisma.site.findUnique({where:{permanent_code:"DEMO-A"}});
        for (const width of [1440,390,320]) {
            const viewport={width,height:width===1440?1000:844};
            const project=await db.prisma.project.create({data:{name:`SYNTHETIC Browser ${width} ${Date.now()}`,budget:100000,expense_heads:["Labour"]}});
            const make=status=>db.prisma.paymentRequest.create({data:{status,total_amount:40,project_id:project.id,supervisor_id:admin.id,materials:{create:{name:"Labour",quantity:1,unit_price:40,worker_id:worker.id,description:"SYNTHETIC browser verification"}}}});
            const direct=await make("PENDING_PM"), pending=await make("PENDING_ADMIN"), approved=await make("APPROVED");
            const context=await browser.newContext({viewport});
            const login=await context.request.post(`${base}/api/login`,{data:{phone:admin.phone,dob:process.env.ERP107108_DEMO_DOB}});
            assert.equal(login.status(),200);
            const cookies=await context.cookies(); assert.equal(cookies.find(c=>c.name==="token").httpOnly,true);
            assert.ok(cookies.find(c=>c.name==="token").expires>Date.now()/1000);
            const page=await context.newPage();
            await page.addInitScript(()=>localStorage.setItem("permissionsPromptShown","true"));
            page.setDefaultTimeout(20000); page.setDefaultNavigationTimeout(90000);
            const open=async(status,label,projectId=project.id)=>{
                await page.goto(`${base}/superadmin/dashboard/approvals?expenseProject=${projectId}&expenseStatus=${status}`);
                await page.getByRole("button",{name:/^Expand/}).first().click();
                await page.getByRole("button",{name:new RegExp(`${label}$`)}).first().click();
                await page.getByRole("dialog").waitFor();
                await page.getByLabel("Site",{exact:true}).selectOption(site.id);
                await page.getByLabel("Expense head",{exact:true}).selectOption("Labour");
                await page.getByLabel("External payment date").fill(new Date(Date.now()+330*60000).toISOString().slice(0,10));
                await page.getByLabel("External payment reference").fill(`SYNTHETIC-${width}-${status}`);
            };
            await open("PENDING_PM","Direct Approve & Paid");
            await page.evaluate(()=>window.dispatchEvent(new Event("erp-payment-back",{cancelable:true})));
            await page.getByRole("dialog").waitFor({state:"detached"});
            assert.equal(await db.prisma.paymentVoucher.count({where:{request_id:direct.id}}),0);
            record("Payment Back event contract",width,"Dismiss confirmation without submitting","Observed by dispatching the native listener's cancelable browser event; actual Android Back remains pending");
            await open("PENDING_PM","Direct Approve & Paid");
            await page.getByLabel("Remarks (required)").fill("   ");
            await page.getByRole("checkbox").check();
            await page.getByRole("button",{name:"Confirm payment",exact:true}).click();
            await page.getByText("Enter a non-blank remark.",{exact:true}).waitFor();
            assert.equal((await db.prisma.paymentRequest.findUnique({where:{id:direct.id}})).status,"PENDING_PM");
            await page.getByLabel("Remarks (required)").fill("Reviewed externally completed synthetic payment");
            if (width<1440) {await page.setViewportSize({width,height:420}); await page.getByLabel("Remarks (required)").focus();}
            const shot=`screenshots/payment-confirm-${width}.png`;
            const confirm=page.getByRole("button",{name:"Confirm payment",exact:true});
            await confirm.scrollIntoViewIfNeeded(); assert.ok(await confirm.isVisible());
            await page.screenshot({path:`${evidence}/${shot}`,fullPage:false});
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
            record("Payment form: required remarks, explicit external confirmation, no horizontal overflow",width,"Validation blocks blanks; submit remains reachable at reduced viewport height","Observed; 420px height simulates reduced available space, not a real Android keyboard",shot);
            let lost=false, firstBody;
            await page.route("**/direct-approve-and-pay",async route=>{
                if (!lost) {lost=true; firstBody=route.request().postDataJSON(); await route.fetch(); await new Promise(resolve=>setTimeout(resolve,500)); await route.abort("failed");}
                else {assert.deepEqual(route.request().postDataJSON(),firstBody); await route.continue();}
            });
            await confirm.click();
            await page.getByRole("button",{name:"Recording payment…",exact:true}).waitFor();
            assert.equal(await page.getByRole("button",{name:"Recording payment…",exact:true}).isDisabled(),true);
            await page.getByRole("button",{name:"Retry same payment",exact:true}).waitFor();
            await page.getByRole("button",{name:"Retry same payment",exact:true}).click();
            await page.getByRole("dialog").waitFor({state:"detached"});
            await page.unroute("**/direct-approve-and-pay");
            assert.equal(await db.prisma.paymentVoucher.count({where:{request_id:direct.id}}),1);
            assert.equal(await db.prisma.paymentActionLog.count({where:{request_id:direct.id,new_status:"PAID"}}),1);
            record("Direct Approve & Paid with response lost after commit and safe retry",width,"One PAID request, one voucher, one financial audit; identical retry body","Observed against live PostgreSQL");
            await page.setViewportSize(viewport);
            for (const [r,label] of [[pending,"Approve & Paid"],[approved,"Mark as Paid"]]) {
                await open(r.status,label);
                await page.getByRole("checkbox").check();
                await page.getByRole("button",{name:"Confirm payment",exact:true}).click();
                await page.getByRole("dialog").waitFor({state:"detached"});
                assert.equal((await db.prisma.paymentRequest.findUnique({where:{id:r.id}})).status,"PAID");
                record(label,width,"PAID with exactly one voucher; remarks optional","Observed live");
            }
            const overProject=await db.prisma.project.create({data:{name:`SYNTHETIC Browser Override ${width} ${Date.now()}`,budget:0,expense_heads:["Labour"]}});
            const over=await db.prisma.paymentRequest.create({data:{status:"PENDING_PM",total_amount:40,project_id:overProject.id,supervisor_id:admin.id,materials:{create:{name:"Labour",quantity:1,unit_price:40,worker_id:worker.id}}}});
            await open("PENDING_PM","Direct Approve & Paid",overProject.id);
            await page.getByLabel("Remarks (required)").fill("Reviewed synthetic additional allocation");
            await page.getByRole("checkbox").check();
            await page.getByRole("button",{name:"Confirm payment",exact:true}).click();
            await page.getByText(/Confirm the override below/).waitFor();
            assert.equal((await db.prisma.paymentRequest.findUnique({where:{id:over.id}})).status,"PENDING_PM");
            await page.getByLabel("I confirm the budget override for every request in this batch.").check();
            await page.screenshot({path:`${evidence}/screenshots/budget-override-${width}.png`,fullPage:true});
            await page.getByRole("button",{name:"Confirm payment",exact:true}).click();
            await page.getByRole("dialog").waitFor({state:"detached"});
            assert.equal((await db.prisma.paymentRequest.findUnique({where:{id:over.id}})).status,"PAID");
            record("Budget override validation",width,"Initial action rejected, explicit override and remarks required before PAID","Observed live",`screenshots/budget-override-${width}.png`);
            const url=`${base}/superadmin/history?historyTab=vouchers&project=${project.id}&recipient=Worker+A`;
            const pagination=await context.request.get(`${base}/api/payment-vouchers?project=${project.id}&pageSize=1&page=2`);
            assert.equal(pagination.status(),200); const paged=await pagination.json();
            assert.equal(paged.items.length,1); assert.equal(paged.total,3); assert.equal(paged.page,2);
            await page.goto(url);
            await page.getByText("Showing 1–3 of 3 vouchers",{exact:true}).waitFor();
            await page.getByRole("button",{name:/^(More Filters|Filters)( \(\d+\))?$/}).click();
            let searchDialog=page.getByRole("dialog",{name:"Filters",exact:true});
            await searchDialog.getByLabel("Voucher Number",{exact:true}).fill("DOES-NOT-EXIST");
            await searchDialog.getByRole("button",{name:"Apply Filters",exact:true}).click();
            await page.getByRole("heading",{name:"No vouchers found",exact:true}).waitFor();
            await page.getByRole("button",{name:/^(More Filters|Filters)( \(\d+\))?$/}).click();
            searchDialog=page.getByRole("dialog",{name:"Filters",exact:true});
            await searchDialog.getByLabel("Voucher Number",{exact:true}).fill("");
            await searchDialog.getByRole("button",{name:"Apply Filters",exact:true}).click();
            await page.getByText("Showing 1–3 of 3 vouchers",{exact:true}).waitFor();
            await page.getByRole("link",{name:"View Voucher",exact:true}).first().click();
            await page.getByRole("link",{name:"← Back to Payment History",exact:true}).waitFor();
            await page.getByRole("button",{name:"Print / Save PDF",exact:true}).waitFor();
            const detail=`screenshots/voucher-${width}.png`;
            await page.screenshot({path:`${evidence}/${detail}`,fullPage:true});
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
            await page.getByRole("button",{name:"Print / Save PDF",exact:true}).click();
            await page.waitForFunction(()=>document.querySelector('iframe[title="Payment voucher print document"]')?.contentDocument?.body.textContent.includes('MECHWORKS'));
            // Browser print dialogs cannot be validated through headless Chromium. PDF artifact validates the same snapshot layout.
            const v=await db.prisma.paymentVoucher.findFirst({where:{request_id:approved.id}});
            const {voucherHtml}=await import("../lib/voucher-document.js");
            if(width===1440) { const printPage=await context.newPage(); await printPage.setContent(voucherHtml({...v,payment_date:v.payment_date.toISOString(),created_at:v.created_at.toISOString()})); await mkdir("docs/verification/ERP-107-108/print-samples",{recursive:true}); await printPage.pdf({path:"docs/verification/ERP-107-108/print-samples/synthetic-voucher.pdf",format:"A4"}); await printPage.close(); }
            await page.goBack(); await page.getByText("Showing 1–3 of 3 vouchers",{exact:true}).waitFor();
            await page.getByRole("button",{name:/^(More Filters|Filters)( \(\d+\))?$/}).click();
            const filterDialog=page.getByRole("dialog",{name:"Filters",exact:true});
            assert.equal(await filterDialog.getByLabel("Paid To",{exact:true}).inputValue(),"Worker A");
            await filterDialog.getByRole("button",{name:"Cancel",exact:true}).click();await filterDialog.waitFor({state:"hidden"});
            await page.getByRole("button",{name:"All Payment History",exact:true}).click();
            await page.getByRole("region",{name:"Payment history filters"}).waitFor();
            await page.reload();
            assert.equal((await context.request.get(`${base}/api/payment-vouchers`)).status(),200);
            record("Voucher filters, detail/back persistence, print document, All Payment History and session reload",width,"Filtered list/detail accessible; filters preserved on back; session survives reload; printable snapshot","Observed; system print dialog itself is not tested",detail);
            await context.close();
        }
        const unauthorized=await browser.newContext();
        assert.equal((await unauthorized.request.get(`${base}/api/payment-vouchers`)).status(),401);
        assert.equal((await unauthorized.request.get(`${base}/api/payment-vouchers/1`)).status(),401);
        assert.equal((await unauthorized.request.get(`${base}/api/payment-vouchers/context?ids=6`)).status(),401);
        assert.equal((await unauthorized.request.patch(`${base}/api/payment-requests/6/approve-and-pay`,{data:{}})).status(),401);
        await unauthorized.request.post(`${base}/api/login`,{data:{phone:"9901071002",dob:process.env.ERP107108_DEMO_DOB}});
        assert.equal((await unauthorized.request.get(`${base}/api/payment-vouchers`)).status(),403);
        assert.equal((await unauthorized.request.get(`${base}/api/payment-vouchers/1`)).status(),403);
        assert.equal((await unauthorized.request.get(`${base}/api/payment-vouchers/context?ids=6`)).status(),403);
        assert.equal((await unauthorized.request.patch(`${base}/api/payment-requests/6/approve-and-pay`,{data:{}})).status(),403);
        await unauthorized.close();
        record("Voucher session/role restrictions","HTTP","Unauthenticated 401; PM 403","Observed through live session authentication");
    } catch(e) {results.push({name:"Uncompleted browser scenario",status:"FAIL",message:e.message,testDate:new Date().toISOString()}); throw e;}
    finally { await writeFile(`${evidence}/android-test-results.json`,JSON.stringify({platform:"Desktop Edge and responsive browser viewports; Android runtime NOT TESTED",results},null,2)); await browser.close(); await db.close(); }
});
