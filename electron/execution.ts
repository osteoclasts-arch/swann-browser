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
  if (p.risk !== undefined && p.risk !== 'low' && p.risk !== 'high') throw Error('잘못된 위험 등급');
  switch (p.action) {
    case 'done':
      required(p.summary, 'summary');
      break;
    case 'navigate':
    case 'newTab':
      required(p.url, 'url');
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
    case 'batch':
      if (!Array.isArray(p.steps) || !p.steps.length || p.steps.length > 5)
        throw Error('일괄 실행은 1~5개 동작만 가능합니다.');
      for (const sub of p.steps) {
        if (
          !['type', 'click', 'select', 'wait', 'pressKey'].includes(sub.action) ||
          sub.submit ||
          (sub.action === 'pressKey' && /^(enter|return)$/i.test(sub.key || ''))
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
