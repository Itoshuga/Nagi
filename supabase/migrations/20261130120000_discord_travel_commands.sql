-- Discord interactions are verified by the bot, not an end-user JWT. This narrow
-- service-only bridge attests just the current membership, then reuses the web
-- planner's authorization, transaction, versions and mutation receipts.
create table private.bot_trip_reminders (
  trip_id uuid primary key references public.trips(id) on delete cascade,
  application_id text not null,
  channel_id text not null check(channel_id ~ '^[0-9]{17,20}$'),
  created_by uuid not null references public.profiles(id) on delete cascade,
  local_time time not null default '09:00',
  enabled boolean not null default true,
  updated_at timestamptz not null default now()
);
create table private.bot_reminder_deliveries (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references private.bot_trip_reminders(trip_id) on delete cascade,
  local_date date not null,
  channel_id text not null,
  configuration_at timestamptz not null,
  token uuid not null default gen_random_uuid(),
  status text not null default 'sending' check(status in ('sending','sent','failed','cancelled','unknown')),
  message_id text,
  error_kind text check(length(error_kind)<=60),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique(trip_id,local_date)
);
create index bot_reminders_enabled_idx on private.bot_trip_reminders(application_id) where enabled;
revoke all on private.bot_trip_reminders, private.bot_reminder_deliveries from public,anon,authenticated,service_role;

create function private.bot_catalog_entry(p_entry uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',e.id,'title',e.title,'slug',e.slug,'summary',e.summary,
    'description',left(e.description,3000),'cover_image_url',e.cover_image_url,
    'location',concat_ws(' · ',n.name,c.name,p.name),'category',k.name,
    'photo',(select x.metadata from public.image_candidates candidate
      join public.image_galleries gallery on gallery.cache_key=candidate.gallery_key
      join public.external_images x on x.id=candidate.photo_id
      left join public.place_image_assignments assignment on assignment.entry_id=e.id
      where gallery.place_source='nagi' and gallery.place_kind='entry' and gallery.place_id=e.id::text
        and x.available and not candidate.is_excluded and candidate.availability_status<>'unavailable'
        and candidate.rights_status in ('auto_approved','open_license')
        and coalesce(assignment.mode,'auto')<>'fallback'
        and (assignment.mode is distinct from 'manual' or x.id=assignment.image_id)
      order by candidate.relevance desc,candidate.id limit 1),
    'fields',coalesce((select jsonb_agg(jsonb_build_object('label',f.label,'type',f.type,
      'value',e.custom_values->f.id::text) order by f.sort_order,f.id)
      from public.category_fields f where f.category_id=e.category_id and e.custom_values ? f.id::text),'[]'::jsonb))
  from public.entries e join public.cities c on c.id=e.city_id
    join public.countries p on p.id=e.country_id join public.categories k on k.id=e.category_id
    left join public.neighborhoods n on n.id=e.neighborhood_id
  where e.id=p_entry and private.visible_trip_entry(e.id)
$$;

create function private.bot_trip_snapshot(p_guild text,p_trip uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',t.id,'guild_id',t.guild_id,'title',t.title,'timezone',t.timezone,
    'status',t.status,'start_date',t.start_date,'end_date',t.end_date,'version',t.version,
    'can_edit',public.can_edit_guild_trip(t.id),'can_manage',public.is_trip_organizer(t.id),
    'days',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'date',d.date,'title',d.title,
      'day_number',d.day_number,'sort_order',d.sort_order) order by d.date nulls last,d.sort_order,d.day_number)
      from public.trip_days d where d.trip_id=t.id),'[]'::jsonb),
    'items',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'trip_day_id',i.trip_day_id,
      'start_time',i.start_time,'end_time',i.end_time,'estimated_duration_minutes',i.estimated_duration_minutes,
      'notes',i.notes,'sort_order',i.sort_order,
      'entry',case i.source when 'nagi' then private.bot_catalog_entry(i.entry_id)
        else jsonb_build_object('title',coalesce(i.custom_title,i.external_query,'Lieu à préciser'),
          'location',coalesce(i.custom_location,'')) end,
      'stops',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'duration_minutes',s.duration_minutes,
        'notes',s.notes,'sort_order',s.sort_order,'entry',case s.source when 'nagi'
          then private.bot_catalog_entry(s.entry_id) else jsonb_build_object(
            'title',coalesce(s.custom_title,s.external_query,'Lieu à préciser'),
            'location',coalesce(s.custom_location,'')) end) order by s.sort_order,s.id)
        from public.trip_item_stops s where s.trip_item_id=i.id),'[]'::jsonb)) order by i.sort_order,i.id)
      from public.trip_items i where i.trip_id=t.id),'[]'::jsonb))
  from public.trips t where t.id=p_trip and t.guild_id=p_guild and public.is_guild_member(p_guild)
