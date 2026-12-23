'use strict';
(()=>{
 const $=id=>document.getElementById(id);
 // RFC-style quoted fields, comma/semicolon/tab delimiters, UTF-8 BOM, CRLF and embedded line breaks.
 function splitCsv(text,delimiter){
  const output=[];let row=[],value='',quoted=false,closed=false,line=1,start=1;
  const field=()=>{row.push(value);value='';closed=false;};
  const record=()=>{field();if(row.some(x=>x.trim()!==''))output.push({line:start,fields:row});row=[];};
  for(let i=0;i<text.length;i++){
   const c=text[i];
   if(quoted){
    if(c==='"'){if(text[i+1]==='"'){value+='"';i++;}else{quoted=false;closed=true;}}
    else{value+=c;if(c==='\n')line++;else if(c==='\r'&&text[i+1]!=='\n')line++;}
    continue;
   }
   if(c===delimiter){field();continue;}
   if(c==='\r'||c==='\n'){record();if(c==='\r'&&text[i+1]==='\n')i++;line++;start=line;continue;}
   if(c==='"'&&value===''&&!closed){quoted=true;continue;}
   if(closed){if(c===' '||c==='\t')continue;throw new Error('Dấu ngoặc kép không hợp lệ ở dòng '+line+'.');}
   if(c==='"')throw new Error('Dấu ngoặc kép không hợp lệ ở dòng '+line+'.');
   value+=c;
  }
  if(quoted)throw new Error('Thiếu dấu ngoặc kép đóng ở dòng '+start+'.');
  if(value!==''||row.length||closed)record();
  return output;
 }
 const head=x=>x.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/[^a-z0-9]/g,'');
 const aliases={
  email:new Set(['email','mail','gmail','accountemail','emailtaikhoan','taikhoan']),
  password:new Set(['password','pass','pwd','matkhau','mk']),
  assignee:new Set(['member','assignedto','assigned','assignee','nguoiduocgiao','nguoigiao','mamember','madangnhap','membercode','threads','tenthreads','username','tenmember','membername','ma'])
 };
 function parseCsv(raw){
  const text=raw.replace(/^\uFEFF/,'');let records,indices,lastError;
  for(const delimiter of [',',';','\t']){
   try{
    const rows=splitCsv(text,delimiter);if(!rows.length)continue;
    const h=rows[0].fields.map(head),map={};
    for(const [key,names] of Object.entries(aliases)){const matches=h.map((x,i)=>names.has(x)?i:-1).filter(i=>i>=0);if(matches.length===1)map[key]=matches[0];}
    if(Object.keys(map).length===3){records=rows;indices=map;break;}
   }catch(e){lastError=e;}
  }
  if(!records)throw new Error('Không đọc được CSV. Dùng dòng tiêu đề email,password,member; kiểm tra dấu phân cách và ngoặc kép.'+(lastError?' '+lastError.message:''));
  if(records.length>20001)throw new Error('Tối đa 20.000 dòng tài khoản mỗi file.');
  const rows=[],errors=[],seen=new Set();
  for(const r of records.slice(1)){
   const f=r.fields,email=String(f[indices.email]??'').trim().toLowerCase(),password=f[indices.password]??'',assignee=String(f[indices.assignee]??'').trim();
   if(f.length!==records[0].fields.length||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!password.length||new Blob([password]).size>512||assignee.length<2||assignee.length>254){errors.push({line:r.line,email:email.slice(0,254),status:'invalid'});continue;}
   if(seen.has(email)){errors.push({line:r.line,email,status:'duplicate_file'});continue;}
   seen.add(email);rows.push({line:r.line,email,password,assignee});
  }
  return {rows,errors};
 }
 const issueLabels={disabled:'Vô hiệu hóa',wrong_password:'Sai mật khẩu',other:'Lỗi khác'};
 const reason={invalid:'Thiếu hoặc sai định dạng dữ liệu',duplicate_file:'Email lặp trong CSV',unknown_member:'Không tìm thấy Member đang hoạt động',ambiguous_member:'Tên Threads trùng nhiều Member; hãy dùng mã đăng nhập',existing:'Email đã tồn tại, giữ nguyên',conflict:'Không cập nhật được',not_sent:'Chưa gửi (lần nhập bị gián đoạn)'};
 const escapeCsv=x=>{let v=String(x??'');if(/^[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"';};
 function downloadCsv(name,lines){
  const url=URL.createObjectURL(new Blob(['\uFEFF',lines.join('\r\n')],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
 }
 function addCell(row,value){const td=document.createElement('td');td.textContent=value??'—';row.append(td);return td;}
 function makeButton(text,fn,cls='secondary'){const b=document.createElement('button');b.type='button';b.className=cls;b.textContent=text;b.onclick=fn;return b;}
 async function copy(value,status){
  try{await navigator.clipboard.writeText(value);status.textContent='Đã sao chép.';}
  catch{
   const t=document.createElement('textarea');t.value=value;t.style.position='fixed';t.style.opacity='0';document.body.append(t);t.select();
   let ok=false;try{ok=document.execCommand('copy');}catch{}t.remove();status.textContent=ok?'Đã sao chép.':'Không sao chép được. Hãy sao chép thủ công.';
  }
 }
 function init(api,profile,setBusy){
  let pending=[],parseErrors=[],report=[],importing=false,listBusy=false,offset=0,total=0,query='',generation=0,active=false,fileGeneration=0,dayTicket=0,errorOffset=0,selectedError=null,listedDay=null,dayTimer=null;
  const isLeader=()=>profile()?.role==='leader';
  let kpiSaving=false;
  const fmtNumber=n=>Number(n).toLocaleString('vi-VN');
  function errorsView(errors){
   report=errors;$('mailReport').hidden=!errors.length;
   $('mailErrors').replaceChildren();$('mailErrors').hidden=!errors.length;
   for(const e of errors.slice(0,30)){const li=document.createElement('li');li.textContent='Dòng '+e.line+' · '+(e.email||'(không có email)')+' · '+(reason[e.status]||'Lỗi nhập');$('mailErrors').append(li);}
   if(errors.length>30){const li=document.createElement('li');li.textContent='… '+(errors.length-30)+' dòng khác trong báo cáo CSV.';$('mailErrors').append(li);}
  }
  function clearFile(clearStatus=true){
   fileGeneration++;pending=[];parseErrors=[];$('mailFile').value='';$('mailPreview').hidden=true;$('mailPreviewRows').replaceChildren();$('mailImport').disabled=true;$('mailClear').disabled=true;if(clearStatus){errorsView([]);$('mailImportStatus').textContent='';}
  }
  function preview(){
   $('mailPreview').hidden=false;$('mailPreviewCount').textContent=pending.length+' dòng có thể nhập';$('mailPreviewRows').replaceChildren();
   for(const r of pending.slice(0,8)){const tr=document.createElement('tr');addCell(tr,r.line);addCell(tr,r.email);addCell(tr,r.assignee);$('mailPreviewRows').append(tr);}
   $('mailPreviewHint').textContent=pending.length>8?'Đang hiện 8 dòng đầu. Mật khẩu được ẩn.':'Mật khẩu được ẩn. Người nhận sẽ được đối chiếu khi nhập.';
   $('mailImport').disabled=!pending.length;$('mailClear').disabled=false;
  }
  $('mailTemplate').onclick=()=>downloadCsv('CONGB-kho-mail-mau.csv',['email,password,member','account1@example.com,ExamplePassword123,ABC234','account2@example.com,ExamplePassword456,@ten_threads']);
  $('mailClear').onclick=()=>clearFile();
  $('mailReport').onclick=()=>downloadCsv('CONGB-ket-qua-nhap-mail.csv',['line,email,status',...report.map(e=>[e.line,e.email,reason[e.status]||e.status].map(escapeCsv).join(','))]);
  $('mailFile').onchange=async()=>{
   if(!isLeader()||importing)return;
   const file=$('mailFile').files[0],ticket=++fileGeneration;
   pending=[];parseErrors=[];errorsView([]);$('mailPreview').hidden=true;$('mailPreviewRows').replaceChildren();$('mailImport').disabled=true;$('mailClear').disabled=!file;
   if(!file){$('mailImportStatus').textContent='';return;}
   if(file.size>8*1024*1024){$('mailImportStatus').textContent='File tối đa 8 MB.';return;}
   $('mailImportStatus').textContent='Đang đọc CSV…';
   try{const parsed=parseCsv(await file.text());if(ticket!==fileGeneration)return;pending=parsed.rows;parseErrors=parsed.errors;errorsView(parseErrors);preview();$('mailImportStatus').textContent='Đọc được '+pending.length+' dòng; '+parseErrors.length+' dòng lỗi hoặc trùng trong file.';}
   catch(e){if(ticket===fileGeneration)$('mailImportStatus').textContent=e.message;}
  };
  $('mailImport').onclick=async()=>{
   if(!isLeader()||importing||!pending.length)return;
   const replace=$('mailReplace').checked;
   if(replace&&!window.confirm('Cập nhật sẽ thay mật khẩu và có thể chuyển tài khoản sang Member khác. Tiếp tục?'))return;
   importing=true;setBusy(true);$('mailImport').disabled=$('mailClear').disabled=$('mailFile').disabled=$('mailReplace').disabled=true;
   const records=pending;let errors=[...parseErrors],inserted=0,updated=0,processed=0;
   try{
    for(let i=0;i<records.length;i+=100){
     const result=await api('mail-import',{rows:records.slice(i,i+100),replace});
     for(const r of result){if(r.status==='inserted')inserted++;else if(r.status==='updated')updated++;else errors.push(r);}
     processed=Math.min(i+100,records.length);$('mailImportStatus').textContent='Đã xử lý '+processed+'/'+records.length+' dòng…';
    }
    $('mailImportStatus').textContent='Hoàn tất: '+inserted+' tài khoản mới, '+updated+' cập nhật, '+errors.length+' dòng bỏ qua/lỗi.';
   }catch(e){
    for(const r of records.slice(processed))errors.push({line:r.line,email:r.email,status:'not_sent'});
    $('mailImportStatus').textContent='Đã xác nhận '+processed+'/'+records.length+' dòng. '+e.message+' Bạn có thể nhập lại file; mặc định email đã có sẽ không bị thay đổi.';
   }finally{
    errorsView(errors);clearFile(false);importing=false;setBusy(false);$('mailFile').disabled=$('mailReplace').disabled=false;if(active)load(true);
   }
  };
  function dayVN(){return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
  function difference(r){return r.proofs===r.expected?'Đủ':r.proofs<r.expected?'Thiếu '+(r.expected-r.proofs):'Thừa '+(r.proofs-r.expected);}
  function kpiValue(r){
   return Number.isInteger(Number(r?.kpi_mail))&&Number(r?.kpi_mail)>0?Number(r.kpi_mail):0;
  }
  function kpiText(done,target){
   return done===target?'Đạt KPI':done>target?'Vượt '+fmtNumber(done-target)+' mail':'Còn thiếu '+fmtNumber(target-done)+' mail';
  }
  function renderMemberKpi(r){
   const container=$('memberKpi'),target=kpiValue(r),done=Number(r?.done||0);
   container.hidden=isLeader();
   const configured=target>0;
   $('memberKpiCount').textContent=configured?fmtNumber(done)+' / '+fmtNumber(target)+' mail':'Chưa đặt KPI';
   $('memberKpiPercent').textContent=configured?Math.round(done/target*100)+'%':'';
   const progress=$('memberKpiProgress');progress.hidden=!configured;progress.value=configured?Math.min(100,done/target*100):0;
   $('memberKpiDetails').textContent=configured?kpiText(done,target)+' · Mục tiêu tương ứng '+fmtNumber(target*5)+' proof · '+fmtNumber(target*50)+' vote':'';
  }
  function addKpiCell(row,r,editable){
   const td=addCell(row,''),target=kpiValue(r);
   if(!editable){td.textContent=target?fmtNumber(target):'Chưa đặt';return;}
   const form=document.createElement('form');form.className='kpi-form';
   const input=document.createElement('input');input.type='number';input.min='0';input.max='100000';input.step='1';input.required=true;input.value=String(target);input.setAttribute('aria-label','KPI mail/ngày của '+r.threads);
   const button=document.createElement('button');button.type='submit';button.className='secondary kpi-save';button.textContent='Lưu';button.setAttribute('aria-label','Lưu KPI của '+r.threads);button.disabled=kpiSaving;
   form.append(input,button);td.append(form);
   form.onsubmit=async e=>{
    e.preventDefault();if(!active||!isLeader()||kpiSaving)return;
    const value=Number(input.value);
    if(!input.checkValidity()||!Number.isInteger(value)||value<0||value>100000){$('mailKpiStatus').textContent='KPI phải là số nguyên từ 0 đến 100.000.';return;}
    if(value===target){$('mailKpiStatus').textContent='KPI của '+r.threads+' không đổi.';return;}
    kpiSaving=true;input.disabled=true;for(const b of $('mailDailyRows').querySelectorAll('.kpi-save'))b.disabled=true;
    $('mailKpiStatus').textContent='Đang lưu KPI…';
    try{
     const updated=await api('mail-kpi-set',{member_code:r.code,target_mail:value});
     if(active){
      $('mailKpiStatus').textContent=value?'Đã đặt KPI '+fmtNumber(value)+' mail/ngày cho '+r.threads+' từ '+updated.effective_from+'.':'Đã bỏ KPI của '+r.threads+' từ hôm nay.';
      await loadDaily();
     }
    }catch(error){if(active)$('mailKpiStatus').textContent=error.message;}
    finally{kpiSaving=false;input.disabled=false;for(const b of $('mailDailyRows').querySelectorAll('.kpi-save'))b.disabled=false;}
   };
  }
  function addKpiProgress(row,r){
   const td=addCell(row,''),target=kpiValue(r),done=Number(r.done||0);
   if(!target){td.textContent='—';return;}
   const wrap=document.createElement('div');wrap.className='kpi-row-progress'+(done>=target?' met':'');
   const strong=document.createElement('strong');strong.textContent=Math.round(done/target*100)+'%';
   const bar=document.createElement('progress');bar.max=100;bar.value=Math.min(100,done/target*100);bar.setAttribute('aria-label','Tiến độ KPI của '+r.threads);
   const note=document.createElement('small');note.textContent=kpiText(done,target);
   wrap.append(strong,bar,note);td.append(wrap);
  }
  async function loadDaily(){
   if(!active)return;
   const ticket=++dayTicket,day=$('mailDay').value||null;
   try{
    const summary=await api('mail-daily',{day});if(ticket!==dayTicket||!active)return;
    $('mailDayLabel').textContent=summary.date+' · Múi giờ Việt Nam (UTC+7)';
    const sums=summary.rows.reduce((a,r)=>{for(const k of Object.keys(a))a[k]+=Number(r[k]||0);return a;},{done:0,expected:0,proofs:0,errors:0,pending:0,points:0});
    for(const [id,k] of [['mailDone','done'],['mailExpected','expected'],['mailProofs','proofs'],['mailErrorCount','errors']])$(id).textContent=sums[k];
    $('mailReconcile').textContent=isLeader()?summary.rows.filter(r=>r.proofs!==r.expected).length+' Member chưa khớp proof/mail · '+sums.pending+' proof chờ duyệt.':difference(sums)+' proof · '+sums.pending+' ảnh chờ duyệt · '+sums.points+' vote được ghi nhận cho ngày này. Mỗi mail hoàn thành cần 5 ảnh hợp lệ.';
    $('mailDailyRows').replaceChildren();
    renderMemberKpi(summary.rows[0]);
    if(isLeader()){
     const supported=summary.rows.every(r=>Object.prototype.hasOwnProperty.call(r,'kpi_mail'));
     const editable=supported&&summary.date===(summary.today||dayVN());
     const targets=summary.rows.filter(r=>kpiValue(r)>0),met=targets.filter(r=>Number(r.done)>=kpiValue(r)).length;
     $('leaderKpiSummary').textContent=targets.length?met+'/'+targets.length+' Member đạt KPI':'Chưa đặt KPI';
     $('leaderKpiHint').textContent=!supported?'Chạy SQL nâng cấp KPI (file 12) trước khi đặt mục tiêu.':editable?'Nhập KPI mail/ngày, lưu áp dụng từ hôm nay. 0 = bỏ KPI.':'Ngày trước chỉ xem; chọn hôm nay để chỉnh KPI.';
     for(const r of summary.rows){
      const tr=document.createElement('tr');addCell(tr,r.threads+' · '+r.code);addKpiCell(tr,r,editable);addCell(tr,r.done);addKpiProgress(tr,r);
      for(const v of [r.expected,r.proofs,r.pending,difference(r),r.errors,r.points])addCell(tr,v);
      $('mailDailyRows').append(tr);
     }
     errorOffset=0;$('mailErrorRows').replaceChildren();await loadErrors(ticket);
    }
   }catch(e){if(ticket===dayTicket)$('mailReconcile').textContent=e.message;}
  }
  async function loadErrors(ticket=dayTicket){
   if(!active||!isLeader())return;
   const result=await api('mail-errors',{day:$('mailDay').value||null,offset:errorOffset});
   if(!active||ticket!==dayTicket)return;
   for(const r of result){const tr=document.createElement('tr');for(const v of [r.email,r.threads+' · '+r.code,issueLabels[r.error_reason]||'—',r.error_note||'—',r.status==='done'?'Đã hoàn thành lại':'Đã báo lỗi'])addCell(tr,v);$('mailErrorRows').append(tr);}
   errorOffset+=result.length;$('mailErrorMore').hidden=result.length<100;
   if(!errorOffset){const tr=document.createElement('tr'),td=addCell(tr,'Chưa có báo lỗi trong ngày này.');td.colSpan=5;$('mailErrorRows').append(tr);}
  }
  $('mailDay').onchange=()=>{$('mailKpiStatus').textContent='';const input=$('mailDay');input.max=dayVN();if(!input.value||input.value>input.max)input.value=input.max;loadDaily();};
  $('mailErrorMore').onclick=async()=>{try{await loadErrors();}catch(e){$('mailReconcile').textContent=e.message;}};
  $('mailShowDone').onchange=()=>{for(const tr of $('mailRows').children)tr.hidden=tr.dataset.done==='true'&&!$('mailShowDone').checked&&!isLeader();};
  function showErrorForm(a){selectedError=a;$('mailErrorIdentity').textContent=a.email;$('mailErrorForm').reset();$('mailErrorMessage').textContent='';$('mailErrorDialog').showModal();}
  $('mailErrorCancel').onclick=()=>$('mailErrorDialog').close();
  $('mailErrorForm').onsubmit=async e=>{
   e.preventDefault();if(!selectedError)return;$('mailErrorSubmit').disabled=true;
   try{await api('mail-mark',{id:selectedError.id,status:'error',reason:$('mailErrorReason').value,note:$('mailErrorNote').value.trim()});$('mailErrorDialog').close();await Promise.all([load(true),loadDaily()]);}
   catch(e){$('mailErrorMessage').textContent=e.message;}finally{$('mailErrorSubmit').disabled=false;}
  };
  function renderRow(a){
   const row=document.createElement('tr');const emailCell=addCell(row,'');
   const btn=makeButton(a.email,()=>copy(a.email,$('mailListStatus')),'mail-email');emailCell.append(btn);
   const td=addCell(row,''),wrap=document.createElement('div');wrap.className='mail-password';let password=null,timer;
   const val=document.createElement('span');val.textContent='••••••••';val.className='mail-password-value';
   const hide=()=>{password=null;clearTimeout(timer);val.textContent='••••••••';reveal.textContent='Hiện';copyBtn.hidden=true;};
   const reveal=makeButton('Hiện',async()=>{
    if(password!==null){hide();return;}
    reveal.disabled=true;
    try{const result=await api('mail-secret',{id:a.id});if(!active||!row.isConnected)return;password=result.password;val.textContent=password;reveal.textContent='Ẩn';copyBtn.hidden=false;timer=setTimeout(hide,30000);}
    catch(e){$('mailListStatus').textContent=e.message;}finally{reveal.disabled=false;}
   });
   const copyBtn=makeButton('Sao chép',()=>{if(password!==null)copy(password,$('mailListStatus'));});copyBtn.hidden=true;
   wrap.append(val,reveal,copyBtn);td.append(wrap);
   const owner=addCell(row,isLeader()?a.assignee+' · '+a.assignee_code:'');owner.hidden=!isLeader();
   const state=addCell(row,''),status=document.createElement('span');status.className='pill '+(a.daily_status==='done'?'ok':a.daily_status==='error'?'warn':'');status.textContent=a.daily_status==='done'?'Hoàn thành':a.daily_status==='error'?'Báo lỗi · '+(issueLabels[a.error_reason]||'Lỗi'):'Chưa hoàn thành';state.append(status);
   row.dataset.done=String(a.daily_status==='done');row.hidden=a.daily_status==='done'&&!isLeader()&&!$('mailShowDone').checked;
   if(!isLeader()&&a.daily_status!=='done'){
    const controls=document.createElement('div');controls.className='mail-status-actions';
    const done=makeButton('Hoàn thành',async()=>{if(!window.confirm('Xác nhận hoàn thành tài khoản này hôm nay?'))return;done.disabled=true;try{await api('mail-mark',{id:a.id,status:'done'});await Promise.all([load(true),loadDaily()]);}catch(e){$('mailListStatus').textContent=e.message;done.disabled=false;}},'primary');
    const error=makeButton('Báo lỗi',()=>showErrorForm(a));controls.append(done,error);state.append(controls);
   }
   addCell(row,a.updated_at?new Date(a.updated_at).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'}):'—');
   // Clear plaintext on leaving list or reloading it.
   row.clearPassword=hide;$('mailRows').append(row);
  }
  function clearRows(){for(const row of $('mailRows').children)row.clearPassword?.();$('mailRows').replaceChildren();}
  async function load(reset){
   if(!active)return;
   if(listBusy&&!reset)return;
   if(reset){generation++;offset=0;query=$('mailSearch').value.trim();clearRows();}
   const ticket=generation;listBusy=true;$('mailRefresh').disabled=$('mailMore').disabled=true;$('mailListStatus').textContent='Đang tải…';
   try{
    const result=await api('mail-list',{offset,query});if(ticket!==generation||!active)return;listedDay=result.date||dayVN();
    for(const a of result.rows)renderRow(a);offset+=result.rows.length;total=result.total;$('mailCount').textContent=offset+' / '+total+' tài khoản';$('mailMore').hidden=offset>=total||!result.rows.length;
    $('mailListStatus').textContent=total?'Bấm vào email để sao chép.':'Chưa có tài khoản phù hợp.';
   }catch(e){if(ticket===generation)$('mailListStatus').textContent=e.message;}
   finally{if(ticket===generation){listBusy=false;$('mailRefresh').disabled=$('mailMore').disabled=false;}}
  }
  $('mailRefresh').onclick=()=>{load(true);loadDaily();};$('mailMore').onclick=()=>load(false);$('mailSearchForm').onsubmit=e=>{e.preventDefault();load(true);};
  return {open(){
   active=true;const leader=isLeader();$('memberKpi').hidden=leader;$('mailKpiStatus').textContent='';$('mailDayPicker').hidden=false;$('mailDailyLeader').hidden=!leader;$('mailShowDoneBox').hidden=leader;$('mailDay').max=dayVN();$('mailDay').value=dayVN();$('mailShowDone').checked=false;clearInterval(dayTimer);dayTimer=setInterval(()=>{if(active&&listedDay!==dayVN()){$('mailDay').max=dayVN();if($('mailDay').value===listedDay)$('mailDay').value=dayVN();load(true);loadDaily();}else if(active&&!isLeader())loadDaily();},30000);loadDaily();$('mailImportPanel').hidden=!leader;$('mailOwnerHeader').hidden=!leader;$('mailNav').textContent=leader?'Kho mail':'Kho tài khoản';$('mailTitle').textContent=leader?'Kho mail':'Kho tài khoản của tôi';$('mailListTitle').textContent=leader?'Danh sách tài khoản đã giao hôm nay':'Tài khoản được giao hôm nay';$('mailSubtitle').textContent=leader?'Nhập CSV và giao tài khoản cho Member.':'';$('mailSubtitle').hidden=!leader;$('mailSearch').placeholder=leader?'Tìm email, mã hoặc tên Threads':'Tìm email';load(true);
  },close(){active=false;clearInterval(dayTimer);dayTicket++;if($('mailErrorDialog').open)$('mailErrorDialog').close();generation++;listBusy=false;clearRows();$('mailMore').hidden=true;if(!importing)clearFile();}};
 }
 window.VoteMailVault={parseCsv,init};
})();
