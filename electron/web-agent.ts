import type { WebContents } from 'electron';
import { callLLMVision } from './llm';
import { getBlockedDomains, getLLMConfig, saveMemory, searchMemory } from './store';
import { callMcpTool, listAllMcpTools } from './mcp-host';
import type {
  PageSnapshot,
  PermissionDecision,
  PermissionRequest,
  PickedDomElement,
  TabInfo,
  WebAgentResult,
  WebAgentStep,
} from '../shared/types';

// Default sensitive/auth/banking domain guard (PRD 8.3 privacy protection)
const DEFAULT_SENSITIVE_DOMAIN_RE =
  /(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|appleid\.apple\.com|id\.apple\.com|auth0\.com|okta\.com|paypal\.com|stripe\.com|chase\.com|bankofamerica\.com|wellsfargo\.com|kbstar\.com|shinhan\.com|wooribank\.com|hanabank\.com|nhbank\.com|kakaobank\.com|tossbank\.com|ibk\.co\.kr|banking\.)/i;

export function isSensitiveDomain(url: string, extraBlocked: string[] = []): boolean {
  if (!url || url.startsWith('emergent://')) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (DEFAULT_SENSITIVE_DOMAIN_RE.test(host)) return true;
    for (const pattern of extraBlocked) {
      const p = pattern.trim().toLowerCase();
      if (!p) continue;
      if (host === p || host.endsWith(`.${p}`)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function maskSensitiveText(text: string): string {
  return (text || '')
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{16,}|AIza[0-9A-Za-z_-]{25,}|ghp_[0-9A-Za-z]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})\b/g, '[REDACTED_SECRET]')
    .replace(/\b(?:\d[ -]*?){13,16}\b/g, '[REDACTED_NUMBER]');
}

// Wildcard URL matcher for Web Genes (e.g. "*://*.youtube.com/*", "*://github.com/*", "*")
export function urlMatchesPatterns(url: string, patterns?: string[]): boolean {
  if (!patterns || patterns.length === 0) return false;
  if (!url || url.startsWith('emergent://')) return false;
  for (const raw of patterns) {
    const p = raw.trim();
    if (!p) continue;
    if (p === '*' || p === '<all_urls>' || p === '*://*/*') return true;
    const escaped = p
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    if (new RegExp(`^${escaped}$`, 'i').test(url)) return true;
  }
  return false;
}

// Compact DOM + Accessibility Scanner injected into active WebContents (masks password fields!)
const PAGE_INSPECTOR_JS = `(() => {
  const MAX_ELS = 55;
  const nodes = document.querySelectorAll('a[href], button, input:not([type="password"]):not([type="hidden"]), textarea, select, [role="button"], [role="link"], [role="textbox"]');
  const elements = [];
  let idx = 1;
  for (const el of nodes) {
    if (elements.length >= MAX_ELS) break;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    const style = window.getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue;
    const ref = 'e' + idx++;
    el.setAttribute('data-emergent-ref', ref);
    const text = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    elements.push({
      ref,
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute('role') || el.tagName.toLowerCase(),
      text,
      href: el.tagName === 'A' ? (el.href || '').slice(0, 140) : undefined,
      type: el.getAttribute('type') || undefined,
      placeholder: el.getAttribute('placeholder') || undefined,
    });
  }
  const textExcerpt = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 2600);
  return {
    url: location.href,
    title: document.title,
    textExcerpt,
    elements,
  };
})()`;

// --- Sprint A: Real Live Webpage DOM Element Picker (Inspect-to-Vibe) ---

const UNIQUE_SELECTOR_HELPER = `
function getUniqueSelector(el) {
  if (!el || el.nodeType !== 1) return '';
  if (el.id) return '#' + CSS.escape(el.id);
  const parts = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && parts.length < 4) {
    let seg = cur.tagName.toLowerCase();
    if (cur.id) {
      parts.unshift('#' + CSS.escape(cur.id));
      break;
    }
    const cls = Array.from(cur.classList || [])
      .filter((c) => c && c.length < 36 && !/^(hover|active|focus|is-|js-)/.test(c))
      .slice(0, 2);
    if (cls.length) seg += '.' + cls.map((c) => CSS.escape(c)).join('.');
    const parent = cur.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter((s) => s.tagName === cur.tagName);
      if (siblings.length > 1) {
        seg += ':nth-of-type(' + (siblings.indexOf(cur) + 1) + ')';
      }
    }
    parts.unshift(seg);
    cur = parent;
  }
  return parts.join(' > ');
}
`;

