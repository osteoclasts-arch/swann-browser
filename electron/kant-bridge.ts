// KANT 연동: 아이폰의 KANT가 맡긴 일을 이 맥에서 받아 실행한다. KANT 서버(relay)를 길게 기다리며 묻고(long-poll), 결과를 돌려준다.
//  - research: swann 리서치 엔진(research.py)으로 출처 대조 보고서
//  - browser:  백그라운드 웹 에이전트(사용자 로그인 상태 그대로). 민감한 단계는 평소처럼 이 맥의 권한 창에서 멈춘다.
//  리서치 엔진의 웹 검색은 이 브라우저가 한다(browserSearch): 숨은 창에서 사용자 쿠키 그대로, 한 번에 하나씩 연다.
//  사람 확인(캡차)이 뜨면 풀지 않고 창을 보여 사용자에게 맡긴다.
// 연결: 메뉴 Swann Browser → "KANT 연결"이 QR을 띄우고, 아이폰 카메라로 찍어 KANT에서 '연결'을 누르면 끝(pairWithQR).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { app, BrowserWindow, dialog } from 'electron';
import QRCode from 'qrcode';
import { isHumanCheckPage } from './web-agent';
import { jobContext } from './computer-control';

const RELAY = 'https://vnjcnqegufqpwetomxnj.supabase.co/functions/v1/relay';
const RESEARCH = process.env.SWANN_RESEARCH || path.join(os.homedir(), 'Documents/코딩/swann 클로드/research/research.py');
const keyFile = () => path.join(app.getPath('userData'), 'kant-bridge.json');

type Job = { id: string; kind: 'research' | 'browser'; goal: string };
type Run = { ok: boolean; result: string };
/** capture: 지금 작업 중인 브라우저 화면(base64 JPEG). 폰에서 '실시간 화면 보기'를 펼쳤을 때만 불린다. */
export type Capture = () => Promise<string>;
export type BridgeDeps = { browser: (goal: string, onCapture: (c: Capture) => void) => Promise<Run>; env: () => Record<string, string> };

const readKey = (): string => {
  try {
    return JSON.parse(fs.readFileSync(keyFile(), 'utf8')).key || '';
  } catch {
    return '';
  }
};

let started = false;
let deps: BridgeDeps | null = null;

let pairing: BrowserWindow | null = null;

const pairPage = (qr: string) => `<!doctype html><meta charset="utf-8"><title>KANT 연결</title>
<style>:root{color-scheme:light dark}body{margin:0;font:15px -apple-system,sans-serif;text-align:center;padding:28px 24px;background:Canvas;color:CanvasText}
img{width:260px;height:260px;background:#fff;padding:12px;border-radius:16px}h1{font-size:19px;margin:0 0 18px}p{opacity:.75;line-height:1.5;margin:18px 0 0}</style>
<h1>아이폰으로 이 QR을 찍어 주세요</h1><img src="${qr}" alt="KANT 연결 QR 코드">
<p>아이폰 기본 카메라로 비추면 KANT가 열려요.<br>KANT에서 <b>연결</b>을 누르면 이 창이 닫혀요.</p>`;

/** 메뉴·사이드 패널에서: 이 맥이 키를 직접 만들고 그 해시만 QR로 보인다. 폰이 해시를 자기 계정에 묶으면 이 키가 통하기 시작한다.
 *  연결되면 true, 창을 닫거나 10분이 지나면 false. */
