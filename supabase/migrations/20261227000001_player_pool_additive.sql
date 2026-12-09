alter table public.people
  add column enrollment_status text not null default 'legacy'
    check (enrollment_status in ('legacy', 'active')),
  add column small_team boolean not null default false;
