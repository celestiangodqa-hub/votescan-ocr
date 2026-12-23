'use strict';
const $=id=>document.getElementById(id);
const keys=['artist','order_id','voted_at','total_after_vote'];
const base=new URL('./ocr/',location.href).href;
let jobs=[],selected=null,previewUrl=null,busy=false,nextId=1;
const todayVN=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
let batchDate=null,dateTouched=false;
function refreshProofDate(){
 const input=$('proofDate'),today=todayVN();
 input.max=today;
 if(batchDate)input.value=batchDate;
 else if(!dateTouched)input.value=today;
 input.disabled=busy||!!batchDate;
 $('proofDateHint').textContent=batchDate?'Ngày tính vote đã khóa cho lô này; xóa danh sách để chọn ngày khác.':'Áp dụng cho toàn bộ lô ảnh. Chọn ngày bình chọn thực tế (giờ Việt Nam).';
}
$('proofDate').onchange=()=>{dateTouched=true;render();};
window.addEventListener('focus',()=>{refreshProofDate();render();});

const stateLabel={pending:'Chờ quét',running:'Đang quét',done:'Đã quét',error:'Lỗi quét'};
const saveLabels={saved:'Đã lưu · +10 vote',review:'Chờ leader duyệt',upload_pending:'Lỗi tải ảnh · thử lại',approved:'Đã duyệt',rejected:'Từ chối',invalid:'Cần sửa dữ liệu'};
const settled=j=>['saved','review','upload_pending','approved','rejected'].includes(j.saveStatus);
const canSave=j=>j.saveStatus==='upload_pending'||(['done','error'].includes(j.state)&&!settled(j)&&j.saveStatus!=='invalid');
const duplicateLabel={unique:'Chưa trùng hệ thống',first:'Bản đầu · trùng trong lô',duplicate:'Trùng trong lô',global:'Trùng toàn hệ thống',missing:'Cần kiểm tra mã',unchecked:'Chưa đối chiếu kho',saved:'Đã ghi nhận'};
let dupAnalysis=VoteDuplicates.analyze([]);
function proofIssues(job){
 if(job.state==='error')return ['OCR không đọc được ảnh'];
 if(job.state!=='done')return [];
 const r=job.result||{},issues=[];
 if(String(r.artist||'').trim().toUpperCase()!=='CONGB')issues.push('Nghệ sĩ không phải CONGB / chưa nhận diện');
 if(!Number.isSafeInteger(r.total_after_vote)||r.total_after_vote<0||r.total_after_vote>100000000000)issues.push('Thiếu hoặc sai tổng điểm sau vote');
 const code=VoteDuplicates.orderKey(r.order_id);
 if(!code||code.length>80)issues.push('Thiếu hoặc sai mã đơn');
 if(!job.success)issues.push('Thiếu xác nhận thanh toán thành công');
 return issues;
}
function globalDuplicate(j){return j.reviewReason==='duplicate'||j.globalStatus==='used';}
function duplicateFor(j){
 const d=dupAnalysis.byId.get(j.id);
 if(['saved','approved'].includes(j.saveStatus))return {...d,status:'saved'};
 if(globalDuplicate(j))return {...d,status:'global'};
 if(!d)return null;
 if(d.status==='unique'&&j.globalStatus!=='new')return {...d,status:'unchecked'};
 return d;
}
function labelFor(j){const d=duplicateFor(j);if(d?.status==='global')return duplicateLabel.global;if(proofIssues(j).length)return 'Cần leader duyệt';return d&&duplicateLabel[d.status];}
function visibleJob(j){
 const f=$('duplicateFilter').value,d=duplicateFor(j),local=dupAnalysis.byId.get(j.id);
 return f==='all'||(f==='ocr'&&proofIssues(j).length>0)||(f==='review'&&['review','upload_pending','approved','rejected'].includes(j.saveStatus))||(f==='duplicate'&&['first','duplicate'].includes(local?.status))||f===d?.status;
}
function duplicateHint(d){
 return d?.status==='global'?'Mã đã được ghi nhận trong kho chung của tất cả Member, không giới hạn ngày hoặc lần tải lên. Khi lưu sẽ kiểm tra lại và chuyển ảnh cho Leader nếu vẫn trùng.':
 d?.status==='duplicate'?'Trùng với '+d.firstName+' ('+d.groupSize+' ảnh cùng mã).':
 d?.status==='first'?'Mã này xuất hiện trong '+d.groupSize+' ảnh. Đây là bản đầu trong danh sách.':
 d?.status==='missing'?'Không đọc được mã đơn hợp lệ. Ảnh sẽ chuyển Leader kiểm tra khi lưu.':
 d?.status==='unique'?'Chưa tìm thấy mã trong kho chung tại thời điểm kiểm tra. Hệ thống sẽ kiểm tra lại khi lưu.':
 d?.status==='unchecked'?'Chưa đối chiếu được kho chung. Kết quả sẽ được kiểm tra lại khi lưu.':
 d?.status==='saved'?'Proof này đã được hệ thống ghi nhận.':'';
}
function jobOrderKeys(j){return [...new Set([j.result?.order_id,j.originalOrder].map(VoteDuplicates.orderKey).filter(Boolean))];}
async function checkGlobalOrders(scanJobs){
 const targets=scanJobs.filter(j=>j.state==='done'&&jobOrderKeys(j).length);
 const codes=[...new Set(targets.flatMap(jobOrderKeys))];
 const used=new Set(),unavailable=new Set();
 let failed=false;
 for(let i=0;i<codes.length;i+=100){
  const chunk=codes.slice(i,i+100),scoped=new Set(chunk);
  try{
   const matches=await window.VotePortal.checkOrders(chunk);
   if(!Array.isArray(matches)||matches.some(c=>typeof c!=='string'||!scoped.has(c)))throw new Error('Dữ liệu đối chiếu không hợp lệ.');
   for(const c of matches)used.add(c);
  }catch(e){failed=true;for(const c of chunk)unavailable.add(c);}
 }
 for(const j of targets){const keys=jobOrderKeys(j);j.globalStatus=keys.some(c=>used.has(c))?'used':keys.some(c=>unavailable.has(c))?'unchecked':'new';}
 render();
 if(failed)showError('Chưa đối chiếu được một số mã với kho chung. Khi bấm Lưu kết quả, database vẫn kiểm tra trùng toàn hệ thống. Bạn cũng có thể quét lại.');
 return !failed;
}

