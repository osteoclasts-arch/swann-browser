// 컴퓨터 제어 모드: 사용자가 메뉴에서 켠 동안에만 에이전트에게 파일·셸·화면 도구를 보여 준다.
//  - 읽기 전용 도구(목록·검색·읽기·폰으로 보내기)는 승인 없이 실행: 결과가 가는 곳은 사용자 본인의 KANT 채팅뿐이다.
//  - 셸·쓰기·화면 캡처는 에이전트의 Level 2 승인(명령까지 그대로 보여 줌)을 거친다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import { app, clipboard, nativeImage, screen, systemPreferences } from 'electron';
import type { McpToolInfo } from '../shared/types';

const execFileAsync = promisify(execFile);

export const COMPUTER_MCP_SERVER_ID = 'emergent-computer';
const SERVER_NAME = '컴퓨터 제어 (내장, 제어 모드에서만)';

const modeFile = () => path.join(app.getPath('userData'), 'computer-mode.json');
const logFile = () => path.join(app.getPath('userData'), 'computer-control.log');

export function isComputerMode(): boolean {
  try {
    return JSON.parse(fs.readFileSync(modeFile(), 'utf8')).on === true;
  } catch {
    return false;
  }
}

/** 켤 때 손쉬운 사용 권한이 없으면 macOS 허용 창을 띄운다(앱이 대신 켤 수는 없다). 메뉴와 화면 스위치가 같이 쓴다. */
export function setComputerMode(on: boolean): void {
  fs.writeFileSync(modeFile(), JSON.stringify({ on }), { mode: 0o600 });
  if (on && process.platform === 'darwin') systemPreferences.isTrustedAccessibilityClient(true);
  if (!on) screenOverride = null;
}

// 에이전트가 화면을 보는 방법: 화면을 캡처하거나 화면을 바꾸는 도구를 쓰면, 다음 단계에서 웹뷰 대신 이 캡처가 모델에 첨부된다.
export type ScreenShot = { base64: string; width: number; height: number };
let screenOverride: ScreenShot | null = null;
export function takeScreenShot(): ScreenShot | null {
  const s = screenOverride;
  screenOverride = null;
  return s;
}

/** 주 모니터만 다룬다(shortcut: 모니터가 여러 대면 주 모니터 밖은 못 본다, 필요해지면 모니터 선택을 넣는다). 1024px로 줄인 캡처를 첨부용으로 둔다. */
async function snap(): Promise<string> {
  const full = path.join(os.tmpdir(), `swann-screen-${Date.now()}.jpg`);
  await execFileAsync('/usr/sbin/screencapture', ['-x', '-t', 'jpg', full], { timeout: 10_000 });
  const img = nativeImage.createFromPath(full);
  if (img.isEmpty()) throw new Error('화면을 캡처하지 못했어요. 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 녹화에서 Swann(Electron)을 허용해 주세요.');
  const small = img.getSize().width > 1024 ? img.resize({ width: 1024, quality: 'good' }) : img;
  const { width, height } = small.getSize();
  screenOverride = { base64: small.toJPEG(72).toString('base64'), width, height };
  return full;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 마지막 캡처 이미지 좌표 → 화면 좌표(pt). */
function toPoint(x: number, y: number) {
  if (!screenOverride) throw new Error('먼저 computer_screenshot으로 화면을 본 뒤 그 이미지 좌표로 지정해 주세요.');
  const b = screen.getPrimaryDisplay().bounds;
  return { x: Math.round((x * b.width) / screenOverride.width), y: Math.round((y * b.height) / screenOverride.height) };
}

const needAccessibility = () => {
  if (process.platform !== 'darwin') throw new Error('macOS 전용 기능이에요.');
  if (!systemPreferences.isTrustedAccessibilityClient(false)) throw new Error('손쉬운 사용 권한이 없어요. 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 Swann(Electron)을 켜 주세요.');
};

const KEY_CODES: Record<string, number> = { return: 36, enter: 36, tab: 48, space: 49, delete: 51, backspace: 51, escape: 53, esc: 53, left: 123, right: 124, down: 125, up: 126 };
const MODS = new Set(['command', 'shift', 'option', 'control']);

/** 폰이 맡긴 일 하나의 맥락: computer_send_file이 어느 작업의 첨부로 올릴지 안다. kant-bridge가 채운다. */
export const jobContext = new AsyncLocalStorage<{ upload: (file: string) => Promise<string> }>();

/** 읽기 전용 도구는 승인을 건너뛴다(web-agent가 본다). */
export const COMPUTER_READONLY = new Set(['computer_list', 'computer_find', 'computer_read', 'computer_send_file']);

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): McpToolInfo => ({
  serverId: COMPUTER_MCP_SERVER_ID,
  serverName: SERVER_NAME,
  name,
  description,
  inputSchema: { type: 'object', properties, required },
});

