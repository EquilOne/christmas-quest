-- Placeholder tasks — 12 open-ended tasks across the 3 categories with mixed
-- difficulties (10/25/50 pts). Verification is photo/video evidence, so these
-- are generic and judge-friendly. The event center coords below are
-- PLACEHOLDERS: real task list, locations, and center coords replace these
-- before game day (Linear P-1450). Stable ids keep the seed idempotent;
-- replacing content later can UPDATE these rows or insert new ones.

-- Event center (PLACEHOLDER coords — Dallas, TX area). Real event center
-- replaces these before game day (P-1450).
with center as (
  select 32.7767 as lat, -96.7970 as lng
), rows as (
  select
    '00000000-0000-4000-8000-000000000001'::uuid as id,
    'Candy cane hunt' as title,
    'Find a candy cane (or something candy-cane-shaped) and pose with it.' as description,
    'fetch' as category,
    'easy' as difficulty,
    10 as points,
    center.lat + 0.0060 as lat,
    center.lng - 0.0040 as lng
  from center
  union all
  select '00000000-0000-4000-8000-000000000002',
    'Ugly sweater',
    'Get a photo of the ugliest holiday sweater you can find — worn by a teammate.',
    'fetch', 'easy', 10,
    center.lat - 0.0030, center.lng + 0.0070
  from center
  union all
  select '00000000-0000-4000-8000-000000000003',
    'Gift wrap supplies',
    'Track down wrapping paper or a gift bag out in the wild and snap a photo with it.',
    'fetch', 'medium', 25,
    center.lat + 0.0100, center.lng + 0.0020
  from center
  union all
  select '00000000-0000-4000-8000-000000000004',
    'Holiday decoration haul',
    'Find a house or yard with serious holiday decorations and get your team in front of it.',
    'fetch', 'medium', 25,
    center.lat - 0.0080, center.lng - 0.0060
  from center
  union all
  select '00000000-0000-4000-8000-000000000005',
    'Seasonal treat run',
    'Find a seasonal holiday treat (peppermint anything counts) and photograph the receipt or the goods.',
    'fetch', 'hard', 50,
    center.lat + 0.0140, center.lng - 0.0090
  from center
  union all
  select '00000000-0000-4000-8000-000000000006',
    'Big tree',
    'Find the biggest, most decorated Christmas tree on public display and pose beneath it.',
    'landmark', 'easy', 10,
    center.lat + 0.0010, center.lng + 0.0030
  from center
  union all
  select '00000000-0000-4000-8000-000000000007',
    'Wreath way',
    'Find a wreath hung somewhere unexpected (not on a front door) and document it.',
    'landmark', 'easy', 10,
    center.lat - 0.0050, center.lng + 0.0100
  from center
  union all
  select '00000000-0000-4000-8000-000000000008',
    'Mistletoe meeting point',
    'Locate mistletoe (real or decoration) in a public spot and stage a team photo under it.',
    'landmark', 'medium', 25,
    center.lat + 0.0090, center.lng - 0.0110
  from center
  union all
  select '00000000-0000-4000-8000-000000000009',
    'Lights on display',
    'Find a holiday light display worth writing home about and video it for at least 10 seconds.',
    'landmark', 'medium', 25,
    center.lat - 0.0120, center.lng + 0.0040
  from center
  union all
  select '00000000-0000-4000-8000-000000000010',
    'Grinch sighting',
    'Find anything Grinch-themed in public — yard art, storefront, poster — and get proof.',
    'landmark', 'hard', 50,
    center.lat + 0.0170, center.lng + 0.0130
  from center
  union all
  select '00000000-0000-4000-8000-000000000011',
    'Jingle bell rock',
    'Perform a 15-second holiday carol somewhere public. Video required, enthusiasm mandatory.',
    'action', 'medium', 25,
    center.lat + 0.0040, center.lng - 0.0080
  from center
  union all
  select '00000000-0000-4000-8000-000000000012',
    'Snow angel (any weather)',
    'Stage a snow angel pose — grass, pavement, or actual snow all count. Video evidence.',
    'action', 'easy', 10,
    center.lat - 0.0020, center.lng + 0.0060
  from center
  union all
  select '00000000-0000-4000-8000-000000000013',
    'Santa boogie',
    'Whole team does a 15-second dance dressed in at least one holiday item each. Video it.',
    'action', 'hard', 50,
    center.lat + 0.0110, center.lng + 0.0150
  from center
)
insert into public.tasks (id, title, description, category, difficulty, points, lat, lng)
select id, title, description, category, difficulty, points, lat, lng from rows
on conflict (id) do nothing;
