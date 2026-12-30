-- =====================================================================
-- 과외숙제했나요? — iOS 잠금화면 푸시 알림 구독 테이블 + 권한
-- Supabase SQL Editor에 붙여넣고 Run 눌러 주세요!
-- =====================================================================

create table if not exists public.push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  student_id bigint null references public.students(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.push_subscriptions enable row level security;

drop policy if exists "push_sub_self" on public.push_subscriptions;
create policy "push_sub_self" on public.push_subscriptions
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant select, insert, update, delete on public.push_subscriptions to authenticated;
grant usage, select on sequence public.push_subscriptions_id_seq to authenticated;
