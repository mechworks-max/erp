import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {fixturePage,projects} from './filter-ui-fixtures.js';
const base=process.env.FILTER_UI_BASE_URL || 'http://127.0.0.1:3107';
if(!['127.0.0.1','localhost'].includes(new URL(base).hostname))throw Error('Use a loopback server only');
const evidence='docs/verification/filter-ui-audit';
const resultFile=process.env.FILTER_UI_RESULTS || `${evidence}/test-logs/browser-results.json`;
let browser;const results=[];
before(async()=>{await mkdir(`${evidence}/screenshots`,{recursive:true});await mkdir(`${evidence}/test-logs`,{recursive:true});browser=await chromium.launch({channel:'msedge'});});
after(async()=>{await writeFile(resultFile,JSON.stringify({date:new Date().toISOString(),browser:browser?.version(),base,data:'Synthetic intercepted API fixtures; no financial writes',androidRuntime:'NOT TESTED',results},null,2));await browser?.close();});
const record=(name,viewport,checks,screenshot)=>results.push({name,viewport,checks,screenshot,status:'PASS'});
async function settled(page){await page.waitForTimeout(300);await page.getByText('Loading vouchers…',{exact:true}).waitFor({state:'hidden'});}
async function openFilters(page){await page.getByRole('button',{name:/^(More Filters|Filters)( \(\d+\))?$/}).click();const dialog=page.getByRole('dialog',{name:'Filters',exact:true});await dialog.waitFor();return dialog;}
async function closeApply(page,dialog){await dialog.getByRole('button',{name:'Apply Filters',exact:true}).click();await dialog.waitFor({state:'hidden'});await settled(page);}
async function geometry(page,scope){return scope.evaluate(element=>{
 const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,height:r.height}};
 const visible=e=>e.getClientRects().length && getComputedStyle(e).visibility!=='hidden';
 return {width:innerWidth,scroll:document.documentElement.scrollWidth,controls:[...element.querySelectorAll('input,select,button')].filter(visible).map(rect),toolbar:[...element.querySelectorAll('[data-filter-primary] input,[data-filter-primary] select,[data-filter-actions] button')].filter(visible).map(rect),primary:[...element.querySelectorAll('[data-filter-primary] input,[data-filter-primary] select')].filter(visible).length};
 });}