export const COMPUTER_MCP_TOOLS: McpToolInfo[] = [
  tool('computer_list', '폴더의 파일 목록(이름·크기·수정일). "~/Desktop" 같은 경로 가능.', { path: { type: 'string' } }, ['path']),
  tool('computer_find', '파일 이름(일부)으로 맥 전체에서 파일 검색(Spotlight). 바탕화면·문서 등에서 찾을 때.', { name: { type: 'string' }, dir: { type: 'string', description: '검색 시작 폴더(선택)' } }, ['name']),
  tool('computer_read', '텍스트 파일 내용을 읽는다(최대 200KB).', { path: { type: 'string' } }, ['path']),
  tool('computer_send_file', '파일을 사용자의 KANT 채팅으로 보낸다(폰에서 열람·다운로드). KANT에서 온 일에서만 동작.', { path: { type: 'string' } }, ['path']),
  tool('computer_write', '파일을 쓴다(없으면 만들고 있으면 덮어씀).', { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
  tool('computer_shell', '셸 명령을 실행한다(zsh, 60초 제한). 위험한 명령은 사용자 승인을 거친다.', { command: { type: 'string' }, cwd: { type: 'string' } }, ['command']),
  tool('computer_screenshot', '지금 맥 화면을 캡처한다. 다음 단계에서 화면이 첨부되어 직접 볼 수 있다. 파일 경로도 돌려주니 computer_send_file로 폰에 보낼 수 있다.', {}),
  tool('computer_open_app', '앱을 연다(이미 켜져 있으면 앞으로 가져온다). url을 주면 그 앱으로 연다.', { name: { type: 'string', description: '예: Claude, Safari, Notes' }, url: { type: 'string' } }, ['name']),
  tool('computer_click', '화면을 클릭한다. x, y는 가장 최근 computer_screenshot 이미지의 좌표. 먼저 화면을 본 뒤 쓴다.', { x: { type: 'number' }, y: { type: 'number' }, double: { type: 'boolean' } }, ['x', 'y']),
  tool('computer_type', '지금 포커스된 입력창에 글자를 입력한다(한글 가능, 클립보드 붙여넣기 방식). submit을 true로 하면 끝에 Return을 누른다.', { text: { type: 'string' }, submit: { type: 'boolean' } }, ['text']),
  tool('computer_key', '키를 누른다. key는 return, tab, escape, space, delete, 방향키(left/right/up/down) 또는 글자 하나. modifiers는 command, shift, option, control.', { key: { type: 'string' }, modifiers: { type: 'array', items: { type: 'string' } } }, ['key']),
];

const expand = (p: string) => path.resolve(p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);
const cap = (s: string, n = 20_000) => (s.length > n ? s.slice(0, n) + '\n…(잘림)' : s);

export async function callComputerTool(
  name: string,
  args: Record<string, unknown>
): Promise<{ ok: boolean; content?: unknown; error?: string }> {
  if (!isComputerMode()) return { ok: false, error: '컴퓨터 제어 모드가 꺼져 있어요. 맥의 Swann 메뉴에서 켜야 해요.' };
  fs.appendFileSync(logFile(), `${new Date().toISOString()} ${name} ${JSON.stringify(args).slice(0, 500)}\n`);
  try {
    const p = typeof args.path === 'string' ? expand(args.path) : '';
    switch (name) {
      case 'computer_list':
        return {
          ok: true,
          content: fs.readdirSync(p, { withFileTypes: true }).filter((d) => !d.name.startsWith('.')).slice(0, 300).map((d) => {
            const st = fs.statSync(path.join(p, d.name));
            return { name: d.name + (d.isDirectory() ? '/' : ''), size: st.size, modified: st.mtime.toISOString().slice(0, 10) };
          }),
        };
      case 'computer_find': {
        const { stdout } = await execFileAsync('/usr/bin/mdfind', ['-onlyin', args.dir ? expand(String(args.dir)) : os.homedir(), '-name', String(args.name)], { timeout: 15_000 });
        return { ok: true, content: stdout.split('\n').filter(Boolean).slice(0, 30) };
      }
      case 'computer_read': {
        const st = fs.statSync(p);
        if (st.size > 200_000) return { ok: false, error: '파일이 200KB보다 커요. computer_send_file로 폰에 보내거나 셸로 일부만 읽어 주세요.' };
        return { ok: true, content: fs.readFileSync(p, 'utf8') };
      }
      case 'computer_send_file': {
        const ctx = jobContext.getStore();
        if (!ctx) return { ok: false, error: 'KANT에서 맡긴 일이 아니라서 보낼 곳이 없어요.' };
        return { ok: true, content: await ctx.upload(p) };
      }
      case 'computer_write':
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, String(args.content ?? ''), 'utf8');
        return { ok: true, content: `${p} 저장함` };
      case 'computer_shell': {
        const { stdout, stderr } = await execFileAsync('/bin/zsh', ['-lc', String(args.command)], {
          cwd: args.cwd ? expand(String(args.cwd)) : os.homedir(),
          timeout: 60_000,
          maxBuffer: 4 * 1024 * 1024,
        });
        return { ok: true, content: cap(stdout + (stderr ? `\n[stderr]\n${stderr}` : '')) };
      }
      case 'computer_screenshot': {
        const out = await snap();
        return { ok: true, content: `화면을 캡처했어요(이미지 ${screenOverride!.width}x${screenOverride!.height}, 다음 단계에 첨부됨). 원본: ${out}` };
      }
      case 'computer_open_app': {
        await execFileAsync('/usr/bin/open', ['-a', String(args.name), ...(args.url ? [String(args.url)] : [])], { timeout: 15_000 });
        await sleep(1200);
        await snap();
        return { ok: true, content: `${args.name} 을(를) 열었어요. 화면이 다음 단계에 첨부돼요.` };
      }
      case 'computer_click': {
        needAccessibility();
        const pt = toPoint(Number(args.x), Number(args.y));
        const js = `ObjC.import('CoreGraphics');
          const p = { x: ${pt.x}, y: ${pt.y} };
          const post = (t, n) => { const e = $.CGEventCreateMouseEvent(null, t, p, 0); $.CGEventSetIntegerValueField(e, $.kCGMouseEventClickState, n); $.CGEventPost($.kCGHIDEventTap, e); };
          post($.kCGEventMouseMoved, 0);
          for (let n = 1; n <= ${args.double ? 2 : 1}; n++) { post($.kCGEventLeftMouseDown, n); post($.kCGEventLeftMouseUp, n); }`;
        await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { timeout: 10_000 });
        await sleep(700);
        await snap();
        return { ok: true, content: `(${args.x}, ${args.y}) 을(를) 클릭했어요. 화면이 다음 단계에 첨부돼요.` };
      }
      case 'computer_type': {
        needAccessibility();
        const prev = await clipboard.readText();
        clipboard.writeText(String(args.text ?? ''));
        try {
          await execFileAsync('/usr/bin/osascript', ['-e', 'tell application "System Events" to keystroke "v" using command down'], { timeout: 10_000 });
          await sleep(300);
          if (args.submit) await execFileAsync('/usr/bin/osascript', ['-e', 'tell application "System Events" to key code 36'], { timeout: 10_000 });
        } finally {
          clipboard.writeText(prev);   // shortcut: 텍스트 클립보드만 되돌린다(이미지·파일 복사본은 잃는다)
        }
        await sleep(500);
        await snap();
        return { ok: true, content: '입력했어요. 화면이 다음 단계에 첨부돼요.' };
      }
      case 'computer_key': {
        needAccessibility();
        const key = String(args.key || '').toLowerCase();
        const mods = (Array.isArray(args.modifiers) ? args.modifiers : []).map((m) => String(m).toLowerCase()).filter((m) => MODS.has(m));
        const using = mods.length ? ` using {${mods.map((m) => `${m} down`).join(', ')}}` : '';
        const code = KEY_CODES[key];
        if (code === undefined && key.length !== 1) return { ok: false, error: `알 수 없는 키: ${key}` };
        const script = code !== undefined ? `key code ${code}${using}` : `keystroke ${JSON.stringify(key)}${using}`;
        await execFileAsync('/usr/bin/osascript', ['-e', `tell application "System Events" to ${script}`], { timeout: 10_000 });
        await sleep(500);
        await snap();
        return { ok: true, content: '키를 눌렀어요. 화면이 다음 단계에 첨부돼요.' };
      }
    }
    return { ok: false, error: `알 수 없는 컴퓨터 도구: ${name}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
