import { loadShellOverride, saveGene } from './store';
import type {
  CompiledGene,
  EvolutionRequest,
  EvolutionResult,
  GeneCapability,
  GeneManifest,
  SlotName,
} from '../shared/types';

export interface GeneratedGenePayload {
  action?: 'upsert' | 'delete' | 'shell';
  deleteIds?: string[];
  shell?: {
    reset?: boolean;
    themeName: string;
    layoutMode?: 'default' | 'bottom-nav' | 'zen-compact';
    customCss: string;
  };
  id?: string;
  name?: string;
  description?: string;
  kind?: Array<'ui' | 'web' | 'agent'>;
  slots?: {
    mount: SlotName;
    hide?: SlotName[];
  };
  web?: {
    urlPatterns: string[];
    css?: string;
    js?: string;
  };
  permissions?: string[];
  riskLevel?: 0 | 1 | 2;
  provides?: GeneCapability[];
  subscribes?: string[];
  emits?: string[];
  code?: string;
}

export function matchBuiltInShellOverride(prompt: string): GeneratedGenePayload['shell'] | null {
  const p = prompt.toLowerCase();
  const isShellTarget =
    /(브라우저|전체|셸|shell|테마|theme|주소창|툴바|레이아웃|옵시디언|사이버펑크|하단바|obsidian|cyberpunk|bottom.*nav|dark\s*glass)/i.test(p);
  if (!isShellTarget) return null;

  if (/(초기화|원래|기본|리셋|reset|restore)/i.test(p) && /(테마|셸|레이아웃|디자인|글래스|theme|shell)/i.test(p)) {
    return { reset: true, themeName: 'Default Silver Liquid Glass', layoutMode: 'default', customCss: '' };
  }

  if (/(주소창|툴바|네비게이션).*(아래|하단|밑)|하단\s*주소창|bottom.*nav/i.test(p)) {
    const prev = loadShellOverride();
    return {
      themeName: prev?.themeName ? `${prev.themeName} + Bottom Nav` : 'Bottom Address Bar (Tier 2)',
      layoutMode: 'bottom-nav',
      customCss: prev?.customCss || '',
    };
  }

  if (/(옵시디언|다크\s*(리퀴드|글래스|테마|브라우저)|어두운\s*테마|obsidian|dark\s*glass)/i.test(p)) {
    const prev = loadShellOverride();
    return {
      themeName: 'Obsidian Dark Liquid Glass (Tier 2)',
      layoutMode: prev?.layoutMode || 'default',
      customCss: `
:root {
  --bg: rgba(18, 20, 26, 0.78);
  --surface: rgba(32, 35, 44, 0.62);
  --surface-2: rgba(44, 48, 60, 0.78);
  --glass-bg: linear-gradient(180deg, rgba(46, 50, 62, 0.72) 0%, rgba(30, 33, 42, 0.58) 100%);
  --glass-bg-hover: linear-gradient(180deg, rgba(58, 63, 78, 0.82) 0%, rgba(38, 42, 54, 0.68) 100%);
  --glass-shadow: inset 0 1px 0 rgba(255,255,255,0.14), 0 0 0 0.5px rgba(0,0,0,0.5), 0 14px 34px rgba(0,0,0,0.42);
  --glass-shadow-sm: inset 0 1px 0 rgba(255,255,255,0.12), 0 0 0 0.5px rgba(0,0,0,0.45), 0 4px 14px rgba(0,0,0,0.28);
  --border: rgba(255, 255, 255, 0.14);
  --border-subtle: rgba(255, 255, 255, 0.08);
  --well-bg: rgba(255, 255, 255, 0.06);
  --text: #f5f5f7;
  --muted: #a1a1a6;
  --muted-light: #6e6e73;
  --accent: #0a84ff;
  --accent-hover: #409cff;
  --accent-soft: rgba(10, 132, 255, 0.18);
}
.app-shell {
  background:
    radial-gradient(56% 46% at 16% 2%, rgba(10, 132, 255, 0.14), transparent 64%),
    radial-gradient(52% 44% at 86% 8%, rgba(94, 92, 230, 0.14), transparent 64%),
    linear-gradient(180deg, rgba(20, 22, 28, 0.88) 0%, rgba(14, 16, 22, 0.86) 100%) !important;
}
.internal-page {
  background:
    radial-gradient(50% 42% at 18% 10%, rgba(10, 132, 255, 0.12), transparent 62%),
    linear-gradient(180deg, rgba(22, 24, 32, 0.92) 0%, rgba(16, 18, 24, 0.90) 100%) !important;
}
.card, .rail-gene-card, .viewport-container, .url-capsule, .ask-agents-pill {
  background: linear-gradient(180deg, rgba(44, 48, 58, 0.76) 0%, rgba(30, 33, 42, 0.64) 100%) !important;
  border-color: rgba(255, 255, 255, 0.14) !important;
}
.seg-btn.active { background: rgba(255, 255, 255, 0.16) !important; color: #f5f5f7 !important; box-shadow: inset 0 1px 0 rgba(255,255,255,0.18) !important; }
.vibe-modal { background: linear-gradient(180deg, rgba(38, 42, 52, 0.94), rgba(26, 29, 38, 0.92)) !important; border-color: rgba(255,255,255,0.16) !important; }
.url-input, .glass-select, .vibe-textarea, .toast-ribbon, .proactive-ribbon, .omnibox-dropdown { background: rgba(34, 38, 48, 0.86) !important; color: #f5f5f7 !important; border-color: rgba(255,255,255,0.14) !important; }
`,
    };
  }

  if (/(사이버펑크|네온\s*(글래스|테마)|cyberpunk)/i.test(p)) {
    const prev = loadShellOverride();
    return {
      themeName: 'Cyberpunk Neon Glass (Tier 2)',
      layoutMode: prev?.layoutMode || 'default',
      customCss: `
:root {
  --text: #f5f3ff;
  --muted: #c4b5fd;
  --accent: #f43f5e;
  --accent-hover: #fb7185;
  --glass-bg: linear-gradient(168deg, rgba(244,63,94,0.16) 0%, rgba(14,16,32,0.52) 55%, rgba(6,182,212,0.18) 100%);
  --glass-shadow: inset 0 1px 1px rgba(255,255,255,0.35), inset 2px 0 6px rgba(244,63,94,0.45), inset -2px 0 6px rgba(6,182,212,0.45), 0 14px 34px rgba(0,0,0,0.5);
  --border: rgba(244, 63, 94, 0.42);
  --border-subtle: rgba(6, 182, 212, 0.24);
}
.app-shell, .internal-page {
  background:
    radial-gradient(50% 42% at 15% 6%, rgba(244, 63, 94, 0.25), transparent 58%),
    radial-gradient(52% 45% at 86% 10%, rgba(6, 182, 212, 0.26), transparent 60%),
    linear-gradient(160deg, rgba(14, 10, 28, 0.90) 0%, rgba(8, 12, 26, 0.92) 100%) !important;
}
.ask-agents-pill, .url-input, .vibe-modal, .vibe-textarea, .chip, .badge, .toast-ribbon, .proactive-ribbon { background: rgba(20, 16, 40, 0.80) !important; color: #f5f3ff !important; border-color: rgba(6, 182, 212, 0.48) !important; }
`,
    };
  }

  return null;
}

