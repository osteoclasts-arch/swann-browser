import React, { useEffect, useRef, useState } from 'react';
import type { CompiledGene, GeneManifest, TabInfo } from '../shared/types';

// --- Cross-Sandbox Emergent Event & Capability Hub ---

type BusSubscriber = (event: string, payload: unknown) => void;
export interface RegisteredGeneCommand {
  id: string;
  label: string;
  geneId: string;
  geneName: string;
  run: () => Promise<unknown>;
}

const globalBusSubscribers = new Set<BusSubscriber>();
const capabilityInvokers = new Map<string, (args: unknown) => Promise<unknown>>();
const capabilityOwners = new Map<string, string>();
const registeredCommands = new Map<string, RegisteredGeneCommand>();
const railWidthsBySlot = new Map<'left-rail' | 'right-rail', Map<string, number | null>>();
const recentBusEvents: Array<{ id: number; event: string; from: string; ts: number }> = [];
let busSeq = 1;

function computeEffectiveRailWidth(slot: 'left-rail' | 'right-rail'): number | null {
  const slotMap = railWidthsBySlot.get(slot);
  if (!slotMap || slotMap.size === 0) return null;
  let effective: number | null = null;
  for (const w of slotMap.values()) {
    if (w !== null) effective = w;
  }
  return effective;
}

