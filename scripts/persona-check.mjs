// 내 클론 연동 자가 점검: node scripts/persona-check.mjs (esbuild로 persona.ts를 묶어 가짜 iCloud 폴더로 돌린다)
import { build } from 'esbuild';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-'));
const out = path.join(tmp, 'persona.cjs');
await build({ entryPoints: ['electron/persona.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  // llm.ts가 끌고 오는 electron은 쓰지 않으니 빈 껍데기로
  plugins: [{ name: 'no-electron', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports = new Proxy({}, { get: () => new Proxy(function(){}, { get: () => () => tmpdir, apply: () => tmpdir }) }); const tmpdir = require("os").tmpdir();', loader: 'js' }));
  } }] });
process.env.KANT_PERSONA_DIR = tmp;
const m = await import(out);

await assert.rejects(m.loadPersona(), /KANT를 한 번 열면/);
fs.writeFileSync(path.join(tmp, 'persona.json'), JSON.stringify({
  exportedAt: '2026-12-04T00:00:00Z', system: { write: 'W', think: 'T' }, personaBlock: '[클론] 나',
  nodes: [{ id: 'a', type: 'project', title: '스케이트보드', summary: '주말마다 탐', aliases: '', touched: '2026-12-01T00:00:00Z' }],
  style: [
    { text: '규칙 일반', kind: 'rule', audience: '' }, { text: '규칙 친구', kind: 'rule', audience: '친한 친구' },
    { text: 'ㅇㅋ 낼 봐', kind: 'sample', audience: '친한 친구' }, { text: '네 알겠습니다', kind: 'sample', audience: '' },
  ],
  people: [{ name: '민수', aliases: ['민수형'], relation: '친구', speech: '반말', notes: ['축구'] }],
}));
const p = await m.loadPersona();
const b = m.buildPrompt(p, '스케이트보드를 타러 가자고 문자', '민수 님');
assert.equal(b.audience, '친한 친구');
assert.equal(b.system, 'W');
assert.match(b.user, /\[받는 사람\]\n민수 — 나와 친구 · 말: 반말\n메모: 축구/);
assert.match(b.user, /\[말투\] 규칙 친구/);
assert.match(b.user, /— 친한 친구에게\] ㅇㅋ 낼 봐 \/ 네 알겠습니다/);
assert.match(b.user, /- 스케이트보드 <project>/);

assert.ok(m.teach({ lines: [m.editLine('초안글', '고친글', '친한 친구')], notes: ['나는 아침형'] }));
assert.ok(!m.teach({ lines: [{ text: 'x', kind: 'rule' }] }), 'rule은 맥이 못 바꾼다');
const inbox = fs.readdirSync(path.join(tmp, 'inbox'));
assert.equal(inbox.length, 1);
assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(tmp, 'inbox', inbox[0]), 'utf8')).add), ['lines', 'notes']);
assert.match(m.buildPrompt(await m.loadPersona(), '아무거나').user, /고친 쪽처럼 쓴다\]\n초안:\n초안글\n→ 내가 고친 글:\n고친글/);
const st = await m.personaStatus();
assert.equal(st.ok && st.pending, 1);
fs.rmSync(tmp, { recursive: true });
console.log('persona-check ok');
