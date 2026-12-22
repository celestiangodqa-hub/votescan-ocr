-- CONGB V2.1: fix Auth registration on hosted Supabase.
-- Safe to run again. Preserves existing profiles, codes, votes and proof history.
-- Supabase Auth writes custom app_metadata after the initial INSERT.
begin;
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

commit;