export async function pickDomElementOnWebContents(
  wc: WebContents
): Promise<PickedDomElement | null> {
  const script = `new Promise((resolve) => {
    ${UNIQUE_SELECTOR_HELPER}
    if (window.__emergentPickerCleanup) window.__emergentPickerCleanup();

    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #6366f1;background:rgba(99,102,241,0.14);border-radius:8px;box-shadow:0 0 0 3px rgba(255,255,255,0.65),0 8px 24px rgba(99,102,241,0.28);transition:all 60ms ease;';

    const tip = document.createElement('div');
    tip.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;padding:5px 11px;border-radius:999px;background:rgba(20,26,44,0.88);backdrop-filter:blur(12px);color:#fff;font:600 12px -apple-system,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,0.28);max-width:420px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
    tip.textContent = '개조할 요소를 클릭하세요 (ESC 취소)';

    document.documentElement.appendChild(box);
    document.documentElement.appendChild(tip);

    let lastTarget = null;

    const onMove = (e) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el || el === box || el === tip) return;
      lastTarget = el;
      const r = el.getBoundingClientRect();
      box.style.left = r.left + 'px';
      box.style.top = r.top + 'px';
      box.style.width = r.width + 'px';
      box.style.height = r.height + 'px';
      const sel = getUniqueSelector(el);
      tip.textContent = '' + sel + ' · 클릭해 AI로 개조';
      tip.style.left = Math.min(window.innerWidth - 260, Math.max(8, r.left)) + 'px';
      tip.style.top = (r.top > 36 ? r.top - 32 : Math.min(window.innerHeight - 36, r.bottom + 8)) + 'px';
    };

    const cleanup = () => {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey, true);
      box.remove();
      tip.remove();
      window.__emergentPickerCleanup = null;
    };

    const onClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const target = lastTarget || e.target;
      const selector = getUniqueSelector(target);
      const text = (target?.innerText || target?.getAttribute?.('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
      cleanup();
      resolve({
        selector,
        tag: (target?.tagName || 'div').toLowerCase(),
        text,
        url: location.href,
        hostname: location.hostname,
      });
    };

    const onKey = (e) => {
      if (e.key === 'Escape') {
        cleanup();
        resolve(null);
      }
    };

    window.__emergentPickerCleanup = () => {
      cleanup();
      resolve(null);
    };

    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
  })`;

  try {
    return (await wc.executeJavaScript(script, true)) as PickedDomElement | null;
  } catch {
    return null;
  }
}

export async function cancelDomPickerOnWebContents(wc: WebContents): Promise<void> {
  await wc
    .executeJavaScript('if (window.__emergentPickerCleanup) window.__emergentPickerCleanup();', true)
    .catch(() => {});
}

export async function describeElementAtPoint(
  wc: WebContents,
  x: number,
  y: number
): Promise<PickedDomElement | null> {
  const script = `(() => {
    ${UNIQUE_SELECTOR_HELPER}
    const target = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
    if (!target) return null;
    return {
      selector: getUniqueSelector(target),
      tag: (target.tagName || 'div').toLowerCase(),
      text: (target.innerText || target.getAttribute?.('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
      url: location.href,
      hostname: location.hostname,
    };
  })()`;
  try {
    return (await wc.executeJavaScript(script, true)) as PickedDomElement | null;
  } catch {
    return null;
  }
}

export async function inspectWebContents(
  tabId: string,
  wc: WebContents
): Promise<PageSnapshot | null> {
  try {
    const currentUrl = wc.getURL();
    if (isSensitiveDomain(currentUrl, getBlockedDomains())) {
      return null;
    }
    const raw = (await wc.executeJavaScript(PAGE_INSPECTOR_JS, true)) as Omit<
      PageSnapshot,
      'tabId'
    >;
    return {
      tabId,
      ...raw,
      textExcerpt: maskSensitiveText(raw.textExcerpt),
    };
  } catch {
    return null;
  }
}

