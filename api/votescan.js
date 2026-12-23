import { createHmac } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import {vaultKey,prepareMailRows,decryptPassword} from '../lib/mail-vault.js';

const config=()=>({url:process.env.SUPABASE_URL,anon:process.env.SUPABASE_ANON_KEY,secret:process.env.SUPABASE_SERVICE_ROLE_KEY});
const options={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};
function client(c,key,token){return createClient(c.url,key,{...options,...(token?{global:{headers:{Authorization:'Bearer '+token}}}:{})});}
function fail(status,message){const e=new Error(message);e.status=status;throw e;}
function readCookies(req){const out=Object.create(null);for(const s of (req.headers.cookie||'').split(';')){const i=s.indexOf('=');if(i>0){try{out[s.slice(0,i).trim()]=decodeURIComponent(s.slice(i+1).trim());}catch{}}}return out;}
const ACCESS='__Host-vs_access',REFRESH='__Host-vs_refresh';
function cookie(name,value,max){return name+'='+encodeURIComponent(value)+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+max;}
function setSession(res,session){
 const expiry=Math.min(3600,Math.max(1,Number(session.expires_in)||3600));
 res.setHeader('Set-Cookie',[cookie(ACCESS,session.access_token,expiry),cookie(REFRESH,session.refresh_token,60*60*24*7)]);
}
function clearSession(res){res.setHeader('Set-Cookie',[cookie(ACCESS,'',0),cookie(REFRESH,'',0)]);}
const codeOf=x=>typeof x==='string'?x.trim().toUpperCase():'';
function validInvite(code){return /^[A-F0-9]{16}$/.test(code);}
function validCode(code){return validInvite(code)||/^[A-HJ-NP-Z2-9]{6}$/.test(code);}
const clean=x=>typeof x==='string'?x.trim():'';
const passwordOK=p=>typeof p==='string'&&p.length>=10&&Buffer.byteLength(p,'utf8')<=72;
async function sessionFor(c,req,res){
 const cookies=readCookies(req),auth=client(c,c.anon).auth;let token=cookies[ACCESS];
 if(token){
  const {data,error}=await auth.getUser(token);
  if(!error&&data.user)return token;
 }
 if(cookies[REFRESH]){
  const {data,error}=await auth.refreshSession({refresh_token:cookies[REFRESH]});
  if(!error&&data.session){setSession(res,data.session);return data.session.access_token;}
 }
 clearSession(res);fail(401,'Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại.');
}
async function rpc(c,token,name,args={}){
 const {data,error}=await client(c,c.anon,token).rpc(name,args);
 if(error){if(error.code==='PGRST202'&&name==='vs_submit_dated')fail(503,'Cần chạy SQL nâng cấp ngày tính vote (file 11) trước khi lưu.');if(error.code==='42501')fail(403,'Không có quyền truy cập hoặc tài khoản đã bị khóa.');if(error.code==='PGRST301')fail(401,'Phiên đăng nhập hết hạn.');if(error.code==='23505')fail(409,'Mã đơn đã được tính vote cho tài khoản khác hoặc đã lưu. Không thể duyệt trùng.');if(error.code==='22023'&&error.message==='INVALID_PROOF_DATE')fail(400,'Ngày tính vote không hợp lệ hoặc sau hôm nay (giờ Việt Nam).');if(error.code==='22023')fail(400,'Hồ sơ chưa đủ ảnh/dữ liệu hoặc đã được xử lý.');fail(500,'Không thể xử lý yêu cầu. Kiểm tra cấu hình SQL và thử lại.');}
 return data;
}
async function signIn(c,res,email,password){
 const {data,error}=await client(c,c.anon).auth.signInWithPassword({email,password});
 if(error||!data.session)fail(error?.status===429?429:401,error?.status===429?'Quá nhiều yêu cầu. Vui lòng thử lại sau.':'Mã đăng nhập hoặc mật khẩu không đúng.');
 const profile=await rpc(c,data.session.access_token,'vs_me');
 setSession(res,data.session);return profile;
}
function profileInput(b){
 const email=clean(b.email).toLowerCase(),threads=clean(b.threads),zalo=clean(b.zalo).replace(/\s/g,'');
 if(!passwordOK(b.password)||threads.length<2||threads.length>100||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!/^\+?[0-9]{8,15}$/.test(zalo))fail(400,'Kiểm tra email, tên Threads, số Zalo và mật khẩu (tối thiểu 10 ký tự, tối đa 72 byte).');
 return {email,threads,zalo};
}
async function createAccount(c,res,b,req,auto){
 const {email,threads,zalo}=profileInput(b),admin=client(c,c.secret);
 let metadata;
 if(auto){
  // Use only the server-chosen role. Never accept role or code from a registration request.
  const ip=String(req.headers['x-vercel-forwarded-for']||req.socket?.remoteAddress||'unknown').split(',')[0].trim();
  const key=createHmac('sha256',c.secret).update(ip).digest('hex');
  const {data:allowed,error:limitError}=await admin.rpc('vs_signup_attempt',{p_key:key});
  if(limitError)fail(503,'Chưa cấu hình đăng ký tự động. Kiểm tra SQL cập nhật.');
  if(!allowed)fail(429,'Quá nhiều lần đăng ký từ mạng này. Vui lòng thử lại sau một giờ.');
  metadata={votescan_registration:'member'};
 }else{
  const code=codeOf(b.code);
  if(!validInvite(code))fail(400,'Mã kích hoạt phải có 16 ký tự.');
  const {data:inv,error:lookup}=await admin.from('vs_invites').select('activated_at').eq('code',code).maybeSingle();
  if(lookup)fail(503,'Không kết nối được dữ liệu mã đăng nhập.');
  if(!inv||inv.activated_at)fail(400,'Mã không hợp lệ hoặc đã được kích hoạt.');
  metadata={votescan_code:code};
 }
 const {data:created,error}=await admin.auth.admin.createUser({email,password:b.password,email_confirm:true,app_metadata:metadata,user_metadata:{threads,zalo}});
 if(error)fail(error.status===429?429:400,'Chưa tạo được tài khoản. Email có thể đã tồn tại, mã đã được dùng hoặc thông tin không hợp lệ.');
 try{return await signIn(c,res,email,b.password);}
 catch(e){
  // The account may have been created even if password sign-in was temporarily unavailable.
  const {data:profile}=await admin.from('vs_profiles').select('code').eq('id',created?.user?.id).maybeSingle();
  if(profile?.code)return {code:profile.code,session_ready:false};
  throw e;
 }
}
async function login(c,res,b){
 const code=codeOf(b.code);
 if(!validCode(code)||typeof b.password!=='string'||!b.password||Buffer.byteLength(b.password,'utf8')>72)fail(401,'Mã đăng nhập hoặc mật khẩu không đúng.');
 const admin=client(c,c.secret);
 const {data:p,error:lookup}=await admin.from('vs_profiles').select('id,active').eq('code',code).maybeSingle();
 if(lookup)fail(503,'Không kết nối được dữ liệu tài khoản.');
 if(!p||!p.active)fail(401,'Mã đăng nhập hoặc mật khẩu không đúng.');
 const {data,error}=await admin.auth.admin.getUserById(p.id);
 if(error||!data.user?.email)fail(401,'Mã đăng nhập hoặc mật khẩu không đúng.');
 return signIn(c,res,data.user.email,b.password);
}
const reviewPath=id=>id+'/proof';
const validUUID=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
async function reviewUpload(c,token,id){
 if(!validUUID(id))fail(400,'Mã hồ sơ không hợp lệ.');
 await rpc(c,token,'vs_review_upload_access',{p_id:id});
 const admin=client(c,c.secret),bucket=admin.storage.from('votescan-reviews'),path=reviewPath(id);
 const {data:exists}=await bucket.exists(path);
 if(exists){const {error}=await admin.from('vs_reviews').update({image_ready:true}).eq('id',id);if(error)fail(503,'Ảnh đã tải nhưng chưa xác nhận được. Vui lòng thử lại.');return {ready:true};}
 const {data,error}=await bucket.createSignedUploadUrl(path,{upsert:false});
 if(error||!data?.signedUrl)fail(503,'Chưa tạo được đường tải ảnh riêng tư. Kiểm tra bucket votescan-reviews.');
 return {ready:false,upload_url:data.signedUrl};
}
async function reviewView(c,token,id){
 if(!validUUID(id))fail(400,'Mã hồ sơ không hợp lệ.');
 const access=await rpc(c,token,'vs_review_read_access',{p_id:id});
 const admin=client(c,c.secret),bucket=admin.storage.from('votescan-reviews');
 if(!access.image_ready){const {data:exists}=await bucket.exists(reviewPath(id));if(!exists)fail(400,'Ảnh chưa được tải lên.');const {error:mark}=await admin.from('vs_reviews').update({image_ready:true}).eq('id',id);if(mark)fail(503,'Chưa xác nhận được ảnh.');}
 const {data,error}=await bucket.createSignedUrl(reviewPath(id),120);
 if(error||!data?.signedUrl)fail(503,'Không tải được ảnh riêng tư.');
 return {url:data.signedUrl};
}
// Mail vault authorization: identity from verified session only; no client-supplied actor.
async function mailRpc(c,name,args){
 const {data,error}=await client(c,c.secret).rpc(name,args);
 if(error){if(error.code==='42501')fail(403,'Bạn không có quyền truy cập tài khoản này.');if(error.code==='22023')fail(400,'Dữ liệu kho mail không hợp lệ.');fail(503,'Không truy cập được kho mail. Kiểm tra SQL nâng cấp.');}
 return data;
}
async function mailAction(c,token,body){
 const p=await rpc(c,token,'vs_me'),actor=p.id;
 const day=typeof body.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(body.day)?body.day:null;
 if(body.action==='mail-mark'){
  if(!validUUID(body.id)||!['done','error'].includes(body.status))fail(400,'Trạng thái tài khoản không hợp lệ.');
  return mailRpc(c,'vs_mail_mark',{p_actor:actor,p_id:body.id,p_status:body.status,p_reason:clean(body.reason)||null,p_note:clean(body.note).slice(0,500)});
 }
 if(body.action==='mail-kpi-set'){
  if(p.role!=='leader')fail(403,'Chỉ Leader được đặt KPI.');
  const code=clean(body.member_code).toUpperCase();
  if(!/^[A-Z0-9]{6,16}$/.test(code)||!Number.isInteger(body.target_mail)||body.target_mail<0||body.target_mail>100000)fail(400,'KPI phải là số nguyên từ 0 đến 100.000 và Member phải hợp lệ.');
  return mailRpc(c,'vs_mail_set_kpi',{p_actor:actor,p_member_code:code,p_target:body.target_mail});
 }
 if(body.action==='mail-daily')return mailRpc(c,'vs_mail_daily_summary',{p_actor:actor,p_day:day});
 if(body.action==='mail-errors')return mailRpc(c,'vs_mail_errors',{p_actor:actor,p_day:day,p_offset:getOffset(body.offset)});
 if(body.action==='mail-list')return mailRpc(c,'vs_mail_list',{p_actor:actor,p_offset:getOffset(body.offset),p_query:clean(body.query).slice(0,254)});
 if(body.action==='mail-import'){
  if(p.role!=='leader')fail(403,'Chỉ Leader được nhập kho mail.');
  if(!Array.isArray(body.rows)||body.rows.length<1||body.rows.length>100)fail(400,'Mỗi lần nhập tối đa 100 tài khoản.');
  const key=vaultKey(),{prepared,invalid}=prepareMailRows(body.rows,key);
  const saved=prepared.length?await mailRpc(c,'vs_mail_import',{p_actor:actor,p_rows:prepared,p_replace:body.replace===true}):[];
  return [...invalid,...saved];
 }
 if(body.action==='mail-secret'){
  if(!validUUID(body.id))fail(400,'Mã tài khoản không hợp lệ.');
  const secret=await mailRpc(c,'vs_mail_secret',{p_actor:actor,p_id:body.id});
  const key=vaultKey();
  try{return {password:decryptPassword(secret.password_cipher,secret.email,key)};}
  catch{fail(503,'Không giải mã được mật khẩu. Kiểm tra khóa mã hóa kho mail.');}
 }
 fail(400,'Yêu cầu không hợp lệ.');
}
function getOffset(x){const n=Number(x||0);return Number.isSafeInteger(n)&&n>=0?Math.min(n,1000000):0;}
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store, private');res.setHeader('X-Content-Type-Options','nosniff');
 if(req.method!=='POST'){res.setHeader('Allow','POST');return res.status(405).json({error:'Method not allowed'});}
 try{
  // Reject cross-origin browser POSTs. Cookies are also SameSite=Strict/HttpOnly.
  const origin=req.headers.origin;if(origin&&new URL(origin).host!==req.headers.host)fail(403,'Yêu cầu không hợp lệ.');
  if(!(req.headers['content-type']||'').startsWith('application/json'))fail(415,'Yêu cầu JSON.');
  let body=req.body;if(typeof body==='string')body=JSON.parse(body);
  if(!body||typeof body!=='object'||Array.isArray(body)||JSON.stringify(body).length>200000)fail(400,'Dữ liệu không hợp lệ.');
  const c=config();if(!c.url||!c.anon||!c.secret||!/^https:\/\//.test(c.url))fail(503,'Chưa cấu hình Supabase trên Vercel.');
  const a=body.action;
  if(a==='login')return res.status(200).json({data:await login(c,res,body)});
  if(a==='register'||a==='activate')return res.status(200).json({data:await createAccount(c,res,body,req,a==='register')});
  if(a==='logout'){
   try{const token=await sessionFor(c,req,res);await client(c,c.secret).auth.admin.signOut(token,'local');}catch{}
   clearSession(res);return res.status(200).json({data:true});
  }
  const token=await sessionFor(c,req,res);let data;
  switch(a){
   case 'me':data=await rpc(c,token,'vs_me');break;
   case 'mail-list':case 'mail-import':case 'mail-secret':case 'mail-mark':case 'mail-daily':case 'mail-errors':case 'mail-kpi-set':data=await mailAction(c,token,body);break;
   case 'check-orders':if(!Array.isArray(body.codes)||body.codes.length<1||body.codes.length>100||body.codes.some(x=>typeof x!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{4,79}$/.test(x)))fail(400,'Danh sách mã đơn không hợp lệ.');data=await rpc(c,token,'vs_check_orders',{p_codes:body.codes});break;
   case 'submit':if(!Array.isArray(body.rows)||body.rows.length<1||body.rows.length>100)fail(400,'Mỗi lần lưu tối đa 100 kết quả.');data=await rpc(c,token,'vs_submit_dated',{p_rows:body.rows});break;
   case 'history':data=await rpc(c,token,'vs_history',{p_all:body.all===true,p_offset:getOffset(body.offset)});break;
   case 'my-summary':data=await rpc(c,token,'vs_my_summary');break;
   case 'leader-summary':data=await rpc(c,token,'vs_leader_summary');break;
   case 'duplicate-history':data=await rpc(c,token,'vs_duplicate_history',{p_offset:getOffset(body.offset)});break;
   case 'leaderboard':data=await rpc(c,token,'vs_leaderboard');break;
   case 'reviews':data=await rpc(c,token,'vs_reviews_list',{p_all:body.all===true,p_offset:getOffset(body.offset)});break;
   case 'review-upload':data=await reviewUpload(c,token,body.id);break;
   case 'review-view':data=await reviewView(c,token,body.id);break;
   case 'review-decide':if(!validUUID(body.id)||!['approve','reject'].includes(body.decision))fail(400,'Quyết định không hợp lệ.');
    data=await rpc(c,token,'vs_review_decide',{p_id:body.id,p_decision:body.decision,p_order:clean(body.order_id),p_artist:clean(body.artist),p_count:body.vote_count??null,p_total:body.total_after_vote??null,p_voted_at:clean(body.voted_at),p_note:clean(body.note)});break;
   default:fail(400,'Yêu cầu không hợp lệ.');
  }
  return res.status(200).json({data});
 }catch(e){if(!e.status)console.error('VoteScan API request failed:',e.name||'Error');return res.status(e.status||500).json({error:e.status?e.message:'Không thể kết nối hệ thống. Vui lòng thử lại.'});}
}
