// Synthetic API fixtures rendered by the real local application. No database writes.
export const projects = [
    {id:1,name:"Synthetic Nagpur Manufacturing and Maintenance Project with a Long Name",status:"ACTIVE",expense_heads:["Labour","Materials"],budget:"100000",managers:[]},
    {id:2,name:"Synthetic Pune Installation Project",status:"ACTIVE",expense_heads:["Labour","Materials"],budget:"100000",managers:[]},
];
export const vouchers = Array.from({length:25},(_,i)=>({
    id:i+1,request_id:50+i,number:`2027/01/SITE-${i%2?'B':'A'}/${String(i+1).padStart(4,'0')}`,
    payment_date:"2027-01-02T00:00:00.000Z",recipient_id:i%2+1,recipient_type:"WORKER",
    recipient_name:i%2?"Synthetic Worker B":"Synthetic Worker A with a Long Recipient Name",
    project_id:i%2+1,project_name:projects[i%2].name,site_name:i%2?"Synthetic Site B":"Synthetic Site A",site_code:i%2?'SITE-B':'SITE-A',
    expense_head:i%3?"Materials":"Labour",amount:(1500+i).toFixed(2),currency:"INR",actor_id:3,
    payment_reference:`SYNTHETIC-REFERENCE-${i+1}`,remarks:"Synthetic paid voucher",created_at:"2027-01-02T06:00:00.000Z",
}));
export const expenses=projects.flatMap(p=>['PENDING_PM','PENDING_ADMIN','APPROVED','PAID','REJECTED'].map((status,i)=>({
    id:status==='PAID'?49+p.id:p.id*100+i,project_id:p.id,project:p,status,total_amount:'40.00',
    supervisor:{name:'Synthetic submitter'},pm:{name:'Synthetic manager'},created_at:'2027-01-01T12:00:00.000Z',
    materials:[{id:p.id*100+i,name:'Labour',description:'Synthetic fixture',quantity:1,unit_price:'40.00',worker_id:1}],
})));
export async function fixturePage(browser,base,path,{width=1440,height=1000}={}) {
    const page=await browser.newPage({viewport:{width,height}});
    page.setDefaultNavigationTimeout(90000);page.setDefaultTimeout(20000);
    await page.addInitScript(()=>localStorage.setItem('permissionsPromptShown','true'));
    const calls=[],mutations=[];
    await page.route('**/api/**',async route=>{
        const req=route.request(),url=new URL(req.url()),q=url.searchParams;
        calls.push({path:url.pathname,query:q.toString(),method:req.method()});
        let data=[],status=200;
        if(req.method()!=='GET'){mutations.push({path:url.pathname,method:req.method()});status=403;data={error:'Mutations disabled in filter UI fixtures'};}
        else if(url.pathname==='/api/projects')data=projects;
        else if(url.pathname==='/api/verify')data={role:path.startsWith('/manager')?'PROJECT_MANAGER':path.startsWith('/supervisor')?'SUPERVISOR':'SUPER_ADMIN',name:'Synthetic reviewer',authenticated:true};
        else if(url.pathname==='/api/payment-requests'){
            let rows=expenses.filter(r=>(!q.get('project')||String(r.project_id)===q.get('project'))&&(!q.get('status')||q.get('status')==='ALL'||r.status===q.get('status')));
            data=path.includes('/history')?rows:rows.map(r=>({...r,isClubbed:true,clubKey:`fixture-${r.id}`,requestIds:[r.id],subRequests:[r],
                approvableRequestIds:['PENDING_PM','PENDING_ADMIN'].includes(r.status)?[r.id]:[],
                directApprovableRequestIds:r.status==='PENDING_PM'?[r.id]:[],payableRequestIds:r.status==='APPROVED'?[r.id]:[]}));
        } else if(url.pathname.endsWith('/group-details'))data=expenses.filter(r=>(q.get('ids')||'').split(',').includes(String(r.id)));
        else if(url.pathname.endsWith('/history'))data=[];
        else if(url.pathname==='/api/payment-vouchers'){
            const contains=(value,search)=>!search||String(value).toLowerCase().includes(search.toLowerCase());
            const rows=vouchers.filter(v=>(!q.get('month')||v.payment_date.startsWith(q.get('month')))&&(!q.get('project')||String(v.project_id)===q.get('project'))
                &&(!q.get('requestId')||String(v.request_id)===q.get('requestId'))&&contains(v.site_name,q.get('site'))&&contains(v.recipient_name,q.get('recipient'))
                &&contains(v.expense_head,q.get('expenseHead'))&&contains(v.number,q.get('number')));
            const pageIndex=Number(q.get('page')||1),pageSize=Number(q.get('pageSize')||25);
            data={items:rows.slice((pageIndex-1)*pageSize,pageIndex*pageSize),total:rows.length,page:pageIndex,pageSize};
        }else if(/^\/api\/payment-vouchers\/\d+$/.test(url.pathname))data=vouchers.find(v=>v.id===Number(url.pathname.split('/').at(-1)));
        else if(url.pathname==='/api/attendance/sites')data=[{id:'00000000-0000-4000-8000-00000000000a',name:'Synthetic Site A'},{id:'00000000-0000-4000-8000-00000000000b',name:'Synthetic Site B'}];
        else if(url.pathname==='/api/attendance/admin')data={summary:[],rawRecords:[],denominator:31};
        else if(url.pathname==='/api/workers')data=[{id:1,name:'Synthetic Worker A with a Long Recipient Name',designation:'Synthetic technician',phone:'9900000000',status:'ACTIVE',joining_date:'2027-01-01T00:00:00Z'}];
        else if(url.pathname==='/api/analytics/expense-heads')data={selectedHeadAmount:1000,otherCategoriesAmount:2000,totalAmount:3000,totalSpent:3000,breakdown:{Labour:1000,Materials:2000}};
        else if(url.pathname==='/api/materials/stored')data=[];
        else if(url.pathname==='/api/members')data=[];
        await route.fulfill({status,json:data??{error:'Not found'}});
    });
    await page.goto(base+path,{waitUntil:'domcontentloaded'});
    return {page,calls,mutations};
}
