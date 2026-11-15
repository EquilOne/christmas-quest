-- RLS: no-account app. Clients present a 4-letter team join code (not an auth
-- credential), so anon-role policies are deliberately permissive on read and on
-- the three player writes. Business rules (kid-mom pairing, no voting for own
-- team's submission, one name per team) are enforced app-side per the plan.

alter table public.teams enable row level security;
alter table public.people enable row level security;
alter table public.tasks enable row level security;
alter table public.submissions enable row level security;
alter table public.media enable row level security;
alter table public.bonuses enable row level security;
alter table public.bonus_awards enable row level security;
alter table public.bonus_votes enable row level security;

-- Public read: live feed, scoreboard, map.
create policy "public read teams" on public.teams for select to anon using (true);
create policy "public read people" on public.people for select to anon using (true);
create policy "public read tasks" on public.tasks for select to anon using (true);
create policy "public read submissions" on public.submissions for select to anon using (true);
create policy "public read media" on public.media for select to anon using (true);
create policy "public read bonuses" on public.bonuses for select to anon using (true);
create policy "public read bonus awards" on public.bonus_awards for select to anon using (true);
create policy "public read bonus votes" on public.bonus_votes for select to anon using (true);

-- Player writes: submit media/evidence, vote, join or reassign team.
create policy "anon insert submissions" on public.submissions for insert to anon with check (true);
create policy "anon insert media" on public.media for insert to anon with check (true);
create policy "anon insert bonus votes" on public.bonus_votes for insert to anon with check (true);
create policy "anon update people" on public.people for update to anon using (true) with check (true);

-- TODO host-only operations — reject submissions (submissions.status update),
-- insert/update bonuses and bonus_awards, delete flagged content — have NO anon
-- write policies by design. The host panel must perform these with the
-- service-role key (server-side, never shipped to the client bundle).
-- No host-password mechanism exists in the spec; do not add one here.
