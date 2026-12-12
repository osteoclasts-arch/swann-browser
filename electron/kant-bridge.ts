import { silenceAgent } from './media';
// KANT 연동: 아이폰의 KANT가 맡긴 일을 이 맥에서 받아 실행한다. KANT 서버(relay)를 길게 기다리며 묻고(long-poll), 결과를 돌려준다.
//  - research: swann 리서치 엔진(research.py)으로 출처 대조 보고서
//  - browser:  백그라운드 웹 에이전트(사용자 로그인 상태 그대로). 민감한 단계는 평소처럼 이 맥의 권한 창에서 멈춘다.
//  리서치 엔진의 웹 검색은 이 브라우저가 한다(browserSearch): 분리된 메모리 세션에서, 한 번에 하나씩 연다.
//  사람 확인(캡차)이 뜨면 풀지 않고 창을 보여 사용자에게 맡긴다.
// 연결: 메뉴 Swann Browser → "KANT 연결"이 QR을 띄우고, 아이폰 카메라로 찍어 KANT에서 '연결'을 누르면 끝(pairWithQR).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { app, BrowserWindow, dialog, powerMonitor, powerSaveBlocker } from 'electron';
import QRCode from 'qrcode';
import { isHumanCheckPage } from './web-agent';
import {
  collectMacAppCatalog,
  formatAntigravityThreadsReport,
  formatRecentMessagesReport,
  hasAccessibilityPermission,
  hasScreenRecordingPermission,
  isComputerMode,
  isMessagesRecentLookupGoal,
  jobContext,
  listAntigravityThreads,
  openMacPermissionSettings,
  readRecentMacMessages,
  runAntigravityHeadless,
  setComputerMode,
  type JobInputFile,
  type PhoneAskOpts,
} from './computer-control';
import { getLLMConfig, getResolvedApiKey } from './store';
import type { MacCursor } from '../shared/types';

const RELAY = process.env.SWANN_KANT_RELAY || 'https://vnjcnqegufqpwetomxnj.supabase.co/functions/v1/relay';
const RESEARCH = process.env.SWANN_RESEARCH || path.join(os.homedir(), 'Documents/코딩/swann 클로드/research/research.py');
const keyFile = () => path.join(app.getPath('userData'), 'kant-bridge.json');
const powerFile = () => path.join(app.getPath('userData'), 'kant-power.json');
const threadSyncFile = () => path.join(app.getPath('userData'), 'kant-thread-sync.json');
const execFileAsync = promisify(execFile);

type InputFileRef = { id: string; name: string; size: number };
type DeletedThreadRef = { thread_id: string; deleted_at: string; source?: string };
type Job = { id: string; kind: 'research' | 'browser'; goal: string; threadId?: string; inputFiles?: InputFileRef[] };
type Run = { ok: boolean; result: string };
/** capture: 지금 작업 중인 브라우저 또는 맥 화면(base64 JPEG). 폰에서 '실시간 화면 보기'를 펼쳤을 때만 불린다. */
export type Capture = () => Promise<string>;
export type BrowserJobParams = {
  threadId?: string;
  jobDir?: string;
  inputFiles?: JobInputFile[];
  onCapture: (c: Capture) => void;
  onProgress: (p: string) => void;
  onSteer: (fn: (text: string) => void) => void;
  onCancel: (fn: () => void) => void;
};
export type BridgeDeps = {
  browser: (goal: string, opts: BrowserJobParams) => Promise<Run>;
  env: () => Record<string, string>;
  onThreadsDeleted?: (threadIds: string[]) => void;
  onWake?: () => void;
  onPowerChanged?: (preventSleep: boolean) => void;
};

// --- 절전 방지 · 원격 깨우기 (powerSaveBlocker + caffeinate + WoL + powerMonitor) ---

let systemBlockerId: number | null = null;
let displayBlockerId: number | null = null;
let displayBoostTimer: NodeJS.Timeout | null = null;
let wakeBoostUntil = 0;
let activeJobs = 0;
let wakeAckPending = false;
let powerExplicitPending = false;
let loopAbort: AbortController | null = null;
let sleepAbort: (() => void) | null = null;
let powerHooksRegistered = false;
type SystemPowerCaps = {
  womp: boolean;
  wompBattery: boolean;
  powernap: boolean;
  lowPowerMode: boolean;
  disableSleep: boolean;
};
let capsCache: { at: number; caps: SystemPowerCaps } | null = null;
let hwMacsCache: { at: number; macs: string[] } | null = null;

export function isPreventSleep(): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(powerFile(), 'utf8'));
    if (typeof parsed.preventSleep === 'boolean') return parsed.preventSleep;
  } catch {
    // default ON when KANT is linked so the Mac stays reachable
  }
  return true;
}

export function getLoginLaunch(): boolean {
  try {
    return app.getLoginItemSettings().openAtLogin;
  } catch {
    return false;
  }
}

export function setLoginLaunch(on: boolean): boolean {
  try {
    app.setLoginItemSettings({ openAtLogin: Boolean(on) });
  } catch {
    // ignore
  }
  return getLoginLaunch();
}

