-- CONGB v2.1: run on a NEW dedicated Supabase project.
-- Native Supabase Auth stores passwords; all application RPCs require a verified JWT.
begin;
create table if not exists public.vs_invites (
 code text collate "C" primary key,
 role text not null check(role in ('leader','member')),
 created_at timestamptz not null default now(),
 activated_at timestamptz,
 claimed_by uuid references auth.users(id) on delete set null
);
alter table public.vs_invites drop constraint if exists vs_invites_code_check;
alter table public.vs_invites add constraint vs_invites_code_check
 check (code ~ '^([A-F0-9]{16}|[A-HJ-NP-Z2-9]{6})$');
create table if not exists public.vs_profiles (
 id uuid primary key references auth.users(id) on delete cascade,
 code text collate "C" unique not null references public.vs_invites(code),
 role text not null check(role in ('leader','member')),
 threads text not null check(char_length(threads) between 2 and 100),
 email text not null check(char_length(email) between 3 and 254),
 zalo text not null check(zalo ~ '^[+]?[0-9]{8,15}$'),
 active boolean not null default true,
 created_at timestamptz not null default now()
);
create table if not exists public.vs_votes (
 order_id text collate "C" primary key check(order_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{4,79}$'),
 member_id uuid not null references public.vs_profiles(id) on delete restrict,
 request_id uuid not null,
 credited_votes integer not null default 10 check(credited_votes in (5,10)),
 artist text not null check(char_length(artist) between 1 and 200),
 vote_count bigint check(vote_count between 1 and 1000000000),
 total_after_vote bigint check(total_after_vote between 0 and 100000000000),
 voted_at text check(char_length(voted_at) <= 100),
 confidence numeric check(confidence between 0 and 100),
 payment_success boolean not null default false,
 submitted_at timestamptz not null default now(),
 unique(member_id,request_id)
);
create index if not exists vs_votes_member_idx on public.vs_votes(member_id, submitted_at desc);
create index if not exists vs_votes_submitted_idx on public.vs_votes(submitted_at desc,order_id);
create table if not exists public.vs_duplicate_attempts (
 order_id text collate "C" references public.vs_votes(order_id) on delete cascade,
 attempted_by uuid references public.vs_profiles(id) on delete restrict,
 first_attempt_at timestamptz not null default now(),
 last_attempt_at timestamptz not null default now(),
 attempts integer not null default 1,
 primary key(order_id,attempted_by)
);
create table if not exists public.vs_reviews (
 id uuid primary key default gen_random_uuid(),
 request_id uuid not null,
 member_id uuid not null references public.vs_profiles(id) on delete restrict,
 reason text not null check(reason in ('duplicate','ocr_error')),
 order_id text,
 artist text,
 vote_count bigint,
 total_after_vote bigint,
 voted_at text,
 confidence numeric,
 payment_success boolean not null default false,
 image_ready boolean not null default false,
 status text not null default 'pending' check(status in ('pending','approved','rejected')),
 created_at timestamptz not null default now(),
 reviewed_at timestamptz,
 reviewed_by uuid references public.vs_profiles(id) on delete restrict,
 approved_order_id text references public.vs_votes(order_id),
 note text,
 unique(member_id,request_id)
);
create index if not exists vs_reviews_status_idx on public.vs_reviews(status,created_at desc);
alter table public.vs_reviews enable row level security;
revoke all on public.vs_reviews from public,anon,authenticated;
grant select,update(image_ready) on public.vs_reviews to service_role;
-- Storage setup: private bucket, original proofs only for exceptions.
-- No SELECT/INSERT policies for anon/authenticated; server issues scoped signed URLs.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('votescan-reviews','votescan-reviews',false,26214400,array['image/png','image/jpeg','image/webp','image/gif','image/bmp','image/tiff','image/heic','image/heif'])
on conflict(id) do nothing;
alter table public.vs_invites enable row level security;
alter table public.vs_profiles enable row level security;
alter table public.vs_votes enable row level security;
alter table public.vs_duplicate_attempts enable row level security;
revoke all on public.vs_invites,public.vs_profiles,public.vs_votes,public.vs_duplicate_attempts from public, anon, authenticated;
grant select on public.vs_invites,public.vs_profiles to service_role;
-- Automatic member registration and legacy/leader invite activation.
-- Only service-role Auth Admin can set raw_app_meta_data; public metadata cannot select a role.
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

-- SQL Editor only: generate leader invites; old member invites remain valid.
create or replace function public.vs_generate_codes(p_role text,p_count integer)
returns table(login_code text,assigned_role text)
language plpgsql security definer set search_path = '' as $$
declare v_code text; v_n integer:=0;
begin
 if p_role is distinct from 'leader' or p_count is null or p_count not between 1 and 10000 then
  raise exception 'INVALID_PARAMETERS';
 end if;
 while v_n<p_count loop
  v_code:=upper(substr(replace(gen_random_uuid()::text,'-',''),1,16));
  insert into public.vs_invites(code,role) values(v_code,p_role) on conflict do nothing;
  if found then
   login_code:=v_code;assigned_role:=p_role;v_n:=v_n+1;return next;
  end if;
 end loop;
end $$;
revoke all on function public.vs_generate_codes(text,integer) from public,anon,authenticated,service_role;

-- Basic shared registration rate limit. Store HMAC hashes only, expire old counters.
create table if not exists public.vs_signup_limits (
 key_hash text primary key check(key_hash ~ '^[a-f0-9]{64}$'),
 window_start timestamptz not null,
 attempts integer not null check(attempts>0)
);
alter table public.vs_signup_limits enable row level security;
revoke all on public.vs_signup_limits from public,anon,authenticated,service_role;
create or replace function public.vs_signup_attempt(p_key text)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_now timestamptz:=now(); v_count integer;
begin
 if p_key is null or p_key !~ '^[a-f0-9]{64}$' then raise exception 'INVALID_KEY'; end if;
 delete from public.vs_signup_limits where window_start<v_now-interval '2 hours';
 insert into public.vs_signup_limits as l(key_hash,window_start,attempts) values(p_key,v_now,1)
 on conflict(key_hash) do update set
 attempts=case when l.window_start<=v_now-interval '1 hour' then 1 else l.attempts+1 end,
 window_start=case when l.window_start<=v_now-interval '1 hour' then v_now else l.window_start end
 returning attempts into v_count;
 return v_count<=20;
end $$;
revoke all on function public.vs_signup_attempt(text) from public,anon,authenticated,service_role;
grant execute on function public.vs_signup_attempt(text) to service_role;

create or replace function public.vs_current_profile()
returns public.vs_profiles language plpgsql stable security definer set search_path = '' as $$
declare p public.vs_profiles;
begin
 select * into p from public.vs_profiles where id=auth.uid() and active;
 if not found then raise exception 'AUTH_REQUIRED' using errcode='42501';end if;
 return p;
end $$;
revoke all on function public.vs_current_profile() from public,anon,authenticated;
create or replace function public.vs_me()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();
begin
 return jsonb_build_object('id',p.id,'code',p.code,'role',p.role,'threads',p.threads,'email',p.email,'zalo',p.zalo);
end $$;

-- Atomic unique order code: no race when two members submit simultaneously.
-- Returns one status per supplied row. Does not trust member_id from frontend.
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

create or replace function public.vs_history(p_all boolean default false,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();
begin
 if coalesce(p_all,false) and p.role<>'leader' then raise exception 'FORBIDDEN' using errcode='42501';end if;
 return coalesce((select jsonb_agg(to_jsonb(t) order by t.submitted_at desc,t.order_id) from (
 select v.order_id,v.artist,v.vote_count,v.credited_votes,v.total_after_vote,v.voted_at,v.payment_success,v.confidence,v.submitted_at,m.threads
 from public.vs_votes v join public.vs_profiles m on m.id=v.member_id
 where coalesce(p_all,false) or v.member_id=p.id
 order by v.submitted_at desc,v.order_id limit 100 offset greatest(0,least(coalesce(p_offset,0),1000000))
 ) t),'[]'::jsonb);
end $$;

create or replace function public.vs_my_summary()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();
begin
 return (select jsonb_build_object('orders',count(*),'points',coalesce(sum(credited_votes),0))
 from public.vs_votes where member_id=p.id);
end $$;

create or replace function public.vs_leader_summary()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();
begin
 if p.role<>'leader' then raise exception 'FORBIDDEN' using errcode='42501';end if;
 return coalesce((select jsonb_agg(to_jsonb(t) order by t.points desc,t.threads) from (
 select m.id,m.code,m.threads,m.role,m.email,m.zalo,m.active,
 coalesce(v.orders,0) as orders,coalesce(v.points,0) as points,coalesce(d.duplicates,0) as duplicate_orders
 from public.vs_profiles m
 left join (select member_id,count(*) as orders,sum(credited_votes) as points from public.vs_votes group by member_id) v on v.member_id=m.id
 left join (select attempted_by,count(*) as duplicates from public.vs_duplicate_attempts group by attempted_by) d on d.attempted_by=m.id
 ) t),'[]'::jsonb);
end $$;

create or replace function public.vs_duplicate_history(p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();
begin
 if p.role<>'leader' then raise exception 'FORBIDDEN' using errcode='42501';end if;
 return coalesce((select jsonb_agg(to_jsonb(t) order by t.last_attempt_at desc,t.order_id,t.attempted_by) from (
 select d.order_id,d.attempted_by,a.threads as attempted_threads,o.threads as original_threads,
 d.attempts,d.first_attempt_at,d.last_attempt_at
 from public.vs_duplicate_attempts d join public.vs_votes v on v.order_id=d.order_id
 join public.vs_profiles a on a.id=d.attempted_by join public.vs_profiles o on o.id=v.member_id
 order by d.last_attempt_at desc,d.order_id,d.attempted_by limit 100 offset greatest(0,least(coalesce(p_offset,0),1000000))
 ) t),'[]'::jsonb);
end $$;

create or replace function public.vs_review_upload_access(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();r public.vs_reviews;
begin
 select * into r from public.vs_reviews where id=p_id and member_id=p.id and status='pending';
 if not found then raise exception 'FORBIDDEN' using errcode='42501';end if;
 return jsonb_build_object('id',r.id,'image_ready',r.image_ready);
end $$;
create or replace function public.vs_review_read_access(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();r public.vs_reviews;
begin
 if p.role<>'leader' then raise exception 'FORBIDDEN' using errcode='42501';end if;
 select * into r from public.vs_reviews where id=p_id;
 if not found then raise exception 'NOT_FOUND';end if;
 return jsonb_build_object('id',r.id,'image_ready',r.image_ready);
end $$;
create or replace function public.vs_reviews_list(p_all boolean default false,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();
begin
 if coalesce(p_all,false) and p.role<>'leader' then raise exception 'FORBIDDEN' using errcode='42501';end if;
 return coalesce((select jsonb_agg(to_jsonb(t) order by (t.status='pending') desc,t.created_at desc,t.id) from (
 select r.id,r.reason,r.order_id,r.artist,r.vote_count,r.total_after_vote,r.voted_at,r.confidence,r.payment_success,r.image_ready,r.status,r.created_at,r.reviewed_at,r.approved_order_id,r.note,m.threads,
 (case when p.role='leader' then o.threads else null end) original_threads
 from public.vs_reviews r join public.vs_profiles m on m.id=r.member_id
 left join public.vs_votes v on v.order_id=r.order_id left join public.vs_profiles o on o.id=v.member_id
 where coalesce(p_all,false) or r.member_id=p.id
 order by (r.status='pending') desc,r.created_at desc,r.id limit 100 offset greatest(0,least(coalesce(p_offset,0),1000000))
 ) t),'[]'::jsonb);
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
create or replace function public.vs_leaderboard()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();
begin
 return coalesce((select jsonb_agg(to_jsonb(t) order by t.ranking,t.threads) from (
 select dense_rank() over(order by coalesce(sum(v.credited_votes),0) desc) as ranking,m.threads,count(v.order_id) as orders,coalesce(sum(v.credited_votes),0) as votes
 from public.vs_profiles m left join public.vs_votes v on v.member_id=m.id
 where m.role='member' and m.active group by m.id,m.threads
 ) t),'[]'::jsonb);
end $$;
revoke all on function public.vs_review_upload_access(uuid),public.vs_review_read_access(uuid),public.vs_reviews_list(boolean,integer),public.vs_review_decide(uuid,text,text,text,bigint,bigint,text,text),public.vs_leaderboard() from public,anon,authenticated;
grant execute on function public.vs_review_upload_access(uuid),public.vs_review_read_access(uuid),public.vs_reviews_list(boolean,integer),public.vs_review_decide(uuid,text,text,text,bigint,bigint,text,text),public.vs_leaderboard() to authenticated;
revoke all on function public.vs_me(),public.vs_submit(jsonb),public.vs_history(boolean,integer),public.vs_my_summary(),public.vs_leader_summary(),public.vs_duplicate_history(integer) from public,anon,authenticated;
grant execute on function public.vs_me(),public.vs_submit(jsonb),public.vs_history(boolean,integer),public.vs_my_summary(),public.vs_leader_summary(),public.vs_duplicate_history(integer) to authenticated;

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


create or replace function public.vs_check_orders(p_codes text[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();
begin
 if p_codes is null or cardinality(p_codes) not between 1 and 100 then
  raise exception 'INVALID_BATCH' using errcode='22023';
 end if;
 if exists(select 1 from unnest(p_codes) c where c is null or c !~ '^[A-Za-z0-9][A-Za-z0-9_-]{4,79}$') then
  raise exception 'INVALID_ORDER_CODE' using errcode='22023';
 end if;
 -- Use the same case-sensitive primary key as vs_submit; expose only exact matches
 -- from the requested set, never owner identities or the whole repository.
 return coalesce((select jsonb_agg(v.order_id order by v.order_id)
  from public.vs_votes v where v.order_id=any(p_codes)),'[]'::jsonb);
end $$;
revoke all on function public.vs_check_orders(text[]) from public,anon,authenticated,service_role;
grant execute on function public.vs_check_orders(text[]) to authenticated;

commit;
