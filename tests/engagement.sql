-- P-1514 feed engagement suite (run by tests/run-sql.sh after the results
-- export suite). Pins: public read / anon-write denial, one like per person
-- per submission, comment length bounds, submission-delete cascade, reset and
-- clock-wipe clearing, person-delete artifact blocking, and realtime
-- publication membership. P-1545 adds comment likes: same surface for
-- submission_comment_reactions plus the toggle_comment_like contract.
-- Helpers p1517_assert / p1517_fails persist from tests/identity.sql.

\set ON_ERROR_STOP on

select public.reset_game('{}'::jsonb, true);

-- ---------------------------------------------------------------------------
-- Schema surface: publication, grants, index.
-- ---------------------------------------------------------------------------
select p1517_assert(
  (select count(*) from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename in ('submission_reactions', 'submission_comments',
                        'submission_comment_reactions', 'submission_emoji_reactions')) = 4,
  'reactions, comments, comment reactions, and emoji reactions are all in the supabase_realtime publication');

select p1517_assert(
  has_table_privilege('anon', 'public.submission_reactions', 'select')
    and has_table_privilege('anon', 'public.submission_comments', 'select')
    and has_table_privilege('anon', 'public.submission_comment_reactions', 'select')
    and has_table_privilege('anon', 'public.submission_emoji_reactions', 'select')
    and not has_table_privilege('anon', 'public.submission_reactions', 'insert')
    and not has_table_privilege('anon', 'public.submission_reactions', 'update')
    and not has_table_privilege('anon', 'public.submission_reactions', 'delete')
    and not has_table_privilege('anon', 'public.submission_comments', 'insert')
    and not has_table_privilege('anon', 'public.submission_comments', 'update')
    and not has_table_privilege('anon', 'public.submission_comments', 'delete')
    and not has_table_privilege('anon', 'public.submission_comment_reactions', 'insert')
    and not has_table_privilege('anon', 'public.submission_comment_reactions', 'update')
    and not has_table_privilege('anon', 'public.submission_comment_reactions', 'delete')
    and not has_table_privilege('anon', 'public.submission_emoji_reactions', 'insert')
    and not has_table_privilege('anon', 'public.submission_emoji_reactions', 'update')
    and not has_table_privilege('anon', 'public.submission_emoji_reactions', 'delete')
    and not has_table_privilege('authenticated', 'public.submission_reactions', 'insert')
    and not has_table_privilege('authenticated', 'public.submission_comments', 'insert')
    and not has_table_privilege('authenticated', 'public.submission_comment_reactions', 'insert')
    and not has_table_privilege('authenticated', 'public.submission_emoji_reactions', 'insert'),
  'engagement tables are public-read and anon-write-denied');

select p1517_assert(
  has_table_privilege('service_role', 'public.submission_reactions', 'insert')
    and has_table_privilege('service_role', 'public.submission_reactions', 'delete')
    and has_table_privilege('service_role', 'public.submission_comments', 'insert')
    and has_table_privilege('service_role', 'public.submission_comments', 'delete')
    and has_table_privilege('service_role', 'public.submission_comment_reactions', 'insert')
    and has_table_privilege('service_role', 'public.submission_comment_reactions', 'delete')
    and has_table_privilege('service_role', 'public.submission_emoji_reactions', 'insert')
    and has_table_privilege('service_role', 'public.submission_emoji_reactions', 'delete'),
  'service_role holds the engagement write surface');

select p1517_assert(
  bool_and(has_function_privilege('service_role', sig, 'execute')
    and not has_function_privilege('anon', sig, 'execute')
    and not has_function_privilege('authenticated', sig, 'execute')),
  'engagement actions execute only as service_role')
from unnest(array[
  'public.toggle_submission_like(uuid, uuid)',
  'public.toggle_comment_like(uuid, uuid)',
  'public.toggle_submission_emoji_reaction(uuid, uuid, text)',
  'public.add_submission_comment(uuid, uuid, text)',
  'public.delete_submission_comment(uuid, uuid)']) as f(sig);

select p1517_assert(
  exists (select 1 from pg_indexes
    where schemaname = 'public' and tablename = 'submission_comments'
      and indexdef like '%(submission_id, created_at)%'),
  'comments have a (submission_id, created_at) index');

select p1517_assert(
  (select relreplident = 'f' from pg_class
    where oid = 'public.submission_reactions'::regclass)
  and (select relreplident = 'f' from pg_class
    where oid = 'public.submission_comments'::regclass)
  and (select relreplident = 'f' from pg_class
    where oid = 'public.submission_comment_reactions'::regclass)
  and (select relreplident = 'f' from pg_class
    where oid = 'public.submission_emoji_reactions'::regclass),
  'engagement tables carry REPLICA IDENTITY FULL for filtered DELETE events');

