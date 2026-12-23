import {PGlite} from '@electric-sql/pglite';import fs from 'node:fs';import assert from 'node:assert/strict';import test from 'node:test';
test('database role, duplicate, fixed ten vote and review flow',async()=>{
 const db=new PGlite();
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create schema storage;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table auth.users(id uuid primary key,email text,raw_app_meta_data jsonb,raw_user_meta_data jsonb);
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 grant usage on schema auth,public to authenticated,anon;`);
 await db.exec(fs.readFileSync(new URL('../sql/01_setup.sql',import.meta.url),'utf8'));
 const leaders=(await db.query("select * from public.vs_generate_codes('leader',1)")).rows;
 const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'];
 const codes=[leaders[0].login_code];
 await db.query('insert into auth.users values($1,$2,$3,$4)',[ids[0],'0@example.com',JSON.stringify({votescan_code:codes[0]}),JSON.stringify({threads:'@person0',zalo:'0912345678'})]);
 for(let i=1;i<3;i++)await db.query('insert into auth.users values($1,$2,$3,$4)',[ids[i],i+'@example.com',JSON.stringify({votescan_registration:'member'}),JSON.stringify({threads:'@person'+i,zalo:'0912345678',role:'leader',votescan_code:codes[0]})]);
 const members=(await db.query("select code,role from public.vs_profiles where role='member'")).rows;
 assert.equal(members.length,2);assert.equal(new Set(members.map(x=>x.code)).size,2);for(const m of members)assert.match(m.code,/^[A-HJ-NP-Z2-9]{6}$/);
 await assert.rejects(db.query("select * from public.vs_generate_codes('member',1)"));
 // Public user metadata cannot grant app access: the Auth row exists but no CONGB profile.
 await db.query('insert into auth.users values($1,$2,$3,$4)',['55555555-5555-4555-8555-555555555555','unauthorized@example.com','{}',JSON.stringify({votescan_registration:'member',threads:'@fake',zalo:'0912345678'})]);
 assert.equal((await db.query("select count(*)::int as n from public.vs_profiles where id='55555555-5555-4555-8555-555555555555'")).rows[0].n,0);
 await db.query("select set_config('request.jwt.claim.sub','55555555-5555-4555-8555-555555555555',false)");await db.exec('set role authenticated');
 await assert.rejects(db.query('select public.vs_me()'));await db.exec('reset role');
 await db.exec('set role service_role');for(let i=0;i<20;i++)assert.equal((await db.query('select public.vs_signup_attempt($1) as allowed',['a'.repeat(64)])).rows[0].allowed,true);
 assert.equal((await db.query('select public.vs_signup_attempt($1) as allowed',['a'.repeat(64)])).rows[0].allowed,false);await db.exec('reset role');
 const as=async i=>{await db.exec('reset role');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[ids[i]]);await db.exec('set role authenticated')};
 const req=n=>'aaaaaaaa-aaaa-4aaa-8aaa-'+String(n).padStart(12,'0');
 const row={client_id:'1',request_id:req(1),order_id:'#JgalBbLGn6Gx',artist:'CONGB',vote_count:10,total_after_vote:172250,confidence:92,payment_success:true};
 const submit=async r=>(await db.query('select public.vs_submit($1::jsonb) as r',[JSON.stringify(r)])).rows[0].r;
 await as(1);assert.equal((await db.query('select public.vs_me() as p')).rows[0].p.role,'member');assert.match((await db.query('select public.vs_me() as p')).rows[0].p.code,/^[A-HJ-NP-Z2-9]{6}$/);await assert.rejects(db.query('select public.vs_signup_attempt($1)',['b'.repeat(64)]));
 assert.equal((await submit([row]))[0].status,'saved');assert.equal((await submit([row]))[0].status,'saved');
 let ownDuplicate=(await submit([{...row,request_id:req(2)}]))[0];assert.equal(ownDuplicate.reason,'duplicate');assert.equal(ownDuplicate.status,'review');
 await assert.rejects(db.query('select public.vs_leader_summary()'));await assert.rejects(db.query('select * from public.vs_profiles'));await assert.rejects(db.query('select public.vs_history(true,0)'));await assert.rejects(db.query('select public.vs_reviews_list(true,0)'));
 // Cross-member lookup before submit; case-sensitive and no owner metadata.
 await as(2);
 const check=async codes=>(await db.query('select public.vs_check_orders($1::text[]) as a',[codes])).rows[0].a;
 assert.deepEqual(await check(['JgalBbLGn6Gx','JgalBbLGn6GX','UNKNOWN123']),['JgalBbLGn6Gx']);
 await assert.rejects(check([]));await assert.rejects(check(Array(101).fill('X1234')));await assert.rejects(check(['#JgalBbLGn6Gx']));
 await assert.rejects(db.query('select * from public.vs_votes'));
 let duplicate=(await submit([{...row,request_id:req(3)}]))[0];assert.equal(duplicate.reason,'duplicate');assert.equal((await submit([{...row,request_id:req(3)}]))[0].review_id,duplicate.review_id);
 let error=(await submit([{...row,request_id:req(4),order_id:null,payment_success:false}]))[0];assert.equal(error.reason,'ocr_error');
 assert.equal((await submit([{...row,request_id:req(5),order_id:'#JgalBbLGn6GX',vote_count:10}]))[0].status,'saved');
 await assert.rejects(db.query('select public.vs_review_upload_access($1)',[ownDuplicate.review_id]));assert.equal((await db.query('select public.vs_review_upload_access($1) as a',[error.review_id])).rows[0].a.image_ready,false);
 await assert.rejects(db.query('select public.vs_review_read_access($1)',[error.review_id]));
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','NEW123456','CONGB',null,null,null,'')",[error.review_id]));
 for(const [i,change] of [[6,{artist:'OTHER'}],[7,{vote_count:5}],[8,{total_after_vote:null}],[9,{artist:null}]]){
 const bad=(await submit([{...row,...change,request_id:req(i),order_id:'BADPROOF'+i}]))[0];assert.equal(bad.reason,'ocr_error');
 }
 assert.equal((await db.query('select public.vs_my_summary() as a')).rows[0].a.points,10);
 await as(0);assert.equal((await db.query('select public.vs_history(true,0) as a')).rows[0].a.length,2);
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','NEW123456','CONGB',null,null,null,'')",[error.review_id]));
 await db.exec('reset role');await db.query('update public.vs_reviews set image_ready=true where id in ($1,$2)',[error.review_id,duplicate.review_id]);
 await as(0);await assert.rejects(db.query("select public.vs_review_decide($1,'approve','JgalBbLGn6Gx','CONGB',10,172250,null,'')",[duplicate.review_id]));
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','NEW123456','OTHER',10,172260,null,'')",[error.review_id]));
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','NEW123456','CONGB',5,172260,null,'')",[error.review_id]));
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','NEW123456','CONGB',10,null,null,'')",[error.review_id]));
 let approved=(await db.query("select public.vs_review_decide($1,'approve','NEW123456','CONGB',10,172260,null,'Checked') as a",[error.review_id])).rows[0].a;assert.equal(approved.credited_votes,10);
 await as(1);assert.deepEqual(await check(['NEW123456','BADPROOF6']),['NEW123456']);await as(0);
 assert.equal((await db.query("select public.vs_review_decide($1,'reject',null,null,null,null,null,'Duplicate') as a",[duplicate.review_id])).rows[0].a.status,'rejected');
 const results=(await db.query('select public.vs_leaderboard() as a')).rows[0].a;assert.equal(results[0].votes,20);assert.equal(results[1].votes,10);assert.equal(results[0].threads,'@person2');
 const summary=(await db.query('select public.vs_leader_summary() as a')).rows[0].a;assert.equal(summary.reduce((a,b)=>a+b.points,0),30);assert.ok(summary.every(m=>m.code));
 await db.exec('reset role');const memberCode=(await db.query('select code from public.vs_profiles where id=$1',[ids[1]])).rows[0].code;
 // Upgrade twice; retain existing votes and verify all private RPCs.
 for(let i=0;i<2;i++){await db.exec(fs.readFileSync(new URL('../sql/08_upgrade_v2.2.sql',import.meta.url),'utf8'));await db.exec(fs.readFileSync(new URL('../sql/09_upgrade_v2.3_global_check.sql',import.meta.url),'utf8'));}
 const cipher='v1.'+'x'.repeat(60);const records=[{line:2,email:'mail1@example.com',assignee:memberCode,password_cipher:cipher},{line:3,email:'mail2@example.com',assignee:'@person2',password_cipher:cipher},{line:4,email:'mail3@example.com',assignee:'@unknown',password_cipher:cipher}];
 await db.exec('set role service_role');
 const mr=async(name,args)=>{const marks=args.map((_,i)=>'$'+(i+1)).join(',');return (await db.query('select public.'+name+'('+marks+') as a',args)).rows[0].a;};
 const imported=await mr('vs_mail_import',[ids[0],JSON.stringify(records),false]);assert.deepEqual(imported.map(r=>r.status),['inserted','inserted','unknown_member']);
 assert.equal((await mr('vs_mail_import',[ids[0],JSON.stringify(records.slice(0,1)),false]))[0].status,'existing');
 await assert.rejects(mr('vs_mail_import',[ids[1],JSON.stringify(records),false]));
 let m1=await mr('vs_mail_list',[ids[1],0,'']),m2=await mr('vs_mail_list',[ids[2],0,'']);
 assert.equal(m1.total,1);assert.equal(m2.total,1);assert.equal(m1.rows[0].email,'mail1@example.com');assert.ok(!('password_cipher' in m1.rows[0]));
 await assert.rejects(mr('vs_mail_secret',[ids[1],m2.rows[0].id]));
 assert.equal((await mr('vs_mail_secret',[ids[1],m1.rows[0].id])).password_cipher,cipher);
 await assert.rejects(mr('vs_mail_mark',[ids[1],m2.rows[0].id,'done',null,null]));
 const marked=await mr('vs_mail_mark',[ids[1],m1.rows[0].id,'done',null,null]);assert.equal(marked.status,'done');
 await mr('vs_mail_mark',[ids[1],m1.rows[0].id,'done',null,null]);
 assert.equal((await mr('vs_mail_list',[ids[1],0,''])).rows[0].daily_status,'done');
 let day=(await mr('vs_mail_daily_summary',[ids[1],null])).rows[0];assert.equal(day.done,1);assert.equal(day.expected,5);assert.equal(day.proofs,1);assert.equal(day.points,10);
 await mr('vs_mail_mark',[ids[2],m2.rows[0].id,'error','wrong_password','test']);
 assert.equal((await mr('vs_mail_errors',[ids[0],null,0]))[0].error_reason,'wrong_password');
 await assert.rejects(mr('vs_mail_errors',[ids[1],null,0]));
 await mr('vs_mail_mark',[ids[2],m2.rows[0].id,'done',null,null]);
 assert.equal((await mr('vs_mail_errors',[ids[0],null,0]))[0].status,'done');
 // Simulate previous day, so the same mail is ready again; logs preserved.
 await db.exec('reset role');await db.exec("update public.vs_mail_daily set work_date=work_date-1");
 await db.exec('set role service_role');
 assert.equal((await mr('vs_mail_list',[ids[1],0,''])).rows[0].daily_status,'ready');
 assert.equal((await mr('vs_mail_daily_summary',[ids[1],null])).rows[0].done,0);
 assert.equal((await mr('vs_mail_import',[ids[0],JSON.stringify([{...records[0],assignee:'@person2'}]),true]))[0].status,'updated');
 assert.equal((await mr('vs_mail_list',[ids[1],0,''])).total,0);
 await as(1);await assert.rejects(mr('vs_mail_list',[ids[0],0,'']));await assert.rejects(db.query('select * from public.vs_mail_accounts'));
 await db.exec('reset role;set role anon');await assert.rejects(db.query('select public.vs_me()'));await assert.rejects(db.query('select public.vs_generate_codes(\'leader\',1)'));await assert.rejects(db.query('select public.vs_leaderboard()'));await assert.rejects(db.query("select public.vs_check_orders(array['JgalBbLGn6Gx'])"));
 await db.exec('reset role');await assert.rejects(db.query('insert into auth.users values($1,$2,$3,$4)',['44444444-4444-4444-8444-444444444444','4@example.com',JSON.stringify({votescan_code:codes[0]}),JSON.stringify({threads:'@another',zalo:'0912345678'})]));
 // Reapply upgrade after existing account/vote creation; old 16-character leader code and scores survive.
 await db.exec(fs.readFileSync(new URL('../sql/03_upgrade_self_registration.sql',import.meta.url),'utf8'));
 assert.equal((await db.query('select sum(credited_votes)::int as n from public.vs_votes')).rows[0].n,30);
 assert.equal((await db.query('select code from public.vs_profiles where id=$1',[ids[0]])).rows[0].code,codes[0]);
 // V2.4 migration over the live V2.3 schema: leave history, accounts, and old reviews untouched.
 const oldRows=(await db.query('select * from public.vs_votes order by order_id')).rows;
 const oldReviews=(await db.query('select * from public.vs_reviews order by id')).rows;
 const migration24=fs.readFileSync(new URL('../sql/10_upgrade_v2.4_no_package.sql',import.meta.url),'utf8');
 await db.exec(migration24);await db.exec(migration24);
 assert.deepEqual((await db.query('select * from public.vs_votes order by order_id')).rows,oldRows);
 assert.deepEqual((await db.query('select * from public.vs_reviews order by id')).rows,oldReviews);
 // No package key, null, other number, nonsensical legacy payload all earn exactly 10.
 const {vote_count:_ignored,...noPackage}=row;
 await as(1);
 const examples=[{}, {vote_count:null},{vote_count:5},{vote_count:100},{vote_count:'not a number'}];
 for(let i=0;i<examples.length;i++){
  const proof={...noPackage,...examples[i],order_id:'V24ORDER'+i,request_id:req(20+i)};
  assert.equal((await submit([proof]))[0].status,'saved');
  assert.equal((await submit([proof]))[0].status,'saved');
 }
 assert.equal((await db.query('select public.vs_my_summary() as a')).rows[0].a.points,60);
 await as(2);
 assert.deepEqual(await check(['V24ORDER0','JgalBbLGn6Gx','NOEXIST99']),['JgalBbLGn6Gx','V24ORDER0']);
 const newDuplicate=(await submit([{...noPackage,order_id:'V24ORDER0',request_id:req(30)}]))[0];
 assert.equal(newDuplicate.reason,'duplicate');
 for(const [i,change] of [[31,{artist:'OTHER'}],[32,{total_after_vote:null}],[33,{payment_success:false}],[34,{order_id:null}]]){
  assert.equal((await submit([{...noPackage,order_id:'V24INVALID'+i,...change,request_id:req(i)}]))[0].reason,'ocr_error');
 }
 const review=(await submit([{...noPackage,request_id:req(35),order_id:'V24MANUAL',total_after_vote:null}]))[0];
 assert.equal(review.reason,'ocr_error');
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','V24MANUAL','CONGB',null,172260,null,'')",[review.review_id]));
 await as(0);
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','V24MANUAL','CONGB',null,172260,null,'')",[review.review_id]));
 await db.exec('reset role');await db.query('update public.vs_reviews set image_ready=true where id in ($1,$2)',[review.review_id,newDuplicate.review_id]);
 await as(0);
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','V24ORDER0','CONGB',null,172260,null,'')",[newDuplicate.review_id]));
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','V24MANUAL','OTHER',null,172260,null,'')",[review.review_id]));
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','V24MANUAL','CONGB',null,null,null,'')",[review.review_id]));
 assert.equal((await db.query("select public.vs_review_decide($1,'approve','V24MANUAL','CONGB',null,172260,null,'Checked') as a",[review.review_id])).rows[0].a.credited_votes,10);
 // A pre-upgrade review created solely because its package was not 10 can be approved now.
 const pendingOld=oldReviews.find(r=>r.order_id==='BADPROOF7');assert.ok(pendingOld);
 await db.exec('reset role');await db.query('update public.vs_reviews set image_ready=true where id=$1',[pendingOld.id]);
 await as(0);assert.equal((await db.query("select public.vs_review_decide($1,'approve','BADPROOF7','CONGB',null,172260,null,'Checked') as a",[pendingOld.id])).rows[0].a.credited_votes,10);
 const leaderboard24=(await db.query('select public.vs_leaderboard() as a')).rows[0].a;
 assert.equal(leaderboard24.reduce((sum,r)=>sum+r.votes,0),100);
 await db.exec('reset role');
 const newRows=(await db.query("select credited_votes,vote_count from public.vs_votes where order_id like 'V24%'")).rows;
 assert.equal(newRows.length,6);assert.ok(newRows.every(r=>r.credited_votes===10&&r.vote_count===null));
 assert.deepEqual((await db.query('select * from public.vs_votes where order_id=any($1::text[]) order by order_id',[oldRows.map(r=>r.order_id)])).rows,oldRows);
 await db.exec('set role anon');await assert.rejects(db.query("select public.vs_submit('[]'::jsonb)"));await db.exec('reset role');
 // V2.5: migration preserves historical daily totals, including late approvals.
 await db.exec('reset role');
 const dates=(await db.query("select to_char(now() at time zone 'Asia/Ho_Chi_Minh','YYYY-MM-DD') today, to_char((now() at time zone 'Asia/Ho_Chi_Minh')::date-1,'YYYY-MM-DD') yesterday, to_char((now() at time zone 'Asia/Ho_Chi_Minh')::date-2,'YYYY-MM-DD') earlier, to_char((now() at time zone 'Asia/Ho_Chi_Minh')::date+1,'YYYY-MM-DD') tomorrow")).rows[0];
 // Simulate older uploads of an auto proof and an already approved review.
 await db.query("update public.vs_votes set submitted_at=now()-interval '2 days' where order_id='JgalBbLGn6Gx'");
 await db.query("update public.vs_reviews set created_at=now()-interval '2 days' where approved_order_id='NEW123456'");
 await db.exec('set role service_role');
 const prior={};for(const day of [dates.today,dates.yesterday,dates.earlier])prior[day]=await mr('vs_mail_daily_summary',[ids[0],day]);
 await db.exec('reset role');
 const migration25=fs.readFileSync(new URL('../sql/11_upgrade_v2.5_proof_date.sql',import.meta.url),'utf8');
 await db.exec(migration25);await db.exec(migration25);
 await db.exec('set role service_role');
 for(const day of [dates.today,dates.yesterday,dates.earlier])assert.deepEqual(await mr('vs_mail_daily_summary',[ids[0],day]),prior[day]);
 await as(1);
 const submitDated=async rows=>(await db.query('select public.vs_submit_dated($1::jsonb) as a',[JSON.stringify(rows)])).rows[0].a;
 const past={...noPackage,request_id:req(50),order_id:'V25PAST001',proof_date:dates.yesterday};
 let savedPast=(await submitDated([past]))[0];assert.equal(savedPast.status,'saved');assert.equal(savedPast.proof_date,dates.yesterday);
 assert.equal((await submitDated([{...past,proof_date:dates.today}]))[0].proof_date,dates.yesterday);
 const pendingPast=(await submitDated([{...past,request_id:req(51),order_id:'V25PAST002',total_after_vote:null}]))[0];
 assert.equal(pendingPast.status,'review');assert.equal(pendingPast.proof_date,dates.yesterday);
 const yesterdayHistory=(await db.query('select public.vs_history(false,0) as a')).rows[0].a.find(r=>r.order_id==='V25PAST001');
 assert.equal(yesterdayHistory.proof_date,dates.yesterday);
 assert.equal(new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(yesterdayHistory.uploaded_at)),dates.today);
 for(const proof_date of [dates.tomorrow,'2025-02-30','xxx','']){
  await assert.rejects(submitDated([{...past,request_id:req(52),order_id:'V25INVALID',proof_date}]),/INVALID_PROOF_DATE/);
 }
 // Pending proof and finished proof accrue to selected historical date, never today.
 await db.exec('reset role;set role service_role');
 let oldDay=(await mr('vs_mail_daily_summary',[ids[1],dates.yesterday])).rows[0];
 assert.equal(oldDay.proofs,1);assert.equal(oldDay.pending,1);assert.equal(oldDay.points,10);
 let currentDay=(await mr('vs_mail_daily_summary',[ids[1],dates.today])).rows[0];
 const priorMember=prior[dates.today].rows.find(r=>r.threads==='@person1');
 assert.equal(currentDay.proofs,priorMember.proofs);assert.equal(currentDay.points,priorMember.points);
 await as(2);
 const dupePast=(await submitDated([{...past,request_id:req(53),proof_date:dates.earlier}]))[0];assert.equal(dupePast.reason,'duplicate');
 await db.exec('reset role');await db.query('update public.vs_reviews set image_ready=true where id=$1',[pendingPast.review_id]);
 await as(0);
 assert.equal((await db.query("select public.vs_review_decide($1,'approve','V25PAST002','CONGB',null,172260,null,'checked') as a",[pendingPast.review_id])).rows[0].a.credited_votes,10);
 const afterApprove=(await db.query('select public.vs_history(true,0) as a')).rows[0].a.find(r=>r.order_id==='V25PAST002');assert.equal(afterApprove.proof_date,dates.yesterday);
 await db.exec('reset role;set role service_role');oldDay=(await mr('vs_mail_daily_summary',[ids[1],dates.yesterday])).rows[0];
 assert.equal(oldDay.proofs,2);assert.equal(oldDay.pending,0);assert.equal(oldDay.points,20);
 currentDay=(await mr('vs_mail_daily_summary',[ids[1],dates.today])).rows[0];assert.equal(currentDay.points,priorMember.points);
 await as(1);
 assert.equal((await submitDated([{...noPackage,request_id:req(54),order_id:'V25TODAY'}]))[0].proof_date,dates.today);
 await db.exec('reset role');await db.exec(migration25);
 assert.equal((await db.query("select proof_date::text as day from public.vs_votes where order_id='V25PAST001'")).rows[0].day,dates.yesterday);
 await db.exec('set role anon');await assert.rejects(db.query("select public.vs_submit_dated('[]'::jsonb)"));await db.exec('reset role');
 // V2.6 KPI: per-member recurring goal; effective today, history preserved and isolated.
 const migration26=fs.readFileSync(new URL('../sql/12_upgrade_v2.6_mail_kpi.sql',import.meta.url),'utf8');
 await db.exec(migration26);await db.exec(migration26);
 await db.query("insert into public.vs_mail_kpi_history(member_id,effective_from,target_mail,updated_by) values($1,$2::date,5,$3)",[ids[1],dates.yesterday,ids[0]]);
 await db.exec('set role service_role');
 const summaryFor=async(actor,day)=>(await mr('vs_mail_daily_summary',[actor,day])).rows;
 const yesterdayKpi=(await summaryFor(ids[1],dates.yesterday))[0];
 const beforeKpi=(await summaryFor(ids[1],dates.today))[0];
 assert.equal(yesterdayKpi.kpi_mail,5);assert.equal(beforeKpi.kpi_mail,5);
 assert.equal((await summaryFor(ids[1],dates.earlier))[0].kpi_mail,0);
 assert.equal((await summaryFor(ids[2],dates.today))[0].kpi_mail,0);
 await assert.rejects(mr('vs_mail_set_kpi',[ids[1],memberCode,20]),/FORBIDDEN/);
 await assert.rejects(mr('vs_mail_set_kpi',[ids[0],codes[0],20]),/MEMBER_NOT_FOUND/);
 await assert.rejects(mr('vs_mail_set_kpi',[ids[0],'UNKNOWN99',20]),/MEMBER_NOT_FOUND/);
 await assert.rejects(mr('vs_mail_set_kpi',[ids[0],memberCode,-1]),/INVALID_KPI/);
 await assert.rejects(mr('vs_mail_set_kpi',[ids[0],memberCode,100001]),/INVALID_KPI/);
 let setGoal=await mr('vs_mail_set_kpi',[ids[0],memberCode,20]);assert.equal(setGoal.kpi_mail,20);assert.equal(setGoal.effective_from,dates.today);
 let newDay=(await summaryFor(ids[1],dates.today))[0];assert.equal(newDay.kpi_mail,20);
 for(const key of ['done','expected','proofs','points','pending','errors'])assert.equal(newDay[key],beforeKpi[key]);
 assert.equal((await summaryFor(ids[1],dates.tomorrow))[0].kpi_mail,20);
 await mr('vs_mail_set_kpi',[ids[0],memberCode,30]);
 assert.equal((await summaryFor(ids[1],dates.today))[0].kpi_mail,30);
 assert.equal((await summaryFor(ids[1],dates.tomorrow))[0].kpi_mail,30);
 assert.equal((await summaryFor(ids[1],dates.yesterday))[0].kpi_mail,5);
 assert.equal((await summaryFor(ids[2],dates.today)).length,1);assert.equal((await summaryFor(ids[2],dates.today))[0].kpi_mail,0);
 const leaderKpis=await summaryFor(ids[0],dates.today);assert.equal(leaderKpis.find(r=>r.code===memberCode).kpi_mail,30);
 await mr('vs_mail_set_kpi',[ids[0],memberCode,0]);assert.equal((await summaryFor(ids[1],dates.tomorrow))[0].kpi_mail,0);
 await mr('vs_mail_set_kpi',[ids[0],memberCode,30]);
 await as(1);await assert.rejects(mr('vs_mail_set_kpi',[ids[0],memberCode,99]));await assert.rejects(db.query('select * from public.vs_mail_kpi_history'));
 await db.exec('reset role');await db.exec(migration26);
 assert.equal((await db.query('select count(*)::int as n from public.vs_mail_kpi_history')).rows[0].n,2);
 await db.exec('set role service_role');assert.equal((await summaryFor(ids[1],dates.today))[0].kpi_mail,30);
 await db.exec('reset role');
 // V2.7: reproduce a manual correction made BEFORE the migration.
 await as(1);
 const legacyWrong={...noPackage,request_id:req(70),order_id:'LEGACYWRONG',total_after_vote:null,proof_date:dates.yesterday};
 const legacyReview=(await submitDated([legacyWrong]))[0];
 await db.exec('reset role');await db.query('update public.vs_reviews set image_ready=true where id=$1',[legacyReview.review_id]);
 await as(0);
 await db.query("select public.vs_review_decide($1,'approve','LEGACYRIGHT','CONGB',null,172260,null,'checked')",[legacyReview.review_id]);
 await as(2);assert.deepEqual(await check(['LEGACYWRONG','LEGACYRIGHT']),['LEGACYRIGHT']);
 await db.exec('reset role');
 const priorVotes=(await db.query('select * from public.vs_votes order by order_id')).rows;
 const migration27=fs.readFileSync(new URL('../sql/13_upgrade_v2.7_ocr_alias.sql',import.meta.url),'utf8');
 await db.exec(migration27);await db.exec(migration27);
 assert.deepEqual((await db.query('select * from public.vs_votes order by order_id')).rows,priorVotes);
 for(const [raw,key] of [['#AbóXyZ','Ab6XyZ'],['AbO\u0301XyZ','Ab6XyZ'],['AbóXoO','Ab6XoO'],['AbôXyZ',null]]){
  assert.equal((await db.query('select public.vs_ocr_order_key($1) as k',[raw])).rows[0].k,key);
 }
 await as(2);
 assert.deepEqual(await check(['LEGACYWRONG','LEGACYRIGHT','legacywrong']),['LEGACYRIGHT','LEGACYWRONG']);
 await assert.rejects(db.query("select public.vs_order_matches('LEGACYWRONG')"));
 const legacyDuplicate=(await submitDated([{...noPackage,request_id:req(71),order_id:'LEGACYWRONG',proof_date:dates.today}]))[0];
 assert.equal(legacyDuplicate.reason,'duplicate');assert.equal(legacyDuplicate.status,'review');
 await db.exec('reset role');assert.equal((await db.query("select attempts from public.vs_duplicate_attempts where order_id='LEGACYRIGHT' and attempted_by=$1",[ids[2]])).rows[0].attempts,1);
 await as(1);
 const accented={...noPackage,request_id:req(72),order_id:'#JgalBóNew8',proof_date:dates.yesterday};
 const repaired=(await submitDated([accented]))[0];assert.equal(repaired.status,'saved');assert.equal(repaired.order_id,'JgalB6New8');
 await as(2);assert.deepEqual(await check(['JgalB6New8','JgalBoNew8','JgalB6New9']),['JgalB6New8']);
 assert.equal((await submitDated([{...accented,order_id:'JgalBo\u0301New8',request_id:req(73)}]))[0].reason,'duplicate');
 // Two OCR readings, different corrected order: alias both readings only after approval.
 const wrong={...noPackage,request_id:req(74),order_id:'WrongCrop66',ocr_order_id:'#WrongFírst99',total_after_vote:null,proof_date:dates.earlier};
 const nextWrong={...wrong,ocr_order_id:'#WrongFirst99'};
 const pendingAlias=(await submitDated([nextWrong]))[0];assert.equal(pendingAlias.reason,'ocr_error');
 assert.deepEqual(await check(['WrongCrop66','WrongFirst99']),[]);
 await db.exec('reset role');await db.query('update public.vs_reviews set image_ready=true where id in ($1,$2)',[pendingAlias.review_id,legacyDuplicate.review_id]);
 await as(0);
 await assert.rejects(db.query("select public.vs_review_decide($1,'approve','LEGACYWRONG','CONGB',null,172260,null,'')",[legacyDuplicate.review_id]),/ORDER_ALREADY_EXISTS/);
 assert.equal((await db.query("select public.vs_review_decide($1,'approve','CorrectReal66','CONGB',null,172260,null,'') as a",[pendingAlias.review_id])).rows[0].a.credited_votes,10);
 const list=(await db.query('select public.vs_reviews_list(true,0) as a')).rows[0].a;
 const approvedAlias=list.find(r=>r.id===pendingAlias.review_id);
 assert.equal(approvedAlias.approved_order_id,'CorrectReal66');assert.equal(approvedAlias.order_id,'WrongCrop66');assert.equal(approvedAlias.ocr_order_id,'#WrongFirst99');
 assert.equal(list.find(r=>r.id===legacyDuplicate.review_id).original_threads,'@person1');
 await as(1);
 assert.deepEqual(await check(['CorrectReal66','WrongCrop66','WrongFirst99','wrongCrop66']),['CorrectReal66','WrongCrop66','WrongFirst99']);
 for(const [i,order_id,ocr_order_id] of [[75,'WrongCrop66',null],[76,'WrongFirst99',null],[77,'UnseenCrop99','#WrongFirst99'],[78,'CorrectReal66',null]]){
  const res=(await submitDated([{...noPackage,request_id:req(i),order_id,ocr_order_id,proof_date:dates.today}]))[0];
  assert.equal(res.reason,'duplicate');assert.equal(res.status,'review');
 }
 await as(2);
 const retry=(await submitDated([nextWrong]))[0];assert.equal(retry.status,'saved');assert.equal(retry.order_id,'CorrectReal66');assert.equal(retry.proof_date,dates.earlier);
 await db.exec('reset role');assert.equal((await db.query("select count(*)::int as n from public.vs_votes where order_id in ('WrongCrop66','WrongFirst99','UnseenCrop99','CorrectReal66')")).rows[0].n,1);
 assert.equal((await db.query("select attempts from public.vs_duplicate_attempts where order_id='CorrectReal66' and attempted_by=$1",[ids[1]])).rows[0].attempts,4);
 // Ambiguous OCR can refer to two legitimate transactions, without choosing an owner.
 await as(1);
 const ambiguous=(await submitDated([{...noPackage,request_id:req(79),order_id:'WrongCrop66',proof_date:dates.today}]))[0];
 await db.exec('reset role');await db.query('update public.vs_reviews set image_ready=true where id=$1',[ambiguous.review_id]);
 await as(0);await db.query("select public.vs_review_decide($1,'approve','AnotherReal66','CONGB',null,172260,null,'checked')",[ambiguous.review_id]);
 await as(2);assert.deepEqual(await check(['WrongCrop66']),['WrongCrop66']);
 const uncertain=(await submitDated([{...noPackage,request_id:req(80),order_id:'WrongCrop66'}]))[0];
 assert.equal(uncertain.reason,'duplicate');
 await as(0);assert.equal((await db.query('select public.vs_reviews_list(true,0) as a')).rows[0].a.find(r=>r.id===uncertain.review_id).original_threads,null);
 await db.exec('reset role');
 assert.equal((await db.query("select count(*)::int as n from public.vs_votes where order_id in ('WrongCrop66','CorrectReal66','AnotherReal66')")).rows[0].n,2);
 await db.exec('set role service_role');assert.equal((await summaryFor(ids[1],dates.today))[0].kpi_mail,30);await db.exec('reset role');
 console.log('PASS SQL: auto registration, distinct six-character codes, legacy leader code, rate limit, upgrade,  one-time invites, role checks, fixed credit 10, global duplicates, pending upload authorization, manual approve/reject, duplicate rejection, leaderboard, idempotency, privacy');
 await db.close();
});

test('upgrade from old 16-character constraint preserves existing member and proof',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create schema storage;
  create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
  create table auth.users(id uuid primary key,email text,raw_app_meta_data jsonb,raw_user_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  grant usage on schema auth,public to authenticated,anon;`);
  await db.exec(fs.readFileSync(new URL('../sql/01_setup.sql',import.meta.url),'utf8'));
  await db.exec("alter table public.vs_invites drop constraint vs_invites_code_check;alter table public.vs_invites add constraint vs_invites_code_check check(code ~ '^[A-F0-9]{16}$');");
  await db.exec("insert into public.vs_invites(code,role) values('AABBCCDDEEFF1234','member')");
  const id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await db.query('insert into auth.users values($1,$2,$3,$4)',[id,'legacy@example.com',JSON.stringify({votescan_code:'AABBCCDDEEFF1234'}),JSON.stringify({threads:'@legacy',zalo:'0912345678'})]);
  await db.query("insert into public.vs_votes(order_id,member_id,request_id,artist,vote_count,credited_votes) values('LegacyProof123',$1,gen_random_uuid(),'CONGB',10,5)",[id]);
  await db.exec("alter table public.vs_votes drop constraint vs_votes_credited_votes_check;alter table public.vs_votes alter column credited_votes set default 5;alter table public.vs_votes add constraint vs_votes_credited_votes_check check(credited_votes=5)");
  const migration=fs.readFileSync(new URL('../sql/03_upgrade_self_registration.sql',import.meta.url),'utf8');
  await db.exec(migration);await db.exec(migration);await db.exec(fs.readFileSync(new URL('../sql/08_upgrade_v2.2.sql',import.meta.url),'utf8'));
  assert.equal((await db.query('select code from public.vs_profiles where id=$1',[id])).rows[0].code,'AABBCCDDEEFF1234');
  assert.equal((await db.query("select credited_votes from public.vs_votes where order_id='LegacyProof123'")).rows[0].credited_votes,5);
  await db.exec(fs.readFileSync(new URL('../sql/10_upgrade_v2.4_no_package.sql',import.meta.url),'utf8'));
  assert.equal((await db.query("select credited_votes from public.vs_votes where order_id='LegacyProof123'")).rows[0].credited_votes,5);
  const newId='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  await db.query('insert into auth.users values($1,$2,$3,$4)',[newId,'new@example.com',JSON.stringify({votescan_registration:'member'}),JSON.stringify({threads:'@new',zalo:'0912345678'})]);
  assert.match((await db.query('select code from public.vs_profiles where id=$1',[newId])).rows[0].code,/^[A-HJ-NP-Z2-9]{6}$/);
 }finally{await db.close();}
});

