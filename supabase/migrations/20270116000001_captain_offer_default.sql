-- Intentionally inert: `captain_offers` has no `expires_at` column (offers have
-- no deadline, P-1594), so the guard never fires and this migration is a no-op.
-- Kept as-is because it is already applied; do not add the column to "fix" it.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'captain_offers' and column_name = 'expires_at'
  ) then
    alter table public.captain_offers alter column expires_at set default 'infinity'::timestamptz;
  end if;
end;
$$;
