// 내 클론(KANT 앱의 두뇌·말투)을 이 브라우저에서 그대로 쓴다.
// 폰이 iCloud Drive의 KANT 폴더에 persona.json을 쓰고(앱이 켜지거나 꺼질 때), 여기서 배운 것은 inbox/swann-*.json으로
// 폰에 돌려보낸다(폰이 다음에 켜질 때 더하고 지운다). 서버를 거치지 않는다. 초안 프롬프트는 KANT AsMe.prompt와 같은 순서·문구.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { callLLM } from './llm';

const DIR = process.env.KANT_PERSONA_DIR || path.join(os.homedir(), 'Library/Mobile Documents/iCloud~kr~junsik~kant/Documents');
const FILE = path.join(DIR, 'persona.json');
const INBOX = path.join(DIR, 'inbox');

export interface StyleLine { text: string; kind: string; audience?: string; at?: string }
interface Node { id: string; type: string; title: string; summary: string; evidence?: string; aliases?: string; touched?: string }
interface Person { name: string; aliases?: string[]; relation?: string; speech?: string; notes?: string[] }
interface Persona {
  exportedAt: string;
  system: { write: string; think: string };
  personaBlock: string;
  nodes: Node[];
  style: StyleLine[];
  people: Person[];
}

export type PersonaStatus =
  | { ok: true; exportedAt: string; nodes: number; samples: number; people: number; pending: number }
  | { ok: false; error: string };

// "민수 님", "민수씨", "민수"는 같은 사람(KANT PeopleCore.normalize)
export const normalize = (s: string) => {
  let t = s.toLowerCase().replace(/\s/g, '');
  for (const x of ['님', '씨']) if (t.endsWith(x) && t.length > x.length) { t = t.slice(0, -x.length); break; }
  return t;
};

// KANT StyleLine.audience(for:)
export const audienceFor = (relation?: string) =>
  ['친구', '연인', '가족'].includes(relation ?? '') ? '친한 친구'
  : relation === '선후배' ? '친한 형·선배'
  : ['동료', '아는 사이'].includes(relation ?? '') ? '처음 보는 사람·업무'
  : '';

// KANT BrainRecall.search: 제목·별칭 일치 3점, 요약 1점, 3점 이상만
export function search(text: string, nodes: Node[], limit: number): Node[] {
  const words = text.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
  const keys = [...new Set(words.flatMap((w) => [w, w.slice(0, -1), w.slice(0, -2)].filter((k) => k.length >= 2)))].map((k) => k.toLowerCase());
  if (!keys.length) return [];
  return nodes
    .map((n) => {
      const head = `${n.title}|${n.aliases ?? ''}`.toLowerCase(), body = (n.summary ?? '').toLowerCase();
      return { n, s: keys.reduce((s, k) => s + (head.includes(k) ? 3 : 0) + (body.includes(k) ? 1 : 0), 0) };
    })
    .filter((x) => x.s >= 3)
    .sort((a, b) => b.s - a.s || (b.n.touched ?? '').localeCompare(a.n.touched ?? ''))
    .slice(0, limit)
    .map((x) => x.n);
}

// KANT StyleLine.samples: 그 관계에 보낸 말 먼저, 다음 일반 표본, 10개 미만이면 KANT에 친 말로 채운다
export function samples(style: StyleLine[], n: number, audience = ''): string[] {
  const mine = style.filter((l) => l.kind === 'sample');
  const out = audience ? mine.filter((l) => l.audience === audience).slice(-n).map((l) => l.text) : [];
  out.push(...mine.filter((l) => !l.audience).slice(-Math.max(0, n - out.length)).map((l) => l.text));
  if (out.length < 10) out.push(...style.filter((l) => l.kind === 'sent').slice(-(n - out.length)).map((l) => l.text));
  return out;
}

const rule = (style: StyleLine[], audience: string) => {
  const rules = style.filter((l) => l.kind === 'rule' && !l.text.startsWith('['));
  return (rules.find((l) => audience && l.audience === audience) ?? rules.find((l) => !l.audience))?.text;
};

const sh = (cmd: string, args: string[]) => new Promise<void>((r) => execFile(cmd, args, () => r()));

// 폰이 아직 가져가지 않은(inbox에 남은) 이 맥의 배움. 스냅샷에는 아직 없으니 초안에 더해 쓴다.
// shortcut: 폰이 inbox 파일을 지우고 새 persona.json을 쓰기까지 몇 초는 그 줄이 빠진다. 문제 되면 보낸 줄을 로컬에도 둔다.
function pendingLines(): StyleLine[] {
  try {
    return fs.readdirSync(INBOX)
      .filter((f) => /^swann-.*\.json$/.test(f))
      .flatMap((f) => {
        try { return (JSON.parse(fs.readFileSync(path.join(INBOX, f), 'utf8')).add?.lines ?? []) as StyleLine[]; } catch { return []; }
      });
  } catch { return []; }
}

