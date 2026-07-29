# CGI Camera Lab

Sunell 계열 CGI 카메라 현장 검증 도구. 프로젝트 개요·사용법은 [README.md](README.md) 참조.

## 카메라 프로토콜 정보의 출처

카메라·CGI·스트리밍 관련 사실은 **아래 원문 문서를 근거로 답할 것.** 기억이나 일반 지식으로 답하지 말 것.

```
C:\Users\SAMSUNG\Downloads\CGI Protocol Documentation-20251126 -en.docx
```

`.docx` 라 Read 로 직접 열리지 않는다. 텍스트를 뽑아서 grep 한다 (약 626KB / 27,500줄):

```bash
TMP=$(mktemp -d) && cd "$TMP"
unzip -o -q "C:/Users/SAMSUNG/Downloads/CGI Protocol Documentation-20251126 -en.docx" word/document.xml
perl -0777 -pe 's{<w:tab/>}{\t}g; s{</w:p>}{\n}g; s{<[^>]+>}{}g; s{&lt;}{<}g; s{&gt;}{>}g; s{&quot;}{"}g; s{&apos;}{'"'"'}g; s{&amp;}{\&}g;' \
  word/document.xml > cgi-protocol.txt
```

뽑은 뒤에는 `grep -n` 으로 파라미터명·엔드포인트명을 찾아 해당 줄 주변을 읽으면 된다.

### 우선순위

1. **원문 `.docx`** — 최종 근거
2. `docs/cgi-sunell.md` — 원문 발췌 요약. **원문과 어긋나면 원문이 이긴다.** 요약에 없다고 문서에 없는 게 아니다 (예: `bitRateType` 상수는 요약에 빠져 있으나 원문에 1=CBR / 2=VBR 로 정의돼 있음)
3. `shared/cgiSpec.ts` — 엔드포인트를 데이터로 선언한 곳. 구현의 기준

### 답할 때

- 원문에 근거가 있으면 **문서 절 번호**를 함께 밝힌다 (예: 2.5.1)
- 원문에 없으면 **"문서에 없음"** 이라고 명시한다. 추정으로 메우지 않는다
- 목(mock) 카메라의 동작을 실물의 사실로 말하지 않는다. 목은 문서 해석의 결과물이라 원문과 어긋날 수 있다

## 이 프로젝트의 전제

실물 장비 없이 개발하고 **출장에서 단 한 번** 실물에 붙는다. 그래서:

- 목 카메라가 기준 장비다 — 실물 없이 전 기능을 검증할 수 있어야 한다
- 문서와 실제는 다를 수 있다 — 파싱 실패로 끝내지 않고 raw 응답을 항상 노출한다
- 재시도가 없다 — 오간 요청·응답을 파일로 남긴다
- 외부망 없이 동작해야 한다 (CDN·외부 폰트 금지)

## 명령

```bash
npm run dev     # 목 + API + Vite
npm start       # 빌드된 UI 를 API 서버가 서빙 (현장용)
npm run check   # 타입 체크 + 목 자체 점검 — 커밋 전 통과 확인
```