const screens=[
 ['approvals','/superadmin/dashboard/approvals','Expense filters'],['manager-approvals','/manager/dashboard/approvals','Expense filters'],
 ['expenses','/manager/dashboard/requests','Expense filters'],['history','/superadmin/history','Payment history filters'],
 ['vouchers','/superadmin/vouchers?pageSize=10','Voucher filters'],['attendance','/superadmin/attendance','Attendance filters'],
 ['analytics','/superadmin/analytics/expense-heads','Analytics filters'],['manager-analytics','/manager/analytics/expense-heads','Analytics filters'],
 ['gallery','/superadmin/gallery','Gallery filters'],['progress','/superadmin/projects/progress','Project progress filters'],
 ['manager-progress','/manager/projects/progress','Project progress filters'],
 ['supervisor-progress','/supervisor/dashboard/progress','Project progress filters'],
];
for(const [name,path,label] of screens)test(`${name}: real layouts at 360/390/768/1024/1440`,{timeout:150000},async()=>{
 const {page,mutations}=await fixturePage(browser,base,path);const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  const region=page.getByRole('region',{name:label,exact:true});await region.waitFor();await settled(page);
  for(const width of [360,390,768,1024,1440]){
   await page.setViewportSize({width,height:1000});await page.waitForTimeout(150);
   const g=await geometry(page,region);assert.ok(g.scroll<=width+1,`${name} ${width}: document overflow ${g.scroll}`);
   if(width<=390)assert.ok(g.primary<=2,`${name}: too many primary filters`);
   for(const r of g.controls){assert.ok(r.left>=-1&&r.right<=width+1,`${name} ${width}: clipped filter`);assert.ok(r.height>=43,`${name}: touch target ${r.height}`);}
   for(let i=0;i<g.controls.length;i++)for(let j=i+1;j<g.controls.length;j++){const a=g.controls[i],b=g.controls[j];assert.ok(a.right<=b.left+1||b.right<=a.left+1||a.bottom<=b.top+1||b.bottom<=a.top+1,`${name}: overlapping filters`);}
   if(width===1440&&g.toolbar.length>1)assert.ok(g.toolbar.every(r=>Math.abs(r.bottom-g.toolbar[0].bottom)<2),'Desktop inputs/actions align');
   const filename=`after-${name}-${width}.png`;await page.screenshot({path:`${evidence}/screenshots/${filename}`,fullPage:true});record(name,{width,height:1000},['no page overflow','visible controls fit and do not overlap','44px controls','at most two mobile primary fields'],filename);
  }
  assert.deepEqual(errors,[]);assert.deepEqual(mutations,[]);
 }finally{await page.close();}
});
test('voucher drafts, combinations, reset, chips, request scope, pagination and back context',{timeout:180000},async()=>{
 const {page,calls,mutations}=await fixturePage(browser,base,'/superadmin/vouchers?pageSize=10&page=3',{width:390});
 const count=()=>calls.filter(c=>c.path==='/api/payment-vouchers').length;
 try{
  await page.getByText('Showing 21–25 of 25 vouchers',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Next',exact:true}).isDisabled(),true);
  let dialog=await openFilters(page);let before=count();
  await dialog.getByLabel('Paid To',{exact:true}).pressSequentially('Worker B');await dialog.getByLabel('Project',{exact:true}).selectOption('2');
  await page.waitForTimeout(250);assert.equal(count(),before,'Typing draft must not fetch');
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(count(),before);assert.equal(new URL(page.url()).searchParams.get('page'),'3');
  dialog=await openFilters(page);assert.equal(await dialog.getByLabel('Paid To',{exact:true}).inputValue(),'');
  await dialog.getByLabel('Project',{exact:true}).selectOption('1');await dialog.getByLabel('Paid To',{exact:true}).fill('Worker A');await dialog.getByLabel('Site',{exact:true}).fill('Site A');await dialog.getByLabel('Expense Category',{exact:true}).fill('Labour');
  await closeApply(page,dialog);assert.equal(count(),before+1,'One batched request');
  let q=new URL(page.url()).searchParams;assert.equal(q.has('page'),false);assert.equal(q.get('project'),'1');assert.equal(q.get('recipient'),'Worker A');assert.equal(q.get('expenseHead'),'Labour');
  await page.getByText('Showing 1–5 of 5 vouchers',{exact:true}).waitFor();assert.equal(await page.getByRole('navigation',{name:'Voucher pages'}).count(),0);
  await page.getByRole('button',{name:'Filters (4)',exact:true}).waitFor();assert.ok((await page.getByRole('button',{name:'Remove Project filter'}).innerText()).includes(projects[0].name));
  before=count();dialog=await openFilters(page);await dialog.getByRole('button',{name:'Reset Filters',exact:true}).click();assert.equal(await dialog.getByLabel('Project',{exact:true}).inputValue(),'');assert.equal(count(),before);
  await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await dialog.waitFor({state:'hidden'});assert.equal(new URL(page.url()).searchParams.get('project'),'1');
  await page.getByRole('button',{name:'Remove Expense Category filter'}).click();await settled(page);assert.equal(new URL(page.url()).searchParams.has('expenseHead'),false);await page.getByText('Showing 1–10 of 13 vouchers',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Next',exact:true}).click();await page.getByText('Showing 11–13 of 13 vouchers',{exact:true}).waitFor();const list=page.url();
  await page.getByRole('link',{name:'View Voucher',exact:true}).first().click();await page.getByRole('heading',{name:'Payment Voucher',exact:true}).waitFor();
  await page.getByRole('link',{name:'Back to Vouchers',exact:true}).click();await page.getByText('Showing 11–13 of 13 vouchers',{exact:true}).waitFor();assert.equal(page.url(),list);
  await page.getByRole('link',{name:'View Voucher',exact:true}).first().click();await page.getByRole('heading',{name:'Payment Voucher',exact:true}).waitFor();await page.goBack();await page.getByText('Showing 11–13 of 13 vouchers',{exact:true}).waitFor();assert.equal(page.url(),list);
  await page.getByRole('button',{name:'Clear All',exact:true}).click();await settled(page);assert.equal(new URL(page.url()).searchParams.has('page'),false);await page.getByText('Showing 1–10 of 25 vouchers',{exact:true}).waitFor();
  dialog=await openFilters(page);await dialog.getByLabel('Voucher Number',{exact:true}).fill('DOES-NOT-EXIST');await closeApply(page,dialog);await page.getByRole('heading',{name:'No vouchers found',exact:true}).waitFor();assert.equal(await page.getByRole('navigation',{name:'Voucher pages'}).count(),0);
  await page.getByRole('button',{name:'Clear All',exact:true}).click();await settled(page);
  await page.goto(base+'/superadmin/vouchers?requestId=50');await page.getByText('Viewing vouchers for Request #50',{exact:true}).waitFor();await page.getByText('Showing 1–1 of 1 vouchers',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Show All Vouchers',exact:true}).click();await page.getByText('Showing 1–25 of 25 vouchers',{exact:true}).waitFor();assert.equal(new URL(page.url()).searchParams.has('requestId'),false);
  assert.deepEqual(mutations,[]);record('voucher behavior',{width:390},['draft/cancel/apply/reset','one request per apply','substring AND semantics','names/chips/count','page reset/ranges/bounds','detail link/browser back','requestId/show all','helpful empty state']);
 }finally{await page.close();}
});
test('dialog browser/native Back, Escape, focus trap, reduced height and safe return links',{timeout:120000},async()=>{
 const origin='/superadmin/dashboard/approvals?expenseProject=1&expenseStatus=PAID';
 const {page,mutations}=await fixturePage(browser,base,`/superadmin/vouchers?requestId=50&returnTo=${encodeURIComponent(origin)}`,{width:360,height:420});
 try{
  await page.getByText('Showing 1–1 of 1 vouchers',{exact:true}).waitFor();const original=page.url();let dialog=await openFilters(page);
  await dialog.getByLabel('Voucher Number',{exact:true}).fill('draft');await dialog.getByLabel('Voucher Number',{exact:true}).focus();
  for(const name of ['Reset Filters','Apply Filters']){const r=await dialog.getByRole('button',{name,exact:true}).boundingBox();assert.ok(r.y>=0 && r.y+r.height<=420,'Footer accessible at reduced height');}
  const opaque=await dialog.evaluate(e=>{const probe=document.createElement('div');probe.style.background='var(--card)';document.body.appendChild(probe);const result=getComputedStyle(e).backgroundColor===getComputedStyle(probe).backgroundColor;probe.remove();return result;});assert.equal(opaque,true,'Dialog uses opaque theme card surface');
  await page.screenshot({path:`${evidence}/screenshots/dialog-360x420.png`,fullPage:true});
  await dialog.getByRole('button',{name:'Apply Filters',exact:true}).focus();await page.keyboard.press('Tab');assert.equal(await dialog.getByRole('button',{name:'Close Filters'}).evaluate(e=>e===document.activeElement),true);
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});assert.equal(page.url(),original);
  dialog=await openFilters(page);await dialog.getByLabel('Paid To',{exact:true}).fill('discard');await page.goBack();await dialog.waitFor({state:'hidden'});assert.equal(page.url(),original);
  dialog=await openFilters(page);assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('erp-filter-back',{cancelable:true}))),false);await dialog.waitFor({state:'hidden'});assert.equal(page.url(),original);
  assert.equal(await page.getByRole('link',{name:'← Back to Expense Approvals',exact:true}).getAttribute('href'),origin);
  await page.getByRole('link',{name:'View Voucher',exact:true}).click();await page.getByRole('heading',{name:'Payment Voucher',exact:true}).waitFor();await page.getByRole('link',{name:'← Back to Expense Approvals',exact:true}).click();await page.getByRole('region',{name:'Expense filters'}).waitFor();assert.equal(new URL(page.url()).search, new URL(origin,base).search);
  await page.goto(base+'/superadmin/vouchers?voucher=1&returnTo=https%3A%2F%2Fevil.example');await page.getByRole('heading',{name:'Payment Voucher',exact:true}).waitFor();assert.equal(await page.getByRole('link',{name:'← Back to Payment History',exact:true}).getAttribute('href'),'/superadmin/history');
  assert.deepEqual(mutations,[]);record('navigation and dialog',{width:360,height:420},['Escape/browser Back/native event cancel draft','focus trap','footer accessible with reduced viewport (keyboard approximation)','origin restores expense URL','external return rejected']);
 }finally{await page.close();}
});
test('voucher print document, network retry and embedded history preservation',{timeout:120000},async()=>{
 const {page,mutations}=await fixturePage(browser,base,'/superadmin/history?historyTab=vouchers&project=1&pageSize=10&page=2',{width:390});
 try{
  await page.addInitScript(()=>{window.print=()=>{top.__printCalls=(top.__printCalls||0)+1;};});
  await page.getByText('Showing 11–13 of 13 vouchers',{exact:true}).waitFor();const original=page.url();await page.getByRole('link',{name:'View Voucher',exact:true}).first().click();await page.getByRole('heading',{name:'Payment Voucher',exact:true}).waitFor();
  await page.getByRole('button',{name:'Print / Save PDF',exact:true}).click();await page.waitForFunction(()=>window.__printCalls===1);
  const printFrame=page.frameLocator('iframe[title="Payment voucher print document"]');assert.ok((await printFrame.locator('body').innerText()).includes('Synthetic Worker A'));assert.ok((await printFrame.locator('body').innerText()).includes('2027/01/'));
  await page.getByRole('link',{name:'← Back to Payment History',exact:true}).click();await page.getByText('Showing 11–13 of 13 vouchers',{exact:true}).waitFor();assert.equal(page.url(),original);
  await page.getByRole('button',{name:'All Payment History',exact:true}).click();await page.getByRole('region',{name:'Payment history filters'}).waitFor();await page.getByRole('button',{name:'Payment Vouchers',exact:true}).click();await page.getByText('Showing 11–13 of 13 vouchers',{exact:true}).waitFor();
  let fail=true;await page.route('**/api/payment-vouchers?**',async route=>{if(fail){fail=false;await route.abort('internetdisconnected');}else await route.fallback();});
  await page.getByRole('button',{name:'Previous',exact:true}).click();await page.getByRole('button',{name:'Retry',exact:true}).waitFor();await page.getByRole('button',{name:'Retry',exact:true}).click();await page.getByText('Showing 1–10 of 13 vouchers',{exact:true}).waitFor();
  assert.deepEqual(mutations,[]);record('printing/retry/history',{width:390},['real generated print document; browser print call stubbed','embedded detail preserves page and filters','history tabs retain voucher state','interrupted GET safe retry']);
 }finally{await page.close();}
});
test('attendance draft applies original API keys and worker search keeps focus',{timeout:120000},async()=>{
 const {page,calls}=await fixturePage(browser,base,'/superadmin/attendance',{width:390});
 try{
  await page.getByRole('region',{name:'Attendance filters'}).waitFor();await page.waitForTimeout(500);let dialog=await openFilters(page);const before=calls.filter(c=>c.path==='/api/attendance/admin').length;
  await dialog.getByLabel('Employee Name',{exact:true}).pressSequentially('Synthetic');await dialog.getByLabel('Employee Role',{exact:true}).selectOption('PROJECT_MANAGER');await dialog.getByLabel('Attendance Status',{exact:true}).selectOption('CHECKED_OUT');assert.equal(calls.filter(c=>c.path==='/api/attendance/admin').length,before);
  await closeApply(page,dialog);await page.waitForTimeout(300);const requests=calls.filter(c=>c.path==='/api/attendance/admin');assert.equal(requests.length,before+1);const q=new URLSearchParams(requests.at(-1).query);assert.equal(q.get('name'),'Synthetic');assert.equal(q.get('role'),'PROJECT_MANAGER');assert.equal(q.get('status'),'CHECKED_OUT');
  await page.getByRole('button',{name:'Summary',exact:true}).click();await page.getByText('No attendance data found for this period.',{exact:true}).waitFor();record('attendance draft',{width:390},['one request on Apply','same month/year/siteId/role/name/status API keys','summary toggle preserved']);
 }finally{await page.close();}
 const context=await browser.newContext({viewport:{width:390,height:1000}});
 try{
  const response=await context.request.post(base+'/api/login',{data:{phone:'9901071001',dob:process.env.ERP107108_DEMO_DOB}});assert.equal(response.status(),200,'Local synthetic login required for server-rendered worker page');
  const cookies=await context.cookies();
  const worker=await fixturePage(browser,base,'/superadmin/workers',{width:390});
  // fixturePage owns its context; add the authenticated cookie, then reload SSR.
  try{await worker.page.context().addCookies(cookies);await worker.page.goto(base+'/superadmin/workers');const input=worker.page.getByLabel('Search Workers');await input.waitFor();await input.pressSequentially('technician');assert.equal(await input.inputValue(),'technician');assert.equal(await input.evaluate(e=>document.activeElement===e),true);await worker.page.getByText('Synthetic Worker A with a Long Recipient Name',{exact:true}).waitFor();
   await worker.page.screenshot({path:`${evidence}/screenshots/after-workers-390.png`,fullPage:true});await worker.page.setViewportSize({width:1440,height:1000});await worker.page.screenshot({path:`${evidence}/screenshots/after-workers-1440.png`,fullPage:true});record('worker search',{width:390},['real local synthetic session gates server page','name/designation search','continuous typing retains focus']);
  }finally{await worker.page.close();}
 }finally{await context.close();}
});

