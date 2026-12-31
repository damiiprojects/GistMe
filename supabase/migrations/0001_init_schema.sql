-- GistMe initial schema (see the GistMe App Document, section 5).
-- Apply via the Supabase SQL Editor, or `supabase db push` if you're
-- using the Supabase CLI with this repo.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- gist_cards: the AI-generated gist content itself.
-- ---------------------------------------------------------------------
create table if not exists public.gist_cards (
  id          uuid primary key default gen_random_uuid(),
  text        text not null,
  category    text not null,
  tone_tags   text[] not null default '{}',
  status      text not null default 'pending'
                check (status in ('pending', 'live', 'rejected')),
  created_at  timestamptz not null default now()
);

create index if not exists gist_cards_status_idx on public.gist_cards (status);
create index if not exists gist_cards_category_idx on public.gist_cards (category);
create index if not exists gist_cards_created_at_idx on public.gist_cards (created_at desc);

-- ---------------------------------------------------------------------
-- interactions: append-only log of every device's action on a card.
-- 'view' rows carry the dwell time; like/dislike/share are instantaneous.
-- ---------------------------------------------------------------------
create table if not exists public.interactions (
  id          bigint generated always as identity primary key,
  device_id   text not null,
  card_id     uuid not null references public.gist_cards (id) on delete cascade,
  type        text not null
                check (type in ('view', 'like', 'dislike', 'share')),
  dwell_ms    integer,
  "timestamp" timestamptz not null default now()
);

create index if not exists interactions_device_id_idx on public.interactions (device_id);
create index if not exists interactions_card_id_idx on public.interactions (card_id);
create index if not exists interactions_type_idx on public.interactions (type);

-- ---------------------------------------------------------------------
-- device_profiles: per-device taste weights, built from interactions by
-- the (phase 2) recommendation job. Not written to directly by clients.
-- ---------------------------------------------------------------------
create table if not exists public.device_profiles (
  device_id        text primary key,
  category_weights jsonb not null default '{}',
  tone_weights     jsonb not null default '{}',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create or replace function public.set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists device_profiles_set_updated_at on public.device_profiles;
create trigger device_profiles_set_updated_at
  before update on public.device_profiles
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- Row Level Security: the client only ever uses the anon key, and there
-- is no real auth (device_id is self-reported, not verified), so the
-- anon role gets the narrowest access that still lets the MVP feed work.
-- Card generation, the safety filter, and the recommendation job all run
-- with the service_role key (or a trusted backend), which bypasses RLS.
-- ---------------------------------------------------------------------
alter table public.gist_cards enable row level security;
alter table public.interactions enable row level security;
alter table public.device_profiles enable row level security;

-- Anyone can read live cards for the feed; pending/rejected stay hidden.
drop policy if exists "public can read live gist_cards" on public.gist_cards;
create policy "public can read live gist_cards"
  on public.gist_cards for select
  to anon, authenticated
  using (status = 'live');

-- Anyone can log an interaction; nobody can read, edit or delete them
-- back out through the anon key.
drop policy if exists "public can insert interactions" on public.interactions;
create policy "public can insert interactions"
  on public.interactions for insert
  to anon, authenticated
  with check (true);

-- device_profiles has no anon policies at all: only the service role
-- (the recommendation job) reads or writes it.
