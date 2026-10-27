-- Self-serve restaurant signup (shared Relay number). Safe to re-run.
alter table clients add column if not exists code text;
create unique index if not exists clients_code_key on clients (code) where code is not null;

create table if not exists onboarding_applications (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  status text not null default 'pending',   -- pending | active
  business_name text not null,
  owner_phone text not null,                -- digits, e.g. 2349066107068
  data jsonb not null default '{}'::jsonb,  -- everything the form collected
  ip_hash text,
  client_id uuid,
  created_at timestamptz not null default now(),
  activated_at timestamptz
);
create index if not exists onboarding_ip_idx on onboarding_applications (ip_hash, created_at);

-- Which restaurant a customer is currently talking to on the shared number.
create table if not exists customer_routes (
  customer_phone text primary key,
  client_id uuid not null references clients(id) on delete cascade,
  updated_at timestamptz not null default now()
);
