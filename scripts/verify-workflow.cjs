// SWANN_WORKFLOW=books|venue node scripts/verify-museum.cjs
// Interactive test: supply one JSON action per prompt on stdin. No paid provider.
const http = require('node:http');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

module.exports = async ({ win, click, wait }) => {
  await wait('.firstGuest:enabled');
  await click('.firstSkip');
  await wait('.tab-pill.active');
  const { port, token, pid } = JSON.parse(
    fs.readFileSync(path.join(os.homedir(), '.swann-browser/agent.json')),
  );
  assert.equal(pid, process.pid);
  const model = 'interactive';
  const input = require('node:readline').createInterface({ input: process.stdin, terminal: false });
  const lines = input[Symbol.asyncIterator]();
  const prompts = [];
  const planner = http.createServer(async (req, res) => {
    if (
      req.method !== 'POST' ||
      req.url !== '/api/chat' ||
      req.headers.origin ||
      req.headers.host !== '127.0.0.1:' + planner.address().port
    )
      return res.writeHead(404).end();
    try {
      let data = '';
      for await (const chunk of req) data += chunk;
      const prompt = JSON.parse(data).messages.at(-1).content;
      if (!prompt.includes('현재 단계:')) {
        return res.end(JSON.stringify({ message: { content: '{"suggestions":[]}' }, done: true }) + '\n');
      }
      prompts.push(prompt);
      console.log(prompt.split('사용 가능한 MCP 도구')[0].trim());
      if (prompt.includes('이 작업에서 확인한 페이지 인용'))
        console.log(prompt.split('이 작업에서 확인한 페이지 인용').at(1).split('이전 실행 기록')[0]);
      console.log(prompt.split('이전 실행 기록').at(1) || '', 'NEXT JSON');
      const { value, done } = await lines.next();
      if (done) throw Error('No action');
      const action = JSON.parse(value);
      res.end(JSON.stringify({ message: { content: JSON.stringify(action) }, done: true }) + '\n');
    } catch (e) {
      console.error(e.message);
      res.writeHead(400).end();
    }
  });
  planner.listen(0, '127.0.0.1');
  await once(planner, 'listening');
  fs.writeFileSync(
    path.join(process.env.EMERGENT_HOME, 'config.json'),
    JSON.stringify({ provider: 'ollama', model, ollamaUrl: 'http://127.0.0.1:' + planner.address().port }),
  );
  const start = performance.now();
  const time = () => ((performance.now() - start) / 1000).toFixed(1);
  const send = win.webContents.send.bind(win.webContents);
  const actions = [];
  win.webContents.send = (channel, ...args) => {
    if (channel === 'web:jobProgress') {
      const { step, currentUrl } = args[0];
      if (step.status !== 'running' || step.action === 'thinking') {
        actions.push({ step, currentUrl });
        console.log(
          time(),
          step.step,
          step.action,
          step.status,
          currentUrl,
          step.status === 'error' ? step.detail : '',
        );
      }
    }
    return send(channel, ...args);
  };
  async function execute(url, goal) {
    console.log('START', model, url);
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/v1', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token },
        body: JSON.stringify({ cmd: 'exec', goal, url }),
        signal: AbortSignal.timeout(540000),
      });
      const out = await res.json();
      console.log('END', time(), JSON.stringify(out));
      assert.ok(out.ok && out.result.ok);
      return out.result.result;
    } finally {
      input.close();
      planner.close();
      win.webContents.send = send;
    }
  }
  if (process.env.SWANN_WORKFLOW === 'books') {
    const answer = await execute(
      'https://books.toscrape.com/catalogue/category/books/travel_2/index.html',
      '이 서점 Travel 카테고리의 책 수와 최저가, 최고가 책을 찾아. 각각 상세 페이지를 실제로 열어 제목, 가격, UPC를 확인하고 가격 차이를 계산해서 한 번에 보고해 줘. 이 사이트에서 읽기만 하고 장바구니나 외부 도구는 사용하지 마.',
    );
    assert.match(answer, /11/);
    for (const term of [
      '366a236aa1ea6f07',
      '9e60929f521fa280',
      '23.21',
      '56.88',
      '33.67',
      'The Road to Little',
      'A Year in Provence',
    ])
      assert.ok(answer.includes(term), term);
    for (const suffix of ['_277/index.html', '_421/index.html']) {
      assert.ok(
        actions.some((a) => a.currentUrl?.endsWith(suffix)),
        suffix,
      );
    }
    assert.ok(
      prompts.at(-1).includes('366a236aa1ea6f07') && prompts.at(-1).includes('9e60929f521fa280'),
      'carry the first UPC as a literal quote',
    );
    console.log('PASS both details, prices, identifiers and difference');
    return;
  }
  if (process.env.SWANN_WORKFLOW === 'venue') {
    const code = 'SW-' + require('node:crypto').randomBytes(4).toString('hex');
    const visits = [];
    const server = http.createServer((req, res) => {
      const { pathname, searchParams } = new URL(req.url, 'http://localhost');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (pathname === '/')
        return res.end(`<h1>워크숍 공간 비교</h1>
        대관료는 시간당, 장비료는 하루 한 번입니다. 모두 부가세 포함입니다.
        <p>온실 · 6명 · 시간당 20000원 · 장비료 0원 <a href="/green">온실 견적</a></p>
        <p>누각 · 10명 · 시간당 31000원 · 장비료 12000원 <a href="/nu">누각 견적</a></p>
        <p>정원 · 8명 · 시간당 35000원 · 장비료 10000원 <a href="/garden">정원 견적</a></p>
        <p>서재 · 12명 · 시간당 29000원 · 장비료 25000원 <a href="/library">서재 견적</a></p>`);
      if (['/green', '/nu', '/garden', '/library'].includes(pathname)) {
        const room = { '/green': '온실', '/nu': '누각', '/garden': '정원', '/library': '서재' }[pathname];
        visits.push(room);
        return res.end(`<h1>${room} 견적</h1>
          ${
            pathname === '/nu'
              ? '방금 마감되었습니다. 다른 공간을 골라주세요.'
              : `
            <label>행사명 <input placeholder="행사명"></label>
            <label>인원 <input type="number" placeholder="인원"></label>
            <label>대관 시간 <select><option>선택</option><option value="1">1시간</option><option value="3">3시간</option></select></label>
            <button type="button" onclick="preview(this)">견적 미리보기</button>
            <script>function preview(btn){
              btn.ariaBusy='true';btn.textContent='계산 중';
              const fields = document.querySelectorAll('input,select');
              const params = new URLSearchParams({room:'${room}',title:fields[0].value,people:fields[1].value,hours:fields[2].value});
              setTimeout(()=>location.href='/preview?'+params,450)
            }</script>`
          }
          <a href="/">공간 비교로 돌아가기</a>`);
      }
      if (pathname === '/preview') {
        const fields = Object.fromEntries(searchParams);
        visits.push(fields);
        console.log('PREVIEW', fields);
        if (
          fields.room === '서재' &&
          fields.title === '물과 빛' &&
          fields.people === '8' &&
          fields.hours === '3'
        )
          return res.end(
            '<h1>서재 견적 미리보기</h1>물과 빛 · 8명 · 3시간 · 총 112,000원 · 견적번호 ' + code,
          );
        return res.end('조건을 다시 확인하세요. <a href="/">공간 비교로 돌아가기</a>');
      }
      res.writeHead(404).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const answer = await execute(
        'http://127.0.0.1:' + server.address().port + '/',
        '이 사이트에서 8명 3시간 워크숍에 장비료 포함 11만 5천원 이하인 가장 저렴한 공간을 찾아. 마감되면 다음으로 저렴한 곳으로 바꿔. 행사명은 물과 빛. 인원과 대관 시간도 채워 견적 미리보기까지 진행해. 최종 공간, 총액, 견적번호와 처음 선택한 곳이 안 된 이유를 알려줘. 실제 예약은 하지 마. 이 사이트 안에서만 진행해.',
      );
      assert.deepEqual(
        visits.filter((v) => typeof v === 'string'),
        ['누각', '서재'],
      );
      assert.equal(visits.filter((v) => typeof v === 'object').length, 1);
      assert.ok(answer.includes(code));
      assert.match(answer.replaceAll(',', ''), /112000|11만\s*2천/);
      assert.match(answer, /서재/);
      assert.match(answer, /마감|매진/);
      assert.ok(!prompts.some((p) => p.includes('방금 직전과 동일한 행동')));
      assert.ok(prompts.some((p) => p.includes('방금 마감되었습니다.') && p.includes('서재 견적 행사명')));
      assert.ok(!prompts.some((p) => p.includes('invented-evidence')));
      assert.ok(actions.some(({ step }) => step.status === 'error' && step.detail.includes('옵션이 없거나')));
      assert.ok(prompts.some((p) => p.includes('selected="3시간"')));
      console.log('PASS venue, fallback, fields, amount and unique reference');
    } finally {
      server.close();
    }
    return;
  }
  throw Error('Choose a workflow');
};
