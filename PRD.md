# PRD: 창발모델 (Project Emergent) — 자기진화형 슈퍼에이전틱 브라우저

- **문서 버전:** v1.0 (실행형 PRD)
- **작성일:** 2026-11-30
- **상태:** 초안 확정 (Phase 1 MVP 개발 착수 기준)
- **대상 플랫폼:** Desktop (macOS 우선, Windows/Linux 확장)

---

## 1. 제품 비전 및 배경 (Executive Summary & Vision)

### 1.1 한 줄 정의
> **사용자가 브라우저 안에서 말로 요구(바이브 코딩)하면, AI 에이전트가 실행 중인 브라우저의 UI·웹페이지·자동화·OS 연동을 실시간으로 코딩해 덧붙여 주고, 쌓인 기능(`Gene`)들이 서로 결합해 사용자만의 궁극의 브라우저로 진화하는 자기진화형(Self-Evolving) 슈퍼에이전틱 브라우저.**

### 1.2 해결하려는 문제
1. **고정된 브라우저의 한계:** 사용자는 하루의 대부분을 브라우저에서 보내지만, 브라우저의 UI·탭 관리·워크플로우는 제조사가 정해둔 틀에 갇혀 있다.
2. **확장프로그램 생태계의 마찰:** 원하는 작은 기능 하나를 쓰기 위해 스토어를 뒤지고, 보안이 불투명한 확장프로그램을 설치하거나, 직접 개발·빌드·재로딩해야 한다.
3. **기존 AI 브라우저의 일회성:** 기존 AI 브라우저는 사이드바 챗봇, 페이지 요약, 일회성 결과물 생성에 머물며, 사용자의 피드백이 **브라우저 자체의 영구적 기능 진화**로 축적되지 않는다.

### 1.3 시장 경쟁 구도 및 차별화 포지셔닝

| 제품 / 프로젝트 | 강점 | 한계 | 창발모델의 차별점 |
|---|---|---|---|
| **Arc (Boosts) / Dia** | 웹페이지 CSS·JS 개조, 탭 문맥 AI 스킬 | 브라우저 자체의 UI·구조(크롬/탭바/레이아웃) 개조 불가 | 브라우저 UI 자체까지 실시간 변이 |
| **Google Disco (GenTabs) / Opera Neon** | 탭 기반 즉석 미니앱 생성, 웹 조작, MCP 연동 | 일회성 탭·아티팩트 중심, 누적·조합(창발) 구조 부재 | 기능이 `Gene`으로 영구 축적·공유·상호 합성 |
| **Perplexity Comet / Fellou** | 에이전트 기반 웹 탐색·자동화 워크플로우 | 정적인 브라우저 위에 자동화만 얹은 형태 | 브라우징 에이전트 + 자기수정 메타 에이전트 통합 |
| **Nyxt Browser** | Common Lisp 라이브 런타임으로 코어까지 실시간 재작성 | Lisp 코딩이 필수인 극소수 해커 전용 | **자연어 바이브 코딩**으로 누구나 자기수정 가능 |

**핵심 포지셔닝:** *Nyxt의 극한 자기수정 철학 + 바이브 코딩 UX + 슈퍼에이전트(웹 조작·능동 제안·MCP) + Gene 모듈 창발 생태계*.

### 1.4 타겟 사용자 (Progressive Disclosure)
- **기본 레이어 (누구나 — 지식노동자·리서처·크리에이터):** 코딩 지식 없이 요소 클릭 + 자연어 대화만으로 브라우저 UI, 사이트 개조, 반복 작업 자동화를 즉석에서 생성해 사용.
- **심화 레이어 (개발자·파워유저·빌더):** 생성된 `Gene`의 실제 코드(TypeScript/React)를 진화 스튜디오에서 열람·직접 편집하고, MCP 서버·로컬 셸·코어 셸 변이(Tier 2)까지 제어.

---

## 2. 핵심 개념 및 멘탈 모델 (Core Concepts)

