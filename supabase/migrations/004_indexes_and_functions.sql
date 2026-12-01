-- Indexes
create index if not exists idx_opportunities_deadline on public.opportunities(deadline);
create index if not exists idx_opportunities_availability on public.opportunities(availability_status);
create index if not exists idx_opportunities_category on public.opportunities(category);
create index if not exists idx_matches_user on public.opportunity_matches(user_id, score desc);
create index if not exists idx_applications_user on public.applications(user_id, status);
create index if not exists idx_docs_user on public.generated_documents(user_id, type);
create index if not exists idx_notifications_user on public.notifications(user_id, read);

-- updated_at trigger
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

do $$
declare t text;
begin
  for t in select unnest(array['profiles','projects','generated_documents','applications','application_answers']) loop
    execute format('drop trigger if exists trg_%s_updated on public.%I;', t, t);
    execute format('create trigger trg_%s_updated before update on public.%I for each row execute procedure public.set_updated_at();', t, t);
  end loop;
end $$;