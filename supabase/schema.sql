-- PFS: cofre criptografado por usuário.
-- Cole tudo no Supabase › SQL Editor › New query › Run. Pode rodar mais de uma vez.
create table if not exists public.vaults (
  user_id    uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  salt       text not null,               -- sal da derivação da chave (não é segredo)
  iv         text not null,               -- vetor da criptografia (não é segredo)
  data       text not null,               -- dados criptografados (AES-256-GCM)
  fmt        text not null default 'gz1',
  version    bigint not null default 1,   -- controle de conflito entre aparelhos
  updated_at timestamptz not null default now()
);

alter table public.vaults enable row level security;

drop policy if exists "vault_select_own" on public.vaults;
drop policy if exists "vault_insert_own" on public.vaults;
drop policy if exists "vault_update_own" on public.vaults;
drop policy if exists "vault_delete_own" on public.vaults;
create policy "vault_select_own" on public.vaults for select to authenticated using ((select auth.uid()) = user_id);
create policy "vault_insert_own" on public.vaults for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "vault_update_own" on public.vaults for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "vault_delete_own" on public.vaults for delete to authenticated using ((select auth.uid()) = user_id);

revoke all on public.vaults from anon;
grant select, insert, update, delete on public.vaults to authenticated;
