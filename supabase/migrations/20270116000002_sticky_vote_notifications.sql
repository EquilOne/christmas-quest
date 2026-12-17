create or replace function public.queue_vote_notifications()
returns void
language sql security definer set search_path = ''
as $$
  insert into public.notification_events
    (event_key, kind, title, body, route, audience, sticky, expires_at)
  select 'vote:' || b.id || ':' || b.vote_round, 'vote-open', 'Voting is open',
    b.name, 'feed', 'seated', true, 'infinity'
  from public.bonuses b
  where b.rule_type = 'vote' and public.vote_is_open(b.id)
  on conflict (event_key) do nothing;
$$;

create function public.retire_vote_notifications()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.notification_events set expires_at = clock_timestamp()
  where kind = 'vote-open' and expires_at > clock_timestamp();
  return null;
end;
$$;

revoke all on function public.retire_vote_notifications() from public, anon, authenticated;

create trigger retire_vote_notifications after update of votes_open_at on public.game_state
  for each row when (old.votes_open_at is not null and new.votes_open_at is null)
  execute function public.retire_vote_notifications();

update public.notification_events n set sticky = true, expires_at = 'infinity'
from public.bonuses b
where n.kind = 'vote-open' and n.event_key = 'vote:' || b.id || ':' || b.vote_round
  and public.vote_is_open(b.id);

update public.notification_events set expires_at = clock_timestamp()
where kind = 'vote-open' and expires_at <> 'infinity' and expires_at > clock_timestamp();

select public.queue_vote_notifications();
