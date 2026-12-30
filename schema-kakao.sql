-- Run once in Supabase SQL Editor for KakaoTalk "나에게 보내기" notifications
create table if not exists public.kakao_tokens (
  id int primary key check (id = 1),
  access_token text not null,
  refresh_token text not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

alter table public.kakao_tokens enable row level security;

-- Lock down from browser clients; Edge Function uses service_role
revoke all on table public.kakao_tokens from anon, authenticated;
grant all on table public.kakao_tokens to service_role;