select p1517_assert(
  not has_table_privilege('anon', 'public.submission_reactions', 'truncate')
    and not has_table_privilege('anon', 'public.submission_reactions', 'references')
    and not has_table_privilege('anon', 'public.submission_reactions', 'trigger')
    and not has_table_privilege('anon', 'public.submission_comments', 'truncate')
    and not has_table_privilege('anon', 'public.submission_comments', 'references')
    and not has_table_privilege('anon', 'public.submission_comments', 'trigger')
    and not has_table_privilege('anon', 'public.submission_comment_reactions', 'truncate')
    and not has_table_privilege('anon', 'public.submission_comment_reactions', 'references')
    and not has_table_privilege('anon', 'public.submission_comment_reactions', 'trigger')
    and not has_table_privilege('anon', 'public.submission_emoji_reactions', 'truncate')
    and not has_table_privilege('anon', 'public.submission_emoji_reactions', 'references')
    and not has_table_privilege('anon', 'public.submission_emoji_reactions', 'trigger'),
  'anon holds no truncate/references/trigger grant on engagement tables');

-- ---------------------------------------------------------------------------
-- RLS: anon can read (empty), cannot write.
-- ---------------------------------------------------------------------------
set role anon;
select p1517_assert(
  (select count(*) from public.submission_reactions) = 0
    and (select count(*) from public.submission_comments) = 0
    and (select count(*) from public.submission_comment_reactions) = 0
    and (select count(*) from public.submission_emoji_reactions) = 0,
  'anon can read the empty engagement tables');