test('hosted Supabase Admin INSERT then UPDATE metadata registration works for member and leader',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create role anon;create role authenticated;create role service_role;create schema auth;create schema storage;
  create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
  create table auth.users(id uuid primary key,email text,raw_app_meta_data jsonb,raw_user_meta_data jsonb);
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  grant usage on schema auth,public to authenticated,anon;`);
  // Recreate old V2.1 registration trigger, then exercise the exact standalone repair twice.
  const setup=fs.readFileSync(new URL('../sql/01_setup.sql',import.meta.url),'utf8').replace('after insert or update of raw_app_meta_data on auth.users','after insert on auth.users').replace(" if not v_auto and v_code='' then return new; end if;","").replace(" if exists(select 1 from public.vs_profiles where id=new.id) then return new; end if;","");
  await db.exec(setup);
  const oldUser='d0000000-0000-4000-8000-000000000001';
  const userMeta=JSON.stringify({threads:'@person',zalo:'0912345678'});
  const providerMeta=JSON.stringify({provider:'email',providers:['email']});
  await assert.rejects(db.query('insert into auth.users values($1,$2,$3,$4)',[oldUser,'before@example.com',providerMeta,userMeta]));
  const patch=fs.readFileSync(new URL('../sql/04_fix_auth_registration.sql',import.meta.url),'utf8');await db.exec(patch);await db.exec(patch);
  const leaderCode=(await db.query("select * from public.vs_generate_codes('leader',1)")).rows[0].login_code;
  for(const [i,meta,role] of [[2,{votescan_registration:'member'},'member'],[3,{votescan_code:leaderCode},'leader']]){
   const id='d0000000-0000-4000-8000-00000000000'+i;
   await db.exec('begin');
   await db.query('insert into auth.users values($1,$2,$3,$4)',[id,i+'@example.com',providerMeta,userMeta]);
   assert.equal((await db.query('select count(*)::int as n from public.vs_profiles where id=$1',[id])).rows[0].n,0);
   await db.query("update auth.users set raw_app_meta_data=raw_app_meta_data || $2::jsonb where id=$1",[id,JSON.stringify(meta)]);
   await db.exec('commit');
   const p=(await db.query('select code,role from public.vs_profiles where id=$1',[id])).rows[0];
   assert.equal(p.role,role);if(role==='member')assert.match(p.code,/^[A-HJ-NP-Z2-9]{6}$/);else assert.equal(p.code,leaderCode);
   // Subsequent Auth provider metadata update must preserve code and role.
   await db.query("update auth.users set raw_app_meta_data=raw_app_meta_data || $2::jsonb where id=$1",[id,JSON.stringify({other:true})]);
   assert.deepEqual((await db.query('select code,role from public.vs_profiles where id=$1',[id])).rows[0],p);
  }
  // An invalid invitation must still roll back the registration transaction.
  const bad='d0000000-0000-4000-8000-000000000004';
  await db.exec('begin');
  await db.query('insert into auth.users values($1,$2,$3,$4)',[bad,'bad@example.com',providerMeta,userMeta]);
  await assert.rejects(db.query('update auth.users set raw_app_meta_data=$2::jsonb where id=$1',[bad,JSON.stringify({votescan_code:leaderCode})]));
  await db.exec('rollback');
  assert.equal((await db.query('select count(*)::int as n from auth.users where id=$1',[bad])).rows[0].n,0);
 }finally{await db.close();}
});
