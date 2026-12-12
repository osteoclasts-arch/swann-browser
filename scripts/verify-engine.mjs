import assert from 'node:assert/strict';

// Drive the production loop. Only the model and external page boundary are fixtures.
export default async function verifyEngine({ webAgent, store }) {
  const original = globalThis.fetch;
  store.saveLLMConfig({ provider: 'ollama', model: 'fixture', ollamaUrl: 'http://fixture.invalid' });
  const results = [];
  async function check(name, test) {
    try {
      await test();
      results.push([name, true]);
    } catch (e) {
      results.push([name, false, e.message.slice(0, 160)]);
    }
  }
  const done = { action: 'done', summary: '완료' };
  const nav = { action: 'navigate', url: 'https://fixture.invalid/read' };
  const find = { action: 'find', text: '가격' };
  const bad = { action: 'siteTool', toolName: 'nonexistent' };
  let calls, visits, prompts;
  const run = async (plans, options = {}, overrides = {}, goal = '자료 확인') => {
    calls = visits = 0;
    prompts = [];
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), 'http://fixture.invalid/api/chat');
      prompts.push(JSON.parse(init.body).messages.at(-1).content);
      const p = plans[Math.min(calls++, plans.length - 1)];
      const reply = typeof p === 'function' ? await p() : p;
      return Response.json({ message: { content: JSON.stringify({ thought: 'check', ...reply }) } });
    };
    return webAgent.runWebAgentLoop(
      goal,
      10,
      {
        listTabs: () => [],
        getActiveTab: () => null,
        navigateActive: async () => {
          visits++;
        },
        requestPermission: async () => {
          throw Error('unexpected permission');
        },
        ...overrides,
      },
      () => {},
      options,
    );
  };
  try {
    await check('late steering invalidates action', async () => {
      const notes = [];
      const result = await run(
        [
          () => {
            notes.push('이동 말고 요약만');
            return nav;
          },
          done,
        ],
        { takeSteer: () => notes.splice(0) },
      );
      assert.equal(visits, 0);
      assert.ok(result.ok);
      assert.match(prompts.at(-1), /이동 말고 요약만/);
    });
    await check('failed tool cannot report success', async () => {
      const result = await run([bad, done]);
      assert.equal(result.ok, false);
      assert.ok(calls <= 4);
    });
    await check('invalid decision retries before dispatch', async () => {
      assert.ok((await run([{ action: 'not-an-action' }, done])).ok);
      assert.equal(calls, 2);
      assert.match(prompts[1], /JSON/);
    });
    await check('unchanged observation cuts off loop', async () => {
      assert.equal((await run([nav])).ok, false);
      assert.equal(visits, 1);
      assert.ok(calls <= 4);
    });
    await check('cycle across two actions', async () => {
      assert.equal((await run([nav, find, nav, find, nav, find])).ok, false);
      assert.ok(calls <= 6);
    });
    await check('empty answer cannot finish', async () =>
      assert.equal((await run([{ action: 'done', summary: ' ' }])).ok, false),
    );
    await check('malformed batch never dispatches', async () => {
      const result = await run([
        {
          action: 'batch',
          steps: [
            { action: 'wait', ms: 5 },
            { action: 'type', submit: true },
          ],
        },
        done,
      ]);
      assert.ok(!result.steps.some((s) => s.action === 'batch' && s.status === 'done'));
    });
    await check('cancel while provider returns', async () => {
      let stopped = false;
      const result = await run(
        [
          () => {
            stopped = true;
            return nav;
          },
        ],
        { shouldAbort: () => stopped },
      );
      assert.equal(visits, 0);
      assert.equal(result.ok, false);
    });
    await check('recover a transient read by alternate route', async () => {
      const r = await run([bad, nav, done]);
      assert.ok(r.ok);
      assert.equal(visits, 1);
      assert.equal(r.steps[0].status, 'error');
    });
    await check('unsupported quotes never count as complete', async () => {
      const r = await run([{ summary: '답', quotes: ['fabricated'] }], {
        pages: [{ url: 'https://fixture.invalid/', text: 'real' }],
      });
      assert.equal(r.ok, false);
      assert.ok(calls <= 2);
    });
    await check('repair invalid report from existing sources', async () => {
      const r = await run(
        [
          { summary: '답', quotes: ['fake'] },
          { summary: '[1] 답', quotes: ['real'] },
        ],
        { pages: [{ url: 'https://fixture.invalid/', text: 'real' }] },
      );
      assert.ok(r.ok);
      assert.equal(calls, 2);
      assert.match(r.summary, /real/);
    });
    await check('normal completion uses one call', async () => {
      assert.ok((await run([done])).ok);
      assert.equal(calls, 1);
    });
    await check('no web evidence, no success', async () => {
      const r = await run([done], {}, {}, '[검색 모드] 조사');
      assert.equal(r.ok, false);
      assert.equal(calls, 3);
    });
    await check('research never submits forms', async () => {
      const r = await run([{ action: 'type', submit: true, ref: 'e1', text: 'send' }], {}, {}, '[검색 모드] 조사');
      assert.equal(r.ok, false);
      assert.equal(calls, 3);
    });
    await check('missing source is partial', async () => {
      const r = await run([{ summary: '[1] 답', quotes: ['real'] }], {
        pages: [null, { url: 'https://fixture.invalid', text: 'real' }],
      });
      assert.equal(r.ok, false);
      assert.match(r.summary, /불완전/);
    });
    await check('evidence from the wrong source rejected', async () => {
      const r = await run([{ summary: '[1] [2]', quotes: ['blue', 'red'] }], {
        pages: [
          { url: 'https://red.invalid', text: 'red' },
          { url: 'https://blue.invalid', text: 'blue' },
        ],
      });
      assert.equal(r.ok, false);
      assert.equal(calls, 2);
    });
    await check('cancel during verification, no repair', async () => {
      let stopped = false;
      const r = await run(
        [
          () => {
            stopped = true;
            return { summary: '[1]', quotes: ['bad'] };
          },
        ],
        { pages: [{ url: 'https://fixture.invalid', text: 'real' }], shouldAbort: () => stopped },
      );
      assert.equal(r.ok, false);
      assert.equal(calls, 1);
    });
    await check('an external tool cannot be smuggled in a batch', async () => {
      const r = await run([{ action: 'batch', steps: [{ action: 'mcpTool', toolName: 'unknown' }] }]);
      assert.equal(r.ok, false);
      assert.equal(calls, 3);
    });
    console.log('Engine scenarios', results.filter((x) => x[1]).length, '/', results.length);
    const failures = results.filter((x) => !x[1]);
    if (failures.length) console.error(failures);
    assert.equal(failures.length, 0);
  } finally {
    globalThis.fetch = original;
    store.saveLLMConfig({ provider: 'demo', model: 'built-in-demo' });
  }
}
