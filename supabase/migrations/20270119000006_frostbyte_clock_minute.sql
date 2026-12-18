alter table public.narrator_posts add column clock_minute integer;

create unique index narrator_posts_clock_minute_per_game
  on public.narrator_posts (game_start, clock_minute)
  where clock_minute is not null;

create function public.publish_frostbyte_claim(
  claim_id uuid,
  post_body text,
  minute integer
) returns boolean
language sql set search_path = ''
as $$
  with published as (
    update public.narrator_posts
    set body = post_body, clock_minute = minute
    where id = claim_id and body = ''
      and minute = greatest(0, floor(extract(epoch from statement_timestamp() - game_start) / 60))
    returning id
  )
  select exists (select 1 from published);
$$;

create function public.post_frostbyte_reminder(
  started_at timestamptz,
  event_kind text,
  event_tick integer,
  post_body text
) returns void
language plpgsql set search_path = ''
as $$
declare
  reminder_id uuid;
  minute integer;
begin
  insert into public.narrator_posts (game_start, tick, kind, event_key, body)
    values (started_at, event_tick, event_kind, event_kind, '')
    on conflict do nothing
    returning id into reminder_id;
  if reminder_id is null then return; end if;

  minute := greatest(0, floor(extract(epoch from clock_timestamp() - started_at) / 60));
  begin
    update public.narrator_posts
      set clock_minute = minute, body = post_body
      where id = reminder_id;
  exception when unique_violation then
    update public.narrator_posts
      set body = post_body || E'\n\n' || body
      where game_start = started_at and clock_minute = minute;
    if not found then raise; end if;
  end;
end;
$$;

revoke execute on function public.publish_frostbyte_claim(uuid, text, integer),
  public.post_frostbyte_reminder(timestamptz, text, integer, text) from public, anon, authenticated;
grant execute on function public.publish_frostbyte_claim(uuid, text, integer),
  public.post_frostbyte_reminder(timestamptz, text, integer, text) to service_role;
