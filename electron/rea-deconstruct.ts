import fs from 'node:fs';
import path from 'node:path';
import type { WebContents } from 'electron';
import { EMERGENT_HOME, ensureStorageInitialized, getBlockedDomains } from './store';
import {
  callMcpTool,
  connectMcpServer,
  listMcpServers,
  REA_MCP_SERVER_ID,
} from './mcp-host';
import { isSensitiveDomain } from './web-agent';
import type { EvolutionProgress, SiteReaBlueprint } from '../shared/types';

const REA_CAPTURES_DIR = path.join(EMERGENT_HOME, 'rea-captures');

const AUTO_REA_PATTERN =
  /(분해|역공학|리버스|\brea\b|기능.*추출|기능.*복제|기능.*가져|이\s*사이트.*만들|이\s*웹.*만들|현재\s*사이트.*만들|deconstruct|reverse\s*engineer|clone.*feature|extract.*feature)/i;

export function shouldAutoUseRea(prompt: string, activeTabUrl?: string): boolean {
  if (!activeTabUrl || !/^https?:\/\//i.test(activeTabUrl)) return false;
  return AUTO_REA_PATTERN.test(prompt);
}

interface RawPageCapture {
  url: string;
  title: string;
  metaDescription: string;
  frameworks: string[];
  uiFeatures: string[];
  apiEndpoints: string[];
  storageKeys: string[];
  designTokens: {
    background: string;
    color: string;
    fontFamily: string;
    cssVars: Record<string, string>;
  };
  htmlExcerpt: string;
  scripts: Array<{ name: string; content: string }>;
}

const CAPTURE_SITE_SCRIPT = `(async () => {
  const safeText = (s, max = 90) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, max);

  // 1. Detect frontend frameworks / runtime hints
  const frameworks = [];
  if (window.__NEXT_DATA__ || document.getElementById('__next')) frameworks.push('Next.js');
  if (window.__NUXT__ || document.getElementById('__nuxt')) frameworks.push('Nuxt');
  if (document.querySelector('[data-reactroot]') || Object.keys(document.body || {}).some((k) => k.startsWith('__react'))) frameworks.push('React');
  if (window.__VUE__ || document.querySelector('[data-v-app]')) frameworks.push('Vue');
  if (document.querySelector('[class*="svelte-"]')) frameworks.push('Svelte');
  if (document.querySelector('meta[name="generator"]')) {
    frameworks.push(safeText(document.querySelector('meta[name="generator"]')?.getAttribute('content'), 40));
  }

  // 2. Extract interactive UI controls, landmarks & feature surface
  const uiFeatures = [];
  const seen = new Set();
  const pushFeature = (label) => {
    if (!label || seen.has(label) || uiFeatures.length >= 45) return;
    seen.add(label);
    uiFeatures.push(label);
  };

  for (const el of document.querySelectorAll('header, nav, aside, main, footer, [role="tablist"], [role="toolbar"], [role="dialog"], form')) {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || tag;
    const aria = safeText(el.getAttribute('aria-label') || el.getAttribute('id') || '', 40);
    pushFeature('landmark:' + role + (aria ? '(' + aria + ')' : ''));
  }

  for (const el of document.querySelectorAll('button, [role="button"], [role="tab"], input, select, textarea, a[href]')) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute('type') || el.getAttribute('role') || tag;
    const label = safeText(
      el.getAttribute('aria-label') ||
      el.getAttribute('placeholder') ||
      el.getAttribute('title') ||
      el.innerText ||
      el.textContent,
      48
    );
    if (!label) continue;
    pushFeature(type + ': ' + label);
  }

  // 3. Observed network/API endpoints (host + pathname only; strip query/auth secrets)
  const apiSet = new Set();
  try {
    for (const entry of performance.getEntriesByType('resource')) {
      if (entry.initiatorType === 'fetch' || entry.initiatorType === 'xmlhttprequest') {
        try {
          const u = new URL(entry.name);
          apiSet.add(u.origin === location.origin ? u.pathname : u.host + u.pathname);
        } catch {}
      }
      if (apiSet.size >= 25) break;
    }
  } catch {}

  // 4. Client storage keys (names only, never values)
  const storageKeys = [];
  try {
    for (let i = 0; i < Math.min(localStorage.length, 25); i++) {
      const k = localStorage.key(i);
      if (k) storageKeys.push(k);
    }
  } catch {}

  // 5. Design tokens
  const cs = getComputedStyle(document.body || document.documentElement);
  const rootStyle = getComputedStyle(document.documentElement);
  const cssVars = {};
  try {
    for (let i = 0; i < rootStyle.length && Object.keys(cssVars).length < 18; i++) {
      const prop = rootStyle[i];
      if (prop && prop.startsWith('--')) {
        const val = rootStyle.getPropertyValue(prop).trim();
        if (val && val.length <= 60) cssVars[prop] = val;
      }
    }
  } catch {}

  // 6. Collect inline, same-origin & CORS-accessible external JS bundles for REA static analysis
  const MAX_SCRIPTS = 6;
  const MAX_TOTAL_BYTES = 420000;
  const scripts = [];
  const usedNames = new Set();
  let totalBytes = 0;
  let inlineIdx = 0;
  for (const s of document.querySelectorAll('script:not([src])')) {
    const type = (s.getAttribute('type') || '').toLowerCase();
    if (type && !type.includes('javascript') && type !== 'module') continue;
    const txt = (s.textContent || '').trim();
    if (txt.length < 40) continue;
    const content = txt.slice(0, 60000);
    if (totalBytes + content.length > MAX_TOTAL_BYTES) break;
    const name = 'inline-' + (++inlineIdx) + '.js';
    usedNames.add(name);
    scripts.push({ name, content });
    totalBytes += content.length;
    if (scripts.length >= 3) break;
  }

  const sameOriginUrls = [];
  const externalUrls = [];
  const seenUrls = new Set();
  for (const s of document.querySelectorAll('script[src]')) {
    try {
      const u = new URL(s.src, location.href);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && !seenUrls.has(u.href)) {
        seenUrls.add(u.href);
        if (u.origin === location.origin) sameOriginUrls.push(u.href);
        else externalUrls.push(u.href);
      }
    } catch {}
  }
  const candidateUrls = sameOriginUrls.concat(externalUrls).slice(0, 12);

  for (let i = 0; i < candidateUrls.length && scripts.length < MAX_SCRIPTS && totalBytes < MAX_TOTAL_BYTES; i++) {
    const srcUrl = candidateUrls[i];
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(srcUrl, { credentials: 'omit', mode: 'cors', signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) {
        const txt = await res.text();
        if (txt.trim().length > 40) {
          const budget = Math.min(120000, MAX_TOTAL_BYTES - totalBytes);
          if (budget <= 40) break;
          const base = srcUrl.split('/').pop()?.split('?')[0]?.replace(/[^a-zA-Z0-9._-]/g, '_') || ('bundle-' + (i + 1) + '.js');
          let finalName = base.endsWith('.js') || base.endsWith('.mjs') ? base : base + '.js';
          if (usedNames.has(finalName)) finalName = (i + 1) + '-' + finalName;
          usedNames.add(finalName);
          const content = txt.slice(0, budget);
          scripts.push({ name: finalName, content });
          totalBytes += content.length;
        }
      }
    } catch {}
  }

  return {
    url: location.href,
    title: document.title || location.hostname,
    metaDescription: safeText(document.querySelector('meta[name="description"]')?.getAttribute('content') || '', 160),
    frameworks: [...new Set(frameworks.filter(Boolean))],
    uiFeatures,
    apiEndpoints: [...apiSet],
    storageKeys,
    designTokens: {
      background: cs.backgroundColor || '',
      color: cs.color || '',
      fontFamily: cs.fontFamily || '',
      cssVars,
    },
    htmlExcerpt: (document.documentElement?.outerHTML || '').slice(0, 30000),
    scripts,
  };
})()`;

function extractReaText(content: unknown): string {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (typeof content === 'object' && content !== null) {
    const obj = content as { content?: Array<{ type?: string; text?: string }> };
    if (Array.isArray(obj.content)) {
      return obj.content
        .map((c) => (typeof c?.text === 'string' ? c.text : JSON.stringify(c)))
        .join('\n');
    }
  }
  return JSON.stringify(content);
}

function summarizeReaOutput(raw: string): string {
  if (!raw.trim()) return '';
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const normalized = (parsed.normalized_result || parsed.result || parsed) as Record<string, unknown>;
    const summaryObj = {
      evidence_id: parsed.evidence_id || normalized.evidence_id || normalized.parent_evidence_id,
      summary: normalized.summary || normalized.overview || normalized.counts,
      modules: Array.isArray(normalized.modules) ? normalized.modules.slice(0, 12) : undefined,
      findings: Array.isArray(normalized.findings) ? normalized.findings.slice(0, 12) : undefined,
      limitations: Array.isArray(normalized.limitations) ? normalized.limitations.slice(0, 5) : undefined,
    };
    const serialized = JSON.stringify(summaryObj, null, 2);
    if (serialized.length > 40) return serialized.slice(0, 3200);
  } catch {
    // non-JSON plain text summary
  }
  return raw.slice(0, 3200);
}

