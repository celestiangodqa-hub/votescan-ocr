-- V2.2: daily completion, errors and proof reconciliation (Vietnam time).
begin;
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
