// 터미널 에이전트(Claude Code·Codex)가 `swann` CLI로 이 브라우저를 조종하는 통로. Aside의 CLI와 같은 자리.
//  - 앱이 켜져 있을 때만, 이 맥 안에서만: 127.0.0.1의 임의 포트 + 매번 새로 만드는 토큰. 둘 다 ~/.swann-browser/agent.json(0600)에 적고 끌 때 지운다.
//  - 사용자 탭을 그대로 쓴다(로그인 상태 그대로). 은행·로그인 같은 민감 사이트는 읽지도 조작하지도 않는다(웹 에이전트와 같은 규칙).
//  - 결제·전송·삭제처럼 되돌릴 수 없는 클릭, 폼 제출, 카드번호처럼 보이는 입력은 앱의 권한 창을 거친다. 비밀번호 칸에는 입력하지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { app, type WebContents } from 'electron';
import type { PermissionDecision, PermissionRequest, TabInfo } from '../shared/types';
import { inspectWebContents, isSensitiveDomain, maskSensitiveText, markTarget, refScript, trustedClick, withAgentInput, targetStamp, isHumanCheckPage } from './web-agent';
import { AUTH_FIELDS } from './execution';
import { EMERGENT_HOME, getBlockedDomains, listMemory, searchMemory } from './store';
import { isComputerMode } from './computer-control';
import { sendToPhone } from './kant-bridge';

export const AGENT_FILE = path.join(os.homedir(), '.swann-browser', 'agent.json');

export type AgentApiDeps = {
  state: () => { tabs: TabInfo[]; activeTabId: string };
  /** 탭의 WebContents(뷰가 없으면 만든다). id를 빼면 활성 탭. */
  wc: (id?: string) => { id: string; wc: WebContents } | null;
  open: (url: string) => TabInfo;
  navigate: (id: string, url: string) => void;
  activate: (id: string) => void;
  close: (id: string) => void;
  /** 권한 창을 띄우기 전에 창을 앞으로 가져온다 */
  requestPermission: (req: Omit<PermissionRequest, 'id'>) => Promise<PermissionDecision>;
  exec: (goal: string, startUrl?: string, maxSteps?: number) => Promise<{ ok: boolean; result: string }>;
  research: (q: string) => Promise<{ ok: boolean; result: string }>;
  searchHistory?: (query: string) => Array<{ url: string; title: string; visitedAt: number; visitCount: number }>;
};

type Args = Record<string, unknown> & { cmd?: string; tab?: string };
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SENSITIVE_MSG = '민감한 사이트(은행·결제·로그인)라 읽거나 조작하지 않아요. 이 단계는 사용자에게 Swann 창에서 직접 해 달라고 하세요.';

function resolveSafeScreenshotPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return path.join(os.tmpdir(), `swann-${Date.now()}.png`);
  const expanded = trimmed.startsWith('~')
    ? path.join(os.homedir(), trimmed.slice(1))
    : path.isAbsolute(trimmed)
      ? trimmed
      : path.join(os.tmpdir(), trimmed);
  const resolved = path.resolve(expanded);
  const allowedBases = [
    os.tmpdir(),
    '/tmp',
    app.getPath('temp'),
    app.getPath('downloads'),
    app.getPath('desktop'),
    app.getPath('pictures'),
  ].map((dir) => {
    try { return fs.realpathSync(dir); } catch { return path.resolve(dir); }
  });
  let realParent: string;
  try {
    realParent = fs.realpathSync(path.dirname(resolved));
  } catch {
    throw new Error('스크린샷을 저장할 폴더가 존재하지 않아요.');
  }
  const inAllowed = (dir: string) => allowedBases.some((base) => dir === base || dir.startsWith(base + path.sep));
  if (!inAllowed(realParent)) {
    throw new Error('스크린샷은 임시 폴더(/tmp), Downloads, Desktop, Pictures 안에만 저장할 수 있어요.');
  }
  const finalPath = path.join(realParent, path.basename(resolved));
  if (fs.existsSync(finalPath) && fs.lstatSync(finalPath).isSymbolicLink()) {
    const linkParent = path.dirname(fs.realpathSync(finalPath));
    if (!inAllowed(linkParent)) {
      throw new Error('허용된 폴더 바깥을 가리키는 심볼릭 링크에는 저장할 수 없어요.');
    }
  }
  return finalPath;
}