export async function pairWithQR(): Promise<boolean> {
  if (pairing && !pairing.isDestroyed()) {
    pairing.focus();   // 이미 떠 있는 QR 창: 그 창의 결과는 처음 연 쪽이 받는다
    return false;
  }
  const key = 'kmac_' + crypto.randomBytes(24).toString('hex');
  const hash = crypto.createHash('sha256').update(key).digest('hex');
  const qr = await QRCode.toDataURL(`kant://pair?h=${hash}`, { margin: 1, width: 520 });
  const win = (pairing = new BrowserWindow({ width: 400, height: 520, resizable: false, title: 'KANT 연결', webPreferences: { sandbox: true, contextIsolation: true } }));
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(pairPage(qr))).catch(() => {});
  const end = Date.now() + 10 * 60_000;   // 창을 열어 둔 채 잊어도 서버를 계속 두드리지 않는다
  try {
    while (!win.isDestroyed() && Date.now() < end) {
      try {
        const { job } = (await call('/mac/next', {}, key)) as { job: Job | null };   // 폰이 묶기 전까지는 401
        fs.writeFileSync(keyFile(), JSON.stringify({ key }), { mode: 0o600 });
        if (job) void handle(job);
        void dialog.showMessageBox({ type: 'info', message: 'KANT와 연결했어요', detail: '이 브라우저가 켜져 있는 동안 KANT가 맡긴 조사와 웹 작업을 여기서 실행해요.' });
        if (deps) startKantBridge(deps);
        return true;
      } catch {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    return false;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

export function startKantBridge(d: BridgeDeps): void {
  deps = d;
  if (started || !readKey()) return;
  started = true;
  void loop();
}

async function call(route: string, body: unknown, key = readKey()): Promise<any> {
  const r = await fetch(`${RELAY}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mac-key': key },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (r.status === 401) throw Object.assign(new Error('unlinked'), { unlinked: true });
  if (!r.ok) throw new Error(`relay ${r.status}`);
  return r.json();
}

async function loop(): Promise<void> {
  while (true) {
    const key = readKey();
    try {
      const { job } = (await call('/mac/next', {}, key)) as { job: Job | null };
      if (!job) continue;
      void handle(job);   // 다음 일을 바로 받는다: 조사와 웹 작업이 함께 돌 수 있다
    } catch (e: any) {
      if (e?.unlinked && key !== readKey()) continue;   // 그사이 QR로 새 키를 받았다: 새 키로 이어 간다
      if (e?.unlinked) {
        started = false;   // 키가 바뀌었거나 지워짐: 다시 연결할 때까지 멈춘다
        return;
      }
      await new Promise((r) => setTimeout(r, 15_000));
    }
  }
}

const MAX_FILE = 25 * 1024 * 1024;   // shortcut: 한 번에 통째로 올린다, 더 큰 파일은 서버가 받는 방식(분할)을 정한 뒤 늘린다

/** 파일을 이 작업의 첨부로 서버에 올린다. 폰의 KANT 채팅에 나타난다. */
async function uploadFile(jobId: string, file: string): Promise<string> {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('파일이 아니에요(폴더는 보낼 수 없어요).');
  if (st.size > MAX_FILE) throw new Error('25MB보다 큰 파일은 아직 보낼 수 없어요.');
  const r = await fetch(`${RELAY}/mac/file/${jobId}`, {
    method: 'POST',
    headers: { 'x-mac-key': readKey(), 'x-file-name': encodeURIComponent(path.basename(file)) },
    body: fs.readFileSync(file),
    signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) throw new Error(`서버가 파일을 받지 않았어요 (${r.status})`);
  return `${path.basename(file)} 을(를) KANT 채팅으로 보냈어요.`;
}

/** 폰이 시키지 않아도 이 맥이 먼저 KANT로 파일을 보낸다(swann send-to-phone). 서버에 일을 하나 만들고, 파일을 붙이고, 끝낸다. */
export async function sendToPhone(files: string[], note = ''): Promise<string> {
  if (!readKey()) throw new Error('아직 KANT와 연결되지 않았어요. 메뉴 Swann Browser → "KANT 연결"로 먼저 연결해 주세요.');
  if (!files.length) throw new Error('보낼 파일을 하나 이상 주세요.');
  if (files.length > 10) throw new Error('한 번에 10개까지 보낼 수 있어요.');
  for (const f of files) if (!fs.statSync(f, { throwIfNoEntry: false })?.isFile()) throw new Error(`파일을 찾지 못했어요: ${f}`);
  const { id } = (await call('/mac/push', { note })) as { id: string };
  let out: Run = { ok: true, result: note };
  try {
    for (const f of files) await uploadFile(id, f);
  } catch (e) {
    out = { ok: false, result: e instanceof Error ? e.message : String(e) };
  }
  await call(`/mac/result/${id}`, out);
  if (!out.ok) throw new Error(out.result);
  return `${files.map((f) => path.basename(f)).join(', ')} 을(를) KANT로 보냈어요.`;
}

async function handle(job: Job): Promise<void> {
  let out: Run;
  const live = { capture: null as Capture | null, running: true };
  if (job.kind === 'browser') void stream(job.id, live);
  try {
    out = job.kind === 'research' ? await research(job.goal) : await jobContext.run({ upload: (f) => uploadFile(job.id, f) }, () => deps!.browser(job.goal, (c) => (live.capture = c)));
  } catch (e) {
    out = { ok: false, result: e instanceof Error ? e.message : String(e) };
  } finally {
    live.running = false;
  }
  for (let i = 0; i < 3; i++) {
    try {
      await call(`/mac/result/${job.id}`, out);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
}

/** 폰이 보고 있는 동안만 화면을 보낸다. 안 볼 때는 화면 없이 "보고 있나?"만 가끔 묻는다. */
async function stream(id: string, live: { capture: Capture | null; running: boolean }): Promise<void> {
  let watch = false;
  while (live.running) {
    const frame: string = watch && live.capture ? await live.capture().catch(() => '') : '';
    try {
      watch = (await call(`/mac/frame/${id}`, frame ? { frame } : {})).watch === true;
    } catch {
      watch = false;
    }
    await new Promise((r) => setTimeout(r, watch ? 700 : 2500));
  }
}

/** 로그인 셸로 띄운다: Finder에서 켠 앱에는 python3의 PATH가 없을 수 있다. 검색은 이 브라우저가 맡도록 로컬 주소를 넘긴다. */
export async function research(goal: string): Promise<Run> {
  if (!fs.existsSync(RESEARCH)) return { ok: false, result: `리서치 엔진을 찾지 못했어요: ${RESEARCH}` };
  const token = crypto.randomBytes(16).toString('hex');
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname !== '/search' || u.searchParams.get('t') !== token) return void res.writeHead(403).end();
    const hits = await browserSearch(u.searchParams.get('q') || '').catch(() => []);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(hits));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    return await new Promise((resolve) => {
      // 검색이 한 번에 하나씩이라 자료 모으는 시간을 넉넉히 준다
      const p = spawn('/bin/zsh', ['-lc', 'PATH="/opt/homebrew/bin:$PATH" python3 "$0" --deep --budget 45 "$1"', RESEARCH, goal], {
        cwd: path.dirname(RESEARCH),
        env: { ...process.env, ...deps!.env(), SWANN_SEARCH_URL: `http://127.0.0.1:${port}/search?t=${token}` },
      });
      let out = '', err = '';
      p.stdout.on('data', (b) => (out += b));
      p.stderr.on('data', (b) => (err = (err + b).slice(-2000)));
      const t = setTimeout(() => p.kill(), 8 * 60_000);
      p.on('close', (code) => {
        clearTimeout(t);
        resolve(code === 0 && out.trim() ? { ok: true, result: out.trim() } : { ok: false, result: err.split('\n').filter(Boolean).slice(-3).join('\n') || `종료 코드 ${code}` });
      });
    });
  } finally {
    server.close();
  }
}

