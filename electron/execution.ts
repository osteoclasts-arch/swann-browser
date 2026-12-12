import type { PlannedAgentAction } from './web-agent';

function required(value: unknown, field: string) {
  if (typeof value !== 'string' || !value.trim()) throw Error(field + ' 값이 필요합니다.');
}

// Validate the entire decision before opening a permission sheet or touching a page.
export function validateDecision(p: PlannedAgentAction) {
  if (!p || typeof p !== 'object') throw Error('행동 객체가 필요합니다.');
  for (const field of [
    'thought',
    'text',
    'key',
    'ref',
    'toRef',
    'summary',
    'question',
    'toolName',
    'serverId',
  ] as const) {
    if (p[field] !== undefined && typeof p[field] !== 'string') throw Error('잘못된 문자열: ' + field);
  }
  if (p.submit !== undefined && typeof p.submit !== 'boolean') throw Error('잘못된 제출 옵션입니다.');
  if (p.args !== undefined && (!p.args || typeof p.args !== 'object' || Array.isArray(p.args)))
    throw Error('도구 인자는 객체여야 합니다.');
  if (p.risk !== undefined && p.risk !== 'low' && p.risk !== 'high') throw Error('잘못된 위험 등급');
  switch (p.action) {
    case 'done':
      required(p.summary, 'summary');
      break;
    case 'navigate':
    case 'newTab':
      required(p.url, 'url');
      if (!/^https?:\/\//i.test(p.url!) || hasAuthToken(new URL(p.url!)))
        throw Error('인증 정보가 없는 HTTP(S) 주소만 허용합니다.');
      break;
    case 'switchTab':
      required(p.tabId, 'tabId');
      break;
    case 'find':
      required(p.text, 'text');
      break;
    case 'clickPoint':
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw Error('좌표가 필요합니다.');
      break;
    case 'drag':
      required(p.toRef, 'toRef');
      required(p.ref, 'ref');
      break;
    case 'click':
    case 'type':
    case 'hover':
    case 'select':
    case 'scrollTo':
      required(p.ref, 'ref');
      if (p.action === 'type' && typeof p.text !== 'string') throw Error('입력할 text가 필요합니다.');
      break;
    case 'pressKey':
      required(p.key, 'key');
      break;
    case 'mcpTool':
      required(p.serverId, 'serverId');
      required(p.toolName, 'toolName');
      break;
    case 'siteTool':
      required(p.toolName, 'toolName');
      break;
    case 'readLinks':
      if(!Array.isArray(p.refs)||p.refs.length<2||p.refs.length>4||
          p.refs.some(r=>typeof r!=='string'||!/^e[0-9]+$/.test(r))||new Set(p.refs).size!==p.refs.length)
        throw Error('서로 다른 링크 2~4개가 필요합니다.');
      break;
    case 'batch':
      if (!Array.isArray(p.steps) || !p.steps.length || p.steps.length > 5)
        throw Error('일괄 실행은 1~5개 동작만 가능합니다.');
      for (const sub of p.steps) {
        if (
          !['type', 'select', 'wait'].includes(sub.action) || sub.submit || sub.risk === 'high'
        )
          throw Error('제출과 외부 도구 실행은 개별 단계로 요청하세요.');
        validateDecision({ ...sub, thought: '' });
      }
      break;
    case 'wait':
    case 'ask':
    case 'scroll':
      break;
    default:
      throw Error('지원하지 않는 action입니다.');
  }
}

// A new goal or page state permits a new attempt. Rewording the thought does not.
export class ExecutionGuard {
  private recent: string[] = [];
  private rejected = 0;
  private failed = false;
  private attempted = new Set<string>();

  check(p: PlannedAgentAction, observation: string, needsApproval: boolean) {
    if (p.action === 'done') {
      if (this.failed) return this.reject('직전 실행이 실패했습니다. 다른 경로로 결과를 확인하세요.');
      return;
    }
    if (p.action === 'ask' || p.action === 'wait') return;
    const key = this.signature(p);
    if (needsApproval && this.attempted.has(key))
      return { stop: true, reason: '이미 시도한 승인 작업입니다. 중복 실행을 막기 위해 결과 확인이 필요합니다.' };
    const stamp = observation + key;
    if (this.recent.includes(stamp))
      return this.reject('같은 상태에서 반복되는 행동을 건너뛰었습니다. 다른 방법을 선택하세요.');
    this.recent.push(stamp);
    if (this.recent.length > 6) this.recent.shift();
  }

  private signature(p: PlannedAgentAction) {
    return JSON.stringify([
      p.action,
      p.toolName,
      p.serverId,
      p.ref,
      p.toRef,
      p.refs,
      p.text,
      p.submit,
      p.url,
      p.tabId,
      p.direction,
      p.key,
      p.x,
      p.y,
      p.args,
      p.steps,
    ]);
  }

  dispatched(p: PlannedAgentAction) {
    this.attempted.add(this.signature(p));
  }

  record(success: boolean) {
    this.failed = !success;
    if (success) this.rejected = 0;
  }

  redirect() {
    this.recent = [];
    this.rejected = 0;
  }

  private reject(reason: string) {
    return { stop: ++this.rejected >= 2, reason };
  }
}

// Only report what a confirmation line actually proves. A new banner may be an error.
export function confirmation(before: string, after: string, quote: string) {
  const line = after
    .replace(/^\[scrollY [^\]]+\] /, '')
    .split('\n')
    .find((s) => s.includes(quote));
  if (!line || quote.length < 3 || quote.length > 240 || before.includes(quote)) return false;
  if (
    /실패|거절|보류|거부|오류|만료|불가|취소됨|않|못했|대기|처리\s*중|임시\s*저장|미완료|fail|denied|declined|pending|error|draft|\bnot\b|unsuccessful|unable/i.test(
      line,
    )
  )
    return false;
  return /(?:예약|주문|접수|결제|신청|확인|거래)\s*번호\s*[:#-]?\s*[a-z0-9]{3,}|(?:게시|발행|전송|예약|결제|취소|해지|저장|삭제|신청|환불|접수|변경|병합|발송|등록|처리|제출|구매|주문|승인|공유)(?:이|가|을|를)?\s*(?:완료|성공|됐|되었|됨|했습니다)|\b(?:successfully|confirmed|published|sent|submitted|saved|merged|deleted|refunded|cancelled|canceled|completed)\b/i.test(
    quote,
  );
}
// Return a boolean only. Credentials must never enter the inspector's result.
export const AUTH_FIELDS = `Array.from(document.querySelectorAll(
  'input[type=password],input[autocomplete~="one-time-code"],input[autocomplete*="cc-"],input[name*="otp" i],input[id*="otp" i],input[placeholder*="인증번호"]'
)).some(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')`;

