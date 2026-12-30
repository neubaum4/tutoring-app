-- =====================================================================
-- 학생 6자리 입장 코드 연결 RPC + Storage 비공개 권한 정책
-- Supabase SQL Editor에 붙여넣고 Run 눌러 주세요!
-- =====================================================================

-- 1) 학생이 입장 코드로 본인 계정을 안전하게 연결하는 함수
create or replace function public.claim_student_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.students%rowtype;
  v_norm text := upper(trim(coalesce(p_code, '')));
begin
  if v_uid is null then
    raise exception '로그인이 필요해요.';
  end if;
  if v_norm = '' then
    raise exception '입장 코드를 입력해 주세요.';
  end if;

  select * into v_row from public.students where join_code = v_norm limit 1;
  if not found then
    raise exception '입장 코드를 찾을 수 없어요. 선생님께 다시 확인해 주세요.';
  end if;
  if v_row.linked_user_id is not null and v_row.linked_user_id <> v_uid then
    raise exception '이미 다른 학생 계정으로 연결된 코드예요.';
  end if;

  update public.students
    set linked_user_id = v_uid
    where id = v_row.id
    returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

grant execute on function public.claim_student_code(text) to authenticated;

-- 2) 숙제 파일 저장소(homework-files) 접근 권한: 선생님 & 연결된 학생 본인만 허용
drop policy if exists "homework_files_insert" on storage.objects;
create policy "homework_files_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'homework-files'
    and exists (
      select 1 from public.students s
      where s.id::text = split_part(name, '/', 1)
        and (s.owner_id = auth.uid() or s.linked_user_id = auth.uid())
    )
  );

drop policy if exists "homework_files_select" on storage.objects;
create policy "homework_files_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'homework-files'
    and exists (
      select 1 from public.students s
      where s.id::text = split_part(name, '/', 1)
        and (s.owner_id = auth.uid() or s.linked_user_id = auth.uid())
    )
  );

drop policy if exists "homework_files_delete" on storage.objects;
create policy "homework_files_delete" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'homework-files'
    and exists (
      select 1 from public.students s
      where s.id::text = split_part(name, '/', 1)
        and (s.owner_id = auth.uid() or s.linked_user_id = auth.uid())
    )
  );