### 2.1 바이브 진화 루프 (Vibe-Evolution Loop)
사용자의 한 문장 요청이 실행 중인 브라우저의 실제 기능으로 반영되는 6단계 폐루프:
1. **Intent Capture:** 요소 선택(Point-and-Vibe) 또는 자연어 지시 + 현재 브라우저/탭/DOM 컨텍스트 자동 수집
2. **Planning & Risk Classification:** 변경 범위(Tier 1 모듈 vs Tier 2 코어 셸)와 필요 권한(Level 0/1/2) 분류
3. **Code Generation:** 메타 코딩 에이전트가 `Gene` 코드(또는 셸 패치) 작성
4. **Automated Verification:** 정적 타입체크(`tsc`), 번들링, 샌드박스 스모크 테스트 자동 실행 (실패 시 최대 3회 자가 수정)
5. **Snapshot & Live Hot-Swap:** 로컬 Git 타임머신 스냅샷 생성 후, 실행 중인 브라우저에 무중단 반영(HMR)
6. **Health Watchdog:** 적용 직후 렌더러 크래시/예외 감시 → 이상 시 3초 내 직전 스냅샷으로 자동 롤백

### 2.2 `Gene` (기능 단위 모듈)
브라우저에 덧붙여지는 모든 커스텀 기능의 표준 단위. 하나의 `Gene`은 다음 4가지 능력을 단독 또는 복합으로 가질 수 있다.
- **UI Gene:** 브라우저 크롬 UI 슬롯 교체·추가 (예: 프로젝트별 수직 탭바, 플로팅 커맨드 독, 커스텀 새 탭 대시보드)
- **Web Gene:** 특정/전체 URL 패턴에 주입되는 DOM/CSS/JS 개조 (예: 유튜브 타임스탬프 요약 패널, 사이트 광고/노이즈 제거)
- **Agent Gene:** CDP/Playwright 기반 멀티탭 탐색·클릭·수집·자동화 워크플로우 (예: 매일 아침 뉴스 5곳 AI 요약 수집)
- **System/MCP Gene:** 로컬 파일시스템, 터미널, 외부 MCP 서버, 네트워크 훅과 연결되는 확장 능력

### 2.3 창발적 합성 (Emergent Composition)
각 `Gene`은 표준 이벤트 버스(`EmergentBus`)와 능력 레지스트리(`CapabilityRegistry`)에 자신의 입출력 인터페이스를 선언한다.
- 사용자가 새로운 복합 요청을 하면 에이전트가 처음부터 다시 짜지 않고 **기존에 설치된 Gene들의 능력을 연결·합성**해 상위 기능을 창발적으로 생성한다. (예: `수직 탭바 Gene` + `페이지 요약 Gene` + `로컬 마크다운 저장 Gene` → *"프로젝트 그룹 전체를 한 번에 리서치 노트로 묶는 버튼"* 자동 생성)

### 2.4 3계층 자기수정 모델 (3-Tier Hybrid Self-Modification)

| 계층 | 역할 | AI 수정 가능 여부 | 적용 속도 | 장애 시 복구 |
|---|---|---|---|---|
| **Tier 0: 불변 세이프 커널 (Immutable Bootloader)** | 앱 부팅, 크래시 워치독, Git 타임머신/롤백, 권한 승인 게이트, Safe Mode 복구 채팅창 | **불가 (절대 보호)** | - | 최후의 안전망 (벽돌 원천 차단) |
| **Tier 1: 핫스왑 Gene 레이어 (평소 90%)** | UI 슬롯/위젯, 웹페이지 개조, 에이전트 자동화, MCP 도구 | **자유 생성·수정** | **5~10초 (무중단 HMR)** | 해당 Gene 즉시 격리·비활성화 |
| **Tier 2: 코어 셸 변이 레이어 (깊은 개조 10%)** | 브라우저 UI 셸 전체 구조, 단축키 엔진, 메인 프로세스 확장 훅 등 근본 구조 변이 | **조건부 수정 (브랜치 검증 후)** | **15~30초 (안전 재적용)** | Tier 0가 직전 정상 Git 커밋으로 자동 롤백 |

---

## 3. 사용자 경험(UX) 및 3대 핵심 인터페이스

### 3.1 ① 요소 선택형 바이브 코딩 (Point-and-Vibe / Inspect-to-Evolve)
- **진입:** 브라우저 상단/플로팅 `Evolve` 버튼 또는 단축키(`Cmd+Shift+E`)로 **진화 선택 모드** 진입.
- **동작:** 마우스를 브라우저 UI 영역(탭바, 주소창, 사이드바, 빈 툴바)이나 웹페이지 내 특정 DOM 요소 위에 올리면 영역이 하이라이트됨.
- **지시:** 영역 클릭 시 인라인 프롬프트 팝오버가 뜨고, 사용자는 자연어로 바로 지시 (예: *"여기 수직 탭바로 바꾸고 프로젝트별로 자동 분류해줘"*).
- **피드백:** 스트리밍 진행 상태(`설계 중 → 코딩 중 → 검증 중 → 적용 완료`) 표시 후, 화면이 즉시 변화. 바로 옆에 `[되돌리기] [수정 요청] [코드 보기]` 액션 바 제공.