function hashBundle(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

export function emitEmergentEvent(event: string, payload?: unknown, from = 'browser') {
  recentBusEvents.unshift({ id: busSeq++, event, from, ts: Date.now() });
  if (recentBusEvents.length > 40) recentBusEvents.pop();
  globalBusSubscribers.forEach((fn) => {
    try {
      fn(event, payload);
    } catch {
      // ignore
    }
  });
}

export function getRecentEmergentEvents() {
  return [...recentBusEvents];
}

export function listLiveCapabilities(): string[] {
  return Array.from(capabilityInvokers.keys());
}

export function listRegisteredCommands(): RegisteredGeneCommand[] {
  return Array.from(registeredCommands.values());
}

// Strict permission enforcement per RPC method (Defense-in-Depth!)
export function isMethodAllowedForGene(manifest: GeneManifest, method: string): boolean {
  const perms = new Set(manifest.permissions || []);
  if (method.startsWith('ui.') || method.startsWith('bus.') || method.startsWith('storage.')) {
    return true;
  }
  if (method === 'tabs.activate') {
    return perms.has('tabs:read') || perms.has('tabs:write');
  }
  if (method === 'tabs.create' || method === 'tabs.close' || method === 'tabs.navigate') {
    return perms.has('tabs:write');
  }
  if (method === 'system.getMetrics') {
    return perms.has('system:metrics');
  }
  if (method === 'ai.classify' || method === 'ai.complete') {
    return perms.has('ai:classify') || perms.has('ai:complete');
  }
  if (method === 'mcp.listTools') {
    return perms.has('mcp:call') || perms.has('mcp:read');
  }
  if (method === 'mcp.callTool') {
    return perms.has('mcp:call');
  }
  if (method === 'web.inspectActive' || method === 'page.getSelection' || method === 'page.querySelectorText') {
    return perms.has('web:read') || perms.has('web:modify') || perms.has('agent:run') || perms.has('tabs:read');
  }
  if (method === 'page.highlightText' || method === 'page.scrollTo') {
    return perms.has('web:modify') || perms.has('agent:run');
  }
  if (method === 'memory.search') {
    return perms.has('memory') || perms.has('memory:read') || perms.has('tabs:read');
  }
  if (method === 'memory.save') {
    return perms.has('memory') || perms.has('memory:write');
  }
  if (method === 'web.runAgent') {
    return perms.has('agent:run');
  }
  return false;
}

const MIRRORED_CSS_VARS = [
  '--bg',
  '--surface',
  '--surface-2',
  '--glass-bg',
  '--glass-bg-hover',
  '--glass-shadow',
  '--glass-shadow-sm',
  '--border',
  '--border-subtle',
  '--well-bg',
  '--text',
  '--muted',
  '--muted-light',
  '--accent',
  '--accent-hover',
  '--accent-soft',
  '--success',
  '--danger',
  '--warning',
];

export function collectParentCssVars(): Record<string, string> {
  const cs = window.getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  for (const name of MIRRORED_CSS_VARS) {
    const val = cs.getPropertyValue(name).trim();
    if (val) out[name] = val;
  }
  return out;
}

let cachedSandboxRuntimePromise: Promise<string> | null = null;
function loadSandboxRuntimeScript(): Promise<string> {
  if (!cachedSandboxRuntimePromise) {
    cachedSandboxRuntimePromise = window.emergent.system.getSandboxRuntime();
  }
  return cachedSandboxRuntimePromise;
}

export interface GeneHostContext {
  tabs: TabInfo[];
  activeTabId: string;
  themeVersion?: string;
  showToast: (msg: string) => void;
  openEvolution: (existingGeneId?: string, prefillPrompt?: string) => void;
  onAutoHealGene?: (geneId: string, errorMessage: string) => void;
  onDisableGene: (id: string) => void;
  onRollback: () => void;
  onRailWidthChange?: (slot: 'left-rail' | 'right-rail', width: number | null) => void;
}

function normalizeRailWidth(rawWidth: unknown, collapsed?: unknown): number | null {
  if (collapsed === false) return null;
  if (collapsed === true) return 0;
  if (typeof rawWidth === 'number' && Number.isFinite(rawWidth)) {
    if (rawWidth <= 0) return 0;
    if (rawWidth >= 220) return null;
    return Math.round(rawWidth);
  }
  return null;
}

export const GeneHost: React.FC<{
  gene: CompiledGene;
  ctx: GeneHostContext;
}> = ({ gene, ctx }) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [runtimeScript, setRuntimeScript] = useState<string>('');
  const [runtimeError, setRuntimeError] = useState<string>(gene.error || '');
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const readyRef = useRef(false);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  const isBottomOrTop =
    gene.manifest.slots.mount === 'bottom-bar' ||
    gene.manifest.slots.mount === 'top-bar' ||
    gene.manifest.slots.mount === 'tab-strip';
  const isRail = gene.manifest.slots.mount === 'left-rail' || gene.manifest.slots.mount === 'right-rail';

  useEffect(() => {
    setRuntimeError(gene.error || '');
  }, [gene.error, gene.manifest.updatedAt, gene.bundle]);

  useEffect(() => {
    let alive = true;
    loadSandboxRuntimeScript()
      .then((src) => {
        if (alive) setRuntimeScript(src);
      })
      .catch((err) => {
        if (alive) setRuntimeError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, []);

  // Push reactive tab updates into sandboxed iframe
  useEffect(() => {
    if (!readyRef.current || !iframeRef.current?.contentWindow) return;
    iframeRef.current.contentWindow.postMessage(
      { __emergent: true, type: 'tabs', tabs: ctx.tabs, activeTabId: ctx.activeTabId },
      '*'
    );
  }, [ctx.tabs, ctx.activeTabId]);

  // Mirror Tier 2 theme changes live into sandboxed iframe
  useEffect(() => {
    if (!readyRef.current || !iframeRef.current?.contentWindow) return;
    iframeRef.current.contentWindow.postMessage(
      { __emergent: true, type: 'cssVars', cssVars: collectParentCssVars() },
      '*'
    );
  }, [ctx.themeVersion]);

  // Message & RPC bridge for this specific isolated iframe
  useEffect(() => {
    const ownedCapabilities = new Set<string>();
    const ownedCommands = new Set<string>();
    const pendingCapCalls = new Map<
      number,
      { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number }
    >();
    const pendingCmdCalls = new Map<
      number,
      { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number }
    >();
    let capSeq = 1;
    let cmdSeq = 1;

    const railSlot = isRail ? (gene.manifest.slots.mount as 'left-rail' | 'right-rail') : null;
    if (railSlot) {
      let slotMap = railWidthsBySlot.get(railSlot);
      if (!slotMap) {
        slotMap = new Map();
        railWidthsBySlot.set(railSlot, slotMap);
      }
      if (!slotMap.has(gene.manifest.id)) {
        slotMap.set(gene.manifest.id, null);
      }
    }

    const updateRailWidthForThisGene = (width: number | null) => {
      if (!railSlot) return;
      let slotMap = railWidthsBySlot.get(railSlot);
      if (!slotMap) {
        slotMap = new Map();
        railWidthsBySlot.set(railSlot, slotMap);
      }
      slotMap.set(gene.manifest.id, width);
      ctxRef.current.onRailWidthChange?.(railSlot, computeEffectiveRailWidth(railSlot));
    };

    const busForwarder: BusSubscriber = (event, payload) => {
      if (!readyRef.current || !iframeRef.current?.contentWindow) return;
      iframeRef.current.contentWindow.postMessage(
        { __emergent: true, type: 'busEvent', event, payload },
        '*'
      );
    };
    globalBusSubscribers.add(busForwarder);

    const onMessage = async (ev: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || ev.source !== win) return;
      const msg = ev.data;
      if (msg && msg.type === 'emergent:rail-resize' && isRail) {
        updateRailWidthForThisGene(normalizeRailWidth(msg.width, msg.collapsed));
        return;
      }
      if (!msg || !msg.__emergent) return;

      if (msg.type === 'ready') {
        readyRef.current = true;
        win.postMessage(
          {
            __emergent: true,
            type: 'init',
            geneId: gene.manifest.id,
            geneName: gene.manifest.name,
            bundle: gene.bundle,
            tabs: ctxRef.current.tabs,
            activeTabId: ctxRef.current.activeTabId,
            cssVars: collectParentCssVars(),
          },
          '*'
        );
        return;
      }

      if (msg.type === 'resize' && typeof msg.height === 'number' && msg.height > 0) {
        setContentHeight(msg.height);
        return;
      }

      if (msg.type === 'railResize' && isRail) {
        updateRailWidthForThisGene(normalizeRailWidth(msg.width, msg.collapsed));
        return;
      }

      if (msg.type === 'runtimeError') {
        const errMsg = String(msg.message || '샌드박스 런타임 오류');
        setRuntimeError(errMsg);
        ctxRef.current.onAutoHealGene?.(gene.manifest.id, errMsg);
        return;
      }

      if (msg.type === 'busEmit') {
        if (msg.event === 'rail:resize' && isRail && msg.payload && typeof msg.payload === 'object') {
          const p = msg.payload as { width?: unknown; collapsed?: unknown };
          updateRailWidthForThisGene(normalizeRailWidth(p.width, p.collapsed));
        }
        emitEmergentEvent(String(msg.event), msg.payload, gene.manifest.id);
        return;
      }

      if (msg.type === 'registerCap' && typeof msg.capability === 'string') {
        const capName = msg.capability.trim();
        if (!capName) return;
        const currentOwner = capabilityOwners.get(capName);
        if (currentOwner && currentOwner !== gene.manifest.id) {
          console.warn(`[GeneHost] Capability "${capName}" is already owned by "${currentOwner}"`);
          return;
        }
        capabilityOwners.set(capName, gene.manifest.id);
        ownedCapabilities.add(capName);
        capabilityInvokers.set(capName, (args: unknown) => {
          return new Promise((resolve, reject) => {
            const callId = capSeq++;
            const timer = window.setTimeout(() => {
              pendingCapCalls.delete(callId);
              reject(new Error(`Capability "${capName}" timed out after 15s`));
            }, 15_000);
            pendingCapCalls.set(callId, { resolve, reject, timer });
            win.postMessage({ __emergent: true, type: 'invokeCap', callId, capability: capName, args }, '*');
          });
        });
        return;
      }

      if (msg.type === 'capResult') {
        const p = pendingCapCalls.get(msg.callId);
        if (p) {
          window.clearTimeout(p.timer);
          pendingCapCalls.delete(msg.callId);
          if (msg.ok) p.resolve(msg.result);
          else p.reject(new Error(msg.error || 'Capability call failed'));
        }
        return;
      }

      if (msg.type === 'registerCmd' && typeof msg.id === 'string' && typeof msg.label === 'string') {
        const requiredPrefix = `${gene.manifest.id}:`;
        if (!msg.id.startsWith(requiredPrefix)) {
          console.warn(`[GeneHost] Rejected command "${msg.id}" without required prefix "${requiredPrefix}"`);
          return;
        }
        const cmdId = msg.id;
        const existingCmd = registeredCommands.get(cmdId);
        if (existingCmd && existingCmd.geneId !== gene.manifest.id) return;
        ownedCommands.add(cmdId);
        registeredCommands.set(cmdId, {
          id: cmdId,
          label: msg.label,
          geneId: gene.manifest.id,
          geneName: gene.manifest.name,
          run: () =>
            new Promise((resolve, reject) => {
              const callId = cmdSeq++;
              const timer = window.setTimeout(() => {
                pendingCmdCalls.delete(callId);
                reject(new Error(`Command "${msg.label}" timed out after 15s`));
              }, 15_000);
              pendingCmdCalls.set(callId, { resolve, reject, timer });
              win.postMessage({ __emergent: true, type: 'invokeCmd', callId, id: cmdId }, '*');
            }),
        });
        return;
      }

      if (msg.type === 'unregisterCmd' && typeof msg.id === 'string') {
        const requiredPrefix = `${gene.manifest.id}:`;
        if (!msg.id.startsWith(requiredPrefix)) return;
        const existingCmd = registeredCommands.get(msg.id);
        if (existingCmd && existingCmd.geneId !== gene.manifest.id) return;
        ownedCommands.delete(msg.id);
        registeredCommands.delete(msg.id);
        return;
      }

      if (msg.type === 'cmdResult') {
        const p = pendingCmdCalls.get(msg.callId);
        if (p) {
          window.clearTimeout(p.timer);
          pendingCmdCalls.delete(msg.callId);
          if (msg.ok) p.resolve(msg.result);
          else p.reject(new Error(msg.error || 'Command failed'));
        }
        return;
      }

      if (msg.type === 'rpc') {
        const { callId, method, args = [] } = msg as {
          callId: number;
          method: string;
          args: unknown[];
        };

        if (!isMethodAllowedForGene(gene.manifest, method)) {
          win.postMessage(
            {
              __emergent: true,
              type: 'rpcResult',
              callId,
              ok: false,
              error: `권한 거부됨: "${gene.manifest.name}"에는 "${method}" 권한이 선언되어 있지 않습니다.`,
            },
            '*'
          );
          return;
        }

        try {
          let result: unknown;
          switch (method) {
            case 'tabs.create':
              result = await window.emergent.tabs.create(args[0] as string | undefined);
              break;
            case 'tabs.activate':
              result = await window.emergent.tabs.activate(String(args[0]));
              break;
            case 'tabs.close':
              result = await window.emergent.tabs.close(String(args[0]));
              break;
            case 'tabs.navigate':
              result = await window.emergent.tabs.navigate(String(args[0]), String(args[1]));
              break;
            case 'web.inspectActive':
              result = await window.emergent.web.inspectActive();
              break;
            case 'web.runAgent':
              result = await window.emergent.web.runAgent(
                String(args[0]),
                typeof args[1] === 'number' ? args[1] : undefined
              );
              break;
            case 'page.getSelection':
              result = await window.emergent.web.getSelection();
              break;
            case 'page.querySelectorText':
              result = await window.emergent.web.querySelectorText(String(args[0] || ''));
              break;
            case 'page.highlightText':
              result = await window.emergent.web.highlightText(String(args[0] || ''));
              break;
            case 'page.scrollTo':
              result = await window.emergent.web.scrollTo(Number(args[0] || 0));
              break;
            case 'memory.search':
              result = await window.emergent.memory.search(
                String(args[0] || ''),
                args[1] as string | undefined,
                typeof args[2] === 'number' ? args[2] : undefined
              );
              break;
            case 'memory.save':
              result = await window.emergent.memory.save(
                args[0] as { kind: 'preference' | 'site-pattern' | 'research' | 'workflow'; title: string; content: string; domain?: string; tags?: string[] }
              );
              break;
            case 'mcp.listTools':
              result = await window.emergent.mcp.listTools();
              break;
            case 'mcp.callTool':
              result = await window.emergent.mcp.callTool(
                String(args[0]),
                String(args[1]),
                (args[2] as Record<string, unknown>) || {}
              );
              break;
            case 'system.getMetrics':
              result = await window.emergent.system.getMetrics();
              break;
            case 'ai.classify':
              result = await window.emergent.ai.classify(
                args[0] as Array<{ id: string; title: string; url: string }>,
                args[1] as string | undefined
              );
              break;
            case 'ai.complete':
              result = await window.emergent.ai.complete(String(args[0]));
              break;
            case 'storage.get':
              result = await window.emergent.storage.get(gene.manifest.id, String(args[0]));
              break;
            case 'storage.set':
              result = await window.emergent.storage.set(gene.manifest.id, String(args[0]), args[1]);
              break;
            case 'bus.invoke': {
              const invoker = capabilityInvokers.get(String(args[0]));
              if (!invoker) throw new Error(`등록된 Capability가 없습니다: ${args[0]}`);
              result = await invoker(args[1]);
              break;
            }
            case 'ui.showToast':
              ctxRef.current.showToast(String(args[0]));
              result = true;
              break;
            case 'ui.openEvolution':
              ctxRef.current.openEvolution(String(args[0] || gene.manifest.id));
              result = true;
              break;
            case 'ui.setRailWidth':
              updateRailWidthForThisGene(normalizeRailWidth(args[0]));
              result = true;
              break;
            default:
              throw new Error(`알 수 없는 SDK 메서드: ${method}`);
          }
          win.postMessage({ __emergent: true, type: 'rpcResult', callId, ok: true, result }, '*');
        } catch (err) {
          win.postMessage(
            {
              __emergent: true,
              type: 'rpcResult',
              callId,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            },
            '*'
          );
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      readyRef.current = false;
      if (railSlot) {
        const slotMap = railWidthsBySlot.get(railSlot);
        if (slotMap) {
          slotMap.delete(gene.manifest.id);
          ctxRef.current.onRailWidthChange?.(railSlot, computeEffectiveRailWidth(railSlot));
        }
      }
      window.removeEventListener('message', onMessage);
      globalBusSubscribers.delete(busForwarder);
      ownedCapabilities.forEach((cap) => {
        if (capabilityOwners.get(cap) === gene.manifest.id) {
          capabilityInvokers.delete(cap);
          capabilityOwners.delete(cap);
        }
      });
      ownedCommands.forEach((cmd) => {
        if (registeredCommands.get(cmd)?.geneId === gene.manifest.id) {
          registeredCommands.delete(cmd);
        }
      });
      pendingCapCalls.forEach((p) => {
        window.clearTimeout(p.timer);
        p.reject(new Error('Gene unmounted'));
      });
      pendingCmdCalls.forEach((p) => {
        window.clearTimeout(p.timer);
        p.reject(new Error('Gene unmounted'));
      });
    };
  }, [gene.manifest.id, gene.manifest.updatedAt, gene.bundle, isRail]);

  if (runtimeError) {
    return (
      <div
        style={{
          padding: 12,
          margin: 6,
          borderRadius: 12,
          background: 'rgba(225, 29, 72, 0.12)',
          border: '1px solid rgba(225, 29, 72, 0.38)',
          color: 'var(--danger, #e11d48)',
          fontSize: 12,
        }}
      >
        <div style={{ fontWeight: 650, marginBottom: 4 }}>
          물리 샌드박스 격리됨: {gene.manifest.name}
        </div>
        <div style={{ opacity: 0.9, marginBottom: 8, wordBreak: 'break-word' }}>{runtimeError}</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            className="pill-btn primary"
            style={{ height: 24, fontSize: 11, padding: '0 8px' }}
            onClick={() =>
              ctx.openEvolution(gene.manifest.id, `런타임 에러를 수정해줘: ${runtimeError}`)
            }
          >
            AI 자동 수리
          </button>
          <button
            className="pill-btn"
            style={{ height: 24, fontSize: 11, padding: '0 8px' }}
            onClick={() => ctx.onDisableGene(gene.manifest.id)}
          >
            비활성화
          </button>
          <button
            className="pill-btn danger"
            style={{ height: 24, fontSize: 11, padding: '0 8px' }}
            onClick={ctx.onRollback}
          >
            되돌리기
          </button>
        </div>
      </div>
    );
  }

  if (!runtimeScript) return null;

  // Strict CSP blocks all network exfiltration (connect-src 'none', img-src data:, default-src 'none')
  // sandbox="allow-scripts" WITHOUT allow-same-origin enforces an opaque `null` origin at Chromium engine level!
  const escapedScript = runtimeScript.replace(/<\/script>/gi, '<\\/script>');
  const srcDoc = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:;" />
<style>
  * { box-sizing: border-box; }
  html, body, #root {
    margin: 0;
    padding: 0;
    width: 100%;
    height: ${isBottomOrTop ? 'auto' : '100%'};
    background: transparent;
    color: var(--text, #1d1d1f);
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'SF Pro Display', 'Pretendard', sans-serif;
    letter-spacing: -0.011em;
    font-variant-numeric: tabular-nums;
    -webkit-font-smoothing: antialiased;
    overflow: ${isBottomOrTop ? 'hidden' : 'auto'};
  }
  #root { display: flex; flex-direction: column; }
  /* 레일 Gene은 셸이 안쪽 여백을 준다: 어떤 Gene도 카드 테두리에 붙거나 잘리지 않게 */
  ${isRail ? '#root { padding: 10px; }' : ''}
  button, input, textarea, select { font-family: inherit; letter-spacing: inherit; }
  ::-webkit-scrollbar { width: 5px; height: 5px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb { background: rgba(128, 128, 128, 0.28); border-radius: 999px; }
</style>
</head>
<body>
<div id="root"></div>
<script>${escapedScript}</script>
</body>
</html>`;

  return (
    <iframe
      key={`${gene.manifest.id}-${gene.manifest.updatedAt}-${hashBundle(gene.bundle)}`}
      ref={iframeRef}
      title={`Sandboxed Gene: ${gene.manifest.name}`}
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      style={{
        width: '100%',
        height: isBottomOrTop ? (contentHeight ? `${contentHeight}px` : '38px') : '100%',
        minHeight: isBottomOrTop ? 36 : 160,
        border: 'none',
        background: 'transparent',
        display: 'block',
        flex: isBottomOrTop ? '0 0 auto' : 1,
      }}
    />
  );
};
