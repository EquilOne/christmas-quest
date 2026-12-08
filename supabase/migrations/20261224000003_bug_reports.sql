create type public.bug_report_status as enum ('new', 'resolved', 'dismissed');

create table public.bug_reports (
  id uuid primary key,
  created_at timestamptz not null default now(),
  status public.bug_report_status not null default 'new',
  triaged_at timestamptz,
  description text not null check (char_length(btrim(description)) between 1 and 2000),
  screen text not null check (screen in ('join', 'team_load', 'tasks', 'task_detail', 'feed', 'map', 'scoreboard')),
  task_id uuid references public.tasks (id) on delete set null,
  team_id uuid references public.teams (id) on delete set null,
  reporter_name text check (char_length(btrim(reporter_name)) between 1 and 100),
  build_id text check (build_id ~ '^[A-Za-z0-9._-]{1,64}$'),
  request_hash bytea not null check (octet_length(request_hash) = 32),
  github_issue_number int check (github_issue_number > 0),
  github_issue_url text,
  github_status text not null default 'pending' check (github_status in ('pending', 'sending', 'created', 'failed')),
  check (case when github_status = 'created'
    then github_issue_number is not null and nullif(btrim(github_issue_url), '') is not null
    else github_issue_number is null and github_issue_url is null
  end),
  check (task_id is null or screen = 'task_detail'),
  check ((status = 'new') = (triaged_at is null))
);

create index bug_reports_status_created_idx on public.bug_reports (status, created_at desc, id desc);
create index bug_reports_created_idx on public.bug_reports (created_at);

alter table public.bug_reports enable row level security;
revoke all on public.bug_reports from public, anon, authenticated;
grant all on public.bug_reports to service_role;