export interface WebAgentController {
  getActiveTab: () => { info: TabInfo; wc: WebContents | null } | null;
  listTabs: () => TabInfo[];
  navigateActive: (url: string) => Promise<void>;
  createTab: (url: string) => Promise<TabInfo>;
  activateTab: (id: string) => Promise<void>;
  requestPermission: (req: Omit<PermissionRequest, 'id'>) => Promise<PermissionDecision>;
  // 사람 확인 페이지를 사용자에게 보여 줄 곳. 없으면 현재 탭(이미 사용자가 보고 있음)에서 푼다.
  // 백그라운드 모드는 같은 세션의 보이는 탭을 열어 주고, done()에서 원래 화면으로 돌려놓는다.
  showHumanCheck?: (url: string) => Promise<{ wc: WebContents; done: () => Promise<string> } | null>;
}

// CAPTCHA·봇 확인 페이지. 자동으로 풀지 않는다: 사용자에게 넘기고, 풀리면 이어서 한다(Aside와 같은 방식).
const HUMAN_CHECK_URL_RE = /(google\.[a-z.]+\/sorry\/|\/recaptcha\/|challenges\.cloudflare\.com|hcaptcha\.com|captcha)/i;
const HUMAN_CHECK_TEXT_RE =
  /(unusual traffic|비정상적인 트래픽|로봇이 아닙니다|i'?m not a robot|verify (that )?you are (a )?human|사람인지 확인|checking your browser|just a moment\.\.\.|attention required|자동 입력 방지)/i;

export function isHumanCheckPage(url: string, title: string, text: string): boolean {
  return HUMAN_CHECK_URL_RE.test(url) || HUMAN_CHECK_TEXT_RE.test(`${title} ${text.slice(0, 600)}`);
}

async function waitForHuman(wc: WebContents, isAborted: () => boolean, timeoutMs = 180_000): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && !isAborted() && !wc.isDestroyed()) {
    await new Promise((r) => setTimeout(r, 1500));
    const page = (await wc
      .executeJavaScript('({ t: document.title, x: (document.body?.innerText || "").slice(0, 600) })', true)
      .catch(() => null)) as { t: string; x: string } | null;
    if (page && !isHumanCheckPage(wc.getURL(), page.t, page.x)) return true;
  }
  return false;
}

interface PlannedAgentAction {
  thought: string;
  action:
    | 'click'
    | 'clickPoint'
    | 'type'
    | 'pressKey'
    | 'scroll'
    | 'wait'
    | 'navigate'
    | 'newTab'
    | 'switchTab'
    | 'mcpTool'
    | 'done';
  ref?: string;
  x?: number;
  y?: number;
  key?: string;
  ms?: number;
  text?: string;
  submit?: boolean;
  direction?: 'down' | 'up';
  url?: string;
  tabId?: string;
  serverId?: string;
  toolName?: string;
  args?: Record<string, unknown>;
  summary?: string;
}

async function captureViewportJpeg(wc: WebContents): Promise<{ base64: string; width: number; height: number } | null> {
  try {
    const img = await wc.capturePage();
    if (img.isEmpty()) return null;
    const orig = img.getSize();
    const resized = orig.width > 1024 ? img.resize({ width: 1024, quality: 'good' }) : img;
    const size = resized.getSize();
    return {
      base64: resized.toJPEG(72).toString('base64'),
      width: size.width,
      height: size.height,
    };
  } catch {
    return null;
  }
}

const SENSITIVE_ACTION_RE =
  /(결제|구매|주문|송금|이체|삭제|탈퇴|전송|제출|발송|보내기|승인|buy|purchase|checkout|pay|order|delete|remove|submit|send|transfer|confirm)/i;

