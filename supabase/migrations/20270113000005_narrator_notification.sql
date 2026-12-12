-- P-1550 (GH #38): the Frostbyte alert must never announce a post the feed
-- cannot show. The frostbyte function claims a tick with an EMPTY body and
-- fills it in after generation (deleting the claim on failure); the old
-- insert-only trigger fired the alert on the claim, so a toast could point
-- at a feed with no Frostbyte card behind it. The alert now fires exactly
-- when a post has content: an insert that carries a body, or the update
-- that fills a claim's body. Editing existing content never re-alerts.
create or replace function public.record_narrator_notification()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.body <> '' and (tg_op = 'INSERT' or old.body = '') then
    insert into public.notification_events (kind, title, body, route)
    values ('frostbyte', 'Frostbyte has an update', 'Open the feed for the latest.', 'feed');
  end if;
  return null;
end;
$$;

drop trigger notify_narrator on public.narrator_posts;
create trigger notify_narrator after insert or update of body on public.narrator_posts
  for each row execute function public.record_narrator_notification();

-- The narrator branch in record_game_notification (20270113000002) is
-- superseded: with notify_narrator moved here it can no longer fire for
-- narrator_posts, and nothing else routes that table to it.
