# Swann Browser (스완 브라우저)

**자료를 수집하고, 출처를 대조하고, 조건이 바뀌면 다시 계산하는 실무용 브라우저입니다.**

Work에서 회의실 세 곳의 요금표를 열고 이렇게 요청해 보세요.

> 시간당 요금과 필수 추가 비용을 출처별로 정리해 줘. 7명이 3시간 쓸 때 총액을 계산하고, 4시간으로 늘려도 6만 원 안에 드는 곳을 표시해 줘. 수용 인원이 확인되지 않은 곳은 따로 분류해 줘.

**검색**에서 여러 탭을 선택하면 해당 본문만 대조합니다. 공개 웹 검색은 별도 세션에서 로그인 쿠키를 보내지 않고 HTML 문서를 읽습니다. 검색어는 사용자의 질문에서 가져옵니다. 스크립트, 자동 리디렉션 또는 로그인이 필요한 사이트는 직접 연 뒤 탭을 선택해 주세요.

**Work**에서 클릭, 입력, 키 조작, 외부 도구 실행과 요청에 없던 주소 이동은 실행 전에 승인받습니다. 승인 카드에서 대상과 실제 인자를 확인하세요. 로그인 또는 CAPTCHA가 감지되면 작업 사이트로 돌아올 때까지 최대 3분 기다립니다. 비밀번호나 인증번호는 대화창에 입력하지 마세요. 중단해도 이미 입력한 값이나 제출된 주문은 되돌리지 않습니다.

