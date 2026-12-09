-- Rename the two seeded task categories: landmark → sightings, action →
-- challenges. tasks.category is an FK to categories(name) with ON UPDATE
-- CASCADE (20261219000001), so task rows follow the rename automatically,
-- and the sync_category_sweep trigger (20261222000001) moves sweep-category
-- bonus configs along with it.

update public.categories set name = 'sightings' where name = 'landmark';
update public.categories set name = 'challenges' where name = 'action';

-- After the trigger updates each sweep bonus's config to the new category
-- name, the untouched default bonus names still read 'Landmarks Sweep' /
-- 'Actions Sweep'. Align only those exact legacy defaults — host-renamed
-- bonuses keep their names.
update public.bonuses set name = 'Sightings Sweep'
  where rule_type = 'sweep_category'
    and config->>'category' = 'sightings'
    and name = 'Landmarks Sweep';

update public.bonuses set name = 'Challenges Sweep'
  where rule_type = 'sweep_category'
    and config->>'category' = 'challenges'
    and name = 'Actions Sweep';