export function buildDemoGene(
  req: EvolutionRequest,
  existing?: CompiledGene
): GeneratedGenePayload | null {
  const p = req.prompt.toLowerCase();

  // 1) Emergent Browser × OS Synthesis Gene
  if (/(닫으면|종료하면|창발|합성|auto.*disconnect|when.*youtube.*close|자동으로.*(헤드폰|블루투스|음소거))/i.test(p)) {
    return {
      id: 'emergent-media-exit-guard',
      name: '창발 자동화: 미디어 탭 종료 시 헤드폰 자동 해제',
      description: 'browser:tabClosed 이벤트를 구독해 유튜브/회의 탭이 닫히면 맥북 블루투스 헤드폰 연결을 자동 해제합니다.',
      kind: ['ui', 'agent'],
      slots: { mount: 'bottom-bar' },
      permissions: ['tabs:read', 'mcp:call'],
      riskLevel: 2,
      provides: [{ capability: 'emergent.mediaExitGuard', description: 'Auto-disconnect headphones when media tabs close' }],
      subscribes: ['browser:tabClosed'],
      emits: ['emergent:btAutoDisconnected'],
      code: `import React, { useState, useEffect } from 'react';

export default function EmergentMediaExitGuard({ sdk }: { sdk: any }) {
  const [armed, setArmed] = useState(true);
  const [lastTrigger, setLastTrigger] = useState('Watching YouTube / Meet tab close events...');

  useEffect(() => {
    const off = sdk.bus.on('browser:tabClosed', async (payload: any) => {
      if (!armed) return;
      const url = String(payload?.url || '').toLowerCase();
      if (!/(youtube\\.com|youtu\\.be|meet\\.google\\.com|zoom\\.us|netflix\\.com)/i.test(url)) return;

      setLastTrigger('Triggered: ' + (payload?.title || url));
      const bt = await sdk.mcp.callTool('emergent-macos', 'bt_list_devices', {});
      const connected = (bt?.content?.devices || []).filter((d: any) => d.connected);
      const headphone = connected.find((d: any) => /(airpods|buds|headphone|sony|bose|beats|wh-|wf-|헤드폰|이어폰)/i.test(d.name)) || connected[0];

      if (headphone) {
        const res = await sdk.mcp.callTool('emergent-macos', 'bt_disconnect', { device: headphone.address || headphone.name });
        const msg = res?.ok ? ('Disconnected ' + headphone.name) : 'Audio mute fallback';
        setLastTrigger(msg);
        sdk.ui.showToast('창발 자동화: ' + msg);
        sdk.bus.emit('emergent:btAutoDisconnected', { device: headphone.name });
      } else {
        await sdk.mcp.callTool('emergent-macos', 'audio_set', { muted: true });
        setLastTrigger('No headphones -> muted MacBook audio');
        sdk.ui.showToast('창발 자동화: 미디어 탭 종료로 음소거했습니다.');
      }
    });
    return off;
  }, [armed]);

  return (
    <div style={{ height: 36, padding: '0 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 12, color: 'var(--text)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, overflow: 'hidden' }}>
        <strong style={{ whiteSpace: 'nowrap' }}>창발 자동화 (YouTube → Bluetooth)</strong>
        <span style={{ color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lastTrigger}</span>
      </div>
      <button onClick={() => setArmed((v) => !v)} style={{ background: armed ? 'rgba(16,185,129,0.16)' : 'rgba(255,255,255,0.5)', border: '1px solid rgba(255,255,255,0.85)', color: armed ? '#047857' : 'var(--muted)', borderRadius: 999, padding: '3px 10px', fontSize: 11, fontWeight: 650, cursor: 'pointer', flexShrink: 0 }}>
        {armed ? '● Armed' : '○ Paused'}
      </button>
    </div>
  );
}`,
    };
  }

  // 2) Live DOM Picker CSS Mod
  if (req.pickedElement?.selector) {
    const sel = req.pickedElement.selector;
    const host = req.pickedElement.hostname || '*';
    const isHide = /(숨겨|숨기|없애|제거|지워|가려|hide|remove)/i.test(p);
    const isHighlight = /(강조|테두리|하이라이트|highlight)/i.test(p);
    const isBigger = /(크게|키워|확대|font|bigger)/i.test(p);
    if (isHide || isHighlight || isBigger) {
      const css = isHide
        ? `${sel} { display: none !important; }`
        : isHighlight
          ? `${sel} { outline: 3px solid #6366f1 !important; border-radius: 10px !important; }`
          : `${sel} { font-size: 1.25em !important; line-height: 1.65 !important; }`;
      return {
        id: `dom-mod-${host.replace(/[^a-z0-9]/gi, '-')}-${Date.now().toString(36).slice(-4)}`,
        name: `${host} DOM Mod (${isHide ? 'Hide' : isHighlight ? 'Highlight' : 'Enlarge'})`,
        description: `Persistent CSS rule on ${sel}`,
        kind: ['web'],
        slots: { mount: 'overlay' },
        web: { urlPatterns: [`*://${host}/*`], css },
        permissions: ['web:modify'],
        riskLevel: 1,
        code: `import React from 'react';\nexport default function DomModGene() { return null; }`,
      };
    }
  }

  // 3) Real macOS Bluetooth / Headphones / Audio Control Gene
  if (existing?.manifest.id === 'macos-bluetooth-audio' || /(헤드폰|에어팟|이어폰|블루투스|bluetooth|airpods|headphone|볼륨|음소거|오디오|스피커|volume|mute)/i.test(p)) {
    const mountSlot: SlotName = req.targetSlot && req.targetSlot !== 'tab-strip' ? req.targetSlot : 'right-rail';
    return {
      id: 'macos-bluetooth-audio',
      name: '맥북 헤드폰 · 블루투스 컨트롤',
      description: 'Control connected MacBook Bluetooth headphones & system audio via emergent-macos MCP.',
      kind: ['ui'],
      slots: { mount: mountSlot },
      permissions: ['mcp:call'],
      riskLevel: 2,
      provides: [{ capability: 'macos.bluetoothAudio', description: 'Live MacBook Bluetooth & audio widget' }],
      code: `import React, { useState, useEffect, useCallback } from 'react';

export default function MacBluetoothAudioGene({ sdk }: { sdk: any }) {
  const [devices, setDevices] = useState<any[]>([]);
  const [hint, setHint] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyAddr, setBusyAddr] = useState('');
  const [audio, setAudio] = useState({ outputVolume: 50, outputMuted: false });

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [btRes, audioRes] = await Promise.all([
        sdk.mcp.callTool('emergent-macos', 'bt_list_devices', {}),
        sdk.mcp.callTool('emergent-macos', 'audio_get', {}),
      ]);
      if (btRes?.ok && btRes.content) {
        setDevices(btRes.content.devices || []);
        setHint(btRes.content.hint || '');
      }
      if (audioRes?.ok && audioRes.content) setAudio(audioRes.content);
    } finally {
      setLoading(false);
    }
  }, [sdk]);

  useEffect(() => { refresh(); }, [refresh]);

  const toggleDevice = async (dev: any) => {
    setBusyAddr(dev.address || dev.name);
    const res = await sdk.mcp.callTool('emergent-macos', dev.connected ? 'bt_disconnect' : 'bt_connect', { device: dev.address || dev.name });
    setBusyAddr('');
    sdk.ui.showToast(res?.ok ? (res.content?.message || dev.name) : (res?.error || 'Bluetooth action failed'));
    refresh();
  };

  const setVolume = async (vol: number) => {
    setAudio((a) => ({ ...a, outputVolume: vol }));
    const res = await sdk.mcp.callTool('emergent-macos', 'audio_set', { volume: vol });
    if (res?.ok && res.content) setAudio(res.content);
  };

  const toggleMute = async () => {
    const res = await sdk.mcp.callTool('emergent-macos', 'audio_set', { muted: !audio.outputMuted });
    if (res?.ok && res.content) setAudio(res.content);
  };

  const connected = devices.filter((d) => d.connected);
  const paired = devices.filter((d) => !d.connected);

  return (
    <section style={{ width: '100%', padding: 13, display: 'flex', flexDirection: 'column', gap: 11, color: 'var(--text)', fontSize: 12.5 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ fontSize: 13.5 }}>헤드폰 · Bluetooth</strong>
        <button onClick={refresh} style={{ background: 'var(--glass-bg)', border: '1px solid rgba(255,255,255,0.88)', borderRadius: 999, padding: '3px 9px', fontSize: 11, cursor: 'pointer', color: 'var(--text)' }}>
          {loading ? '...' : '↻'}
        </button>
      </div>
      <div style={{ padding: 10, borderRadius: 14, background: 'rgba(255,255,255,0.42)', border: '1px solid rgba(255,255,255,0.85)', display: 'flex', flexDirection: 'column', gap: 7 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--muted)' }}>Audio · {audio.outputMuted ? 'Muted' : audio.outputVolume + '%'}</span>
          <button onClick={toggleMute} style={{ background: audio.outputMuted ? 'rgba(225,29,72,0.16)' : 'rgba(255,255,255,0.72)', border: '1px solid rgba(255,255,255,0.9)', borderRadius: 999, padding: '2px 9px', fontSize: 11, fontWeight: 600, cursor: 'pointer', color: audio.outputMuted ? '#be123c' : 'var(--text)' }}>
            {audio.outputMuted ? 'Unmute' : 'Mute'}
          </button>
        </div>
        <input type="range" min={0} max={100} value={audio.outputVolume} onChange={(e) => setVolume(Number(e.target.value))} style={{ width: '100%', accentColor: 'var(--accent)', cursor: 'pointer' }} />
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ fontSize: 11, fontWeight: 650, color: 'var(--muted)' }}>Connected ({connected.length})</div>
        {connected.length === 0 ? (
          <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>{loading ? 'Scanning...' : 'No connected Bluetooth devices'}</div>
        ) : (
          connected.map((dev) => (
            <div key={dev.address || dev.name} style={{ padding: '8px 10px', borderRadius: 12, background: 'rgba(255,255,255,0.58)', border: '1px solid rgba(255,255,255,0.9)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dev.name}</div>
                {dev.battery && <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Battery {dev.battery}</div>}
              </div>
              <button disabled={busyAddr === (dev.address || dev.name)} onClick={() => toggleDevice(dev)} style={{ background: 'rgba(225,29,72,0.14)', border: '1px solid rgba(225,29,72,0.32)', color: '#be123c', borderRadius: 999, padding: '4px 10px', fontSize: 11, fontWeight: 600, cursor: 'pointer', flexShrink: 0 }}>
                Disconnect
              </button>
            </div>
          ))
        )}
      </div>
      {paired.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div style={{ fontSize: 11, fontWeight: 650, color: 'var(--muted)' }}>Paired ({paired.length})</div>
          {paired.slice(0, 5).map((dev) => (
            <div key={dev.address || dev.name} style={{ padding: '6px 10px', borderRadius: 10, background: 'rgba(255,255,255,0.34)', border: '1px solid rgba(255,255,255,0.75)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--muted)' }}>{dev.name}</span>
              <button disabled={busyAddr === (dev.address || dev.name)} onClick={() => toggleDevice(dev)} style={{ background: 'var(--glass-bg)', border: '1px solid rgba(255,255,255,0.88)', color: 'var(--text)', borderRadius: 999, padding: '3px 9px', fontSize: 11, cursor: 'pointer', flexShrink: 0 }}>Connect</button>
            </div>
          ))}
        </div>
      )}
      {hint && <div style={{ fontSize: 11, color: 'var(--muted)' }}>{hint}</div>}
    </section>
  );
}`,
    };
  }

  // 4) Real live Memory & CPU Monitor
  if (existing?.manifest.id === 'memory-monitor' || /(메모리|차지량|ram|cpu|리소스|성능\s*모니터|memory)/i.test(p)) {
    const mountSlot: SlotName = req.targetSlot && req.targetSlot !== 'tab-strip' ? req.targetSlot : 'bottom-bar';
    return {
      id: 'memory-monitor',
      name: '실시간 메모리 · CPU 모니터',
      description: 'Live Electron/Chromium RAM, CPU, and process breakdown via sdk.system.getMetrics().',
      kind: ['ui'],
      slots: { mount: mountSlot },
      permissions: ['system:metrics'],
      riskLevel: 0,
      code: `import React, { useState, useEffect } from 'react';

export default function MemoryMonitorGene({ sdk }: { sdk: any }) {
  const [m, setM] = useState<any>(null);
  useEffect(() => {
    let alive = true;
    const poll = () => sdk.system.getMetrics().then((d: any) => alive && setM(d)).catch(() => {});
    poll();
    const t = window.setInterval(poll, 2000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  if (!m) return <div style={{ padding: '8px 14px', fontSize: 12, color: 'var(--muted)' }}>메모리 측정 중...</div>;
  const barColor = m.systemUsedPercent > 94 ? 'var(--danger)' : m.systemUsedPercent > 82 ? 'var(--warning)' : 'var(--accent)';
  return (
    <div style={{ height: 34, padding: '0 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, fontSize: 11.5, color: 'var(--text)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--success)' }} />
          브라우저 RAM {m.appMemoryMB} MB
        </strong>
        <span style={{ color: 'var(--muted)' }}>CPU {m.cpuPercent}%</span>
        <span style={{ color: 'var(--muted)' }}>프로세스 {m.processCount}개</span>
        <span style={{ color: 'var(--muted)' }}>시스템 {m.systemUsedGB} / {m.systemTotalGB} GB ({m.systemUsedPercent}%)</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
        <div style={{ width: 76, height: 4, borderRadius: 999, background: 'rgba(15,23,42,0.08)', overflow: 'hidden' }}>
          <div style={{ width: m.systemUsedPercent + '%', height: '100%', background: barColor, borderRadius: 999, transition: 'width 0.3s ease' }} />
        </div>
        {(m.breakdown || []).slice(0, 3).map((b: any) => (
          <span key={b.type} style={{ fontSize: 10.5, padding: '2px 7px', borderRadius: 6, background: 'rgba(15,23,42,0.045)', color: 'var(--muted)' }}>
            {b.type} {b.memoryMB}MB
          </span>
        ))}
      </div>
    </div>
  );
}`,
    };
  }

  // 5) Vertical Project Tabs (Scenario A)
  if (existing?.manifest.id === 'vertical-project-tabs' || /(수직|탭바|탭\s*정리|탭\s*분류|vertical\s*tab|프로젝트.*탭)/i.test(p)) {
    const withSearch = true;
    const withGroupClose = true;
    return {
      id: 'vertical-project-tabs',
      name: '프로젝트별 자동 분류 수직 탭바',
      description: 'AI-clustered vertical project tab sidebar replacing the default horizontal tab strip.',
      kind: ['ui'],
      slots: { mount: 'left-rail', hide: ['tab-strip'] },
      permissions: ['tabs:read', 'tabs:write', 'ai:classify'],
      riskLevel: 0,
      provides: [{ capability: 'tabs.projectGroups', description: 'AI-grouped vertical tabs' }],
      code: `import React, { useState, useEffect, useMemo } from 'react';

export default function VerticalProjectTabs({ sdk }: { sdk: any }) {
  const [groups, setGroups] = useState<Record<string, string>>({});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  ${withSearch ? "const [query, setQuery] = useState('');" : ''}
  const tabs = sdk.tabs.list || [];
  const activeId = sdk.tabs.activeTabId;
  const sig = tabs.map((t: any) => t.id + ':' + t.title + ':' + t.url).join('|');

  useEffect(() => {
    let cancelled = false;
    sdk.ai.classify(tabs.map((t: any) => ({ id: t.id, title: t.title, url: t.url })), '프로젝트 및 주제별 자동 분류')
      .then((res: Record<string, string>) => { if (!cancelled) setGroups(res); }).catch(() => {});
    return () => { cancelled = true; };
  }, [sig]);

  const grouped = useMemo(() => {
    const bucket: Record<string, any[]> = {};
    for (const tab of tabs) {
      ${withSearch ? `if (query.trim() && !(tab.title + ' ' + tab.url).toLowerCase().includes(query.toLowerCase())) continue;` : ''}
      const g = groups[tab.id] || '분류 중...';
      if (!bucket[g]) bucket[g] = [];
      bucket[g].push(tab);
    }
    return Object.entries(bucket);
  }, [tabs, groups${withSearch ? ', query' : ''}]);

  ${withGroupClose ? `const closeGroup = async (gt: any[], e: React.MouseEvent) => { e.stopPropagation(); for (const t of gt) await sdk.tabs.close(t.id); };` : ''}

  return (
    <aside style={{ width: '100%', flex: 1, display: 'flex', flexDirection: 'column', background: 'transparent', color: 'var(--text)', fontSize: 12.5, userSelect: 'none', minHeight: 0 }}>
      <div style={{ padding: '12px 12px 8px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 650, fontSize: 13 }}>
          <span>프로젝트 탭</span>
          <span style={{ fontSize: 11, padding: '1px 6px', borderRadius: 6, background: 'var(--accent-soft, rgba(0,122,255,0.1))', color: 'var(--accent)', fontWeight: 600 }}>{tabs.length}</span>
        </div>
        <button onClick={() => sdk.tabs.create('emergent://newtab')} style={{ background: 'rgba(15,23,42,0.05)', border: 'none', color: 'var(--text)', borderRadius: 8, width: 24, height: 24, cursor: 'pointer', fontSize: 15, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
      </div>
      ${withSearch ? `<div style={{ padding: '0 10px 8px' }}><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="탭 검색..." style={{ width: '100%', boxSizing: 'border-box', background: 'var(--well-bg, rgba(15,23,42,0.045))', border: '0.5px solid var(--border-subtle)', borderRadius: 9, padding: '6px 10px', color: 'var(--text)', fontSize: 12, outline: 'none' }} /></div>` : ''}
      <div style={{ flex: 1, overflowY: 'auto', padding: '4px 8px 14px' }}>
        {grouped.map(([groupName, groupTabs]) => {
          const isCollapsed = Boolean(collapsed[groupName]);
          return (
            <div key={groupName} style={{ marginBottom: 10 }}>
              <div onClick={() => setCollapsed((p) => ({ ...p, [groupName]: !p[groupName] }))} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 6px', borderRadius: 7, cursor: 'pointer', color: 'var(--muted)', fontSize: 11, fontWeight: 600 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ fontSize: 9, opacity: 0.7 }}>{isCollapsed ? '▸' : '▾'}</span>
                  <span>{groupName}</span>
                  <span style={{ opacity: 0.65, fontSize: 10.5 }}>{groupTabs.length}</span>
                </span>
                ${withGroupClose ? `<button onClick={(e) => closeGroup(groupTabs, e)} style={{ background: 'transparent', border: 'none', color: 'var(--muted-light, #86868b)', cursor: 'pointer', fontSize: 10.5 }}>닫기</button>` : ''}
              </div>
              {!isCollapsed && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 2 }}>
                  {groupTabs.map((tab: any) => {
                    const active = tab.id === activeId;
                    return (
                      <div key={tab.id} onClick={() => sdk.tabs.activate(tab.id)} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 9px', borderRadius: 9, cursor: 'pointer', background: active ? 'rgba(255,255,255,0.86)' : 'transparent', boxShadow: active ? 'inset 0 1px 0 #fff, 0 1px 3px rgba(15,23,42,0.06), 0 0 0 0.5px rgba(15,23,42,0.05)' : 'none', color: 'var(--text)', fontWeight: active ? 600 : 450 }}>
                        <span style={{ width: 6, height: 6, borderRadius: '50%', background: active ? 'var(--accent)' : 'rgba(15,23,42,0.18)', flexShrink: 0 }} />
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12.5 }} title={tab.url}>{tab.title || tab.url}</span>
                        <button onClick={(e) => { e.stopPropagation(); sdk.tabs.close(tab.id); }} style={{ background: 'transparent', border: 'none', color: 'var(--muted)', opacity: active ? 0.8 : 0.45, cursor: 'pointer', fontSize: 13, padding: '0 2px' }}>×</button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}`,
    };
  }

  // 6) YouTube Zen / Dark Mode Web Gene
  if (/(웹페이지|사이트|유튜브|youtube|다크\s*모드|집중\s*모드|광고|쇼츠|shorts|읽기\s*모드)/i.test(p)) {
    const isYoutube = /유튜브|youtube|쇼츠|shorts/i.test(p);
    const activeHost = (() => {
      try {
        if (req.activeTabUrl && !req.activeTabUrl.startsWith('emergent://')) {
          return `*://${new URL(req.activeTabUrl).hostname}/*`;
        }
      } catch {
        // ignore
      }
      return '*://*/*';
    })();
    // No generic focus recipe yet. Never substitute a site-wide color inversion.
    if (!isYoutube && !/(다크\s*모드|dark\s*mode|색상?\s*반전)/i.test(p)) return null;
    const urlPattern = isYoutube ? '*://*.youtube.com/*' : activeHost;
    const css = isYoutube
      ? `ytd-rich-section-renderer, ytd-reel-shelf-renderer, ytd-rich-shelf-renderer[is-shorts], a[title="Shorts"], ytd-mini-guide-entry-renderer[aria-label="Shorts"], #related, #secondary, #secondary-inner, #comments, .ytp-ce-element, .ytp-endscreen-content { display: none !important; }\nytd-watch-flexy #columns { justify-content: center !important; }\nytd-watch-flexy #primary { max-width: 1280px !important; width: 100% !important; margin: 0 auto !important; padding-right: 0 !important; }`
      : `html { filter: invert(0.92) hue-rotate(180deg) !important; background: #111 !important; }\nimg, video, picture, iframe, svg { filter: invert(1) hue-rotate(180deg) !important; }`;
    return {
      id: isYoutube ? 'youtube-zen-web-gene' : 'site-dark-focus-web-gene',
      name: isYoutube ? '유튜브 집중 모드 (Web Gene)' : '웹사이트 실시간 다크모드 (Web Gene)',
      description: isYoutube ? 'Hides YouTube Shorts, recommended feed & comments.' : `Live CSS dark mode on ${urlPattern}`,
      kind: ['web'],
      slots: { mount: 'overlay' },
      web: { urlPatterns: [urlPattern], css },
      permissions: ['web:modify'],
      riskLevel: 1,
      code: `import React from 'react';\nexport default function WebGeneBadge() { return null; }`,
    };
  }

  return null;
}