// 메인 프레임의 문서 이동만 기다린다. iframe·광고·스트리밍 응답은 isLoading()을 오래 붙잡아 두지만
// 에이전트에겐 상관없다. grace 안에 문서 이동이 시작되지 않으면(SPA 제출·클릭) 바로 돌아간다.
function waitLoad(wc: WebContents, ms = 15_000, grace = 300): Promise<void> {
  return new Promise((resolve) => {
    let started = wc.isLoadingMainFrame();
    let done = false;
    const onStart = (_e: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
      if (isMainFrame && !isInPlace) started = true;
    };
    const onFrame = (_e: unknown, isMainFrame: boolean) => { if (isMainFrame) finish(); };
    const onFail = (_e: unknown, _c: number, _d: string, _u: string, isMainFrame: boolean) => { if (isMainFrame) finish(); };
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(cap); clearTimeout(g);
      wc.off('did-start-navigation', onStart);
      wc.off('did-frame-finish-load', onFrame);
      wc.off('did-fail-load', onFail);
      resolve();
    };
    wc.on('did-start-navigation', onStart);
    wc.on('did-frame-finish-load', onFrame);
    wc.on('did-fail-load', onFail);
    const g = setTimeout(() => { if (!started && !wc.isLoadingMainFrame()) finish(); }, grace);
    const cap = setTimeout(finish, ms);
  });
}

