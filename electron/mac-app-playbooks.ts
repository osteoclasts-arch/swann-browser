// 범용 맥 앱 최적화 엔진: 25+ 주요 macOS 앱의 최적 제어 경로(전용 도구/AppleScript/CLI/URL Scheme/단축키)와
// 미지 앱의 Info.plist(스크립팅 사전 .sdef · URL 스킴) + 열린 창 0턴 사전 브리핑을 제공한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface MacAppPlaybook {
  id: string;
  patterns: RegExp[];
  canonicalApp: string;
  tier: 'dedicated' | 'applescript' | 'cli' | 'semantic-ui';
  guidance: string;
}

export const MAC_APP_PLAYBOOKS: MacAppPlaybook[] = [
  {
    id: 'kakaotalk',
    canonicalApp: 'KakaoTalk',
    tier: 'dedicated',
    patterns: [/카카오톡|카톡|kakaotalk/i],
    guidance: `1순위: computer_kakaotalk 전용 도구를 바로 써라(절대 computer_bg_click/ax_tree 반복 금지).
· 전송: computer_kakaotalk(action:"send", target:"이름", aliases:["별명"], message:"내용", background:<백그라운드면 true>). 이미 열린 채팅방 창을 자동 감지하고 없으면 검색해 열어 입력창 비움까지 1턴에 검증한다.
· 열린 방 조회: computer_kakaotalk(action:"list_windows") / 최근 대화 읽기: computer_kakaotalk(action:"read", target:"방이름").`,
  },
  {
    id: 'antigravity',
    canonicalApp: 'Antigravity',
    tier: 'dedicated',
    patterns: [/안티그래비티|antigravity/i],
    guidance: `1순위: 스레드 조회는 computer_antigravity_threads, 새 작업/이어서 지시는 computer_antigravity_run(prompt, folder, conversationId)으로 백그라운드 헤드리스 실행하라. 단, 사용자가 특정 스레드 '화면 보기'를 요청했을 때만 computer_open_app(name:"Antigravity") 후 왼쪽 사이드바에서 해당 스레드 제목을 computer_app_act(app:"Antigravity", action:"click", title:"...")로 클릭해 열어라.`,
  },
  {
    id: 'safari',
    canonicalApp: 'Safari',
    tier: 'applescript',
    patterns: [/\bsafari\b|사파리/i],
    guidance: `1순위: URL 열기는 computer_open_app(name:"Safari", url:"https://..."), 탭 목록/현재 URL/본문 조회는 computer_run_script(language:"applescript")로 tell application "Safari" to ... 실행하라(주소창 클릭 금지).`,
  },
  {
    id: 'chrome',
    canonicalApp: 'Google Chrome',
    tier: 'applescript',
    patterns: [/google\s*chrome|\bchrome\b|크롬|\barc\b|brave/i],
    guidance: `1순위: URL 열기는 computer_open_app(name, url:"https://..."), 열린 탭/현재 URL 조회는 computer_run_script(language:"applescript")로 tell application "Google Chrome" to get {URL, title} of active tab of front window 실행하라.`,
  },
  {
    id: 'notes',
    canonicalApp: 'Notes',
    tier: 'applescript',
    patterns: [/\bnotes\b|(?<![가-힣])메모(?:앱|\s|$)/i],
    guidance: `1순위: AppleScript(computer_run_script, language:"applescript")로 tell application "Notes" to ... 실행하라(목록 조회: name of notes, 읽기: body of note, 생성: make new note at folder "Notes" with properties {body:...}). UI 클릭보다 10배 빠르다.`,
  },
  {
    id: 'messages',
    canonicalApp: 'Messages',
    tier: 'applescript',
    patterns: [/\bmessages\b|imessage|아이메시지|메시지\s*앱|문자\s*(?:보내|전송|확인|읽)/i],
    guidance: `1순위: 전송은 computer_run_script(language:"applescript")로 tell application "Messages" to send "내용" to participant "연락처" of (1st service whose service type = iMessage) 또는 computer_app_act(fill_and_submit)를 써라. 대화 읽기는 computer_app_act(app:"Messages", action:"read_text").`,
  },
  {
    id: 'mail',
    canonicalApp: 'Mail',
    tier: 'applescript',
    patterns: [/\bmail\b|메일\s*앱|애플\s*메일/i],
    guidance: `1순위: computer_run_script(language:"applescript")로 tell application "Mail" to ... (받은편지함 최근 메일 제목·발신자·본문 조회, make new outgoing message). UI 클릭 불필요.`,
  },
  {
    id: 'calendar',
    canonicalApp: 'Calendar',
    tier: 'applescript',
    patterns: [/\bcalendar\b|캘린더|일정\s*앱/i],
    guidance: `1순위: computer_run_script(language:"applescript")로 tell application "Calendar" to ... (일정 조회/추가) 또는 computer_shell을 써라.`,
  },
  {
    id: 'reminders',
    canonicalApp: 'Reminders',
    tier: 'applescript',
    patterns: [/\breminders\b|미리\s*알림/i],
    guidance: `1순위: computer_run_script(language:"applescript")로 tell application "Reminders" to ... (미완료 항목 조회: name of (reminders whose completed is false), 추가: make new reminder).`,
  },
  {
    id: 'system-settings',
    canonicalApp: 'System Settings',
    tier: 'cli',
    patterns: [/시스템\s*설정|system\s*settings|저장공간|디스크\s*용량|배터리\s*상태|맥\s*사양|와이파이|wi-fi|블루투스/i],
    guidance: `1순위: 저장공간·용량·메모리·배터리·네트워크·사양 확인은 UI 클릭 대신 computer_shell(df -h /, du -sh ~/Desktop ~/Downloads ~/Documents 2>/dev/null, pmset -g batt, vm_stat, system_profiler)로 1턴에 정확한 수치를 뽑아 답하라. 설정 화면을 열어야 할 때만 open "x-apple.systempreferences:..." 사용.`,
  },
  {
    id: 'finder',
    canonicalApp: 'Finder',
    tier: 'cli',
    patterns: [/\bfinder\b|파인더|바탕화면\s*파일|다운로드\s*폴더/i],
    guidance: `1순위: Finder 창을 클릭하지 말고 computer_list / computer_find / computer_read / computer_shell(mv, cp, zip, open -R) / computer_send_file로 즉시 처리하라.`,
  },
  {
    id: 'terminal',
    canonicalApp: 'Terminal',
    tier: 'cli',
    patterns: [/\bterminal\b|터미널|\biterm\b|\bwarp\b|ghostty/i],
    guidance: `1순위: 터미널 UI에 타이핑하지 말고 computer_shell(command, cwd)로 직접 실행해 결과를 바로 보고하라(사용자가 터미널 창을 띄워 달라고 명시한 경우에만 open -a Terminal).`,
  },
  {
    id: 'ide',
    canonicalApp: 'Cursor',
    tier: 'cli',
    patterns: [/\bcursor\b|커서|\bvscode\b|visual\s*studio\s*code|\bwindsurf\b/i],
    guidance: `1순위: 파일 읽기·수정·검색·빌드는 computer_read / computer_write / computer_shell로 즉시 끝내고, 프로젝트를 IDE로 열어야 할 때만 computer_open_app(name, filePath) 사용.`,
  },
  {
    id: 'xcode',
    canonicalApp: 'Xcode',
    tier: 'cli',
    patterns: [/\bxcode\b|엑스코드/i],
    guidance: `1순위: 빌드·테스트·시뮬레이터·기기 배포는 computer_shell(xcodebuild, xcrun simctl, xcrun devicectl)로 1턴에 처리하라.`,
  },
  {
    id: 'slack',
    canonicalApp: 'Slack',
    tier: 'semantic-ui',
    patterns: [/\bslack\b|슬랙/i],
    guidance: `1순위: 사이드바를 스크롤하지 말고 batch로 [computer_app_act(app:"Slack", action:"quick_jump", text:"채널/DM이름", shortcutKey:"k", submit:true), computer_app_act(app:"Slack", action:"fill_and_submit" 또는 "read_text")]를 1턴에 실행하라.`,
  },
  {
    id: 'discord',
    canonicalApp: 'Discord',
    tier: 'semantic-ui',
    patterns: [/\bdiscord\b|디스코드/i],
    guidance: `1순위: batch로 [computer_app_act(app:"Discord", action:"quick_jump", text:"채널/DM이름", shortcutKey:"k", submit:true), computer_app_act(app:"Discord", action:"fill_and_submit" 또는 "read_text")]를 1턴에 실행하라.`,
  },
  {
    id: 'telegram',
    canonicalApp: 'Telegram',
    tier: 'semantic-ui',
    patterns: [/\btelegram\b|텔레그램/i],
    guidance: `1순위: batch로 [computer_app_act(app:"Telegram", action:"quick_jump", text:"대화방이름", shortcutKey:"k", submit:true), computer_app_act(app:"Telegram", action:"fill_and_submit" 또는 "read_text")]를 1턴에 실행하라.`,
  },
  {
    id: 'notion',
    canonicalApp: 'Notion',
    tier: 'semantic-ui',
    patterns: [/\bnotion\b|노션/i],
    guidance: `1순위: 사이드바를 헤매지 말고 computer_app_act(app:"Notion", action:"quick_jump", text:"페이지이름", shortcutKey:"p", submit:true)로 즉시 이동 → read_text 또는 fill_and_submit 실행(batch 1턴 가능). 새 페이지는 Cmd+N.`,
  },
  {
    id: 'obsidian',
    canonicalApp: 'Obsidian',
    tier: 'cli',
    patterns: [/\bobsidian\b|옵시디언/i],
    guidance: `1순위: 옵시디언 노트는 로컬 마크다운(.md) 파일이다! computer_find / computer_read / computer_write로 직접 읽고 수정하면 UI 조작 없이 1턴에 끝난다. 앱 내 이동은 Cmd+O.`,
  },
  {
    id: 'excel',
    canonicalApp: 'Microsoft Excel',
    tier: 'cli',
    patterns: [/\bexcel\b|엑셀|\.xlsx\b|numbers|넘버스/i],
    guidance: `1순위: 엑셀 파일(.xlsx) 생성·수정·분석은 UI 셀 클릭 대신 computer_run_script(language:"python", openpyxl/pandas)로 1턴에 정확히 처리한 뒤 computer_send_file로 보내라.`,
  },
  {
    id: 'powerpoint',
    canonicalApp: 'Microsoft PowerPoint',
    tier: 'cli',
    patterns: [/powerpoint|파워포인트|\.pptx\b|keynote|키노트/i],
    guidance: `1순위: PPT(.pptx)는 computer_run_script(language:"python", python-pptx), Keynote는 AppleScript(tell application "Keynote")로 1턴에 생성·수정하라.`,
  },
  {
    id: 'word',
    canonicalApp: 'Microsoft Word',
    tier: 'cli',
    patterns: [/microsoft\s*word|\bword\b|워드|\.docx\b|\bpages\b|페이지스/i],
    guidance: `1순위: 문서(.docx/.rtf/.txt) 읽기·생성은 computer_run_script(python-docx 또는 textutil) / Pages는 AppleScript(tell application "Pages")로 처리하라.`,
  },
  {
    id: 'photoshop',
    canonicalApp: 'Adobe Photoshop',
    tier: 'cli',
    patterns: [/photoshop|포토샵|illustrator|일러스트|\.psd\b/i],
    guidance: `1순위: 레이어·크기·색보정·내보내기·패스는 computer_run_script(language:"jsx") ExtendScript로 1턴에 정밀 처리하고, 완성 파일은 computer_send_file로 전송하라.`,
  },
  {
    id: 'music',
    canonicalApp: 'Music',
    tier: 'applescript',
    patterns: [/apple\s*music|음악\s*앱|\bspotify\b|스포티파이/i],
    guidance: `1순위: 재생/일시정지/다음곡/현재곡 확인은 computer_run_script(language:"applescript")로 tell application "Music" (또는 "Spotify") to playpause / next track / name of current track 1턴에 실행하라.`,
  },
  {
    id: 'preview',
    canonicalApp: 'Preview',
    tier: 'cli',
    patterns: [/\bpreview\b|미리보기|\.pdf\b/i],
    guidance: `1순위: PDF 텍스트 추출·페이지 병합·변환은 computer_run_script(language:"python") 또는 computer_app_menu(app:"Preview")로 처리하라.`,
  },
];