export function syncPowerAssertions(): void {
  const prevent = isPreventSleep();
  const needSystem = (started && prevent) || activeJobs > 0 || wakeBoostUntil > Date.now();
  if (needSystem && (systemBlockerId === null || !powerSaveBlocker.isStarted(systemBlockerId))) {
    systemBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (!needSystem && systemBlockerId !== null) {
    if (powerSaveBlocker.isStarted(systemBlockerId)) powerSaveBlocker.stop(systemBlockerId);
    systemBlockerId = null;
  }

  const needDisplay = activeJobs > 0 || wakeBoostUntil > Date.now();
  if (needDisplay && (displayBlockerId === null || !powerSaveBlocker.isStarted(displayBlockerId))) {
    displayBlockerId = powerSaveBlocker.start('prevent-display-sleep');
  } else if (!needDisplay && displayBlockerId !== null) {
    if (powerSaveBlocker.isStarted(displayBlockerId)) powerSaveBlocker.stop(displayBlockerId);
    displayBlockerId = null;
  }
}

export function stopPowerAssertions(): void {
  if (displayBoostTimer) {
    clearTimeout(displayBoostTimer);
    displayBoostTimer = null;
  }
  if (systemBlockerId !== null && powerSaveBlocker.isStarted(systemBlockerId)) {
    powerSaveBlocker.stop(systemBlockerId);
  }
  if (displayBlockerId !== null && powerSaveBlocker.isStarted(displayBlockerId)) {
    powerSaveBlocker.stop(displayBlockerId);
  }
  systemBlockerId = null;
  displayBlockerId = null;
}

export function setPreventSleep(on: boolean, fromLocalUser = true): boolean {
  const next = Boolean(on);
  try {
    fs.writeFileSync(powerFile(), JSON.stringify({ preventSleep: next }), { mode: 0o600 });
  } catch {
    // ignore
  }
  if (fromLocalUser) powerExplicitPending = true;
  syncPowerAssertions();
  deps?.onPowerChanged?.(next);
  if (fromLocalUser) interruptPollLoop();
  return next;
}

export function wakeMacDisplay(boostMs = 60_000): void {
  if (process.platform === 'darwin') {
    try {
      const p = spawn('/usr/bin/caffeinate', ['-u', '-t', '10'], { detached: true, stdio: 'ignore' });
      p.unref();
    } catch {
      // ignore
    }
  }
  wakeBoostUntil = Math.max(wakeBoostUntil, Date.now() + boostMs);
  syncPowerAssertions();
  if (displayBoostTimer) clearTimeout(displayBoostTimer);
  displayBoostTimer = setTimeout(() => {
    displayBoostTimer = null;
    syncPowerAssertions();
  }, boostMs + 200);
  deps?.onWake?.();
}

export async function getSystemPowerCaps(force = false): Promise<SystemPowerCaps> {
  const empty: SystemPowerCaps = { womp: false, wompBattery: false, powernap: false, lowPowerMode: false, disableSleep: false };
  if (process.platform !== 'darwin') return empty;
  if (!force && capsCache && Date.now() - capsCache.at < 30_000) {
    return capsCache.caps;
  }
  try {
    const [{ stdout: cur }, { stdout: custom }] = await Promise.all([
      execFileAsync('/usr/bin/pmset', ['-g'], { timeout: 2000 }),
      execFileAsync('/usr/bin/pmset', ['-g', 'custom'], { timeout: 2000 }).catch(() => ({ stdout: '' })),
    ]);
    const battSection = custom.match(/Battery Power:([\s\S]*?)(?=AC Power:|$)/)?.[1] || '';
    const acSection = custom.match(/AC Power:([\s\S]*)$/)?.[1] || cur;
    const caps: SystemPowerCaps = {
      womp: /\bwomp\s+1\b/.test(cur) || /\bwomp\s+1\b/.test(acSection),
      wompBattery: /\bwomp\s+1\b/.test(battSection),
      powernap: /\bpowernap\s+1\b/.test(cur),
      lowPowerMode: /\blowpowermode\s+1\b/.test(acSection),
      disableSleep: /\bSleepDisabled\s+1\b/i.test(cur),
    };
    capsCache = { at: Date.now(), caps };
    return caps;
  } catch {
    return empty;
  }
}

export async function enableNetworkWake(): Promise<{ ok: boolean; error?: string } & SystemPowerCaps> {
  const empty: SystemPowerCaps = { womp: false, wompBattery: false, powernap: false, lowPowerMode: false, disableSleep: false };
  if (process.platform !== 'darwin') return { ok: false, ...empty, error: 'macOS 전용 기능이에요.' };
  try {
    await execFileAsync(
      '/usr/bin/osascript',
      ['-e', 'do shell script "pmset -a womp 1 powernap 1 tcpkeepalive 1 && pmset -c sleep 0 lowpowermode 0" with administrator privileges'],
      { timeout: 60_000 }
    );
    const caps = await getSystemPowerCaps(true);
    interruptPollLoop();
    return { ok: true, ...caps };
  } catch (e) {
    const caps = await getSystemPowerCaps(true);
    return { ok: false, ...caps, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 덮개를 닫아도 잠들지 않도록 macOS disablesleep 설정을 토글한다 (충전 중 책상 위 원격 대기용). */
export async function setLidCloseStandby(on: boolean): Promise<{ ok: boolean; error?: string } & SystemPowerCaps> {
  const empty: SystemPowerCaps = { womp: false, wompBattery: false, powernap: false, lowPowerMode: false, disableSleep: false };
  if (process.platform !== 'darwin') return { ok: false, ...empty, error: 'macOS 전용 기능이에요.' };
  const val = on ? '1' : '0';
  const cmd = on
    ? 'pmset -a disablesleep 1 womp 1 powernap 1 tcpkeepalive 1 && pmset -c sleep 0 lowpowermode 0'
    : 'pmset -a disablesleep 0';
  try {
    await execFileAsync(
      '/usr/bin/osascript',
      ['-e', `do shell script "${cmd}" with administrator privileges`],
      { timeout: 60_000 }
    );
    const caps = await getSystemPowerCaps(true);
    interruptPollLoop();
    return { ok: caps.disableSleep === (val === '1'), ...caps };
  } catch (e) {
    const caps = await getSystemPowerCaps(true);
    return { ok: false, ...caps, error: e instanceof Error ? e.message : String(e) };
  }
}

async function getHardwareMacAddresses(): Promise<string[]> {
  if (process.platform !== 'darwin') return [];
  if (hwMacsCache && Date.now() - hwMacsCache.at < 5 * 60_000) return hwMacsCache.macs;
  try {
    const { stdout } = await execFileAsync('/usr/sbin/networksetup', ['-listallhardwareports'], { timeout: 2000 });
    const blocks = stdout.split(/\n\s*\n/);
    const macs: string[] = [];
    for (const block of blocks) {
      if (!/Hardware Port:\s*(Wi-Fi|AirPort|Ethernet|USB|Thunderbolt Ethernet)/i.test(block)) continue;
      const m = /Ethernet Address:\s*([0-9a-f]{2}(?::[0-9a-f]{2}){5})/i.exec(block);
      const addr = m?.[1]?.toLowerCase();
      if (addr && addr !== '00:00:00:00:00:00' && !macs.includes(addr)) macs.push(addr);
    }
    hwMacsCache = { at: Date.now(), macs };
    return macs;
  } catch {
    return hwMacsCache?.macs || [];
  }
}

function ipv4Broadcast(ip: string, mask: string): string | null {
  const a = ip.split('.').map(Number);
  const m = mask.split('.').map(Number);
  if (a.length !== 4 || m.length !== 4 || [...a, ...m].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  const b = a.map((octet, i) => (octet | (~m[i] & 0xff)) & 0xff);
  return b.join('.');
}

function collectNetInterfaces(extraMacs: string[] = []): { macs: string[]; ips: string[]; broadcasts: string[] } {
  const macs: string[] = [];
  const ips: string[] = [];
  const broadcasts: string[] = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
      if (!entries) continue;
      for (const e of entries) {
        if (e.internal || e.family !== 'IPv4') continue;
        const mac = (e.mac || '').toLowerCase();
        if (mac && mac !== '00:00:00:00:00:00' && !macs.includes(mac)) macs.push(mac);
        if (e.address && !ips.includes(e.address)) ips.push(e.address);
        const bc = e.netmask ? ipv4Broadcast(e.address, e.netmask) : null;
        if (bc && !broadcasts.includes(bc)) broadcasts.push(bc);
      }
    }
  } catch {
    // ignore
  }
  for (const m of extraMacs) {
    const clean = m.toLowerCase();
    if (isValidMac(clean) && !macs.includes(clean)) macs.push(clean);
  }
  return { macs: macs.slice(0, 6), ips: ips.slice(0, 6), broadcasts: broadcasts.slice(0, 6) };
}

const isValidMac = (mac: string): boolean =>
  typeof mac === 'string' && /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$|^[0-9a-f]{12}$/i.test(mac.trim());

const isValidIpv4 = (ip: string): boolean => {
  if (typeof ip !== 'string') return false;
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return false;
  if (!parts.every((o) => /^\d{1,3}$/.test(o) && Number(o) >= 0 && Number(o) <= 255)) return false;
  return ip.trim() !== '0.0.0.0';
};

function resolveJobDir(jobId: string): string {
  const clean = String(jobId || '').replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!clean || clean === '.' || clean === '..') {
    throw new Error('Invalid job ID');
  }
  const root = path.resolve(os.tmpdir(), 'swann-kant');
  const resolved = path.resolve(root, clean);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error('Invalid job directory');
  }
  return resolved;
}

function sendWolPacket(mac: string, targets: string[]): void {
  if (!isValidMac(mac)) return;
  const hex = mac.replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) return;
  const macBuf = Buffer.from(hex, 'hex');
  const packet = Buffer.alloc(102);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i++) macBuf.copy(packet, 6 + i * 6);
  const validTargets = targets.map((t) => String(t || '').trim()).filter(isValidIpv4);
  const dests = Array.from(new Set(['255.255.255.255', ...validTargets]));
  const sock = dgram.createSocket('udp4');
  sock.once('error', () => {
    try { sock.close(); } catch { /* ignore */ }
  });
  sock.bind(0, () => {
    try {
      sock.setBroadcast(true);
      let pending = dests.length * 2;
      const done = () => { if (--pending <= 0) try { sock.close(); } catch { /* ignore */ } };
      for (const host of dests) {
        for (const port of [9, 7]) {
          sock.send(packet, 0, packet.length, port, host, done);
        }
      }
    } catch {
      try { sock.close(); } catch { /* ignore */ }
    }
  });
}