### 3.2 ② 진화 스튜디오 (Evolution Studio Tab)
브라우저 내장 전용 탭(`emergent://studio`)으로, 진화의 관제탑 역할.
- **내 Gene 라이브러리:** 활성/비활성 토글, 적용 대상(UI/도메인/전역), 권한 등급 배지, 자연어로 추가 개선하기, 소스코드 열람 및 직접 편집(내장 Monaco 에디터).
- **타임머신 (Evolution History):** 브라우저가 진화해 온 Git 커밋 타임라인. 각 시점별 변경 요약·스크린샷 미리보기 및 **원클릭 시점 복원**.
- **Gene 공유 & 가져오기:** 개별 Gene을 `.gene.json` / `.gene.zip` 번들 또는 공유 링크로 내보내기(Export) 및 타인의 Gene 설치(Import 시 권한/코드 보안 요약 자동 검사).
- **창발 맵 (Emergence Graph — P1/P2):** 설치된 Gene들 간의 이벤트·데이터 연결 관계를 시각화하고 조합 제안.

### 3.3 ③ 능동적 인라인 제안 (Proactive Evolution Cards)
- 로컬 행동 관찰 에이전트가 반복 패턴이나 마찰(예: 탭 15개 이상 열림, 같은 사이트에서 반복 복사/붙여넣기, 매번 특정 팝업 닫기)을 감지.
- 브라우징을 방해하지 않는 우측 하단 비침습적 토스트 카드로 제안:
  > *"열린 탭이 18개예요. 주제별로 자동 정리되는 수직 탭바를 만들어 붙여드릴까요?"* `[지금 만들기]` `[나중에]` `[이 제안 끄기]`

### 3.4 사용자 진화 플로우 (Mermaid)

```mermaid
flowchart LR
    A["사용자 트리거<br/>(요소 클릭 / 스튜디오 / 능동 제안 수락)"] --> B["컨텍스트 수집<br/>(선택 요소, 열린 탭, 기존 Gene 목록)"]
    B --> C["메타 에이전트 계획<br/>(Tier 1 vs Tier 2 & 권한 등급 판정)"]
    C --> D{"Level 2 고위험<br/>권한 필요?"}
    D -- "예" --> E["권한 승인 모달<br/>(접근 범위·액션 명시)"]
    E -- "거부" --> F["취소 / 대안 제안"]
    E -- "승인" --> G["코드 생성 & 정적/스모크 검증"]
    D -- "아니오 (Level 0/1)" --> G
    G -- "검증 실패 (최대 3회)" --> G
    G -- "통과" --> H["Git 타임머신 스냅샷 커밋"]
    H --> I["실시간 핫스왑 적용 (HMR)"]
    I --> J{"워치독 정상?"}
    J -- "예" --> K["적용 완료 & 피드백 바 표시"]
    J -- "크래시/오류" --> L["Tier 0 자동 롤백 (< 3초)"]
```

---

## 4. 기능 요구사항 상세 (Functional Requirements)

우선순위 기준: **P0 (Phase 1 MVP 필수)** / **P1 (Phase 2 핵심 확장)** / **P2 (Phase 3 완성·생태계)**

### 4.1 기본 브라우저 코어 (Browser Shell Core)
- **[P0]** Chromium `WebContentsView` 기반 멀티탭 브라우징 (주소창, 뒤로/앞으로, 새로고침, 북마크, 히스토리, 쿠키/세션 영속화, DevTools 열기).
- **[P0]** **슬롯 기반 개방형 UI 셸 (Slotted Malleable Shell):** 브라우저 크롬의 모든 영역(`top-bar`, `left-rail`, `right-rail`, `bottom-bar`, `tab-strip`, `overlay`, `new-tab`)이 교체·확장 가능한 React 슬롯으로 구성되어 Gene이 즉석에서 렌더링을 대체하거나 추가 가능.
- **[P0]** 요소 선택형 오버레이(Inspector Layer): 브라우저 React UI 컴포넌트 메타데이터(`data-slot`, `data-component`)와 웹페이지 DOM 셀렉터를 동시에 피킹 가능.

