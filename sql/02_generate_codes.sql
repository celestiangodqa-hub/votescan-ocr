-- Execute each line ONLY when you want to generate new codes.
-- Both role and number can be changed. Do not share leader codes with members.
select * from public.vs_generate_codes('leader',1);
select * from public.vs_generate_codes('member',100);

-- List codes and whether activated:
select code,role,created_at,activated_at from public.vs_invites order by created_at desc,code;
-- To deactivate a member: replace UUID with their profile ID (no vote deletion).
-- update public.vs_profiles set active=false where id='YOUR_MEMBER_UUID';