$$;

create function private.bot_command_dispatch(p_application text,p_guild text,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; target uuid; trip public.trips; reminder private.bot_trip_reminders;
  page_offset integer:=greatest(0,least(coalesce((p_data->>'offset')::integer,0),10000));
  amount integer:=greatest(1,least(coalesce((p_data->>'limit')::integer,10),25));
  needle text:='%'||replace(replace(replace(left(coalesce(p_data->>'query',''),100),'\','\\'),'%','\%'),'_','\_')||'%';
  change jsonb; request jsonb;
begin
  if p_action='trips' then
    return jsonb_build_object('total',(select count(*) from public.trips where guild_id=p_guild and title ilike needle),
      'rows',coalesce((select jsonb_agg(row order by row->>'created_at' desc,row->>'id') from
        (select jsonb_build_object('id',t.id,'title',t.title,'status',t.status,'start_date',t.start_date,
          'end_date',t.end_date,'timezone',t.timezone,'created_at',t.created_at,
          'steps',(select count(*) from public.trip_items i where i.trip_id=t.id),
          'days',(select count(*) from public.trip_days d where d.trip_id=t.id)) as row
          from public.trips t where t.guild_id=p_guild and t.title ilike needle
          order by t.created_at desc,t.id limit amount offset page_offset) q),'[]'::jsonb));
  elsif p_action in ('places','random','cities','categories') then
    if p_action='cities' then
      return coalesce((select jsonb_agg(row) from (select jsonb_build_object('id',c.id,'name',c.name||' · '||p.name) as row
        from public.cities c join public.countries p on p.id=c.country_id and p.is_published
        where c.is_published and c.name ilike needle order by c.name,c.id limit 25) q),'[]'::jsonb);
    elsif p_action='categories' then
      return coalesce((select jsonb_agg(row) from (select jsonb_build_object('id',id,'name',name) as row
        from public.categories where is_enabled and name ilike needle order by position,name,id limit 25) q),'[]'::jsonb);
    end if;
    -- Publication of the entire geographic chain is checked even for the service role.
    return coalesce((select jsonb_agg(private.bot_catalog_entry(id)) from
      (select e.id from public.entries e where private.visible_trip_entry(e.id)
        and (e.search_key ilike needle or e.title ilike needle)
        and (nullif(p_data->>'city','') is null or e.city_id=(p_data->>'city')::uuid)
        and (nullif(p_data->>'category','') is null or e.category_id=(p_data->>'category')::uuid)
        order by case when p_action='random' then random() end,e.title,e.id
        limit case when p_action='random' then 1 else amount end) q),'[]'::jsonb);
  elsif p_action='place' then
    result:=private.bot_catalog_entry((p_data->>'id')::uuid);
    if result is null then raise exception 'bot_place_unavailable' using errcode='P0001'; end if;
    return result;
  end if;
  target:=(p_data->>'trip')::uuid;
  select * into trip from public.trips where id=target and guild_id=p_guild;
  if not found then raise exception 'bot_trip_unavailable' using errcode='42501'; end if;
  if p_action='plan' then return private.bot_trip_snapshot(p_guild,target);
  elsif p_action='add' then
    if not public.can_edit_guild_trip(target) then raise exception 'bot_edit_forbidden' using errcode='42501'; end if;
    -- The Discord interaction ID is converted to a stable UUID by the caller.
    change:=jsonb_build_object('operation','add_item','data',jsonb_build_object(
      'id',(p_data->>'request')::uuid,'entry',(p_data->>'entry')::uuid,
      'day',nullif(p_data->>'day','')::uuid,'repeat',true,'start_time',null,'duration',null));
    request:=jsonb_build_object('id',(p_data->>'request')::uuid,'base',0,
      'expected',jsonb_build_object('items','{}'::jsonb,'stops','{}'::jsonb,'days','{}'::jsonb),'change',change);
    perform public.mutate_trip_plan(p_guild,target,request);
    return jsonb_build_object('id',p_data->>'request');
  elsif p_action in ('reminder','reminder_delivery') then
    if not public.is_trip_organizer(target) then raise exception 'bot_manage_forbidden' using errcode='42501'; end if;
    if p_data->>'action'='on' then
      if nullif(p_data->>'time','') is null or (p_data->>'time') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
        raise exception 'bot_time_invalid' using errcode='22023'; end if;
      insert into private.bot_trip_reminders(trip_id,application_id,channel_id,created_by,local_time)
        values(target,p_application,p_data->>'channel',auth.uid(),(p_data->>'time')::time)
        on conflict(trip_id) do update set application_id=excluded.application_id,channel_id=excluded.channel_id,
          created_by=excluded.created_by,local_time=excluded.local_time,enabled=true,updated_at=clock_timestamp();
    elsif p_data->>'action'='off' then
      update private.bot_trip_reminders set enabled=false,updated_at=clock_timestamp() where trip_id=target;
    elsif coalesce(p_data->>'action','status')<>'status' then
      raise exception 'bot_action_invalid' using errcode='22023';
    end if;
    select * into reminder from private.bot_trip_reminders where trip_id=target and application_id=p_application;
    if p_action='reminder_delivery' then
      if not coalesce(reminder.enabled,false) or reminder.channel_id is distinct from p_data->>'channel'
        or reminder.updated_at is distinct from (p_data->>'configuration_at')::timestamptz then
        return null; end if;
      return private.bot_trip_snapshot(p_guild,target);
    end if;
    return jsonb_build_object('enabled',coalesce(reminder.enabled,false),'channel',reminder.channel_id,
      'time',reminder.local_time,'timezone',trip.timezone,
      'last',(select jsonb_build_object('date',local_date,'status',status,'error',error_kind)
        from private.bot_reminder_deliveries where trip_id=target order by local_date desc limit 1));
  end if;
  raise exception 'bot_action_invalid' using errcode='22023';
end $$;

create function public.bot_command(p_application text,p_guild text,p_discord text,p_permissions text,p_action text,p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid; result jsonb;
  old_sub text:=current_setting('request.jwt.claim.sub',true);
  old_role text:=current_setting('request.jwt.claim.role',true);
  old_claims text:=current_setting('request.jwt.claims',true);
begin
  if auth.role() is distinct from 'service_role' then raise exception 'bot_service_only' using errcode='42501'; end if;
  if p_permissions is null or p_permissions !~ '^[0-9]{1,30}$' or p_guild !~ '^[0-9]{17,20}$'
    or p_discord !~ '^[0-9]{17,20}$' or jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'bot_context_invalid' using errcode='22023'; end if;
  select id into actor from public.profiles where discord_id=p_discord;
  if actor is null then raise exception 'bot_profile_required' using errcode='42501'; end if;
  -- The signed Discord interaction is fresh evidence for this guild only.
  update public.discord_guilds set last_synced_at=now()
    where id=p_guild and application_id=p_application and bot_present;
  if not found then raise exception 'bot_guild_forbidden' using errcode='42501'; end if;
  insert into private.guild_memberships(user_id,guild_id,permissions,is_owner,expires_at)
    values(actor,p_guild,p_permissions,false,now()+interval '60 seconds') on conflict(user_id,guild_id)
    do update set permissions=excluded.permissions,is_owner=false,expires_at=excluded.expires_at;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
  result:=private.bot_command_dispatch(p_application,p_guild,p_action,p_data);
  perform set_config('request.jwt.claim.sub',coalesce(old_sub,''),true);
  perform set_config('request.jwt.claim.role',coalesce(old_role,''),true);
  perform set_config('request.jwt.claims',coalesce(old_claims,''),true);
  return result;
end $$;

-- The outbox is durable and single-claim per local day, including after a restart.
-- Uncertain sends are not replayed: Discord nonce deduplication is only temporary.
create function public.claim_bot_reminders(p_application text,p_guild text default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'bot_service_only' using errcode='42501'; end if;
  update private.bot_reminder_deliveries set status='unknown',finished_at=now(),error_kind='worker_interrupted'
    where status='sending' and created_at<now()-interval '5 minutes'
      and trip_id in(select trip_id from private.bot_trip_reminders where application_id=p_application);
  with due as (
    select r.*,t.guild_id,(now() at time zone t.timezone)::date as date,p.discord_id
    from private.bot_trip_reminders r join public.trips t on t.id=r.trip_id
      join public.discord_guilds g on g.id=t.guild_id
      join public.profiles p on p.id=r.created_by
    where r.enabled and r.application_id=p_application and g.application_id=p_application and g.bot_present
      and (p_guild is null or t.guild_id=p_guild) and t.status in ('planned','ongoing')
      and exists(select 1 from public.trip_days d where d.trip_id=t.id and d.date=(now() at time zone t.timezone)::date)
      and (now() at time zone t.timezone)>=((now() at time zone t.timezone)::date+r.local_time)
      and (now() at time zone t.timezone)<((now() at time zone t.timezone)::date+r.local_time+interval '2 hours')
      and not exists(select 1 from private.bot_reminder_deliveries d where d.trip_id=t.id and d.local_date=(now() at time zone t.timezone)::date)
    order by r.trip_id limit 10 for update of r skip locked
  ), claimed as (
    insert into private.bot_reminder_deliveries(trip_id,local_date,channel_id,configuration_at)
      select trip_id,date,channel_id,updated_at from due on conflict do nothing returning *
  ) select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'token',c.token,'trip',c.trip_id,
      'date',c.local_date,'channel',c.channel_id,'configuration_at',c.configuration_at,
      'guild',d.guild_id,'discord',d.discord_id)),'[]'::jsonb)
      into result from claimed c join due d on d.trip_id=c.trip_id;
  return result;
end $$;

create function public.finish_bot_reminder(p_id uuid,p_token uuid,p_status text,p_message text default null,p_error text default null)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.role() is distinct from 'service_role' then raise exception 'bot_service_only' using errcode='42501'; end if;
  if p_status not in ('sent','failed','cancelled','unknown') then raise exception 'bot_status_invalid'; end if;
  update private.bot_reminder_deliveries set status=p_status,message_id=p_message,error_kind=left(p_error,60),finished_at=now()
    where id=p_id and token=p_token and status='sending';
end $$;
revoke execute on function private.bot_catalog_entry(uuid), private.bot_trip_snapshot(text,uuid),
  private.bot_command_dispatch(text,text,text,jsonb) from public,anon,authenticated,service_role;
revoke execute on function public.bot_command(text,text,text,text,text,jsonb),
  public.claim_bot_reminders(text,text),public.finish_bot_reminder(uuid,uuid,text,text,text) from public,anon,authenticated;
grant execute on function public.bot_command(text,text,text,text,text,jsonb),
  public.claim_bot_reminders(text,text),public.finish_bot_reminder(uuid,uuid,text,text,text) to service_role;
