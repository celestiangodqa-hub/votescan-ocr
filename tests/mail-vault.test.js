import test from 'node:test';
import assert from 'node:assert/strict';
import {encryptPassword,decryptPassword,prepareMailRows,vaultKey} from '../lib/mail-vault.js';
test('AES-GCM authenticated password encryption and row sanitation',()=>{
 const key=vaultKey({VOTE_MAIL_VAULT_KEY:'ab'.repeat(32)}),email='test@example.com',pass='Sample password!';
 const a=encryptPassword(pass,email,key),b=encryptPassword(pass,email,key);
 assert.notEqual(a,b);assert.ok(!a.includes(pass));assert.equal(decryptPassword(a,email,key),pass);
 assert.throws(()=>decryptPassword(a,'other@example.com',key));assert.throws(()=>decryptPassword(a,email,Buffer.alloc(32)));
 const {prepared,invalid}=prepareMailRows([{line:2,email:' TEST@example.com ',password:pass,assignee:'ABC234'},{line:3,email,password:pass,assignee:'ABC234'}],key);
 assert.equal(prepared.length,1);assert.equal(invalid[0].status,'duplicate_file');assert.equal(decryptPassword(prepared[0].password_cipher,email,key),pass);assert.equal('password' in prepared[0],false);
});