select p1517_fails('42501', 'permission denied',
  $q$insert into public.submission_reactions (submission_id, person_id)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000001')$q$);
select p1517_fails('42501', 'permission denied',
  $q$insert into public.submission_comments (submission_id, person_id, body)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000001', 'hi')$q$);
select p1517_fails('42501', 'permission denied',
  $q$insert into public.submission_comment_reactions (comment_id, person_id)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000001')$q$);
select p1517_fails('42501', 'permission denied',
  $q$insert into public.submission_emoji_reactions (submission_id, person_id, emoji)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000001', '🔥')$q$);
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
-- One like per person per submission. The first insert runs as service_role
-- to prove the intended writer path.
-- ---------------------------------------------------------------------------
set role service_role;
insert into public.submission_reactions (submission_id, person_id) values
  ('dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001');
reset role;
select p1517_fails('23505', 'duplicate key',
  $q$insert into public.submission_reactions (submission_id, person_id)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000001')$q$);
select p1517_assert(
  (select count(*) from public.submission_reactions
    where submission_id = 'dddddddd-0000-0000-0000-000000000001') = 1,
  'a duplicate like leaves exactly one reaction row');

-- ---------------------------------------------------------------------------
-- Comment length bounds: 1 and 500 pass, 0 and 501 fail the check. Comments
-- are authored by the OTHER person so each person-delete FK below is isolated.
-- ---------------------------------------------------------------------------
set role service_role;
insert into public.submission_comments (submission_id, person_id, body) values
  ('dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000002', 'x');
reset role;
insert into public.submission_comments (submission_id, person_id, body) values
  ('dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000002', repeat('y', 500));
select p1517_fails('23514', 'check constraint',
  $q$insert into public.submission_comments (submission_id, person_id, body)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000002', '')$q$);
select p1517_fails('23514', 'check constraint',
  $q$insert into public.submission_comments (submission_id, person_id, body)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000002', repeat('z', 501))$q$);

-- Anon reads must see real rows, not just the empty result a missing policy
-- would also produce.
set role anon;
select p1517_assert(
  (select count(*) from public.submission_reactions
    where submission_id = 'dddddddd-0000-0000-0000-000000000001') = 1
  and (select count(*) from public.submission_comments
    where submission_id = 'dddddddd-0000-0000-0000-000000000001') = 2,
  'anon SELECT sees the stored reaction and comments');
reset role;

-- ---------------------------------------------------------------------------
-- Delete-person: person 1 has a like (no comment) and person 2 has comments
-- (no like), so a missing FK on EITHER table fails its own assertion. A person
-- with no artifacts still deletes.
-- ---------------------------------------------------------------------------
select p1517_fails('23503', 'violates foreign key constraint',
  $q$delete from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000001'$q$);
select p1517_fails('23503', 'violates foreign key constraint',
  $q$delete from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000002'$q$);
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
-- Actions: a toggle FLIPS and reports the stored { liked, count }.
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

-- Count is the stored total for the submission: 1 after the like, 0 after the
-- flip back. A hardcoded 0 (or a stale count) fails these.
select p1517_assert(
  (public.toggle_submission_like('aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-000000000001') ->> 'count')::int = 1,
  'toggle-like reports count 1 after liking');
select p1517_assert(
  (public.toggle_submission_like('aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-000000000001') ->> 'count')::int = 0,
  'toggle-like reports count 0 after unliking');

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
select p1517_fails('P0002', 'Person not found',
  $q$select public.add_submission_comment('aaaaaaaa-0000-0000-0000-0000000000ff',
     'dddddddd-0000-0000-0000-000000000001', 'hello')$q$);
select p1517_fails('P0002', 'Submission not found',
  $q$select public.add_submission_comment('aaaaaaaa-0000-0000-0000-000000000001',
     'dddddddd-0000-0000-0000-0000000000ff', 'hello')$q$);

-- 500 code points (multi-byte) pass; 501 fail. char_length counts characters,
-- so a UTF-16 or byte-length regression breaks one of these.
select public.add_submission_comment('aaaaaaaa-0000-0000-0000-000000000001',
  'dddddddd-0000-0000-0000-000000000001', repeat('😀', 500));
select p1517_fails('P0001', '1–500',
  $q$select public.add_submission_comment('aaaaaaaa-0000-0000-0000-000000000001',
     'dddddddd-0000-0000-0000-000000000001', repeat('😀', 501))$q$);
delete from public.submission_comments;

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

-- ---------------------------------------------------------------------------
-- P-1545: comment likes. Same surface as submission likes: one like per
-- person per comment, a flip toggle reporting { liked, count }, person and
-- comment artifacts blocking deletes, and reset/wipe clearing.
-- Fixture: one comment to like, with a stable id for the assertions below.
-- ---------------------------------------------------------------------------
insert into public.submission_comments (id, submission_id, person_id, body) values
  ('dddddddd-0000-0000-0000-0000000000ab',
   'dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'like me');

-- The stored writer path inserts; a duplicate like (service_role) violates
-- the unique constraint: one like per person per comment.
set role service_role;
insert into public.submission_comment_reactions (comment_id, person_id) values
  ('dddddddd-0000-0000-0000-0000000000ab', 'aaaaaaaa-0000-0000-0000-000000000002');
reset role;
select p1517_fails('23505', 'duplicate key',
  $q$insert into public.submission_comment_reactions (comment_id, person_id)
     values ('dddddddd-0000-0000-0000-0000000000ab',
             'aaaaaaaa-0000-0000-0000-000000000002')$q$);

-- Anon SELECT sees the stored comment like.
set role anon;
select p1517_assert(
  (select count(*) from public.submission_comment_reactions
    where comment_id = 'dddddddd-0000-0000-0000-0000000000ab') = 1,
  'anon SELECT sees the stored comment reaction');
reset role;

-- A comment like is an artifact: a person holding only a comment like cannot
-- be deleted.
select p1517_fails('23503', 'violates foreign key constraint',
  $q$delete from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000002'$q$);
delete from public.submission_comment_reactions
  where comment_id = 'dddddddd-0000-0000-0000-0000000000ab'
    and person_id = 'aaaaaaaa-0000-0000-0000-000000000002';

-- The toggle flips and reports the stored { liked, count }.
select p1517_assert(
  (public.toggle_comment_like('aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-0000000000ab') ->> 'liked')::boolean
  and (public.toggle_comment_like('aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-0000000000ab') ->> 'liked')::boolean = false,
  'toggle_comment_like turns the like on and then off');
select p1517_assert(
  (public.toggle_comment_like('aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-0000000000ab') ->> 'count')::int = 1,
  'toggle_comment_like reports count 1 after liking');
select p1517_assert(
  (public.toggle_comment_like('aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-0000000000ab') ->> 'count')::int = 0,
  'toggle_comment_like reports count 0 after unliking');
select p1517_fails('P0002', 'Person not found',
  $q$select public.toggle_comment_like('aaaaaaaa-0000-0000-0000-0000000000ff',
     'dddddddd-0000-0000-0000-0000000000ab')$q$);
select p1517_fails('P0002', 'Comment not found',
  $q$select public.toggle_comment_like('aaaaaaaa-0000-0000-0000-000000000001',
     'dddddddd-0000-0000-0000-0000000000ff')$q$);

-- Deleting the comment cascades its likes.
delete from public.submission_comments where id = 'dddddddd-0000-0000-0000-0000000000ab';
select p1517_assert(
  not exists (select 1 from public.submission_comment_reactions
    where comment_id = 'dddddddd-0000-0000-0000-0000000000ab'),
  'deleting a comment cascades its reactions');

-- reset_game / host_clock_reset clear comment likes with the comments.
insert into public.submission_comments (id, submission_id, person_id, body) values
  ('dddddddd-0000-0000-0000-0000000000ac',
   'dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'reaction bait');
insert into public.submission_comment_reactions (comment_id, person_id) values
  ('dddddddd-0000-0000-0000-0000000000ac', 'aaaaaaaa-0000-0000-0000-000000000002');
select p1517_fails('23503', 'violates foreign key constraint',
  $q$delete from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000002'$q$);
select public.reset_game('{}'::jsonb, true);
select p1517_assert(not exists (select 1 from public.submission_comment_reactions),
  'reset_game clears comment reactions');

insert into public.teams (id, join_code, color) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'ENGD', '#123456');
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
insert into public.submission_comments (id, submission_id, person_id, body) values
  ('dddddddd-0000-0000-0000-0000000000aa',
   'dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'keep me');
insert into public.submission_comment_reactions (comment_id, person_id) values
  ('dddddddd-0000-0000-0000-0000000000aa', 'aaaaaaaa-0000-0000-0000-000000000001');

update public.game_state set game_start = now() where id = 1;
select public.host_clock_reset(false, true);
select p1517_assert(
  (select count(*) from public.submission_comment_reactions) = 1,
  'clock reset without wipe keeps comment reactions');

update public.game_state set game_start = now() where id = 1;
select public.host_clock_reset(true, true);
select p1517_assert(
  not exists (select 1 from public.submission_comment_reactions),
  'clock reset with wipe clears comment reactions');

-- Clean up the fixture so later suites start from the usual empty state.
select public.reset_game('{}'::jsonb, true);

-- ---------------------------------------------------------------------------
-- P-1551: post emoji reactions. One reaction per person per post from the
-- fixed set; the RPC toggles: same emoji off, a different allowed emoji
-- switches, and counts come back ordered count desc then first-created.
-- ---------------------------------------------------------------------------
select public.reset_game('{}'::jsonb, true);
insert into public.teams (id, join_code, color) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'ENGE', '#123456');
insert into public.categories (name, display_order) values ('engagement', 1);
insert into public.tasks (id, title, category, difficulty, points) values
  ('ffffffff-0000-0000-0000-000000000001', 'Engagement task', 'engagement', 'easy', 10);
insert into public.people (id, name, name_key) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Engager', 'engager'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 'Other', 'other'),
  ('aaaaaaaa-0000-0000-0000-000000000003', 'Third', 'third');
update public.game_state set game_start = now() - interval '1 minute' where id = 1;
insert into public.submissions (id, task_id, team_id, person_id, person_name) values
  ('dddddddd-0000-0000-0000-000000000001',
   'ffffffff-0000-0000-0000-000000000001',
   'eeeeeeee-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', 'Engager');

-- Toggle on: the returned document carries the stored emoji plus the counts.
create temp table emoji_on as
  select public.toggle_submission_emoji_reaction(
    'aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-000000000001', '🔥') as doc;
select p1517_assert(
  (select (doc ->> 'emoji') = '🔥'
     and (doc -> 'counts') = '[{"emoji": "🔥", "count": 1}]'::jsonb
   from emoji_on),
  'an emoji reaction is stored and reported with its counts');

-- Toggle off: the same emoji again deletes the row and reports a null emoji.
create temp table emoji_off as
  select public.toggle_submission_emoji_reaction(
    'aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-000000000001', '🔥') as doc;
select p1517_assert(
  (select (doc ->> 'emoji') is null and (doc -> 'counts') = '[]'::jsonb from emoji_off),
  'the same emoji toggles the reaction off');
select p1517_assert(
  not exists (select 1 from public.submission_emoji_reactions
    where submission_id = 'dddddddd-0000-0000-0000-000000000001'),
  'a toggled-off reaction leaves no row behind');

-- Switch: a different allowed emoji replaces the stored one in place.
select public.toggle_submission_emoji_reaction(
  'aaaaaaaa-0000-0000-0000-000000000001',
  'dddddddd-0000-0000-0000-000000000001', '🔥');
create temp table emoji_switched as
  select public.toggle_submission_emoji_reaction(
    'aaaaaaaa-0000-0000-0000-000000000001',
    'dddddddd-0000-0000-0000-000000000001', '🎉') as doc;
select p1517_assert(
  (select (doc ->> 'emoji') = '🎉'
     and (doc -> 'counts') = '[{"emoji": "🎉", "count": 1}]'::jsonb
   from emoji_switched),
  'a different emoji switches the stored reaction');
select p1517_assert(
  (select count(*) from public.submission_emoji_reactions
    where submission_id = 'dddddddd-0000-0000-0000-000000000001') = 1,
  'one reaction per person per post survives a switch');

-- A second person creates a tie: equal counts order by the earliest reaction.
create temp table emoji_tie as
  select public.toggle_submission_emoji_reaction(
    'aaaaaaaa-0000-0000-0000-000000000002',
    'dddddddd-0000-0000-0000-000000000001', '🔥') as doc;
select p1517_assert(
  (select (doc -> 'counts' -> 0 ->> 'emoji') = '🎉'
     and (doc -> 'counts' -> 1 ->> 'emoji') = '🔥'
     and (doc -> 'counts' -> 1 ->> 'count')::int = 1
   from emoji_tie),
  'equal counts keep the earliest reaction first');

-- Unknown emoji is refused before it can reach the CHECK; the variation
-- selector is part of the value, so a bare ❤ is not the allowed ❤️.
select p1517_fails('P0001', 'Unknown reaction emoji',
  $q$select public.toggle_submission_emoji_reaction(
       'aaaaaaaa-0000-0000-0000-000000000001',
       'dddddddd-0000-0000-0000-000000000001', '🚀')$q$);
select p1517_fails('P0001', 'Unknown reaction emoji',
  $q$select public.toggle_submission_emoji_reaction(
       'aaaaaaaa-0000-0000-0000-000000000001',
       'dddddddd-0000-0000-0000-000000000001', '❤')$q$);
select p1517_fails('P0002', 'Person not found',
  $q$select public.toggle_submission_emoji_reaction(
       'aaaaaaaa-0000-0000-0000-0000000000ff',
       'dddddddd-0000-0000-0000-000000000001', '🔥')$q$);
select p1517_fails('P0002', 'Submission not found',
  $q$select public.toggle_submission_emoji_reaction(
       'aaaaaaaa-0000-0000-0000-000000000001',
       'dddddddd-0000-0000-0000-0000000000ff', '🔥')$q$);

-- The table itself enforces the set and one-row-per-person, not only the RPC.
set role service_role;
select p1517_fails('23514', 'check constraint',
  $q$insert into public.submission_emoji_reactions (submission_id, person_id, emoji)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000003', '🚀')$q$);
select p1517_fails('23505', 'duplicate key',
  $q$insert into public.submission_emoji_reactions (submission_id, person_id, emoji)
     values ('dddddddd-0000-0000-0000-000000000001',
             'aaaaaaaa-0000-0000-0000-000000000002', '🎉')$q$);
reset role;

set role anon;
select p1517_assert(
  (select count(*) from public.submission_emoji_reactions
    where submission_id = 'dddddddd-0000-0000-0000-000000000001') = 2,
  'anon SELECT sees the stored emoji reactions');
reset role;

-- A reaction is an artifact: a person holding one cannot be deleted.
select p1517_fails('23503', 'violates foreign key constraint',
  $q$delete from public.people where id = 'aaaaaaaa-0000-0000-0000-000000000002'$q$);

-- reset_game clears emoji reactions with the submissions they hang off.
select public.reset_game('{}'::jsonb, true);
select p1517_assert(not exists (select 1 from public.submission_emoji_reactions),
  'reset_game clears emoji reactions');

-- host_clock_reset: wipe=false keeps them, wipe=true clears them.
insert into public.teams (id, join_code, color) values
  ('eeeeeeee-0000-0000-0000-000000000001', 'ENGF', '#123456');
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
insert into public.submission_emoji_reactions (submission_id, person_id, emoji) values
  ('dddddddd-0000-0000-0000-000000000001',
   'aaaaaaaa-0000-0000-0000-000000000001', '🎉');

update public.game_state set game_start = now() where id = 1;
select public.host_clock_reset(false, true);
select p1517_assert(
  (select count(*) from public.submission_emoji_reactions) = 1,
  'clock reset without wipe keeps emoji reactions');

update public.game_state set game_start = now() where id = 1;
select public.host_clock_reset(true, true);
select p1517_assert(
  not exists (select 1 from public.submission_emoji_reactions),
  'clock reset with wipe clears emoji reactions');

-- Clean up so later suites start from the usual empty state.
select public.reset_game('{}'::jsonb, true);