export interface AppCapabilityProbe {
  bundlePath?: string;
  bundleId?: string;
  appleScriptable: boolean;
  sdefFile?: string;
  urlSchemes: string[];
}

const capabilityCache = new Map<string, AppCapabilityProbe>();

function findAppBundlePath(appName: string): string | null {
  const clean = appName.trim().replace(/\.app$/i, '');
  if (!clean) return null;
  const roots = ['/Applications', '/System/Applications', '/System/Applications/Utilities', path.join(os.homedir(), 'Applications')];
  const exactName = `${clean}.app`;
  for (const root of roots) {
    const direct = path.join(root, exactName);
    if (fs.existsSync(direct)) return direct;
  }
  const low = clean.normalize('NFC').toLowerCase();
  for (const root of roots) {
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const e of entries) {
        if (!e.name.endsWith('.app')) continue;
        const base = e.name.slice(0, -4).normalize('NFC').toLowerCase();
        if (base === low || base.includes(low) || low.includes(base)) {
          return path.join(root, e.name);
        }
      }
    } catch {
      // skip unreadable root
    }
  }
  return null;
}

/** Info.plist만 읽기 전용으로 검사해 AppleScript(.sdef) 지원 여부와 URL 스킴을 0ms~40ms에 파악한다(TCC 팝업 없음). */
export async function probeAppCapabilities(appName: string): Promise<AppCapabilityProbe> {
  const key = appName.trim().normalize('NFC').toLowerCase();
  const cached = capabilityCache.get(key);
  if (cached) return cached;

  const empty: AppCapabilityProbe = { appleScriptable: false, urlSchemes: [] };
  if (process.platform !== 'darwin' || !key) return empty;

  const bundlePath = findAppBundlePath(appName);
  if (!bundlePath) return empty;
  const plistPath = path.join(bundlePath, 'Contents', 'Info.plist');
  if (!fs.existsSync(plistPath)) return empty;

  try {
    const { stdout } = await execFileAsync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], {
      timeout: 2_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const info = JSON.parse(stdout || '{}') as Record<string, unknown>;
    const bundleId = typeof info.CFBundleIdentifier === 'string' ? info.CFBundleIdentifier : undefined;
    const sdef = typeof info.OSAScriptingDefinition === 'string' ? info.OSAScriptingDefinition : undefined;
    const appleScriptable = Boolean(info.NSAppleScriptEnabled === true || info.NSAppleScriptEnabled === 'YES' || sdef);
    const urlSchemes: string[] = [];
    if (Array.isArray(info.CFBundleURLTypes)) {
      for (const entry of info.CFBundleURLTypes) {
        const schemes = (entry as Record<string, unknown>)?.CFBundleURLSchemes;
        if (Array.isArray(schemes)) {
          for (const s of schemes) {
            if (typeof s === 'string' && s.trim() && !urlSchemes.includes(s.trim())) {
              urlSchemes.push(s.trim());
            }
          }
        }
      }
    }
    const result: AppCapabilityProbe = {
      bundlePath,
      bundleId,
      appleScriptable,
      ...(sdef ? { sdefFile: sdef } : {}),
      urlSchemes: urlSchemes.slice(0, 6),
    };
    capabilityCache.set(key, result);
    return result;
  } catch {
    return { bundlePath, appleScriptable: false, urlSchemes: [] };
  }
}

