-- Enable RLS everywhere
alter table public.profiles enable row level security;
alter table public.education enable row level security;
alter table public.skills enable row level security;
alter table public.projects enable row level security;
alter table public.experience enable row level security;
alter table public.achievements enable row level security;
alter table public.certifications enable row level security;
alter table public.preferences enable row level security;
alter table public.documents enable row level security;
alter table public.opportunity_sources enable row level security;
alter table public.opportunities enable row level security;
alter table public.opportunity_requirements enable row level security;
alter table public.opportunity_matches enable row level security;
alter table public.generated_documents enable row level security;
alter table public.applications enable row level security;
alter table public.application_answers enable row level security;
alter table public.application_events enable row level security;
alter table public.application_approvals enable row level security;
alter table public.notifications enable row level security;
alter table public.sync_runs enable row level security;
alter table public.audit_logs enable row level security;

-- ---------- user-owned tables: policies ----------
do $$
declare t text;
begin
  for t in select unnest(array[
    'profiles','education','skills','projects','experience','achievements',
    'certifications','preferences','documents','opportunity_sources',
    'opportunity_matches','generated_documents','applications',
    'application_answers','application_events','application_approvals',
    'notifications','sync_runs','audit_logs'
  ])
  loop
    execute format('drop policy if exists "own_select_%s" on public.%I;', t, t);
    execute format('drop policy if exists "own_insert_%s" on public.%I;', t, t);
    execute format('drop policy if exists "own_update_%s" on public.%I;', t, t);
    execute format('drop policy if exists "own_delete_%s" on public.%I;', t, t);
    execute format('create policy "own_select_%s" on public.%I for select using (auth.uid() = user_id);', t, t);
    execute format('create policy "own_insert_%s" on public.%I for insert with check (auth.uid() = user_id);', t, t);
    execute format('create policy "own_update_%s" on public.%I for update using (auth.uid() = user_id) with check (auth.uid() = user_id);', t, t);
    execute format('create policy "own_delete_%s" on public.%I for delete using (auth.uid() = user_id);', t, t);
  end loop;
end $$;

-- ---------- opportunities: readable by all authenticated ----------
drop policy if exists "opportunities_read_all" on public.opportunities;
create policy "opportunities_read_all" on public.opportunities
  for select using (auth.role() = 'authenticated');

drop policy if exists "opportunities_insert_own" on public.opportunities;
create policy "opportunities_insert_own" on public.opportunities
  for insert with check (auth.uid() = submitted_by);

drop policy if exists "opportunities_update_own" on public.opportunities;
create policy "opportunities_update_own" on public.opportunities
  for update using (auth.uid() = submitted_by) with check (auth.uid() = submitted_by);

-- ---------- opportunity_requirements: readable by authenticated ----------
drop policy if exists "opp_req_read_all" on public.opportunity_requirements;
create policy "opp_req_read_all" on public.opportunity_requirements
  for select using (auth.role() = 'authenticated');

drop policy if exists "opp_req_insert_authenticated" on public.opportunity_requirements;
create policy "opp_req_insert_authenticated" on public.opportunity_requirements
  for insert with check (auth.role() = 'authenticated');

-- ---------- auto-create profile row on signup ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (user_id, full_name, email)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', ''), new.email)
  on conflict (user_id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();