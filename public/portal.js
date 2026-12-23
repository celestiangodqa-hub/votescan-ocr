'use strict';
(()=>{
 const $=id=>document.getElementById(id);let user=null,mode='login',memberRows=[],offsets={history:0,all:0,duplicates:0,reviews:0,myReviews:0},historyBusy=false,leaderBusy=false,workBusy=false,mailBusy=false;
 async function api(action,data={}){
  const res=await fetch('/api/votescan',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({action,...data})});
  let response;try{response=await res.json()}catch{throw new Error('Không kết nối được API. Cần deploy bằng Vercel và cấu hình Supabase.');}
  if(!res.ok){const e=new Error(response.error||'Không thể xử lý yêu cầu.');e.status=res.status;if(user&&(res.status===401||res.status===403&&action==='me')){location.reload();}throw e;}
  return response.data;
 }
 async function uploadReview(id,file){
  let grant=await api('review-upload',{id});
  if(grant.ready)return true;
  const url=new URL(grant.upload_url);if(url.protocol!=='https:')throw new Error('URL tải ảnh không hợp lệ.');
  const form=new FormData();form.append('cacheControl','0');form.append('',file,file.name);
  const response=await fetch(url.href,{method:'PUT',body:form,headers:{'x-upsert':'false'},credentials:'omit'});
  // If a prior upload succeeded but acknowledgement was lost, verify object existence.
  grant=await api('review-upload',{id});
  if(grant.ready)return true;
  throw new Error(response.ok?'Ảnh chưa được xác nhận trên kho.':'Không tải được ảnh riêng tư. Thử lại hoặc kiểm tra định dạng/giới hạn dung lượng.');
 }
 window.VotePortal={checkOrders:codes=>api('check-orders',{codes}),submit:rows=>api('submit',{rows}),uploadReview,setBusy:v=>{workBusy=v;$('logout').disabled=workBusy||mailBusy;}};
 function authMessage(message){$('authMessage').textContent=message;$('authMessage').hidden=!message;}
 function switchMode(next){
  mode=next;
  for(const [id,value] of [['loginTab','login'],['registerTab','register'],['activateTab','activate']])$(id).setAttribute('aria-selected',mode===value);
  $('loginForm').hidden=mode!=='login';$('activateForm').hidden=mode==='login';
  $('inviteField').hidden=mode!=='activate';$('activateCode').required=mode==='activate';
  $('registrationHint').hidden=mode!=='register';
  $('activateSubmit').textContent=mode==='activate'?'Kích hoạt tài khoản':'Đăng ký tài khoản';
  $('authMessage').hidden=true;$('registrationSuccess').hidden=true;
 }
 $('loginTab').onclick=()=>switchMode('login');$('registerTab').onclick=()=>switchMode('register');$('activateTab').onclick=()=>switchMode('activate');
 for(const id of ['loginCode','activateCode'])$(id).addEventListener('input',e=>{e.target.value=e.target.value.toUpperCase().replace(/\s/g,'')});
 function formBusy(v){for(const id of ['loginForm','activateForm'])for(const el of $(id).querySelectorAll('input,button'))el.disabled=v;for(const id of ['loginTab','registerTab','activateTab'])$(id).disabled=v;}
 function showUser(u,registered=false){
  user=u;$('authGate').hidden=true;$('accountBar').hidden=false;$('accountRole').textContent=u.role==='leader'?'Leader':'Member';$('accountName').textContent=u.threads;
  $('workspaceNav').hidden=false;$('leaderNav').hidden=u.role!=='leader';$('mailNav').textContent=u.role==='leader'?'Kho mail':'Kho tài khoản';$('myProfile').textContent=u.threads+' · '+u.email+' · '+u.zalo+(u.code?' · Mã đăng nhập: '+u.code:'');
  $('ownCodeBox').hidden=!u.code;$('ownCode').textContent=u.code||'';$('ownCodeHint').textContent=registered?'Đăng ký thành công! Lưu mã để đăng nhập lần sau.':'Lưu mã để đăng nhập lần sau.';
  $('loginForm').reset();$('activateForm').reset();selectView('scan');
 }
 async function authenticate(action,data){
  formBusy(true);authMessage('');$('restoreMessage').textContent=action==='login'?'Đang đăng nhập…':'Đang tạo tài khoản…';
  try{
   const result=await api(action,data);
   if(result.session_ready===false){switchMode('login');$('loginCode').value=result.code;$('registrationSuccess').textContent='Đã tạo tài khoản. Mã của bạn: '+result.code+'. Hãy lưu mã và đăng nhập bằng mật khẩu vừa đặt.';$('registrationSuccess').hidden=false;$('activateForm').reset();}
   else showUser(result,action!=='login');
  }catch(e){authMessage(e.message);}finally{formBusy(false);$('restoreMessage').textContent='';}
 }
 $('loginForm').onsubmit=e=>{e.preventDefault();authenticate('login',{code:$('loginCode').value,password:$('loginPassword').value});};
 $('activateForm').onsubmit=e=>{e.preventDefault();if($('newPassword').value!==$('confirmPassword').value){authMessage('Hai mật khẩu không khớp.');return;}const data={password:$('newPassword').value,threads:$('threads').value,email:$('profileEmail').value,zalo:$('zalo').value};if(mode==='activate')data.code=$('activateCode').value;authenticate(mode==='activate'?'activate':'register',data);};
 $('copyOwnCode').onclick=async()=>{try{await navigator.clipboard.writeText(user.code);$('copyCodeStatus').textContent='Đã sao chép.';}catch{$('copyCodeStatus').textContent='Không sao chép được. Hãy lưu mã hiển thị.';}};
 $('logout').onclick=async()=>{if(workBusy||mailBusy)return;$('logout').disabled=true;try{await api('logout');location.reload();}catch(e){$('logout').disabled=false;window.alert('Đăng xuất chưa thành công. Vui lòng thử lại.');}};
 const mailVault=window.VoteMailVault.init(api,()=>user,v=>{mailBusy=v;$('logout').disabled=workBusy||mailBusy;});
 $('mailNav').textContent='Kho tài khoản';
 function selectView(view){
  if(mailBusy&&view!=='mail')return;
  if(view==='leader'&&user?.role!=='leader')return;
  for(const [key,id] of [['scan','scanView'],['history','historyView'],['ranking','rankingView'],['leader','leaderView'],['mail','mailView']])$(id).hidden=key!==view;
  for(const button of $('workspaceNav').querySelectorAll('button[data-view]'))button.classList.toggle('active',button.dataset.view===view);
  if(view==='mail')mailVault.open();else mailVault.close();
  if(view==='history')refreshHistory();if(view==='ranking')refreshRanking();if(view==='leader')refreshLeader();
 }
 for(const button of $('workspaceNav').querySelectorAll('button[data-view]'))button.onclick=()=>selectView(button.dataset.view);
 const fmt=x=>x==null?'—':Number(x).toLocaleString('vi-VN');
 const date=x=>x?new Date(x).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}):'—';
 function append(id,values){const row=document.createElement('tr');for(const v of values){const td=document.createElement('td');td.textContent=v??'—';row.append(td);}$(id).append(row);}
 function empty(id,cols){if(!$(id).children.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=cols;td.textContent='Chưa có dữ liệu.';tr.append(td);$(id).append(tr);}}
 async function loadRows(type,reset){
  const configs={history:{body:'historyRows',status:'historyStatus',more:'historyMore',cols:6,action:'history',all:false},all:{body:'allHistoryRows',status:'allHistoryStatus',more:'allHistoryMore',cols:8,action:'history',all:true},duplicates:{body:'globalDuplicateRows',status:'duplicatesStatus',more:'duplicateMore',cols:5,action:'duplicate-history'}};
  const c=configs[type];if(reset){offsets[type]=0;$(c.body).replaceChildren();}
  $(c.more).disabled=true;$(c.status).textContent='Đang tải…';
  try{
   const rows=await api(c.action,{offset:offsets[type],all:c.all});for(const v of rows){
    if(type==='history')append(c.body,['#'+v.order_id,v.artist,fmt(v.credited_votes),v.proof_date,v.voted_at,date(v.uploaded_at||v.submitted_at)]);
    else if(type==='all')append(c.body,[v.threads,'#'+v.order_id,v.artist,fmt(v.credited_votes),v.proof_date,v.voted_at,v.payment_success?'Có':'Chưa đọc được',date(v.uploaded_at||v.submitted_at)]);
    else append(c.body,['#'+v.order_id,v.original_threads,v.attempted_threads,fmt(v.attempts),date(v.last_attempt_at)]);
   }
   offsets[type]+=rows.length;$(c.status).textContent='Đã tải '+offsets[type]+' dòng · Múi giờ Việt Nam (UTC+7)';$(c.more).hidden=rows.length<100;empty(c.body,c.cols);
  }catch(e){$(c.status).textContent=e.message;}finally{$(c.more).disabled=false;}
 }
 async function refreshHistory(){
  if(historyBusy)return;historyBusy=true;$('historyRefresh').disabled=true;
  try{const s=await api('my-summary');$('myOrders').textContent=fmt(s.orders);$('myPoints').textContent=fmt(s.points);await loadRows('history',true);await loadReviews(false,true);}
  catch(e){$('historyStatus').textContent=e.message;}finally{historyBusy=false;$('historyRefresh').disabled=false;}
 }
 function renderMembers(){
  const q=$('memberSearch').value.trim().toLowerCase();$('membersRows').replaceChildren();
  for(const m of memberRows){if(q&&![m.threads,m.code,m.email,m.zalo].some(x=>String(x).toLowerCase().includes(q)))continue;
   append('membersRows',[m.threads,m.code,m.role,m.email,m.zalo,fmt(m.orders),fmt(m.points),fmt(m.duplicate_orders),m.active?'Hoạt động':'Đã khóa']);
  }empty('membersRows',9);
 }
 async function refreshLeader(){
  if(leaderBusy||user?.role!=='leader')return;leaderBusy=true;$('leaderRefresh').disabled=true;$('leaderStatus').textContent='Đang tải…';
  try{memberRows=await api('leader-summary');$('leaderMembers').textContent=fmt(memberRows.filter(m=>m.role==='member').length);$('leaderOrders').textContent=fmt(memberRows.reduce((a,m)=>a+Number(m.orders),0));$('leaderPoints').textContent=fmt(memberRows.reduce((a,m)=>a+Number(m.points),0));$('leaderDuplicates').textContent=fmt(memberRows.reduce((a,m)=>a+Number(m.duplicate_orders),0));$('leaderStatus').textContent=memberRows.length+' tài khoản đã kích hoạt';renderMembers();await loadReviews(true,true);await loadRows('duplicates',true);await loadRows('all',true);}
  catch(e){$('leaderStatus').textContent=e.message;}finally{leaderBusy=false;$('leaderRefresh').disabled=false;}
 }
 const reviewReason={duplicate:'Trùng mã',ocr_error:'OCR lỗi / thiếu thông tin'};
 const reviewState={pending:'Chờ duyệt',approved:'Đã duyệt',rejected:'Từ chối'};
 let currentReview=null,reviewImageLoaded=false;
 async function refreshRanking(){
  $('rankingRefresh').disabled=true;$('rankingStatus').textContent='Đang tải…';
  try{const rows=await api('leaderboard');$('rankingRows').replaceChildren();for(const r of rows)append('rankingRows',[r.ranking,r.threads,fmt(r.orders),fmt(r.votes)]);empty('rankingRows',4);$('rankingStatus').textContent=rows.length+' member · Các member bằng điểm đồng hạng.';}
  catch(e){$('rankingStatus').textContent=e.message;}finally{$('rankingRefresh').disabled=false;}
 }
 function proofOrder(r){const code=r.approved_order_id||window.VoteDuplicates?.orderKey(r.order_id)||r.order_id;return code?'#'+code.replace(/^#\s*/,''):'—';}
 function originalOrder(r){const code=r.ocr_order_id||r.order_id;return code?'#'+code.replace(/^#\s*/,''):'—';}
 async function loadReviews(all,reset){
  const k=all?'reviews':'myReviews',body=all?'reviewRows':'myReviewRows',status=all?'reviewStatus':'myReviewStatus',more=all?'reviewMore':'myReviewMore';
  if(reset){offsets[k]=0;$(body).replaceChildren();}
  $(status).textContent='Đang tải…';$(more).disabled=true;
  try{
   const rows=await api('reviews',{all,offset:offsets[k]});
   for(const r of rows){
    if(all){
     append(body,[r.threads,proofOrder(r),r.proof_date,reviewReason[r.reason],r.original_threads,r.image_ready?'Đã lưu ảnh':'Chưa có ảnh',reviewState[r.status]]);
     const td=document.createElement('td'),button=document.createElement('button');button.type='button';button.className='secondary';button.textContent=r.status==='pending'?'Rà soát':'Xem';button.onclick=()=>openReview(r);td.append(button);$(body).lastElementChild.append(td);
    }else append(body,[proofOrder(r),r.proof_date,reviewReason[r.reason],r.image_ready?'Đã lưu ảnh':'Chưa tải xong',reviewState[r.status],originalOrder(r),r.note]);
   }
   offsets[k]+=rows.length;$(status).textContent='Đã tải '+offsets[k]+' hồ sơ';$(more).hidden=rows.length<100;empty(body,all?8:7);
  }catch(e){$(status).textContent=e.message;}finally{$(more).disabled=false;}
 }
 function reviewButtons(disabled){$('reviewApprove').disabled=disabled||!reviewImageLoaded||!currentReview?.image_ready||currentReview?.status!=='pending';$('reviewReject').disabled=disabled||currentReview?.status!=='pending';$('reviewReloadImage').disabled=disabled;}
 async function loadReviewImage(){
  const r=currentReview;if(!r)return;reviewImageLoaded=false;reviewButtons(false);
  $('reviewImage').hidden=true;$('reviewImage').removeAttribute('src');$('reviewImageStatus').textContent='Đang tải ảnh riêng tư…';
  try{
   const {url}=await api('review-view',{id:r.id});if(currentReview!==r)return;
   $('reviewImage').onload=()=>{if(currentReview!==r)return;reviewImageLoaded=true;r.image_ready=true;$('reviewImage').hidden=false;$('reviewImageStatus').textContent='Ảnh minh chứng';reviewButtons(false);};$('reviewImage').onerror=()=>{if(currentReview===r)$('reviewImageStatus').textContent='Không hiển thị được ảnh. Vui lòng tải lại.';};$('reviewImage').src=url;
  }catch(e){if(currentReview===r)$('reviewImageStatus').textContent=e.message;}
 }
 function openReview(r){
  currentReview=r;reviewImageLoaded=false;$('reviewIdentity').textContent=r.threads+' · '+reviewReason[r.reason]+' · '+reviewState[r.status]+(r.approved_order_id?' · Mã OCR ban đầu: '+originalOrder(r):'');
  $('reviewProofDate').textContent='Ngày tính vote: '+(r.proof_date||'—')+' · Nộp: '+date(r.created_at);
  $('reviewOrder').value=r.approved_order_id||window.VoteDuplicates?.orderKey(r.order_id)||r.order_id||'';$('reviewArtist').value=r.artist||'';$('reviewTotal').value=r.total_after_vote??'';$('reviewTime').value=r.voted_at||'';$('reviewNote').value=r.note||'';$('reviewActionMessage').textContent='';
  for(const field of $('reviewForm').querySelectorAll('input,textarea'))field.disabled=r.status!=='pending';
  reviewButtons(false);$('reviewDialog').showModal();loadReviewImage();
 }
 $('reviewForm').onsubmit=e=>e.preventDefault();
 $('reviewClose').onclick=()=>$('reviewDialog').close();$('reviewDialog').onclose=()=>{currentReview=null;$('reviewImage').removeAttribute('src');};
 $('reviewReloadImage').onclick=loadReviewImage;
 async function decide(decision){
  const r=currentReview;if(!r||r.status!=='pending')return;
  const fields={order_id:$('reviewOrder').value.trim(),artist:$('reviewArtist').value.trim(),total_after_vote:$('reviewTotal').value.trim(),voted_at:$('reviewTime').value.trim(),note:$('reviewNote').value.trim()};
  if(decision==='approve'&&!reviewImageLoaded){$('reviewActionMessage').textContent='Tải và xem ảnh trước khi duyệt.';return;}
  if(decision==='approve'&&(!/^#?\s*[A-Za-z0-9][A-Za-z0-9_-]{4,79}$/.test(fields.order_id)||fields.artist.toUpperCase()!=='CONGB'||!/^\d+$/.test(fields.total_after_vote)||Number(fields.total_after_vote)>100000000000)){$('reviewActionMessage').textContent='Chỉ duyệt proof của CONGB có mã đơn và tổng điểm sau vote hợp lệ.';return;}
  if(decision==='reject'&&!fields.note){$('reviewActionMessage').textContent='Nhập lý do từ chối để member biết.';return;}
  reviewButtons(true);$('reviewActionMessage').textContent='Đang xử lý…';
  try{await api('review-decide',{id:r.id,decision,...fields,total_after_vote:decision==='approve'&&fields.total_after_vote?Number(fields.total_after_vote):null});$('reviewDialog').close();await refreshLeader();}
  catch(e){$('reviewActionMessage').textContent=e.message;reviewButtons(false);}
 }
 $('reviewApprove').onclick=()=>decide('approve');$('reviewReject').onclick=()=>decide('reject');
 $('rankingRefresh').onclick=refreshRanking;$('reviewRefresh').onclick=()=>loadReviews(true,true);$('reviewMore').onclick=()=>loadReviews(true,false);$('myReviewMore').onclick=()=>loadReviews(false,false);
 $('memberSearch').oninput=renderMembers;$('historyRefresh').onclick=refreshHistory;$('leaderRefresh').onclick=refreshLeader;
 $('historyMore').onclick=()=>loadRows('history',false);$('allHistoryMore').onclick=()=>loadRows('all',false);$('duplicateMore').onclick=()=>loadRows('duplicates',false);
 (async()=>{formBusy(true);try{showUser(await api('me'))}catch(e){if(e.status!==401)authMessage(e.message)}finally{formBusy(false);$('restoreMessage').textContent='';}})();
})();
