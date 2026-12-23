import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
const read=n=>readFileSync(new URL('../public/'+n,import.meta.url),'utf8');
const delay=()=>new Promise(r=>setTimeout(r,20));
async function eventually(fn){for(let i=0;i<100;i++){if(fn())return;await delay();}assert.ok(fn(),'Expected UI state not reached');}
function createUI(role,loggedIn=true,globalMatches=[],ocrText=null){
 const dom=new JSDOM(read('index.html'),{url:'https://test.local/',runScripts:'outside-only'});
 const w=dom.window,d=w.document;const actions=[],uploads=[];
 w.URL.createObjectURL=()=> 'blob:test';w.URL.revokeObjectURL=()=>{};w.HTMLImageElement.prototype.decode=async()=>{};
 w.confirm=()=>true;w.alert=()=>{};
 if(!w.crypto.randomUUID)w.crypto.randomUUID=()=> 'aaaaaaaa-aaaa-4aaa-8aaa-'+Math.random().toString().slice(2,14).padEnd(12,'0');
 let uploaded=false;
 let kpiTarget=10;const testToday=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 w.fetch=async (url,options)=>{
  if(String(url).startsWith('https://storage.example/')){uploads.push(url);uploaded=true;return {ok:true};}
  const b=JSON.parse(options.body);actions.push(b);
  let data;
  switch(b.action){
   case 'me':if(!loggedIn)return {ok:false,status:401,json:async()=>({error:'Not signed in'})};data={id:'user-id',code:'K7TX9M',threads:'@test',role,email:'test@example.com',zalo:'0912345678'};break;
   case 'register':data={id:'new-user',code:'A7BC9D',threads:b.threads,role:'member',email:b.email,zalo:b.zalo};break;
   case 'leaderboard':data=[{ranking:1,threads:'@member',orders:3,votes:15},{ranking:2,threads:'@other',orders:1,votes:5}];break;
   case 'leader-summary':data=[{threads:'@member',role:'member',email:'m@example.com',zalo:'0912345678',orders:3,points:15,duplicate_orders:1,active:true}];break;
   case 'reviews':data=b.all?[{id:'review-id',threads:'@member',reason:'duplicate',order_id:'TEST001',image_ready:true,status:'pending',original_threads:'@other'},{id:'corrected-review',threads:'@member',reason:'ocr_error',order_id:'WrongCrop66',ocr_order_id:'#WrongFirst99',approved_order_id:'CorrectReal66',image_ready:true,status:'approved'}]:[];break;
   case 'mail-list':data={date:'2026-12-22',total:1,rows:[{id:'mail-id',email:'account@example.com',assignee:'@test',assignee_code:'K7TX9M',daily_status:'ready'}]};break;
   case 'mail-daily':data={date:b.day||testToday,today:testToday,rows:[{threads:'@test',code:'K7TX9M',done:1,errors:0,expected:5,proofs:3,pending:1,points:30,kpi_mail:(!b.day||b.day===testToday)?kpiTarget:5}]};break;
   case 'mail-kpi-set':if(role!=='leader')return {ok:false,status:403,json:async()=>({error:'Leader only'})};kpiTarget=b.target_mail;data={code:b.member_code,kpi_mail:kpiTarget,effective_from:testToday};break;
   case 'mail-errors':data=[];break;
   case 'mail-secret':data={password:'ExamplePass'};break;
   case 'mail-mark':data={status:b.status,date:'2026-12-22'};break;
   case 'mail-import':data=b.rows.map(r=>({line:r.line,email:r.email,status:'inserted'}));break;
   case 'history':case 'duplicate-history':data=[];break;
   case 'my-summary':data={orders:1,points:5};break;
   case 'check-orders':if(globalMatches===null)return {ok:false,status:503,json:async()=>({error:'DB unavailable'})};data=b.codes.filter(code=>globalMatches.includes(code));break;
   case 'submit':data=b.rows.map((r,i)=>i===0?{client_id:r.client_id,status:'saved',proof_date:r.proof_date}:{client_id:r.client_id,proof_date:r.proof_date,status:'review',reason:'duplicate',review_id:'review-id',image_ready:false});break;
   case 'review-upload':data=uploaded?{ready:true}:{ready:false,upload_url:'https://storage.example/signed-url'};break;
   default:throw new Error('Unmocked '+b.action);
  }
  return {ok:true,status:200,json:async()=>({data})};
 };
 // Test double only: not shipped as OCR implementation. Actual extraction code receives recognized text.
 w.Tesseract={createWorker:async()=>({setParameters:async()=>{},recognize:async()=>({data:{text:ocrText||'Thanh toán thành công\nTên CONGB\nSau bình chọn 172.250\nGói điểm 10\nMã đơn hàng #TEST001',confidence:92,blocks:[]}}),terminate:async()=>{}})};
 w.eval(read('mail-vault.js'));w.eval(read('portal.js'));w.eval(read('extract.js'));w.eval(read('duplicates.js'));w.eval(read('app.js'));
 return {dom,w,d,actions,uploads};
}
test('member screen: 2 OCR results, only rejected proof uploaded, ranking visible',async()=>{
 const {dom,w,d,actions,uploads}=createUI('member');
 try{
  await eventually(()=>!d.getElementById('scanView').hidden);
  assert.equal(d.getElementById('leaderNav').hidden,true);assert.equal(d.getElementById('saveMessage').textContent,'');
  const input=d.getElementById('file');Object.defineProperty(input,'files',{value:[new w.File(['x'],'first.png',{type:'image/png'}),new w.File(['y'],'duplicate.png',{type:'image/png'})]});input.dispatchEvent(new w.Event('change'));
  d.getElementById('scan').click();await eventually(()=>!d.getElementById('saveAll').disabled);
  d.getElementById('saveAll').click();await eventually(()=>d.getElementById('saveMessage').textContent.includes('ảnh chờ duyệt'));
  assert.equal(uploads.length,1);const submitted=actions.find(a=>a.action==='submit');assert.equal(submitted.rows.length,2);assert.equal(submitted.rows[0].order_id,'#TEST001');assert.ok(submitted.rows[0].request_id);assert.equal('file' in submitted.rows[0],false);
  assert.match(d.getElementById('batchRows').textContent,/Đã lưu · \+10 vote/);assert.match(d.getElementById('batchRows').textContent,/Chờ leader duyệt/);
  d.querySelector('[data-view="ranking"]').click();await eventually(()=>d.getElementById('rankingRows').textContent.includes('@member'));assert.match(d.getElementById('rankingRows').textContent,/15/);assert.equal(d.querySelector('#rankingView h2').textContent,'Top Unicongs');assert.equal(d.querySelector('#rankingView .intro p'),null);assert.equal(d.querySelector('#scanView footer'),null);
 }finally{dom.window.close();}
});
test('leader screen: member dashboard and pending review visible',async()=>{
 const {dom,d}=createUI('leader');try{
  await eventually(()=>!d.getElementById('leaderNav').hidden);d.getElementById('leaderNav').click();
  await eventually(()=>d.getElementById('reviewRows').textContent.includes('Trùng mã'));
  assert.equal(d.getElementById('leaderPoints').textContent,'15');assert.match(d.getElementById('reviewRows').textContent,/@other/);assert.match(d.getElementById('reviewRows').textContent,/#CorrectReal66/);assert.doesNotMatch(d.getElementById('reviewRows').textContent,/WrongCrop66/);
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
  await eventually(()=>d.querySelector('.mail-email'));assert.equal(d.getElementById('mailImportPanel').hidden,true);assert.equal(d.getElementById('mailSubtitle').hidden,true);assert.equal(d.getElementById('mailSubtitle').textContent,'');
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
  await eventually(()=>!d.getElementById('mailImportPanel').hidden);assert.equal(d.getElementById('mailSubtitle').hidden,false);assert.equal(d.getElementById('mailSubtitle').textContent,'Nhập CSV và giao tài khoản cho Member.');
  const csv='email,password,member\r\nmail@example.com,"secret,password",@test';
  const parsed=w.VoteMailVault.parseCsv(csv);assert.equal(parsed.rows[0].password,'secret,password');
  const input=d.getElementById('mailFile');Object.defineProperty(input,'files',{value:[{size:csv.length,text:async()=>csv}]});input.dispatchEvent(new w.Event('change'));
  await eventually(()=>!d.getElementById('mailImport').disabled);assert.ok(!d.getElementById('mailPreviewRows').textContent.includes('secret,password'));
  d.getElementById('mailImport').click();await eventually(()=>d.getElementById('mailImportStatus').textContent.includes('Hoàn tất'));
  assert.equal(actions.find(a=>a.action==='mail-import').rows[0].assignee,'@test');
 }finally{dom.window.close();}
});
test('extract proof without package, ignore other packages; missing total still fails',async()=>{
 const {dom,w,d,actions,uploads}=createUI('member');try{
  const validText='Thanh toán thành công\nTên CONGB\nTổng điểm sau vote 172.250\nMã đơn hàng #TEST001';
  const valid=w.VoteExtract.extract(validText);
  assert.equal(valid.result.artist,'CONGB');assert.equal(valid.result.total_after_vote,172250);
  assert.equal('vote_count' in valid.result,false);
  for(const label of ['Gói điểm 5','Gói điểm 10','Gói vote 100','Gói điểm\n25','Gói điểm không đọc được']){
   const withPackage=validText.replace('Mã đơn hàng',label+'\nMã đơn hàng');
   assert.deepEqual(w.VoteExtract.extract(withPackage).result,valid.result);
  }
  // An empty total adjacent to the ignored package label cannot take its value.
  const invalid=w.VoteExtract.extract('Thanh toán thành công\nTên CONGB\nTổng điểm sau vote\nGói điểm 5\nMã đơn hàng #TEST002');
  assert.equal(invalid.result.total_after_vote,null);
  await eventually(()=>!d.getElementById('scanView').hidden);
  assert.equal(d.getElementById('vote_count'),null);
  assert.equal(d.getElementById('reviewCount'),null);
  assert.equal(d.querySelector('#batchPanel thead tr').children.length,8);
  assert.equal(d.querySelector('#historyView thead tr').children.length,6);
  let ocrText=validText;
  w.Tesseract.createWorker=async()=>({setParameters:async()=>{},recognize:async()=>({data:{text:ocrText,confidence:92,blocks:[]}}),terminate:async()=>{}});
  function pick(name){const input=d.getElementById('file');Object.defineProperty(input,'files',{value:[new w.File(['x'],name,{type:'image/png'})],configurable:true});input.dispatchEvent(new w.Event('change'));}
  pick('no-package.png');d.getElementById('scan').click();await eventually(()=>!d.getElementById('saveAll').disabled);
  assert.equal(d.getElementById('resultStatus').textContent,'Đủ điều kiện OCR');
  assert.equal(d.getElementById('batchRows').firstElementChild.children.length,8);
  d.getElementById('saveAll').click();await eventually(()=>d.getElementById('saveMessage').textContent.includes('1 proof xác nhận lưu'));
  assert.equal('vote_count' in actions.find(x=>x.action==='submit').rows[0],false);assert.equal(uploads.length,0);
  d.getElementById('clear').click();
  ocrText=validText.replace('Mã đơn hàng','Gói điểm 5\nMã đơn hàng');
  pick('other-package.png');d.getElementById('scan').click();await eventually(()=>!d.getElementById('saveAll').disabled);
  assert.equal(d.getElementById('resultStatus').textContent,'Đủ điều kiện OCR');
  d.getElementById('clear').click();
  ocrText='Thanh toán thành công\nTên OTHER\nGói điểm 5\nMã đơn hàng #TEST002';
  pick('wrong.png');d.getElementById('scan').click();await eventually(()=>!d.getElementById('saveAll').disabled);
  assert.match(d.getElementById('proofNote').textContent,/Thiếu hoặc sai tổng điểm/);
  assert.match(d.getElementById('proofNote').textContent,/Nghệ sĩ không phải CONGB/);
  assert.doesNotMatch(d.getElementById('proofNote').textContent,/Gói điểm/);
 }finally{dom.window.close();}
});

test('leader can approve an OCR review without entering a package',async()=>{
 const {dom,w,d,actions}=createUI('leader');try{
  const originalFetch=w.fetch;
  w.fetch=async (url,options)=>{
   const b=JSON.parse(options.body);
   if(b.action==='review-view'){actions.push(b);return {ok:true,status:200,json:async()=>({data:{url:'https://test.local/review.png'}})}}
   if(b.action==='review-decide'){actions.push(b);return {ok:true,status:200,json:async()=>({data:{status:'approved',credited_votes:10}})}}
   return originalFetch(url,options);
  };
  const dialog=d.getElementById('reviewDialog');dialog.showModal=()=>{dialog.open=true};dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'))};
  await eventually(()=>!d.getElementById('leaderNav').hidden);d.getElementById('leaderNav').click();
  await eventually(()=>d.querySelector('#reviewRows button'));
  d.querySelector('#reviewRows button').click();
  await eventually(()=>d.getElementById('reviewImage').getAttribute('src')=== 'https://test.local/review.png');
  d.getElementById('reviewImage').dispatchEvent(new w.Event('load'));
  d.getElementById('reviewOrder').value='UNIQUE123';d.getElementById('reviewArtist').value='CONGB';d.getElementById('reviewTotal').value='172250';
  assert.equal(d.getElementById('reviewCount'),null);assert.equal(d.getElementById('reviewApprove').disabled,false);
  d.getElementById('reviewApprove').click();await eventually(()=>actions.some(a=>a.action==='review-decide'));
  const approval=actions.find(a=>a.action==='review-decide');assert.equal(approval.decision,'approve');assert.equal('vote_count' in approval,false);assert.equal(approval.total_after_vote,172250);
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
test('theme toggle replaces indicator, remembers choice and keeps original photo',async()=>{
 const html=read('index.html');
 const dom=new JSDOM(html,{url:'https://test.local/',runScripts:'outside-only'});
 const {window:w}=dom,d=w.document;
 try{
  w.eval(d.getElementById('congb-theme-script').textContent);
  await eventually(()=>d.readyState!=='loading');
  const toggle=d.getElementById('themeToggle');
  assert.equal(d.querySelector('.nav-right .privacy'),null);
  assert.equal(d.documentElement.dataset.theme,'light');
  assert.equal(toggle.getAttribute('aria-pressed'),'false');
  assert.match(d.getElementById('congb-photo-logo').textContent,/data:image\/jpeg;base64,/);
  toggle.click();
  assert.equal(d.documentElement.dataset.theme,'dark');
  assert.equal(toggle.getAttribute('aria-pressed'),'true');
  assert.equal(w.localStorage.getItem('congb-interface-theme'),'dark');
  assert.equal(d.getElementById('themeLabel').textContent,'Sáng');
  const refreshed=new JSDOM(html,{url:'https://test.local/',runScripts:'outside-only'});
  try{
   refreshed.window.localStorage.setItem('congb-interface-theme','dark');
   refreshed.window.eval(refreshed.window.document.getElementById('congb-theme-script').textContent);
   await eventually(()=>refreshed.window.document.readyState!=='loading');
   assert.equal(refreshed.window.document.documentElement.dataset.theme,'dark');
   refreshed.window.document.getElementById('themeToggle').click();
   assert.equal(refreshed.window.document.documentElement.dataset.theme,'light');
   assert.equal(refreshed.window.localStorage.getItem('congb-interface-theme'),'light');
  }finally{refreshed.window.close();}
 }finally{dom.window.close();}
});

test('choose past proof date, reject future, submit entire batch and lock date',async()=>{
 const {dom,w,d,actions}=createUI('member');
 try{
  await eventually(()=>!d.getElementById('scanView').hidden);
  const input=d.getElementById('proofDate');
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  assert.equal(input.value,today);assert.equal(input.max,today);
  const file=d.getElementById('file');Object.defineProperty(file,'files',{value:[new w.File(['x'],'yesterday.png',{type:'image/png'}),new w.File(['y'],'yesterday2.png',{type:'image/png'})]});file.dispatchEvent(new w.Event('change'));
  d.getElementById('scan').click();await eventually(()=>!d.getElementById('saveAll').disabled);
  input.value='9999-12-31';input.dispatchEvent(new w.Event('change'));d.getElementById('saveAll').click();
  assert.ok(!actions.some(a=>a.action==='submit'));assert.match(d.getElementById('err').textContent,/không được sau hôm nay/);
  const past=new Date(new Date(today+'T12:00:00Z').getTime()-86400000).toISOString().slice(0,10);input.value=past;input.dispatchEvent(new w.Event('change'));
  assert.match(d.getElementById('batchRows').textContent,new RegExp(past));
  d.getElementById('saveAll').click();await eventually(()=>d.getElementById('saveMessage').textContent.includes('ảnh chờ duyệt'));
  assert.ok(actions.find(a=>a.action==='submit').rows.every(r=>r.proof_date===past));
  assert.equal(input.disabled,true);assert.equal(input.value,past);
  d.getElementById('clear').click();assert.equal(input.disabled,false);assert.equal(input.value,today);
  d.getElementById('mailNav').click();await eventually(()=>!d.getElementById('mailDayPicker').hidden&&actions.some(a=>a.action==='mail-daily'));
  const day=d.getElementById('mailDay');day.value=past;day.dispatchEvent(new w.Event('change'));
  await eventually(()=>d.getElementById('mailDayLabel').textContent.includes(past));
  assert.ok(actions.some(a=>a.action==='mail-daily'&&a.day===past));
  assert.match(d.getElementById('mailListTitle').textContent,/hôm nay/);
 }finally{dom.window.close();}
});

test('leader sets, increases and removes daily mail KPI in existing tab; past read only',async()=>{
 const {dom,w,d,actions}=createUI('leader');try{
  await eventually(()=>!d.getElementById('leaderNav').hidden);d.getElementById('mailNav').click();
  await eventually(()=>d.querySelector('#mailDailyRows .kpi-form'));
  assert.equal(d.getElementById('memberKpi').hidden,true);
  const setKpi=async value=>{
   const form=d.querySelector('#mailDailyRows .kpi-form'),input=form.querySelector('input');
   input.value=String(value);form.dispatchEvent(new w.Event('submit',{cancelable:true}));
   await eventually(()=>actions.some(a=>a.action==='mail-kpi-set'&&a.target_mail===value));
   await eventually(()=>d.querySelector('#mailDailyRows .kpi-form input')!==input&&!d.querySelector('#mailDailyRows .kpi-save').disabled);
  };
  assert.equal(d.querySelector('#mailDailyRows .kpi-form input').value,'10');
  await setKpi(20);assert.match(d.getElementById('mailDailyRows').textContent,/5%/);assert.match(d.getElementById('mailDailyRows').textContent,/Còn thiếu 19 mail/);
  assert.equal(d.getElementById('mailExpected').textContent,'5');
  await setKpi(25);assert.match(d.getElementById('mailDailyRows').textContent,/4%/);
  await setKpi(0);assert.equal(d.getElementById('leaderKpiSummary').textContent,'Chưa đặt KPI');
  assert.equal(actions.filter(a=>a.action==='mail-kpi-set').length,3);
  assert.ok(actions.filter(a=>a.action==='mail-kpi-set').every(a=>a.member_code==='K7TX9M'&&!('day' in a)));
  const day=d.getElementById('mailDay');day.value=new Date(new Date(day.max+'T12:00:00Z').getTime()-86400000).toISOString().slice(0,10);day.dispatchEvent(new w.Event('change'));
  await eventually(()=>d.getElementById('leaderKpiHint').textContent.includes('chỉ xem'));
  assert.equal(d.querySelector('#mailDailyRows .kpi-form'),null);assert.match(d.getElementById('mailDailyRows').textContent,/20%/);
 }finally{dom.window.close();}
});
test('member sees own fixed mail KPI, remaining target and proof/vote equivalents',async()=>{
 const {dom,d,actions}=createUI('member');try{
  await eventually(()=>!d.getElementById('scanView').hidden);d.getElementById('mailNav').click();
  await eventually(()=>d.getElementById('memberKpiCount').textContent.includes('1 / 10'));
  assert.equal(d.getElementById('memberKpi').hidden,false);assert.equal(d.getElementById('memberKpiPercent').textContent,'10%');
  assert.match(d.getElementById('memberKpiDetails').textContent,/Còn thiếu 9 mail/);assert.match(d.getElementById('memberKpiDetails').textContent,/50 proof/);assert.match(d.getElementById('memberKpiDetails').textContent,/500 vote/);
  assert.equal(d.getElementById('mailExpected').textContent,'5');
  assert.equal(d.getElementById('mailDailyLeader').hidden,true);assert.equal(d.querySelector('.kpi-form'),null);
  assert.ok(!actions.some(a=>a.action==='mail-kpi-set'));
 }finally{dom.window.close();}
});

test('OCR repairs ó to 6 without changing legitimate o/O or case, and checks repaired ID globally',async()=>{
 const raw='Thanh toán thành công\nTên CONGB\nSau bình chọn 172.250\nMã đơn hàng #AbóXoO';
 const {dom,w,d,actions}=createUI('member',true,['Ab6XoO'],raw);
 try{
  for(const [input,key] of [['#AbóXoO','#Ab6XoO'],['#AbÓXoO','#Ab6XoO'],['#Abo\u0301XoO','#Ab6XoO'],['#AbOXoO','#AbOXoO']]){
   const parsed=w.VoteExtract.extract('Mã đơn hàng '+input);
   assert.equal(parsed.result.order_id,key);
   assert.equal(w.VoteDuplicates.orderKey(input),key.slice(1));
  }
  assert.equal(w.VoteExtract.extract('Receipt ref #AbóXoO').result.order_id,'#Ab6XoO');
  assert.equal(w.VoteDuplicates.orderKey('AbôXoO'),null);
  await eventually(()=>!d.getElementById('scanView').hidden);
  const input=d.getElementById('file');Object.defineProperty(input,'files',{value:[new w.File(['x'],'accented.png',{type:'image/png'})]});input.dispatchEvent(new w.Event('change'));
  d.getElementById('scan').click();await eventually(()=>d.getElementById('globalDupCount').textContent==='1');
  assert.deepEqual(actions.find(a=>a.action==='check-orders').codes,['Ab6XoO']);
  assert.match(d.getElementById('batchRows').textContent,/#Ab6XoO/);
 }finally{dom.window.close();}
});