function interruptPollLoop(): void {
  try { loopAbort?.abort(); } catch { /* ignore */ }
  try { sleepAbort?.(); } catch { /* ignore */ }
}

const readKey = (): string => {
  try {
    return JSON.parse(fs.readFileSync(keyFile(), 'utf8')).key || '';
  } catch {
    return '';
  }
};

export const isKantLinked = (): boolean => Boolean(readKey());

/**
 * Ultra-fast direct Vision + JSON step call through the paired KANT Relay (`/mac/engine`, Anthropic native vision + prompt caching).
 * Replaces 25-40s blind CLI spawning when Swann is on the text-only `antigravity` provider, dropping per-step latency to ~1-2s.
 */
export async function callKantRelayVision(opts: {
  systemPrompt: string;
  userPrompt: string;
  imageBase64?: string;
  mimeType?: 'image/jpeg' | 'image/png';
  model?: string;
}): Promise<string | null> {
  const key = readKey();
  if (!key) return null;
  const primary = opts.model || 'claude-opus-5-5';
  const candidates = Array.from(
    new Set(
      primary === 'claude-opus-5-5'
        ? ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']
        : primary === 'claude-sonnet-5-5'
          ? ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']
          : [primary, 'claude-haiku-5-5']
    )
  );
  const content: Array<Record<string, unknown>> = [];
  if (opts.imageBase64) {
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: opts.mimeType || 'image/jpeg',
        data: opts.imageBase64,
      },
    });
  }
  content.push({ type: 'text', text: opts.userPrompt });

  for (const model of candidates) {
    try {
      const res = await fetch(`${RELAY}/mac/engine`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-mac-key': key },
        body: JSON.stringify({
          provider: 'anthropic',
          body: {
            model,
            max_tokens: model.includes('opus') || model.includes('sonnet') ? 2400 : 1800,
            system: opts.systemPrompt.slice(0, 48_000),
            thinking: { type: 'disabled' },
            cache_control: { type: 'ephemeral' },
            messages: [{ role: 'user', content }],
          },
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { content?: Array<{ type?: string; text?: string }> };
      const text = (data.content || [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text || '')
        .join('')
        .trim();
      if (text) return text;
    } catch {
      // try next fallback model
    }
  }
  return null;
}

let started = false;
let deps: BridgeDeps | null = null;

let pairing: BrowserWindow | null = null;

const pairPage = (qr: string) => {
  const screenOk = hasScreenRecordingPermission();
  const axOk = hasAccessibilityPermission();
  const compOn = isComputerMode();
  const isMac = process.platform === 'darwin';
  const badge = (ok: boolean) =>
    ok
      ? '<span class="badge ok">허용됨 ✓</span>'
      : '<span class="badge warn">설정 필요</span>';
  const allReady = screenOk && axOk && compOn;
  const setupChecklist = isMac
    ? allReady
      ? `<div class="guide"><div style="display:flex;align-items:center;justify-content:space-between;font-size:12.5px"><b>맥 컨트롤 준비 완료</b><span class="badge ok">권한 유지됨 ✓</span></div></div>`
      : `<div class="guide">
  <div class="guide-head">맥 컨트롤 사전 설정 (최초 1회 · 업데이트 후에도 유지)</div>
  <div class="guide-row">
    <div><b>1. 화면 및 시스템 오디오 녹음</b><div class="sub">Swann Browser 켜기 → <b>종료 및 다시 열기</b> 필수</div></div>
    <div class="acts">${badge(screenOk)} <a class="btn" href="swann-action://open-screen">설정 열기</a></div>
  </div>
  <div class="guide-row">
    <div><b>2. 손쉬운 사용</b><div class="sub">클릭·입력 등 맥 제어 권한</div></div>
    <div class="acts">${badge(axOk)} <a class="btn" href="swann-action://open-accessibility">설정 열기</a></div>
  </div>
  <div class="guide-row">
    <div><b>3. 컴퓨터 제어 모드</b><div class="sub">폰에서 맥 앱·파일 제어 허용</div></div>
    <div class="acts">${badge(compOn)} ${compOn ? '' : '<a class="btn" href="swann-action://enable-computer">켜기</a>'}</div>
  </div>
  ${!screenOk ? '<div class="relaunch-bar"><a class="btn primary" href="swann-action://relaunch">화면 기록 켰다면 지금 재시작</a> <a class="btn" href="swann-action://refresh">상태 새로고침</a></div>' : ''}
</div>`
    : '';
  return `<!doctype html><meta charset="utf-8"><title>Swann 앱 연결</title>
<style>:root{color-scheme:light dark}body{margin:0;font:14px -apple-system,sans-serif;text-align:center;padding:22px 20px;background:Canvas;color:CanvasText}
img{width:220px;height:220px;background:#fff;padding:10px;border-radius:14px}h1{font-size:18px;margin:0 0 14px}p{opacity:.78;line-height:1.45;margin:12px 0 0;font-size:13px}
.guide{margin-top:16px;text-align:left;border:1px solid color-mix(in srgb,CanvasText 14%,transparent);border-radius:12px;padding:12px 13px;background:color-mix(in srgb,CanvasText 4%,transparent)}
.guide-head{font-weight:700;font-size:13px;margin-bottom:8px}
.guide-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px solid color-mix(in srgb,CanvasText 9%,transparent);font-size:12.5px}
.sub{font-size:11.5px;opacity:.7;margin-top:2px}
.acts{display:flex;align-items:center;gap:6px;flex-shrink:0}
.badge{font-size:11px;font-weight:700;padding:2px 7px;border-radius:999px}
.badge.ok{background:#16a34a22;color:#16a34a}.badge.warn{background:#ea580c22;color:#ea580c}
.btn{font-size:11.5px;font-weight:600;padding:4px 9px;border-radius:7px;text-decoration:none;color:CanvasText;border:1px solid color-mix(in srgb,CanvasText 22%,transparent);background:Canvas}
.btn.primary{background:#2563eb;color:#fff;border-color:#2563eb}
.relaunch-bar{margin-top:8px;padding-top:8px;border-top:1px solid color-mix(in srgb,CanvasText 9%,transparent);display:flex;gap:6px;justify-content:flex-end}
</style>
<h1>아이폰으로 이 QR을 찍어 주세요</h1><img src="${qr}" alt="Swann 앱 연결 QR 코드">
<p>아이폰 기본 카메라로 비추면 스완이 열려요.<br>스완에서 <b>연결</b>을 누르면 이 창이 닫혀요.</p>${setupChecklist}`;
};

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
  const winHeight = process.platform === 'darwin' ? 680 : 520;
  const win = (pairing = new BrowserWindow({ width: 440, height: winHeight, resizable: false, title: 'Swann 앱 연결', webPreferences: { sandbox: true, contextIsolation: true } }));
  const loadGuideHTML = () => win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(pairPage(qr))).catch(() => {});
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('swann-action://')) return;
    e.preventDefault();
    if (url.endsWith('open-screen')) openMacPermissionSettings('screen');
    else if (url.endsWith('open-accessibility')) openMacPermissionSettings('accessibility');
    else if (url.endsWith('enable-computer')) setComputerMode(true);
    else if (url.endsWith('relaunch')) { app.relaunch(); app.exit(0); return; }
    setTimeout(() => { if (!win.isDestroyed()) void loadGuideHTML(); }, 400);
  });
  win.on('focus', () => { if (!win.isDestroyed()) void loadGuideHTML(); });
  await loadGuideHTML();
  const end = Date.now() + 10 * 60_000;   // 창을 열어 둔 채 잊어도 서버를 계속 두드리지 않는다
  try {
    while (!win.isDestroyed() && Date.now() < end) {
      try {
        const { job, deletedThreads } = (await call('/mac/next', {}, key)) as { job: Job | null; deletedThreads?: DeletedThreadRef[] };   // 폰이 묶기 전까지는 401
        fs.writeFileSync(keyFile(), JSON.stringify({ key }), { mode: 0o600 });
        handleDeletedThreads(deletedThreads);
        if (job) void handle(job);
        void dialog.showMessageBox({ type: 'info', message: '스완 앱과 연결했어요', detail: '이 브라우저가 켜져 있는 동안 스완이 맡긴 조사와 웹 작업을 여기서 실행해요.' });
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
  if (!powerHooksRegistered) {
    powerHooksRegistered = true;
    powerMonitor.on('resume', () => {
      wakeMacDisplay(30_000);
      consecutivePollFailures = 0;
      // Give Wi-Fi ~1.2s to re-associate after wake before reconnecting the long-poll
      setTimeout(() => interruptPollLoop(), 1200);
    });
    powerMonitor.on('unlock-screen', () => {
      wakeMacDisplay(30_000);
      consecutivePollFailures = 0;
      interruptPollLoop();
    });
  }
  syncPowerAssertions();
  if (started || !readKey()) return;
  started = true;
  syncPowerAssertions();
  pruneOldJobDirs();
  void syncThreadDeletionsOnStart();
  void loop();
}

function pruneOldJobDirs(): void {
  const root = path.join(os.tmpdir(), 'swann-kant');
  try {
    const cutoff = Date.now() - 24 * 60 * 60_000;
    for (const d of fs.readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const full = path.join(root, d.name);
      if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true });
    }
  } catch {
    // ignore
  }
}

