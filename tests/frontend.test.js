import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
const read=n=>readFileSync(new URL('../public/'+n,import.meta.url),'utf8');
const delay=()=>new Promise(r=>setTimeout(r,20));
async function eventually(fn){for(let i=0;i<100;i++){if(fn())return;await delay();}assert.ok(fn(),'Expected UI state not reached');}
function createUI(role,loggedIn=true,globalMatches=[]){
 const dom=new JSDOM(read('index.html'),{url:'https://test.local/',runScripts:'outside-only'});
 const w=dom.window,d=w.document;const actions=[],uploads=[];
 w.URL.createObjectURL=()=> 'blob:test';w.URL.revokeObjectURL=()=>{};w.HTMLImageElement.prototype.decode=async()=>{};
 w.confirm=()=>true;w.alert=()=>{};
 if(!w.crypto.randomUUID)w.crypto.randomUUID=()=> 'aaaaaaaa-aaaa-4aaa-8aaa-'+Math.random().toString().slice(2,14).padEnd(12,'0');
 let uploaded=false;
 w.fetch=async (url,options)=>{
  if(String(url).startsWith('https://storage.example/')){uploads.push(url);uploaded=true;return {ok:true};}
  const b=JSON.parse(options.body);actions.push(b);
  let data;
  switch(b.action){
   case 'me':if(!loggedIn)return {ok:false,status:401,json:async()=>({error:'Not signed in'})};data={id:'user-id',code:'K7TX9M',threads:'@test',role,email:'test@example.com',zalo:'0912345678'};break;
   case 'register':data={id:'new-user',code:'A7BC9D',threads:b.threads,role:'member',email:b.email,zalo:b.zalo};break;
   case 'leaderboard':data=[{ranking:1,threads:'@member',orders:3,votes:15},{ranking:2,threads:'@other',orders:1,votes:5}];break;
   case 'leader-summary':data=[{threads:'@member',role:'member',email:'m@example.com',zalo:'0912345678',orders:3,points:15,duplicate_orders:1,active:true}];break;
   case 'reviews':data=b.all?[{id:'review-id',threads:'@member',reason:'duplicate',order_id:'TEST001',image_ready:true,status:'pending',original_threads:'@other'}]:[];break;
   case 'mail-list':data={date:'2026-12-22',total:1,rows:[{id:'mail-id',email:'account@example.com',assignee:'@test',assignee_code:'K7TX9M',daily_status:'ready'}]};break;
   case 'mail-daily':data={date:'2026-12-22',rows:[{threads:'@test',code:'K7TX9M',done:1,errors:0,expected:5,proofs:3,pending:1,points:30}]};break;
   case 'mail-errors':data=[];break;
   case 'mail-secret':data={password:'ExamplePass'};break;
   case 'mail-mark':data={status:b.status,date:'2026-12-22'};break;
   case 'mail-import':data=b.rows.map(r=>({line:r.line,email:r.email,status:'inserted'}));break;
   case 'history':case 'duplicate-history':data=[];break;
   case 'my-summary':data={orders:1,points:5};break;
   case 'check-orders':if(globalMatches===null)return {ok:false,status:503,json:async()=>({error:'DB unavailable'})};data=b.codes.filter(code=>globalMatches.includes(code));break;
   case 'submit':data=b.rows.map((r,i)=>i===0?{client_id:r.client_id,status:'saved'}:{client_id:r.client_id,status:'review',reason:'duplicate',review_id:'review-id',image_ready:false});break;
   case 'review-upload':data=uploaded?{ready:true}:{ready:false,upload_url:'https://storage.example/signed-url'};break;
   default:throw new Error('Unmocked '+b.action);
  }
  return {ok:true,status:200,json:async()=>({data})};
 };
 // Test double only: not shipped as OCR implementation. Actual extraction code receives recognized text.
 w.Tesseract={createWorker:async()=>({setParameters:async()=>{},recognize:async()=>({data:{text:'Thanh toán thành công\nTên CONGB\nSau bình chọn 172.250\nGói điểm 10\nMã đơn hàng #TEST001',confidence:92,blocks:[]}}),terminate:async()=>{}})};
 w.eval(read('mail-vault.js'));w.eval(read('portal.js'));w.eval(read('extract.js'));w.eval(read('duplicates.js'));w.eval(read('app.js'));
 return {dom,w,d,actions,uploads};
}
test('member screen: 2 OCR results, only rejected proof uploaded, ranking visible',async()=>{
 const {dom,w,d,actions,uploads}=createUI('member');
 try{
  await eventually(()=>!d.getElementById('scanView').hidden);
  assert.equal(d.getElementById('leaderNav').hidden,true);
  const input=d.getElementById('file');Object.defineProperty(input,'files',{value:[new w.File(['x'],'first.png',{type:'image/png'}),new w.File(['y'],'duplicate.png',{type:'image/png'})]});input.dispatchEvent(new w.Event('change'));
  d.getElementById('scan').click();await eventually(()=>!d.getElementById('saveAll').disabled);
  d.getElementById('saveAll').click();await eventually(()=>d.getElementById('saveMessage').textContent.includes('ảnh chờ duyệt'));
  assert.equal(uploads.length,1);const submitted=actions.find(a=>a.action==='submit');assert.equal(submitted.rows.length,2);assert.equal(submitted.rows[0].order_id,'#TEST001');assert.ok(submitted.rows[0].request_id);assert.equal('file' in submitted.rows[0],false);
  assert.match(d.getElementById('batchRows').textContent,/Đã lưu · \+10 vote/);assert.match(d.getElementById('batchRows').textContent,/Chờ leader duyệt/);
  d.querySelector('[data-view="ranking"]').click();await eventually(()=>d.getElementById('rankingRows').textContent.includes('@member'));assert.match(d.getElementById('rankingRows').textContent,/15/);
 }finally{dom.window.close();}
});
test('leader screen: member dashboard and pending review visible',async()=>{
 const {dom,d}=createUI('leader');try{
  await eventually(()=>!d.getElementById('leaderNav').hidden);d.getElementById('leaderNav').click();
  await eventually(()=>d.getElementById('reviewRows').textContent.includes('Trùng mã'));
  assert.equal(d.getElementById('leaderPoints').textContent,'15');assert.match(d.getElementById('reviewRows').textContent,/@other/);
 }finally{dom.window.close();}
});

