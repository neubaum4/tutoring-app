-- =====================================================================
-- 과외 숙제했어요? (무료 PWA 버전) — Supabase PostgreSQL 스키마
-- 무료 티어: DB 500MB, 파일 스토리지 1GB, 월간 활성 사용자 50,000명 무료
-- =====================================================================

create table if not exists public.students (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  subject text not null default '',
  goal text not null default '',
  memo text not null default '',
  color text not null default '#007AFF',
  join_code text not null unique,
  linked_user_id uuid unique references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.daily_items (
  id bigint generated always as identity primary key,
  student_id bigint not null references public.students(id) on delete cascade,
  title text not null,
  sort_order int not null default 1,
  active boolean not null default true,
  only_date date null,
  created_at timestamptz not null default now()
);

create table if not exists public.daily_logs (
  id bigint generated always as identity primary key,
  student_id bigint not null references public.students(id) on delete cascade,
  item_id bigint not null references public.daily_items(id) on delete cascade,
  log_date date not null,
  stamped boolean not null default false,
  status text not null default 'stamped', -- 'stamped' | 'checked' | 'redo'
  note text not null default '',
  stamped_at timestamptz null,
  checked_at timestamptz null,
  unique (item_id, log_date)
);

create table if not exists public.daily_attachments (
  id bigint generated always as identity primary key,
  log_id bigint not null references public.daily_logs(id) on delete cascade,
  student_id bigint not null references public.students(id) on delete cascade,
  uploaded_by_role text not null, -- 'owner' | 'member'
  filename text not null,
  mime_type text not null,
  size_bytes int not null,
  storage_path text not null, -- Supabase Storage bucket 'homework-files'
  created_at timestamptz not null default now()
);

create table if not exists public.lessons (
  id bigint generated always as identity primary key,
  student_id bigint not null references public.students(id) on delete cascade,
  lesson_date date not null,
  start_time text not null default '',
  duration_min int not null default 60,
  topic text not null default '',
  status text not null default 'scheduled', -- 'scheduled' | 'done' | 'canceled'
  notes text not null default '',
  series_id text null,
  session_no int null check (session_no between 1 and 8),
  created_at timestamptz not null default now()
);

create table if not exists public.grades (
  id bigint generated always as identity primary key,
  student_id bigint not null references public.students(id) on delete cascade,
  category text not null check (category in ('school', 'mock')),
  exam_name text not null,
  exam_date date not null,
  score numeric(4,1) null check (score between 0 and 100),
  grade_level int null check (grade_level between 1 and 9),
  comment text not null default '',
  created_at timestamptz not null default now()
);

-- =====================================================================
-- Row Level Security (학생 간 정보 완전 격리)
-- =====================================================================
alter table public.students enable row level security;
alter table public.daily_items enable row level security;
alter table public.daily_logs enable row level security;
alter table public.daily_attachments enable row level security;
alter table public.lessons enable row level security;
alter table public.grades enable row level security;

-- 선생님(owner): 본인 학생 전체 접근
create policy "owner_manage_students" on public.students
  for all using (auth.uid() = owner_id) with check (auth.uid() = owner_id);

-- 학생(member): 본인 레코드만 조회
create policy "student_read_self" on public.students
  for select using (auth.uid() = linked_user_id);

-- 나머지 테이블: 학생 본인의 student_id 또는 선생님(owner_id)만 허용
create policy "daily_items_access" on public.daily_items
  for all using (
    exists (
      select 1 from public.students s
      where s.id = daily_items.student_id
        and (s.owner_id = auth.uid() or s.linked_user_id = auth.uid())
    )
  );

create policy "daily_logs_access" on public.daily_logs
  for all using (
    exists (
      select 1 from public.students s
      where s.id = daily_logs.student_id
        and (s.owner_id = auth.uid() or s.linked_user_id = auth.uid())
    )
  );

create policy "daily_attachments_access" on public.daily_attachments
  for all using (
    exists (
      select 1 from public.students s
      where s.id = daily_attachments.student_id
        and (s.owner_id = auth.uid() or s.linked_user_id = auth.uid())
    )
  );

create policy "lessons_access" on public.lessons
  for all using (
    exists (
      select 1 from public.students s
      where s.id = lessons.student_id
        and (s.owner_id = auth.uid() or s.linked_user_id = auth.uid())
    )
  );

create policy "grades_access" on public.grades
  for select using (
    exists (
      select 1 from public.students s
      where s.id = grades.student_id
        and (s.owner_id = auth.uid() or s.linked_user_id = auth.uid())
    )
  );

create policy "grades_owner_write" on public.grades
  for all using (
    exists (
      select 1 from public.students s
      where s.id = grades.student_id and s.owner_id = auth.uid()
    )
  ) with check (
    exists (
      select 1 from public.students s
      where s.id = grades.student_id and s.owner_id = auth.uid()
    )
  );