function readThreadSyncSince(): string {
  try {
    return JSON.parse(fs.readFileSync(threadSyncFile(), 'utf8')).since || '';
  } catch {
    return '';
  }
}

function writeThreadSyncSince(since: string): void {
  try {
    fs.writeFileSync(threadSyncFile(), JSON.stringify({ since }), { mode: 0o600 });
  } catch {
    // ignore
  }
}

function handleDeletedThreads(items?: DeletedThreadRef[]): void {
  if (!Array.isArray(items) || !items.length) return;
  let latest = readThreadSyncSince();
  const ids: string[] = [];
  for (const it of items) {
    if (it.source && it.source !== 'phone') continue;
    const tid = typeof it.thread_id === 'string' ? it.thread_id.trim() : '';
    if (tid) ids.push(tid);
    if (typeof it.deleted_at === 'string' && it.deleted_at > latest) latest = it.deleted_at;
  }
  if (latest) writeThreadSyncSince(latest);
  if (ids.length) deps?.onThreadsDeleted?.(Array.from(new Set(ids)));
}

async function syncThreadDeletionsOnStart(): Promise<void> {
  const key = readKey();
  if (!key) return;
  const since = readThreadSyncSince();
  const qs = since ? `?since=${encodeURIComponent(since)}` : '';
  try {
    const r = await fetch(`${RELAY}/mac/thread-deletions${qs}`, {
      method: 'GET',
      headers: { 'x-mac-key': key },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) return;
    const body = (await r.json()) as { deletions?: DeletedThreadRef[] };
    handleDeletedThreads(body.deletions);
  } catch {
    // ignore
  }
}

/** Swann에서 스레드(세션)를 삭제할 때 KANT 앱과 양방향 삭제 동기화. */
export async function deleteRemoteThread(threadId: string): Promise<boolean> {
  const key = readKey();
  const clean = (threadId || '').trim();
  if (!key || !clean) return false;
  try {
    await call('/mac/thread-delete', { thread_id: clean }, key);
    return true;
  } catch {
    return false;
  }
}

async function call(route: string, body: unknown, key = readKey(), extSignal?: AbortSignal, timeoutMs = 60_000): Promise<any> {
  const sig = extSignal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), extSignal]) : AbortSignal.timeout(timeoutMs);
  const r = await fetch(`${RELAY}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mac-key': key },
    body: JSON.stringify(body),
    signal: sig,
  });
  if (r.status === 401) throw Object.assign(new Error('unlinked'), { unlinked: true });
  if (!r.ok) throw new Error(`relay ${r.status}`);
  return r.json();
}

type PollResp = {
  job: Job | null;
  deletedThreads?: DeletedThreadRef[];
  powerCommand?: { wake?: boolean; preventSleep?: boolean };
  wakePeers?: Array<{ id: string; name: string; macs: string[]; ips?: string[]; broadcasts?: string[] }>;
};

let lastCatalogCheckAt = 0;
let lastCatalogSentAt = 0;
let lastCatalogSig = '';
let pendingAppCatalog: Record<string, unknown> | undefined;
let catalogRefreshInFlight = false;
let consecutivePollFailures = 0;

function scheduleAppCatalogRefresh(): void {
  const now = Date.now();
  if (catalogRefreshInFlight || (lastCatalogCheckAt > 0 && now - lastCatalogCheckAt < 45_000)) return;
  lastCatalogCheckAt = now;
  catalogRefreshInFlight = true;
  void collectMacAppCatalog()
    .then((snap) => {
      const sig = JSON.stringify({ f: snap.frontmost || '', a: snap.apps, d: snap.folders.map((x) => x.path) });
      if (sig === lastCatalogSig && Date.now() - lastCatalogSentAt < 5 * 60_000) return;
      lastCatalogSig = sig;
      lastCatalogSentAt = Date.now();
      pendingAppCatalog = snap as unknown as Record<string, unknown>;
    })
    .catch(() => {})
    .finally(() => {
      catalogRefreshInFlight = false;
    });
}

async function loop(): Promise<void> {
  while (true) {
    const key = readKey();
    loopAbort = new AbortController();
    const wasExplicit = powerExplicitPending;
    const wasWakeAck = wakeAckPending;
    try {
      const [caps, hwMacs] = await Promise.all([getSystemPowerCaps(), getHardwareMacAddresses()]);
      const net = collectNetInterfaces(hwMacs);
      scheduleAppCatalogRefresh();
      const appCatalog = pendingAppCatalog;
      const payload: Record<string, unknown> = {
        power: {
          preventSleep: isPreventSleep(),
          womp: caps.womp,
          wompBattery: caps.wompBattery,
          powernap: caps.powernap,
          lowPowerMode: caps.lowPowerMode,
          disableSleep: caps.disableSleep,
          loginLaunch: getLoginLaunch(),
          ...net,
        },
      };
      if (appCatalog) payload.appCatalog = appCatalog;
      if (wasExplicit) payload.powerExplicit = true;
      if (wasWakeAck) payload.wakeAck = true;

      // Server holds /mac/next for 25s; keep client timeout tight (38s) so dead sockets recover well inside KANT's online window
      const { job, deletedThreads, powerCommand, wakePeers } = (await call('/mac/next', payload, key, loopAbort.signal, 38_000)) as PollResp;
      consecutivePollFailures = 0;
      if (appCatalog && pendingAppCatalog === appCatalog) pendingAppCatalog = undefined;
      if (wasExplicit) powerExplicitPending = false;
      if (wasWakeAck) wakeAckPending = false;
      handleDeletedThreads(deletedThreads);

      if (powerCommand) {
        if (typeof powerCommand.preventSleep === 'boolean' && powerCommand.preventSleep !== isPreventSleep()) {
          setPreventSleep(powerCommand.preventSleep, false);
        }
        if (powerCommand.wake) {
          wakeMacDisplay(90_000);
          wakeAckPending = true;
        }
      }
      if (Array.isArray(wakePeers)) {
        for (const peer of wakePeers) {
          const targets = [...(peer.broadcasts || []), ...(peer.ips || [])].filter(isValidIpv4);
          for (const mac of peer.macs || []) {
            if (isValidMac(mac)) sendWolPacket(mac, targets);
          }
        }
      }

      if (!job) continue;
      void handle(job);   // 다음 일을 바로 받는다: 조사와 웹 작업이 함께 돌 수 있다
    } catch (e: any) {
      if (e?.name === 'AbortError') continue;   // 잠자기 복귀·설정 변경: 기다리지 않고 즉시 다시 연결한다
      if (e?.unlinked && key !== readKey()) continue;   // 그사이 QR로 새 키를 받았다: 새 키로 이어 간다
      if (e?.unlinked) {
        started = false;   // 키가 바뀌었거나 지워짐: 다시 연결할 때까지 멈춘다
        syncPowerAssertions();
        return;
      }
      const delays = [1500, 3000, 5000, 10_000];
      const waitMs = delays[Math.min(consecutivePollFailures++, delays.length - 1)];
      await new Promise<void>((r) => {
        const t = setTimeout(() => {
          sleepAbort = null;
          r();
        }, waitMs);
        sleepAbort = () => {
          clearTimeout(t);
          sleepAbort = null;
          r();
        };
      });
    }
  }
}

/** 폰에서 첨부한 입력 파일(inputFiles)을 GET /mac/file/:id 로 내려받아 임시 작업 폴더에 원본 이름으로 저장한다. */
async function downloadInputFiles(jobId: string, refs?: InputFileRef[]): Promise<{ jobDir?: string; files: JobInputFile[] }> {
  if (!refs?.length) return { files: [] };
  const key = readKey();
  const jobDir = resolveJobDir(jobId);
  fs.mkdirSync(jobDir, { recursive: true });
  const files: JobInputFile[] = [];
  for (const ref of refs) {
    const safeName = path.basename(String(ref.name || 'attachment')).replace(/[\\/:\0]/g, '_').slice(0, 120) || 'attachment';
    const dest = path.join(jobDir, safeName);
    const r = await fetch(`${RELAY}/mac/file/${encodeURIComponent(String(ref.id || ''))}`, {
      method: 'GET',
      headers: { 'x-mac-key': key },
      signal: AbortSignal.timeout(120_000),
    });
    if (!r.ok) throw new Error(`첨부 파일을 내려받지 못했어요: ${safeName} (${r.status})`);
    const buf = Buffer.from(await r.arrayBuffer());
    fs.writeFileSync(dest, buf);
    files.push({ id: ref.id, name: safeName, size: buf.length, path: dest });
  }
  return { jobDir, files };
}

const MAX_FILE = 25 * 1024 * 1024;   // shortcut: 한 번에 통째로 올린다, 더 큰 파일은 서버가 받는 방식(분할)을 정한 뒤 늘린다

/** 파일을 이 작업의 첨부로 서버에 올린다. 폰의 KANT 채팅에 나타난다. */
async function uploadFile(jobId: string, file: string): Promise<string> {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('파일이 아니에요(폴더는 보낼 수 없어요).');
  if (st.size > MAX_FILE) throw new Error('25MB보다 큰 파일은 아직 보낼 수 없어요.');
  const r = await fetch(`${RELAY}/mac/file/${encodeURIComponent(String(jobId || ''))}`, {
    method: 'POST',
    headers: { 'x-mac-key': readKey(), 'x-file-name': encodeURIComponent(path.basename(file)) },
    body: fs.readFileSync(file),
    signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) throw new Error(`서버가 파일을 받지 않았어요 (${r.status})`);
  return `${path.basename(file)} 을(를) 스완 채팅으로 보냈어요.`;
}

/** 폰이 시키지 않아도 이 맥이 먼저 KANT로 파일·링크·메모를 보낸다(swann send-to-phone, send_to_phone). 서버에 일을 하나 만들고, 필요하면 파일을 붙인 뒤 끝낸다. */
export async function sendToPhone(files: string[], note = ''): Promise<string> {
  if (!readKey()) throw new Error('아직 스완과 연결되지 않았어요. "Swann 앱 연결해줘"라고 말하거나 메뉴 Swann Browser → "Swann 앱 연결"로 먼저 연결해 주세요.');
  const cleanNote = note.trim();
  if (!files.length && !cleanNote) throw new Error('보낼 링크·메시지나 파일을 하나 이상 주세요.');
  if (files.length > 10) throw new Error('한 번에 10개까지 보낼 수 있어요.');
  for (const f of files) if (!fs.statSync(f, { throwIfNoEntry: false })?.isFile()) throw new Error(`파일을 찾지 못했어요: ${f}`);
  let id: string;
  try {
    ({ id } = (await call('/mac/push', { note: cleanNote })) as { id: string });
  } catch (e: any) {
    if (e?.unlinked) throw new Error('Swann 앱 연결이 해제되었어요. "Swann 앱 연결해줘"라고 말하거나 메뉴 Swann Browser → "Swann 앱 연결"로 다시 연결해 주세요.');
    throw e;
  }
  let out: Run = { ok: true, result: cleanNote };
  try {
    for (const f of files) await uploadFile(id, f);
  } catch (e) {
    out = { ok: false, result: e instanceof Error ? e.message : String(e) };
  }
  await call(`/mac/result/${encodeURIComponent(String(id || ''))}`, out);
  if (!out.ok) throw new Error(out.result);
  if (!files.length) return '아이폰 스완으로 보냈어요.';
  return `${files.map((f) => path.basename(f)).join(', ')} 을(를) 스완으로 보냈어요.`;
}

/** 폰 KANT 채팅에 보안 입력 카드(인증번호·비밀번호·본인인증 확인)를 띄우고 답이 올 때까지 기다린다. */
async function askPhone(jobId: string, opts: PhoneAskOpts): Promise<string> {
  const ttl = Math.min(600, Math.max(30, opts.ttlSeconds ?? 300));
  const encodedJobId = encodeURIComponent(String(jobId || ''));
  await call(`/mac/ask/${encodedJobId}`, {
    title: opts.title,
    prompt: opts.prompt ?? (opts.options?.length ? '원하는 방법을 골라 주세요.' : '인증번호를 입력해 주세요.'),
    placeholder: opts.placeholder ?? (opts.options?.length ? '' : '인증번호'),
    secret: opts.secret === true,
    login: opts.login === true,
    options: opts.options ?? [],
    ttl_seconds: ttl,
  });
  const deadline = Date.now() + (ttl + 15) * 1000;
  while (Date.now() < deadline) {
    const res = (await call(`/mac/reply/${encodedJobId}`, {})) as { reply?: string; waiting?: boolean; canceled?: boolean; expired?: boolean };
    if (res.canceled) throw new Error('사용자가 인증을 취소했어요.');
    if (res.expired) throw new Error('인증 입력 시간이 만료되었어요.');
    if (typeof res.reply === 'string') return res.reply;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error('인증 입력 시간이 만료되었어요.');
}

type LiveStreamState = {
  capture: Capture | null;
  progress: string;
  sentProgress: string;
  cursor: MacCursor | null;
  cursorDirty: boolean;
  running: boolean;
  pendingSteers: string[];
  onSteer: ((text: string) => void) | null;
  onCancel: (() => void) | null;
};

async function handle(job: Job): Promise<void> {
  activeJobs += 1;
  if (job.kind !== 'research') wakeMacDisplay(120_000);
  else syncPowerAssertions();
  let out: Run;
  const live: LiveStreamState = {
    capture: null,
    progress: '',
    sentProgress: '',
    cursor: null,
    cursorDirty: false,
    running: true,
    pendingSteers: [],
    onSteer: null,
    onCancel: null,
  };
  let canceled = false;
  const triggerCancel = () => {
    if (canceled) return;
    canceled = true;
    live.running = false;
    live.onCancel?.();
  };
  void stream(job.id, live, triggerCancel);
  try {
    const trimmedGoal = job.goal.trim();
    if (job.kind !== 'research' && trimmedGoal.startsWith('[안티그래비티 스레드 조회]')) {
      live.progress = 'Antigravity 스레드 확인 중…';
      const info = await listAntigravityThreads(8);
      out = { ok: true, result: formatAntigravityThreadsReport(info) };
    } else if (job.kind !== 'research' && isMessagesRecentLookupGoal(trimmedGoal)) {
      live.progress = '최근 문자·인증번호 확인 중…';
      const msgRes = await readRecentMacMessages({ limit: 12 });
      out = { ok: msgRes.ok, result: formatRecentMessagesReport(msgRes) };
    } else if (job.kind !== 'research' && (trimmedGoal.startsWith('[안티그래비티 새 작업]') || trimmedGoal.startsWith('[안티그래비티 이어쓰기]'))) {
      const folderMatch = /^folder:\s*(.+)$/m.exec(trimmedGoal);
      const convMatch = /^conversationId:\s*([0-9a-f-]{36})$/im.exec(trimmedGoal);
      const taskMatch = /^task:\s*([\s\S]+)$/m.exec(trimmedGoal);
      const folder = folderMatch?.[1]?.trim();
      const conversationId = convMatch?.[1]?.trim();
      const prompt = (taskMatch?.[1] || trimmedGoal.replace(/^\[안티그래비티 (?:새 작업|이어쓰기)\]\s*/, '')).trim();
      live.progress = 'Antigravity 백그라운드 작업 시작 중…';
      const res = await runAntigravityHeadless({
        prompt,
        folder,
        conversationId,
        onProgress: (p) => { live.progress = p; },
      });
      out = { ok: res.ok, result: res.output };
    } else {
      const downloaded = await downloadInputFiles(job.id, job.inputFiles);
      const goalWithFiles = downloaded.files.length
        ? `${job.goal}\n\n[아이폰 첨부 파일 다운로드 완료 — 임시 작업 폴더: ${downloaded.jobDir}]\n${downloaded.files.map((f) => `- ${f.name} (${f.size} bytes): ${f.path}`).join('\n')}`
        : job.goal;
      out =
        job.kind === 'research'
          ? await research(goalWithFiles, (fn) => (live.onCancel = fn))
          : await jobContext.run(
              {
                upload: (f) => uploadFile(job.id, f),
                ask: (o) => askPhone(job.id, o),
                setCursor: (c) => {
                  live.cursor = c;
                  live.cursorDirty = true;
                },
                jobDir: downloaded.jobDir,
                inputFiles: downloaded.files,
              },
              () =>
                deps!.browser(goalWithFiles, {
                  threadId: job.threadId,
                  jobDir: downloaded.jobDir,
                  inputFiles: downloaded.files,
                  onCapture: (c) => (live.capture = c),
                  onProgress: (p) => (live.progress = p),
                  onSteer: (fn) => {
                    live.onSteer = fn;
                    for (const s of live.pendingSteers.splice(0, live.pendingSteers.length)) fn(s);
                  },
                  onCancel: (fn) => {
                    live.onCancel = fn;
                    if (canceled) fn();
                  },
                })
            );
    }
  } catch (e) {
    out = { ok: false, result: e instanceof Error ? e.message : String(e) };
  } finally {
    activeJobs = Math.max(0, activeJobs - 1);
    syncPowerAssertions();
    live.running = false;
  }
  if (canceled) return;   // 서버가 이미 status='canceled'로 둔 상태이므로 결과 덮어쓰기를 건너뛴다
  for (let i = 0; i < 3; i++) {
    try {
      await call(`/mac/result/${encodeURIComponent(String(job.id || ''))}`, out);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 5_000));
    }
  }
}

/** 폰이 보고 있는 동안만 화면(0.4초)과 AI 커서 좌표를 보내고, 응답의 watch / steer / canceled를 즉시 반영한다. */
async function stream(id: string, live: LiveStreamState, onCanceled: () => void): Promise<void> {
  let watch = false;
  const encodedId = encodeURIComponent(String(id || ''));
  while (live.running) {
    const frame: string = watch && live.capture ? await live.capture().catch(() => '') : '';
    const nextProgress = live.progress && live.progress !== live.sentProgress ? live.progress : '';
    const payload: Record<string, unknown> = {};
    if (frame) payload.frame = frame;
    if (nextProgress) payload.progress = nextProgress;
    if (live.cursor && (watch || live.cursorDirty)) payload.cursor = live.cursor;
    try {
      const res = (await call(`/mac/frame/${encodedId}`, payload)) as { watch?: boolean; steer?: string; canceled?: boolean };
      if (nextProgress) live.sentProgress = nextProgress;
      live.cursorDirty = false;
      if (res.canceled === true) {
        onCanceled();
        return;
      }
      if (typeof res.steer === 'string' && res.steer.trim()) {
        const s = res.steer.trim();
        if (live.onSteer) live.onSteer(s);
        else live.pendingSteers.push(s);
      }
      watch = res.watch === true;
    } catch {
      watch = false;
    }
    await new Promise((r) => setTimeout(r, watch ? 350 : 650));
  }
}

/** 로그인 셸로 띄운다: Finder에서 켠 앱에는 python3의 PATH가 없을 수 있다. 검색은 이 브라우저가 맡도록 로컬 주소를 넘긴다. */
export async function research(goal: string, onCancel?: (fn: () => void) => void): Promise<Run> {
  const researchPath = path.resolve(RESEARCH);
  const st = fs.statSync(researchPath, { throwIfNoEntry: false });
  if (!st?.isFile() || path.extname(researchPath) !== '.py') {
    return { ok: false, result: `리서치 엔진을 찾지 못했어요: ${researchPath}` };
  }
  const token = crypto.randomBytes(16).toString('hex');
  const expectedTokenBuf = Buffer.from(token, 'utf8');
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const supplied = u.searchParams.get('t') || '';
    const suppliedBuf = Buffer.from(supplied, 'utf8');
    if (
      u.pathname !== '/search' ||
      suppliedBuf.length !== expectedTokenBuf.length ||
      !crypto.timingSafeEqual(suppliedBuf, expectedTokenBuf)
    ) {
      return void res.writeHead(403).end();
    }
    const hits = await browserSearch(u.searchParams.get('q') || '').catch(() => []);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(hits));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const cfg = getLLMConfig();
  const activeKey = getResolvedApiKey();
  const providerEnv: Record<string, string> = {};
  if (activeKey) {
    if (cfg.provider === 'deepseek') providerEnv.DEEPSEEK_API_KEY = activeKey;
    else if (cfg.provider === 'openai') providerEnv.OPENAI_API_KEY = activeKey;
    else if (cfg.provider === 'anthropic') providerEnv.ANTHROPIC_API_KEY = activeKey;
    else if (cfg.provider === 'gemini') providerEnv.GEMINI_API_KEY = activeKey;
  }
  try {
    return await new Promise((resolve) => {
      // 검색이 한 번에 하나씩이라 자료 모으는 시간을 넉넉히 준다
      const p = spawn('/bin/zsh', ['-lc', 'PATH="/opt/homebrew/bin:$PATH" python3 "$0" --deep --budget 45 "$1"', researchPath, goal], {
        cwd: path.dirname(researchPath),
        env: { ...process.env, ...providerEnv, ...(deps?.env() || {}), SWANN_SEARCH_URL: `http://127.0.0.1:${port}/search?t=${token}` },
      });
      onCancel?.(() => p.kill());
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
 *  풀면 그 쿠키가 검색 세션에 남아 이후 검색이 다시 통과한다. 자동으로 풀지는 않는다. */
let checking = false;
async function askHuman(url: string, engine: string) {
  if (checking) return;
  checking = true;
  const win = new BrowserWindow({ webPreferences:{partition:'swann-public-search',sandbox:true,contextIsolation:true}, width: 1000, height: 800, title: 'Swann Browser · 웹 조사: 사람 확인을 한 번 풀어 주세요' });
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
  // 일반 브라우징의 로그인 쿠키는 검색에 사용하지 않는다.
  const win = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { partition:'swann-public-search', sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  silenceAgent(win.webContents);
  win.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  win.webContents.session.setPermissionRequestHandler((_wc,_perm,reply)=>reply(false));
  win.webContents.session.setPermissionCheckHandler(()=>false);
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