/** 목표 문자열에서 대상 앱 이름을 추출한다. */
export function extractTargetAppFromGoal(goal: string): string | null {
  const m1 = /\[맥 (?:컨트롤 전용|앱 실행|앱 작업)\]\s*['"]([^'"]+)['"]\s*앱/i.exec(goal);
  if (m1?.[1]) return m1[1].trim();
  const m2 = /^\[([^\]]+)\]\s+/.exec(goal.trim());
  if (m2?.[1] && !/^맥 |^안티그래비티 |^실행 모드/.test(m2[1])) return m2[1].trim();
  const matched = matchPlaybooks(goal);
  if (matched.length > 0) return matched[0].canonicalApp;
  return null;
}

export function matchPlaybooks(goal: string): MacAppPlaybook[] {
  const hits: MacAppPlaybook[] = [];
  for (const pb of MAC_APP_PLAYBOOKS) {
    if (pb.patterns.some((re) => re.test(goal))) {
      hits.push(pb);
    }
  }
  return hits;
}

export function buildUniversalMacStrategy(goal: string, probe?: AppCapabilityProbe | null): string {
  const playbooks = matchPlaybooks(goal);
  const lines: string[] = [];

  if (playbooks.length > 0) {
    for (const pb of playbooks.slice(0, 2)) {
      lines.push(`[${pb.canonicalApp} 최적 경로 — ${pb.tier}]\n${pb.guidance}`);
    }
  } else {
    lines.push(
      `[범용 맥 앱 최적 제어 사다리 — 최단 1~2턴 완료]
1단계(0.5초): 파일·시스템 조회는 computer_shell·computer_list·computer_read, AppleScript 지원 앱은 computer_run_script(language:"applescript"), URL 스킴 지원 앱은 computer_open_app(url)을 써라.
2단계(시맨틱 1턴): 픽셀 좌표를 추측하지 말고 computer_app_menu(app)로 메뉴·단축키 실행, 빠른 이동은 computer_app_act(action:"quick_jump"), 버튼/입력/텍스트 읽기는 computer_app_act(click_element / fill_and_submit / read_text)를 써라. 연속 동작은 batch로 1턴에 묶어라.
3단계(비전 클릭): 캔버스·커스텀 UI만 computer_screenshot + computer_click을 써라.`
    );
  }

  if (probe) {
    const caps: string[] = [];
    if (probe.appleScriptable) caps.push(`AppleScript 지원(${probe.sdefFile || 'sdef'}) → computer_run_script(language:"applescript") 가능`);
    if (probe.urlSchemes.length > 0) caps.push(`URL 스킴: ${probe.urlSchemes.map((s) => `${s}://`).join(', ')}`);
    if (caps.length > 0) lines.push(`[자동 감지된 앱 기능] ${caps.join(' | ')}`);
  }

  lines.push(
    `[공통 원칙 — 불필요한 행동·지연 금지]
· 이미 열려 있는 창(사전 브리핑 참조)을 절대 무시하지 말고 windowTitle로 바로 타겟팅하라.
· 도구 결과에 '[완료 검증됨]'이 있으면 추가 확인·스크린샷·읽기를 절대 호출하지 말고 즉시 done으로 답하라.
· UI 읽기(screenshot/ax_tree)만 2턴 이상 연속 반복하지 말고 즉시 실행 도구를 호출하라.`
  );

  return lines.join('\n\n');
}