### 4.2 축 ① 자기 진화 에이전트 (Meta-Coding Agent)
- **[P0]** 자연어 지시 + 컨텍스트(현재 슬롯 구조, 브라우저 SDK 타입 정의, 열린 탭 메타데이터)를 바탕으로 TypeScript/React 기반 **Tier 1 UI Gene** 생성.
- **[P0]** 생성된 코드의 자동 파이프라인: `TypeScript 타입체크` → `esbuild/Vite 인메모리 번들` → `런타임 마운트` → 오류 발생 시 에러 스택을 에이전트에 되먹여 자동 수정(최대 3회).
- **[P0]** 기존 생성된 Gene에 대한 후속 대화 수정 (예: *"방금 만든 수직 탭바에 검색창도 추가하고 색을 다크모드로 바꿔줘"*).
- **[P1]** **Tier 1 Web Gene** 생성 (특정 URL 매칭 시 CSS/JS/Shadow DOM React 위젯 자동 주입 및 영구 유지).
- **[P2]** **Tier 2 코어 셸 변이:** 브라우저 셸 소스코드와 메인 확장 훅을 Git 작업 브랜치에서 직접 수정·빌드·검증 후 안전 재적용.

### 4.3 축 ② 웹 조작 에이전트 (Web Action Agent)
- **[P1]** 내장 CDP(Chrome DevTools Protocol) / Playwright 어댑터를 통해 사용자의 실제 로그인 세션을 유지한 채 페이지 읽기(Accessibility Tree + DOM + 스크린샷), 클릭, 타이핑, 스크롤, 멀티탭 전환 수행.
- **[P1]** **Agent Gene 생성:** 일회성 웹 작업을 재사용 가능한 자동화 Gene으로 저장하고 버튼/단축키/스케줄(크론)로 실행.
- **[P1]** **MCP Host 내장:** 외부 MCP 서버(로컬 파일, 터미널, 노션, 캘린더, DB 등)를 연결해 웹 데이터와 로컬/외부 도구를 넘나드는 자동화 실행.

### 4.4 축 ③ 능동적 제안 에이전트 (Observer & Proactive Agent)
- **[P1]** 경량 로컬 이벤트 옵저버: 탭 개수 급증, 특정 도메인 반복 방문, 반복 복사/폼 입력 등 행동 시그널을 100% 로컬 메모리(SQLite)에 기록.
- **[P2]** 백그라운드 저비용 모델(또는 로컬 LLM)이 주기적으로 패턴을 분석해 유용한 Gene 아이디어를 인라인 카드로 선제안. 사용자가 수락하면 즉시 바이브 진화 루프 실행.

### 4.5 축 ④ 공유·창발 생태계 (Gene Sharing & Emergence)
- **[P0]** **진화 스튜디오 기본 기능:** 생성된 Gene 목록 관리(ON/OFF, 삭제, 코드 보기/수정) 및 Git 타임머신 롤백 UI.
- **[P1]** **Gene 패키징 Export / Import:** 개별 Gene을 단일 파일(`.gene.zip`)로 내보내고, 다른 사용자가 드래그 앤 드롭으로 설치. 설치 전 AI 보안 감사 리포트(요청 권한, 접근 도메인, 외부 통신 여부) 자동 표시.
- **[P2]** **창발적 합성(Emergent Synthesis):** 에이전트가 `CapabilityRegistry`를 조회해 기존 설치된 Gene들의 API/이벤트를 조합하는 상위 복합 Gene 자동 작성.

---

## 5. Phase 1 MVP 킬러 데모 시나리오 (North Star Demo)

> **목표:** MVP 첫 실행 시, 아래 시나리오가 **별도 재시작 없이 10초 내외**로 매끄럽게 동작하여 "브라우저가 내 말에 따라 살아 진화한다"는 경험을 증명한다.

### 시나리오 A: 프로젝트별 자동 분류 수직 탭바 진화
1. **초기 상태:** 사용자가 기본 브라우저에서 개발 문서, 디자인 레퍼런스, 뉴스 등 탭 10여 개를 상단 기본 가로 탭바에 열어둔 상태.
2. **트리거:** 사용자가 `Cmd+Shift+E`로 진화 모드를 켜고 상단 탭바 영역을 클릭한 뒤 입력:
   > *"탭이 너무 많아. 왼쪽에 프로젝트별로 자동 분류되는 수직 탭바 만들어줘"*
