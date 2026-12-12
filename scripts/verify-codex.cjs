// Temporary Electron profile, only the Codex child is simulated. No network or real credentials.
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
module.exports = async function ({ click, wait, run }) {
  const cp = require('node:child_process');
  const original = cp.spawn;
  const sent = [];
  const models = [];
  let used = 30,
    turns = 0,
    mode = 'chatgpt',
    blocked = false;
  const spawn = (bin, args, opts) => {
    if (args?.[0] !== 'app-server') return original(bin, args, opts);
    assert.equal(opts.env.OPENAI_API_KEY, undefined);
    assert.equal(opts.env.CODEX_HOME, require('node:path').join(process.env.EMERGENT_HOME, 'codex-work'));
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      kill() {},
    });
    const emit = (obj) => child.stdout.write(JSON.stringify(obj) + '\n');
    child.stdin.on('data', (chunk) => {
      const { id, method, params } = JSON.parse(String(chunk));
      sent.push(method);
      if (id === undefined) return;
      let result = {};
      if (method === 'account/read')
        result = { account: mode ? { type: mode, planType: 'plus', email: 'private@example.test' } : null };
      if (method === 'account/logout') mode = null;
      if (method === 'account/rateLimits/read')
        result = {
          rateLimits: { secondary: { usedPercent: used, windowDurationMins: 10080, resetsAt: 1900000000 } },
        };
      if (method === 'model/list') {
        assert.equal(params.includeHidden, false);
        result = params.cursor
          ? {
              data: [{ model: 'second', displayName: 'Second', inputModalities: ['text', 'image'] }],
              nextCursor: null,
            }
          : {
              data: [
                { model: 'first', displayName: 'First', isDefault: true },
                { model: 'secret', hidden: true },
              ],
              nextCursor: 'next',
            };
      }
      if (method === 'thread/start') {
        models.push(params.model);
        assert.equal(params.sandbox, 'read-only');
        assert.equal(params.ephemeral, true);
        result = { thread: { id: 'test' + ++turns } };
      }
      if (method === 'turn/start') {
        const threadId = params.threadId;
        result = { turn: { id: 'turn' } };
        const answer = params.input[0].text.includes('계획 이름 한 줄')
          ? {
              title: '검증 계획',
              why: '시험',
              steps: ['내용 확인'],
              where: 'here',
              estimate: '1단계',
              risks: '',
            }
          : { action: 'done', thought: 'ok', summary: 'Codex 작업 확인' };
        if (!blocked)
          setImmediate(() => {
            emit({
              method: 'item/completed',
              params: { threadId, item: { type: 'agentMessage', text: JSON.stringify(answer) } },
            });
            emit({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } });
          });
      }
      emit({ id, result });
    });
    return child;
  };
  cp.spawn = spawn;
  try {
    await click('.firstGuest:enabled');
    await click('.firstSkip');
    await wait('.tab-pill.active');
    await click('.sw-task');
    await click('.site-agent-modes [aria-label="에이전트 모드"] button:last-child');
    await click('.work-account button:nth-of-type(2)');
    await wait('.work-account p');
    assert.match(await run("document.querySelector('.work-account').innerText"), /70%/);
    await wait('.work-model select:enabled');
    assert.deepEqual(
      await run("Array.from(document.querySelector('.work-model select').options,o=>o.value)"),
      ['', 'first', 'second'],
    );
    await run(
      `{const s=document.querySelector('.work-model select');s.value='second';s.dispatchEvent(new Event('change',{bubbles:true}));}`,
    );
    await wait('.work-model select:enabled');
    assert.equal(await run("localStorage.getItem('swann.work.model')"), 'second');
    await run(`{
    const input=document.querySelector('.site-agent-form textarea');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'이 페이지 내용 확인');
    input.dispatchEvent(new Event('input',{bubbles:true}));
   }`);
    await click('.site-submit-btn:enabled');
    await wait('.plan-draft .plan-actions button:enabled:first-child');
    await click('.plan-draft .plan-actions button:first-child');
    await wait('.site-agent-summary:not(.plan-draft)');
    assert.match(await run("document.querySelector('.site-agent-log').innerText"), /Codex 작업 확인/);
    assert.equal(turns, 2);
    assert.deepEqual(models, ['second', 'second']);
    const invalid = await run("window.emergent.web.runAgentBackground('자료 정리',1,'',{model:'secret'})");
    assert.equal(invalid.ok, false);
    assert.equal(turns, 2);
    const send = () => run("window.emergent.web.runAgentBackground('자료 정리', 1, '', {model:'second'})");
    assert.equal((await send()).ok, true);
    assert.equal(models[2], 'second');
    used = 100;
    assert.equal((await send()).ok, false);
    assert.equal(turns, 3);
    used = 20;
    mode = 'apiKey';
    assert.equal((await send()).ok, false);
    assert.equal(turns, 3);
    mode = 'chatgpt';
    blocked = true;
    const running = send();
    for (let i = 0; i < 80 && turns < 4; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    await run('window.emergent.web.stopAgent()');
    assert.equal((await running).ok, false);
    assert.ok(sent.includes('turn/interrupt'));
    blocked = false;
    await run(
      `window.emergent.attach.describe(document.createElement('canvas').toDataURL().split(',')[1],{model:'second'})`,
    );
    assert.equal(models.at(-1), 'second');
    assert.equal(turns, 5);
    const auto = await run("window.emergent.web.runAgentBackground('자료 정리',1,'',{model:''})");
    assert.equal(auto.ok, true);
    assert.equal(models.at(-1), undefined);
    const result = await run("window.emergent.codex.account('logout')");
    assert.equal(result.state, 'out');
    console.log(
      'PASS Work model selection, hidden/unavailable entries, photos, auto, quota, plan, foreground, background, no API fallback, interrupt and logout',
    );
  } finally {
    cp.spawn = original;
  }
};
