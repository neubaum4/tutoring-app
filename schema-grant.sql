-- =====================================================================
-- Supabase 최신 버전 테이블·시퀀스 권한 부여 (학생별 RLS 비공개 규칙은 그대로 유지!)
-- Supabase SQL Editor에 붙여넣고 Run 눌러 주세요.
-- =====================================================================

grant usage on schema public to authenticated;

grant select, insert, update, delete on
  public.students,
  public.daily_items,
  public.daily_logs,
  public.daily_attachments,
  public.lessons,
  public.grades
to authenticated;

grant usage, select on all sequences in schema public to authenticated;