3. **에이전트 실행 (5~10초):**
   - 브라우저 SDK의 `tabs.list()`, `tabs.activate(id)`, `tabs.close(id)`, `ai.classify()` API와 `left-rail`, `tab-strip` 슬롯 스펙을 컨텍스트로 로드.
   - `VerticalProjectTabs` UI Gene 코드(React + Tailwind) 생성:
     - `tab-strip` 기본 가로 탭바를 숨기고 `left-rail` 슬롯에 접이식 수직 탭바 렌더링.
     - 열린 탭의 제목·URL을 경량 LLM(또는 휴리스틱 + LLM 캐시)으로 프로젝트/주제 그룹(예: `개발`, `리서치`, `엔터`)으로 자동 클러스터링.
     - 그룹 접기/펼치기, 탭 클릭 전환, 닫기 버튼 포함.
   - `esbuild`로 즉시 번들 + 타입체크 통과 → Git 타임머신 커밋 (`feat(gene): vertical-project-tabs`).
4. **즉시 반영 (Hot-Swap):** 페이지 리로드나 앱 재시작 없이, 0.2초 만에 상단 탭바가 사라지고 좌측에 프로젝트별로 깔끔하게 묶인 수직 탭바가 나타남.
5. **연속 진화 & 롤백 검증:**
   - 후속 지시: *"각 그룹 옆에 탭 개수 배지 달고, 그룹 전체 닫기 버튼도 넣어줘"* → 동일 Gene이 5초 만에 업데이트됨.
   - 롤백 테스트: `[되돌리기]` 클릭 시 즉시 이전 상태로 복원.

---

## 6. 시스템 아키텍처 및 기술 스택 (Technical Architecture)

### 6.1 권장 기술 스택 (에이전틱 확장성 최우선 선정)

| 영역 | 기술 선택 | 선정 이유 |
|---|---|---|
| **런타임 / 웹엔진** | **Electron (Chromium `WebContentsView`)** | OS 간 동일한 최신 Chromium 엔진, 멀티뷰 레이아웃 제어, CDP(Chrome DevTools Protocol) 네이티브 지원, Node.js 메인 프로세스로 로컬 파일/터미널/MCP 무한 확장 가능 |
| **브라우저 UI 셸** | **React 19 + TypeScript + Tailwind CSS + Vite** | LLM이 가장 높은 정확도로 코드를 생성하는 생태계, 컴포넌트 슬롯 교체와 실시간 HMR(핫스왑)에 최적 |
| **Gene 동적 컴파일러** | **esbuild (인프로세스) + TypeScript Compiler API** | 100ms 이내 초고속 번들링 및 정적 타입 검증으로 10초 내 진화 루프 달성 |
| **웹 에이전트 제어** | **CDP + Playwright-core (Attach 모드)** | 로그인 세션 유지, Accessibility Tree 추출, 안정적 웹 요소 조작 |
| **버전관리 / 타임머신** | **로컬 Git (`isomorphic-git` / `simple-git`)** | 모든 Gene 변경과 Tier 2 셸 변이를 표준 Git 커밋/브랜치로 추적·디프·롤백 |
| **로컬 데이터 / 메모리** | **SQLite (`better-sqlite3`) + 로컬 벡터 인덱스** | 100% 로컬 퍼스트 행동 메모리, Gene 메타데이터, 실행 로그 영속화 |
| **외부 확장 프로토콜** | **MCP (Model Context Protocol) Client/Host** | 파일, 터미널, 외부 SaaS/도구 연동 표준화 |
| **LLM 추상화 레이어** | **BYOK 멀티모델 어댑터 (Anthropic, Google Gemini, OpenAI, Ollama)** | 사용자 API 키/OAuth 직접 연결 + 작업별 모델 라우팅(코딩용 고성능 모델 / 분류·관찰용 경량 모델) |

### 6.2 전체 아키텍처 다이어그램

