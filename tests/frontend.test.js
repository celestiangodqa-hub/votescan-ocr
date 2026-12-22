import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
const read=n=>readFileSync(new URL('../public/'+n,import.meta.url),'utf8');
const delay=()=>new Promise(r=>setTimeout(r,20));
async function eventually(fn){for(let i=0;i<100;i++){if(fn())return;await delay();}assert.ok(fn(),'Expected UI state not reached');}
function createUI(role,loggedIn=true){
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
   case 'history':case 'duplicate-history':data=[];break;
   case 'my-summary':data={orders:1,points:5};break;
   case 'submit':data=b.rows.map((r,i)=>i===0?{client_id:r.client_id,status:'saved'}:{client_id:r.client_id,status:'review',reason:'duplicate',review_id:'review-id',image_ready:false});break;
   case 'review-upload':data=uploaded?{ready:true}:{ready:false,upload_url:'https://storage.example/signed-url'};break;
   default:throw new Error('Unmocked '+b.action);
  }
  return {ok:true,status:200,json:async()=>({data})};
 };
 // Test double only: not shipped as OCR implementation. Actual extraction code receives recognized text.
 w.Tesseract={createWorker:async()=>({setParameters:async()=>{},recognize:async()=>({data:{text:'Thanh toán thành công\nTên CONGB\nSau bình chọn 172.250\nGói điểm 10\nMã đơn hàng #TEST001',confidence:92,blocks:[]}}),terminate:async()=>{}})};
 w.eval(read('portal.js'));w.eval(read('extract.js'));w.eval(read('duplicates.js'));w.eval(read('app.js'));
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
  assert.match(d.getElementById('batchRows').textContent,/Đã lưu · \+5 vote/);assert.match(d.getElementById('batchRows').textContent,/Chờ leader duyệt/);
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