export async function deconstructSiteWithRea(
  wc: WebContents,
  fallbackUrl: string,
  onProgress?: (p: EvolutionProgress) => void
): Promise<SiteReaBlueprint> {
  const liveUrl = wc.getURL() || fallbackUrl;
  if (isSensitiveDomain(liveUrl, getBlockedDomains())) {
    throw new Error('민감 도메인(금융/인증 또는 제외 설정된 페이지)은 프라이버시 보호를 위해 자동 분해가 차단되어 있습니다.');
  }
  onProgress?.({
    stage: 'planning',
    message: '사이트 구조·스크립트·API 엔드포인트를 캡처하는 중...',
  });

  const captured = (await wc.executeJavaScript(CAPTURE_SITE_SCRIPT, true)) as RawPageCapture;
  const targetUrl = captured.url || fallbackUrl;
  if (isSensitiveDomain(targetUrl, getBlockedDomains())) {
    throw new Error('민감 도메인(금융/인증 또는 제외 설정된 페이지)은 프라이버시 보호를 위해 자동 분해가 차단되어 있습니다.');
  }

  let captureDir: string | undefined;
  let reaUsed = false;
  let reaSummary: string | undefined;
  let reaNote: string | undefined;

  if (captured.scripts.length > 0) {
    ensureStorageInitialized();
    const safeHost = (() => {
      try {
        return new URL(targetUrl).hostname.replace(/[^a-zA-Z0-9.-]/g, '_');
      } catch {
        return 'site';
      }
    })();
    captureDir = path.join(REA_CAPTURES_DIR, `${safeHost}-${Date.now().toString(36)}`);
    fs.mkdirSync(captureDir, { recursive: true });
    fs.writeFileSync(path.join(captureDir, 'index.html'), captured.htmlExcerpt || '<!doctype html>', 'utf8');
    for (const s of captured.scripts) {
      const safeName = path.basename(s.name).replace(/[^a-zA-Z0-9._-]/g, '_');
      fs.writeFileSync(path.join(captureDir, safeName), s.content, 'utf8');
    }

    try {
      const reaServer = listMcpServers().find((s) => s.config.id === REA_MCP_SERVER_ID);
      if (!reaServer?.connected) {
        onProgress?.({
          stage: 'planning',
          message: 'REA MCP 서버 연결 중 (npx rea-agents)...',
        });
        await connectMcpServer(REA_MCP_SERVER_ID);
      }

      onProgress?.({
        stage: 'planning',
        message: `REA가 캡처된 스크립트 ${captured.scripts.length}개를 정적 역공학 분석 중...`,
      });

      const reaRes = await callMcpTool(REA_MCP_SERVER_ID, 'analyze_javascript_application', {
        input_path: captureDir,
        format: 'directory',
        detail: 'summary',
        analysis_timeout_ms: 20_000,
      });

      if (reaRes.ok && reaRes.content) {
        const text = extractReaText(reaRes.content);
        reaSummary = summarizeReaOutput(text);
        reaUsed = Boolean(reaSummary);
      } else {
        reaNote = reaRes.error || 'REA 정적 분석 결과가 비어 있어 DOM/리소스 블루프린트로 진행합니다.';
      }
    } catch (err) {
      reaNote = `REA MCP 연결 생략 (${err instanceof Error ? err.message : String(err)}) — DOM/스크립트 블루프린트로 계속 진행합니다.`;
    }
  } else {
    reaNote = '캡처 가능한 JS 번들이 없어 DOM/UI/API 구조 블루프린트 기반으로 분해했습니다.';
  }

  return {
    url: targetUrl,
    title: captured.title,
    metaDescription: captured.metaDescription || undefined,
    frameworks: captured.frameworks,
    uiFeatures: captured.uiFeatures,
    apiEndpoints: captured.apiEndpoints,
    storageKeys: captured.storageKeys,
    designTokens: captured.designTokens,
    scriptCount: captured.scripts.length,
    captureDir,
    reaUsed,
    reaSummary,
    reaNote,
  };
}
