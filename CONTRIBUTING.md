# Contributing to Immanuel Browser

Thanks for your interest in contributing to **Immanuel Browser**! Whether you are sharing a new Gene in `genes-gallery/`, improving the sandboxed runtime, adding MCP tools, or tightening security, we welcome pull requests of all sizes.

## Repository Layout

```text
.
├── electron/               # Tier 0 immutable kernel (main process, preload, Git Time Machine, MCP host, macOS control, sandbox bootstrap)
│   ├── main.ts             # Electron BrowserWindow, WebContentsView manager, Web Gene injector, IPC & permission gates, crash watchdog
│   ├── preload.ts          # Context-isolated window.emergent bridge
│   ├── sandbox-bootstrap.ts# In-iframe React runtime + RPC & EmergentBus client (compiled to public/sandbox-runtime.js)
│   ├── store.ts            # Local Git Time Machine, Gene compiler (esbuild), OS Keychain safeStorage, Tier 2 shell overrides
│   ├── llm.ts              # BYOK multi-provider LLM client (Gemini, Claude, OpenAI, Ollama, Demo) + Gene evolution loop
│   ├── web-agent.ts        # Autonomous webpage perception/action loop & DOM element picker
│   ├── mcp-host.ts         # Built-in MCP host (local notes, macOS hardware, stdio MCP servers) + static Gene security auditor
│   └── macos-control.ts    # Native macOS Bluetooth & Audio tools (blueutil / IOBluetooth JXA / CoreAudio)
├── src/                    # Renderer shell (React 19 + Super Liquid Glass UI)
│   ├── App.tsx             # Core browser chrome, slots, command/evolution overlays, permission modal
│   ├── GeneHost.tsx        # Physically-sandboxed <iframe sandbox="allow-scripts"> host + RPC permission enforcer + EmergentBus hub
│   ├── StudioView.tsx      # Gene Studio, Live Code Editor, MCP Inspector, Time Machine, Settings
│   └── styles.css          # True Crystal Super Liquid Glass design tokens & layout styles
├── shared/                 # Shared TypeScript contracts (GeneManifest, EmergentBridge, MCP & Agent types)
├── scripts/                # Dev runner and end-to-end MVP verification suite
├── genes-gallery/          # Community-contributed, ready-to-import .gene.json bundles
└── .github/workflows/      # CI verification & macOS DMG release pipeline
```

## Local Development

**Prerequisites:** Node.js 22+, npm, Git, and macOS (for native vibrancy and `macos-control` Bluetooth/Audio features).

```bash
# 1. Install dependencies
npm install

# 2. Run in live development mode (rebuilds main/sandbox + Vite HMR + Electron)
npm run dev

# 3. Typecheck, build, and run the automated verification suite
npm run typecheck
npm run build
npm run verify
```

### Packaging for macOS

```bash
npm run dist:mac
```

## Architectural Ground Rules

1. **Keep Tier 0 Immutable & Minimal:** Never grant Tier 1 Genes direct access to Node.js, Electron IPC, or same-origin DOM. All Gene-to-host communication must traverse the permission-checked `postMessage` RPC bridge in `src/GeneHost.tsx`.
2. **Defense-in-Depth Security:** Any new RPC method added to `src/GeneHost.tsx` must declare an explicit permission check in `isMethodAllowedForGene`, and any high-risk external or system side effect must pass through the Level 2 approval gate in `electron/main.ts`.
3. **Always Verify Before Opening a PR:** Run `npm run typecheck && npm run build && npm run verify` and ensure all checks pass.

## Submitting a New Gene to `genes-gallery/`

You can contribute standalone, zero-install features as `.gene.json` bundles inside `genes-gallery/`!

### Gene Checklist

- **Exact schema (`emergent-gene-v1`):**
  ```json
  {
    "format": "emergent-gene-v1",
    "manifest": {
      "id": "your-gene-id",
      "name": "Your Gene Name",
      "version": "1.0.0",
      "tier": 1,
      "kind": ["ui"],
      "description": "One-line summary of what this Gene does.",
      "createdFromPrompt": "Original natural-language prompt",
      "enabled": true,
      "sandboxMode": "iframe",
      "slots": { "mount": "bottom-bar" },
      "permissions": ["tabs:read"],
      "riskLevel": 0,
      "createdAt": "2026-01-01T00:00:00.000Z",
      "updatedAt": "2026-01-01T00:00:00.000Z"
    },
    "code": "import React from 'react';\n..."
  }
  ```
- **React-only, zero external imports:** Only `import React, { ... } from 'react';` is allowed inside the sandbox runtime.
- **Use Liquid Glass CSS variables:** Style components with `var(--glass-bg)`, `var(--glass-shadow-sm)`, `var(--border)`, `var(--text)`, `var(--muted)`, `var(--accent)`, `var(--accent-soft)`, `var(--success)`, `var(--danger)`, and `var(--warning)` so your Gene automatically adapts to Tier 2 themes (like Obsidian Dark Glass).
- **Least-privilege permissions:** Request only the permissions you actually call (`tabs:read`, `tabs:write`, `web:read`, `web:modify`, `storage:local`, `ai:classify`, `ai:complete`, `system:metrics`, `mcp:call`, `agent:run`).
- **Clean static audit:** Avoid `fetch`, `XMLHttpRequest`, `WebSocket`, `eval`, `new Function`, `document.cookie`, and `localStorage` (use `sdk.storage.get/set` instead).
- **Update the gallery index:** Add a row for your bundle in `genes-gallery/README.md` and test importing it in Immanuel Browser via **Studio → Import Gene**.

## Pull Request Process

1. Fork the repository and create a feature branch (`git checkout -b feat/my-change`).
2. Make focused commits and run `npm run typecheck && npm run build && npm run verify`.
3. Open a Pull Request describing what changed, why, and how you tested it (screenshots or short clips are hugely appreciated for UI or Gene contributions!).
