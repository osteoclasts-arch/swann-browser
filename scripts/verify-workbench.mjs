import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
export default async function verify({ store, webAgent, tmpHome, require }) {
  const { SITE_TOOLS, mergeReviewed } = require(path.join(tmpHome, 'compiled/site-tools.js'));
  const { workGuide } = require(path.join(tmpHome, 'compiled/work-guides.js'));
  const tool = (name) => SITE_TOOLS.find((t) => t.name === name);
  for (const [goal, word] of [
    ['포스터 디자인', 'poster_draft'],
    ['SaaS 비교', 'compare_quotes'],
    ['논문 요약', '대조군'],
    ['내 일정', 'schedule_gaps'],
    ['입을 옷', '시간별'],
    ['평면도', '실측값'],
    ['깃허브 PR', 'headRefOid'],
    ['환불', 'reportaproblem'],
    ['스터디 준비', '공지 초안'],
  ])
    assert.ok(workGuide(goal).includes(word), goal);
  assert.equal(workGuide('검색\n\n[사용자가 첨부한 파일 내용] 병합'), '');
  for (const word of ['병합', '환불', '예약하기', '공지하기', 'Refund', 'Merge pull request'])
    assert.ok(webAgent.SENSITIVE_ACTION_RE.test(word));
  const gaps = {
    from: '13:00',
    until: '16:00',
    minutes: 42,
    busy: [
      ['15:40', '16:00'],
      ['13:00', '13:20'],
      ['13:15', '14:30'],
      ['14:30', '14:45'],
    ],
  };
  assert.deepEqual(JSON.parse(await tool('schedule_gaps').run(gaps)), [
    { from: '14:45', until: '15:40', minutes: 55 },
  ]);
  await assert.rejects(tool('schedule_gaps').run({ ...gaps, until: '24:66' }));
  const options = [
    { name: 'A', price: 19000, fee: 0, units: 2, eligible: false },
    { name: 'B', price: 25000, fee: 0, units: 2, eligible: true },
    { name: 'C', price: 21000, fee: 0, units: 2 },
  ];
  const rank = async (budget) => JSON.parse(await tool('compare_quotes').run({ budget, options }));
  assert.deepEqual(
    (await rank(60000)).filter((o) => o.recommendable).map((o) => o.name),
    ['B'],
  );
  assert.ok(!(await rank(49000)).some((o) => o.recommendable));
  const args = { repo: 'example/repo', number: 22, head: 'a'.repeat(40), method: 'squash' };
  const calls = [];
  const fake = async (cmd) => {
    calls.push(cmd);
    return JSON.stringify({
      state: calls.length === 4 ? 'MERGED' : 'OPEN',
      headRefOid: args.head,
      mergeable: 'MERGEABLE',
    });
  };
  await assert.rejects(mergeReviewed({ ...args, head: 'b'.repeat(40) }, fake), /커밋/);
  assert.equal(calls.length, 1);
  calls.length = 0;
  await assert.rejects(
    mergeReviewed(args, (cmd) => (cmd[1] === 'checks' ? Promise.reject(Error('CI failed')) : fake(cmd))),
    /CI failed/,
  );
  assert.equal(calls.length, 1);
  calls.length = 0;
  assert.equal(JSON.parse(await mergeReviewed(args, fake)).state, 'MERGED');
  assert.deepEqual(calls[2].slice(-2), ['--match-head-commit', args.head]);
  const original = globalThis.fetch,
    home = process.env.HOME;
  process.env.HOME = tmpHome;
  try {
    store.saveLLMConfig({ provider: 'ollama', model: 'fixture', ollamaUrl: 'http://fixture.invalid' });
    const prompts = [],
      plans = [],
      permissions = [];
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), 'http://fixture.invalid/api/chat');
      prompts.push(JSON.parse(init.body).messages.at(-1).content);
      return Response.json({
        message: { content: JSON.stringify({ thought: 'check', ...plans.shift() }) },
        done: true,
      });
    };
    const run = (goal) =>
      webAgent.runWebAgentLoop(
        goal,
        6,
        {
          getActiveTab: () => null,
          listTabs: () => [],
          requestPermission: async (req) => {
            permissions.push(req);
            return 'deny';
          },
        },
        () => {},
        { askUser: async () => '7명 6만원' },
      );
    plans.push({ action: 'siteTool', toolName: 'pr_merge', args });
    assert.equal((await run('깃허브 PR 승인 후 병합')).ok, false);
    assert.match(permissions[0].title, /example\/repo #22/);
    plans.push(
      { action: 'ask', question: '몇 명인가요?' },
      { action: 'siteTool', toolName: 'compare_quotes', args: { budget: 60000, options } },
      { action: 'done', summary: '초안' },
    );
    assert.equal((await run('이번 주 스터디 준비')).ok, true);
    assert.match(prompts.at(-1), /7명 6만원/);
    assert.match(prompts.at(-1), /50000/);
    const poster = tool('poster_draft'),
      room = tool('room_draft');
    assert.equal(poster.risk, 'high');
    assert.equal(room.risk, 'high');
    await poster.run({
      title: '물의 결',
      subtitle: '독립 출판의 밤',
      when: '12월 13일 20시',
      where: '한강 기록실 B홀',
      tone: 'ink',
    });
    const rooms = [
      { name: '거실', x: 0, y: 5, w: 60, h: 90 },
      { name: '주방', x: 60, y: 5, w: 40, h: 90 },
    ];
    await room.run({ rooms, note: '미확인 영역은 생략 · 비율은 예시' });
    await assert.rejects(room.run({ rooms: [rooms[0], rooms[0]], note: '겹침' }));
    const dir = path.join(tmpHome, 'Downloads/Swann');
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      assert.match(fs.readFileSync(file, 'utf8'), /^<svg/);
      if (process.env.SWANN_SAMPLE_DIR)
        fs.copyFileSync(file, path.join(process.env.SWANN_SAMPLE_DIR, name.split('-')[0] + '.svg'));
    }
    assert.equal(fs.readdirSync(dir).length, 2);
    await poster.run({ title: '<script>', subtitle: '&', when: 'today', where: 'test' });
    for (const name of fs.readdirSync(dir))
      assert.doesNotMatch(fs.readFileSync(path.join(dir, name), 'utf8'), /<script>/i);
  } finally {
    globalThis.fetch = original;
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
    store.saveLLMConfig({ provider: 'demo', model: 'built-in-demo' });
  }
  console.log(
    '✓ 25. Work routing, calendar, eligibility, approvals, SHA checks, SVG files and study follow-up',
  );
}
