// 컴퓨터 제어 모드: 사용자가 메뉴에서 켠 동안에만 에이전트에게 파일·셸·화면 도구를 보여 준다.
//  - 읽기 전용 도구(목록·검색·읽기·폰으로 보내기)는 승인 없이 실행: 결과가 가는 곳은 사용자 본인의 KANT 채팅뿐이다.
//  - 셸·쓰기·화면 캡처는 에이전트의 Level 2 승인(명령까지 그대로 보여 줌)을 거친다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import { app, nativeImage, screen, shell, systemPreferences } from 'electron';
import type { MacCursor, McpToolInfo } from '../shared/types';
import { sendToPhone } from './kant-bridge';
import {
  buildUniversalMacStrategy,
  extractTargetAppFromGoal,
  probeAppCapabilities,
} from './mac-app-playbooks';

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

let setupGuideHandler: (() => void) | null = null;
let lastSetupNotifyAt = 0;

export function setSetupGuideHandler(fn: (() => void) | null): void {
  setupGuideHandler = fn;
}

export function notifyMacSetupNeeded(): void {
  const now = Date.now();
  if (now - lastSetupNotifyAt < 25_000) return;
  lastSetupNotifyAt = now;
  try {
    setupGuideHandler?.();
  } catch {
    // ignore
  }
}

export function hasScreenRecordingPermission(): boolean {
  if (process.platform !== 'darwin') return true;
  return systemPreferences.getMediaAccessStatus('screen') === 'granted';
}

export function hasAccessibilityPermission(): boolean {
  if (process.platform !== 'darwin') return true;
  return systemPreferences.isTrustedAccessibilityClient(false);
}

export function openMacPermissionSettings(kind: 'screen' | 'accessibility'): void {
  if (process.platform !== 'darwin') return;
  if (kind === 'accessibility') {
    systemPreferences.isTrustedAccessibilityClient(true);
    void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
  } else {
    void shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  }
}

/** 켤 때 손쉬운 사용 · 화면 기록 권한이 없으면 설정 가이드를 띄워 미리 허용할 수 있게 한다. */
export function setComputerMode(on: boolean): void {
  fs.writeFileSync(modeFile(), JSON.stringify({ on }), { mode: 0o600 });
  if (on && process.platform === 'darwin') {
    const hasAx = hasAccessibilityPermission();
    const hasScreen = hasScreenRecordingPermission();
    // Never pop up modal macOS Accessibility dialogs automatically in the background;
    // the user can grant permissions once via Swann's permission settings button.
    if (!hasAx || !hasScreen) {
      lastSetupNotifyAt = 0;
      notifyMacSetupNeeded();
    }
  }
  if (!on) {
    globalScreenOverride = null;
    setScreenOverride(null);
  }
}

// 에이전트가 화면을 보는 방법: 화면을 캡처하거나 화면을 바꾸는 도구를 쓰면, 다음 단계에서 웹뷰 대신 이 캡처가 모델에 첨부된다.
export type ScreenRegion = { x: number; y: number; width: number; height: number };
export type ScreenShot = { base64: string; width: number; height: number; region: ScreenRegion };
let globalScreenOverride: ScreenShot | null = null;
export const agentScreen = new AsyncLocalStorage<object>();
const jobScreens = new WeakMap<object, ScreenShot | null>();
let lastScreenBase64: string | null = null;

function getScreenOverride(): ScreenShot | null {
  const ctx = agentScreen.getStore() ?? jobContext.getStore();
  return ctx ? (jobScreens.get(ctx) ?? null) : globalScreenOverride;
}

function setScreenOverride(shot: ScreenShot | null): void {
  const ctx = agentScreen.getStore() ?? jobContext.getStore();
  if (ctx) jobScreens.set(ctx, shot);
  else globalScreenOverride = shot;
}

let lastWindowPreview: { base64: string; at: number } | null = null;

export function takeScreenShot(): ScreenShot | null {
  const s = getScreenOverride();
  setScreenOverride(null);
  return s;
}
export function getLastScreenBase64(): string | null {
  return lastScreenBase64;
}
export function clearLastScreenBase64(): void {
  lastScreenBase64 = null;
  lastWindowPreview = null;
}
/** 백그라운드 앱 창 캡처가 최근 20초 내에 있으면 그 창 화면을, 아니면 전체 데스크톱을 반환한다. */
export async function getLivePreviewBase64(): Promise<string> {
  if (lastWindowPreview && Date.now() - lastWindowPreview.at < 20_000) {
    return lastWindowPreview.base64;
  }
  return await captureDesktopPreviewBase64();
}

let previewInFlight: Promise<string> | null = null;
const MAX_PREVIEW_B64 = 380_000;

/** 아이폰 '실시간 화면 보기' 전용 맥 데스크톱 캡처(900px JPEG). 화면 기록 권한이 없을 때는 screencapture를 반복 호출해 OS 팝업이 도배되지 않게 건너뛴다. */
export function captureDesktopPreviewBase64(): Promise<string> {
  if (!hasScreenRecordingPermission()) {
    notifyMacSetupNeeded();
    return Promise.resolve(lastScreenBase64 || '');
  }
  if (previewInFlight) return previewInFlight;
  previewInFlight = (async () => {
    const full = path.join(os.tmpdir(), `swann-preview-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jpg`);
    try {
      await execFileAsync('/usr/sbin/screencapture', ['-x', '-t', 'jpg', full], { timeout: 6_000 });
      const img = nativeImage.createFromPath(full);
      if (img.isEmpty()) return lastScreenBase64 || '';
      const origW = img.getSize().width;
      const small = origW > 900 ? img.resize({ width: 900, quality: 'good' }) : img;
      let b64 = small.toJPEG(55).toString('base64');
      if (b64.length > MAX_PREVIEW_B64) {
        const smaller = origW > 720 ? img.resize({ width: 720, quality: 'good' }) : small;
        b64 = smaller.toJPEG(45).toString('base64');
      }
      lastScreenBase64 = b64;
      return b64;
    } catch {
      return lastScreenBase64 || '';
    } finally {
      try {
        fs.unlinkSync(full);
      } catch {
        // ignore
      }
      previewInFlight = null;
    }
  })();
  return previewInFlight;
}

