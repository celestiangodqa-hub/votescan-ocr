-- V2.2 proof rules; preserve historical votes, apply to new submissions and pending reviews.
begin;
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
commit;