test('free member registration requires no invite and displays generated code',async()=>{
 const {dom,d,w,actions}=createUI('member',false);try{
  await eventually(()=>!d.getElementById('registerTab').disabled);
  d.getElementById('registerTab').click();
  assert.equal(d.getElementById('inviteField').hidden,true);
  assert.equal(d.getElementById('activateCode').required,false);
  for(const [id,value] of Object.entries({threads:'@new',profileEmail:'new@example.com',zalo:'0912345678',newPassword:'longPassword123',confirmPassword:'longPassword123'}))d.getElementById(id).value=value;
  d.getElementById('activateForm').dispatchEvent(new w.Event('submit',{cancelable:true}));
  await eventually(()=>!d.getElementById('scanView').hidden);
  const a=actions.find(a=>a.action==='register');assert.ok(a);assert.equal('code' in a,false);assert.equal('role' in a,false);
  assert.equal(d.getElementById('ownCode').textContent,'A7BC9D');assert.equal(d.getElementById('leaderNav').hidden,true);
 }finally{dom.window.close();}
});

test('member mail vault uses own assigned account, copy, done and daily target',async()=>{
 const {dom,w,d,actions}=createUI('member');try{
  let copied;Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async v=>{copied=v;}}});
  await eventually(()=>!d.getElementById('scanView').hidden);d.getElementById('mailNav').click();
  await eventually(()=>d.querySelector('.mail-email'));assert.equal(d.getElementById('mailImportPanel').hidden,true);
  await eventually(()=>d.getElementById('mailExpected').textContent==='5');assert.match(d.getElementById('mailReconcile').textContent,/Thiếu 2/);
  d.querySelector('.mail-email').click();await eventually(()=>copied==='account@example.com');
  assert.ok(!actions.some(a=>a.action==='mail-secret'));d.querySelector('.mail-password button').click();
  await eventually(()=>d.querySelector('.mail-password-value').textContent==='ExamplePass');
  d.querySelector('.mail-status-actions .primary').click();await eventually(()=>actions.some(a=>a.action==='mail-mark'&&a.status==='done'));
 }finally{dom.window.close();}
});
test('leader imports CSV, sees preview without passwords',async()=>{
 const {dom,w,d,actions}=createUI('leader');try{
  await eventually(()=>!d.getElementById('leaderNav').hidden);d.getElementById('mailNav').click();
  await eventually(()=>!d.getElementById('mailImportPanel').hidden);
  const csv='email,password,member\r\nmail@example.com,"secret,password",@test';
  const parsed=w.VoteMailVault.parseCsv(csv);assert.equal(parsed.rows[0].password,'secret,password');
  const input=d.getElementById('mailFile');Object.defineProperty(input,'files',{value:[{size:csv.length,text:async()=>csv}]});input.dispatchEvent(new w.Event('change'));
  await eventually(()=>!d.getElementById('mailImport').disabled);assert.ok(!d.getElementById('mailPreviewRows').textContent.includes('secret,password'));
  d.getElementById('mailImport').click();await eventually(()=>d.getElementById('mailImportStatus').textContent.includes('Hoàn tất'));
  assert.equal(actions.find(a=>a.action==='mail-import').rows[0].assignee,'@test');
 }finally{dom.window.close();}
});
test('extract Vietnamese proof labels and flag missing total / wrong package',async()=>{
 const {dom,w,d}=createUI('member');try{
  const valid=w.VoteExtract.extract('Thanh toán thành công\nTên CONGB\nTổng điểm sau vote 172.250\nGói vote 10\nMã đơn hàng #TEST001');
  assert.equal(valid.result.artist,'CONGB');assert.equal(valid.result.vote_count,10);assert.equal(valid.result.total_after_vote,172250);
  const invalid=w.VoteExtract.extract('Thanh toán thành công\nTên OTHER\nGói điểm 5\nMã đơn hàng #TEST002');assert.equal(invalid.result.total_after_vote,null);
  await eventually(()=>!d.getElementById('scanView').hidden);
  w.Tesseract.createWorker=async()=>({setParameters:async()=>{},recognize:async()=>({data:{text:'Thanh toán thành công\nTên OTHER\nGói điểm 5\nMã đơn hàng #TEST002',confidence:92,blocks:[]}}),terminate:async()=>{}});
  const input=d.getElementById('file');Object.defineProperty(input,'files',{value:[new w.File(['x'],'wrong.png',{type:'image/png'})]});input.dispatchEvent(new w.Event('change'));
  d.getElementById('scan').click();await eventually(()=>!d.getElementById('saveAll').disabled);
  assert.match(d.getElementById('proofNote').textContent,/Thiếu hoặc sai tổng điểm/);
  assert.match(d.getElementById('proofNote').textContent,/Gói điểm không phải 10/);
  assert.equal(d.getElementById('vote_count').readOnly,true);
 }finally{dom.window.close();}
});

