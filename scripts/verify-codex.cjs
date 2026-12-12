// Temporary Electron profile, only the Codex child is simulated. No network or real credentials.
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { EventEmitter } = require('node:events');
module.exports = async function ({ click, wait, run }) {
  const cp = require('node:child_process');
  const original = cp.spawn;
  const sent = [];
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
      if (method === 'thread/start') {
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
    const send = () => run("window.emergent.web.runAgentBackground('자료 정리', 1, '', true)");
    assert.equal((await send()).ok, true);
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
    const result = await run("window.emergent.codex.account('logout')");
    assert.equal(result.state, 'out');
    console.log('PASS Work UI, quota, plan, foreground, background, no API fallback, interrupt and logout');
  } finally {
    cp.spawn = original;
  }
};
