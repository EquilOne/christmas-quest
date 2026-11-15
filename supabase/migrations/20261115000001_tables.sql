-- Tables matching the plan data model (Linear P-P-13).
-- No geo-fence anywhere: lat/lng columns are display-only check-in data.

create extension if not exists pgcrypto;

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  join_code text not null unique check (char_length(join_code) = 4),
  color text not null,
  name text,
  created_at timestamptz not null default now()
);

create table public.people (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  team_id uuid references public.teams (id)
);

-- Deferred: teams.captain_person_id references people, so add it after people exists.
alter table public.teams
  add column captain_person_id uuid references public.people (id);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null default '',
  category text not null check (category in ('fetch', 'landmark', 'action')),
  difficulty text not null check (difficulty in ('easy', 'medium', 'hard')),
  points int not null check (points >= 0),
  lat numeric,
  lng numeric
);

create table public.submissions (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks (id),
  team_id uuid not null references public.teams (id),
  person_name text not null,
  status text not null default 'approved' check (status in ('approved', 'rejected', 'flagged')),
  lat numeric,
  lng numeric,
  created_at timestamptz not null default now()
);

create index submissions_feed_idx on public.submissions (team_id, task_id, created_at);

create table public.media (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.submissions (id) on delete cascade,
  type text not null check (type in ('image', 'video')),
  storage_path text not null,
  created_at timestamptz not null default now()
);

create table public.bonuses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  points int not null check (points >= 0),
  rule_type text not null check (rule_type in ('sweep_category', 'first_team', 'manual', 'vote')),
  config jsonb not null default '{}'::jsonb,
  active boolean not null default true
);

create table public.bonus_awards (
  id uuid primary key default gen_random_uuid(),
  bonus_id uuid not null references public.bonuses (id),
  team_id uuid not null references public.teams (id),
  submission_id uuid references public.submissions (id),
  awarded_at timestamptz not null default now()
);

create table public.bonus_votes (
  id uuid primary key default gen_random_uuid(),
  bonus_id uuid not null references public.bonuses (id),
  submission_id uuid not null references public.submissions (id),
  voter_key text not null,
  created_at timestamptz not null default now(),
  unique (bonus_id, voter_key) -- one vote per person per bonus
);