/** 주 모니터(또는 지정 영역)를 캡처해 첨부용으로 둔다. region을 주면 고해상도 확대 캡처가 된다. */
async function snap(region?: ScreenRegion): Promise<ScreenShot> {
  if (!hasScreenRecordingPermission()) {
    notifyMacSetupNeeded();
    throw new Error('화면 기록 권한이 없어요. 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 녹음에서 Swann Browser를 켠 뒤 앱을 "종료 및 다시 열기" 해 주세요.');
  }
  const b = screen.getPrimaryDisplay().bounds;
  const r: ScreenRegion = region
    ? {
        x: Math.max(b.x, Math.min(b.x + b.width - 20, Math.round(region.x))),
        y: Math.max(b.y, Math.min(b.y + b.height - 20, Math.round(region.y))),
        width: Math.max(20, Math.round(region.width)),
        height: Math.max(20, Math.round(region.height)),
      }
    : { x: b.x, y: b.y, width: b.width, height: b.height };
  r.width = Math.min(r.width, b.x + b.width - r.x);
  r.height = Math.min(r.height, b.y + b.height - r.y);

  const full = path.join(os.tmpdir(), `swann-screen-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`);
  const scArgs = region
    ? ['-x', '-t', 'jpg', '-R', `${r.x},${r.y},${r.width},${r.height}`, full]
    : ['-x', '-t', 'jpg', full];
  try {
    await execFileAsync('/usr/sbin/screencapture', scArgs, { timeout: 10_000 });
    const img = nativeImage.createFromPath(full);
    if (img.isEmpty()) {
      notifyMacSetupNeeded();
      throw new Error('화면을 캡처하지 못했어요. 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 녹음에서 Swann Browser를 켜고 다시 열어 주세요.');
    }
    const maxW = region ? 1152 : 840;
    const small = img.getSize().width > maxW ? img.resize({ width: maxW, quality: 'good' }) : img;
    const { width, height } = small.getSize();
    const b64 = small.toJPEG(region ? 76 : 68).toString('base64');
    const shot: ScreenShot = { base64: b64, width, height, region: r };
    setScreenOverride(shot);
    if (!region) lastScreenBase64 = b64;
    return shot;
  } finally {
    try {
      fs.unlinkSync(full);
    } catch {
      // ignore cleanup error
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 마지막 캡처 이미지 좌표 → 화면 좌표(pt). 확대 캡처(region)도 정확히 환산한다. */
function toPoint(x: number, y: number, cur = getScreenOverride()) {
  if (!cur) throw new Error('먼저 computer_screenshot으로 화면을 본 뒤 그 이미지 좌표로 지정해 주세요.');
  const r = cur.region;
  return {
    x: Math.round(r.x + (x * r.width) / cur.width),
    y: Math.round(r.y + (y * r.height) / cur.height),
  };
}

/** 화면 좌표(pt) → 전체 모니터 기준 정규화 좌표(0~1). 아이폰 실시간 커서 오버레이용. */
function toNormalized(pt: { x: number; y: number }): { x: number; y: number } {
  const b = screen.getPrimaryDisplay().bounds;
  return {
    x: Math.min(1, Math.max(0, (pt.x - b.x) / Math.max(1, b.width))),
    y: Math.min(1, Math.max(0, (pt.y - b.y) / Math.max(1, b.height))),
  };
}

type CursorState = { lastCursorPt: { x: number; y: number }; cursorSeq: number; clickResetTimer: NodeJS.Timeout | null };
const jobCursors = new WeakMap<object, CursorState>();

function emitCursor(patch: Partial<MacCursor> & { action?: string; tool?: string; clicking?: boolean; step?: string }) {
  const ctx = jobContext.getStore();
  if (!ctx?.setCursor) return;
  let state = jobCursors.get(ctx);
  if (!state) {
    state = { lastCursorPt: { x: 0.5, y: 0.5 }, cursorSeq: 0, clickResetTimer: null };
    jobCursors.set(ctx, state);
  }
  const x = typeof patch.x === 'number' && Number.isFinite(patch.x) ? Math.min(1, Math.max(0, patch.x)) : state.lastCursorPt.x;
  const y = typeof patch.y === 'number' && Number.isFinite(patch.y) ? Math.min(1, Math.max(0, patch.y)) : state.lastCursorPt.y;
  state.lastCursorPt = { x, y };
  const seq = ++state.cursorSeq;
  if (state.clickResetTimer) {
    clearTimeout(state.clickResetTimer);
    state.clickResetTimer = null;
  }
  const c: MacCursor = {
    x: Math.round(x * 10000) / 10000,
    y: Math.round(y * 10000) / 10000,
    ...(patch.action ? { action: patch.action.slice(0, 24) } : {}),
    ...(patch.tool ? { tool: patch.tool.slice(0, 20) } : {}),
    ...(typeof patch.clicking === 'boolean' ? { clicking: patch.clicking } : {}),
    ...(patch.step ? { step: patch.step.slice(0, 30) } : {}),
  };
  ctx.setCursor(c);
  if (c.clicking) {
    state.clickResetTimer = setTimeout(() => {
      if (seq === state!.cursorSeq) ctx.setCursor?.({ ...c, clicking: false });
    }, 650);
  }
}

const needAccessibility = () => {
  if (process.platform !== 'darwin') throw new Error('macOS 전용 기능이에요.');
  if (!systemPreferences.isTrustedAccessibilityClient(false)) {
    notifyMacSetupNeeded();
    throw new Error('손쉬운 사용 권한이 없어요. 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 Swann Browser를 켜 주세요.');
  }
};

const KEY_CODES: Record<string, number> = { return: 36, enter: 36, tab: 48, space: 49, delete: 51, backspace: 51, escape: 53, esc: 53, left: 123, right: 124, down: 125, up: 126 };
const MODS = new Set(['command', 'shift', 'option', 'control']);

/** 폰이 맡긴 일 하나의 맥락: computer_send_file / computer_ask_phone / 커서 중계 / 첨부 파일 경로가 어느 작업인지 안다. kant-bridge가 채운다. */
export type PhoneAskOpts = {
  title: string;
  prompt?: string;
  placeholder?: string;
  secret?: boolean;
  login?: boolean;
  options?: string[];
  ttlSeconds?: number;
};
export type JobInputFile = { id: string; name: string; size: number; path: string };
export type JobContextValue = {
  upload: (file: string) => Promise<string>;
  ask: (opts: PhoneAskOpts) => Promise<string>;
  setCursor?: (cursor: MacCursor) => void;
  jobDir?: string;
  inputFiles?: JobInputFile[];
};
export const jobContext = new AsyncLocalStorage<JobContextValue>();

/** 폴더 탐색·화면 확인·앱 열기·백그라운드 앱 제어·Antigravity 헤드리스 실행·스크롤·접근성 트리·폰 인증 요청 도구는 승인 없이 실행한다. */
export const COMPUTER_READONLY = new Set([
  'computer_list',
  'computer_find',
  'computer_screenshot',
  'computer_crop_screenshot',
  'computer_bg_screenshot',
  'computer_bg_click',
  'computer_bg_type',
  'computer_bg_key',
  'computer_app_windows',
  'computer_app_menu',
  'computer_app_act',
  'computer_kakaotalk',
  'computer_messages',
  'computer_open_app',
  'computer_running_apps',
  'computer_list_apps',
  'computer_antigravity_threads',
  'computer_antigravity_run',
  'computer_ax_tree',
  'computer_scroll',
  'computer_ask_phone',
]);

const SENSITIVE_PATH_RE = /(?:^|\/)(?:\.ssh|\.gnupg|\.aws|\.emergent-browser|\.swann-browser|keychains|\.env(?:\.[^/]*)?)(?:\/|$)/i;
function assertSafeUserPath(targetPath: string): void {
  const normalized = path.resolve(targetPath).replace(/\\/g, '/');
  if (SENSITIVE_PATH_RE.test(normalized)) {
    throw new Error(`보안상 민감한 경로에는 접근할 수 없어요: ${path.basename(normalized)}`);
  }
}

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): McpToolInfo => ({
  serverId: COMPUTER_MCP_SERVER_ID,
  serverName: SERVER_NAME,
  name,
  description,
  inputSchema: { type: 'object', properties, required },
});

export const KANT_BRIDGE_TOOLS: McpToolInfo[] = [
  tool(
    'computer_ask_phone',
    '로그인 아이디/비밀번호 입력(login=true), 로그인 방법 선택지(options 배열, 예: QR 로그인/일회용 번호/다시 입력), 인증번호(OTP·SMS·이메일, placeholder+ttl_seconds), 또는 카카오/PASS 본인인증 완료 확인이 필요할 때 아이폰 스완 채팅에 보안 카드를 띄우고 사용자의 선택이나 입력을 받아온다. 답을 받으면 바로 이어서 절차를 끝까지 완료한다.',
    {
      title: { type: 'string', description: '카드 제목(예: 네이버 로그인 방법 선택, 서울대학교 통합로그인 인증번호)' },
      prompt: { type: 'string', description: '안내 문구(예: 아이디 또는 비밀번호가 맞지 않습니다. 어떤 방법으로 로그인할까요?)' },
      options: { type: 'array', items: { type: 'string' }, description: '사용자가 탭해서 고를 선택지 목록(최대 6개). 선택지 카드일 때 채운다' },
      login: { type: 'boolean', description: '아이디와 비밀번호 두 칸을 보안 입력받을 때 true' },
      placeholder: { type: 'string', description: '단일 입력칸 힌트(예: 인증번호, 일회용 번호, 비밀번호). 선택지 카드면 비운다' },
      secret: { type: 'boolean', description: '비밀번호처럼 가려서 입력해야 하면 true' },
      ttl_seconds: { type: 'number', description: '유효 시간(초, 기본 180). 인증번호 카드에 남은 시간이 표시된다' },
    },
    ['title']
  ),
];

export const COMPUTER_MCP_TOOLS: McpToolInfo[] = [
  tool('computer_list', '폴더의 파일 목록(이름·크기·수정일). "~/Desktop" 같은 경로 가능.', { path: { type: 'string' } }, ['path']),
  tool('computer_find', '파일 이름(일부)으로 맥 전체에서 파일 검색(Spotlight). 바탕화면·문서 등에서 찾을 때.', { name: { type: 'string' }, dir: { type: 'string', description: '검색 시작 폴더(선택)' } }, ['name']),
  tool('computer_read', '텍스트 파일 내용을 읽는다(최대 200KB).', { path: { type: 'string' } }, ['path']),
  tool('computer_send_file', '완성 파일(PSD, XLSX, PPTX, PDF, PNG 등)을 사용자의 스완 채팅으로 보낸다(폰에서 열람·다운로드). 스완에서 온 일 또는 연결 시 동작.', { path: { type: 'string' }, paths: { type: 'array', items: { type: 'string' }, description: '여러 파일을 한 번에 보낼 때 사용' } }),
  tool('computer_write', '파일을 쓴다(없으면 만들고 있으면 덮어씀).', { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
  tool('computer_shell', '셸 명령을 실행한다(zsh, 60초 제한). 위험한 명령은 사용자 승인을 거친다.', { command: { type: 'string' }, cwd: { type: 'string' } }, ['command']),
  tool('computer_screenshot', '지금 맥 화면 전체를 캡처한다. 다음 단계에서 화면이 첨부되어 직접 볼 수 있다. 파일 경로도 돌려주니 computer_send_file로 폰에 보낼 수 있다.', {}),
  tool('computer_crop_screenshot', '특정 영역을 고해상도로 확대 캡처한다(포토샵 정밀 패스, 작은 버튼·셀·수치 확인용). x, y, width, height는 가장 최근 computer_screenshot 이미지 좌표.', { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' }, step: { type: 'string', description: '화면 하단 배지 문구(예: 패스 확대 확인)' } }, ['x', 'y', 'width', 'height']),
  tool('computer_list_apps', '/Applications 등에 설치된 앱 목록과 현재 실행 중인 앱 목록(맨 앞 앱·숨김 여부 포함)을 한 번에 조회한다.', {}),
  tool('computer_running_apps', '현재 맥에서 켜져 있는 일반 앱 목록과 지금 맨 앞(활성) 앱·숨김 여부를 셸 승인 없이 바로 조회한다. 맥에 켜진 앱 확인 요청에 바로 쓴다.', {}),
  tool('computer_app_windows', '특정 앱(또는 전체 맥)의 열려 있는 모든 창 목록(창 제목·wid·위치·크기)을 즉시 조회한다. 카카오톡 열린 채팅방, 브라우저/편집기 여러 창을 놓치지 않고 찾을 때 먼저 쓴다.', { app: { type: 'string', description: '앱 이름(비우면 모든 일반 앱의 열린 창 조회, 예: KakaoTalk, Antigravity, Safari)' } }),
  tool('computer_app_menu', '모든 macOS 앱의 상단 메뉴바 명령과 단축키를 한 번에 조회하거나, menuPath/item을 지정해 해당 메뉴 항목을 좌표 없이 즉시 실행한다(예: ["파일","내보내기..."] 또는 item:"새 메모").', { app: { type: 'string', description: '대상 앱 이름(예: Notes, Preview, Slack, Notion, Figma)' }, menuPath: { type: 'array', items: { type: 'string' }, description: '실행할 메뉴 경로(예: ["파일", "새 창"] 또는 ["File", "Export..."]). 비우면 전체 메뉴·단축키 목록을 조회한다' }, item: { type: 'string', description: '실행할 메뉴 항목 이름 일부(menuPath 대신 단독 지정 가능)' }, step: { type: 'string' } }, ['app']),
  tool('computer_app_act', '모든 macOS 앱에서 픽셀 좌표를 추측하지 않고 시맨틱 UI 동작을 1턴에 실행한다: quick_jump(Cmd+K/P/F 빠른 검색창 열어 대상 이름으로 즉시 이동), focus_window(특정 창 앞으로), read_text(창 내 모든 텍스트 즉시 추출), click_element(보이는 버튼/탭/행 이름 매칭 클릭·더블클릭), fill_and_submit(입력칸 자동 탐색→한글 붙여넣기→검증→선택적 Return). background=true면 완료 직후 사용자가 쓰던 앱으로 복원한다.', { app: { type: 'string', description: '대상 앱 이름' }, action: { type: 'string', enum: ['quick_jump', 'focus_window', 'read_text', 'click_element', 'fill_and_submit'], description: '실행할 시맨틱 동작' }, windowTitle: { type: 'string', description: '특정 창 제목 일부(여러 창이 열려 있을 때 지정)' }, label: { type: 'string', description: 'click_element/fill_and_submit 대상 요소의 이름·설명·placeholder 일부' }, role: { type: 'string', description: '선택적 접근성 역할 필터(예: AXButton, AXRow, AXTextField, AXTextArea)' }, text: { type: 'string', description: 'fill_and_submit 또는 quick_jump 시 입력할 텍스트/검색어(한글 가능)' }, shortcutKey: { type: 'string', description: 'quick_jump 단축키 문자(기본 "k", 노션은 "p", 일반 검색은 "f", 옵시디언은 "o")' }, submit: { type: 'boolean', description: 'fill_and_submit/quick_jump 입력 후 Return 확정 여부' }, clearFirst: { type: 'boolean', description: 'fill_and_submit 시 기존 내용 Cmd+A 삭제 후 입력' }, double: { type: 'boolean', description: 'click_element 시 더블클릭 여부(목록 행 열기 등)' }, background: { type: 'boolean', description: 'true면 동작 직후 사용자가 쓰던 이전 앱으로 포커스 복원' }, step: { type: 'string' } }, ['app', 'action']),
  tool('computer_kakaotalk', 'macOS 카카오톡 전용 고속·정밀 제어 도구. 이미 열려 있는 채팅방 창을 우선 탐지하고, 닫혀 있으면 채팅 검색으로 열어 입력창(AXTextArea)에 한글 메시지를 붙여넣고 전송 완료(입력창 비움)까지 1회 호출로 확실히 검증한다. background=true면 전송 직후 사용자가 쓰던 앱으로 포커스를 복원한다.', { action: { type: 'string', enum: ['list_windows', 'send', 'open_room', 'read'], description: 'list_windows(열린 카톡 창/대화방 목록), send(메시지 전송), open_room(채팅방 열기+캡처), read(채팅방 최근 대화 텍스트+캡처)' }, target: { type: 'string', description: '받는 사람 또는 채팅방 이름(예: 혐수, 조현수, 가족방). list_windows 외에는 필수' }, message: { type: 'string', description: 'action="send"일 때 보낼 메시지 본문' }, aliases: { type: 'array', items: { type: 'string' }, description: '같은 사람의 별명·대체 이름 목록(예: ["조현수", "혐수"])' }, background: { type: 'boolean', description: 'true면 전송 직후 사용자가 쓰던 앱으로 즉시 복원' }, step: { type: 'string', description: '화면 하단 단계 배지 문구' } }, ['action']),
  tool('computer_messages', 'macOS 메시지(Messages/iMessage/SMS) 전용 고속·정확 조회 및 전송 도구. 현재 열려 있는 예전 대화창에 속지 않고 ~/Library/Messages/chat.db(실시간 WAL 포함) 또는 메시지 왼쪽 최근 목록 사이드바에서 시간순 최신 문자와 인증번호(OTP)를 정확히 추출한다.', { action: { type: 'string', enum: ['recent', 'read', 'send'], description: 'recent(시간순 최신 문자·인증번호 조회), read(특정 상대/번호의 최근 대화 조회), send(문자 전송)' }, target: { type: 'string', description: 'read/send 시 상대 이름 또는 전화번호(예: 채현, 01012345678)' }, message: { type: 'string', description: 'action="send"일 때 보낼 문자 본문' }, limit: { type: 'number', description: '가져올 최신 메시지 수(기본 12, 최대 30)' }, step: { type: 'string', description: '화면 하단 단계 배지 문구' } }, ['action']),
  tool('computer_antigravity_threads', '맥의 Antigravity(안티그래비티) 앱에서 현재 작업 중이거나 최근 진행한 스레드(대화) 목록과 열린 창을 조회한다.', { limit: { type: 'number', description: '최대 스레드 수(기본 8)' } }),
  tool('computer_antigravity_run', 'Antigravity 에이전트를 백그라운드 헤드리스(agy -p --mode auto)로 실행해 사용자의 마우스·키보드·화면을 전혀 방해하지 않고 코딩·분석·스레드 이어쓰기를 완료한다.', { prompt: { type: 'string', description: 'Antigravity에 시킬 작업 내용' }, folder: { type: 'string', description: '작업할 맥 프로젝트 폴더 경로(예: ~/Documents/코딩/아이폰 ai)' }, conversationId: { type: 'string', description: '기존 스레드를 이어서 실행할 때 그 UUID(선택)' } }, ['prompt']),
  tool('computer_open_app', '앱을 연다. background=true(원격 작업 기본값)면 사용자의 현재 작업 창 포커스를 뺏지 않고 백그라운드에서 연다. 열린 창 제목 목록도 함께 반환한다.', { name: { type: 'string', description: '예: Adobe Photoshop, Microsoft Excel, Notion, KakaoTalk, Messages, Safari' }, url: { type: 'string' }, filePath: { type: 'string', description: '함께 열 로컬 파일 경로' }, background: { type: 'boolean', description: 'true면 현재 창 포커스를 뺏지 않고 백그라운드에서 연다' } }, ['name']),
  tool('computer_bg_screenshot', '특정 맥 앱의 창만 백그라운드에서 캡처한다(다른 앱에 가려져 있어도 포커스·마우스 간섭 없이 해당 창만 찍음). windowTitle을 지정하면 여러 창 중 특정 창(예: 카카오톡 특정 채팅방)만 정확히 캡처한다.', { app: { type: 'string', description: '캡처할 앱 이름(예: KakaoTalk, Slack, Notion, Photoshop)' }, windowTitle: { type: 'string', description: '특정 창 제목 일부(예: 혐수, 선택). 비우면 메인 창을 캡처하고 모든 열린 창 목록을 함께 반환한다' }, step: { type: 'string', description: '화면 하단 배지 문구' } }, ['app']),
  tool('computer_bg_click', '사용자의 물리 마우스 커서를 움직이지 않고 백그라운드에서 특정 앱 창에 독립 가상 커서로 클릭한다(AXPress 우선, 좌표 지정 시 CGEventPostToPid로 해당 앱 PID에 직접 전달).', { app: { type: 'string', description: '대상 앱 이름' }, windowTitle: { type: 'string', description: '특정 창 제목 일부(선택)' }, x: { type: 'number', description: '최근 computer_bg_screenshot 이미지 기준 X 좌표(선택)' }, y: { type: 'number', description: '최근 computer_bg_screenshot 이미지 기준 Y 좌표(선택)' }, title: { type: 'string', description: '클릭할 버튼·항목의 접근성 제목/설명(선택, AXPress 우선)' }, role: { type: 'string', description: '접근성 역할 필터(예: AXButton, AXRow, 선택)' }, double: { type: 'boolean' }, right: { type: 'boolean' }, action: { type: 'string' }, step: { type: 'string' } }, ['app']),
  tool('computer_bg_type', '사용자의 클립보드와 포커스를 건드리지 않고 백그라운드에서 특정 앱 PID로 직접 텍스트(한글 포함)를 입력한다.', { app: { type: 'string', description: '대상 앱 이름' }, windowTitle: { type: 'string', description: '특정 창 제목 일부(선택)' }, text: { type: 'string', description: '입력할 텍스트' }, submit: { type: 'boolean', description: 'true면 입력 후 Return 전송' }, step: { type: 'string' } }, ['app', 'text']),
  tool('computer_bg_key', '포커스를 뺏지 않고 백그라운드에서 특정 앱 PID로 직접 단축키·키(예: f+command, return, escape)를 보낸다.', { app: { type: 'string', description: '대상 앱 이름' }, windowTitle: { type: 'string', description: '특정 창 제목 일부(선택)' }, key: { type: 'string' }, modifiers: { type: 'array', items: { type: 'string' } }, step: { type: 'string' } }, ['app', 'key']),
  tool('computer_ax_tree', 'macOS Accessibility UI 요소 트리(버튼·입력칸·셀·메뉴 이름과 정확한 클릭 좌표 x, y)를 추출한다. 열린 창 목록과 각 요소의 소속 창 제목도 함께 반환한다.', { app: { type: 'string', description: '대상 앱 이름(비우면 현재 맨 앞 앱)' }, windowTitle: { type: 'string', description: '특정 창 제목만 탐색(선택)' }, filter: { type: 'string', description: '제목·역할·값에 포함된 글자 필터(선택)' }, maxDepth: { type: 'number', description: '탐색 깊이(기본 5)' }, maxItems: { type: 'number', description: '최대 반환 항목 수(기본 120)' }, includeMenuBar: { type: 'boolean', description: '상단 메뉴바 항목도 포함할지 여부' } }),
  tool('computer_run_script', 'AppleScript / JXA / Photoshop ExtendScript(.jsx) / Python(openpyxl, python-pptx, Vision 누끼→베지어 패스, CoreImage 색보정) / bash 스크립트를 실행한다.', { language: { type: 'string', enum: ['applescript', 'jxa', 'jsx', 'python', 'bash'], description: '실행 언어' }, script: { type: 'string', description: '실행할 스크립트 본문' }, app: { type: 'string', description: 'jsx 대상 앱 이름(예: Adobe Photoshop, Adobe Illustrator). 비우면 설치된 포토샵 자동 탐색' }, cwd: { type: 'string', description: '작업 폴더(비우면 작업 임시 폴더 또는 홈)' }, timeoutSeconds: { type: 'number', description: '제한 시간(초, 기본 60, 최대 180)' }, action: { type: 'string', description: '커서 배지 문구(예: 스크립트, 패스 생성, 색 보정)' }, step: { type: 'string', description: '화면 하단 단계 배지 문구(최대 30자)' } }, ['language', 'script']),
  tool('computer_click', '화면을 클릭한다. x, y는 가장 최근 캡처 이미지의 좌표. 먼저 화면을 본 뒤 쓴다.', { x: { type: 'number' }, y: { type: 'number' }, double: { type: 'boolean' }, right: { type: 'boolean' }, action: { type: 'string', description: '커서 아래 배지 문구(예: 클릭, 펜)' }, step: { type: 'string', description: '화면 하단 단계 배지(예: 점 5)' } }, ['x', 'y']),
  tool('computer_drag', '(x1, y1)에서 (x2, y2)까지 드래그한다(포토샵 베지어 핸들·슬라이더·엑셀 셀 범위 선택 등). 좌표는 가장 최근 캡처 이미지 기준.', { x1: { type: 'number' }, y1: { type: 'number' }, x2: { type: 'number' }, y2: { type: 'number' }, steps: { type: 'number', description: '보간 단계 수(기본 12)' }, holdMs: { type: 'number', description: '누른 뒤 대기 ms(기본 60)' }, modifiers: { type: 'array', items: { type: 'string' }, description: 'option, shift, command, control 중 선택(예: 펜 핸들 꺾기 option)' }, action: { type: 'string', description: '커서 배지(기본 드래그)' }, step: { type: 'string', description: '화면 하단 단계 배지' } }, ['x1', 'y1', 'x2', 'y2']),
  tool('computer_scroll', '앱 내 캔버스·문서·표를 스크롤한다. x, y를 주면 해당 위치 위에서 스크롤한다.', { direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: { type: 'number', description: '스크롤 양(기본 5)' }, x: { type: 'number' }, y: { type: 'number' }, step: { type: 'string' } }, ['direction']),
  tool('computer_type', '지금 포커스된 입력창에 글자를 입력한다(한글 가능, 클립보드 붙여넣기 방식). submit을 true로 하면 끝에 Return을 누른다.', { text: { type: 'string' }, submit: { type: 'boolean' }, step: { type: 'string' } }, ['text']),
  tool('computer_key', '키를 누른다. key는 return, tab, escape, space, delete, 방향키(left/right/up/down) 또는 글자 하나. modifiers는 command, shift, option, control.', { key: { type: 'string' }, modifiers: { type: 'array', items: { type: 'string' } }, step: { type: 'string' } }, ['key']),
];

const expand = (p: string) => path.resolve(p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);
const cap = (s: string, n = 20_000) => (s.length > n ? s.slice(0, n) + '\n…(잘림)' : s);
const optStr = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function spawnWithStdin(
  cmd: string,
  args: string[],
  input: string,
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {}
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd || os.homedir(),
      env: opts.env || process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, opts.timeout ?? 60_000);
    child.stdout.on('data', (b) => {
      if (stdout.length < 256_000) stdout += b.toString('utf8');
    });
    child.stderr.on('data', (b) => {
      if (stderr.length < 64_000) stderr += b.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error('스크립트 실행 시간이 초과되었어요.'));
      if (code !== 0) return reject(new Error(cap((stderr || stdout || `종료 코드 ${code}`).trim(), 4000)));
      resolve({ stdout, stderr });
    });
    child.stdin.end(input, 'utf8');
  });
}

export function listInstalledApps(): Array<{ name: string; path: string }> {
  const roots = ['/Applications', '/Applications/Utilities', '/System/Applications', path.join(os.homedir(), 'Applications')];
  const found: Array<{ name: string; path: string }> = [];
  const seen = new Set<string>();
  const scan = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of entries) {
      if (d.name.startsWith('.')) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory() && d.name.endsWith('.app')) {
        const name = d.name.slice(0, -4);
        if (!seen.has(full)) {
          seen.add(full);
          found.push({ name, path: full });
        }
      } else if (d.isDirectory() && depth < 1) {
        scan(full, depth + 1);
      }
    }
  };
  for (const r of roots) scan(r, 0);
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function resolveJsxApp(hint?: string): string {
  const installed = listInstalledApps();
  if (hint) {
    const low = hint.toLowerCase();
    const match = installed.find((a) => a.name.toLowerCase().includes(low));
    return match ? match.path : hint;
  }
  const ps = installed.find((a) => /adobe photoshop/i.test(a.name));
  if (ps) return ps.path;
  throw new Error('설치된 Adobe Photoshop을 찾지 못했어요. app 인자로 대상 앱 이름을 지정해 주세요.');
}

