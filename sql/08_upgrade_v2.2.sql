-- CONGB V2.2: run once on existing V2.1; safe to rerun.
-- Preserves accounts, original proof history and credited points.
begin;
-- CONGB V2.1: fix Auth registration on hosted Supabase.
-- Safe to run again. Preserves existing profiles, codes, votes and proof history.
-- Supabase Auth writes custom app_metadata after the initial INSERT.
create or replace function public.vs_on_auth_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
 v_code text := upper(btrim(coalesce(new.raw_app_meta_data->>'votescan_code','')));
 v_auto boolean := coalesce(new.raw_app_meta_data->>'votescan_registration','')='member';
 v_role text; v_threads text := btrim(coalesce(new.raw_user_meta_data->>'threads',''));
 v_zalo text := btrim(coalesce(new.raw_user_meta_data->>'zalo',''));
 v_random bytea; v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
 v_i integer; v_attempt integer; v_reserved boolean:=false;
begin
 -- Supabase Auth Admin inserts the user first, then writes app_metadata.
 -- Ignore unmanaged users and wait for server-controlled registration metadata.
 if not v_auto and v_code='' then return new; end if;
 -- Later metadata updates must never create another code or change role.
 if exists(select 1 from public.vs_profiles where id=new.id) then return new; end if;
 if char_length(v_threads) not between 2 and 100
 or v_zalo !~ '^[+]?[0-9]{8,15}$' or new.email is null then
   raise exception 'INVALID_ACTIVATION';
 end if;
 if v_auto then
  if v_code<>'' then raise exception 'INVALID_REGISTRATION'; end if;
  v_role:='member';
  -- Generate in the same transaction as Auth user/profile; unique PK handles concurrent collisions.
  for v_attempt in 1..100 loop
   v_random:=uuid_send(gen_random_uuid());
   v_code:='';
   for v_i in 0..5 loop
    v_code:=v_code||substr(v_alphabet,1+(get_byte(v_random,v_i)%32),1);
   end loop;
   insert into public.vs_invites(code,role,activated_at,claimed_by)
   values(v_code,v_role,now(),new.id) on conflict do nothing;
   if found then v_reserved:=true;exit;end if;
  end loop;
  if not v_reserved then raise exception 'CODE_GENERATION_FAILED'; end if;
 else
  if v_code !~ '^[A-F0-9]{16}$' then raise exception 'INVALID_ACTIVATION'; end if;
  update public.vs_invites set activated_at=now(),claimed_by=new.id
  where code=v_code and activated_at is null returning role into v_role;
  if not found then raise exception 'INVALID_OR_USED_CODE'; end if;
 end if;
 insert into public.vs_profiles(id,code,role,threads,email,zalo)
 values(new.id,v_code,v_role,v_threads,lower(new.email),v_zalo);
 return new;
end $$;
drop trigger if exists vs_auth_user_created on auth.users;
create trigger vs_auth_user_created after insert or update of raw_app_meta_data on auth.users
 for each row execute function public.vs_on_auth_user();
revoke all on function public.vs_on_auth_user() from public, anon, authenticated,service_role;


