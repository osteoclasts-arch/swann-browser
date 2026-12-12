// Exercise the packaged background loop without calling an external LLM.
// Run only through verify-museum.cjs's temporary profile.
const { once } = require('node:events');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const policy = require('./policy.cjs');
function planner(kind) {
  const solver = policy(kind);
  solver.next();
  let pending, filter;
  const quotes = [];
  return (prompt) => {
    const [excerpt, refs] = prompt.split('본문 발췌').at(-1).split('상호작용 요소');
    if (
      quotes.length &&
      !quotes.every((q) =>
        prompt.split('이 작업에서 확인한 페이지 인용').at(-1).split('이전 실행 기록')[0].includes(q),
      )
    )
      throw Error('Lost evidence');
    const body = excerpt.replace(/\s+/g, ' ');
    const lines = refs.split('\n').slice(1);
    const get = (label) => {
      for (const s of lines) {
        const id = s.match(/^(e\d+) /)?.[1];
        if (!id) break;
        if (s.includes('"' + label + '"')) return id;
      }
    };
    if (!pending) {
      const { value, done } = solver.next(body);
      if (done) return { action: 'done', summary: 'Ticket ' + value };
      pending = value;
    }
    const ref = get(pending.click);
    if (!ref) {
      if (filter) throw Error('Missing after find ' + filter);
      filter = pending.click;
      return { action: 'find', text: filter };
    }
    const steps = Object.entries(pending.fields || {}).map(([key, v]) => {
      const ref = get(key);
      if (!ref) throw Error('Missing ' + key);
      return { action: 'type', ref, text: String(v) };
    });
    pending = filter = null;
    const click = { action: 'click', ref };
    const fact = body.match(/Space \d+ Arrival \d+ Cost \d+ Code \w+|Invoice \w+ Amount -?\d+/)?.[0];
    if (fact) quotes.push(fact);
    return { ...(steps.length ? { action: 'batch', steps: [...steps, click] } : click), quote: fact };
  };
}
module.exports = async function agentTrials(cmd, begin) {
  let decide, actions, error;
  const server = http.createServer(async (req, res) => {
    if (
      req.method !== 'POST' ||
      req.url !== '/api/chat' ||
      req.headers.origin ||
      req.headers.host !== '127.0.0.1:' + server.address().port
    )
      return res.writeHead(404).end();
    let plan = { suggestions: [] };
    try {
      let data = '';
      for await (const c of req) data += c;
      const message = JSON.parse(data).messages.at(-1).content;
      if (message.includes('현재 단계:')) {
        plan = { thought: '검증', risk: 'low', ...decide(message) };
        actions.push(plan.action);
      }
    } catch (e) {
      error = e.message;
      plan = { action: 'done', summary: 'invalid' };
    }
    res.end(JSON.stringify({ message: { content: JSON.stringify(plan) }, done: true }) + '\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    fs.writeFileSync(
      path.join(process.env.EMERGENT_HOME, 'config.json'),
      JSON.stringify({
        provider: 'ollama',
        model: 'fixture',
        ollamaUrl: 'http://127.0.0.1:' + server.address().port,
      }),
    );
    let failures = 0;
    for (const n of [0, 1, 2, 3, 4, 5, 6])
      for (const kind of ['reroute', 'audit']) {
        const { url, site } = begin(kind, n);
        decide = planner(kind);
        actions = [];
        error = null;
        const start = performance.now();
        const goal =
          kind === 'reroute'
            ? '납기, 용량, 예산을 만족하는 가장 저렴한 두 업체를 찾고 마감 시 새 조건으로 다시 계산하세요. 대안이 없으면 보류하세요.'
            : '연결된 원장의 중복 전표는 한 번만 세고 정정과 추가 공제를 반영해 미리보기까지 확인하세요.';
        const result = await cmd('exec', { url, goal, maxSteps: 40 });
        const ms = Math.round(performance.now() - start);
        const ok = !!(result.ok && !error && site.valid(result.result.match(/Ticket (\w+)/)?.[1]));
        if (!ok) failures++;
        console.log(
          JSON.stringify({
            n,
            kind,
            app: 'swann-loop',
            ok,
            ms,
            steps: actions.length,
            finds: actions.filter((a) => a === 'find').length,
            batches: actions.filter((a) => a === 'batch').length,
            trace: site.trace,
            error: error || (!ok ? result.result.slice(0, 150) : undefined),
          }),
        );
        if (failures >= 2) throw Error('Repeated failure');
      }
    assert.equal(failures, 0);
  } finally {
    server.close();
  }
};