export async function loadPersona(): Promise<Persona> {
  if (!fs.existsSync(FILE)) {
    // "Mac 저장 공간 최적화"로 내려받지 않은 채 자리표시자만 있을 수 있다
    if (fs.existsSync(path.join(DIR, '.persona.json.icloud'))) {
      await sh('brctl', ['download', FILE]);
      for (let i = 0; i < 20 && !fs.existsSync(FILE); i++) await new Promise((r) => setTimeout(r, 500));
    }
    if (!fs.existsSync(FILE)) {
      throw new Error('아직 폰의 클론을 받지 못했어요. 아이폰에서 KANT를 한 번 열면(같은 Apple ID·iCloud Drive 켬) 여기로 넘어와요.');
    }
  }
  const p = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Persona;
  p.style = [...(p.style ?? []), ...pendingLines()];
  return p;
}

export async function personaStatus(): Promise<PersonaStatus> {
  try {
    const p = await loadPersona();
    return { ok: true, exportedAt: p.exportedAt, nodes: p.nodes.length, samples: p.style.filter((l) => l.kind === 'sample').length, people: p.people.length, pending: pendingLines().length };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** KANT AsMe.prompt 그대로. `to`가 사람 목록에 있으면 그 관계의 말투를 먼저 따른다. */
export function buildPrompt(p: Persona, request: string, to = '') {
  const person = to ? p.people.find((x) => [x.name, ...(x.aliases ?? [])].some((n) => normalize(n) === normalize(to))) : undefined;
  const audience = audienceFor(person?.relation);
  const related = search(`${request} ${to}`, p.nodes, 10).map(
    (n) => `- ${n.title} <${n.type}>: ${n.summary}` + (n.evidence ? ` — 내가 한 말: “${n.evidence}”` : '')
  );
  const ss = samples(p.style, 40, audience);
  const edits = p.style.filter((l) => l.kind === 'edit').slice(-3).map((l) => l.text);
  const user = [`[쓸 글] ${request}`];
  if (to) {
    // shortcut: KANT BrainPeople.prepare의 모임·일정·공개 범위는 폰에만 있어 관계·말·메모만 쓴다
    user.push(
      '[받는 사람]\n' +
        (person
          ? `${person.name} — 나와 ${person.relation || '?'} · 말: ${person.speech || '?'}` + (person.notes?.length ? `\n메모: ${person.notes.join(' / ')}` : '')
          : `${to} (사람 목록에 없음)`)
    );
  }
  user.push(p.personaBlock);
  user.push('[관련 기억]\n' + (related.length ? related.join('\n') : '(없음)'));
  user.push('[말투] ' + (rule(p.style, audience) ?? '(측정된 규칙 없음)'));
  user.push(`[내가 실제로 보낸 말${audience ? ` — ${audience}에게` : ''}] ` + (ss.length ? ss.join(' / ') : '(아직 없음)'));
  if (edits.length) user.push('[내가 초안을 고친 예 — 고친 쪽처럼 쓴다]\n' + edits.join('\n\n'));
  return { system: p.system.write, user: user.join('\n\n'), audience, person: person?.name ?? to };
}

export async function draftAsMe(request: string, to = '') {
  const p = await loadPersona();
  const b = buildPrompt(p, request, to);
  const text = (await callLLM(b.system, b.user, { operation: 'complete', label: '내 말투 초안' })).trim();
  if (!text) throw new Error('글을 만들지 못했어요');
  const thin = samples(p.style, 10).length < 10;
  return { text, to: b.person, audience: b.audience, thin };
}

/** 여기서 배운 것을 폰으로: 말투 줄(초안→고친 글 등)은 바로 더하고, notes는 폰의 학습기가 두뇌에 정리한다. */
export function teach(add: { lines?: StyleLine[]; notes?: string[] }) {
  const lines = (add.lines ?? []).filter((l) => ['edit', 'sample', 'sent', 'formal'].includes(l.kind) && l.text?.trim());
  const notes = (add.notes ?? []).filter((n) => n?.trim());
  if (!lines.length && !notes.length) return false;
  fs.mkdirSync(INBOX, { recursive: true });
  const name = `swann-${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 6)}.json`;
  const tmp = path.join(DIR, `.${name}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ add: { lines, notes } }));
  fs.renameSync(tmp, path.join(INBOX, name)); // 폰이 반쯤 쓴 파일을 읽지 않게
  return true;
}

export const editLine = (draft: string, final: string, audience = ''): StyleLine => ({
  text: `초안:\n${draft}\n→ 내가 고친 글:\n${final}`, // KANT BrainWriter.learn과 같은 모양
  kind: 'edit',
  audience,
});
