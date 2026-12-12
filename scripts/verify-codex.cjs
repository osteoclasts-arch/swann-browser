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
        const text = params.input[0].text;
        const answer =
          text.includes('batch-pin-test') ? {action:'batch',steps:[
            {action:'type',ref:'e1',text:'first'},{action:'type',ref:'e2',text:'second'}]} :
          text.includes('public-check') ? {action:'done',summary:'document read',quote:'public-fixture'} :
          text.includes('receipt-check') &&
          text.includes('추가 제출 금지') &&
          text.includes('/success') &&
          text.includes('예약번호 ABC123')
            ? { action: 'done', summary: '예약 확인', quote: '예약번호 ABC123' }
            : text.includes('receipt-check') && text.includes('추가 제출 금지')
              ? { action: 'done', summary: '예약 확인', quote: '가짜 문구' }
              : text.includes('approval-test') || text.includes('receipt-check')
                ? { action: 'click', ref: 'e1', thought: '예약', risk: 'high' }
                : text.includes('isolation-test')
                  ? { action: 'done', summary: 'isolation-ok' }
                  : text.includes('"source":')
                    ? { quote: text.includes('source-one') ? 'source-one' : 'source-two' }
                    : params.input[0].text.includes('계획 이름 한 줄')
                      ? {
                          title: '검증 계획',
                          why: '시험',
                          steps: ['내용 확인'],
                          where: 'here',
                          estimate: '1단계',
                          risks: '',
                        }
                      : params.input[0].text.includes('source-one')
                        ? { summary: 'verified [1] [2]', quotes: ['source-one', 'source-two'] }
                        : { action: 'done', thought: 'ok', summary: 'Codex 작업 확인 **[근거](https://example.org/source)** [불가](javascript:alert) [계정](https://user@example.org)\n|항목|값|\n|---|---:|\n|합계|**12**|' };
        if (!blocked)
          setTimeout(
            () => {
              emit({
                method: 'item/completed',
                params: { threadId, item: { type: 'agentMessage', text: text.includes('make-test-page')?'<html><body>test-page</body></html>':JSON.stringify(answer) } },
              });
              emit({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } });
            },
            text.includes('isolation-test') ? 800 : 0,
          );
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
    assert.deepEqual(await run("Array.from(document.querySelector('.work-model select').options,o=>o.value)"), [
      '',
      'first',
      'second',
    ]);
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
    assert.deepEqual(await run("Array.from(document.querySelectorAll('.site-agent-summary .md a'), a => a.href)"),
      ['https://example.org/source']);
    assert.equal(await run("document.querySelector('.site-agent-summary .md td b')?.innerText"), '12');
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
    await click('.site-agent-modes [aria-label="에이전트 모드"] button:first-child');
    await wait('.work-model select:enabled');
    assert.equal(await run("document.querySelector('.work-model select').value"), 'second');
    await click('.work-step-limit input');
    assert.match(await run("document.querySelector('.work-step-limit').innerText"), /심층 조사/);
    const { app, webContents } = require('electron');
    let loads = 0, leaked = 0;
    const cookies = [];
    const muteChecks = [];
    const observe = (_, wc) => wc.on('did-start-navigation', () => muteChecks.push(wc.isAudioMuted()));
    const server = require('node:http').createServer((req, res) => {
      if (req.url === '/watch') loads++;
      res.setHeader('Content-Type', 'text/html;charset=utf-8');
      if (req.url === '/fields') return res.end(
        '<input oninput="const b=this.nextElementSibling;b.replaceWith(b.cloneNode(true))"><input>');
      if (req.url === '/public') {
        cookies.push(req.headers.cookie || '');
        return res.end('<main>public-fixture</main><img src="/leak"><script>document.body.innerText="Wrong";fetch("/leak")</script>');
      }
      if (req.url === '/leak') leaked++;
      if (req.url === '/missing') {res.statusCode=404;return res.end('not found');}
      if (req.url === '/success')
        return res.end(
          `<main>예약 정보</main><button onclick="document.querySelector('main').textContent='예약번호 ABC123'">예약하기</button>`,
        );
      if (req.url === '/approval')
        return res.end('<main>12월 14일</main><button onclick="document.title=123">예약하기</button>');
      if (req.url === '/empty') return res.end('<video autoplay></video>');
      if (req.url === '/two') {
        res.write('<main>');
        return setTimeout(() => res.end('source-two</main>'), 850);
      }
      res.end(`<main>source-one</main><video></video><script>
        const t = document.querySelector('video').addTextTrack('captions');
        t.mode = 'hidden';
        t.addCue(new VTTCue(0,10,'swann-caption'));
      </script>`);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const url = 'http://127.0.0.1:' + server.address().port + '/watch';
      await run(`window.emergent.tabs.create('${url}')`);
      const current = () => webContents.getAllWebContents().find((w) => w.getURL() === url);
      for (let i = 0; i < 100 && (!current() || current().isLoading()); i++)
        await new Promise((r) => setTimeout(r, 50));
      const wc = current();
      assert.equal(wc.isAudioMuted(), false);
      app.on('web-contents-created', observe);
      const summarize = () =>
        run("window.emergent.web.runAgentBackground('이 영상 요약', 15, '', {model:'second'})");
      const before = turns;
      const first = await summarize();
      assert.ok(first.ok, JSON.stringify(first));
      assert.equal(loads, 1);
      assert.equal(turns, before + 1);
      await wc.executeJavaScript("document.querySelector('video').textTracks[0].mode='disabled'");
      const second = await summarize();
      assert.ok(second.ok, JSON.stringify(second));
      assert.equal(loads, 2);
      assert.ok(muteChecks.length && muteChecks.every(Boolean), JSON.stringify(muteChecks));
      assert.equal(wc.isAudioMuted(), false);
      assert.equal(await wc.executeJavaScript("document.querySelector('video').textTracks[0].mode"), 'disabled');
      assert.equal(turns, before + 2);
      const other = url.replace('watch', 'two');
      await run(`window.emergent.tabs.create('${other}')`);
      await click('.research-tabs summary');
      await wait('.research-tabs label:nth-of-type(2) input');
      await click(`.research-tabs label[title="${url}"] input`);
      await click(`.research-tabs label[title="${other}"] input`);
      await run(`{
        const input=document.querySelector('.site-agent-form textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'두 출처 비교');
        input.dispatchEvent(new Event('input',{bubbles:true}));
      }`);
      await click('.site-submit-btn:enabled');
      await wait('.site-agent-summary:not(.plan-draft)');
      for (
        let i = 0;
        i < 100 && !(await run("document.querySelector('.site-agent-log').innerText.includes('원문 대조')"));
        i++
      )
        await new Promise((r) => setTimeout(r, 50));
      const log = await run("document.querySelector('.site-agent-log').innerText");
      assert.match(log, /source-one/);
      assert.match(log, /source-two/);
      assert.doesNotMatch(log, /made-up/);
      assert.equal(loads, 2);
      assert.equal(turns, before + 3);
      const empty = url.replace('watch', 'empty');
      const noCaptions = await run(
        `Promise.all([1,2,3].map(()=>window.emergent.web.runAgentBackground('영상 요약 ${empty}',15,'',{model:'second'})))`,
      );
      assert.ok(
        noCaptions.every((r) => !r.ok && /자막/.test(r.error)),
        JSON.stringify(noCaptions),
      );
      assert.ok(muteChecks.slice(-3).length === 3 && muteChecks.slice(-3).every(Boolean));
      assert.equal(turns, before + 3);
      assert.equal(wc.isAudioMuted(), false);
      const batch = `(async()=>{
        const {web,tabs} = window.emergent;
        const sources = (await tabs.list()).tabs.filter(t=>['${url}','${other}'].includes(t.url)).map(({id,url})=>({id,url}));
        return web.runAgentBackground('[검색 모드] 비교',15,'',{model:'second'},sources);
      })()`;
      let created = 0;
      const count = () => {
        created++;
      };
      app.on('web-contents-created', count);
      const samples = [];
      try {
        for (let i = 0; i < 11; i++) {
          const t = performance.now();
          const result = await run(batch);
          assert.ok(result.ok, JSON.stringify(result));
          assert.match(result.summary, /verified/);
          samples.push(+(performance.now() - t).toFixed(2));
        }
      } finally {
        app.removeListener('web-contents-created', count);
      }
      console.log('TWO_SOURCE_IPC_MS', JSON.stringify(samples), 'created', created);
      if (process.env.SWANN_MEASURE_ONLY) return;
      assert.equal(created, 0);
      const preDeep = turns;
      const deep = await run(batch.replace(",15,''", ",40,''"));
      assert.ok(deep.ok, JSON.stringify(deep));
      assert.equal(turns, preDeep + 3);
      const waitJob = async (match) => {
        for (let i = 0; i < 140; i++) {
          const job = (await run('window.emergent.web.listBackgroundAgents()')).find(match);
          if (job) return job;
          await new Promise((r) => setTimeout(r, 30));
        }
        throw Error(
          'Expected job was not observed ' +
            JSON.stringify(
              (await run('window.emergent.web.listBackgroundAgents()'))
                .slice(0, 2)
                .map((j) => [j.goal, j.status, j.summary]),
            ),
        );
      };
      const submit = (goal) => run(`window.emergent.web.runAgentBackground('${goal}', 3, '', {model:'second'})`);
      await wc.session.cookies.set({url,name:'private_login',value:'fixture'});
      const publicRun = await submit('[검색 모드] public-check ' + url.replace('watch','public'));
      assert.ok(publicRun.ok,JSON.stringify(publicRun));
      assert.deepEqual(cookies,['']);
      assert.equal(leaked,0);
      console.log('PASS public research without profile cookies, scripts or subrequests');
      const firstTask = submit('isolation-test ' + url);
      await waitJob((j) => j.goal.includes('isolation-test') && j.status === 'running');
      const approvalUrl = url.replace('watch', 'approval');
      const secondTask = submit('approval-test ' + approvalUrl);
      const pending = await waitJob((j) => j.status === 'waiting_approval');
      const approve = (job, id) => run(`window.emergent.web.approveSession('${job.id}',true,'${id}')`);
      assert.equal((await approve(pending, 'stale-id')).ok, false);
      await run('window.emergent.web.stopAgent()');
      assert.equal((await secondTask).ok, false);
      assert.equal((await approve(pending, pending.pendingApproval.id)).ok, false);
      assert.equal((await firstTask).summary, 'isolation-ok');
      const thirdTask = submit('approval-test ' + approvalUrl);
      const third = await waitJob((j) => j.status === 'waiting_approval');
      const target = webContents.getAllWebContents().find((w) => w.getURL() === approvalUrl);
      await target.executeJavaScript("document.querySelector('main').textContent='12월 15일'");
      assert.equal((await approve(third, third.pendingApproval.id)).ok, true);
      const stopped = await thirdTask;
      assert.equal(stopped.ok, false);
      assert.match(stopped.summary, /바뀌어/);
      const sameLabelTask = submit('approval-test ' + approvalUrl);
      const sameLabel = await waitJob(j => j.status==='waiting_approval');
      const freshTarget = webContents.getAllWebContents().find(w => w.getURL()===approvalUrl);
      await freshTarget.executeJavaScript("const b=document.querySelector('button');b.replaceWith(b.cloneNode(true))");
      assert.ok((await approve(sameLabel,sameLabel.pendingApproval.id)).ok);
      assert.match((await sameLabelTask).summary,/바뀌어/);
      console.log('PASS identical-label replacement cannot inherit approval');
      const batchTask = submit('batch-pin-test ' + url.replace('watch','fields'));
      const batchApproval = await waitJob(j=>j.status==='waiting_approval');
      assert.match(batchApproval.pendingApproval.details,/second/);
      assert.ok((await approve(batchApproval,batchApproval.pendingApproval.id)).ok);
      const batchResult = await batchTask;
      assert.equal(batchResult.ok,false);
      assert.match(batchResult.summary,/일괄 입력 대상이 변경/);
      console.log('PASS batch stops if a later input was replaced');
      for (const [route, expected] of [
        ['success', true],
        ['approval', false],
      ]) {
        const task = submit('receipt-check ' + url.replace('watch', route));
        const pending = await waitJob((j) => j.status === 'waiting_approval');
        assert.ok((await approve(pending, pending.pendingApproval.id)).ok);
        const outcome = await task;
        assert.equal(outcome.ok, expected, JSON.stringify(outcome).slice(0, 350));
        assert.match(outcome.summary, expected ? /ABC123/ : /확인 문구/);
      }
      const sheet = (action) => run('window.emergent.web.sheet('+JSON.stringify(action)+')');
      const prepare = async(input) => (await sheet({op:'prepare',input}))[0];
      const execute = async id => {
        await sheet({op:'start',id});
        for (let i=0;i<150;i++){
          const row=(await sheet({op:'list'})).find(s=>s.id===id);
          if(!row.running)return row;
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        throw Error('Sheet timeout');
      };
      const startTurns=turns;
      const input={name:'private-test-name',instruction:'source-one',mode:'scan',urls:[url,url,other,url.replace('watch','missing')],calls:1};
      const prepared=await prepare(input);
      assert.equal(prepared.rows.length,3);
      assert.ok(prepared.rows.every(r=>r.status==='pending'));
      await click('[title="작업 세션 목록 보기"]');
      await wait('.work-sheets details');
      await click('.work-sheets > summary');
      await click('.work-sheets details > summary');
      assert.match(await run("document.querySelector('.work-sheets').innerText"),/미시작 항목 실행/);
      await click('[title="작업 세션 목록 보기"]');
      const scan=await execute(prepared.id);
      assert.deepEqual(scan.rows.map(r=>r.status),['found','absent','blocked'],JSON.stringify(scan));
      assert.equal(turns,startTurns);
      const work=await prepare({...input,model:'second',instruction:'isolation-test 확인',mode:'work',urls:[url,other]});
      const capped=await execute(work.id);
      assert.equal(capped.used,1);
      assert.deepEqual(capped.rows.map(r=>r.status),['answered','pending'],JSON.stringify(capped));
      assert.equal(turns,startTurns+1);
      const encrypted=require('node:fs').readFileSync(require('node:path').join(process.env.EMERGENT_HOME,'work-sheets.enc'),'utf8');
      assert.ok(!encrypted.includes(input.name)&&!encrypted.includes(url));
      for(const {id} of [prepared,work])await sheet({op:'remove',id});
      assert.equal((await sheet({op:'list'})).length,0);
      const maker=await run("window.emergent.maker.generate('make-test-page','','demo','second')");
      assert.match(maker,/test-page/);
      assert.equal(models.at(-1),'second');
      console.log('PASS Work sheets, preview, public lookup, quota, saved ciphertext, deletion, Maker via ChatGPT');
      console.log('PASS positive receipt and refusal of unsupported receipt');
      console.log('PASS parallel source review, per-session stop, stale approval and changed booking');

      console.log('PASS 3 concurrent hidden sessions muted, no captions, no model calls');
      console.log('PASS two chosen tabs in one turn, quotes matched, no reload');
      console.log(
        'PASS captions, no duplicate load, silent fallback before navigation, original unaffected, research model',
      );
    } finally {
      app.removeListener('web-contents-created', observe);
      server.close();
    }
    const result = await run("window.emergent.codex.account('logout')");
    assert.equal(result.state, 'out');
    console.log(
      'PASS Work model selection, hidden/unavailable entries, photos, auto, quota, plan, foreground, background, no API fallback, interrupt and logout',
    );
  } finally {
    cp.spawn = original;
  }
};
