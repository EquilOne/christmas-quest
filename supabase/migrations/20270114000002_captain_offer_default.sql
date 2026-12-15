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
