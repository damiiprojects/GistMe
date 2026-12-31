-- Each gist card now carries its own separate "hook": a short teaser
-- shown on the first swipe panel to get someone to keep reading, distinct
-- from the full gist text itself (which always lives from panel 2 on).
-- Nullable so existing rows (seeded before this column existed) keep
-- working -- the frontend falls back to a derived teaser when it's null.
alter table public.gist_cards add column if not exists hook text;
