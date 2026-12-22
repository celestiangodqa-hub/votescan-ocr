-- Leader invites only. Members self-register and get six characters automatically.
select * from public.vs_generate_codes('leader',1);

-- List codes and whether activated:
select code,role,created_at,activated_at from public.vs_invites order by created_at desc,code;
-- To deactivate a member: replace UUID with their profile ID (no vote deletion).
-- update public.vs_profiles set active=false where id='YOUR_MEMBER_UUID';