export function hasAuthToken(u: URL) {
  const secretKey = /^(?:access_token|id_token|refresh_token|otp|token|password|api[-_]?key|sessionid|auth_token|secret)$/i;
  return Boolean(u.username || u.password || [...u.searchParams.keys(), ...new URLSearchParams(u.hash.slice(1)).keys()]
    .some(key => secretKey.test(key)) || (u.searchParams.has('code') &&
    (u.searchParams.has('state') || /callback|oauth/i.test(u.pathname))) ||
    /[?&#](?:access_token|id_token|refresh_token|otp)=[^&]+/i.test(u.search + u.hash));
}

export function authPage(url: string, text = '') {
  try {
    const u = new URL(url);
    if (hasAuthToken(u) ||
        /(?:^|\.)(?:accounts\.google\.com|login\.microsoftonline\.com|appleid\.apple\.com|id\.apple\.com|kauth\.kakao\.com|nid\.naver\.com)$/i.test(u.hostname) ||
        /^\/(?:login|log-in|signin|sign-in|oauth2?\/authorize|auth\/login|mfa|2fa)(?:\/|$)/i.test(u.pathname)) return true;
  } catch { /* A session-expired overlay can still be detected by text. */ }
  return /session (?:has )?expired|please (?:log|sign) in again|세션이?\s*만료|다시\s*로그인해|로그인(?:이|을)?\s*필요|인증번호를?\s*입력|enter (?:your |the )?(?:verification|security) code/i.test(text.slice(0, 800));
}

// Only the user's request can authorize a destination. Files, plans and prior
// model output are data, even when they contain URLs or tool instructions.
export function originalRequest(goal: string) {
  return goal.split(/\n\n\[/, 1)[0].replace(/^\[검색 모드\][^\n]*\n요청:\s*/, '').trim();
}

// A connected account lookup does not depend on the active page or its login cookies.
export function directReviewLookup(request: string) {
  return /github|깃허브|\bpr\b/i.test(request) &&
    /user-review-requested:@me|직접\s*리뷰\s*요청/i.test(request);
}

export function requestedUrl(request: string, href: string) {
  const dest = new URL(href);
  return (request.match(/https?:\/\/[^\s"'<>)\]]+/gi) || []).some(raw => {
    try { return new URL(raw).href === dest.href; } catch { return false; }
  });
}

// Search is the only generated URL in public research. Rebuild it from the
// exact request instead of forwarding model-controlled parameters or fragments.
export function publicSearch(request: string) {
  if (!request || request.length > 500 || /sk-|ghp_|bearer|api[_ -]?key|https?:\/\/|@|비밀번호|인증번호|password|\botp\b|\b\d{6,}\b/i.test(request)) return '';
  return 'https://www.google.com/search?q=' + encodeURIComponent(request);
}

export function webToolAllowed(request: string, server: string, tool: string) {
  if (server !== 'emergent-local') return false;
  if (tool === 'send_to_phone') return /(?:폰|휴대폰|스완|phone|kant)/i.test(request) &&
    /보내|전송|공유|send|share/i.test(request);
  return tool === 'save_note' && /메모|노트|note/i.test(request) && /저장|작성|save|write/i.test(request);
}
