-- Seed: 16-name roster + 4 placeholder teams.
-- PLACEHOLDER TEAMS: join codes and colors are provisional. The plan says codes
-- and colors are generated at build time; final values land in repo config and
-- a build-time seed before game day. Team names are chosen by captains in-app
-- (teams.name stays null here); UI falls back to "Team <Color>".

insert into public.teams (join_code, color)
values
  ('XMAS', '#a61b1b'),
  ('SNOW', '#1e4e36'),
  ('JING', '#1d3a63'),
  ('BELL', '#a67c00')
on conflict (join_code) do nothing;

insert into public.people (name)
values
  ('Chase K.'), ('Liz K.'), ('Sean K.'), ('Tamra K.'),
  ('Kaleb K.'), ('Kolter K.'), ('Clair K.'), ('Dallas O.'),
  ('Katy O.'), ('Alli A.'), ('Henzley Mae'), ('Lindsay A.'),
  ('Josie Star'), ('Angela A.'), ('Naomi A.'), ('Everest B.')
on conflict (name) do nothing;
