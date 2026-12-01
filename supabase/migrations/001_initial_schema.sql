-- OpportunityOS — Initial schema
create extension if not exists "pgcrypto";

-- ============ profiles ============
create table public.profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade unique,
  full_name text,
  email text,
  phone text,
  city text,
  state text,
  country text,
  linkedin_url text,
  github_url text,
  portfolio_url text,
  other_links jsonb default '[]'::jsonb,
  summary text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============ education ============
create table public.education (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  institution text not null,
  degree text,
  branch text,
  start_year int,
  end_year int,
  cgpa numeric,
  graduation_date date,
  achievements text,
  created_at timestamptz not null default now()
);

-- ============ skills ============
create table public.skills (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  category text,
  name text not null,
  proficiency text,
  evidence text,
  created_at timestamptz not null default now()
);

-- ============ projects ============
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  category text,
  description text,
  problem text,
  solution text,
  architecture text,
  technologies text[] default '{}',
  contribution text,
  results text,
  github_url text,
  live_url text,
  documentation_url text,
  demo_url text,
  screenshots jsonb default '[]'::jsonb,
  start_date date,
  end_date date,
  skills_demonstrated text[] default '{}',
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============ experience ============
create table public.experience (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  company text not null,
  position text,
  type text,
  start_date date,
  end_date date,
  current boolean default false,
  responsibilities text,
  achievements text,
  skills_used text[] default '{}',
  reference_url text,
  created_at timestamptz not null default now()
);

-- ============ achievements ============
create table public.achievements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  type text,
  issuer text,
  date date,
  description text,
  url text,
  created_at timestamptz not null default now()
);

-- ============ certifications ============
create table public.certifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  provider text,
  completion_date date,
  certificate_url text,
  credential_id text,
  created_at timestamptz not null default now()
);

-- ============ preferences ============
create table public.preferences (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade unique,
  categories text[] default '{}',
  countries text[] default '{}',
  remote_preference text default 'any',
  willing_to_relocate boolean default true,
  min_stipend numeric,
  salary_expectation text,
  weekly_hours text,
  internship_duration text,
  notes text,
  created_at timestamptz not null default now()
);

-- ============ documents ============
create table public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  type text,
  size bigint default 0,
  storage_path text not null,
  created_at timestamptz not null default now()
);

-- ============ opportunity_sources ============
create table public.opportunity_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  integration_type text not null default 'manual',
  config jsonb default '{}'::jsonb,
  enabled boolean not null default true,
  last_synced_at timestamptz,
  last_error text,
  records_count int default 0,
  created_at timestamptz not null default now()
);

-- ============ opportunities ============
create table public.opportunities (
  id uuid primary key default gen_random_uuid(),
  submitted_by uuid references auth.users(id) on delete set null,
  source_id uuid references public.opportunity_sources(id) on delete set null,
  title text not null,
  organization text,
  category text,
  country text,
  location text,
  remote boolean default false,
  description text,
  source_url text,
  application_url text,
  published_date date,
  deadline date,
  eligibility_requirements text,
  education_requirements text,
  required_skills text[] default '{}',
  experience_requirements text,
  required_documents text[] default '{}',
  benefits text,
  compensation text,
  application_method text,
  external_id text,
  discovered_at timestamptz default now(),
  last_verified_at timestamptz,
  availability_status text default 'open',
  created_at timestamptz not null default now()
);
create unique index opportunities_canonical_url_idx on public.opportunities (lower(coalesce(application_url, source_url, '')));

-- ============ opportunity_requirements ============
create table public.opportunity_requirements (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  type text,
  description text,
  mandatory boolean default true,
  created_at timestamptz not null default now()
);

-- ============ opportunity_matches ============
create table public.opportunity_matches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  opportunity_id uuid not null references public.opportunities(id) on delete cascade,
  score int not null default 0,
  eligibility_status text not null default 'insufficient_information',
  matching_qualifications jsonb default '[]'::jsonb,
  missing_qualifications jsonb default '[]'::jsonb,
  relevant_projects jsonb default '[]'::jsonb,
  relevant_skills jsonb default '[]'::jsonb,
  potential_problems jsonb default '[]'::jsonb,
  recommendation text,
  explanation text,
  computed_at timestamptz not null default now(),
  unique (user_id, opportunity_id)
);

-- ============ generated_documents ============
create table public.generated_documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  opportunity_id uuid references public.opportunities(id) on delete set null,
  application_id uuid,
  type text not null,
  title text,
  content text,
  content_json jsonb,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============ applications ============
create table public.applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  opportunity_id uuid references public.opportunities(id) on delete set null,
  status text not null default 'drafting',
  selected_resume_id uuid references public.generated_documents(id) on delete set null,
  cover_letter_id uuid references public.generated_documents(id) on delete set null,
  submission_method text,
  submitted_at timestamptz,
  confirmation_reference text,
  interview_date timestamptz,
  follow_up_date date,
  approved_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============ application_answers ============
create table public.application_answers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  application_id uuid not null references public.applications(id) on delete cascade,
  question text not null,
  answer text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ============ application_events ============
create table public.application_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  application_id uuid not null references public.applications(id) on delete cascade,
  type text not null,
  payload jsonb default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- ============ application_approvals ============
create table public.application_approvals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  application_id uuid not null references public.applications(id) on delete cascade,
  decision text not null,
  notes text,
  approved_at timestamptz not null default now()
);

-- ============ notifications ============
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text,
  title text not null,
  body text,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

-- ============ sync_runs ============
create table public.sync_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_id uuid references public.opportunity_sources(id) on delete set null,
  status text not null default 'running',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  records_found int default 0,
  records_new int default 0,
  error text
);

-- ============ audit_logs ============
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  action text not null,
  entity text,
  entity_id uuid,
  payload jsonb default '{}'::jsonb,
  created_at timestamptz not null default now()
);