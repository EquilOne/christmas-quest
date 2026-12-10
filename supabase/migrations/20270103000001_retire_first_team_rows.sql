-- P-1528: retire first_team bonus rows. The per-task tasks.first_team
-- toggle (P-1527) is the ONLY first-mover mechanism now — the legacy
-- bonuses rule_type='first_team' rows are gone: the CHECK no longer
-- accepts them (sweep_category/manual/vote remain) and any existing
-- first_team rows are deleted together with the awards and votes that
-- referenced them (fresh-DB policy; hosted databases are recreated, not
-- upgraded, so this is a no-op in practice). The flag pays
-- round(0.2 * points) to the first APPROVED submission, computed live.

delete from public.bonus_votes
  where bonus_id in (select id from public.bonuses where rule_type = 'first_team');
delete from public.bonus_awards
  where bonus_id in (select id from public.bonuses where rule_type = 'first_team');
delete from public.bonuses where rule_type = 'first_team';

alter table public.bonuses drop constraint if exists bonuses_rule_type_check;
alter table public.bonuses
  add constraint bonuses_rule_type_check
  check (rule_type in ('sweep_category', 'manual', 'vote'));
