-- Application preparation reuses an active draft, but permits a new one after
-- rejected, withdrawn, or expired applications.
do $$
begin
  if exists (
    select 1
    from public.applications
    where opportunity_id is not null
      and status not in ('rejected', 'withdrawn', 'expired')
    group by user_id, opportunity_id
    having count(*) > 1
  ) then
    raise exception 'Resolve duplicate active applications before applying migration 006';
  end if;
end $$;

-- Allow opportunities without URLs while keeping non-empty URLs unique.
create unique index opportunities_canonical_url_nonempty_idx
  on public.opportunities (lower(coalesce(application_url, source_url, '')))
  where coalesce(application_url, source_url) is not null
    and btrim(coalesce(application_url, source_url)) <> '';

drop index if exists public.opportunities_canonical_url_idx;

create unique index applications_one_active_per_opportunity_idx
  on public.applications (user_id, opportunity_id)
  where opportunity_id is not null
    and status not in ('rejected', 'withdrawn', 'expired');

-- Incrementing a source count must be atomic and limited to its owner.
create or replace function public.increment_source_count(p_source_id uuid, p_delta integer)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.opportunity_sources
  set records_count = greatest(coalesce(records_count, 0) + coalesce(p_delta, 0), 0)
  where id = p_source_id
    and user_id = auth.uid();
$$;

revoke all on function public.increment_source_count(uuid, integer) from public;
grant execute on function public.increment_source_count(uuid, integer) to authenticated;
