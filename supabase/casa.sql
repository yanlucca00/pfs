-- PFS V2.5: Casa compartilhada (contas de casa + lista de compras).
-- Cole tudo no Supabase › SQL Editor › New query › Run. Pode rodar mais de uma vez.
-- Os dados da casa também são criptografados no aparelho, com a SENHA DA CASA.
-- Só quem está em "members" (por e-mail de login) consegue ler ou alterar a linha.
create table if not exists public.households (
  id         uuid primary key default gen_random_uuid(),
  members    text[] not null,             -- e-mails de login, em minúsculas
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  salt       text not null,
  iv         text not null,
  data       text not null,               -- criptografado (AES-256-GCM)
  fmt        text not null default 'gz1',
  version    bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.households enable row level security;

drop policy if exists "house_select_member" on public.households;
drop policy if exists "house_insert_creator" on public.households;
drop policy if exists "house_update_member" on public.households;
drop policy if exists "house_delete_creator" on public.households;
create policy "house_select_member" on public.households for select to authenticated
  using (lower((select auth.jwt()) ->> 'email') = any(members));
create policy "house_insert_creator" on public.households for insert to authenticated
  with check (created_by = (select auth.uid()) and lower((select auth.jwt()) ->> 'email') = any(members));
create policy "house_update_member" on public.households for update to authenticated
  using (lower((select auth.jwt()) ->> 'email') = any(members))
  with check (lower((select auth.jwt()) ->> 'email') = any(members));
create policy "house_delete_creator" on public.households for delete to authenticated
  using (created_by = (select auth.uid()));

revoke all on public.households from anon;
grant select, insert, update, delete on public.households to authenticated;