test('single proof with code from another member is flagged globally before saving',async()=>{
 const {dom,w,d,actions}=createUI('member',true,['TEST001']);
 try{
  await eventually(()=>!d.getElementById('scanView').hidden);
  const input=d.getElementById('file');Object.defineProperty(input,'files',{value:[new w.File(['x'],'old-proof.png',{type:'image/png'})]});input.dispatchEvent(new w.Event('change'));
  d.getElementById('scan').click();await eventually(()=>!d.getElementById('saveAll').disabled);
  assert.deepEqual(actions.find(a=>a.action==='check-orders').codes,['TEST001']);
  assert.ok(!actions.some(a=>a.action==='submit'));assert.equal(d.getElementById('globalDupCount').textContent,'1');assert.equal(d.getElementById('dupCount').textContent,'0');
  assert.match(d.getElementById('batchRows').textContent,/Trùng toàn hệ thống/);assert.match(d.getElementById('duplicateDetail').textContent,/kho chung của tất cả Member/);
  d.getElementById('duplicateFilter').value='global';d.getElementById('duplicateFilter').dispatchEvent(new w.Event('change'));
  assert.match(d.getElementById('batchRows').textContent,/old-proof.png/);
 }finally{dom.window.close();}
});
test('failed global lookup shows unverified state, no false no-duplicate label',async()=>{
 const {dom,w,d}=createUI('member',true,null);
 try{
  await eventually(()=>!d.getElementById('scanView').hidden);
  const input=d.getElementById('file');Object.defineProperty(input,'files',{value:[new w.File(['x'],'proof.png',{type:'image/png'})]});input.dispatchEvent(new w.Event('change'));
  d.getElementById('scan').click();await eventually(()=>!d.getElementById('saveAll').disabled);
  assert.match(d.getElementById('batchRows').textContent,/Chưa đối chiếu kho/);
  assert.match(d.getElementById('err').textContent,/database vẫn kiểm tra trùng toàn hệ thống/);
  assert.equal(d.getElementById('uniqueCount').textContent,'0');
 }finally{dom.window.close();}
});
