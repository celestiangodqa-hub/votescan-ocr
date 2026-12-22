import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';

export function vaultKey(env=process.env){
 const value=env.VOTE_MAIL_VAULT_KEY;
 if(typeof value!=='string'||!/^[0-9a-f]{64}$/i.test(value)){const e=new Error('Chưa cấu hình VOTE_MAIL_VAULT_KEY (64 ký tự hex) trên Vercel.');e.status=503;throw e;}
 return Buffer.from(value,'hex');
}
export function normalizeMail(value){return typeof value==='string'?value.trim().toLowerCase():'';}
export function validMail(email){return email.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);}
function aad(email){return Buffer.from('congb-mail-v1:'+email,'utf8');}
export function encryptPassword(password,email,key){
 const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);
 cipher.setAAD(aad(email));
 const ciphertext=Buffer.concat([cipher.update(password,'utf8'),cipher.final()]);
 return ['v1',nonce.toString('base64url'),cipher.getAuthTag().toString('base64url'),ciphertext.toString('base64url')].join('.');
}
export function decryptPassword(blob,email,key){
 const parts=String(blob).split('.');
 if(parts.length!==4||parts[0]!=='v1')throw new Error('Bad vault format');
 const nonce=Buffer.from(parts[1],'base64url'),tag=Buffer.from(parts[2],'base64url');
 if(nonce.length!==12||tag.length!==16)throw new Error('Bad vault format');
 const d=createDecipheriv('aes-256-gcm',key,nonce);d.setAAD(aad(email));d.setAuthTag(tag);
 return Buffer.concat([d.update(Buffer.from(parts[3],'base64url')),d.final()]).toString('utf8');
}
export function prepareMailRows(rows,key){
 const prepared=[],invalid=[];const seen=new Set();
 for(const r of rows){
  const email=normalizeMail(r?.email),password=r?.password,assignee=typeof r?.assignee==='string'?r.assignee.trim():'',line=String(r?.line??'').slice(0,20);
  if(!validMail(email)||typeof password!=='string'||!password.length||Buffer.byteLength(password,'utf8')>512||assignee.length<2||assignee.length>254){invalid.push({line,email:email.slice(0,254),status:'invalid'});continue;}
  if(seen.has(email)){invalid.push({line,email,status:'duplicate_file'});continue;}seen.add(email);
  prepared.push({line,email,assignee,password_cipher:encryptPassword(password,email,key)});
 }
 return {prepared,invalid};
}