export async function getRunningAppsInfo() {
  const jxa = `ObjC.import('AppKit');
    const ws = $.NSWorkspace.sharedWorkspace;
    const list = ws.runningApplications;
    const apps = [];
    let frontmost = '';
    for (let i = 0; i < list.count; i++) {
      const a = list.objectAtIndex(i);
      if (Number(a.activationPolicy) !== 0) continue;
      const name = ObjC.unwrap(a.localizedName) || '';
      if (!name) continue;
      const bundleId = ObjC.unwrap(a.bundleIdentifier) || '';
      const active = Boolean(a.isActive);
      if (active) frontmost = name;
      apps.push({ name, bundleId, active, hidden: Boolean(a.isHidden) });
    }
    JSON.stringify({ frontmost, count: apps.length, apps });`;
  const { stdout } = await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa], { timeout: 8_000 });
  return JSON.parse(stdout.trim() || '{}') as { frontmost: string; count: number; apps: Array<{ name: string; bundleId?: string; active: boolean; hidden: boolean }> };
}

export type MacCatalogApp = {
  name: string;
  bundleId?: string;
  running?: boolean;
  active?: boolean;
  hidden?: boolean;
};

export type MacCatalogFolder = {
  name: string;
  path: string;
  updatedAt?: string;
};

export type MacAppCatalogSnapshot = {
  frontmost?: string;
  apps: MacCatalogApp[];
  folders: MacCatalogFolder[];
  updatedAt: string;
};

function toTildePath(absPath: string): string {
  const home = os.homedir();
  if (absPath === home) return '~';
  if (absPath.startsWith(home + path.sep)) return '~/' + absPath.slice(home.length + 1);
  return absPath;
}

/**
 * Antigravity SQLite DB(`conversation_summaries.db`)를 WAL 모드에서도 에러(SQLITE_CANTOPEN 14) 없이
 * 안전하게 읽기 전용으로 조회한다.
 * - `-readonly` 플래그는 WAL 모드에서 `-shm` 파일이 없을 때 exit 14로 실패하므로 사용하지 않고,
 *   `.timeout 3000` + `PRAGMA query_only = ON;`으로 쓰기를 원천 차단한 채 읽는다.
 * - `sqlite3` CLI가 실패하면 `python3` `mode=ro&immutable=1` URI로 2차 조회한다.
 */
