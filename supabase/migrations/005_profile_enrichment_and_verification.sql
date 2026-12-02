-- Extend the user-owned profile for application preparation without storing
-- government IDs, bank details, caste/disability records, or family income data.
alter table public.profiles
  add column if not exists birth_date date,
  add column if not exists gender text,
  add column if not exists nationality text,
  add column if not exists permanent_address text,
  add column if not exists current_address text,
  add column if not exists postal_code text,
  add column if not exists district text,
  add column if not exists college_email text,
  add column if not exists personal_website text,
  add column if not exists coding_profiles jsonb not null default '{}'::jsonb,
  add column if not exists social_links jsonb not null default '{}'::jsonb,
  add column if not exists research_interests text,
  add column if not exists research_experience text,
  add column if not exists leadership_experience text,
  add column if not exists event_organisation_experience text,
  add column if not exists public_speaking_experience text,
  add column if not exists community_experience text;

alter table public.education
  add column if not exists current_semester smallint,
  add column if not exists class_rank text,
  add column if not exists attendance_percentage numeric,
  add column if not exists backlog_details text,
  add column if not exists college_aicte_id text;

alter table public.projects
  add column if not exists team_details text,
  add column if not exists testing_report_url text,
  add column if not exists project_metrics text;

alter table public.preferences
  add column if not exists preferred_roles text[] not null default '{}',
  add column if not exists preferred_locations text[] not null default '{}',
  add column if not exists joining_availability text,
  add column if not exists availability_start date,
  add column if not exists preferred_institutions text[] not null default '{}',
  add column if not exists faculty_preferences text,
  add column if not exists academic_calendar text,
  add column if not exists work_authorisation text;

alter table public.opportunity_matches
  add column if not exists eligibility_verified_at timestamptz;

alter table public.opportunities
  add column if not exists target_group text,
  alter column availability_status set default 'needs_review';

alter table public.documents
  add column if not exists document_category text;