const WEB_AGENT_SYSTEM_PROMPT = `You are the Vision + DOM Autonomous Web Action Agent inside "Swann Browser", operating directly inside the user's real Chromium browser tabs with optional MCP tools.
You receive BOTH a live screenshot of the current viewport AND a structured DOM snapshot (element refs e1, e2...), open tabs, and MCP tools.
Choose the single best NEXT action.

Return ONLY valid JSON:
{
  "thought": "짧은 한글 판단 이유",
  "action": "click" | "clickPoint" | "type" | "pressKey" | "scroll" | "wait" | "navigate" | "newTab" | "switchTab" | "mcpTool" | "done",
  "ref": "e1",
  "x": 320,
  "y": 240,
  "key": "Enter" | "Escape" | "Tab",
  "ms": 1200,
  "text": "입력할 텍스트",
  "submit": false,
  "direction": "down" | "up",
  "url": "https://...",
  "tabId": "tab-...",
  "serverId": "emergent-local",
  "toolName": "save_note",
  "args": {},
  "summary": "목표 완료 시 사용자에게 보여줄 최종 한글 요약"
}

Rules:
- Prefer DOM "click" with "ref" whenever available; use "clickPoint" (normalized screenshot x, y coordinates) ONLY for visual/canvas/SPA controls missing from DOM refs.
- Use "pressKey" ("Escape" to close popups/modals, "Enter" to submit) or "wait" if a dynamic SPA page is still loading.
- If the goal can already be answered from the screenshot or page text, return action="done" with a crisp Korean summary immediately.
- Never enter passwords or fake credentials.
- Avoid repeating a failed action verbatim; try an alternative ref, scroll, or visual clickPoint.
- Act like a careful human user: go straight to the site that has the answer (official site, Wikipedia, the service itself) instead of firing many search-engine queries in a row; one search query, then open results. Never try to solve or bypass CAPTCHAs or bot checks (the browser hands those to the user).`;

let abortRequested = false;

export function stopWebAgent(): void {
  abortRequested = true;
}

// --- 현재 페이지 대행 모드: 사용자가 보는 탭을 직접 조작할 때 표시를 띄우고, 사용자가 직접 누르거나 타이핑하면 멈춘다 ---
// 에이전트의 el.click()·dispatchEvent는 isTrusted=false라 사용자 입력(isTrusted=true)과 구분된다.
const VISIBLE_GUARD_JS = `(() => {
  if (!window.__swannAgent) {
    const bar = document.createElement('div');
    bar.textContent = 'Swann이 이 페이지를 대신 조작하는 중 · 직접 클릭하거나 키를 누르면 멈춥니다';
    bar.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;padding:7px 14px;border-radius:999px;background:rgba(10,10,10,.86);color:#fff;font:600 12px -apple-system,system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.25)';
    document.documentElement.appendChild(bar);
    const state = { took: false };
    const onUser = (e) => { if (e.isTrusted) state.took = true; };
    addEventListener('pointerdown', onUser, true);
    addEventListener('keydown', onUser, true);
    state.off = () => {
      removeEventListener('pointerdown', onUser, true);
      removeEventListener('keydown', onUser, true);
      bar.remove();
      document.getElementById('__swann_mark')?.remove();
      delete window.__swannAgent;
    };
    window.__swannAgent = state;
  }
  return window.__swannAgent.took;
})()`;

async function userTookOver(wc: WebContents): Promise<boolean> {
  try {
    return Boolean(await wc.executeJavaScript(VISIBLE_GUARD_JS, true));
  } catch {
    return false;
  }
}

// 조작할 위치를 0.35초 먼저 보여준다(사용자가 무엇을 누르는지 볼 수 있게). rectExpr는 페이지 안에서 DOMRect를 돌려주는 식.
async function markTarget(wc: WebContents, rectExpr: string): Promise<void> {
  await wc
    .executeJavaScript(
      `(() => {
        const r = ${rectExpr};
        if (!r) return;
        let m = document.getElementById('__swann_mark');
        if (!m) { m = document.createElement('div'); m.id = '__swann_mark'; document.documentElement.appendChild(m); }
        m.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #22c55e;border-radius:8px;background:rgba(34,197,94,.14);box-shadow:0 0 0 4px rgba(34,197,94,.22);transition:all 120ms ease;left:' + (r.left - 3) + 'px;top:' + (r.top - 3) + 'px;width:' + (r.width + 6) + 'px;height:' + (r.height + 6) + 'px';
      })()`,
      true
    )
    .catch(() => {});
  await new Promise((r) => setTimeout(r, 350));
}

export async function runWebAgentLoop(
  goal: string,
  maxSteps: number,
  controller: WebAgentController,
  onStep: (step: WebAgentStep) => void,
  opts?: { shouldAbort?: () => boolean; visible?: boolean }
): Promise<WebAgentResult> {
  if (!opts?.visible) return runLoop(goal, maxSteps, controller, onStep, opts);
  try {
    return await runLoop(goal, maxSteps, controller, onStep, opts);
  } finally {
    const wc = controller.getActiveTab()?.wc;
    await wc?.executeJavaScript('window.__swannAgent && window.__swannAgent.off()', true).catch(() => {});
  }
}