```mermaid
flowchart TB
    subgraph T0["Tier 0: 불변 세이프 커널 (Electron Main - Protected)"]
        Boot["Bootloader & Crash Watchdog"]
        Git["Git Time Machine<br/>(Snapshot / Auto-Rollback)"]
        Perm["Risk-Tiered Permission Gate<br/>(Level 0 / 1 / 2)"]
        SafeUI["Safe Mode Recovery UI"]
        MCP["MCP Host & Native Bridge"]
        CDP["CDP / Playwright Web Controller"]
    end

    subgraph Agents["Super-Agentic Engine (Local Orchestrator)"]
        Meta["Meta-Coding Agent<br/>(Gene/Shell 생성·검증)"]
        WebAg["Web Action Agent<br/>(웹 탐색·자동화)"]
        Obs["Proactive Observer<br/>(로컬 패턴 학습·제안)"]
        LLM["BYOK Multi-Model Router<br/>(Claude / Gemini / OpenAI / Ollama)"]
    end

    subgraph T1T2["Renderer: 브라우저 셸 (React + Vite HMR)"]
        Shell["Slotted Browser Shell (Tier 2 대상)<br/>top-bar / left-rail / right-rail / overlay"]
        GeneHost["Tier 1 Gene Runtime Host<br/>(ErrorBoundary + EmergentBus)"]
        Studio["Evolution Studio & Point-and-Vibe Overlay"]
    end

    subgraph Views["Web Contents Layer"]
        WCV["Chromium WebContentsViews (실제 웹페이지들)"]
        WebGene["Injected Web Genes (Preload / Shadow DOM)"]
    end

    subgraph Storage["100% Local Storage (~/.emergent-browser/)"]
        Repo["Git Repo (genes/ + shell-overrides/)"]
        DB["SQLite (Memory, Logs, Permissions)"]
    end

    Boot --> Shell
    Boot --> SafeUI
    Meta <--> LLM
    WebAg <--> LLM
    Obs <--> LLM
    Meta --> Git
    Meta --> GeneHost
    WebAg --> CDP
    CDP --> WCV
    GeneHost <--> Perm
    Perm --> MCP
    GeneHost --> WebGene
    WebGene --> WCV
    Git <--> Repo
    Obs <--> DB
```

### 6.3 로컬 디렉토리 구조 (`~/.emergent-browser/`)
```text
~/.emergent-browser/
├── config.json                 # BYOK 모델 설정(키는 OS Keychain 암호화 저장), 권한 정책
├── memory.sqlite               # 로컬 브라우징 메모리, 옵저버 시그널, 감사 로그
├── repo/                       # Git 타임머신 루트
│   ├── genes/                  # Tier 1 설치/생성된 Gene 모듈들
│   │   └── vertical-project-tabs/
│   │       ├── gene.json       # 매니페스트 (슬롯, 권한, API, 버전)
│   │       ├── index.tsx       # 소스코드 (사용자가 스튜디오에서 열람/수정 가능)
│   │       └── dist/bundle.js  # esbuild 컴파일 결과물
│   └── shell-patches/          # Tier 2 코어 셸 변이 브랜치/오버라이드
└── backups/                    # 비상용 스냅샷 아카이브
```

---

## 7. Gene 스펙 및 SDK 인터페이스 (Gene Specification)

### 7.1 `gene.json` 매니페스트 스키마
```json
{
  "id": "vertical-project-tabs",
  "name": "프로젝트별 자동 분류 수직 탭바",
  "version": "1.0.0",
  "tier": 1,
  "kind": ["ui"],
  "description": "열린 탭을 프로젝트 단위로 자동 분류해 좌측 수직 탭바로 표시합니다.",
  "author": "user-vibe",
  "createdFromPrompt": "탭이 너무 많아. 왼쪽에 프로젝트별로 자동 분류되는 수직 탭바 만들어줘",
  "slots": {
    "mount": "left-rail",
    "hide": ["tab-strip"]
  },
  "permissions": [
    "tabs:read",
    "tabs:write",
    "ai:classify"
  ],
  "riskLevel": 0,
  "provides": [
    {
      "capability": "tabs.projectGroups.get",
      "description": "현재 분류된 프로젝트별 탭 그룹 목록을 반환"
    }
  ],
  "subscribes": ["tabs:updated", "tabs:activated"],
  "entry": "index.tsx"
}
```

### 7.2 브라우저 SDK (`@emergent/sdk`) 핵심 표면
메타 에이전트가 일관되고 안전하게 코드를 작성할 수 있도록 명확한 TypeScript SDK를 제공한다.
- `sdk.tabs`: `list()`, `getActive()`, `create(url)`, `activate(id)`, `close(id)`, `onChange(cb)`
- `sdk.ui`: `setLayout(patch)`, `showToast(msg)`, `registerCommand(cmd)`, `registerShortcut(keys, fn)`
- `sdk.web` *(Level 1)*: `injectCSS(pattern, css)`, `mountWidget(pattern, selector, Component)`, `queryPage(tabId)`
- `sdk.agent` *(Level 1~2)*: `runTask(goal, opts)`, `click(selector)`, `extract(schema)`
- `sdk.ai`: `complete(prompt, { tier: 'fast' | 'smart' })`, `classify(items, schema)`
- `sdk.bus` *(창발용)*: `emit(event, payload)`, `on(event, handler)`, `invoke(capabilityId, args)`
- `sdk.storage`: `get(key)`, `set(key, val)` (Gene별 네임스페이스 격리)
- `sdk.mcp` *(Level 2)*: `listTools()`, `callTool(server, tool, args)`