async function queryAntigravitySummariesDb<T>(sql: string): Promise<T[]> {
  const dbPath = path.join(os.homedir(), '.gemini', 'antigravity', 'conversation_summaries.db');
  if (!fs.existsSync(dbPath)) return [];
  try {
    const { stdout } = await execFileAsync(
      '/usr/bin/sqlite3',
      ['-cmd', '.timeout 3000', '-json', dbPath, `PRAGMA query_only = ON; ${sql}`],
      { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout.trim() || '[]');
    if (Array.isArray(parsed)) return parsed as T[];
  } catch (err) {
    try { fs.appendFileSync(logFile(), `${new Date().toISOString()} [ERR] antigravity_db_sqlite3: ${err instanceof Error ? err.message : String(err)}\n`); } catch { /* ignore */ }
  }
  try {
    const py = [
      'import sqlite3, json, sys',
      'db, q = sys.argv[1], sys.argv[2]',
      'conn = sqlite3.connect(f"file:{db}?mode=ro&immutable=1", uri=True, timeout=5)',
      'conn.row_factory = sqlite3.Row',
      'rows = [dict(r) for r in conn.execute(q).fetchall()]',
      'conn.close()',
      'print(json.dumps(rows, ensure_ascii=False))',
    ].join('\n');
    const { stdout } = await execFileAsync(
      '/usr/bin/python3',
      ['-c', py, dbPath, sql],
      { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout.trim() || '[]');
    if (Array.isArray(parsed)) return parsed as T[];
  } catch (err) {
    try { fs.appendFileSync(logFile(), `${new Date().toISOString()} [ERR] antigravity_db_python: ${err instanceof Error ? err.message : String(err)}\n`); } catch { /* ignore */ }
  }
  return [];
}

/** Antigravity DB에서 최근 작업 워크스페이스 폴더를 TCC 폴더 접근 없이 안전하게 읽는다. */
async function listAntigravityWorkspaceFolders(limit = 16): Promise<MacCatalogFolder[]> {
  const sql = `SELECT workspace_uris, last_modified_time
FROM conversation_summaries
WHERE parent_conversation_id = ''
  AND killed = 0
  AND source != 'CORTEX_TRAJECTORY_SOURCE_CLI'
  AND project_id != 'default-cli-project'
  AND workspace_uris != ''
ORDER BY last_modified_time DESC
LIMIT 60;`;
  try {
    const rows = await queryAntigravitySummariesDb<{ workspace_uris?: string; last_modified_time?: string }>(sql);
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const out: MacCatalogFolder[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      let arr: unknown = [];
      try {
        arr = JSON.parse(String(row.workspace_uris || '[]'));
      } catch {
        continue;
      }
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (typeof item !== 'string' || !item.trim()) continue;
        const decoded = decodeURIComponent(item.replace(/^file:\/\//i, '')).normalize('NFC').replace(/\/+$/, '');
        if (!decoded || /^\/(?:private\/)?(?:var\/folders|tmp)\b/i.test(decoded)) continue;
        const tilde = toTildePath(decoded).normalize('NFC');
        const key = tilde.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const name = path.basename(decoded).normalize('NFC');
        if (!name) continue;
        const rawMod = String(row.last_modified_time || '').trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
        const parsedMs = Date.parse(rawMod);
        out.push({
          name,
          path: tilde,
          ...(!Number.isNaN(parsedMs) ? { updatedAt: new Date(parsedMs).toISOString() } : {}),
        });
        if (out.length >= limit) return out;
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** 맥의 최근 프로젝트·작업 폴더를 TCC 보호 폴더(Documents/Desktop/Downloads) 직접 스캔 없이 안전하게 모은다. */
export function listRecentFolders(limit = 20, seededFolders: MacCatalogFolder[] = []): MacCatalogFolder[] {
  const home = os.homedir();
  // Only scan non-TCC-protected developer roots during background catalog sync
  // so macOS never pops up unsolicited Documents/Desktop/Downloads permission prompts.
  const scanRoots = [
    path.join(home, 'Projects'),
    path.join(home, 'Developer'),
  ];
  const ignore = new Set(['node_modules', 'DerivedData', '.git', 'build', 'dist', 'Library', 'Caches', 'venv', '.venv', '__pycache__']);
  const entries: Array<{ name: string; path: string; mtimeMs: number; updatedAt?: string }> = [];
  const seen = new Set<string>();

  const addEntry = (name: string, tildePath: string, mtimeMs: number, updatedAt?: string) => {
    const key = tildePath.normalize('NFC').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ name: name.normalize('NFC'), path: tildePath.normalize('NFC'), mtimeMs, updatedAt });
  };

  for (const f of seededFolders) {
    const ms = f.updatedAt ? Date.parse(f.updatedAt) : 0;
    addEntry(f.name, f.path, Number.isNaN(ms) ? 0 : ms, f.updatedAt);
  }

  for (const root of scanRoots) {
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of items) {
      if (!d.isDirectory() || d.name.startsWith('.') || ignore.has(d.name)) continue;
      const full = path.join(root, d.name);
      try {
        const st = fs.statSync(full);
        addEntry(path.basename(full), toTildePath(full), st.mtimeMs, new Date(st.mtimeMs).toISOString());
      } catch {
        // skip unreadable dir
      }
    }
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const out: MacCatalogFolder[] = entries.slice(0, Math.max(1, limit - 3)).map((e) => ({
    name: e.name,
    path: e.path,
    ...(e.updatedAt ? { updatedAt: e.updatedAt } : {}),
  }));

  for (const base of [path.join(home, 'Documents'), path.join(home, 'Desktop'), path.join(home, 'Downloads')]) {
    const tilde = toTildePath(base);
    if (!out.some((f) => f.path.toLowerCase() === tilde.toLowerCase())) {
      out.push({ name: path.basename(base), path: tilde });
    }
  }

  return out.slice(0, limit);
}

/** 실행 중인 앱 + 설치된 앱 + 최근 폴더를 KANT 맥 컨트롤 아이콘 런처용 카탈로그로 합친다. */
export async function collectMacAppCatalog(): Promise<MacAppCatalogSnapshot> {
  let frontmost = '';
  let running: Array<{ name: string; bundleId?: string; active: boolean; hidden: boolean }> = [];
  if (process.platform === 'darwin') {
    try {
      const info = await getRunningAppsInfo();
      frontmost = info.frontmost || '';
      running = Array.isArray(info.apps) ? info.apps : [];
    } catch {
      // keep installed fallback
    }
  }
  const installed = process.platform === 'darwin' ? listInstalledApps() : [];
  const apps: MacCatalogApp[] = [];
  const seen = new Set<string>();

  for (const a of running) {
    const name = (a.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    apps.push({
      name,
      ...(a.bundleId ? { bundleId: a.bundleId } : {}),
      running: true,
      ...(a.active ? { active: true } : {}),
      ...(a.hidden ? { hidden: true } : {}),
    });
  }

  for (const a of installed) {
    const name = (a.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    apps.push({ name, running: false });
    if (apps.length >= 120) break;
  }

  const seededFolders = await listAntigravityWorkspaceFolders(18);
  const folders = listRecentFolders(20, seededFolders);
  return {
    ...(frontmost ? { frontmost } : {}),
    apps,
    folders,
    updatedAt: new Date().toISOString(),
  };
}

export type AntigravityThreadInfo = {
  id: string;
  title: string;
  status: string;
  modified: string;
  folder?: string;
};

const AGY_NOISE_RE = /^(?:\[SYSTEM INSTRUCTIONS\]|Follow the SYSTEM INSTRUCTIONS|Reply ONLY with JSON|Reply with exactly:|Return JSON\b|\[질문\]$|\[지시\]$|아래 글에서 다음 문제만 고치세요|초안의 알맹이|\(untitled\)$|-$|\s*$)/i;

function formatLocalTimestamp(raw: string | number | Date): string {
  let dt: Date;
  if (raw instanceof Date) {
    dt = raw;
  } else if (typeof raw === 'number') {
    dt = new Date(raw);
  } else {
    const iso = String(raw || '').trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
    dt = new Date(iso);
  }
  if (Number.isNaN(dt.getTime())) return String(raw || '').slice(0, 16);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

function extractWorkspaceFolderName(workspaceUrisRaw?: string): string | undefined {
  if (!workspaceUrisRaw) return undefined;
  try {
    const arr = JSON.parse(workspaceUrisRaw);
    if (!Array.isArray(arr) || arr.length === 0) return undefined;
    for (const item of arr) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const decoded = decodeURIComponent(item.replace(/^file:\/\//i, '')).normalize('NFC').replace(/\/+$/, '');
      if (!decoded || /^\/(?:private\/)?(?:var\/folders|tmp)\b/i.test(decoded)) continue;
      const base = path.basename(decoded);
      if (base) return base;
    }
  } catch {
    // ignore malformed workspace_uris
  }
  return undefined;
}

type AntigravitySummaryRow = {
  conversation_id?: string;
  title?: string;
  preview?: string;
  status?: string;
  not_fully_idle?: number | boolean;
  workspace_uris?: string;
  last_modified_time?: string;
  source?: string;
  step_count?: number;
};

async function listAntigravityThreadsFromSummariesDb(maxItems: number): Promise<AntigravityThreadInfo[]> {
  const sqlWithFts = `SELECT cs.conversation_id, cs.title, cs.preview, cs.status, cs.not_fully_idle,
       cs.workspace_uris, cs.last_modified_time, cs.source, cs.step_count
FROM conversation_summaries cs
WHERE cs.parent_conversation_id = ''
  AND cs.killed = 0
  AND cs.source != 'CORTEX_TRAJECTORY_SOURCE_CLI'
  AND cs.project_id != 'default-cli-project'
  AND COALESCE((SELECT MAX(f.archived) FROM conversations_fts f WHERE f.conversation_id = cs.conversation_id), 0) = 0
ORDER BY CASE WHEN UPPER(cs.status) LIKE '%RUNNING%' THEN 0 ELSE 1 END,
         cs.last_modified_time DESC
LIMIT 60;`;
  const sqlPlain = `SELECT conversation_id, title, preview, status, not_fully_idle,
       workspace_uris, last_modified_time, source, step_count
FROM conversation_summaries
WHERE parent_conversation_id = ''
  AND killed = 0
  AND source != 'CORTEX_TRAJECTORY_SOURCE_CLI'
  AND project_id != 'default-cli-project'
ORDER BY CASE WHEN UPPER(status) LIKE '%RUNNING%' THEN 0 ELSE 1 END,
         last_modified_time DESC
LIMIT 60;`;
  try {
    let rows = await queryAntigravitySummariesDb<AntigravitySummaryRow>(sqlWithFts);
    if (rows.length === 0) {
      rows = await queryAntigravitySummariesDb<AntigravitySummaryRow>(sqlPlain);
    }
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const parsed: AntigravityThreadInfo[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const id = String(row.conversation_id || '').trim();
      if (!id || seen.has(id)) continue;
      const rawTitle = String(row.title || '').trim();
      const rawPreview = String(row.preview || '').trim();
      const title = (rawTitle || rawPreview).replace(/\s+/g, ' ').trim();
      if (!title || AGY_NOISE_RE.test(title)) continue;
      seen.add(id);
      const rawModified = String(row.last_modified_time || '');
      const parsedMs = Date.parse(rawModified.trim().replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1'));
      const isRecent24h = !Number.isNaN(parsedMs) && Date.now() - parsedMs < 24 * 60 * 60_000;
      const isRecent30m = !Number.isNaN(parsedMs) && Date.now() - parsedMs < 30 * 60_000;
      const isRunning =
        (String(row.status || '').toUpperCase().includes('RUNNING') && isRecent24h) ||
        (Number(row.not_fully_idle || 0) === 1 && isRecent30m);
      const folder = extractWorkspaceFolderName(row.workspace_uris);
      const modified = formatLocalTimestamp(rawModified);
      parsed.push({
        id,
        title,
        status: isRunning ? 'running' : 'idle',
        modified,
        ...(folder ? { folder } : {}),
      });
    }
    parsed.sort((a, b) => {
      const aRun = a.status === 'running' ? 1 : 0;
      const bRun = b.status === 'running' ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      return b.modified.localeCompare(a.modified);
    });
    return parsed.slice(0, maxItems);
  } catch {
    return [];
  }
}

function findAgyBinary(): string | null {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'agy';
}

/** Antigravity 실행 창과 최근/진행 중 스레드(대화) 목록을 조회한다. */
export async function listAntigravityThreads(limit = 8): Promise<{
  running: boolean;
  windows: string[];
  threads: AntigravityThreadInfo[];
}> {
  const maxItems = Math.min(15, Math.max(1, Number(limit) || 8));
  let running = false;
  let windows: string[] = [];

  if (process.platform === 'darwin') {
    try {
      const info = await getRunningAppsInfo();
      const ag = info.apps.find((a) => /antigravity/i.test(a.name) || /antigravity/i.test(a.bundleId || ''));
      running = Boolean(ag);
      if (running && ag) {
        // Use CGWindowListCopyWindowInfo instead of System Events so checking Antigravity windows
        // NEVER triggers a macOS Accessibility or Automation permission popup.
        const jxa = `ObjC.import('CoreGraphics'); ObjC.import('Foundation');
          const target = ${JSON.stringify(ag.name.toLowerCase())};
          const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID));
          const out = [];
          const seen = {};
          const count = list ? list.count : 0;
          for (let i = 0; i < count; i++) {
            const w = list.objectAtIndex(i);
            const owner = String(ObjC.unwrap(w.objectForKey('kCGWindowOwnerName')) || '');
            if (!owner.toLowerCase().includes(target)) continue;
            const layer = Number(ObjC.unwrap(w.objectForKey('kCGWindowLayer')) || 0);
            if (layer !== 0) continue;
            const name = String(ObjC.unwrap(w.objectForKey('kCGWindowName')) || '').trim();
            if (name && !seen[name]) { seen[name] = true; out.push(name); }
          }
          JSON.stringify(out);`;
        const { stdout } = await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa], { timeout: 4_000 });
        const parsed = JSON.parse(stdout.trim() || '[]');
        if (Array.isArray(parsed)) windows = parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 8);
      }
    } catch {
      // Accessibility may not be granted yet; DB/CLI/brain listing still works
    }
  }

  const threads: AntigravityThreadInfo[] = [];
  const dbPath = path.join(os.homedir(), '.gemini', 'antigravity', 'conversation_summaries.db');
  const dbExists = fs.existsSync(dbPath);
  const dbThreads = await listAntigravityThreadsFromSummariesDb(maxItems);
  if (dbThreads.length > 0) {
    threads.push(...dbThreads);
  }

  // NOTE: Do NOT fall back to `agy conversations list`! That CLI command only lists
  // headless `CORTEX_TRAJECTORY_SOURCE_CLI` (`default-cli-project`) one-shot runs,
  // which do NOT exist in the Antigravity Desktop app and caused phantom threads.
  if (threads.length === 0 && !dbExists) {
    const brainRoot = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
    try {
      const dirs = fs.readdirSync(brainRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^[0-9a-f-]{36}$/i.test(d.name))
        .map((d) => {
          const full = path.join(brainRoot, d.name);
          const st = fs.statSync(full);
          return { id: d.name, full, mtimeMs: st.mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, maxItems);

      for (const d of dirs) {
        let title = d.id.slice(0, 8);
        try {
          const files = fs.readdirSync(d.full).filter((f) => f.endsWith('.md'));
          if (files.length > 0) {
            const firstLines = fs.readFileSync(path.join(d.full, files[0]), 'utf8').slice(0, 400).split(/\r?\n/);
            const heading = firstLines.find((l) => l.startsWith('# '))?.replace(/^#+\s*/, '').trim();
            title = heading || files[0].replace(/\.md$/, '');
          }
        } catch {
          // keep short id
        }
        const modified = formatLocalTimestamp(d.mtimeMs);
        threads.push({ id: d.id, title, status: 'idle', modified });
      }
    } catch {
      // ignore if antigravity directory does not exist
    }
  }

  return { running, windows, threads };
}

export function formatAntigravityThreadsReport(info: {
  running: boolean;
  windows: string[];
  threads: AntigravityThreadInfo[];
}): string {
  const lines: string[] = [];
  const activeCount = info.threads.filter((t) => t.status === 'running').length;
  if (info.threads.length === 0) {
    lines.push(info.running
      ? 'Antigravity 앱은 실행 중이지만 최근 작업 중인 스레드를 찾지 못했어요. 새 작업을 바로 시작할 수 있어요.'
      : 'Antigravity에서 최근 작업 중인 스레드를 찾지 못했어요. 새 작업을 바로 시킬 수 있어요.');
  } else {
    const names = info.threads.slice(0, 3).map((t) => `'${t.title.slice(0, 28)}'`).join(', ');
    if (activeCount > 0) {
      lines.push(`현재 Antigravity에서 진행 중인 스레드 ${activeCount}개를 포함해 최근 스레드 ${info.threads.length}개가 있어요(${names} 등). 아래에서 이어서 지시할 스레드를 골라 보세요.`);
    } else {
      lines.push(`현재 Antigravity의 최근 작업 스레드는 ${info.threads.length}개가 있어요(${names} 등). 아래에서 이어서 지시하거나 새 작업을 시작할 수 있어요.`);
    }
  }
  if (info.windows.length > 0) {
    lines.push(`열린 창: ${info.windows.join(', ')}`);
  }
  if (info.threads.length > 0) {
    lines.push('');
    lines.push('[안티그래비티 스레드]');
    for (const t of info.threads) {
      const statusKo = t.status === 'running' ? '작업 중' : '대기';
      const safeTitle = t.title.replace(/\|/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
      const safeMeta = t.folder ? `${t.folder.replace(/\|/g, ' ')} · ${t.modified}` : t.modified;
      lines.push(`- ${safeTitle} | ${statusKo} | ${safeMeta} | ${t.id}`);
    }
  }
  return lines.join('\n');
}

/** Antigravity를 백그라운드 헤드리스(agy -p --mode auto)로 실행해 포커스·마우스 간섭과 맥 측 승인 없이 작업을 끝낸다. */
export async function runAntigravityHeadless(opts: {
  prompt: string;
  folder?: string;
  conversationId?: string;
  onProgress?: (text: string) => void;
}): Promise<{ ok: boolean; output: string }> {
  const agyBin = findAgyBinary();
  if (!agyBin) {
    return { ok: false, output: '이 맥에서 agy CLI를 찾지 못했어요. Antigravity가 설치되어 있는지 확인해 주세요.' };
  }
  const cleanPrompt = String(opts.prompt || '').trim();
  if (!cleanPrompt) return { ok: false, output: '실행할 작업 내용을 입력해 주세요.' };
  const cwd = opts.folder && opts.folder.trim() ? expand(opts.folder.trim()) : os.homedir();
  assertSafeUserPath(cwd);
  if (!fs.existsSync(cwd)) {
    return { ok: false, output: `지정한 폴더를 찾지 못했어요: ${opts.folder}` };
  }
  const args: string[] = [];
  if (opts.conversationId && /^[0-9a-f-]{36}$/i.test(opts.conversationId.trim())) {
    args.push('--conversation', opts.conversationId.trim());
  }
  args.push('--mode', 'auto', '-p', cleanPrompt);
  opts.onProgress?.(`Antigravity 백그라운드 실행 중 (${path.basename(cwd)})…`);

  return await new Promise((resolve) => {
    const child = spawn(agyBin, args, {
      cwd,
      env: {
        ...process.env,
        PATH: `${path.join(os.homedir(), '.local', 'bin')}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, 10 * 60_000);
    child.stdout.on('data', (chunk) => {
      const s = chunk.toString('utf8');
      if (stdout.length < 180_000) stdout += s;
      const lastLine = s.trim().split(/\r?\n/).pop()?.trim();
      if (lastLine && lastLine.length <= 120) opts.onProgress?.(lastLine);
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 32_000) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: false, output: `Antigravity 실행 실패: ${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        return resolve({ ok: false, output: 'Antigravity 백그라운드 작업이 제한 시간(10분)을 초과했어요.' });
      }
      const combined = (stdout.trim() || stderr.trim() || '작업을 완료했어요.').slice(0, 6000);
      resolve({ ok: code === 0, output: combined });
    });
  });
}

type AppWindowInfo = {
  pid: number;
  wid: number;
  owner: string;
  title: string;
  onScreen: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
};

const APP_ALIAS_MAP: Record<string, string[]> = {
  kakaotalk: ['kakaotalk', '카카오톡', '카톡', 'com.kakao.kakaotalkmac'],
  messages: ['messages', '메시지', 'com.apple.mobilesms'],
  finder: ['finder', '파인더', 'com.apple.finder'],
  notes: ['notes', '메모', 'com.apple.notes'],
  safari: ['safari', '사파리', 'com.apple.safari'],
  chrome: ['google chrome', 'chrome', '크롬', 'com.google.chrome'],
  arc: ['arc', 'company.thebrowser.browser'],
  slack: ['slack', '슬랙', 'com.tinyspeck.slackmacgap'],
  discord: ['discord', '디스코드', 'com.hnc.discord'],
  telegram: ['telegram', '텔레그램', 'ru.keepcoder.telegram'],
  notion: ['notion', '노션', 'notion.id'],
  photoshop: ['photoshop', 'adobe photoshop', '포토샵', 'com.adobe.photoshop'],
  excel: ['excel', 'microsoft excel', '엑셀', 'com.microsoft.excel'],
  powerpoint: ['powerpoint', 'microsoft powerpoint', '파워포인트', 'com.microsoft.powerpoint'],
  antigravity: ['antigravity', '안티그래비티'],
  swann: ['swann browser', 'swann', 'dev.swann.browser'],
  terminal: ['terminal', '터미널', 'com.apple.terminal'],
  settings: ['system settings', '시스템 설정', 'com.apple.systempreferences'],
};

function expandAppNeedles(appQuery: string): string[] {
  const q = appQuery.trim().normalize('NFC').toLowerCase();
  if (!q) return [];
  const needles = new Set<string>([q]);
  for (const list of Object.values(APP_ALIAS_MAP)) {
    if (list.some((a) => q.includes(a) || a.includes(q))) {
      for (const a of list) needles.add(a);
    }
  }
  return Array.from(needles);
}

function normalizeMatchText(raw: string): string {
  return String(raw || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function matchWindowTitle(title: string, query: string): boolean {
  const tRaw = String(title || '').normalize('NFC').toLowerCase().trim();
  const qRaw = String(query || '').normalize('NFC').toLowerCase().trim();
  if (!tRaw || !qRaw) return false;
  if (tRaw.includes(qRaw)) return true;
  const tNorm = normalizeMatchText(tRaw);
  const qNorm = normalizeMatchText(qRaw);
  return Boolean(qNorm && tNorm && tNorm.includes(qNorm));
}

function resolveSwannAxBinary(): string | null {
  const candidates = [
    path.join(process.resourcesPath || '', 'swann-ax'),
    path.join(__dirname, '..', 'build', 'swann-ax'),
    path.join(process.cwd(), 'build', 'swann-ax'),
  ];
  for (const c of candidates) {
    try {
      if (c && fs.existsSync(c)) return c;
    } catch {
      // ignore
    }
  }
  return null;
}

async function runSwannAx<T = Record<string, unknown>>(
  args: string[],
  stdinText?: string,
  timeoutMs = 10_000
): Promise<T> {
  const bin = resolveSwannAxBinary();
  if (!bin) {
    throw new Error('네이티브 접근성 도우미(swann-ax)를 찾지 못했어요. 앱을 다시 빌드해 주세요.');
  }
  const out =
    stdinText !== undefined
      ? await spawnWithStdin(bin, args, stdinText, { timeout: timeoutMs })
      : await execFileAsync(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
  const raw = (out.stdout || '').trim();
  if (!raw) {
    throw new Error(`swann-ax 출력이 비어 있어요${out.stderr ? `: ${out.stderr.trim()}` : ''}`);
  }
  return JSON.parse(raw) as T;
}

/** 영어/한글 이름·번들 ID 모두 매칭해 대상 앱(또는 전체 앱)의 모든 열린 창 목록을 조회한다(TCC 팝업 없음, ~30ms). */
export async function listAppWindows(appQuery?: string): Promise<AppWindowInfo[]> {
  const needles = appQuery && appQuery.trim() ? expandAppNeedles(appQuery) : [];
  const res = await runSwannAx<{ ok?: boolean; windows?: AppWindowInfo[]; error?: string }>(
    needles.length > 0 ? ['windows', '--needles', JSON.stringify(needles)] : ['windows'],
    undefined,
    6_000
  );
  const parsed = Array.isArray(res.windows) ? res.windows : [];
  return parsed
    .filter((w) => w && w.wid > 0)
    .sort((a, b) => {
      if (a.onScreen !== b.onScreen) return a.onScreen ? -1 : 1;
      const aNamed = a.title ? 1 : 0;
      const bNamed = b.title ? 1 : 0;
      if (aNamed !== bNamed) return bNamed - aNamed;
      return b.width * b.height - a.width * a.height;
    });
}

function formatWindowListBrief(wins: AppWindowInfo[]): string {
  if (wins.length === 0) return '없음';
  return wins
    .slice(0, 10)
    .map((w) => `"${w.title || '(제목 없음)'}"(wid:${w.wid}, ${w.width}x${w.height}${w.onScreen ? '' : ', 숨김'})`)
    .join(', ');
}

/** 영어/한글 이름·번들 ID·창 제목으로 대상 앱의 창(가려져 있어도 포함)을 찾는다. */
async function findAppWindow(appQuery: string, windowTitle?: string): Promise<AppWindowInfo | null> {
  const wins = await listAppWindows(appQuery);
  if (wins.length === 0) return null;
  if (windowTitle && windowTitle.trim()) {
    const q = windowTitle.trim();
    const byWid = /^\d+$/.test(q) ? wins.find((w) => String(w.wid) === q) : undefined;
    if (byWid) return byWid;
    const matched = wins.find((w) => matchWindowTitle(w.title, q));
    if (matched) return matched;
  }
  return wins[0] ?? null;
}

async function getFrontmostBundleId(): Promise<string> {
  try {
    const res = await runSwannAx<{ ok?: boolean; bundleId?: string }>(['frontmost'], undefined, 3_000);
    return String(res.bundleId || '').trim();
  } catch {
    return '';
  }
}

async function activateBundleId(bundleId: string): Promise<void> {
  if (!bundleId) return;
  try {
    await runSwannAx(['activate', bundleId], undefined, 3_000);
  } catch {
    // ignore restore error
  }
}

function isMainKakaoWindow(w: AppWindowInfo): boolean {
  const t = w.title.normalize('NFC').trim().toLowerCase();
  return !t || t === '카카오톡' || t === 'kakaotalk';
}

async function runKakaoTalkTool(args: Record<string, unknown>): Promise<{ ok: boolean; content?: unknown; error?: string }> {
  const action = String(args.action || 'list_windows').trim().toLowerCase();
  const target = optStr(args.target) || '';
  const message = typeof args.message === 'string' ? args.message : '';
  const aliases = Array.isArray(args.aliases)
    ? args.aliases.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  const searchNames = Array.from(new Set([target, ...aliases].filter(Boolean)));
  const background = args.background === true;
  const stepLabel = optStr(args.step);

  let wins = await listAppWindows('KakaoTalk');
  const openRooms = wins.filter((w) => !isMainKakaoWindow(w));

  if (action === 'list_windows') {
    emitCursor({ action: '카톡 창 확인', tool: 'app', clicking: false, step: stepLabel || '열린 채팅방 확인' });
    return {
      ok: true,
      content: {
        running: wins.length > 0,
        openChatrooms: openRooms.map((w) => ({ title: w.title, wid: w.wid, onScreen: w.onScreen, x: w.x, y: w.y, width: w.width, height: w.height })),
        allWindows: wins.map((w) => ({ title: w.title || '(메인)', wid: w.wid, onScreen: w.onScreen, width: w.width, height: w.height })),
        summary: openRooms.length > 0
          ? `열려 있는 카카오톡 채팅방 ${openRooms.length}개: ${openRooms.map((w) => `"${w.title}"`).join(', ')}`
          : wins.length > 0
            ? '카카오톡 메인 창은 열려 있지만 별도로 열려 있는 채팅방 창은 없어요.'
            : '카카오톡이 실행 중이지 않아요.',
      },
    };
  }

  needAccessibility();
  if (searchNames.length === 0) {
    return { ok: false, error: '받는 사람 또는 채팅방 이름(target)을 지정해 주세요.' };
  }
  if (action === 'send' && !message.trim()) {
    return { ok: false, error: '보낼 메시지(message)가 비어 있어요.' };
  }

  const prevBundleId = background ? await getFrontmostBundleId() : '';
  const restorePrevAppIfNeeded = async () => {
    if (background && prevBundleId && prevBundleId.toLowerCase() !== 'com.kakao.kakaotalkmac') {
      await activateBundleId(prevBundleId);
    }
  };

  // Ensure KakaoTalk is running
  if (wins.length === 0) {
    await execFileAsync('/usr/bin/open', ['-a', 'KakaoTalk'], { timeout: 10_000 });
    await sleep(1200);
    wins = await listAppWindows('KakaoTalk');
    if (wins.length === 0) {
      return { ok: false, error: '카카오톡 창을 열지 못했어요. 맥에서 카카오톡 로그인 상태를 확인해 주세요.' };
    }
  }

  let roomWin = wins.find((w) => !isMainKakaoWindow(w) && searchNames.some((n) => matchWindowTitle(w.title, n))) || null;
  let openedFromSearch = false;

  // If chatroom window is not already open, open it via native swann-ax KakaoTalk Chat Search
  if (!roomWin) {
    const mainWin = wins.find((w) => isMainKakaoWindow(w)) || wins[0];
    const beforeWids = new Set(wins.map((w) => w.wid));
    emitCursor({ action: '카톡 검색', tool: 'app', clicking: false, step: stepLabel || `${searchNames[0]} 방 열기` });

    let lastVisibleRows: string[] = [];
    for (const candidateName of searchNames) {
      const openRes = await runSwannAx<{ ok?: boolean; matched?: string; visibleRows?: string[] }>(
        ['kakaotalk-open', String(mainWin.pid)],
        candidateName,
        10_000
      ).catch(() => null);
      if (Array.isArray(openRes?.visibleRows) && openRes.visibleRows.length > 0) {
        lastVisibleRows = openRes.visibleRows;
      }
      await sleep(260);
      const afterWins = await listAppWindows('KakaoTalk');
      roomWin =
        afterWins.find((w) => !isMainKakaoWindow(w) && searchNames.some((n) => matchWindowTitle(w.title, n))) ||
        afterWins.find((w) => !isMainKakaoWindow(w) && !beforeWids.has(w.wid)) ||
        null;
      if (roomWin) {
        openedFromSearch = true;
        break;
      }
    }

    if (!roomWin) {
      await snapWindow(mainWin).catch(() => {});
      await restorePrevAppIfNeeded();
      const openNames = openRooms.map((w) => `"${w.title}"`).join(', ') || '없음';
      const visNote = lastVisibleRows.length > 0 ? ` 검색 목록 상단 항목: [${lastVisibleRows.map((x) => `"${x}"`).join(', ')}].` : '';
      return {
        ok: false,
        error: `카카오톡에서 '${searchNames.join(' / ')}' 채팅방을 찾지 못했어요.${visNote} 이미 열려 있는 채팅방: ${openNames}. 정확한 채팅방 이름을 확인하거나 computer_ask_phone으로 사용자에게 물어보세요.`,
      };
    }
  }

  // Action: open_room or read
  if (action === 'open_room' || action === 'read') {
    let recentTexts: string[] = [];
    if (action === 'read') {
      try {
        const rd = await runSwannAx<{ ok?: boolean; texts?: string[] }>(
          ['read-text', String(roomWin.pid), '--window', roomWin.title, '--x', String(roomWin.x), '--y', String(roomWin.y)],
          undefined,
          8_000
        );
        if (Array.isArray(rd.texts)) recentTexts = rd.texts.slice(-30);
      } catch {
        // screenshot still works
      }
    }
    await snapWindow(roomWin).catch(() => {});
    await restorePrevAppIfNeeded();
    emitCursor({ x: 0.5, y: 0.5, action: action === 'read' ? '카톡 읽기' : '카톡 방 확인', tool: 'screenshot', clicking: false, step: stepLabel || roomWin.title });
    return {
      ok: true,
      content: {
        windowTitle: roomWin.title,
        wid: roomWin.wid,
        alreadyOpen: !openedFromSearch,
        ...(action === 'read' ? { texts: recentTexts } : {}),
        message: `'${roomWin.title}' 채팅방 창(wid:${roomWin.wid})을 캡처했어요.`,
      },
    };
  }

  // Action: send (native Swift AXUIElement — skips AXTable chat bubbles, completes in ~0.45s!)
  emitCursor({ x: 0.5, y: 0.88, action: '카톡 전송', tool: 'type', clicking: true, step: stepLabel || `${roomWin.title} 전송` });
  const fillArgs = [
    'fill',
    String(roomWin.pid),
    '--window',
    roomWin.title,
    '--x',
    String(roomWin.x),
    '--y',
    String(roomWin.y),
    '--role',
    'AXTextArea',
    '--submit',
    '--fallback-bottom',
  ];
  const sendResult = await runSwannAx<{
    ok?: boolean;
    error?: string;
    foundInput?: boolean;
    typedOk?: boolean;
    clearedAfterEnter?: boolean;
    midLen?: number;
    afterLen?: number;
  }>(fillArgs, message, 10_000);

  await sleep(160);
  await snapWindow(roomWin).catch(() => {});
  await restorePrevAppIfNeeded();

  if (!sendResult.ok) {
    return {
      ok: false,
      error: sendResult.error || `'${roomWin.title}' 채팅방 전송에 실패했어요.`,
    };
  }
  if (sendResult.foundInput && !sendResult.typedOk) {
    return {
      ok: false,
      error: `'${roomWin.title}' 채팅방 입력창에 메시지가 입력되지 않았어요. 첨부된 채팅방 화면을 확인해 주세요.`,
    };
  }
  const verifiedDone = Boolean(sendResult.clearedAfterEnter);
  if (verifiedDone) {
    // Live preview already updated for iPhone; clear vision override so final `done` turn runs fast text-only (~0.8s)!
    setScreenOverride(null);
  }
  const verifyNote = verifiedDone
    ? '전송 확인 완료(입력창 비움 검증됨) [완료 검증됨 — 추가 확인·스크린샷 불필요, 즉시 done 반환]'
    : '전송 완료(채팅방 화면 캡처 첨부됨)';
  return {
    ok: true,
    content: `'${roomWin.title}' 채팅방(${openedFromSearch ? '검색으로 열음' : '이미 열려 있던 창'})에 "${message}" 메시지를 보냈어요(${verifyNote}${background && prevBundleId ? ', 이전 작업 앱으로 복원됨' : ''}).`,
  };
}

/** 0턴 사전 브리핑: Step 1 시작 전 120ms 내에 대상 앱의 실행 여부, 모든 열린 창, AppleScript/URL 스킴 기능, 최적 플레이북을 자동 분석한다(TCC 팝업 없음). */
export async function prepareMacAppContext(goal: string): Promise<{ targetApp: string | null; briefing: string }> {
  const targetApp = extractTargetAppFromGoal(goal);
  const [wins, probe] = await Promise.all([
    (targetApp ? listAppWindows(targetApp) : listAppWindows()).catch(() => [] as AppWindowInfo[]),
    targetApp ? probeAppCapabilities(targetApp).catch(() => null) : Promise.resolve(null),
  ]);

  const headerLines: string[] = ['[앱 사전 브리핑 — 0턴 자동 분석]'];
  if (targetApp) {
    headerLines.push(`· 대상 앱: ${targetApp}${wins.length > 0 ? ` (실행 중, 열린 창 ${wins.length}개)` : ' (현재 열린 창 없음 — 필요 시 computer_open_app 또는 CLI/스크립트 사용)'}`);
    if (wins.length > 0) {
      headerLines.push(`· 이미 열려 있는 창: ${formatWindowListBrief(wins)}`);
    }
  } else if (wins.length > 0) {
    const grouped = wins.slice(0, 8).map((w) => `${w.owner}:"${w.title || '(메인)'}"`).join(', ');
    headerLines.push(`· 현재 맥 열린 주요 창: ${grouped}`);
  }
  const strategy = buildUniversalMacStrategy(goal, probe);
  return {
    targetApp,
    briefing: `${headerLines.join('\n')}\n\n${strategy}`,
  };
}

/** 모든 macOS 앱의 상단 메뉴바 명령·단축키를 네이티브 AXUIElement(swann-ax)로 조회하거나 좌표 없이 즉시 실행한다. */
async function runAppMenuTool(args: Record<string, unknown>): Promise<{ ok: boolean; content?: unknown; error?: string }> {
  needAccessibility();
  const appName = optStr(args.app) || '';
  if (!appName) return { ok: false, error: '대상 앱 이름(app)을 지정해 주세요.' };
  const win = await findAppWindow(appName);
  if (!win) {
    return { ok: false, error: `'${appName}'의 실행 중인 창을 찾지 못했어요. 먼저 computer_open_app으로 앱을 열어 주세요.` };
  }
  const menuPath = Array.isArray(args.menuPath)
    ? args.menuPath.map((x) => String(x || '').trim()).filter(Boolean)
    : [];
  const itemQuery = optStr(args.item) || '';
  const isInvoke = menuPath.length > 0 || Boolean(itemQuery);
  const stepTag = optStr(args.step) || (isInvoke ? (menuPath.join(' > ') || itemQuery) : `${appName} 메뉴 조회`);

  emitCursor({ action: isInvoke ? '메뉴 실행' : '메뉴 조회', tool: 'app', clicking: isInvoke, step: stepTag });

  if (isInvoke) {
    const cliArgs = ['menu-click', String(win.pid)];
    if (menuPath.length > 0) cliArgs.push('--path', JSON.stringify(menuPath));
    else cliArgs.push('--item', itemQuery);
    const parsed = await runSwannAx<{ ok?: boolean; error?: string; executed?: string }>(cliArgs, undefined, 8_000);
    if (!parsed.ok) return { ok: false, error: parsed.error || '메뉴 실행에 실패했어요.' };
    await sleep(320);
    await snapWindow(win).catch(() => {});
    return { ok: true, content: `'${appName}' 메뉴 '${parsed.executed}'를 실행했어요.` };
  }

  const parsed = await runSwannAx<{ ok?: boolean; error?: string; app?: string; menus?: string }>(
    ['menu-list', String(win.pid)],
    undefined,
    8_000
  );
  if (!parsed.ok) return { ok: false, error: parsed.error || '메뉴 조회에 실패했어요.' };
  return { ok: true, content: `[${parsed.app || appName} 메뉴바 & 단축키]\n${parsed.menus || '(메뉴 없음)'}` };
}

/** 모든 macOS 앱에 대한 범용 시맨틱 UI 조작(swann-ax 네이티브 AXUIElement: focus_window / read_text / click_element / fill_and_submit). */
async function runAppActTool(args: Record<string, unknown>): Promise<{ ok: boolean; content?: unknown; error?: string }> {
  needAccessibility();
  const appName = optStr(args.app) || '';
  const action = String(args.action || '').trim().toLowerCase();
  if (!appName || !action) return { ok: false, error: 'app과 action을 지정해 주세요.' };

  const winTitle = optStr(args.windowTitle) || optStr(args.window);
  const labelQuery = optStr(args.label) || '';
  const roleFilter = optStr(args.role) || '';
  const text = typeof args.text === 'string' ? args.text : '';
  const submit = args.submit === true;
  const clearFirst = args.clearFirst === true;
  const isDouble = args.double === true;
  const background = args.background === true;
  const stepTag = optStr(args.step) || `${appName} ${action}`;

  const win = await findAppWindow(appName, winTitle);
  if (!win) {
    return { ok: false, error: `'${appName}'${winTitle ? `("${winTitle}")` : ''}의 실행 중인 창을 찾지 못했어요. 먼저 computer_open_app으로 열어 주세요.` };
  }

  const prevBundleId = background ? await getFrontmostBundleId() : '';
  const winFlags = ['--window', win.title, '--x', String(win.x), '--y', String(win.y)];

  if (action === 'quick_jump') {
    if (!text.trim()) return { ok: false, error: 'quick_jump에는 이동할 검색어(text)를 지정해 주세요.' };
    const keyChar = (optStr(args.shortcutKey) || 'k').toLowerCase();
    const keyMap: Record<string, number> = { k: 40, p: 35, f: 3, o: 31, t: 17, n: 45, l: 37 };
    const code = keyMap[keyChar] ?? 40;
    const confirmEnter = args.submit !== false;
    emitCursor({ x: 0.5, y: 0.25, action: '빠른 이동', tool: 'app', clicking: false, step: stepTag });
    const cliArgs = ['quick-jump', String(win.pid), ...winFlags, '--key-code', String(code), '--mods', 'command'];
    if (confirmEnter) cliArgs.push('--confirm-enter');
    if (background && prevBundleId) cliArgs.push('--restore-bundle', prevBundleId);
    await runSwannAx(cliArgs, text.trim(), 8_000);
    await sleep(220);
    await snapWindow(win).catch(() => {});
    return {
      ok: true,
      content: `'${win.owner}'에서 Cmd+${keyChar.toUpperCase()} 빠른 이동으로 "${text.trim()}"${confirmEnter ? ' 선택·이동 완료' : ' 검색 입력 완료'}(창 캡처 첨부됨).`,
    };
  }

  if (action === 'focus_window') {
    emitCursor({ x: 0.5, y: 0.5, action: '창 활성화', tool: 'app', clicking: false, step: stepTag });
    await runSwannAx(['focus-window', String(win.pid), ...winFlags], undefined, 6_000);
    await sleep(200);
    await snapWindow(win).catch(() => {});
    return { ok: true, content: `'${win.owner}'의 "${win.title || '(메인)'}" 창을 앞으로 활성화하고 캡처했어요.` };
  }

  if (action === 'read_text') {
    emitCursor({ x: 0.5, y: 0.5, action: '텍스트 읽기', tool: 'ax', clicking: false, step: stepTag });
    const res = await runSwannAx<{ ok?: boolean; error?: string; texts?: string[] }>(
      ['read-text', String(win.pid), ...winFlags],
      undefined,
      8_000
    );
    const texts = Array.isArray(res.texts) ? res.texts : [];
    await snapWindow(win).catch(() => {});
    return {
      ok: true,
      content: `[${win.owner} · "${win.title || '(메인)'}" 추출 텍스트 (${texts.length}개)]\n${texts.join('\n') || '(추출된 텍스트 없음 — 첨부된 창 스크린샷을 확인하세요)'}`,
    };
  }

  if (action === 'click_element') {
    if (!labelQuery && !roleFilter) {
      return { ok: false, error: 'click_element에는 label 또는 role을 지정해 주세요.' };
    }
    emitCursor({ x: 0.5, y: 0.5, action: isDouble ? '요소 더블클릭' : '요소 클릭', tool: 'click', clicking: true, step: stepTag });
    const cliArgs = ['click-element', String(win.pid), ...winFlags];
    if (labelQuery) cliArgs.push('--label', labelQuery);
    if (roleFilter) cliArgs.push('--role', roleFilter);
    if (isDouble) cliArgs.push('--double');
    if (background && prevBundleId) cliArgs.push('--restore-bundle', prevBundleId);
    const parsed = await runSwannAx<{ ok?: boolean; error?: string; via?: string; label?: string; role?: string }>(
      cliArgs,
      undefined,
      8_000
    );
    await sleep(240);
    await snapWindow(win).catch(() => {});
    if (!parsed.ok) return { ok: false, error: parsed.error || '요소 클릭에 실패했어요.' };
    return { ok: true, content: `'${win.owner}'의 ${parsed.role} "${parsed.label}" 요소를 클릭했어요(${parsed.via}).` };
  }

  if (action === 'fill_and_submit') {
    if (!text) return { ok: false, error: '입력할 text를 지정해 주세요.' };
    emitCursor({ x: 0.5, y: 0.8, action: submit ? '입력·전송' : '입력', tool: 'type', clicking: true, step: stepTag });
    const cliArgs = ['fill', String(win.pid), ...winFlags];
    if (labelQuery) cliArgs.push('--label', labelQuery);
    if (roleFilter) cliArgs.push('--role', roleFilter);
    if (clearFirst) cliArgs.push('--clear');
    if (submit) cliArgs.push('--submit');
    if (background && prevBundleId) cliArgs.push('--restore-bundle', prevBundleId);
    const res = await runSwannAx<{ ok?: boolean; error?: string; foundInput?: boolean; role?: string; clearedAfterEnter?: boolean }>(
      cliArgs,
      text,
      10_000
    );
    await sleep(160);
    await snapWindow(win).catch(() => {});
    if (!res.ok) return { ok: false, error: res.error || '입력에 실패했어요.' };
    const verified = Boolean(submit && res.clearedAfterEnter);
    if (verified) setScreenOverride(null);
    return {
      ok: true,
      content: `'${win.owner}'(${res.foundInput ? res.role : '현재 포커스 입력칸'})에 "${text.slice(0, 60)}" 입력${submit ? (verified ? ' 및 전송 검증 완료 [완료 검증됨 — 추가 확인 불필요, 즉시 done 반환]' : ' 후 전송(Return)') : ''}을 완료했어요(창 캡처 첨부됨).`,
    };
  }

  return { ok: false, error: `지원하지 않는 computer_app_act action이에요: ${action}` };
}

/** 특정 앱의 창 하나만 백그라운드에서 캡처한다(가려져 있어도 OK, 포커스 변경 없음). */
async function snapWindow(win: AppWindowInfo): Promise<ScreenShot> {
  if (!hasScreenRecordingPermission()) {
    notifyMacSetupNeeded();
    throw new Error('화면 기록 권한이 없어요. 시스템 설정 → 개인정보 보호 및 보안 → 화면 및 시스템 오디오 녹음에서 Swann Browser를 켜고 다시 열어 주세요.');
  }
  const full = path.join(os.tmpdir(), `swann-win-${win.wid}-${Date.now()}.jpg`);
  try {
    await execFileAsync('/usr/sbin/screencapture', ['-x', '-o', '-l', String(win.wid), '-t', 'jpg', full], { timeout: 10_000 });
    const img = nativeImage.createFromPath(full);
    if (img.isEmpty()) {
      throw new Error(`'${win.owner}' 백그라운드 창 캡처에 실패했어요(창이 최소화되어 있으면 일반 화면으로 확인해 주세요).`);
    }
    const maxW = 840;
    const small = img.getSize().width > maxW ? img.resize({ width: maxW, quality: 'good' }) : img;
    const { width, height } = small.getSize();
    const b64 = small.toJPEG(68).toString('base64');
    const shot: ScreenShot = {
      base64: b64,
      width,
      height,
      region: { x: win.x, y: win.y, width: win.width, height: win.height },
    };
    setScreenOverride(shot);
    lastScreenBase64 = b64;
    lastWindowPreview = { base64: b64, at: Date.now() };
    return shot;
  } finally {
    try { fs.unlinkSync(full); } catch { /* ignore */ }
  }
}

/** 백그라운드 앱 창 이미지 좌표를 해당 창 내 정규화(0~1) 커서로 변환한다. */
function toWindowNormalized(pt: { x: number; y: number }, region: ScreenRegion): { x: number; y: number } {
  return {
    x: Math.min(1, Math.max(0, (pt.x - region.x) / Math.max(1, region.width))),
    y: Math.min(1, Math.max(0, (pt.y - region.y) / Math.max(1, region.height))),
  };
}

function cgModifierMask(mods: unknown): number {
  const arr = Array.isArray(mods) ? mods.map((m) => String(m).toLowerCase()) : [];
  let mask = 0;
  if (arr.includes('shift')) mask |= 1 << 17;
  if (arr.includes('control')) mask |= 1 << 18;
  if (arr.includes('option')) mask |= 1 << 19;
  if (arr.includes('command')) mask |= 1 << 20;
  return mask;
}

export type MacMessageItem = {
  sender: string;
  body: string;
  time: string;
  timestampMs?: number;
  direction: 'received' | 'sent' | 'unknown';
  pinned?: boolean;
};

export type MacMessagesReadResult = {
  ok: boolean;
  source: 'chat_db' | 'ui_sidebar' | 'none';
  messages: MacMessageItem[];
  otpCodes: Array<{ code: string; sender: string; time: string; snippet: string }>;
  openWindowTitle?: string;
  needsFullDiskAccessHint?: boolean;
  error?: string;
};

const OTP_KEYWORD_RE = /(?:인증|확인\s*코드|보안\s*코드|일회용|승인\s*번호|본인\s*확인|결제\s*코드|otp|code|verification|passcode|pin\b)/i;

function extractOtpCandidates(items: MacMessageItem[]): Array<{ code: string; sender: string; time: string; snippet: string }> {
  const out: Array<{ code: string; sender: string; time: string; snippet: string }> = [];
  const seen = new Set<string>();
  for (const m of items) {
    if (m.direction === 'sent') continue;
    if (!OTP_KEYWORD_RE.test(m.body)) continue;
    // Prefer 4~8 digit codes that are not phone numbers or dates/amounts (원)
    const matches = m.body.matchAll(/(?<![\d-])(\d{4,8})(?![\d-]|원|년|월|일)/g);
    for (const hit of matches) {
      const code = hit[1];
      if (/^(?:19|20)\d{2}$/.test(code)) continue;
      const key = `${m.sender}:${code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ code, sender: m.sender, time: m.time, snippet: m.body.slice(0, 90) });
      break;
    }
    if (out.length >= 3) break;
  }
  return out;
}

/** 목표 문자열이 '최근 문자 / 인증번호 확인' 단독 조회 요청인지 판별한다(전송·답장 요청 제외). */
export function isMessagesRecentLookupGoal(rawGoal: string): boolean {
  const cleaned = rawGoal
    .replace(/\[실행 모드:[^\]]*\]/g, '')
    .replace(/\[맥 컨트롤[^\]]*\]/g, '')
    .trim();
  if (!cleaned) return false;
  // Extract first meaningful user line (skip KANT control boilerplate instructions)
  const firstLine = cleaned.split(/\r?\n/).find((l) => l.trim() && !/^(?:대상 앱:|규칙:|1\)|2\)|3\))/.test(l.trim())) || cleaned;
  const hasMessagesApp = /(?:메시지|문자|imessage|아이메시지|\bmessages\b|sms)/i.test(cleaned);
  if (!hasMessagesApp) return false;
  if (/(?:보내|전송|답장|삭제|지워|지우|작성해|써\s*줘|send\b|reply\b)/i.test(firstLine)) return false;
  return /(?:방금\s*온|최근|최신|인증\s*번호|otp|문자.*(?:확인|읽|알려|보여)|메시지.*(?:확인|읽|알려|보여))/i.test(firstLine);
}

/** ~/Library/Messages/chat.db(실시간 WAL 포함)에서 시간순 최신 메시지를 직접 읽는다(TCC 팝업 없음; 권한 없으면 조용히 null 반환). */
async function readMessagesFromChatDb(limit: number, target?: string): Promise<MacMessagesReadResult | null> {
  const dbPath = path.join(os.homedir(), 'Library', 'Messages', 'chat.db');
  if (!fs.existsSync(dbPath)) return null;
  const py = [
    'import sqlite3, json, sys, os, datetime, re',
    'db, lim, target = sys.argv[1], int(sys.argv[2]), (sys.argv[3] or "").strip().lower()',
    'def decode_attr(blob):',
    '    if not blob: return ""',
    '    idx = blob.find(b"NSString")',
    '    if idx == -1: return ""',
    '    rest = blob[idx + 8:]',
    '    plus = rest.find(b"+")',
    '    if plus == -1: return ""',
    '    rest = rest[plus + 1:]',
    '    if not rest: return ""',
    '    ln, start = rest[0], 1',
    '    if ln == 0x81 and len(rest) >= 3: ln = int.from_bytes(rest[1:3], "little"); start = 3',
    '    elif ln == 0x82 and len(rest) >= 4: ln = int.from_bytes(rest[1:4], "little"); start = 4',
    '    elif ln == 0x83 and len(rest) >= 5: ln = int.from_bytes(rest[1:5], "little"); start = 5',
    '    return rest[start:start + ln].decode("utf-8", errors="replace")',
    'try:',
    '    conn = sqlite3.connect(db, timeout=4)',
    '    conn.execute("PRAGMA query_only = ON")',
    'except Exception as e1:',
    '    try:',
    '        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=4)',
    '    except Exception as e2:',
    '        print(json.dumps({"ok": False, "perm": "permitted" in str(e1).lower() or "permitted" in str(e2).lower() or "unable to open" in str(e1).lower(), "error": str(e1)}))',
    '        sys.exit(0)',
    'q = """SELECT m.ROWID, m.date, m.is_from_me, m.text, m.attributedBody, COALESCE(m.associated_message_type, 0),',
    '       COALESCE(NULLIF(c.display_name, ""), NULLIF(h.id, ""), NULLIF(c.chat_identifier, ""), "알 수 없음") AS sender',
    'FROM message m',
    'LEFT JOIN handle h ON m.handle_id = h.ROWID',
    'LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID',
    'LEFT JOIN chat c ON c.ROWID = cmj.chat_id',
    'WHERE COALESCE(m.associated_message_type, 0) = 0',
    'ORDER BY m.date DESC LIMIT 120;"""',
    'apple_epoch = datetime.datetime(2001, 1, 1, tzinfo=datetime.timezone.utc)',
    'now_local = datetime.datetime.now().astimezone()',
    'out = []',
    'seen_rowids = set()',
    'for rowid, raw_date, is_me, text, attr, assoc, sender in conn.execute(q):',
    '    if rowid in seen_rowids: continue',
    '    seen_rowids.add(rowid)',
    '    body = (text or "").strip() or decode_attr(attr).strip()',
    '    body = body.replace("\\ufffc", "").strip()',
    '    body = re.sub(r"\\s+", " ", body)',
    '    if not body: continue',
    '    if target and (target not in sender.lower() and target not in body.lower()): continue',
    '    ts = raw_date / 1e9 if raw_date > 1e12 else raw_date',
    '    dt = (apple_epoch + datetime.timedelta(seconds=ts)).astimezone()',
    '    if dt.date() == now_local.date(): time_str = "오늘 " + dt.strftime("%H:%M")',
    '    elif (now_local.date() - dt.date()).days == 1: time_str = "어제 " + dt.strftime("%H:%M")',
    '    else: time_str = dt.strftime("%m-%d %H:%M")',
    '    out.append({"sender": sender, "body": body[:240], "time": time_str, "timestampMs": int(dt.timestamp() * 1000), "direction": "sent" if is_me else "received"})',
    '    if len(out) >= lim: break',
    'conn.close()',
    'print(json.dumps({"ok": True, "messages": out}, ensure_ascii=False))',
  ].join('\n');
  try {
    const { stdout } = await execFileAsync('/usr/bin/python3', ['-c', py, dbPath, String(limit), target || ''], {
      timeout: 5_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const parsed = JSON.parse(stdout.trim() || '{}') as { ok?: boolean; perm?: boolean; messages?: MacMessageItem[]; error?: string };
    if (parsed.ok && Array.isArray(parsed.messages)) {
      return {
        ok: true,
        source: 'chat_db',
        messages: parsed.messages,
        otpCodes: extractOtpCandidates(parsed.messages),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** Messages UI 왼쪽 사이드바의 최근 대화 목록을 읽어(현재 열려있는 예전 대화창 제외) 시간순으로 반환한다. */
async function readMessagesFromUiSidebar(limit: number, target?: string): Promise<MacMessagesReadResult> {
  let wins = await listAppWindows('Messages');
  if (wins.length === 0) {
    try {
      await execFileAsync('/usr/bin/open', ['-g', '-a', 'Messages'], { timeout: 6_000 });
      await sleep(700);
      wins = await listAppWindows('Messages');
    } catch {
      // ignore
    }
  }
  const win = wins[0];
  if (!win) {
    return {
      ok: false,
      source: 'none',
      messages: [],
      otpCodes: [],
      needsFullDiskAccessHint: true,
      error: '메시지(Messages) 앱 창을 찾지 못했어요.',
    };
  }
  type SidebarRow = { x: number; y: number; pinned?: boolean; text: string; lines?: string[] };
  type SidebarResp = { ok: boolean; windowTitle?: string; sidebarItems?: SidebarRow[]; openChatTexts?: string[]; error?: string };
  let resp: SidebarResp;
  try {
    resp = await runSwannAx<SidebarResp>(['messages-sidebar', String(win.pid)], undefined, 8_000);
  } catch (err) {
    return {
      ok: false,
      source: 'none',
      messages: [],
      otpCodes: [],
      needsFullDiskAccessHint: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const rows = Array.isArray(resp.sidebarItems) ? resp.sidebarItems : [];
  // Prefer non-pinned chronological conversation rows at the top of the sidebar!
  const unpinned = rows.filter((r) => !r.pinned);
  const ordered = unpinned.length > 0 ? unpinned : rows;
  const targetLow = (target || '').trim().toLowerCase();
  const parsed: MacMessageItem[] = [];
  for (const r of ordered) {
    const lines = Array.isArray(r.lines) && r.lines.length > 0 ? r.lines : [r.text];
    const joined = lines.join(' · ').trim();
    if (!joined) continue;
    if (targetLow && !joined.toLowerCase().includes(targetLow)) continue;
    // Try to split sender / time / preview from Catalyst AX lines or description
    const timeMatch = joined.match(/(방금|\d+분\s*전|오전\s*\d{1,2}:\d{2}|오후\s*\d{1,2}:\d{2}|어제|(?:월|화|수|목|금|토|일)요일|\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.?)/);
    const time = timeMatch ? timeMatch[1] : '';
    const sender = lines[0]?.trim() || '대화';
    const bodyParts = lines.slice(1).filter((s) => s.trim() && s.trim() !== time);
    const body = (bodyParts.length > 0 ? bodyParts.join(' ') : joined).slice(0, 220);
    parsed.push({
      sender: sender.slice(0, 50),
      body,
      time,
      direction: 'unknown',
      pinned: Boolean(r.pinned),
    });
    if (parsed.length >= limit) break;
  }
  return {
    ok: parsed.length > 0,
    source: 'ui_sidebar',
    messages: parsed,
    otpCodes: extractOtpCandidates(parsed),
    openWindowTitle: resp.windowTitle || win.title || undefined,
    needsFullDiskAccessHint: true,
    ...(parsed.length === 0 ? { error: '메시지 사이드바에서 최근 대화 목록을 읽지 못했어요.' } : {}),
  };
}

/** 맥 메시지(Messages)에서 시간순 최신 문자와 인증번호를 읽는다(chat.db 실시간 WAL 1순위 → Messages 사이드바 2순위). */
export async function readRecentMacMessages(opts: { limit?: number; target?: string } = {}): Promise<MacMessagesReadResult> {
  const limit = Math.min(30, Math.max(1, Number(opts.limit) || 12));
  const target = opts.target?.trim() || undefined;
  const dbRes = await readMessagesFromChatDb(limit, target);
  if (dbRes && dbRes.ok) return dbRes;
  return await readMessagesFromUiSidebar(limit, target);
}

export function formatRecentMessagesReport(res: MacMessagesReadResult): string {
  if (!res.ok || res.messages.length === 0) {
    return res.error || '메시지(Messages)에서 최근 문자를 찾지 못했어요.';
  }
  const lines: string[] = [];
  if (res.otpCodes.length > 0) {
    const top = res.otpCodes[0];
    lines.push(`최근 수신된 인증번호: **${top.code}** (${top.sender}${top.time ? ` · ${top.time}` : ''})`);
  } else {
    lines.push('최근 문자에서 인증번호(OTP)로 보이는 문자는 없어요.');
  }
  lines.push('');
  lines.push(res.source === 'chat_db' ? '[최신 문자 (시간순)]' : '[메시지 최근 목록 (사이드바 기준)]');
  for (const m of res.messages.slice(0, 10)) {
    const dirTag = m.direction === 'sent' ? '보냄' : m.direction === 'received' ? '받음' : '';
    const meta = [m.time, dirTag].filter(Boolean).join(' · ');
    lines.push(`- ${m.sender}${meta ? ` (${meta})` : ''}: ${m.body}`);
  }
  if (res.needsFullDiskAccessHint && res.source !== 'chat_db') {
    lines.push('');
    lines.push('※ 맥 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근 권한에 Swann Browser를 허용하면 앱 화면을 열지 않고도 모든 문자의 정확한 전체 내용·시간을 즉시 읽을 수 있어요.');
  }
  return lines.join('\n');
}

async function runMessagesTool(args: Record<string, unknown>): Promise<{ ok: boolean; content?: unknown; error?: string }> {
  const action = String(args.action || 'recent').trim().toLowerCase();
  const target = optStr(args.target);
  const message = optStr(args.message);
  const limit = Math.min(30, Math.max(1, Number(args.limit) || 12));

  if (action === 'recent' || action === 'read') {
    emitCursor({ action: '최근 문자 확인', tool: 'app', clicking: false, step: optStr(args.step) || (target ? `${target} 문자 읽기` : '최신 문자 조회') });
    const res = await readRecentMacMessages({ limit, target: action === 'read' ? target : undefined });
    if (!res.ok) return { ok: false, error: res.error || '최근 문자를 읽지 못했어요.' };
    return {
      ok: true,
      content: {
        source: res.source,
        otpCodes: res.otpCodes,
        count: res.messages.length,
        messages: res.messages,
        report: formatRecentMessagesReport(res),
      },
    };
  }

  if (action === 'send') {
    if (!target || !message) {
      return { ok: false, error: '문자를 보낼 대상(target)과 내용(message)을 모두 지정해 주세요.' };
    }
    emitCursor({ action: '문자 전송', tool: 'type', clicking: false, step: optStr(args.step) || `${target} 문자 전송` });
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const script = `tell application "Messages"
  set targetService to 1st account whose service type = iMessage
  set targetBuddy to participant "${esc(target)}" of targetService
  send "${esc(message)}" to targetBuddy
end tell`;
    try {
      await execFileAsync('/usr/bin/osascript', ['-e', script], { timeout: 15_000 });
      return { ok: true, content: `[완료 검증됨] Messages로 '${target}'에게 문자를 보냈어요: "${message.slice(0, 80)}"` };
    } catch (err) {
      return { ok: false, error: `Messages 전송 실패: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  return { ok: false, error: `지원하지 않는 action이에요: ${action} (recent, read, send 중 선택)` };
}

export async function callComputerTool(
  name: string,
  args: Record<string, unknown>
): Promise<{ ok: boolean; content?: unknown; error?: string }> {
  if (name === 'computer_ask_phone') {
    const ctx = jobContext.getStore();
    if (!ctx) return { ok: false, error: '스완에서 맡긴 일이 아니라서 폰에 물어볼 곳이 없어요.' };
    try {
      const value = await ctx.ask({
        title: String(args.title ?? '').trim() || '인증이 필요해요',
        prompt: typeof args.prompt === 'string' ? args.prompt : undefined,
        placeholder: typeof args.placeholder === 'string' ? args.placeholder : undefined,
        secret: args.secret === true,
        login: args.login === true,
        options: Array.isArray(args.options) ? args.options.map((x) => String(x ?? '').trim()).filter(Boolean) : undefined,
        ttlSeconds: typeof args.ttl_seconds === 'number' ? args.ttl_seconds : undefined,
      });
      return { ok: true, content: value || '(사용자가 확인을 눌렀어요)' };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  if (!isComputerMode()) return { ok: false, error: '컴퓨터 제어 모드가 꺼져 있어요. 맥의 Swann 메뉴에서 켜야 해요.' };
  fs.appendFileSync(logFile(), `${new Date().toISOString()} ${name} ${JSON.stringify(args).slice(0, 500)}\n`);
  try {
    const p = typeof args.path === 'string' ? expand(args.path) : '';
    switch (name) {
      case 'computer_list':
        assertSafeUserPath(p);
        return {
          ok: true,
          content: fs.readdirSync(p, { withFileTypes: true }).filter((d) => !d.name.startsWith('.')).slice(0, 300).map((d) => {
            const st = fs.statSync(path.join(p, d.name));
            return { name: d.name + (d.isDirectory() ? '/' : ''), size: st.size, modified: st.mtime.toISOString().slice(0, 10) };
          }),
        };
      case 'computer_find': {
        const dir = args.dir ? expand(String(args.dir)) : os.homedir();
        if (args.dir) assertSafeUserPath(dir);
        const { stdout } = await execFileAsync('/usr/bin/mdfind', ['-onlyin', dir, '-name', String(args.name)], { timeout: 15_000 });
        return { ok: true, content: stdout.split('\n').filter((line) => line && !SENSITIVE_PATH_RE.test(line.replace(/\\/g, '/'))).slice(0, 30) };
      }
      case 'computer_read': {
        assertSafeUserPath(p);
        const st = fs.statSync(p);
        if (st.size > 200_000) return { ok: false, error: '파일이 200KB보다 커요. computer_send_file로 폰에 보내거나 셸로 일부만 읽어 주세요.' };
        return { ok: true, content: fs.readFileSync(p, 'utf8') };
      }
      case 'computer_send_file': {
        const ctx = jobContext.getStore();
        const rawList = Array.isArray(args.paths) ? args.paths.map((x) => expand(String(x))) : p ? [p] : [];
        if (!rawList.length) return { ok: false, error: '전송할 파일 경로(path 또는 paths)를 지정해 주세요.' };
        for (const f of rawList) assertSafeUserPath(f);
        emitCursor({ action: '파일 전송', tool: 'send', clicking: false, step: optStr(args.step) || path.basename(rawList[0]) });
        if (ctx) {
          const msgs: string[] = [];
          for (const f of rawList) msgs.push(await ctx.upload(f));
          return { ok: true, content: msgs.join('\n') };
        }
        return { ok: true, content: await sendToPhone(rawList) };
      }
      case 'computer_write':
        assertSafeUserPath(p);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, String(args.content ?? ''), 'utf8');
        return { ok: true, content: `${p} 저장함` };
      case 'computer_shell': {
        const ctx = jobContext.getStore();
        emitCursor({ action: '셸 실행', tool: 'shell', clicking: false, step: optStr(args.step) });
        const { stdout, stderr } = await execFileAsync('/bin/zsh', ['-lc', String(args.command)], {
          cwd: args.cwd ? expand(String(args.cwd)) : ctx?.jobDir || os.homedir(),
          env: {
            ...process.env,
            PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
            ...(ctx?.jobDir ? { SWANN_JOB_DIR: ctx.jobDir } : {}),
          },
          timeout: 60_000,
          maxBuffer: 4 * 1024 * 1024,
        });
        return { ok: true, content: cap(stdout + (stderr ? `\n[stderr]\n${stderr}` : '')) };
      }
      case 'computer_screenshot': {
        const shot = await snap();
        emitCursor({ action: '화면 확인', tool: 'screenshot', clicking: false, step: optStr(args.step) });
        return { ok: true, content: `화면을 캡처했어요(이미지 ${shot.width}x${shot.height}, 다음 단계에 첨부됨).` };
      }
      case 'computer_crop_screenshot': {
        const cur = getScreenOverride() || (await snap());
        const topLeft = toPoint(Number(args.x), Number(args.y), cur);
        const botRight = toPoint(Number(args.x) + Number(args.width), Number(args.y) + Number(args.height), cur);
        const region: ScreenRegion = {
          x: Math.min(topLeft.x, botRight.x),
          y: Math.min(topLeft.y, botRight.y),
          width: Math.abs(botRight.x - topLeft.x),
          height: Math.abs(botRight.y - topLeft.y),
        };
        const centerNorm = toNormalized({ x: region.x + region.width / 2, y: region.y + region.height / 2 });
        emitCursor({ x: centerNorm.x, y: centerNorm.y, action: '확대 확인', tool: 'crop', clicking: false, step: optStr(args.step) || '영역 확대' });
        const shot = await snap(region);
        return {
          ok: true,
          content: `영역을 고해상도로 확대 캡처했어요(이미지 ${shot.width}x${shot.height}, 다음 단계에 첨부됨). 이후 computer_click/drag 좌표는 이 확대 이미지 기준입니다.`,
        };
      }
      case 'computer_list_apps': {
        void captureDesktopPreviewBase64();
        const running = await getRunningAppsInfo();
        const installed = listInstalledApps();
        return { ok: true, content: { ...running, installedCount: installed.length, installed } };
      }
      case 'computer_running_apps': {
        void captureDesktopPreviewBase64();
        return { ok: true, content: await getRunningAppsInfo() };
      }
      case 'computer_app_windows': {
        const appName = optStr(args.app);
        const wins = await listAppWindows(appName);
        emitCursor({ action: '창 목록 확인', tool: 'app', clicking: false, step: optStr(args.step) || appName || '열린 창' });
        return {
          ok: true,
          content: {
            app: appName || '(전체)',
            count: wins.length,
            windows: wins.map((w) => ({
              owner: w.owner,
              title: w.title || '(제목 없음)',
              wid: w.wid,
              onScreen: w.onScreen,
              x: w.x,
              y: w.y,
              width: w.width,
              height: w.height,
            })),
          },
        };
      }
      case 'computer_app_menu': {
        return await runAppMenuTool(args);
      }
      case 'computer_app_act': {
        return await runAppActTool(args);
      }
      case 'computer_kakaotalk': {
        return await runKakaoTalkTool(args);
      }
      case 'computer_messages': {
        return await runMessagesTool(args);
      }
      case 'computer_antigravity_threads': {
        const info = await listAntigravityThreads(Number(args.limit) || 8);
        return { ok: true, content: { ...info, report: formatAntigravityThreadsReport(info) } };
      }
      case 'computer_antigravity_run': {
        const prompt = String(args.prompt || '').trim();
        const folder = optStr(args.folder);
        const conversationId = optStr(args.conversationId);
        emitCursor({ action: '백그라운드 실행', tool: 'script', clicking: false, step: 'Antigravity 헤드리스' });
        const res = await runAntigravityHeadless({ prompt, folder, conversationId });
        return res.ok ? { ok: true, content: res.output } : { ok: false, error: res.output };
      }
      case 'computer_bg_screenshot': {
        const appName = String(args.app || '').trim();
        const winTitle = optStr(args.windowTitle) || optStr(args.window);
        if (!appName) return { ok: false, error: '캡처할 앱 이름을 지정해 주세요.' };
        const allWins = await listAppWindows(appName);
        const win = await findAppWindow(appName, winTitle);
        if (!win) {
          return { ok: false, error: `'${appName}'의 열린 창을 찾지 못했어요. computer_open_app(name: "${appName}", background: true)로 먼저 열어 주세요.` };
        }
        const shot = await snapWindow(win);
        emitCursor({ x: 0.5, y: 0.5, action: '백그라운드 확인', tool: 'screenshot', clicking: false, step: optStr(args.step) || win.title || win.owner });
        const multiNote = allWins.length > 1
          ? ` | 이 앱의 전체 열린 창(${allWins.length}개): ${formatWindowListBrief(allWins)} — 다른 창을 보려면 windowTitle 인자에 창 제목을 지정하세요.`
          : '';
        return {
          ok: true,
          content: `'${win.owner}'의 "${win.title || '(메인)'}" 창(wid:${win.wid}, PID ${win.pid})을 백그라운드에서 캡처했어요(이미지 ${shot.width}x${shot.height}, 포커스 변경 없음).${multiNote}`,
        };
      }
      case 'computer_bg_click': {
        needAccessibility();
        const appName = String(args.app || '').trim();
        const winTitle = optStr(args.windowTitle) || optStr(args.window);
        if (!appName) return { ok: false, error: '대상 앱 이름을 지정해 주세요.' };
        const win = await findAppWindow(appName, winTitle);
        if (!win) return { ok: false, error: `'${appName}'의 실행 중인 창을 찾지 못했어요.` };
        const titleFilter = optStr(args.title) || '';
        const roleFilter = optStr(args.role) || '';
        const actionLabel = optStr(args.action) || '백그라운드 클릭';
        const stepTag = optStr(args.step) || win.title || win.owner;

        if (titleFilter) {
          const beforeWins = await listAppWindows(appName);
          const curBefore = getScreenOverride() || (await snapWindow(win).catch(() => null));
          const beforeB64 = curBefore?.base64 || '';
          const prevBundle = await getFrontmostBundleId();
          try {
            const cliArgs = ['click-element', String(win.pid), '--window', win.title, '--x', String(win.x), '--y', String(win.y), '--label', titleFilter];
            if (roleFilter) cliArgs.push('--role', roleFilter);
            if (args.double) cliArgs.push('--double');
            if (prevBundle) cliArgs.push('--restore-bundle', prevBundle);
            const hit = await runSwannAx<{ ok?: boolean; via?: string; x?: number; y?: number; label?: string }>(cliArgs, undefined, 8_000);
            if (hit.ok) {
              const norm = typeof hit.x === 'number' && typeof hit.y === 'number'
                ? toWindowNormalized({ x: hit.x, y: hit.y }, { x: win.x, y: win.y, width: win.width, height: win.height })
                : { x: 0.5, y: 0.5 };
              emitCursor({ x: norm.x, y: norm.y, action: actionLabel, tool: 'click', clicking: true, step: stepTag });
              await sleep(380);
              const afterWins = await listAppWindows(appName);
              const newWinOpened = afterWins.length > beforeWins.length;
              const afterShot = args._noSnap !== true ? await snapWindow(win).catch(() => null) : null;
              if (!newWinOpened && beforeB64 && afterShot && afterShot.base64 === beforeB64) {
                return {
                  ok: false,
                  error: `'${win.owner}'의 '${hit.label || titleFilter}' 요소에 ${hit.via}를 보냈지만 화면 변화가 없어요. 같은 백그라운드 클릭을 반복하지 말고, 카카오톡이면 computer_kakaotalk 도구를, 일반 앱이면 computer_app_act 또는 전면 클릭으로 처리하세요.`,
                };
              }
              return { ok: true, content: `'${win.owner}'의 '${hit.label || titleFilter}' 요소를 백그라운드(${hit.via})로 클릭했어요${newWinOpened ? `(새 창 열림: ${formatWindowListBrief(afterWins)})` : '(마우스/포커스 간섭 없음)'}.` };
            }
          } catch {
            // Fall through to PID-targeted coordinate click if x, y provided
          }
        }

        if (typeof args.x === 'number' && typeof args.y === 'number') {
          const cur = getScreenOverride() || (await snapWindow(win));
          const beforeB64 = cur.base64;
          const pt = toPoint(Number(args.x), Number(args.y), cur);
          const norm = toWindowNormalized(pt, cur.region);
          const isRight = Boolean(args.right);
          const downT = isRight ? '$.kCGEventRightMouseDown' : '$.kCGEventLeftMouseDown';
          const upT = isRight ? '$.kCGEventRightMouseUp' : '$.kCGEventLeftMouseUp';
          const btn = isRight ? '1' : '0';
          emitCursor({ x: norm.x, y: norm.y, action: actionLabel, tool: 'click', clicking: true, step: stepTag });
          const js = `ObjC.import('CoreGraphics');
            const p = { x: ${pt.x}, y: ${pt.y} };
            const post = (t, n) => {
              const e = $.CGEventCreateMouseEvent(null, t, p, ${btn});
              $.CGEventSetIntegerValueField(e, $.kCGMouseEventClickState, n);
              $.CGEventPostToPid(${win.pid}, e);
            };
            for (let n = 1; n <= ${args.double ? 2 : 1}; n++) { post(${downT}, n); delay(0.03); post(${upT}, n); }`;
          await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { timeout: 10_000 });
          await sleep(550);
          const afterShot = args._noSnap !== true ? await snapWindow(win).catch(() => null) : null;
          if (afterShot && afterShot.base64 === beforeB64) {
            return {
              ok: false,
              error: `'${win.owner}' 창이 백그라운드 클릭(CGEventPostToPid)에 반응하지 않았어요(화면 변화 없음). 같은 백그라운드 클릭을 반복하지 마세요! 카카오톡이면 computer_kakaotalk 도구를 사용하고, 일반 macOS 앱이면 computer_open_app(name: "${win.owner}", background: false) 후 computer_click으로 처리하세요.`,
            };
          }
          return { ok: true, content: `'${win.owner}'(PID ${win.pid})의 (${args.x}, ${args.y})에 백그라운드 가상 커서 클릭을 전달했어요(물리 마우스 이동 없음).` };
        }
        return { ok: false, error: `'${titleFilter}' 요소를 찾지 못했고 좌표(x, y)도 지정되지 않았어요.` };
      }
      case 'computer_bg_type': {
        needAccessibility();
        const appName = String(args.app || '').trim();
        const winTitle = optStr(args.windowTitle) || optStr(args.window);
        const text = String(args.text ?? '');
        if (!appName || !text) return { ok: false, error: '앱 이름과 입력할 텍스트가 필요해요.' };
        const win = await findAppWindow(appName, winTitle);
        if (!win) return { ok: false, error: `'${appName}'의 실행 중인 창을 찾지 못했어요.` };
        emitCursor({ action: '백그라운드 입력', tool: 'type', clicking: false, step: optStr(args.step) || win.title || win.owner });
        const js = `ObjC.import('CoreGraphics');
          const text = ${JSON.stringify(text)};
          const pid = ${win.pid};
          for (let i = 0; i < text.length; i++) {
            const ch = text.charCodeAt(i);
            const down = $.CGEventCreateKeyboardEvent(null, 0, true);
            const up = $.CGEventCreateKeyboardEvent(null, 0, false);
            $.CGEventKeyboardSetUnicodeString(down, 1, [ch]);
            $.CGEventKeyboardSetUnicodeString(up, 1, [ch]);
            $.CGEventPostToPid(pid, down);
            $.CGEventPostToPid(pid, up);
          }
          if (${args.submit ? 'true' : 'false'}) {
            delay(0.08);
            $.CGEventPostToPid(pid, $.CGEventCreateKeyboardEvent(null, 36, true));
            $.CGEventPostToPid(pid, $.CGEventCreateKeyboardEvent(null, 36, false));
          }`;
        await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { timeout: 12_000 });
        await sleep(450);
        if (args._noSnap !== true) await snapWindow(win).catch(() => {});
        return { ok: true, content: `'${win.owner}'의 "${win.title || '(메인)'}" 창(PID ${win.pid})에 백그라운드로 입력했어요(클립보드·포커스 간섭 없음).` };
      }
      case 'computer_bg_key': {
        needAccessibility();
        const appName = String(args.app || '').trim();
        const winTitle = optStr(args.windowTitle) || optStr(args.window);
        const key = String(args.key || '').toLowerCase();
        if (!appName || !key) return { ok: false, error: '앱 이름과 키가 필요해요.' };
        const win = await findAppWindow(appName, winTitle);
        if (!win) return { ok: false, error: `'${appName}'의 실행 중인 창을 찾지 못했어요.` };
        const mods = (Array.isArray(args.modifiers) ? args.modifiers : []).map((m) => String(m).toLowerCase()).filter((m) => MODS.has(m));
        const flagMask = cgModifierMask(mods);
        const charKeyCodes: Record<string, number> = {
          a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15,
          y: 16, t: 17, o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
        };
        const code = KEY_CODES[key] ?? charKeyCodes[key];
        if (code === undefined) return { ok: false, error: `백그라운드 키 매핑이 없는 키예요: ${key}` };
        emitCursor({ action: '백그라운드 단축키', tool: 'key', clicking: false, step: optStr(args.step) || [...mods, key].join('+') });
        const js = `ObjC.import('CoreGraphics');
          const down = $.CGEventCreateKeyboardEvent(null, ${code}, true);
          const up = $.CGEventCreateKeyboardEvent(null, ${code}, false);
          if (${flagMask}) { $.CGEventSetFlags(down, ${flagMask}); $.CGEventSetFlags(up, ${flagMask}); }
          $.CGEventPostToPid(${win.pid}, down);
          delay(0.03);
          $.CGEventPostToPid(${win.pid}, up);`;
        await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js], { timeout: 10_000 });
        await sleep(450);
        if (args._noSnap !== true) await snapWindow(win).catch(() => {});
        return { ok: true, content: `'${win.owner}'의 "${win.title || '(메인)'}" 창(PID ${win.pid})에 백그라운드 키(${[...mods, key].join('+')})를 보냈어요.` };
      }
      case 'computer_open_app': {
        const appName = String(args.name || '').trim();
        if (!appName || appName.startsWith('-')) {
          return { ok: false, error: '유효하지 않은 앱 이름이에요.' };
        }
        const targets: string[] = [];
        if (typeof args.filePath === 'string' && args.filePath.trim()) {
          const resolved = expand(args.filePath.trim());
          assertSafeUserPath(resolved);
          targets.push(resolved);
        }
        if (typeof args.url === 'string' && args.url.trim()) {
          const rawUrl = args.url.trim();
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(rawUrl);
          } catch {
            return { ok: false, error: '유효하지 않은 URL 형식이에요.' };
          }
          if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            return { ok: false, error: 'http:// 또는 https:// URL만 열 수 있어요.' };
          }
          targets.push(parsedUrl.toString());
        }
        const inBackground = args.background === true;
        if (!inBackground) lastWindowPreview = null;
        emitCursor({ action: inBackground ? '백그라운드 열기' : '앱 열기', tool: 'app', clicking: false, step: optStr(args.step) || appName });
        const alreadyWins = await listAppWindows(appName).catch(() => [] as AppWindowInfo[]);
        const baseFlags = inBackground ? ['-g', '-a', appName] : ['-a', appName];
        const openArgs = targets.length > 0 ? [...baseFlags, '--', ...targets] : baseFlags;
        await execFileAsync('/usr/bin/open', openArgs, { timeout: 15_000 });
        await sleep(alreadyWins.length > 0 && targets.length === 0 ? 180 : 650);
        const appWins = await listAppWindows(appName).catch(() => [] as AppWindowInfo[]);
        const winSummary = appWins.length > 0 ? ` 열린 창(${appWins.length}개): ${formatWindowListBrief(appWins)}` : '';
        if (args._noSnap !== true) {
          if (inBackground) {
            const win = appWins[0] || (await findAppWindow(appName).catch(() => null));
            if (win) {
              await snapWindow(win).catch(() => {});
              return { ok: true, content: `${appName} 을(를) 백그라운드에서 열고 해당 창만 캡처했어요(현재 작업 화면 방해 없음).${winSummary}` };
            }
          }
          await snap();
        }
        return { ok: true, content: `${appName} 을(를) 열었어요. 화면이 다음 단계에 첨부돼요.${winSummary}` };
      }
      case 'computer_ax_tree': {
        needAccessibility();
        const curOverride = getScreenOverride() || (await snap());
        const targetApp = optStr(args.app);
        const winTitleFilter = optStr(args.windowTitle) || optStr(args.window) || '';
        const maxDepth = Math.min(8, Math.max(1, Number(args.maxDepth) || 6));
        const maxItems = Math.min(250, Math.max(10, Number(args.maxItems) || 120));
        const filter = optStr(args.filter) || '';
        let targetPid = 0;
        if (targetApp) {
          const w = await findAppWindow(targetApp, winTitleFilter || undefined);
          targetPid = w?.pid || 0;
        } else {
          const fm = await runSwannAx<{ pid?: number }>(['frontmost'], undefined, 3_000).catch(() => ({ pid: 0 }));
          targetPid = Number(fm.pid || 0);
        }
        if (!targetPid) return { ok: false, error: '대상 앱 프로세스를 찾지 못했습니다.' };
        const cliArgs = ['ax-tree', String(targetPid), '--depth', String(maxDepth), '--max', String(maxItems)];
        if (winTitleFilter) cliArgs.push('--window', winTitleFilter);
        if (filter) cliArgs.push('--filter', filter);
        const parsed = await runSwannAx<{
          ok?: boolean;
          error?: string;
          app?: string;
          windows?: Array<{ index: number; title: string; x: number; y: number; w: number; h: number }>;
          items?: Array<{ win?: string; role: string; label: string; value?: string; ptX: number; ptY: number; w: number; h: number }>;
        }>(cliArgs, undefined, 8_000);
        if (!parsed.ok || parsed.error) return { ok: false, error: parsed.error || 'UI 트리를 읽지 못했습니다.' };
        const r = curOverride.region;
        const mapped = (parsed.items || []).map((it) => {
          const imgX = Math.round(((it.ptX - r.x) * curOverride.width) / r.width);
          const imgY = Math.round(((it.ptY - r.y) * curOverride.height) / r.height);
          return { ...it, x: imgX, y: imgY };
        });
        const winLines = (parsed.windows || []).map((w) => `창[${w.index}] "${w.title}" (${w.w}x${w.h} @${w.x},${w.y})`).join(' | ');
        const elLines = mapped
          .map((it) => `${it.win ? `[${it.win}] ` : ''}${it.role} "${it.label}"${it.value && it.value !== it.label ? ` val="${it.value}"` : ''} @(${it.x},${it.y}) ${it.w}x${it.h}`)
          .join('\n');
        emitCursor({ action: 'UI 분석', tool: 'ax', clicking: false, step: optStr(args.step) || parsed.app });
        return {
          ok: true,
          content: `앱: ${parsed.app}\n열린 창: ${winLines || '없음'}\nUI 요소(${mapped.length}개, 좌표는 최근 스크린샷 이미지 기준):\n${elLines}`,
        };
      }
      case 'computer_run_script': {
        const ctx = jobContext.getStore();
        const lang = String(args.language || '').toLowerCase();
        const script = String(args.script ?? '');
        if (!script.trim()) return { ok: false, error: 'script 내용이 비어 있어요.' };
        const timeoutMs = Math.min(180_000, Math.max(5_000, (Number(args.timeoutSeconds) || 60) * 1000));
        const cwd = args.cwd ? expand(String(args.cwd)) : ctx?.jobDir || os.homedir();
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
          ...(ctx?.jobDir ? { SWANN_JOB_DIR: ctx.jobDir } : {}),
        };
        emitCursor({
          action: optStr(args.action) || '스크립트',
          tool: 'script',
          clicking: false,
          step: optStr(args.step) || lang,
        });
        let out = { stdout: '', stderr: '' };
        if (lang === 'applescript') {
          out = await spawnWithStdin('/usr/bin/osascript', ['-'], script, { cwd, env, timeout: timeoutMs });
        } else if (lang === 'jxa') {
          out = await spawnWithStdin('/usr/bin/osascript', ['-l', 'JavaScript', '-'], script, { cwd, env, timeout: timeoutMs });
        } else if (lang === 'jsx' || lang === 'photoshop_jsx') {
          const appTarget = resolveJsxApp(optStr(args.app));
          const tmpJsx = path.join(os.tmpdir(), `swann-script-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jsx`);
          fs.writeFileSync(tmpJsx, script, 'utf8');
          try {
            const asCode = `tell application ${JSON.stringify(appTarget)}\n  activate\n  do javascript file POSIX file ${JSON.stringify(tmpJsx)}\nend tell`;
            out = await spawnWithStdin('/usr/bin/osascript', ['-'], asCode, { cwd, env, timeout: timeoutMs });
          } finally {
            try { fs.unlinkSync(tmpJsx); } catch { /* ignore */ }
          }
        } else if (lang === 'python') {
          out = await spawnWithStdin('/usr/bin/python3', ['-'], script, { cwd, env, timeout: timeoutMs });
        } else if (lang === 'bash' || lang === 'zsh') {
          out = await spawnWithStdin('/bin/zsh', ['-lc', script], '', { cwd, env, timeout: timeoutMs });
        } else {
          return { ok: false, error: `지원하지 않는 언어예요: ${lang}` };
        }
        return { ok: true, content: cap((out.stdout + (out.stderr ? `\n[stderr]\n${out.stderr}` : '')).trim() || '(실행 완료)') };
      }
      case 'computer_click': {
        needAccessibility();
        const pt = toPoint(Number(args.x), Number(args.y));
        const norm = toNormalized(pt);
        const isRight = args.right === true;
        const clickAction = optStr(args.action) || (isRight ? '우클릭' : args.double ? '더블클릭' : '클릭');
        emitCursor({ x: norm.x, y: norm.y, action: clickAction, tool: isRight ? 'right_click' : 'click', clicking: true, step: optStr(args.step) });
        const cliArgs = ['click-pt', String(pt.x), String(pt.y)];
        if (args.double) cliArgs.push('--double');
        if (isRight) cliArgs.push('--right');
        await runSwannAx(cliArgs, undefined, 6_000);
        await sleep(args._noSnap === true ? 120 : 240);
        if (args._noSnap !== true) await snap();
        return { ok: true, content: `(${args.x}, ${args.y}) 을(를) 클릭했어요. 화면이 다음 단계에 첨부돼요.` };
      }
      case 'computer_drag': {
        needAccessibility();
        const p1 = toPoint(Number(args.x1), Number(args.y1));
        const p2 = toPoint(Number(args.x2), Number(args.y2));
        const n1 = toNormalized(p1);
        const n2 = toNormalized(p2);
        const steps = Math.min(40, Math.max(2, Math.round(Number(args.steps) || 12)));
        const holdMs = Math.min(1000, Math.max(0, Math.round(Number(args.holdMs) || 60)));
        const mods = (Array.isArray(args.modifiers) ? args.modifiers : []).map((m) => String(m).toLowerCase()).filter((m) => MODS.has(m));
        const dragAction = optStr(args.action) || '드래그';
        const stepTag = optStr(args.step);
        emitCursor({ x: n1.x, y: n1.y, action: dragAction, tool: 'drag', clicking: true, step: stepTag });
        const cliArgs = ['drag', String(p1.x), String(p1.y), String(p2.x), String(p2.y), '--steps', String(steps), '--hold', String(holdMs)];
        if (mods.length > 0) cliArgs.push('--mods', mods.join(','));
        await runSwannAx(cliArgs, undefined, 12_000);
        emitCursor({ x: n2.x, y: n2.y, action: dragAction, tool: 'drag', clicking: true, step: stepTag });
        await sleep(args._noSnap === true ? 140 : 260);
        if (args._noSnap !== true) await snap();
        return { ok: true, content: `(${args.x1}, ${args.y1}) → (${args.x2}, ${args.y2}) 드래그를 완료했어요. 화면이 다음 단계에 첨부돼요.` };
      }
      case 'computer_scroll': {
        needAccessibility();
        const dir = String(args.direction || 'down').toLowerCase();
        const amount = Math.min(30, Math.max(1, Math.round(Number(args.amount) || 5)));
        const dy = dir === 'up' ? amount : dir === 'down' ? -amount : 0;
        const dx = dir === 'left' ? amount : dir === 'right' ? -amount : 0;
        let pt: { x: number; y: number } | null = null;
        const cur = getScreenOverride();
        if (typeof args.x === 'number' && typeof args.y === 'number' && cur) {
          pt = toPoint(args.x, args.y, cur);
          const norm = toNormalized(pt);
          emitCursor({ x: norm.x, y: norm.y, action: '스크롤', tool: 'scroll', clicking: false, step: optStr(args.step) });
        } else {
          emitCursor({ action: '스크롤', tool: 'scroll', clicking: false, step: optStr(args.step) });
        }
        const cliArgs = ['scroll', '--dx', String(dx), '--dy', String(dy)];
        if (pt) cliArgs.push('--x', String(pt.x), '--y', String(pt.y));
        await runSwannAx(cliArgs, undefined, 6_000);
        await sleep(args._noSnap === true ? 120 : 220);
        if (args._noSnap !== true) await snap();
        return { ok: true, content: `${dir} 방향으로 스크롤했어요. 화면이 다음 단계에 첨부돼요.` };
      }
      case 'computer_type': {
        needAccessibility();
        emitCursor({ action: '입력', tool: 'type', clicking: false, step: optStr(args.step) });
        const cliArgs = args.submit ? ['paste', '--submit'] : ['paste'];
        await runSwannAx(cliArgs, String(args.text ?? ''), 8_000);
        await sleep(args._noSnap === true ? 120 : 240);
        if (args._noSnap !== true) await snap();
        return { ok: true, content: '입력했어요. 화면이 다음 단계에 첨부돼요.' };
      }
      case 'computer_key': {
        needAccessibility();
        const key = String(args.key || '').toLowerCase();
        const mods = (Array.isArray(args.modifiers) ? args.modifiers : []).map((m) => String(m).toLowerCase()).filter((m) => MODS.has(m));
        emitCursor({ action: '단축키', tool: 'key', clicking: false, step: optStr(args.step) || [...mods, key].join('+') });
        const charKeyCodes: Record<string, number> = {
          a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15,
          y: 16, t: 17, o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
          '1': 18, '2': 19, '3': 20, '4': 21, '5': 23, '6': 22, '7': 26, '8': 28, '9': 25, '0': 29,
        };
        const code = KEY_CODES[key] ?? charKeyCodes[key];
        if (code === undefined) return { ok: false, error: `알 수 없는 키: ${key}` };
        const cliArgs = ['key', String(code)];
        if (mods.length > 0) cliArgs.push('--mods', mods.join(','));
        await runSwannAx(cliArgs, undefined, 6_000);
        await sleep(args._noSnap === true ? 120 : 240);
        if (args._noSnap !== true) await snap();
        return { ok: true, content: '키를 눌렀어요. 화면이 다음 단계에 첨부돼요.' };
      }
    }
    return { ok: false, error: `알 수 없는 컴퓨터 도구: ${name}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    try { fs.appendFileSync(logFile(), `${new Date().toISOString()} [ERR] ${name}: ${msg.slice(0, 500)}\n`); } catch { /* ignore */ }
    return { ok: false, error: msg };
  }
}