test('voucher primary drafts and applying Reset Filters',{timeout:60000},async()=>{
 const {page,calls}=await fixturePage(browser,base,'/superadmin/vouchers?pageSize=10&page=2');
 try{
  await page.getByText('Showing 11–20 of 25 vouchers',{exact:true}).waitFor();const before=calls.filter(c=>c.path==='/api/payment-vouchers').length;
  await page.getByLabel('Payment Month',{exact:true}).fill('2026-12');await page.getByLabel('Project',{exact:true}).selectOption('1');await page.waitForTimeout(200);assert.equal(calls.filter(c=>c.path==='/api/payment-vouchers').length,before);
  await page.getByRole('button',{name:'Apply Filters',exact:true}).click();await page.getByRole('heading',{name:'No vouchers found',exact:true}).waitFor();assert.equal(calls.filter(c=>c.path==='/api/payment-vouchers').length,before+1);assert.equal(new URL(page.url()).searchParams.has('page'),false);
  const d=await openFilters(page);await d.getByRole('button',{name:'Reset Filters',exact:true}).click();assert.equal(calls.filter(c=>c.path==='/api/payment-vouchers').length,before+1);await closeApply(page,d);await page.getByText('Showing 1–10 of 25 vouchers',{exact:true}).waitFor();assert.equal(new URL(page.url()).searchParams.has('month'),false);assert.equal(new URL(page.url()).searchParams.has('project'),false);
  record('primary drafts/reset apply',{width:1440},['primary changes do not fetch until Apply','one combined fetch','page resets','dialog Reset only commits on Apply']);
 }finally{await page.close();}
});
test('project status toolbar retains default and switching at all widths',{timeout:60000},async()=>{
 const {page,mutations}=await fixturePage(browser,base,'/superadmin/dashboard/projects');
 try{
  const unfinished=page.getByRole('button',{name:'Unfinished',exact:true}),finished=page.getByRole('button',{name:'Finished',exact:true});await unfinished.waitFor();
  for(const width of [360,390,768,1024,1440]){
   await page.setViewportSize({width,height:1000});for(const item of [unfinished,finished]){const r=await item.boundingBox();assert.ok(r.x>=0&&r.x+r.width<=width+1&&r.height>=44);}
   await finished.click();await page.getByText('No finished projects found.',{exact:true}).waitFor();await unfinished.click();await page.getByText(projects[0].name,{exact:true}).waitFor();
   const file=`after-project-status-${width}.png`;await page.screenshot({path:`${evidence}/screenshots/${file}`,fullPage:true});record('project status toolbar',{width,height:1000},['two primary controls fit','44px targets','ACTIVE/FINISHED behavior unchanged'],file);
  }
  assert.deepEqual(mutations,[]);
 }finally{await page.close();}
});