type Hit = { url: string; title: string };
let searchChain: Promise<unknown> = Promise.resolve();

/** 사람처럼 한 번에 하나씩: 앞 검색이 끝나야 다음 검색을 연다. */
export function browserSearch(q: string): Promise<Hit[]> {
  const run = searchChain.then(() => searchOnce(q.trim().slice(0, 200)));
  searchChain = run.catch(() => {});
  return run;
}

// 결과 링크만 뽑는다. 검색 엔진 자신의 링크·홈페이지 링크는 뺀다(research.py가 한 번 더 거른다).
const ENGINES = [
  {
    name: 'google',
    url: (q: string) => `https://www.google.com/search?hl=ko&q=${encodeURIComponent(q)}`,
    extract: `[...document.querySelectorAll('#search a:has(h3)')]
      .map((a) => ({ url: a.href, title: a.querySelector('h3').innerText }))
      .filter((r) => /^https?:/.test(r.url) && !/(^|\\.)google\\./.test(new URL(r.url).hostname)).slice(0, 8)`,
  },
  {
    name: 'naver',
    url: (q: string) => `https://search.naver.com/search.naver?where=web&query=${encodeURIComponent(q)}`,
    extract: `[...document.querySelectorAll('#main_pack a[href^="http"]')]
      .map((a) => ({ url: a.href, title: (a.innerText || '').trim() }))
      .filter((r) => r.title.length > 3 && !/(naver\\.(com|net)|pstatic\\.net)$/.test(new URL(r.url).hostname) && new URL(r.url).pathname.length > 1).slice(0, 12)`,
  },
];
const skipUntil: Record<string, number> = {};   // 사람 확인을 띄운 엔진은 30분 쉬게 한다: 같은 곳을 계속 두드리지 않는다