---

## 8. 안전장치, 권한 모델 및 프라이버시 (Safety, Security & Privacy)

### 8.1 절대 벽돌 방지 (Anti-Brick Architecture)
1. **React ErrorBoundary 격리:** 모든 Tier 1 UI Gene은 독립된 `ErrorBoundary` 안에서 렌더링. 특정 Gene이 런타임 예외를 던지면 해당 Gene만 즉시 언마운트되고 `[복구 / AI에게 자동 수리 맡기기 / 삭제]` 배너 표시.
2. **Tier 0 크래시 워치독:** 메인/렌더러 프로세스가 부팅 후 10초 이내 비정상 종료되거나 2회 연속 크래시(또는 화이트스크린 하트비트 응답 없음) 시, Tier 0 부트로더가 **자동으로 직전 정상 Git 커밋으로 체크아웃** 후 재기동.
3. **최후의 수단 Safe Mode:** `Cmd+Option+Shift` 부팅 또는 연속 실패 시, 모든 Gene을 끈 순정 브라우저 + 복구 채팅창으로 진입.

### 8.2 리스크 등급별 권한 게이트 (Risk-Tiered Permission Gate)

| 등급 | 포함 권한 예시 | 승인 UX |
|---|---|---|
| **Level 0 (Safe)** | UI 슬롯 렌더링, 테마/레이아웃 변경, 열린 탭 제목/URL 읽기, `ai:classify`/`summarize`, Gene 전용 로컬 스토리지 | **무승인 즉시 적용** (타임머신 스냅샷만 자동 생성) |
| **Level 1 (Scoped Web)** | 특정 도메인 DOM/CSS 개조, 탭 생성/닫기, 페이지 읽기 전용 탐색 자동화 | **자동 적용 + 권한 배지 표시** (외부에서 Import한 Gene은 최초 1회 확인) |
| **Level 2 (Privileged)** | 로컬 파일 읽기·쓰기, 터미널 명령 실행, MCP 외부 쓰기 도구, 네트워크 요청 인터셉트/변조, 로그인 세션 내 폼 제출·결제·전송·삭제 액션, Tier 2 코어 셸 변이 | **명시적 승인 팝업 필수** (접근 대상·실행 코드 요약·Diff 표시 + 1회 허용 / 이 Gene에 영구 허용 선택) |

### 8.3 로컬 퍼스트 & BYOK 프라이버시 정책
- **데이터 주권:** 브라우징 기록, 로컬 메모리, 생성된 코드/Gene은 기본적으로 **100% 사용자 로컬 기기**에만 저장되며 외부 자체 서버로 전송하지 않음.
- **API 키 보안:** 사용자가 입력한 LLM API 키는 평문 파일이 아닌 **OS 보안 키체인(`Electron safeStorage`)**에 암호화 저장.
- **민감정보 마스킹:** LLM 프롬프트에 웹 컨텍스트를 전달할 때 비밀번호 입력 필드(`input[type=password]`), 쿠키/Authorization 헤더, 사용자가 지정한 제외 도메인(은행·사내망 등)은 기본 차단.

---

## 9. 비기능 요구사항 (Non-Functional Requirements)

| 항목 | 목표 기준 |
|---|---|
| **Tier 1 진화 응답 시간** | 사용자 지시 후 컴파일·검증·핫스왑 완료까지 **평균 10초 이내** (LLM 스트리밍 + esbuild < 200ms) |
| **자동 롤백 복구 시간** | 치명적 오류/크래시 감지 후 직전 정상 상태 복구까지 **3초 이내** |
| **브라우징 성능 오버헤드** | 순정 Chromium 대비 메모리 오버헤드 15% 이내, 60fps UI 렌더링 유지 |
| **모델 호환성** | 최소 3대 클라우드 프로바이더(Claude, Gemini, OpenAI) + 로컬 Ollama 동시 지원 |
| **오프라인 동작** | 이미 생성·설치된 UI/Web Gene은 인터넷이나 LLM 연결 없이도 100% 정상 동작 |

---

## 10. 단계별 개발 로드맵 (Phased Roadmap)

