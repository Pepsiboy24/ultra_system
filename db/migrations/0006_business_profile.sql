-- Business profile fields editable from the owner dashboard. Safe to re-run.
alter table clients add column if not exists address   text;
alter table clients add column if not exists opens_at  text;   -- "HH:MM", e.g. 08:00
alter table clients add column if not exists closes_at text;   -- "HH:MM", e.g. 21:00