function displayProgress(n,message){const p=Math.max(Number($('progress').value)||0,Math.min(100,n));$('progress').value=p;$('percent').textContent=Math.round(p)+'%';$('status').textContent=message;}
function showError(message){$('err').textContent=message;$('err').hidden=!message;}
function setBusy(value){busy=value;window.VotePortal.setBusy(value);for(const id of ['file','browse','replace','remove','clear','lang'])$(id).disabled=value;$('scan').disabled=value||!jobs.length;$('scan').textContent=value?'Đang quét…': 'Quét tất cả';}
function selectedJob(){return jobs.find(job=>job.id===selected)||null;}
function render(){
 refreshProofDate();
 dupAnalysis=VoteDuplicates.analyze(jobs);
 $('uniqueCount').textContent=new Set(jobs.filter(j=>!globalDuplicate(j)&&(j.globalStatus==='new'||j.saveStatus==='saved')).map(j=>VoteDuplicates.orderKey(j.result?.order_id)).filter(Boolean)).size;$('globalDupCount').textContent=jobs.filter(j=>duplicateFor(j)?.status==='global').length;$('dupCount').textContent=dupAnalysis.duplicates;$('missingCount').textContent=dupAnalysis.missing;
 const job=selectedJob(),done=jobs.filter(j=>j.state==='done'),failed=jobs.filter(j=>proofIssues(j).length>0).length;
 $('drop').hidden=!!jobs.length;$('preview').hidden=!jobs.length;$('clear').hidden=!jobs.length;$('batchPanel').hidden=!jobs.length;
 $('fileCount').textContent=jobs.length+' ảnh';$('summary').textContent=done.length+'/'+jobs.length+' ảnh đã quét'+(failed?' · '+failed+' ảnh lỗi':'');
 $('copyAll').disabled=!done.length||busy;$('saveAll').disabled=busy||!jobs.some(canSave);
 $('queue').replaceChildren();$('batchRows').replaceChildren();
 for(const j of jobs){
  const button=document.createElement('button');button.type='button';button.className='queue-item';button.setAttribute('aria-pressed',j.id===selected);
  const title=document.createElement('span');title.textContent=j.file.name;title.title=j.file.name;
  const status=document.createElement('span');status.className='queue-status '+j.state;status.textContent=labelFor(j)||stateLabel[j.state];if(duplicateFor(j))status.classList.add('check-'+duplicateFor(j).status);button.append(title,status);button.onclick=()=>select(j.id);$('queue').append(button);
  if(!visibleJob(j))continue;
  const d=duplicateFor(j);
  const tr=document.createElement('tr');if(j.id===selected)tr.classList.add('selected');if(['global','duplicate','first'].includes(d?.status))tr.classList.add('duplicate-row');
  const name=document.createElement('td');const link=document.createElement('button');link.type='button';link.className='file-link';link.textContent=j.file.name;link.onclick=()=>select(j.id);name.append(link);tr.append(name);
  for(const key of ['artist','order_id','total_after_vote']){const td=document.createElement('td');td.textContent=j.result?.[key]??'—';tr.append(td);}
  const dayCell=document.createElement('td');dayCell.textContent=j.proofDate||batchDate||$('proofDate').value||'—';tr.append(dayCell);
  const issues=proofIssues(j);const sc=document.createElement('td');const pill=document.createElement('span');pill.className='pill '+(issues.length?'warn':j.state==='done'?'ok':'');pill.textContent=issues.length?'Cần duyệt':stateLabel[j.state];sc.append(pill);if(issues.length){const h=document.createElement('small');h.className='dup-hint';h.textContent=issues.join(' · ');sc.append(h);}tr.append(sc);
  const dupCell=document.createElement('td');const badge=document.createElement('span');badge.className='pill check-'+(d?.status||'pending');badge.textContent=d?duplicateLabel[d.status]:'—';dupCell.append(badge);
  if(d?.status==='duplicate'||d?.status==='first'){const hint=document.createElement('small');hint.className='dup-hint';hint.textContent=d.status==='duplicate'?'Trùng với '+d.firstName:d.groupSize+' ảnh cùng mã';dupCell.append(hint);}
  if(d?.status==='global'){const hint=document.createElement('small');hint.className='dup-hint';hint.textContent='Đã có mã trong kho chung';dupCell.append(hint);}
  tr.append(dupCell);
  const savedCell=document.createElement('td'),savedBadge=document.createElement('span');savedBadge.className='pill save-'+(j.saveStatus||'pending');savedBadge.textContent=saveLabels[j.saveStatus]||(['done','error'].includes(j.state)?'Chưa lưu':'—');savedCell.append(savedBadge);if(j.reviewReason){const h=document.createElement('small');h.className='dup-hint';h.textContent=j.reviewReason==='duplicate'?'Trùng mã trên hệ thống':'OCR lỗi / thiếu thông tin';savedCell.append(h);}tr.append(savedCell);
  $('batchRows').append(tr);
 }
 if(!$('batchRows').children.length&&jobs.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=8;td.textContent='Không có ảnh phù hợp với bộ lọc.';tr.append(td);$('batchRows').append(tr);}
 $('scan').disabled=busy||!jobs.some(j=>!settled(j));
 renderDetails(job);
}
function renderDetails(job){
 const result=job?.result||null;
 $('detailName').textContent=job?job.file.name:'Chọn ảnh trong danh sách để xem chi tiết.';
 $('confidence').textContent=Number.isFinite(job?.confidence)?Math.round(job.confidence)+'%':'—';
 $('elapsed').textContent=Number.isFinite(job?.elapsed)?job.elapsed.toFixed(2)+' s':'—';
 $('resultStatus').textContent=job?stateLabel[job.state]:'Chưa quét';
 const issues=job?proofIssues(job):[];
 if(job?.state==='done')$('resultStatus').textContent=issues.length?'Cần leader duyệt':'Đủ điều kiện OCR';
 $('resultStatus').className='pill '+(issues.length?'warn':job?.state==='done'?'ok':'');
 $('proofNote').hidden=!(job?.state==='done'||job?.state==='error');
 if(job?.state==='error')$('proofNote').textContent='Không thể quét ảnh này: '+job.error;
 else if(result)$('proofNote').textContent=issues.length?'Ảnh cần duyệt: '+issues.join('; ')+'. Leader sẽ kiểm tra ảnh gốc.':job.success?'Đã nhận diện dòng “Thanh toán thành công”. Đây chỉ là kết quả đọc ảnh, không phải xác thực giao dịch.':'Chưa nhận diện được dòng xác nhận thanh toán thành công.';
 const duplicate=job?duplicateFor(job):null;
 $('duplicateDetail').hidden=!duplicate;$('duplicateDetail').className='duplicate-detail check-'+(duplicate?.status||'pending');$('duplicateDetail').textContent=duplicate?duplicateHint(duplicate):'';
 $('idNote').hidden=!result?.order_id;$('idNote').textContent='Đối chiếu kỹ mã đơn hàng (phân biệt hoa/thường).'+(job?.refined!=null?' Độ tin cậy đọc lại: '+Math.round(job.refined)+'%.':'');
 $('timeNote').hidden=!result||!!result.voted_at;
 for(const k of keys){$(k).value=result?.[k]??'';$(k).disabled=!result;$(k).readOnly=true;}
 $('raw').textContent=job?.raw?.trim()||(job?.state==='done'?'Không nhận diện được văn bản.':'Kết quả văn bản sẽ xuất hiện sau khi quét.');
 $('json').textContent=result?JSON.stringify(result,null,2):'{}';$('copy').disabled=!result;
 $('filename').textContent=job?job.file.name+' · '+(job.file.size/1024).toFixed(0)+' KB':'';
}
function select(id){
 const job=jobs.find(j=>j.id===id);if(!job)return;
 if(selected!==id||!previewUrl){if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=URL.createObjectURL(job.file);$('image').src=previewUrl;}
 selected=id;$('copyStatus').textContent='';render();
}
function choose(files){
 if(busy)return;
 let added=0,rejected=0;
 for(const file of files){if((!file.type.startsWith('image/')&&!/\.(png|jpe?g|webp|bmp|gif|tiff?)$/i.test(file.name))||file.size>25*1024*1024){rejected++;continue;}jobs.push({id:nextId++,requestId:crypto.randomUUID(),file,state:'pending'});added++;}
 showError(rejected?rejected+' tệp không hợp lệ hoặc vượt quá 25 MB.':'');
 if(added){if(!selectedJob())select(jobs[0].id);else render();$('progressWrap').hidden=true;}
}
function removeSelected(){
 if(busy)return;const job=selectedJob();if(!job)return;
 if(job.saveStatus==='upload_pending'&&!window.confirm('Ảnh chưa tải lên được. Bỏ ảnh sẽ khiến leader chưa có ảnh để kiểm tra. Bạn có muốn tiếp tục?'))return;
 const i=jobs.indexOf(job);jobs.splice(i,1);if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;selected=null;$('image').removeAttribute('src');
 if(jobs.length)select(jobs[Math.min(i,jobs.length-1)].id);else clear();
 $('progressWrap').hidden=true;
}
function clear(){
 if(busy)return;if(jobs.some(j=>j.saveStatus==='upload_pending')&&!window.confirm('Có ảnh đang chờ tải lên để leader duyệt. Bạn vẫn muốn bỏ danh sách?'))return; if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=null;selected=null;jobs=[];batchDate=null;dateTouched=false;$('duplicateFilter').value='all';$('image').removeAttribute('src');$('file').value='';
 $('progressWrap').hidden=true;$('progress').value=0;$('copyStatus').textContent=$('batchCopyStatus').textContent='';showError('');$('saveMessage').textContent='';$('saveMessage').className='save-message';render();
}
$('browse').onclick=e=>{e.stopPropagation();if(!busy)$('file').click()};
$('drop').onclick=()=>{if(!busy)$('file').click()};$('drop').onkeydown=e=>{if(e.target===$('drop')&&(e.key==='Enter'||e.key===' ')){e.preventDefault();if(!busy)$('file').click()}};
$('replace').onclick=()=>{if(!busy)$('file').click()};$('clear').onclick=clear;$('remove').onclick=removeSelected;
$('file').onchange=e=>{choose(e.target.files);e.target.value=''};
for(const el of [$('drop'),$('preview')]){
 el.ondragover=e=>{e.preventDefault();if(!busy)el.classList.add('drag')};
 el.ondragleave=()=>el.classList.remove('drag');
 el.ondrop=e=>{e.preventDefault();el.classList.remove('drag');choose(e.dataTransfer.files)};
}
window.addEventListener('dragover',e=>e.preventDefault());window.addEventListener('drop',e=>e.preventDefault());
$('duplicateFilter').onchange=render;
function tab(json){$('tabJson').setAttribute('aria-selected',json);$('tabText').setAttribute('aria-selected',!json);$('json').hidden=!json;$('raw').hidden=json;}
$('tabText').onclick=()=>tab(false);$('tabJson').onclick=()=>tab(true);
async function copyText(text,statusId){
 try{await navigator.clipboard.writeText(text);$(statusId).textContent='Đã sao chép JSON.';}
 catch{const area=document.createElement('textarea');area.value=text;area.style.position='fixed';area.style.opacity='0';document.body.append(area);area.select();const ok=document.execCommand('copy');area.remove();$(statusId).textContent=ok?'Đã sao chép JSON.':'Không thể sao chép. Vui lòng kiểm tra quyền clipboard.';}
}
$('copy').onclick=()=>{const job=selectedJob();if(job?.result)copyText(JSON.stringify(job.result,null,2),'copyStatus')};
$('saveAll').onclick=async()=>{
 if(busy)return;const targets=jobs.filter(canSave);if(!targets.length)return;
 refreshProofDate();
 const chosen=batchDate||$('proofDate').value;
 if(!chosen||!$('proofDate').checkValidity()||chosen>todayVN()){showError('Chọn ngày tính vote hợp lệ, không được sau hôm nay.');return;}
 batchDate=chosen;showError('');
 setBusy(true);$('scan').textContent='Đang lưu…';$('saveMessage').className='save-message';$('saveMessage').textContent='Đang gửi '+targets.length+' kết quả…';render();
 const counts={saved:0,review:0,upload_pending:0,invalid:0};
 async function upload(job){
   try{await window.VotePortal.uploadReview(job.reviewId,job.file);job.saveStatus='review';counts.review++;}
   catch(e){job.saveStatus='upload_pending';job.uploadError=e.message;counts.upload_pending++;}
   render();
 }
 try{
  for(const j of targets.filter(j=>j.saveStatus==='upload_pending'&&j.reviewId))await upload(j);
  const fresh=targets.filter(j=>!j.reviewId);
  for(let from=0;from<fresh.length;from+=100){
   const part=fresh.slice(from,from+100);
   const payload=part.map(j=>({client_id:String(j.id),request_id:j.requestId,...(j.result||{}),ocr_order_id:j.originalOrder||null,proof_date:batchDate,confidence:Number.isFinite(j.confidence)?Math.round(j.confidence*100)/100:null,payment_success:j.success===true}));
   const returned=await window.VotePortal.submit(payload);
   for(const r of returned){
    const j=part.find(x=>String(x.id)===r.client_id);if(!j)continue;
    j.proofDate=r.proof_date||batchDate;
    if(r.status==='saved'){if(r.order_id&&j.result)j.result.order_id='#'+r.order_id;j.saveStatus='saved';counts.saved++;}
    else if(r.status==='review'){j.reviewId=r.review_id;j.reviewReason=r.reason;if(r.image_ready){j.saveStatus='review';counts.review++;}else{j.saveStatus='upload_pending';await upload(j);}}
    else if(['approved','rejected'].includes(r.status)){if(r.status==='approved'&&r.order_id&&j.result)j.result.order_id='#'+r.order_id;j.saveStatus=r.status;j.reviewId=r.review_id;j.reviewReason=r.reason;}
    else{j.saveStatus='invalid';counts.invalid++;}
   }
   render();
  }
  $('saveMessage').className='save-message '+(counts.upload_pending?'failure':'success');$('saveMessage').textContent=counts.saved+' proof xác nhận lưu · '+counts.review+' ảnh chờ duyệt · '+counts.upload_pending+' ảnh chưa tải xong (nhấn Lưu kết quả để thử lại) · '+counts.invalid+' dữ liệu lỗi.';
 }catch(e){$('saveMessage').className='save-message failure';$('saveMessage').textContent='Đã xác nhận '+counts.saved+' proof lưu trước khi gặp lỗi: '+e.message+' Các kết quả chưa xác nhận có thể thử lại an toàn.';}
 finally{setBusy(false);render();}
};
$('copyAll').onclick=()=>copyText(JSON.stringify(jobs.filter(j=>j.state==='done').map(j=>({filename:j.file.name,...j.result,ocr_confidence:j.confidence,save_status:j.saveStatus||'pending',duplicate_status:dupAnalysis.byId.get(j.id)?.status??null,duplicate_of:dupAnalysis.byId.get(j.id)?.status==='duplicate'?dupAnalysis.byId.get(j.id).firstName:null})),null,2),'batchCopyStatus');
const languageLabels={'loading tesseract core':'Đang nạp OCR','initializing tesseract':'Đang khởi tạo OCR','loading language traineddata':'Đang nạp ngôn ngữ','initializing api':'Đang khởi tạo nhận diện','recognizing text':'Đang nhận diện ký tự'};
function linesOf(data){return (data.blocks||[]).flatMap(b=>(b.paragraphs||[]).flatMap(p=>p.lines||[]));}
function idCrop(image,line){
 const b=line.bbox;
 const x=Math.max(0,Math.round(b.x0+(b.x1-b.x0)*0.58)-4), y=Math.max(0,b.y0-9);
 const w=Math.min(image.naturalWidth-x,b.x1-x+14),h=Math.min(image.naturalHeight-y,b.y1-y+8);
 const c=document.createElement('canvas'),s=4;c.width=w*s+20;c.height=h*s+20;
 const ctx=c.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(image,x,y,w,h,10,10,w*s,h*s);return c;
}
async function scanJob(worker,job,onDetail){
 const start=performance.now(),url=URL.createObjectURL(job.file);let refined=null;
 const image=new Image();image.src=url;
 try{
  await image.decode();
  await worker.setParameters({tessedit_pageseg_mode:3,tessedit_char_whitelist:''});
  const {data}=await worker.recognize(job.file,{}, {text:true,blocks:true});
  const parsed=VoteExtract.extract(data.text),result=parsed.result;
  const orderLine=linesOf(data).find(l=>/ma\s*(?:don\s*hang|giao\s*dich)|order\s*(?:id|number|code)/i.test(VoteExtract.fold(l.text)));
  if(orderLine&&orderLine.bbox&&(orderLine.bbox.x1-orderLine.bbox.x0)>100&&result.order_id){
   onDetail();
   try{
    await worker.setParameters({tessedit_pageseg_mode:7,tessedit_char_whitelist:'#ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'});
    const {data:idData}=await worker.recognize(idCrop(image,orderLine));
    const candidate=idData.text.trim().match(/^#?[A-Za-z0-9_-]{6,}$/)?.[0];
    const candidateKey=VoteDuplicates.orderKey(candidate),mainKey=VoteDuplicates.orderKey(result.order_id);
    // Don't let a second OCR pass undo the explicit ó→6 correction.
    const repaired=parsed.rawOrder!==result.order_id;
    if(candidateKey && mainKey && Math.abs(candidateKey.length-mainKey.length)<=1 && (!repaired||candidateKey===mainKey)){result.order_id=candidate;refined=idData.confidence;}
   }catch(e){console.warn('Không thể đọc lại mã đơn hàng:',e);}
  }
  Object.assign(job,{state:'done',result,originalOrder:parsed.rawOrder,raw:data.text,confidence:data.confidence,elapsed:(performance.now()-start)/1000,success:parsed.success,refined});
 }finally{URL.revokeObjectURL(url);image.removeAttribute('src');}
}
$('scan').onclick=async()=>{
 if(!jobs.length||busy)return;
 const scanJobs=jobs.filter(j=>!settled(j));if(!scanJobs.length){showError('Tất cả ảnh đã được lưu. Hãy thêm ảnh mới.');return;}
 showError('');setBusy(true);$('progressWrap').hidden=false;$('progress').value=0;displayProgress(0,'Đang chuẩn bị OCR…');
 for(const job of scanJobs){job.state='pending';delete job.saveStatus;delete job.result;delete job.originalOrder;delete job.raw;delete job.confidence;delete job.elapsed;delete job.error;delete job.refined;delete job.globalStatus;}
 render();let worker,index=-1,detailMode=false;const total=scanJobs.length;
 try{
  if(!window.Tesseract)throw new Error('Không tải được thư viện OCR.');
  worker=await Tesseract.createWorker($('lang').value.split('+'),1,{
   workerPath:base+'worker.min.js',corePath:base+'tesseract-core-lstm.js',langPath:base,workerBlobURL:false,cacheMethod:'none',
   logger:m=>{const p=m.progress||0;if(index<0){displayProgress(Math.min(8,p*7),languageLabels[m.status]||'Đang chuẩn bị OCR…');}else if(!detailMode&&m.status==='recognizing text'){displayProgress(8+92*(index+p*.88)/total,'Ảnh '+(index+1)+'/'+total+' · Đang nhận diện ký tự');}}
  });
  for(index=0;index<total;index++){
   const job=scanJobs[index];detailMode=false;job.state='running';select(job.id);
   displayProgress(8+92*index/total,'Ảnh '+(index+1)+'/'+total+' · Đang quét');
   try{await scanJob(worker,job,()=>{detailMode=true;displayProgress(8+92*(index+.9)/total,'Ảnh '+(index+1)+'/'+total+' · Đang đọc lại mã đơn hàng');});}
   catch(e){job.state='error';job.error=e.message||String(e);}
   render();displayProgress(8+92*(index+1)/total,'Đã xử lý '+(index+1)+'/'+total+' ảnh');
  }
  displayProgress(100,'Đang đối chiếu mã với kho chung…');
  const checked=await checkGlobalOrders(scanJobs);
  displayProgress(100,checked?'Đã quét và đối chiếu kho chung':'Đã quét · một số mã chưa đối chiếu được');
 }catch(e){showError('Không thể khởi tạo OCR: '+(e.message||String(e))+'. Bạn có thể thử lại.');$('status').textContent='Quét chưa hoàn tất';}
 finally{if(worker)try{await worker.terminate()}catch{}setBusy(false);if(jobs.length)select(jobs[0].id);render();}
};
render();
