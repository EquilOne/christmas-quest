-- P-1514 feed engagement suite (run by tests/run-sql.sh after the results
-- export suite). Pins: public read / anon-write denial, one like per person
-- per submission, comment length bounds, submission-delete cascade, reset and
-- clock-wipe clearing, person-delete artifact blocking, and realtime
-- publication membership. Helpers p1517_assert / p1517_fails persist from
-- tests/identity.sql.

\set ON_ERROR_STOP on

select public.reset_game('{}'::jsonb, true);

-- ---------------------------------------------------------------------------
-- Schema surface: publication, grants, index.
-- ---------------------------------------------------------------------------
select p1517_assert(
  (select count(*) from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename in ('submission_reactions', 'submission_comments')) = 2,
  'reactions and comments are both in the supabase_realtime publication');

select p1517_assert(
  has_table_privilege('anon', 'public.submission_reactions', 'select')
    and has_table_privilege('anon', 'public.submission_comments', 'select')
    and not has_table_privilege('anon', 'public.submission_reactions', 'insert')
    and not has_table_privilege('anon', 'public.submission_reactions', 'update')
    and not has_table_privilege('anon', 'public.submission_reactions', 'delete')
    and not has_table_privilege('anon', 'public.submission_comments', 'insert')
    and not has_table_privilege('anon', 'public.submission_comments', 'update')
    and not has_table_privilege('anon', 'public.submission_comments', 'delete')
    and not has_table_privilege('authenticated', 'public.submission_reactions', 'insert')
    and not has_table_privilege('authenticated', 'public.submission_comments', 'insert'),
  'engagement tables are public-read and anon-write-denied');

select p1517_assert(
  has_table_privilege('service_role', 'public.submission_reactions', 'insert')
    and has_table_privilege('service_role', 'public.submission_reactions', 'delete')
    and has_table_privilege('service_role', 'public.submission_comments', 'insert')
    and has_table_privilege('service_role', 'public.submission_comments', 'delete'),
  'service_role holds the engagement write surface');

select p1517_assert(
  bool_and(has_function_privilege('service_role', sig, 'execute')
    and not has_function_privilege('anon', sig, 'execute')
    and not has_function_privilege('authenticated', sig, 'execute')),
  'engagement actions execute only as service_role')
from unnest(array[
  'public.toggle_submission_like(uuid, uuid)',
  'public.add_submission_comment(uuid, uuid, text)',
  'public.delete_submission_comment(uuid, uuid)']) as f(sig);

select p1517_assert(
  exists (select 1 from pg_indexes
    where schemaname = 'public' and tablename = 'submission_comments'
      and indexdef like '%(submission_id, created_at)%'),
  'comments have a (submission_id, created_at) index');

-- ---------------------------------------------------------------------------
-- RLS: anon can read (empty), cannot write.
-- ---------------------------------------------------------------------------
set role anon;
select p1517_assert(
  (select count(*) from public.submission_reactions) = 0
    and (select count(*) from public.submission_comments) = 0,
  'anon can read the empty engagement tables');
