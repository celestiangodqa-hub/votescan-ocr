-- CONGB V2.3: read-only duplicate lookup across every Member, all dates.
-- Existing V2.2 projects: run once; safe to rerun. No historical data changes.
begin;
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