export async function createScheduledAgentGene(
  name: string,
  goal: string,
  intervalMinutes = 0
): Promise<EvolutionResult> {
  const cleanName = name.trim() || `Agent: ${goal.slice(0, 18)}`;
  const id = `agent-${Date.now().toString(36)}`;
  const now = new Date().toISOString();
  const safeGoal = JSON.stringify(goal);
  const safeName = JSON.stringify(cleanName);

  const code = `import React, { useState, useEffect, useCallback } from 'react';

export default function ScheduledAgentGene({ sdk }: { sdk: any }) {
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState('');
  const [lastRun, setLastRun] = useState('');
  const [intervalMin, setIntervalMin] = useState(${Math.max(0, Math.round(intervalMinutes))});

  const execute = useCallback(async () => {
    if (running) return;
    setRunning(true);
    try {
      const res = await sdk.web.runAgent(${safeGoal}, 8);
      setLastRun(new Date().toLocaleTimeString());
      setSummary(res?.summary || res?.error || 'Done');
      sdk.bus.emit('agent:completed', { name: ${safeName}, ok: Boolean(res?.ok) });
      sdk.ui.showToast('' + ${safeName} + ' completed');
    } catch (e: any) {
      setSummary(e?.message || 'Error');
    } finally {
      setRunning(false);
    }
  }, [running]);

  useEffect(() => {
    if (!intervalMin || intervalMin <= 0) return;
    const t = window.setInterval(execute, intervalMin * 60_000);
    return () => window.clearInterval(t);
  }, [intervalMin, execute]);

  return (
    <section style={{ width: '100%', padding: 13, display: 'flex', flexDirection: 'column', gap: 9, color: 'var(--text)', fontSize: 12.5 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
        <strong style={{ fontSize: 13 }}>{${safeName}}</strong>
        <button disabled={running} onClick={execute} style={{ background: 'linear-gradient(135deg,#6366f1,#38bdf8)', border: '1px solid rgba(255,255,255,0.75)', color: '#fff', borderRadius: 999, padding: '4px 10px', fontSize: 11, fontWeight: 650, cursor: 'pointer' }}>
          {running ? '...' : '▶ Run'}
        </button>
      </div>
      <div style={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.45 }}>{${safeGoal}}</div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11 }}>
        <span style={{ color: 'var(--muted)' }}>Schedule:</span>
        <select value={intervalMin} onChange={(e) => setIntervalMin(Number(e.target.value))} style={{ background: 'rgba(255,255,255,0.65)', border: '1px solid rgba(255,255,255,0.88)', borderRadius: 999, padding: '2px 8px', fontSize: 11, color: 'var(--text)' }}>
          <option value={0}>Manual</option>
          <option value={15}>Every 15m</option>
          <option value={30}>Every 30m</option>
          <option value={60}>Every 1h</option>
        </select>
      </div>
      {lastRun && <div style={{ fontSize: 10.5, color: 'var(--muted)' }}>Last run: {lastRun}</div>}
      {summary && <div style={{ padding: 8, borderRadius: 10, background: 'rgba(255,255,255,0.45)', border: '1px solid rgba(255,255,255,0.82)', fontSize: 11.5, whiteSpace: 'pre-wrap', maxHeight: 140, overflowY: 'auto' }}>{summary}</div>}
    </section>
  );
}`;

  const manifest: GeneManifest = {
    id,
    name: cleanName,
    version: '1.0.0',
    tier: 1,
    kind: ['agent', 'ui'],
    description: `Scheduled web agent: ${goal}`,
    createdFromPrompt: goal,
    enabled: true,
    sandboxMode: 'iframe',
    slots: { mount: 'right-rail' },
    agent: { goal, maxSteps: 8, intervalMinutes },
    permissions: ['agent:run', 'web:read', 'mcp:call'],
    riskLevel: 2,
    provides: [{ capability: `agent.${id}`, description: goal }],
    emits: ['agent:completed'],
    createdAt: now,
    updatedAt: now,
  };

  const saved = await saveGene(manifest, code, `feat(agent-gene): ${cleanName}`);
  return saved.ok ? { ok: true, action: 'upsert', gene: saved.gene } : { ok: false, error: saved.error };
}