### Phase 1: MVP — "말로 진화하는 브라우저" 증명 (목표: 4~6주)
- **핵심 범위:**
  - Electron + `WebContentsView` 기반 멀티탭 브라우저 코어 & Slotted React UI 셸 구축
  - Tier 0 불변 커널: Git 타임머신 스냅샷, ErrorBoundary 격리, 크래시 워치독 자동 롤백
  - **Point-and-Vibe (요소 선택형 진화 모드)** + BYOK 멀티모델 라우터
  - **Tier 1 UI Gene** 생성·검증(`tsc` + `esbuild`)·실시간 핫스왑 파이프라인
  - 기본 **진화 스튜디오** 탭 (Gene ON/OFF, 코드 열람/수정, 타임머신 롤백)
- **완료 기준 (Exit Criteria):** **시나리오 A(프로젝트별 자동 분류 수직 탭바)**가 앱 재시작 없이 10초 내외로 생성·적용되고, 후속 수정 및 원클릭 롤백이 안정적으로 동작.

### Phase 2: 슈퍼에이전트 & 공유 확장 (목표: Phase 1 이후 6~8주)
- **핵심 범위:**
  - **Tier 1 Web Gene** (특정 사이트 DOM/CSS 개조 + Shadow DOM React 위젯 영구 주입)
  - **Web Action Agent** (CDP/Playwright 내장, 로그인 세션 유지 멀티탭 자동화) + **Agent Gene** 저장·재실행
  - **MCP Host** 내장 + Level 2 권한 승인 팝업(Diff/액션 미리보기) 완성
  - **Gene Export / Import** 패키징 및 설치 전 AI 보안 감사 리포트

### Phase 3: 완전한 창발과 코어 진화 (목표: Phase 2 이후 8주+)
- **핵심 범위:**
  - **Tier 2 코어 셸 변이** (브라우저 셸 전체 코드 및 메인 훅 Git 브랜치 기반 안전 진화)
  - **Proactive Observer Agent** (로컬 행동 패턴 감지 → 인라인 제안 카드)
  - **Emergent Synthesis Engine** (기존 Gene들의 `CapabilityRegistry` 자동 조합 및 스튜디오 창발 그래프)
  - 선택적 커뮤니티 Gene 디렉토리(Git 기반 오픈 생태계)

---

## 11. 핵심 리스크 및 완화 전략 (Risks & Mitigations)

| 리스크 | 영향도 | 완화 전략 |
|---|---|---|
| **AI가 생성한 코드의 버그로 브라우저가 깨짐 (Self-Brick)** | 치명적 | Tier 0 불변 커널 분리 + `tsc`/스모크 테스트 선검증 + ErrorBoundary 격리 + 3초 자동 Git 롤백 |
| **LLM 코딩 지연시간으로 체감 UX 저하** | 높음 | 스트리밍 진행 피드백, 좁고 명확한 `@emergent/sdk` 제공으로 토큰 절감, esbuild 인프로세스 컴파일, 경량/고성능 모델 라우팅 |
| **공유된 악성 Gene으로 인한 보안 사고 (세션 탈취/파일 삭제)** | 치명적 | Risk-Tiered 권한 선언 강제, Import 시 AI 정적 보안 분석 리포트 의무화, 민감 필드/도메인 기본 차단 |
| **Electron + 다중 WebContentsView 메모리 점유 증가** | 중간 | 비활성 탭 슬립(Discard) 정책 지원, Gene 런타임 경량화 |
| **기존 브라우저(Chrome 등)에서의 마이그레이션 장벽** | 높음 | Phase 2에서 북마크·히스토리 원클릭 가져오기 및 Chrome 확장 호환성 검토 |

---

## 12. 성공 지표 (Success Metrics / KPIs)

- **Activation (첫 감동 달성률):** 신규 설치 사용자가 첫 세션 내 1개 이상의 Gene을 성공적으로 생성·적용하는 비율 ≥ 70%
- **Evolution Success Rate:** 사용자 프롬프트가 컴파일·런타임 크래시 없이 첫 시도(또는 자가수정 루프 내)에 정상 반영되는 비율 ≥ 90%
- **Time-to-Evolve:** 요청 제출부터 라이브 브라우저 반영까지 중앙값(p50) ≤ 10초
- **Retention & Depth:** 활성 사용자당 평균 보유·활성화 중인 커스텀 Gene 수 ≥ 5개, Rollback으로 인한 데이터 손실 건수 = 0건