export function startAgentApi(d: AgentApiDeps): void {
  const token = crypto.randomBytes(24).toString('hex');

  const target = (a: Args) => {
    const t = d.wc(a.tab ? str(a.tab) : undefined);
    if (!t) throw new Error(a.tab ? `탭을 찾지 못했어요: ${a.tab}` : '열린 탭이 없어요. 먼저 `swann open <url>`');
    return t;
  };
  const guard = async (wc: WebContents) => {
    const url = wc.getURL();
    if (isSensitiveDomain(url, getBlockedDomains())) throw new Error(SENSITIVE_MSG);
    const sample = await wc.executeJavaScriptInIsolatedWorld(322, [{
      code: `(${AUTH_FIELDS}) ? null : (document.body?.innerText || '').slice(0,800)`,
    }]);
    if (sample === null || wc.getURL() !== url || isHumanCheckPage(url,wc.getTitle(),sample))
      throw new Error(SENSITIVE_MSG);
  };
  const ask = async (wc: WebContents, action: string, description: string, details: unknown) => {
    const before = wc.getURL();
    let host = 'any';
    try { host = new URL(wc.getURL()).hostname; } catch { /* about:blank 등 */ }
    const decision = await d.requestPermission({
      riskLevel: 2,
      category: 'web-action',
      title: `터미널 에이전트의 민감 액션 승인: ${action} (${host})`,
      description,
      details: JSON.stringify(details, null, 2),
      scopeKey: `cli:${host}:${action}`,
    });
    if (decision !== 'allow-once') throw new Error('사용자가 Swann 권한 창에서 거부했어요. 이 단계는 하지 마세요.');
    await guard(wc);
    if (wc.getURL() !== before) throw Error('승인 중 페이지가 변경됐습니다.');
  };
  const elInfo = (wc: WebContents, ref: string) =>
    wc.executeJavaScriptInIsolatedWorld(322,[{code:refScript(ref, `return { href: el.href || el.form?.action || '', text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || (el.matches('input[type=button],input[type=submit]') ? el.value : '') || '').replace(/\\s+/g, ' ').trim().slice(0, 120), type: (el.getAttribute('type') || (el.tagName === 'BUTTON' && el.form ? el.type : '')).toLowerCase(), auto: (el.getAttribute('autocomplete') || '').toLowerCase(), form: !!(el.form || el.closest('form')), tag: el.tagName.toLowerCase() };`)}]) as Promise<{ href: string; text: string; type: string; auto: string; form: boolean; tag: string }>;
  const commands: Record<string, (a: Args) => Promise<unknown>> = {
    async tabs() {
      const s = d.state();
      const blocked = getBlockedDomains();
      return s.tabs.filter(t => !isSensitiveDomain(t.url, blocked)).map((t) => ({ id: t.id, active: t.id === s.activeTabId, title: t.title, url: t.url }));
    },
    async open(a) {
      const url = str(a.url);
      if (!url) throw new Error('url이 필요해요');
      if (!/^https?:\/\//i.test(url) || new URL(url).username || new URL(url).password ||
          isSensitiveDomain(url, getBlockedDomains())) throw new Error(SENSITIVE_MSG);
      const existing = a.here ? target(a) : null;
      const decision = await d.requestPermission({
        title:'터미널에서 웹 주소 열기', description:new URL(url).origin, category:'web-action',
        riskLevel:2, details:JSON.stringify({url,tab:existing?.id},null,2),scopeKey:'cli:open',
      });
      if (decision !== 'allow-once') throw Error('주소 이동을 거부했습니다.');
      let id: string;
      if (existing) { id = existing.id; d.navigate(id, url); }
      else id = d.open(url).id;
      const t = d.wc(id);
      if (!t) {
        const tab = d.state().tabs.find((x) => x.id === id);
        return { tab: id, url: tab?.url || url, title: tab?.title || '' };
      }
      await waitLoad(t.wc);
      await guard(t.wc);
      return { tab: id, url: t.wc.getURL(), title: t.wc.getTitle() };
    },
    async use(a) {
      const id = str(a.tab);
      if (!d.state().tabs.some((t) => t.id === id)) throw new Error(`탭을 찾지 못했어요: ${id}`);
      d.activate(id);
      return { tab: id };
    },
    async close(a) {
      const id = target(a).id;
      d.close(id);
      return { closed: id };
    },
    async back(a) { const { wc } = target(a); wc.navigationHistory.goBack(); await waitLoad(wc); await guard(wc); return { url: wc.getURL() }; },
    async forward(a) { const { wc } = target(a); wc.navigationHistory.goForward(); await waitLoad(wc); await guard(wc); return { url: wc.getURL() }; },
    async reload(a) { const { wc } = target(a); wc.reload(); await waitLoad(wc); await guard(wc); return { url: wc.getURL() }; },
    async snapshot(a) {
      const { id, wc } = target(a);
      await guard(wc);
      const s = await inspectWebContents(id, wc, str(a.find));
      if (s?.requiresHuman) throw new Error(SENSITIVE_MSG);
      if (!s) throw new Error('페이지를 읽지 못했어요(로딩 중이거나 내부 페이지).');
      const lines = (s.elements as unknown as Array<Record<string, unknown>>).map((e) => {
        const flags = [e.type, e.expanded && `expanded=${e.expanded}`, e.editable && 'editable', e.offscreen && 'offscreen'].filter(Boolean).join(',');
        return `${e.ref} ${e.role}${flags ? `[${flags}]` : ''} "${e.text}"${e.placeholder && !e.text ? ` ph="${e.placeholder}"` : ''}${e.href ? ` →${e.href}` : ''}`;
      });
      return `# ${s.title}\n${s.url}\n\n${lines.join('\n')}\n\n--- 본문 앞부분 ---\n${s.textExcerpt}`;
    },
    async text(a) {
      const { wc } = target(a);
      await guard(wc);
      const t = await wc.executeJavaScriptInIsolatedWorld(322, [{code:`(document.body?.innerText || '')`}]);
      await guard(wc);
      return maskSensitiveText(t).slice(0, 60_000);
    },
    async click(a) {
      const { wc } = target(a);
      await guard(wc);
      const ref = str(a.ref);
      const info = await elInfo(wc, ref);
      const before = wc.getURL();
      const stamp = await targetStamp(wc,[ref]);
      await ask(wc, 'click', '페이지의 버튼 또는 링크를 실행합니다.', { ref, ...info });
      await markTarget(wc, refScript(ref, `el.scrollIntoView({ block: 'center', behavior: 'instant' }); return __rect(el);`), 'Swann 에이전트 클릭', 1500, 0);
      await guard(wc);
      if (before !== wc.getURL() || JSON.stringify(info) !== JSON.stringify(await elInfo(wc, ref)))
        throw Error('클릭 대상이 변경됐습니다.');
      const outcome = await trustedClick(wc, ref, undefined, maskSensitiveText(info.text.slice(0,80)), stamp);
      const url = wc.getURL();
      return { clicked: ref, text: maskSensitiveText(info.text), trusted: true, outcome,
        url: isSensitiveDomain(url,getBlockedDomains()) ? '' : url };
    },
    async type(a) {
      const { wc } = target(a);
      await guard(wc);
      const ref = str(a.ref), text = str(a.text), submit = Boolean(a.submit);
      const info = await elInfo(wc, ref);
      if (info.type === 'password' || /password|one-time-code/.test(info.auto)) throw new Error('비밀번호·인증번호 칸에는 입력하지 않아요. 사용자에게 직접 입력해 달라고 하세요.');
      if (maskSensitiveText(text)!==text || /^cc-|card/.test(info.auto) || /\b(?:\d[ -]*?){13,19}\b/.test(text)) throw new Error('카드번호 같은 결제 정보는 입력하지 않아요. 사용자에게 맡기세요.');
      const stamp = await targetStamp(wc,[ref]);
      await ask(wc, submit ? 'submit' : 'type', submit ? '입력하고 제출합니다.' : '페이지에 입력합니다.', { ref, ...info, text });
      const ordinary = !submit && (info.tag === 'input' || info.tag === 'textarea');
      await markTarget(wc, refScript(ref, `el.scrollIntoView({ block: 'center', behavior: 'instant' }); return __rect(el);`),
        'Swann 에이전트가 입력하는 곳', 1500, ordinary ? 0 : 90);
      await guard(wc);
      if (await targetStamp(wc,[ref]) !== stamp) throw Error('승인 후 입력 대상이 변경됐습니다.');
      const useInsertText = (await wc.executeJavaScript(
        refScript(ref, `if (el.matches(':disabled,[readonly]') || el.closest('[inert],[aria-disabled="true"]'))
            return '비활성 또는 읽기 전용 입력란입니다.';
          if (el.tagName.toLowerCase() !== ${JSON.stringify(info.tag)} ||
              (el.getAttribute('type') || '').toLowerCase() !== ${JSON.stringify(info.type)} ||
              (el.getAttribute('autocomplete') || '').toLowerCase() !== ${JSON.stringify(info.auto)})
            return '입력란이 변경됐습니다. 화면을 다시 확인하세요.';
          el.focus();
          if (el.isContentEditable) { el.ownerDocument.execCommand('selectAll'); return true; }
          const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
          if (!desc || !desc.set) {
            const sel = el.ownerDocument.defaultView && el.ownerDocument.defaultView.getSelection();
            if (sel) {
              const range = el.ownerDocument.createRange();
              range.selectNodeContents(el);
              sel.removeAllRanges();
              sel.addRange(range);
            }
            return true;
          }
          desc.set.call(el, ${JSON.stringify(text)});
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          if (${ordinary && text.length > 0} && !el.value) return '입력한 값이 반영되지 않았습니다.';
          return false;`),
        true
      )) as boolean | string;
      if (typeof useInsertText === 'string') throw new Error(useInsertText);
      if (useInsertText || submit) {
        await withAgentInput(wc, async () => {
          if (useInsertText) {
            if (text) await wc.insertText(text);
            else wc.sendInputEvent({ type: 'keyDown', keyCode: 'Delete' });
          }
          if (submit) {
            wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
            wc.sendInputEvent({ type: 'char', keyCode: '\r' });
            wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
          }
        });
        if (submit) await waitLoad(wc, 8000);
      }
      const url = wc.getURL();
      return { typed: ref, submitted: submit, url: isSensitiveDomain(url,getBlockedDomains()) ? '' : url };
    },
    async press(a) {
      const { wc } = target(a);
      await guard(wc);
      const key = str(a.key) || 'Enter';
      const k = key === 'Enter' ? 'Return' : key;
      const stamp = await targetStamp(wc,[]);
      await ask(wc, 'press', '페이지에 키 입력을 보냅니다.', { key });
      if (await targetStamp(wc,[]) !== stamp) throw Error('승인 후 입력 대상이 변경됐습니다.');
      await withAgentInput(wc, async () => {
        wc.sendInputEvent({ type: 'keyDown', keyCode: k });
        if (k === 'Return') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: k });
      });
      await waitLoad(wc, 8000);
      const url = wc.getURL();
      return { pressed: key, url: isSensitiveDomain(url,getBlockedDomains()) ? '' : url };
    },
    async scroll(a) {
      const { wc } = target(a);
      await guard(wc);
      const dy = Number(a.dy) || 600;
      return wc.executeJavaScript(`(window.scrollBy(0, ${dy}), { scrollY: Math.round(scrollY), max: document.documentElement.scrollHeight - innerHeight })`, true);
    },
    async screenshot(a) {
      const { wc } = target(a);
      await guard(wc);
      const file = resolveSafeScreenshotPath(str(a.path));
      let img = await wc.capturePage(undefined, { stayHidden: true });
      // 창이 다른 Space에 있거나 가려져 있으면 첫 캡처가 비곤 한다: 한 번 그리게 한 뒤 다시
      for (let i = 0; img.isEmpty() && i < 3; i++) { wc.invalidate(); await sleep(400); img = await wc.capturePage(undefined, { stayHidden: true }); }
      if (img.isEmpty()) throw new Error('화면이 비어 있어요. Swann 창이 다른 데스크톱(Space)에 있거나 최소화돼 있으면 못 찍어요. `swann use <tab>`으로 탭을 앞으로 가져오고, 사용자에게 창을 보이게 해 달라고 하세요.');
      await guard(wc);
      fs.writeFileSync(file, img.toPNG());
      return { path: file, ...img.getSize() };
    },
    async exec(a) {
      const goal = str(a.goal);
      if (!goal) throw new Error('할 일(goal)이 필요해요');
      const limit = a.maxSteps ?? 15;
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 40)
        throw new Error('실행 단계는 1~40 사이 정수로 지정하세요.');
      const url = str(a.url);
      if (url && (!/^https?:\/\//i.test(url) || isSensitiveDomain(url,getBlockedDomains()))) throw Error(SENSITIVE_MSG);
      if (await d.requestPermission({
        title:'터미널에서 Work 실행', description:'작업과 시작 주소를 확인하세요.', category:'web-action',
        riskLevel:2, details:JSON.stringify({goal,url,limit},null,2),scopeKey:'cli:exec',
      }) !== 'allow-once') throw Error('작업 실행을 거부했습니다.');
      return d.exec(goal, url || undefined, limit);
    },
    async research(a) {
      const q = str(a.q);
      if (!q) throw new Error('질문이 필요해요');
      if (maskSensitiveText(q) !== q) throw Error(SENSITIVE_MSG);
      if (await d.requestPermission({
        title:'터미널에서 외부 검색', description:'검색에 보낼 질문을 확인하세요.', category:'web-action',
        riskLevel:2, details:q, scopeKey:'cli:research',
      }) !== 'allow-once') throw Error('검색을 거부했습니다.');
      return d.research(q);
    },
    async memory(a) {
      const q = str(a.q || a.query).trim();
      const domain = str(a.domain).trim() || undefined;
      const limit = Math.min(Math.max(Number(a.limit) || 10, 1), 30);
      const blocked = getBlockedDomains();
      const hits = q ? searchMemory(q, domain, limit) : listMemory().slice(0, limit);
      return hits
        .filter((m) => !m.domain || !isSensitiveDomain(`https://${m.domain}`, blocked))
        .map((m) => ({ ...m, content: maskSensitiveText(m.content) }));
    },
    async memory_search(a) {
      return commands.memory(a);
    },
    async history(a) {
      const q = str(a.q || a.query).trim();
      const limit = Math.min(Math.max(Number(a.limit) || 15, 1), 50);
      const blocked = getBlockedDomains();
      let list: Array<{ url: string; title: string; visitedAt: number; visitCount: number }>;
      if (d.searchHistory) {
        list = d.searchHistory(q);
      } else {
        try {
          list = JSON.parse(fs.readFileSync(path.join(EMERGENT_HOME, 'history.json'), 'utf8'));
        } catch {
          list = [];
        }
        const lower = q.toLowerCase();
        if (lower) {
          list = list.filter((h) => (h.url || '').toLowerCase().includes(lower) || (h.title || '').toLowerCase().includes(lower));
        }
      }
      return list
        .filter((h) => h.url && !isSensitiveDomain(h.url, blocked))
        .sort((a, b) => (b.visitedAt || 0) - (a.visitedAt || 0))
        .slice(0, limit);
    },
    async history_search(a) {
      return commands.history(a);
    },
    async 'send-to-phone'(a) {
      const files = Array.isArray(a.files) ? a.files.map(str).filter(Boolean) : [];
      const note = str(a.note);
      if (maskSensitiveText(note) !== note) throw Error(SENSITIVE_MSG);
      if (files.length > 0) {
        if (!isComputerMode()) {
          throw new Error('로컬 파일을 폰으로 보내려면 Swann 메뉴에서 "컴퓨터 제어 모드"를 켜야 해요.');
        }
      }
      const decision = await d.requestPermission({
        riskLevel: 2, category: 'mcp',
        title: 'Swann 휴대폰으로 전송',
        description: files.length ? files.map(f => path.basename(f)).join(', ') : '메모 또는 링크 전송',
        details: JSON.stringify({ files, note }, null, 2),
        scopeKey: 'cli:send-to-phone',
      });
      if (decision !== 'allow-once') throw Error('휴대폰 전송을 승인하지 않았습니다.');
      return sendToPhone(files, note);
    },
  };

  const server = http.createServer((req, res) => {
    const send = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    // 웹 페이지가 localhost로 찔러 보는 것(DNS rebinding·CSRF)을 막는다: Origin이 붙은 요청과 다른 Host는 거절
    if (req.method !== 'POST' || req.url !== '/v1' || req.headers.origin || !/^127\.0\.0\.1:\d+$/.test(req.headers.host || '')) return send(403, { ok: false, error: 'forbidden' });
    const auth = Buffer.from(req.headers.authorization || '');
    const want = Buffer.from(`Bearer ${token}`);
    if (auth.length !== want.length || !crypto.timingSafeEqual(auth, want)) return send(401, { ok: false, error: 'bad token' });
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    req.on('data', (b: Buffer) => {
      totalBytes += b.length;
      if (totalBytes > 1_000_000) { req.destroy(); return; }
      chunks.push(b);
    });
    req.on('end', async () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const a = JSON.parse(raw || '{}') as Args;
        const fn = commands[str(a.cmd)];
        if (!fn) return send(400, { ok: false, error: `모르는 명령: ${a.cmd}. 가능한 것: ${Object.keys(commands).join(', ')}` });
        send(200, { ok: true, result: await fn(a) });
      } catch (e) {
        send(200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    });
  });
  server.requestTimeout = 0; // exec·research는 몇 분 걸린다
  server.listen(0, '127.0.0.1', () => {
    const port = (server.address() as { port: number }).port;
    fs.mkdirSync(path.dirname(AGENT_FILE), { recursive: true, mode: 0o700 });
    fs.writeFileSync(AGENT_FILE, JSON.stringify({ port, token, pid: process.pid }), { mode: 0o600 });
    fs.chmodSync(AGENT_FILE, 0o600);
  });
  app.on('will-quit', () => {
    server.close();
    try {
      if (JSON.parse(fs.readFileSync(AGENT_FILE, 'utf8')).pid === process.pid) fs.unlinkSync(AGENT_FILE);
    } catch { /* 이미 없음 */ }
  });
}