select p1517_fails('42501', 'permission denied',
  $q$insert into public.submission_reactions (submission_id, person_id)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000001')$q$);
select p1517_fails('42501', 'permission denied',
  $q$insert into public.submission_comments (submission_id, person_id, body)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000001', 'hi')$q$);
reset role;

-- ---------------------------------------------------------------------------
-- Fixtures.
-- ---------------------------------------------------------------------------
insert into public.teams (id, join_code, color) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'ENGA', '#123456');
insert into public.categories (name, display_order) values ('engagement', 1);
insert into public.tasks (id, title, category, difficulty, points) values
  ('ffffffff-0000-0000-0000-000000000001', 'Engagement task', 'engagement', 'easy', 10);
insert into public.people (id, name, name_key) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Engager', 'engager'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'Other', 'other'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'Clear', 'clear');
update public.game_state set game_start = now() - interval '1 minute' where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('dddddddd-0000-0000-0000-000000000001',
   'ffffffff-0000-0000-0000-000000000001',
   'eeeeeeee-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'Engager');

-- ---------------------------------------------------------------------------
-- One like per person per submission.
-- ---------------------------------------------------------------------------
insert into public.submission_reactions (submission_id, person_id) values
  ('dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001');
select p1517_fails('23505', 'duplicate key',
  $q$insert into public.submission_reactions (submission_id, person_id)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000001')$q$);
select p1517_assert(
  (select count(*) from public.submission_reactions
    where submission_id = 'dddddddd-0000-0000-0000-000000000001') = 1,
  'a duplicate like leaves exactly one reaction row');

-- ---------------------------------------------------------------------------
-- Comment length bounds: 1 and 500 pass, 0 and 501 fail the check.
-- ---------------------------------------------------------------------------
insert into public.submission_comments (submission_id, person_id, body) values
  ('dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'x');
insert into public.submission_comments (submission_id, person_id, body) values
  ('dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', repeat('y', 500));
select p1517_fails('23514', 'check constraint',
  $q$insert into public.submission_comments (submission_id, person_id, body)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000001', '')$q$);
select p1517_fails('23514', 'check constraint',
  $q$insert into public.submission_comments (submission_id, person_id, body)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000001', repeat('z', 501))$q$);

-- ---------------------------------------------------------------------------
-- Delete-person: a person with a like or comment is an artifact (FK blocks
-- the delete); a person with no artifacts still deletes.
-- ---------------------------------------------------------------------------
select p1517_fails('23503', 'violates foreign key constraint',
  $q$delete from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000001'$q$);
delete from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000003';
select p1517_assert(not exists (select 1 from public.people
  where id = 'aaaaaaaa-0000-0000-0000-000000000003'),
  'a person without artifacts can still be deleted');

-- ---------------------------------------------------------------------------
-- Submission delete cascades both engagement kinds.
-- ---------------------------------------------------------------------------
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('dddddddd-0000-0000-0000-000000000002',
   'ffffffff-0000-0000-0000-000000000001',
   'eeeeeeee-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'Engager');
insert into public.submission_reactions (submission_id, person_id) values
  ('dddddddd-0000-0000-0000-000000000002',
   'aaaaaaaa-0000-0000-0000-000000000002');
insert into public.submission_comments (submission_id, person_id, body) values
  ('dddddddd-0000-0000-0000-000000000002',
   'aaaaaaaa-0000-0000-0000-000000000002', 'cascade me');
delete from public.submissions where id = 'dddddddd-0000-0000-0000-000000000002';
select p1517_assert(
  not exists (select 1 from public.submission_reactions
    where submission_id = 'dddddddd-0000-0000-0000-000000000002')
  and not exists (select 1 from public.submission_comments
    where submission_id = 'dddddddd-0000-0000-0000-000000000002'),
  'deleting a submission cascades its reactions and comments');

-- ---------------------------------------------------------------------------
-- reset_game clears engagement with the submissions it hangs off.
-- ---------------------------------------------------------------------------
select public.reset_game('{}'::jsonb, true);
select p1517_assert(
  not exists (select 1 from public.submission_reactions)
    and not exists (select 1 from public.submission_comments),
  'reset_game clears reactions and comments');

-- ---------------------------------------------------------------------------
-- host_clock_reset: wipe=false keeps engagement, wipe=true clears it.
-- ---------------------------------------------------------------------------
insert into public.teams (id, join_code, color) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'ENGB', '#123456');
insert into public.categories (name, display_order) values ('engagement', 1);
insert into public.tasks (id, title, category, difficulty, points) values
  ('ffffffff-0000-0000-0000-000000000001', 'Engagement task', 'engagement', 'easy', 10);
insert into public.people (id, name, name_key) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Engager', 'engager');
update public.game_state set game_start = now() - interval '1 minute' where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('dddddddd-0000-0000-0000-000000000001',
   'ffffffff-0000-0000-0000-000000000001',
   'eeeeeeee-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'Engager');
insert into public.submission_reactions (submission_id, person_id) values
  ('dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001');
insert into public.submission_comments (submission_id, person_id, body) values
  ('dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'keep me');

update public.game_state set game_start = now() where id = 1;
select public.host_clock_reset(false, true);
select p1517_assert(
  (select count(*) from public.submission_reactions) = 1
    and (select count(*) from public.submission_comments) = 1,
  'clock reset without wipe keeps engagement');

update public.game_state set game_start = now() where id = 1;
select public.host_clock_reset(true, true);
select p1517_assert(
  not exists (select 1 from public.submission_reactions)
    and not exists (select 1 from public.submission_comments),
  'clock reset with wipe clears reactions and comments');

-- ---------------------------------------------------------------------------
-- Actions: toggle is concurrency-safe and reports the stored state.
-- ---------------------------------------------------------------------------
select public.reset_game('{}'::jsonb, true);
insert into public.teams (id, join_code, color) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'ENGC', '#123456');
insert into public.categories (name, display_order) values ('engagement', 1);
insert into public.tasks (id, title, category, difficulty, points) values
  ('ffffffff-0000-0000-0000-000000000001', 'Engagement task', 'engagement', 'easy', 10);
insert into public.people (id, name, name_key) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Engager', 'engager'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'Other', 'other');
update public.game_state set game_start = now() - interval '1 minute' where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('dddddddd-0000-0000-0000-000000000001',
   'ffffffff-0000-0000-0000-000000000001',
   'eeeeeeee-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'Engager');

select p1517_assert(
  (public.toggle_submission_like('aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-000000000001') ->> 'liked')::boolean
  and (public.toggle_submission_like('aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-000000000001') ->> 'liked')::boolean = false,
  'toggle-like turns the like on and then off');
select p1517_assert(
  (select count(*) from public.submission_reactions
    where submission_id = 'dddddddd-0000-0000-0000-000000000001') = 0,
  'toggle-like leaves no row after an even number of toggles');

select p1517_fails('P0002', 'Person not found',
  $q$select public.toggle_submission_like('aaaaaaaa-0000-0000-0000-0000000000ff',
     'dddddddd-0000-0000-0000-000000000001')$q$);
select p1517_fails('P0002', 'Submission not found',
  $q$select public.toggle_submission_like('aaaaaaaa-0000-0000-0000-000000000001',
     'dddddddd-0000-0000-0000-0000000000ff')$q$);

-- Comment actions: body validation, own-comment delete, foreign delete 403.
select p1517_fails('P0001', '1–500',
  $q$select public.add_submission_comment('aaaaaaaa-0000-0000-0000-000000000001',
     'dddddddd-0000-0000-0000-000000000001', '')$q$);
select p1517_fails('P0001', '1–500',
  $q$select public.add_submission_comment('aaaaaaaa-0000-0000-0000-000000000001',
     'dddddddd-0000-0000-0000-000000000001', repeat('q', 501))$q$);

create temp table added_comment as
  select public.add_submission_comment('aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-000000000001', '  hello  ') as doc;
select p1517_assert(
  (select (doc->>'body') = '  hello  ' and (doc->>'person_id')::uuid = 'aaaaaaaa-0000-0000-0000-000000000001'
   from added_comment),
  'add-comment returns the stored row bound to the person');
select p1517_fails('P17AU', 'own comments',
  $q$select public.delete_submission_comment('aaaaaaaa-0000-0000-0000-000000000002',
     ((select doc->>'id' from added_comment))::uuid)$q$);
select public.delete_submission_comment('aaaaaaaa-0000-0000-0000-000000000001',
  ((select doc->>'id' from added_comment))::uuid);
select p1517_assert(not exists (select 1 from public.submission_comments),
  'the author can delete their own comment');
select p1517_fails('P0002', 'Comment not found',
  $q$select public.delete_submission_comment('aaaaaaaa-0000-0000-0000-000000000001',
     'dddddddd-0000-0000-0000-0000000000ff')$q$);

-- Clean up the fixture so later suites start from the usual empty state.
select public.reset_game('{}'::jsonb, true);
