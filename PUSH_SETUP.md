# iOS 잠금화면 푸시 알림(Web Push) 설정 가이드 (0원)

앱 쪽(`sw.js`, `🔔 알림 켜기` 버튼, `VAPID 공개 키`, `supabase-edge-push/index.ts`)은 모두 준비되어 있습니다.
아래 3단계만 한 번 해 주시면 **매일 저녁 8시(한국 시간) 미완료 숙제가 있는 학생에게만** 아이폰 잠금화면 푸시 알림이 자동 발송됩니다.

## 1단계: `schema-push.sql` 실행
Supabase SQL Editor(`https://supabase.com/dashboard/project/oeucvrhptzvzyjhlcoye/sql/new`)에서 `schema-push.sql` 내용을 붙여넣고 **Run** 클릭.

## 2단계: Supabase Edge Function 배포 & 비밀 키 등록
1. Supabase 대시보드 → **Edge Functions** → **Deploy a new function**
   - 이름: `send-homework-reminders`
   - 코드: `supabase-edge-push/index.ts` 내용 전체 붙여넣기
   - **Verify JWT** 옵션 끄기 (Cron에서 호출할 수 있도록)
2. **Project Settings → Edge Functions → Secrets**에 아래 3개 추가:
   - `VAPID_PUBLIC_KEY`: 채팅으로 안내드린 공개 키
   - `VAPID_PRIVATE_KEY`: 채팅으로 안내드린 비밀 키 (**절대 GitHub에 올리지 마세요!**)
   - `VAPID_SUBJECT`: `mailto:본인이메일@example.com`

## 3단계: 매일 저녁 8시 자동 실행(Cron) 등록
Supabase SQL Editor에서 아래 SQL 실행 (UTC 11:00 = 한국 시간 20:00):
```sql
select cron.schedule(
  'homework-reminder-8pm-kst',
  '0 11 * * *',
  $$
  select net.http_post(
    url := 'https://oeucvrhptzvzyjhlcoye.supabase.co/functions/v1/send-homework-reminders',
    headers := '{"Content-Type":"application/json"}'::jsonb,
    body := '{}'::jsonb
  );
  $$
);
```

## 학생 사용 방법
1. 아이폰 Safari에서 `https://neubaum4.github.io/tutoring-app/` 열기 → **공유(↑) → '홈 화면에 추가'**
2. 홈 화면 아이콘으로 열고 **학생** 로그인 + 6자리 코드 입력
3. 화면 오른쪽 아래 **`🔔 알림 켜기`** 누르고 **허용** 선택!