const TAKEOVER_SUMMARY = '사용자가 페이지를 직접 조작해서 에이전트를 멈췄습니다. 이어서 시키려면 다시 실행하세요.';

async function runLoop(
  goal: string,
  maxSteps: number,
  controller: WebAgentController,
  onStep: (step: WebAgentStep) => void,
  opts?: { shouldAbort?: () => boolean; visible?: boolean }
): Promise<WebAgentResult> {
  if (!opts?.shouldAbort) abortRequested = false;
  const isAborted = () => (opts?.shouldAbort ? opts.shouldAbort() : abortRequested);
  const cfg = getLLMConfig();
  const steps: WebAgentStep[] = [];

  if (cfg.provider === 'demo' || !cfg.hasApiKey) {
    const active = controller.getActiveTab();
    if (active?.wc) {
      const snap = await inspectWebContents(active.info.id, active.wc);
      if (snap) {
        const s: WebAgentStep = {
          step: 1,
          thought: '현재 페이지 구조를 스캔했습니다 (데모 모드).',
          action: 'inspect',
          detail: `${snap.title} — 상호작용 요소 ${snap.elements.length}개 감지`,
          status: 'done',
        };
        steps.push(s);
        onStep(s);
      }
    }
    return {
      ok: false,
      needsApiKey: true,
      summary: '',
      steps,
      error:
        '자율 웹 에이전트(클릭·검색·멀티탭 자동화)를 실행하려면 AI API 키(Gemini · Claude · OpenAI) 또는 Ollama를 연결해 주세요.',
    };
  }

  const historyLog: string[] = [];
  const limit = Math.min(Math.max(maxSteps || 8, 1), 15);

  for (let stepNum = 1; stepNum <= limit; stepNum++) {
    if (isAborted()) {
      return { ok: false, summary: '사용자가 에이전트 실행을 중지했습니다.', steps };
    }

    const active = controller.getActiveTab();
    if (opts?.visible && active?.wc && (await userTookOver(active.wc))) {
      return { ok: false, summary: TAKEOVER_SUMMARY, steps };
    }
    if (active?.info.url && isSensitiveDomain(active.info.url, getBlockedDomains())) {
      const blockedStep: WebAgentStep = {
        step: stepNum,
        thought: '민감 도메인 보호 정책으로 자동 조작을 차단했습니다.',
        action: 'blocked',
        detail: `보호된 페이지(${active.info.url})에서는 웹 에이전트가 실행되지 않습니다.`,
        status: 'error',
      };
      steps.push(blockedStep);
      onStep(blockedStep);
      return {
        ok: false,
        summary: '금융·인증 또는 사용자 제외 도메인에서는 프라이버시 보호를 위해 웹 에이전트가 차단됩니다.',
        steps,
        error: '민감 도메인 보호 차단',
      };
    }
    const snapshot = active?.wc
      ? await inspectWebContents(active.info.id, active.wc)
      : null;

    if (active?.wc && snapshot && isHumanCheckPage(snapshot.url, snapshot.title, snapshot.textExcerpt)) {
      const shown = controller.showHumanCheck ? await controller.showHumanCheck(snapshot.url) : null;
      const waitStep: WebAgentStep = {
        step: stepNum,
        thought: '사람 확인(CAPTCHA)이 나왔습니다. 자동으로 풀지 않고 사용자에게 넘깁니다.',
        action: 'human-check',
        detail: shown
          ? '새로 열린 탭에서 확인을 직접 완료해 주세요. 끝나면 자동으로 이어서 작업합니다 (최대 3분 대기).'
          : '이 페이지의 확인을 직접 완료해 주세요. 끝나면 자동으로 이어서 작업합니다 (최대 3분 대기).',
        status: 'awaiting-permission',
      };
      onStep(waitStep);
      const solved = await waitForHuman(shown?.wc || active.wc, isAborted);
      const resumeUrl = shown ? await shown.done() : '';
      if (!solved) {
        const s: WebAgentStep = { ...waitStep, detail: '사람 확인이 완료되지 않아 작업을 멈췄습니다.', status: 'error' };
        steps.push(s);
        onStep(s);
        return { ok: false, summary: '사람 확인(CAPTCHA)이 3분 안에 완료되지 않아 멈췄습니다. 확인 후 다시 실행해 주세요.', steps, error: '사람 확인 대기 시간 초과' };
      }
      if (resumeUrl) await controller.navigateActive(resumeUrl);   // 사용자가 푼 뒤의 페이지(같은 세션 쿠키)를 이어받는다
      const okStep: WebAgentStep = { ...waitStep, detail: '사용자가 확인을 완료해 이어서 작업합니다.', status: 'done' };
      steps.push(okStep);
      onStep(okStep);
      historyLog.push(`Step ${stepNum}: 사람 확인을 사용자가 완료함`);
      continue;
    }
    const visionCapture = active?.wc && snapshot ? await captureViewportJpeg(active.wc) : null;
    const allTabs = controller.listTabs();
    const mcpTools = listAllMcpTools();
    const activeDomain = (() => {
      try {
        return snapshot?.url ? new URL(snapshot.url).hostname : undefined;
      } catch {
        return undefined;
      }
    })();
    const memHits = searchMemory(goal, activeDomain, 4);

    const userPrompt = [
      `목표: ${goal}`,
      `현재 단계: ${stepNum}/${limit}`,
      memHits.length > 0
        ? `장기 메모리(사용자 선호·과거 리서치):\n${memHits.map((m) => `- [${m.kind}] ${m.title}: ${m.content.slice(0, 220)}`).join('\n')}`
        : '',
      `열려 있는 탭 목록: ${JSON.stringify(allTabs.map((t) => ({ id: t.id, title: t.title, url: t.url })))}`,
      snapshot
        ? `현재 활성 페이지${visionCapture ? ` (첨부 스크린샷 해상도: ${visionCapture.width}x${visionCapture.height})` : ''}:\nURL: ${snapshot.url}\nTitle: ${snapshot.title}\n본문 발췌:\n${snapshot.textExcerpt}\n상호작용 요소:\n${JSON.stringify(snapshot.elements)}`
        : '현재 활성 페이지가 내부 페이지(emergent://)입니다. 필요시 navigate 또는 switchTab을 사용하세요.',
      mcpTools.length > 0
        ? `사용 가능한 MCP 도구: ${JSON.stringify(
            mcpTools.length > 25
              ? mcpTools.map((t) => ({
                  serverId: t.serverId,
                  name: t.name,
                  description: t.description?.slice(0, 120),
                }))
              : mcpTools.map((t) => ({
                  serverId: t.serverId,
                  name: t.name,
                  description: t.description,
                  inputSchema: t.inputSchema,
                }))
          )}`
        : '',
      historyLog.length > 0 ? `이전 실행 기록:\n${historyLog.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    let plan: PlannedAgentAction;
    try {
      const raw = await callLLMVision(
        WEB_AGENT_SYSTEM_PROMPT,
        userPrompt,
        visionCapture?.base64,
        'image/jpeg'
      );
      const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const body = (fenced ? fenced[1] : raw).trim();
      plan = JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1)) as PlannedAgentAction;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const errStep: WebAgentStep = {
        step: stepNum,
        thought: '행동 계획 파싱 실패',
        action: 'error',
        detail: msg,
        status: 'error',
      };
      steps.push(errStep);
      onStep(errStep);
      return { ok: false, summary: '', steps, error: msg };
    }

    if (plan.action === 'done') {
      const summary = plan.summary || plan.thought;
      if (summary) {
        saveMemory({
          kind: 'research',
          title: goal.slice(0, 80),
          content: summary.slice(0, 1000),
          domain: activeDomain,
          tags: ['web-agent', ...(activeDomain ? [activeDomain] : [])],
        });
      }
      const doneStep: WebAgentStep = {
        step: stepNum,
        thought: plan.thought,
        action: 'done',
        detail: plan.summary,
        status: 'done',
      };
      steps.push(doneStep);
      onStep(doneStep);
      return { ok: true, summary, steps };
    }

    // Check if Level 2 permission approval is required
    const targetEl = snapshot?.elements.find((e) => e.ref === plan.ref);
    const needsApproval =
      plan.action === 'mcpTool' ||
      (plan.action === 'type' && Boolean(plan.submit)) ||
      (plan.action === 'click' && SENSITIVE_ACTION_RE.test(targetEl?.text || ''));

    if (needsApproval) {
      const waitStep: WebAgentStep = {
        step: stepNum,
        thought: plan.thought,
        action: plan.action,
        detail: `Level 2 권한 승인 대기 중...`,
        status: 'awaiting-permission',
      };
      onStep(waitStep);

      const decision = await controller.requestPermission({
        riskLevel: 2,
        category: plan.action === 'mcpTool' ? 'mcp' : 'web-action',
        title:
          plan.action === 'mcpTool'
            ? `MCP 도구 실행 승인: ${plan.toolName}`
            : `웹 민감 액션 승인: ${plan.action}`,
        description: plan.thought,
        details: JSON.stringify(
          plan.action === 'mcpTool'
            ? { serverId: plan.serverId, toolName: plan.toolName, args: plan.args }
            : { action: plan.action, element: targetEl, text: plan.text, submit: plan.submit },
          null,
          2
        ),
        scopeKey:
          plan.action === 'mcpTool'
            ? `mcp:${plan.serverId}:${plan.toolName}`
            : `web:${snapshot?.url ? new URL(snapshot.url).hostname : 'any'}:${plan.action}`,
      });

      if (decision === 'deny') {
        const deniedStep: WebAgentStep = {
          step: stepNum,
          thought: plan.thought,
          action: plan.action,
          detail: '사용자가 실행을 거부했습니다.',
          status: 'error',
        };
        steps.push(deniedStep);
        onStep(deniedStep);
        return { ok: false, summary: '사용자가 권한 승인을 거부해 작업을 중단했습니다.', steps };
      }
    }

    // 모델이 생각하는 동안 사용자가 끼어들었으면 실행하지 않는다
    if (opts?.visible && active?.wc && (await userTookOver(active.wc))) {
      return { ok: false, summary: TAKEOVER_SUMMARY, steps };
    }

    // Execute the planned action
    let detail = '';
    try {
      if (opts?.visible && active?.wc) {
        if ((plan.action === 'click' || plan.action === 'type') && plan.ref && /^e\d+$/.test(plan.ref)) {
          await markTarget(active.wc, `(() => { const el = document.querySelector('[data-emergent-ref="${plan.ref}"]'); if (!el) return null; el.scrollIntoView({ block: 'center' }); return el.getBoundingClientRect(); })()`);
        } else if (plan.action === 'clickPoint' && typeof plan.x === 'number' && typeof plan.y === 'number' && visionCapture) {
          const px = Math.max(0, Math.min(1, plan.x / visionCapture.width));
          const py = Math.max(0, Math.min(1, plan.y / visionCapture.height));
          await markTarget(active.wc, `({ left: innerWidth * ${px} - 12, top: innerHeight * ${py} - 12, width: 24, height: 24 })`);
        }
      }
      if (plan.action === 'navigate' && plan.url) {
        await controller.navigateActive(plan.url);
        detail = `이동: ${plan.url}`;
      } else if (plan.action === 'newTab' && plan.url) {
        await controller.createTab(plan.url);
        detail = `새 탭 열기: ${plan.url}`;
      } else if (plan.action === 'switchTab' && plan.tabId) {
        await controller.activateTab(plan.tabId);
        detail = `탭 전환: ${plan.tabId}`;
      } else if (plan.action === 'mcpTool' && plan.serverId && plan.toolName) {
        const res = await callMcpTool(plan.serverId, plan.toolName, plan.args || {});
        detail = res.ok
          ? `MCP ${plan.toolName} 성공: ${JSON.stringify(res.content).slice(0, 180)}`
          : `MCP 오류: ${res.error}`;
      } else if (active?.wc) {
        if (plan.action === 'click' && plan.ref) {
          if (!/^e\d+$/.test(plan.ref)) throw new Error(`유효하지 않은 요소 참조: ${plan.ref}`);
          const refJson = JSON.stringify(plan.ref);
          await active.wc.executeJavaScript(
            `(() => { const el = document.querySelector('[data-emergent-ref=' + ${refJson} + ']'); if (!el) throw new Error('요소를 찾지 못했습니다.'); el.scrollIntoView({ block: 'center' }); el.click(); })()`,
            true
          );
          detail = `클릭: [${plan.ref}] ${targetEl?.text || ''}`;
        } else if (plan.action === 'type' && plan.ref) {
          if (!/^e\d+$/.test(plan.ref)) throw new Error(`유효하지 않은 요소 참조: ${plan.ref}`);
          const refJson = JSON.stringify(plan.ref);
          const textJson = JSON.stringify(plan.text || '');
          const shouldSubmit = Boolean(plan.submit);
          await active.wc.executeJavaScript(
            `(() => {
              const el = document.querySelector('[data-emergent-ref=' + ${refJson} + ']');
              if (!el) throw new Error('입력 요소를 찾지 못했습니다.');
              el.focus();
              el.value = ${textJson};
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              if (${shouldSubmit}) {
                el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                if (el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
              }
            })()`,
            true
          );
          detail = `입력: [${plan.ref}] "${plan.text}"${shouldSubmit ? ' + Enter' : ''}`;
        } else if (plan.action === 'clickPoint' && typeof plan.x === 'number' && typeof plan.y === 'number') {
          const sx = visionCapture && visionCapture.width > 0 ? plan.x / visionCapture.width : 0.5;
          const sy = visionCapture && visionCapture.height > 0 ? plan.y / visionCapture.height : 0.5;
          await active.wc.executeJavaScript(
            `(() => {
              const px = Math.round(window.innerWidth * ${Math.max(0, Math.min(1, sx))});
              const py = Math.round(window.innerHeight * ${Math.max(0, Math.min(1, sy))});
              const el = document.elementFromPoint(px, py);
              if (!el) throw new Error('해당 좌표에서 요소를 찾지 못했습니다.');
              el.click();
            })()`,
            true
          );
          detail = `비전 좌표 클릭: (${Math.round(plan.x)}, ${Math.round(plan.y)})`;
        } else if (plan.action === 'pressKey' && plan.key) {
          const keyJson = JSON.stringify(plan.key);
          await active.wc.executeJavaScript(
            `(() => {
              const target = document.activeElement || document.body;
              target.dispatchEvent(new KeyboardEvent('keydown', { key: ${keyJson}, bubbles: true }));
              target.dispatchEvent(new KeyboardEvent('keyup', { key: ${keyJson}, bubbles: true }));
            })()`,
            true
          );
          detail = `키 입력: ${plan.key}`;
        } else if (plan.action === 'wait') {
          const waitMs = Math.min(Math.max(plan.ms || 1200, 300), 4000);
          await new Promise((r) => setTimeout(r, waitMs));
          detail = `대기 ${waitMs}ms`;
        } else if (plan.action === 'scroll') {
          const delta = plan.direction === 'up' ? -600 : 600;
          await active.wc.executeJavaScript(`window.scrollBy({ top: ${delta}, behavior: 'smooth' })`, true);
          detail = `스크롤 ${plan.direction === 'up' ? '위로' : '아래로'}`;
        }
      }

      if (opts?.visible && active?.wc) {
        await active.wc.executeJavaScript("document.getElementById('__swann_mark')?.remove()", true).catch(() => {});
      }

      // Let page settle briefly & verify post-action URL/title change
      const prevUrl = active?.info.url || '';
      await new Promise((r) => setTimeout(r, 900));
      const afterActive = controller.getActiveTab();
      const urlDelta = afterActive && afterActive.info.url !== prevUrl ? ` → ${afterActive.info.url}` : '';

      const doneStep: WebAgentStep = {
        step: stepNum,
        thought: plan.thought,
        action: plan.action,
        detail: `${detail}${urlDelta}`,
        status: 'done',
      };
      steps.push(doneStep);
      onStep(doneStep);
      historyLog.push(`Step ${stepNum}: ${plan.action} -> ${detail}${urlDelta}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failStep: WebAgentStep = {
        step: stepNum,
        thought: plan.thought,
        action: plan.action,
        detail: `실행 실패: ${msg}`,
        status: 'error',
      };
      steps.push(failStep);
      onStep(failStep);
      historyLog.push(`Step ${stepNum} FAILED: ${msg}`);
    }
  }

  return {
    ok: true,
    summary: `최대 단계(${limit}단계)를 실행했습니다.\n${historyLog.slice(-3).join('\n')}`,
    steps,
  };
}
