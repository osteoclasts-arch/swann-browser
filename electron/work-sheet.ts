import { documentLink } from './public-navigation';
import { randomUUID } from 'node:crypto';
import type { WorkRow, WorkSheet, WorkSheetInput } from '../shared/types';

export function prepareSheet(input: WorkSheetInput): WorkSheet {
  const { mode, name, instruction, model, calls, urls } = input;
  if (
    !['scan', 'work','project'].includes(mode) ||
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 80 ||
    typeof instruction !== 'string' ||
    !instruction.trim() ||
    instruction.length > (mode === 'scan' ? 160 : 2000) ||
    !Array.isArray(urls) ||
    !urls.length ||
    urls.length > 600 ||
    !Number.isInteger(calls) ||
    calls < 1 ||
    calls > 200 ||
    (model !== undefined && (typeof model !== 'string' || !/^[\w.-]{0,100}$/.test(model)))
  )
    throw Error('이름, 지시, 모델, 주소(1~600개)와 호출 한도(1~200)를 확인하세요.');
  const targets = new Set(
    urls.map((raw) => {
      if (typeof raw !== 'string' || raw.length > 2048) throw Error('주소가 올바르지 않습니다.');
      const url = new URL(raw);
      if (!/^https?:$/.test(url.protocol) || url.username || url.password)
        throw Error('웹 주소만 사용할 수 있습니다.');
      return url.href;
    }),
  );
  if(mode==='project'){
    if(!Array.isArray(input.roles)||input.roles.length!==urls.length||input.roles.some(r=>typeof r!=='string'||!r.trim()||r.length>180)||
      targets.size!==urls.length||targets.size<2||targets.size>8||model===undefined||
      [...targets].some(href=>!documentLink(href,href)||!/^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(new URL(href).hostname)||/\.(local|internal|localhost)$/i.test(new URL(href).hostname)))
      throw Error('서로 다른 공개 HTTPS 주소 2~8개, 자료별 역할, ChatGPT 모델을 확인하세요.');
  }
  return {
    id: randomUUID(),
    name: name.trim(),
    mode,
    instruction: instruction.trim(),
    model,
    calls,
    used: 0,
    rows: Array.from(targets, (url,i) => ({ url, status: 'pending', note: '', ...(mode==='project'?{role:input.roles![i].trim()}:{}) })),
    reason: '실행 전 검토',
    running: false,
  };
}

export function recoverSheet(sheet: WorkSheet) {
  if (!sheet.running) return;
  sheet.running = false;
  sheet.reason = '이전 실행이 중단됐습니다. 미시작 항목만 이어서 진행합니다.';
  for (const row of sheet.rows)
    if (row.status === 'running') {
      row.status = sheet.mode === 'work' ? 'review' : 'pending';
      row.note = '중단된 항목 · 원본 확인 필요';
    }
}

export type Outcome = Pick<WorkRow, 'note' | 'status'>;
export function scanText(text: string, term: string): Outcome {
  const body = text.replace(/\s+/g, ' ').trim();
  if (!body) return { status: 'review', note: '표시된 본문이 없습니다.' };
  const at = body.indexOf(term.replace(/\s+/g, ' ').trim());
  return at < 0
    ? { status: 'absent', note: '표시된 본문 ' + body.length + '자에서 0건' }
    : { status: 'found', note: body.slice(Math.max(0, at - 65), at + term.length + 65) };
}

// Checkpoint before dispatch. A crash during an external action must never replay that item.
export async function runSheet(
  sheet: WorkSheet,
  save: () => void,
  execute: (url: string, beforeModel: () => void) => Promise<Outcome>,
  stopped: () => boolean,
) {
  if (sheet.running) throw Error('이미 실행 중입니다.');
  sheet.running = true;
  sheet.reason = '';
  const beforeModel = () => {
    if (stopped() || sheet.used >= sheet.calls) throw Error('모델 호출 한도 또는 중지 요청으로 멈췄습니다.');
    sheet.used++;
    save();
  };
  const worker = async () => {
    while (!stopped() && !sheet.reason) {
      const row = sheet.rows.find((r) => r.status === 'pending');
      if (!row) return;
      if (sheet.mode === 'work' && sheet.used >= sheet.calls) {
        sheet.reason = '호출 한도 도달 · 미시작 항목 보존';
        return;
      }
      row.status = 'running';
      save();
      try {
        const result = await execute(row.url, beforeModel);
        row.status = result.status;
        row.note = result.note.slice(0, 2400);
      } catch (e) {
        row.status = 'review';
        row.note = String(e).slice(0, 300);
      }
      row.updated = new Date().toISOString();
      if (sheet.mode === 'work' && row.status === 'review')
        sheet.reason = '결과 확인 필요 · 자동 재시도하지 않습니다.';
      save();
    }
  };
  try {
    const results = await Promise.allSettled(sheet.mode === 'scan' ? [worker(), worker()] : [worker()]);
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
    if (stopped()) sheet.reason = '중지됨';
    else if (!sheet.reason) sheet.reason = '실행 종료 · 결과와 보류 항목을 확인하세요.';
  } finally {
    if (sheet.rows.some((r) => r.status === 'running')) recoverSheet(sheet);
    sheet.running = false;
    save();
  }
}
