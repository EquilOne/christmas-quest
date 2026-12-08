-- Data API privileges for anon and service_role.
--
-- Why: the hosted project was created after Supabase made public-schema API
-- exposure opt-in — new tables no longer receive the legacy default grants to
-- anon/authenticated/service_role
-- (https://supabase.com/docs/guides/api/securing-your-api#default-privileges).
-- No earlier migration contained GRANTs; the local dev stack still ships the
-- legacy default ACL, which masked this. On the hosted project every Data API
-- request failed with 42501 "permission denied for table ..." even with the
-- service-role key: Postgres checks table grants BEFORE RLS, and
-- service_role's BYPASSRLS does not skip that check.
--
-- Grants mirror the intended access surface exactly:
--   - service_role (seeder, host panel, edge functions): full DML on every
--     app table.
--   - anon: public read (matching the "public read *" SELECT policies) plus
--     the two player evidence inserts. Joining, voting, and host writes run
--     as service_role through security-definer functions or the host-op edge
--     function — anon deliberately gets nothing else (see the revokes in
--     20261220000001, 20261222000001, 20261223000001, 20261224000003).
--
-- Future migrations that create tables MUST carry their own GRANTs; the
-- hosted platform no longer adds them automatically.

-- service_role: full DML on all public tables (host admin surface).
grant select, insert, update, delete
  on all tables in schema public to service_role;

-- anon: public read.
grant select on
  public.teams, public.people, public.tasks, public.submissions,
  public.media, public.bonuses, public.bonus_awards, public.bonus_votes,
  public.game_state, public.categories,
  public.player_pairs, public.narrator_posts
  to anon;

-- anon: player evidence inserts. Everything else is a service-role path.
grant insert on public.submissions, public.media to anon;
