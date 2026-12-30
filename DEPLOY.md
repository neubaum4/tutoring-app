# 과외 숙제했어요? — 0원 웹앱(PWA) 배포 가이드

피클 설치 없이, **애플 연회비($99) 0원**으로 학생들 아이폰 홈 화면에 앱 아이콘을 설치해서 쓸 수 있는 패키지입니다.

## 폴더 구성
- `index.html` — PWA 메타태그·서비스워커·로컬 저장소가 포함된 독립 웹앱 본체
- `manifest.json` — 아이폰/안드로이드 '홈 화면에 추가' 설정
- `sw.js` — 오프라인 캐시용 서비스워커
- `icon.svg` — 직접 그리신 '과외 / 일정 / 숙제 + 연필' 아이콘
- `schema.sql` — 여러 기기(선생님 ↔ 학생) 실시간 동기화용 Supabase 무료 DB 설계도

## 1단계: 무료 웹 주소 만들기 (5분, 0원)
1. [GitHub](https://github.com)에 가입하고 새 저장소(`tutoring-app`)를 만듭니다.
2. 이 폴더의 `index.html`, `manifest.json`, `sw.js`, `icon.svg`를 업로드합니다.
3. 저장소 `Settings → Pages → Branch: main` 선택 후 `Save`를 누릅니다.
   - 또는 [Vercel](https://vercel.com) / [Cloudflare Pages](https://pages.cloudflare.com)에 폴더를 드래그해도 즉시 `https://...` 주소가 생깁니다.

## 2단계: 아이폰 홈 화면에 추가 (피클 설치 불필요!)
1. 생성된 `https://...` 주소를 **아이폰 Safari**에서 엽니다.
2. 하단 **공유(↑) 버튼 → '홈 화면에 추가' → '추가'**를 누릅니다.
3. 홈 화면에 **'과외숙제'** 아이콘이 생기고, 누르면 주소창 없는 **전체 화면 앱**처럼 열립니다!

## 3단계: 선생님 ↔ 학생 실시간 연동 (선택, 0원)
현재 `index.html`은 브라우저 단독 저장(`localStorage`)으로 바로 동작합니다.  
**학생이 올린 숙제가 선생님 폰에도 실시간으로 보이게** 하려면:
1. [Supabase](https://supabase.com)에서 무료 프로젝트를 만듭니다 (DB 500MB · 스토리지 1GB 무료).
2. `SQL Editor`에서 이 폴더의 `schema.sql` 전체를 복사해 실행합니다.
3. `Storage`에서 `homework-files` 버킷(비공개)을 만듭니다.
4. 이후 Supabase `Project URL`과 `anon key`를 저에게 알려 주시면, `index.html`의 `api()` 호출을 Supabase 클라이언트와 연결해 완성본으로 마무리해 드릴게요!