-- CONGB V2.2: private account vault, upgrade of existing V2.1.
-- No data from existing proof/registration tables is deleted or overwritten.
create table if not exists public.vs_mail_accounts (
 id uuid primary key default gen_random_uuid(),
 email text collate "C" unique not null check(length(email) between 3 and 254 and email=lower(btrim(email))),
 password_cipher text not null check(length(password_cipher) between 40 and 3000 and password_cipher like 'v1.%'),
 assigned_to uuid not null references public.vs_profiles(id) on delete restrict,
 created_by uuid not null references public.vs_profiles(id) on delete restrict,
 updated_by uuid not null references public.vs_profiles(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists vs_mail_owner_idx on public.vs_mail_accounts(assigned_to,email);
alter table public.vs_mail_accounts enable row level security;
revoke all on public.vs_mail_accounts from public,anon,authenticated,service_role;

-- These functions can only be called by the server's service_role. The actor is
-- derived from a verified Auth session by the API, never accepted from the browser.
create or replace function public.vs_mail_actor(p_actor uuid)
returns public.vs_profiles language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles;
begin
 select * into p from public.vs_profiles where id=p_actor and active;
 if not found then raise exception 'FORBIDDEN' using errcode='42501';end if;
 return p;
end $$;
revoke all on function public.vs_mail_actor(uuid) from public,anon,authenticated,service_role;

create or replace function public.vs_mail_import(p_actor uuid,p_rows jsonb,p_replace boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_mail_actor(p_actor);
 r jsonb; out_rows jsonb:='[]'; v_email text; v_cipher text; v_assignee text;
 v_owner uuid; v_count integer; v_status text; v_found uuid;
begin
 if p.role<>'leader' then raise exception 'FORBIDDEN' using errcode='42501';end if;
 if coalesce(jsonb_typeof(p_rows),'')<>'array' then raise exception 'INVALID_BATCH' using errcode='22023';end if;
 if jsonb_array_length(p_rows) not between 1 and 100 then raise exception 'INVALID_BATCH' using errcode='22023';end if;
 for r in select value from jsonb_array_elements(p_rows) loop
  v_email:=lower(btrim(coalesce(r->>'email','')));v_cipher:=coalesce(r->>'password_cipher','');v_assignee:=btrim(coalesce(r->>'assignee',''));
  v_owner:=null;v_count:=0;v_status:='invalid';
  if length(v_email) between 3 and 254 and v_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and length(v_cipher) between 40 and 3000 and v_cipher like 'v1.%'
    and length(v_assignee) between 2 and 254 then
   -- Unique login code has priority; '@name' explicitly selects a Threads name.
   select id into v_owner from public.vs_profiles where code=upper(v_assignee) and role='member' and active;
   if v_owner is null then
    select count(*) into v_count from public.vs_profiles
    where role='member' and active and lower(ltrim(btrim(threads),'@'))=lower(ltrim(v_assignee,'@'));
    if v_count=1 then
     select id into v_owner from public.vs_profiles where role='member' and active
      and lower(ltrim(btrim(threads),'@'))=lower(ltrim(v_assignee,'@'));
    end if;
   end if;
   if v_owner is null then v_status:=case when v_count>1 then 'ambiguous_member' else 'unknown_member' end;
   else
    insert into public.vs_mail_accounts(email,password_cipher,assigned_to,created_by,updated_by)
    values(v_email,v_cipher,v_owner,p.id,p.id) on conflict(email) do nothing returning id into v_found;
    if found then v_status:='inserted';
    elsif p_replace is true then
     update public.vs_mail_accounts set password_cipher=v_cipher,assigned_to=v_owner,updated_by=p.id,updated_at=now() where email=v_email;
     if found then v_status:='updated';else v_status:='conflict';end if;
    else v_status:='existing';end if;
   end if;
  end if;
  out_rows:=out_rows||jsonb_build_array(jsonb_build_object('line',left(coalesce(r->>'line',''),20),'email',left(v_email,254),'status',v_status));
 end loop;
 return out_rows;
end $$;

create or replace function public.vs_mail_list(p_actor uuid,p_offset integer default 0,p_query text default '')
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_mail_actor(p_actor); q text:=lower(left(btrim(coalesce(p_query,'')),254));
begin
 return (with matched as (
  select a.id,a.email,a.updated_at,m.threads as assignee,m.code as assignee_code
  from public.vs_mail_accounts a join public.vs_profiles m on m.id=a.assigned_to
  where (p.role='leader' or a.assigned_to=p.id)
    and (q='' or strpos(lower(a.email),q)>0 or (p.role='leader' and (strpos(lower(m.threads),q)>0 or strpos(lower(m.code),q)>0)))
 ), page as (
  select * from matched order by email,id limit 100 offset greatest(0,least(coalesce(p_offset,0),1000000))
 )
 select jsonb_build_object('total',(select count(*) from matched),
 'rows',coalesce((select jsonb_agg(to_jsonb(page) order by email,id) from page),'[]'::jsonb)));
end $$;

create or replace function public.vs_mail_secret(p_actor uuid,p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_mail_actor(p_actor);r public.vs_mail_accounts;
begin
 select * into r from public.vs_mail_accounts where id=p_id and (p.role='leader' or assigned_to=p.id);
 if not found then raise exception 'FORBIDDEN' using errcode='42501';end if;
 return jsonb_build_object('email',r.email,'password_cipher',r.password_cipher);
end $$;

revoke all on function public.vs_mail_import(uuid,jsonb,boolean),public.vs_mail_list(uuid,integer,text),public.vs_mail_secret(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.vs_mail_import(uuid,jsonb,boolean),public.vs_mail_list(uuid,integer,text),public.vs_mail_secret(uuid,uuid) to service_role;

-- V2.2 proof rules; preserve historical votes, apply to new submissions and pending reviews.
-- Keep previously credited 5-vote proofs; all new accepted proofs earn 10.
alter table public.vs_votes drop constraint if exists vs_votes_credited_votes_check;
alter table public.vs_votes alter column credited_votes set default 10;
alter table public.vs_votes add constraint vs_votes_credited_votes_check check(credited_votes in (5,10));
create or replace function public.vs_submit(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();
 r jsonb; out_rows jsonb:='[]'::jsonb; v_code text; v_artist text; v_count bigint;
 v_total bigint; v_time text; v_conf numeric; v_success boolean; v_existing uuid; v_status text;
 v_reason text; v_request uuid; v_review public.vs_reviews; v_saved text; v_review_id uuid;v_image_ready boolean;
begin
 if coalesce(jsonb_typeof(p_rows),'')<>'array' then raise exception 'INVALID_BATCH'; end if;
 if jsonb_array_length(p_rows) not between 1 and 100 then raise exception 'INVALID_BATCH';end if;
 for r in select value from jsonb_array_elements(p_rows) with ordinality as x(value,n)
 order by btrim(regexp_replace(btrim(coalesce(value->>'order_id','')),'^#[[:space:]]*','')) collate "C",n loop
  v_review_id:=null;v_image_ready:=false;v_saved:=null;v_reason:=null;v_status:='invalid';
  if coalesce(r->>'request_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
   out_rows:=out_rows||jsonb_build_array(jsonb_build_object('client_id',left(coalesce(r->>'client_id',''),64),'status','invalid'));continue;
  end if;
  v_request:=(r->>'request_id')::uuid;
  -- Serialize retries for the same member's same proof, even across requests.
  perform pg_advisory_xact_lock(hashtextextended(p.id::text||v_request::text,0));
  select order_id into v_saved from public.vs_votes where member_id=p.id and request_id=v_request;
  if found then
   out_rows:=out_rows||jsonb_build_array(jsonb_build_object('client_id',left(coalesce(r->>'client_id',''),64),'order_id',v_saved,'status','saved'));continue;
  end if;
  select * into v_review from public.vs_reviews where member_id=p.id and request_id=v_request;
  if found then
   out_rows:=out_rows||jsonb_build_array(jsonb_build_object('client_id',left(coalesce(r->>'client_id',''),64),'order_id',v_review.order_id,'status',case when v_review.status='pending' then 'review' else v_review.status end,'review_id',v_review.id,'reason',v_review.reason,'image_ready',v_review.image_ready));continue;
  end if;
  v_code:=btrim(regexp_replace(btrim(coalesce(r->>'order_id','')),'^#[[:space:]]*',''));
  v_artist:=btrim(coalesce(r->>'artist',''));v_count:=null;v_total:=null;v_conf:=null;
  v_time:=nullif(btrim(coalesce(r->>'voted_at','')),'');v_success:=coalesce(r->>'payment_success','false')='true';
  if coalesce(r->>'vote_count','') ~ '^[0-9]{1,10}$' then v_count:=(r->>'vote_count')::bigint;end if;
  if coalesce(r->>'total_after_vote','') ~ '^[0-9]{1,12}$' then v_total:=(r->>'total_after_vote')::bigint;end if;
  if coalesce(r->>'confidence','') ~ '^[0-9]{1,3}(\.[0-9]{1,6})?$' then v_conf:=(r->>'confidence')::numeric;if v_conf>100 then v_conf:=null;end if;end if;
  if v_code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{4,79}$' then
   select member_id into v_existing from public.vs_votes where order_id=v_code;
   if found then v_reason:='duplicate';end if;
  end if;
  if v_reason is null then
   if v_success and v_code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{4,79}$'
     and upper(v_artist)='CONGB' and v_count=10
     and v_total between 0 and 100000000000
     and (v_time is null or char_length(v_time)<=100) then
    insert into public.vs_votes(order_id,member_id,request_id,artist,vote_count,total_after_vote,voted_at,confidence,payment_success)
    values(v_code,p.id,v_request,'CONGB',v_count,v_total,v_time,v_conf,v_success)
    on conflict(order_id) do nothing;
    if found then v_status:='saved';
    else v_reason:='duplicate';end if;
   else v_reason:='ocr_error';end if;
  end if;
  if v_reason is not null then
   insert into public.vs_reviews(request_id,member_id,reason,order_id,artist,vote_count,total_after_vote,voted_at,confidence,payment_success)
   values(v_request,p.id,v_reason,left(nullif(v_code,''),200),left(nullif(v_artist,''),200),v_count,v_total,left(v_time,100),v_conf,v_success)
   returning id into v_review_id;
   v_status:='review';
   if v_reason='duplicate' then
    insert into public.vs_duplicate_attempts(order_id,attempted_by) values(v_code,p.id)
    on conflict(order_id,attempted_by) do update set last_attempt_at=now(),attempts=least(public.vs_duplicate_attempts.attempts+1,1000000000);
   end if;
  end if;
  out_rows:=out_rows||jsonb_build_array(jsonb_build_object('client_id',left(coalesce(r->>'client_id',''),64),'order_id',v_code,'status',v_status,'review_id',v_review_id,'reason',v_reason,'image_ready',v_image_ready));
 end loop;
 return out_rows;
end $$;

create or replace function public.vs_review_decide(p_id uuid,p_decision text,p_order text,p_artist text,p_count bigint,p_total bigint,p_voted_at text,p_note text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();r public.vs_reviews;
 v_code text:=btrim(regexp_replace(btrim(coalesce(p_order,'')),'^#[[:space:]]*',''));
begin
 if p.role<>'leader' then raise exception 'FORBIDDEN' using errcode='42501';end if;
 select * into r from public.vs_reviews where id=p_id for update;
 if not found or r.status<>'pending' then raise exception 'REVIEW_UNAVAILABLE' using errcode='22023';end if;
 if p_decision='approve' then
  if not r.image_ready then raise exception 'IMAGE_REQUIRED' using errcode='22023';end if;
  if v_code !~ '^[A-Za-z0-9][A-Za-z0-9_-]{4,79}$' or upper(btrim(coalesce(p_artist,'')))<>'CONGB'
   or p_count is distinct from 10
   or p_total is null or p_total not between 0 and 100000000000
   or char_length(coalesce(p_voted_at,''))>100 then raise exception 'INVALID_REVIEW' using errcode='22023';end if;
  insert into public.vs_votes(order_id,member_id,request_id,artist,vote_count,total_after_vote,voted_at,confidence,payment_success)
  values(v_code,r.member_id,r.request_id,'CONGB',p_count,p_total,nullif(btrim(p_voted_at),''),r.confidence,r.payment_success)
  on conflict(order_id) do nothing;
  if not found then raise exception 'ORDER_ALREADY_EXISTS' using errcode='23505';end if;
  update public.vs_reviews set status='approved',reviewed_at=now(),reviewed_by=p.id,approved_order_id=v_code,note=left(nullif(btrim(p_note),''),500) where id=p_id;
 elsif p_decision='reject' then
  update public.vs_reviews set status='rejected',reviewed_at=now(),reviewed_by=p.id,note=left(nullif(btrim(p_note),''),500) where id=p_id;
 else raise exception 'INVALID_DECISION' using errcode='22023';end if;
 return jsonb_build_object('status',case when p_decision='approve' then 'approved' else 'rejected' end,'credited_votes',case when p_decision='approve' then 10 else 0 end);
end $$;
revoke all on function public.vs_submit(jsonb),public.vs_review_decide(uuid,text,text,text,bigint,bigint,text,text) from public,anon,authenticated;
grant execute on function public.vs_submit(jsonb),public.vs_review_decide(uuid,text,text,text,bigint,bigint,text,text) to authenticated;

-- V2.2: daily completion, errors and proof reconciliation (Vietnam time).
create table if not exists public.vs_mail_daily (
 account_id uuid not null references public.vs_mail_accounts(id) on delete restrict,
 work_date date not null,
 member_id uuid not null references public.vs_profiles(id) on delete restrict,
 status text not null check(status in ('done','error')),
 error_reason text check(error_reason in ('disabled','wrong_password','other')),
 error_note text check(length(error_note)<=500),
 error_at timestamptz,
 updated_at timestamptz not null default now(),
 primary key(account_id,work_date)
);
create index if not exists vs_mail_daily_member_date_idx on public.vs_mail_daily(member_id,work_date,status);
alter table public.vs_mail_daily enable row level security;
revoke all on public.vs_mail_daily from public,anon,authenticated,service_role;

create or replace function public.vs_mail_mark(p_actor uuid,p_id uuid,p_status text,p_reason text default null,p_note text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_mail_actor(p_actor);a public.vs_mail_accounts;d public.vs_mail_daily;
 day_vn date:=(now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
 if p.role<>'member' then raise exception 'FORBIDDEN' using errcode='42501';end if;
 select * into a from public.vs_mail_accounts where id=p_id and assigned_to=p.id for update;
 if not found then raise exception 'FORBIDDEN' using errcode='42501';end if;
 if p_status not in ('done','error') or p_status is null or (p_status='error' and (p_reason is null or p_reason not in ('disabled','wrong_password','other'))) then
  raise exception 'INVALID_STATUS' using errcode='22023';
 end if;
 select * into d from public.vs_mail_daily where account_id=p_id and work_date=day_vn for update;
 if found and (d.status='done' or d.member_id<>p.id) then
  return jsonb_build_object('status',d.status,'date',day_vn);
 end if;
 insert into public.vs_mail_daily(account_id,work_date,member_id,status,error_reason,error_note,error_at)
 values(p_id,day_vn,p.id,p_status,case when p_status='error' then p_reason end,
 case when p_status='error' then left(nullif(btrim(coalesce(p_note,'')),''),500) end,
 case when p_status='error' then now() end)
 on conflict(account_id,work_date) do update set status=excluded.status,
 error_reason=coalesce(excluded.error_reason,public.vs_mail_daily.error_reason),
 error_note=case when excluded.status='error' then excluded.error_note else public.vs_mail_daily.error_note end,
 error_at=coalesce(excluded.error_at,public.vs_mail_daily.error_at),updated_at=now();
 return jsonb_build_object('status',p_status,'date',day_vn);
end $$;

create or replace function public.vs_mail_list(p_actor uuid,p_offset integer default 0,p_query text default '')
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_mail_actor(p_actor); q text:=lower(left(btrim(coalesce(p_query,'')),254));
 day_vn date:=(now() at time zone 'Asia/Ho_Chi_Minh')::date;
begin
 return (with matched as (
  select a.id,a.email,a.updated_at,m.threads as assignee,m.code as assignee_code,
    coalesce(d.status,'ready') as daily_status,
    case when p.role='leader' or d.member_id=p.id then d.error_reason end as error_reason,
    case when p.role='leader' or d.member_id=p.id then d.error_note end as error_note
  from public.vs_mail_accounts a join public.vs_profiles m on m.id=a.assigned_to
  left join public.vs_mail_daily d on d.account_id=a.id and d.work_date=day_vn
  where (p.role='leader' or a.assigned_to=p.id)
    and (q='' or strpos(lower(a.email),q)>0 or (p.role='leader' and (strpos(lower(m.threads),q)>0 or strpos(lower(m.code),q)>0)))
 ), page as (
  select * from matched order by case daily_status when 'ready' then 0 when 'error' then 1 else 2 end,email,id limit 100 offset greatest(0,least(coalesce(p_offset,0),1000000))
 ) select jsonb_build_object('date',day_vn,'total',(select count(*) from matched),
 'rows',coalesce((select jsonb_agg(to_jsonb(page) order by case daily_status when 'ready' then 0 when 'error' then 1 else 2 end,email,id) from page),'[]'::jsonb)));
end $$;

-- Daily proof is attributed to the original submission date, including proofs approved later.
create or replace function public.vs_mail_daily_summary(p_actor uuid,p_day date default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_mail_actor(p_actor);
 day_vn date:=coalesce(p_day,(now() at time zone 'Asia/Ho_Chi_Minh')::date);
begin
 return (with mail as (
  select member_id,count(*) filter(where status='done') as done,count(*) filter(where status='error') as errors
  from public.vs_mail_daily where work_date=day_vn group by member_id
 ), proofs as (
  select v.member_id,count(*) as proofs,sum(v.credited_votes) as points
  from public.vs_votes v left join public.vs_reviews r on r.member_id=v.member_id and r.request_id=v.request_id
  where (coalesce(r.created_at,v.submitted_at) at time zone 'Asia/Ho_Chi_Minh')::date=day_vn group by v.member_id
 ), pending as (
  select member_id,count(*) as pending from public.vs_reviews
  where status='pending' and (created_at at time zone 'Asia/Ho_Chi_Minh')::date=day_vn group by member_id
 ), stats as (
  select m.threads,m.code,coalesce(mail.done,0) as done,coalesce(mail.errors,0) as errors,
    coalesce(mail.done,0)*5 as expected,coalesce(proofs.proofs,0) as proofs,coalesce(proofs.points,0) as points,
    coalesce(pending.pending,0) as pending
  from public.vs_profiles m left join mail on mail.member_id=m.id
  left join proofs on proofs.member_id=m.id left join pending on pending.member_id=m.id
  where (p.role='leader' and m.role='member' and m.active) or (p.role='member' and m.id=p.id)
 ) select jsonb_build_object('date',day_vn,'rows',coalesce((select jsonb_agg(to_jsonb(stats) order by threads,code) from stats),'[]'::jsonb)));
end $$;

create or replace function public.vs_mail_errors(p_actor uuid,p_day date default null,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_mail_actor(p_actor);
 day_vn date:=coalesce(p_day,(now() at time zone 'Asia/Ho_Chi_Minh')::date);
begin
 if p.role<>'leader' then raise exception 'FORBIDDEN' using errcode='42501';end if;
 return coalesce((select jsonb_agg(to_jsonb(t) order by error_at desc,email) from (
 select a.email,m.threads,m.code,d.error_reason,d.error_note,d.error_at,d.status
 from public.vs_mail_daily d join public.vs_mail_accounts a on a.id=d.account_id join public.vs_profiles m on m.id=d.member_id
 where d.work_date=day_vn and d.error_at is not null
 order by d.error_at desc,a.email limit 100 offset greatest(0,least(coalesce(p_offset,0),1000000))
 ) t),'[]'::jsonb);
end $$;
revoke all on function public.vs_mail_mark(uuid,uuid,text,text,text),public.vs_mail_daily_summary(uuid,date),public.vs_mail_errors(uuid,date,integer) from public,anon,authenticated,service_role;
grant execute on function public.vs_mail_mark(uuid,uuid,text,text,text),public.vs_mail_daily_summary(uuid,date),public.vs_mail_errors(uuid,date,integer) to service_role;

commit;