const pageInfo = (win: BrowserWindow) =>
  win.webContents
    .executeJavaScript('({ t: document.title, x: (document.body?.innerText || "").slice(0, 600) })', true)
    .catch(() => ({ t: '', x: '' })) as Promise<{ t: string; x: string }>;

const blocked = async (win: BrowserWindow) => {
  if (win.isDestroyed()) return true;
  const p = await pageInfo(win);
  return win.isDestroyed() || isHumanCheckPage(win.webContents.getURL(), p.t, p.x);
};

const GAP_MS = 2500;   // 같은 검색 엔진을 이보다 빨리 다시 열지 않는다(사람 속도)
const lastOpen: Record<string, number> = {};
const pace = async (name: string) => {
  const wait = (lastOpen[name] || 0) + GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastOpen[name] = Date.now();
};

/** 사람 확인이 뜬 엔진은 창을 보여 사용자가 한 번 풀게 한다(기다리지 않음: 그동안 다른 엔진으로 검색한다).
 *  풀면 그 쿠키가 기본 세션에 남아 이후 검색이 다시 통과한다. 자동으로 풀지는 않는다. */
let checking = false;
async function askHuman(url: string, engine: string) {
  if (checking) return;
  checking = true;
  const win = new BrowserWindow({ width: 1000, height: 800, title: 'Swann · KANT 조사: 사람 확인을 한 번 풀어 주세요' });
  try {
    await win.loadURL(url).catch(() => {});
    const end = Date.now() + 10 * 60_000;
    while (Date.now() < end && (await blocked(win)) && !win.isDestroyed()) await new Promise((r) => setTimeout(r, 1500));
    if (!win.isDestroyed() && !(await blocked(win))) skipUntil[engine] = 0;   // 풀림: 바로 다시 쓴다
  } finally {
    checking = false;
    if (!win.isDestroyed()) win.destroy();
  }
}

/** 구글 → 네이버 순으로 연다. 사람 확인이 뜬 엔진은 30분 쉬거나, 사용자가 풀면 바로 돌아온다. */
async function searchOnce(q: string): Promise<Hit[]> {
  if (!q) return [];
  // 기본 세션: 사용자가 이 브라우저에서 쓰는 쿠키·로그인 그대로
  const win = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  try {
    const live = ENGINES.filter((e) => (skipUntil[e.name] || 0) < Date.now());
    for (const e of live.length ? live : ENGINES) {
      await pace(e.name);
      await win.loadURL(e.url(q)).catch(() => {});
      if (await blocked(win)) {
        skipUntil[e.name] = Date.now() + 30 * 60_000;
        void askHuman(e.url(q), e.name);
        continue;
      }
      const hits = ((await win.webContents.executeJavaScript(e.extract, true).catch(() => [])) as Hit[]) || [];
      if (hits.length) return hits;
    }
    return [];
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
