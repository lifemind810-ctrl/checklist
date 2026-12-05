# 오늘 할 일 (체크리스트)

할 일을 정리하는 체크리스트 웹앱입니다. 애니메이션·효과음·다크 모드를 지원하고, 로그인하면 할 일이 Supabase에 저장되어 어느 기기에서나 이어집니다.

## 구성

- `index.html`, `style.css`, `app.js`: 화면과 동작 (빌드 과정 없는 정적 사이트)
- `config.js`: Supabase 주소와 공개용(publishable) 키
- `supabase/schema.sql`: `todos` 표와 보안 규칙(로그인한 본인 데이터만 읽고 쓰기)

## 배포

GitHub에 올리면 Vercel이 자동으로 다시 배포합니다.
