-- CONGB V2.2: private account vault, upgrade of existing V2.1.
-- No data from existing proof/registration tables is deleted or overwritten.
begin;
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
commit;