- Website: [swann.kr/browser](https://swann.kr/browser) · Ecosystem: [swann.kr](https://swann.kr)

[![License: MIT](https://img.shields.io/badge/License-MIT-6366f1.svg)](LICENSE)
[![Platform: macOS](https://img.shields.io/badge/Platform-macOS-000000.svg)](#quick-start)
[![Sandbox: Opaque Null-Origin Iframe](https://img.shields.io/badge/Sandbox-Opaque%20Null--Origin%20Iframe-059669.svg)](#security--sandbox-guarantees)
[![Local-First BYOK](https://img.shields.io/badge/AI-Local--First%20BYOK-4f46e5.svg)](#byok-auto-latest-models)

---

**Swann Browser** combines source comparison and cost calculations with a customizable macOS workspace.

- Ask for a **project-clustered vertical tab bar** → it writes, compiles, sandboxes, and hot-mounts a live React **UI Gene** in seconds.
- Click any distracting element on a website → it spawns a persistent **Web Gene** that rewrites that site's CSS/DOM live across visits.
- Give it a multi-step web goal → it runs an autonomous **Web Agent** with perception snapshots and risk-tiered approval gates.
- Wire in your **MacBook's Bluetooth headphones & volume** → built-in macOS MCP tools let independent Genes react to each other over a **Cross-Sandbox EmergentBus** (e.g., *close YouTube → automatically disconnect headphones*).
- Break something? Every single evolution is committed to a local **Git Time Machine**, backed by a **Tier 0 Crash Watchdog** with automatic rollback.

---

## 여러 주소를 한 번에 확인하기

작업실의 **세션 → 묶음 작업**에서 이름과 지시, 주소를 입력하고 **목록 미리보기**를 누릅니다. 목록을 확인한 뒤 **미시작 항목 실행**을 누릅니다. 공개 본문 찾기는 로그인 없이 화면에 나타난 문구를 찾습니다. Work는 ChatGPT 연결을 사용하며 세션별 승인과 질문을 확인해야 합니다. 호출 한도는 금액이나 토큰 수를 제한하지 않습니다.

[실제 ChatGPT 비교 측정 및 시험 범위](docs/work-benchmark-2026-12-13.md)

## Work에서 ChatGPT 연결

작업실의 **work → Work 모델 → ChatGPT → ChatGPT 로그인**에서 브라우저 인증을 완료하세요. ChatGPT 데스크톱 앱에 포함된 Codex CLI 또는 별도 Codex CLI가 필요합니다. 선택한 ChatGPT 모델은 Work, 리서치, 만들기의 AI 코드 생성에도 적용됩니다. 기본 모델로 돌아가려면 **기본 설정**을 선택하고 Swann 전용 세션을 지우려면 **한도와 계정 → 로그아웃**을 선택하세요.

- [Codex App Server](https://developers.openai.com/codex/app-server/)가 별도 프로필에서 인증을 관리합니다. 인증 파일이 들어 있는 `~/.emergent-browser/codex-work`를 공유하지 마세요.
- 로그인 후 **모델**에서 Codex 기본 모델을 따르는 **자동** 또는 목록의 특정 모델을 고릅니다. 선택은 이 기기에 저장되고 계획·실행·사진 분석에 적용됩니다. 사용 중인 모델이 목록에서 빠지면 새 모델을 선택해야 합니다.
- 계획을 켜면 실행 전 검토할 계획 하나를 생성합니다. 작업에 필요한 페이지 내용, 화면과 선택한 첨부 자료가 Codex에 전달될 수 있습니다.
- 응답 생성 전에 계정과 사용 한도를 확인합니다. 한도를 확인할 수 없거나 소진된 경우 요청을 중지합니다. API 키로 자동 전환하지 않습니다. 이미 시작한 요청의 실제 사용량과 추가 크레딧 적용은 [OpenAI 요금 정책](https://developers.openai.com/codex/pricing/)과 계정 설정에 따릅니다.
- `npm run build && SWANN_CODEX_TEST=1 node scripts/verify-museum.cjs`로 임시 프로필과 모의 서버를 이용해 Work 연결을 시험할 수 있습니다.


## Why Swann Browser Is Different

| Capability | **Swann Browser** | Arc / Dia | Perplexity Comet | Opera Neon | Google Disco | Nyxt |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Live Self-Evolving Browser UI (Natural Language → Hot-Mounted React)** | **Yes (Tier 1 & Tier 2)** | Fixed chrome | Fixed chrome | Preset layouts | Ephemeral mini-apps | Manual Lisp config |
| **Live Website Rewriting & Visual DOM Picker** | **Yes (Web Genes)** | Boosts (CSS/Zap) | No | No | Generated views | Manual JS/Lisp |
| **Physical Sandbox Isolation for Generated Features** | **Opaque `null`-origin `<iframe>` + strict CSP** | Native only | Cloud/Extension | Native only | Server/iframe | Full process trust |
| **Cross-Feature Emergence (`EmergentBus` Pub/Sub + Capabilities)** | **Yes (Zero-glue composition)** | No | No | No | No | Manual hooks |
| **Built-in OS & Hardware Control via MCP (macOS Bluetooth/Audio + stdio)** | **Yes (Built-in MCP Host)** | No | No | No | No | Shell commands |
| **Autonomous Web Agent with Risk-Tiered Approval Gate** | **Yes (Level 0/1/2 Gate)** | Partial | Yes | Yes | Partial | Manual macros |
| **100% Local-First BYOK + Git Time Machine Auto-Rollback** | **Yes (Keychain + Git)** | Cloud account | Cloud account | Cloud account | Cloud account | Local config |

---

## Core Architecture

Swann Browser enforces a strict three-tier architecture so AI-generated code can freely mutate your browser experience without ever compromising the host kernel or exfiltrating credentials.

```mermaid
flowchart TB
    subgraph T0["Tier 0 — Immutable Kernel (Electron Main + Preload)"]
        direction LR
        WM["WebContentsView Manager & Tab Engine"]
        GTM["Git Time Machine (~/.emergent-browser/repo)<br/>Snapshot per Mutation + Crash Watchdog Auto-Rollback"]
        KC["OS Keychain (safeStorage)<br/>Encrypted BYOK API Keys"]
        PG["Risk-Tiered Permission Gate<br/>Level 0 / 1 / 2 Approval"]
    end

    subgraph T2["Tier 2 — Core Shell Mutations (Git-Tracked)"]
        SHELL["Super Liquid Glass Shell & Theme Overrides<br/>(CSS Exfiltration Sanitizer → Mirrored CSS Variables)"]
    end

    subgraph T1["Tier 1 — Physically-Sandboxed Genes"]
        direction LR
        UI["UI Genes<br/>&lt;iframe sandbox=&quot;allow-scripts&quot;&gt;<br/>Opaque null Origin + Strict CSP"]
        WEB["Live Web Genes<br/>URL Pattern CSS/JS Injection<br/>+ Visual DOM Picker"]
        AGENT["Autonomous Web Agents<br/>DOM Snapshot → Think → Act Loop"]
    end

    subgraph BUS["Cross-Sandbox EmergentBus"]
        EB["Event Pub/Sub + Capability Registry<br/>Permission-Enforced postMessage RPC"]
    end

    subgraph MCP["Built-in MCP Host"]
        direction LR
        MAC["emergent-macos<br/>Bluetooth (blueutil / IOBluetooth JXA)<br/>& CoreAudio Volume/Mute"]
        NOTES["emergent-local<br/>Local Markdown Notes"]
        EXT["External stdio MCP Servers<br/>(Filesystem, GitHub, Slack, etc.)"]
    end

    UI <-->|"postMessage RPC"| EB
    T0 <-->|"Context-Isolated IPC"| EB
    T0 -->|"insertCSS / executeJavaScript"| WEB
    T0 <--> AGENT
    T0 <-->|"Level 2 Gate"| MCP
    T2 -.->|"Live CSS Var Mirroring"| UI
    T0 --- T2
```

### Architectural Layers

- **Tier 0 Immutable Kernel:** Electron main process (`electron/main.ts`), context-isolated preload bridge (`electron/preload.ts`), local Git Time Machine (`electron/store.ts`), and Crash Watchdog. No Gene can modify Tier 0 files or access Node.js/Electron APIs directly.
- **Tier 1 Physically-Sandboxed Genes:**
  - **UI Genes** compile via `esbuild` and mount into isolated `<iframe sandbox="allow-scripts">` hosts (`src/GeneHost.tsx`) across 7 browser slots (`top-bar`, `tab-strip`, `left-rail`, `right-rail`, `bottom-bar`, `overlay`, `new-tab`).
  - **Live Web Genes** inject scoped CSS and cleanable JS into matching `WebContentsView` URLs in real time.
  - **Autonomous Web Agents** inspect live page elements, reason step-by-step, and execute guarded actions or reusable scheduled Agent Genes.
- **Tier 2 Core Shell Mutations:** Natural-language shell themes and layouts (such as `Obsidian Dark Glass`, `bottom-nav`, or `zen-compact`) tracked in Git Time Machine and mirrored live into every sandboxed iframe via CSS custom properties.
- **Cross-Sandbox EmergentBus:** Any Gene can emit events (`sdk.bus.emit`), subscribe (`sdk.bus.on`), or expose typed capabilities (`sdk.bus.registerCapability` / `sdk.bus.invoke`) across sandbox boundaries—so independent Genes compose into emergent workflows automatically.
- **Built-in MCP Host:** Ships ready-to-use `macos-control` (Bluetooth device listing, connect/disconnect, volume & mute) and `emergent-local` (local notes) servers out of the box, plus one-click connection to any external stdio MCP server.

---

## Security & Sandbox Guarantees

AI-generated UI and community-shared `.gene.json` bundles are treated as **untrusted code by default**:

1. **Opaque `null`-Origin Iframe Isolation:** Every Tier 1 UI Gene runs inside `<iframe sandbox="allow-scripts">` **without** `allow-same-origin`. At the Chromium engine level, it cannot read the parent DOM, cookies, `localStorage`, session tokens, or `window.emergent`.
2. **Strict Zero-Exfiltration CSP:** Every Gene iframe enforces:
   ```http
   Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:;
   ```
   All outbound network calls (`fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, external images/scripts) are hard-blocked (`connect-src 'none'`).
3. **Explicit Permission-Enforced RPC:** Sandboxed Genes talk to the browser exclusively over a structured `postMessage` RPC bridge (`src/GeneHost.tsx`), where every method (`tabs:*`, `web:*`, `ai:*`, `system:metrics`, `mcp:call`, `agent:run`) is verified against the Gene's declared `manifest.permissions`.
4. **One-time approvals.** Sensitive agent clicks, form submissions, phone transfers and non-read-only MCP calls require a fresh decision. The gate checks recognized controls and tool calls. It cannot infer every side effect of arbitrary site JavaScript.
5. **Tier 2 CSS Exfiltration Sanitizer:** Core shell theme mutations strip remote `url(...)`, `@import`, and external resource references before applying custom CSS, preventing CSS-based data leaks.
6. **Static Security Audit + 3-Second Git Auto-Rollback:** Every imported `.gene.json` bundle passes through `auditGeneBundle` (scanning for cookie/storage access, network exfiltration, `eval`/`Function`, high-risk permissions, and URL injection patterns). Every mutation is committed to Git Time Machine—if a renderer crash occurs shortly after a mutation, the Tier 0 Watchdog automatically rolls back to the last stable snapshot (with Safe Mode always available).

---

## Quick Start

### Prerequisites

- **macOS** (Apple Silicon or Intel; required for native vibrancy & `macos-control` hardware MCP tools)
- **Node.js 22+** and **Git**
- *(Optional)* `brew install blueutil` for ultra-fast Bluetooth toggling (automatically falls back to native macOS `IOBluetooth` JXA with zero dependencies)

### Run Locally

```bash
git clone https://github.com/osteoclasts-arch/swann-browser.git
cd swann-browser
npm install
npm start
```

For hot-reloading development:

```bash
npm run dev
```

To verify TypeScript, build all bundles (Electron + Sandbox Runtime + Renderer), and run the automated MVP verification suite:

```bash
npm run typecheck && npm run build && npm run verify
```

### Build a macOS `.dmg` Installer

```bash
npm run dist:mac
```

---

## BYOK Auto-Latest Models

Swann Browser is **100% local-first**—no account, no telemetry, no mandatory cloud proxy.

- **Bring Your Own Key (BYOK):** Configure **Google Gemini**, **Anthropic Claude**, **OpenAI**, or **Ollama** (local open-weight models) directly in **Studio → Settings**.
- **Auto-Latest Model Discovery:** Select `auto` and Swann Browser dynamically queries your provider's live model catalog to pick the newest flagship model automatically.
- **macOS Keychain Encryption:** API keys are encrypted at rest via Electron `safeStorage` (macOS Keychain)—never stored in plaintext when Keychain encryption is available.
- **Zero-Key Demo Mode:** Want to explore first? Swann Browser works out of the box with a built-in Demo Mode before you even paste an API key.

---

## Showcase Examples

Try these directly inside the **Ask agents** bar (`⌘⇧A` / Sparkle capsule):

| Showcase | What You Ask (or Click) | What Swann Browser Builds Live |
| :--- | :--- | :--- |
| **1. Vertical Project Tabs** | *"Too many tabs. Build a left vertical tab bar that auto-clusters tabs by project."* | Compiles and mounts a sandboxed `left-rail` React Gene using `sdk.ai.classify` + `sdk.tabs`, hiding the default top strip on demand. |
| **2. Web DOM Element Picker** | Click **Pick Web** (`⌘⇧D`) or right-click any element → *AI Evolve* and say *"Hide this recommendation sidebar permanently."* | Extracts the exact CSS selector and hostname, then generates a live **Web Gene** injected automatically whenever you visit that site. |
| **3. MacBook Headphone & Bluetooth Control** | *"Add a widget to disconnect my headphones and adjust MacBook volume."* | Mounts a sandboxed Gene calling the built-in `emergent-macos` MCP server (`bt_list_devices`, `bt_disconnect`, `audio_set`) behind the Level 2 approval gate. |
| **4. Emergent YouTube-Close → Auto-Disconnect Headphones** | *"Whenever I close a YouTube tab, automatically disconnect my Bluetooth headphones."* | Subscribes to `browser:tabClosed` on the **Cross-Sandbox EmergentBus** and invokes `emergent-macos` Bluetooth MCP—zero hardcoded glue! |
| **5. Tier 2 Obsidian Dark Glass** | *"Switch the entire browser shell to an Obsidian Dark Glass theme."* | Mutates the Tier 2 shell CSS variables (sanitized & Git-committed) and mirrors the new glass tokens live into every running Tier 1 iframe. |

---

## Community Gene Gallery

Browse ready-to-import `.gene.json` bundles in [`genes-gallery/`](genes-gallery/README.md):

- [`pomodoro-focus-bar.gene.json`](genes-gallery/pomodoro-focus-bar.gene.json) — Liquid Glass Pomodoro focus timer bar (`bottom-bar`, persistent session count, emits `pomodoro:completed` on `EmergentBus`).
- [`reading-progress-web.gene.json`](genes-gallery/reading-progress-web.gene.json) — Live Web Gene adding a translucent top scroll-progress bar to every webpage + active reading indicator (`bottom-bar`).
- [`tab-word-counter.gene.json`](genes-gallery/tab-word-counter.gene.json) — Active-tab word count, character count, and estimated reading time card (`right-rail`).

Import any bundle in **Studio → Import Gene**—Swann Browser runs a static security audit before mounting it.

---

## Contributing & License

Contributions, bug reports, MCP recipes, and community Genes are very welcome! Read [`CONTRIBUTING.md`](CONTRIBUTING.md) to get started.

Licensed under the **MIT License** — see [`LICENSE`](LICENSE).
