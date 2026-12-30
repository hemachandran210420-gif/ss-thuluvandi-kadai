create table public.shop_state (
  id smallint primary key default 1 check (id = 1),
  state jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.shop_state enable row level security;
revoke all on table public.shop_state from anon, authenticated;
grant select, insert, update on table public.shop_state to postgres;
