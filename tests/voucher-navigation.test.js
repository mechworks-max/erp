import {test} from 'node:test';
import assert from 'node:assert/strict';
import {safeVoucherReturn,voucherRequestHref,voucherReturnLabel} from '../lib/voucher-navigation.js';
test('voucher returns preserve allowed expense/history filter context',()=>{
 for(const path of ['/superadmin/dashboard?expenseProject=2','/superadmin/dashboard/approvals?expenseStatus=PAID&expenseProject=1','/superadmin/history?historyTab=vouchers&page=3&recipient=Worker%20A']){
  assert.equal(safeVoucherReturn(path),path);
  const href=new URL(voucherRequestHref(50,path),'https://erp.invalid');
  assert.equal(href.searchParams.get('requestId'),'50');assert.equal(href.searchParams.get('returnTo'),path);
 }
 assert.equal(voucherReturnLabel('/superadmin/dashboard/approvals?expenseProject=1'),'Back to Expense Approvals');
});
test('voucher returns reject external, malformed and unauthorized paths',()=>{
 for(const value of [null,'https://example.com','//example.com','/\\example.com','/login','/superadmin/history/elsewhere','/superadmin/%68istory','/superadmin/history\n','/superadmin/history?x='+ 'x'.repeat(4097)])assert.equal(safeVoucherReturn(value),'/superadmin/history',String(value).slice(0,80));
});
