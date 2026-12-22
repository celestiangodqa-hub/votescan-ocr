-- Upgrade ONLY an existing CONGB/VoteScan v2 database. Preserves existing accounts, votes, proofs and codes.
begin;
alter table public.vs_invites drop constraint if exists vs_invites_code_check;
alter table public.vs_invites add constraint vs_invites_code_check
 check (code ~ '^([A-F0-9]{16}|[A-HJ-NP-Z2-9]{6})$');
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

create or replace function public.vs_me()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.vs_profiles:=public.vs_current_profile();
begin
 return jsonb_build_object('id',p.id,'code',p.code,'role',p.role,'threads',p.threads,'email',p.email,'zalo',p.zalo);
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

revoke all on function public.vs_me(),public.vs_leader_summary() from public,anon,authenticated;
grant execute on function public.vs_me(),public.vs_leader_summary() to authenticated;
commit;
