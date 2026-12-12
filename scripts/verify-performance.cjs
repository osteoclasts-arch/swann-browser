// npm run build && SWANN_PERF=1 node scripts/verify-museum.cjs
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

const fixture =
  '<!doctype html><meta charset=utf-8><title>Performance</title>' +
  '<button type=button onclick="this.textContent=\'Count \'+(++window.n)">Count 0</button>' +
  '<script>window.n=0</script><div>' +
  '<a href="#x">item</a> '.repeat(1499) +
  '</div>';

if (require.main === module) {
  const server = http.createServer((_, res) => res.end(fixture));
  server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port));
  setTimeout(() => server.close(), 180000);
}

function stats(label, samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p) => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2);
  console.log(label, { n: sorted.length, p50: at(0.5), p95: at(0.95) });
}
module.exports = async ({ win, run, click, wait, restored }) => {
  console.log(
    'restore',
    restored.length,
    restored.reduce((a, b) => a + b, 0),
  );
  if (process.env.SWANN_PERF === 'baseline') assert.equal(restored.at(-1), 100);
  else assert.deepEqual(restored, [100]);
  await wait('.firstGuest:enabled');
  await click('.firstSkip');
  await wait('.tab-pill.active');
  const ui = await run(`(async()=>{
    const tabs = Array.from(document.querySelectorAll('.tab-pill'));
    if(tabs.length!==100 || !tabs.at(-1).matches('.active')) throw Error('restore');
    const switches=[], typing=[];
    for(let i=0;i<33;i++){
      const tab=tabs[i%2], t=performance.now();
      await new Promise(resolve=>{
        const observer=new MutationObserver(()=>{
          if(tab.matches('.active')){ observer.disconnect(); resolve() }
        });
        observer.observe(tab,{attributes:true});
        tab.click();
      });
      if(i>2) switches.push(performance.now()-t);
    }
    const input=document.querySelector('.url-capsule-input');
    input.focus();
    for(let i=0;i<33;i++){
      await new Promise(requestAnimationFrame);
      const t=performance.now();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'swann'+i);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      await Promise.resolve();
      if(i>2) typing.push(performance.now()-t);
    }
    input.blur();
    return {switches,typing};
  })()`);
  stats('tab DOM', ui.switches);
  stats('input dispatch + microtask', ui.typing);
  const { port, token, pid } = JSON.parse(
    fs.readFileSync(path.join(os.homedir(), '.swann-browser/agent.json')),
  );
  assert.equal(pid, process.pid);
  async function command(cmd, args = {}) {
    const res = await fetch('http://127.0.0.1:' + port + '/v1', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token },
      body: JSON.stringify({ cmd, ...args }),
    });
    const out = await res.json();
    assert.ok(out.ok, out.error);
    return out.result;
  }
  // Approve only local fixture calls from the disposable test shell. The
  // negative tests below remove these listeners and exercise the real dialog.
  const consent = () => run(`{
    window.stopFixtureConsent = window.emergent.permissions.onRequest(req => {
      if (!req.scopeKey.startsWith('cli:')) throw Error('unexpected request');
      const allow = () => {
        const modal = document.querySelector('.vibe-modal[role=dialog]');
        if (modal?.getAttribute('aria-label') === req.title) modal.querySelectorAll('.pill-btn')[1].click();
        else setTimeout(allow,10);
      };
      setTimeout(allow,10);
    });
    window.stopFixtureJobs = window.emergent.web.onBackgroundJobsUpdate(jobs=>{
      for(const j of jobs) if (j.pendingApproval && j.goal.includes('Count 버튼') &&
        j.pendingApproval.details.includes('Count 0'))
        window.emergent.web.approveSession(j.id,true,j.pendingApproval.id);
    });
    true;
  }`);
  await consent();
  const images = [];
  let rounds = 0,
    first,
    start;
  const server = http.createServer(async (req, res) => {
    if (req.url === '/delayed')
      return res.end(`<button onclick="setTimeout(()=>location.href='/arrived',160)">Travel</button>
        <span></span><script>setInterval(()=>document.querySelector('span').textContent=Date.now(),10)</script>`);
    if (req.url === '/arrived') {
      setTimeout(() => res.end('<main>Destination ready</main>'), 220);
      return;
    }
    if (req.url === '/verification')
      return res.writeHead(200, {'Content-Type':'text/html'}).end('<input autocomplete="one-time-code" value="123456">');
    if (req.url === '/confirm-action')
      return res.end(`<button onclick="this.textContent='Wrong'">Send</button>`);
    if (req.url === '/busy')
      return res.end(`<button onclick="this.ariaBusy='true';this.textContent='Pending';setTimeout(()=>{this.textContent='Ready';this.ariaBusy='false'},230)">Start</button>`);
    if (req.url === '/blocked')
      return res.end(`<button onclick="document.body.innerText='Wrong'">Blocked</button>
        <div style="position:fixed;inset:0" onclick="document.body.innerText='Wrong'"></div>`);
    if (req.url === '/disabled')
      return res.end('<button aria-disabled="true" onclick="document.body.innerText=\'Wrong\'">Blocked</button>');
    if (req.url === '/deep') return res.end('<button>Row</button>'.repeat(1800) +
      '<button hidden>Case-1841</button><button onclick="this.textContent=\'Found\'">Case-1841</button>');
    if (req.url === '/fill') return res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}).end(`<!doctype html><meta charset=utf-8>
      <input placeholder="Title" oninput="document.querySelector('output').textContent=this.value">
      <textarea readonly aria-label="Read only">Original</textarea><input value="private-default-value"><input placeholder="Rejected" oninput="this.value=''"><output></output>`);
    if (req.url === '/hash') return res.end('<a href="#target">Jump</a>');
    if (req.url === '/remove')
      return res.end(
        `<button onclick="this.outerHTML='&lt;output&gt;clicked&lt;/output&gt;'">Replace</button>`,
      );
    if (req.url !== '/api/chat') return res.end(fixture);
    let data = '';
    for await (const chunk of req) data += chunk;
    const message = JSON.parse(data).messages.at(-1);
    images.push(!!message.images?.length);
    const prompt = message.content;
    if(prompt.includes('주요 사물과 상대 위치')){
      const sent=message.images?.[0]||'';
      const width=sent?require('electron').nativeImage.createFromBuffer(Buffer.from(sent,'base64')).getSize().width:0;
      return res.end(JSON.stringify({message:{content:'fixture-width-'+width},done:true}));
    }
    if (!rounds++) first = performance.now() - start;
    const plan =
      prompt.includes('Count 1 ') || prompt.includes('Count 1"')
        ? { action: 'done', summary: 'checked' }
        : { action: 'click', ref: 'e1' };
    res.end(
      JSON.stringify({ message: { content: JSON.stringify({ ...plan, thought: 'check' }) }, done: true }) +
        '\n',
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  try {
    await command('open', { url });
    const reads = [],
      clicks = [],
      tasks = [],
      firstCalls = [];
    for (let i = 0; i <= 20; i++) {
      const t = performance.now();
      const snap = await command('snapshot');
      reads.push(performance.now() - t);
      const ref = snap.match(/^([a-z0-9]+) button.*"Count (\d+)"/m);
      assert.equal(ref?.[2], String(i));
      if (i === 20) break;
      const a = performance.now();
      try {
        await command('click', { ref: ref[1] });
      } catch (error) {
        const observed = (await command('snapshot')).match(/"Count (\d+)"/)?.[1];
        console.error('Click failed without retry', { before: i, observed });
        throw error;
      }
      clicks.push(performance.now() - a);
    }
    stats('snapshot', reads);
    stats('click', clicks);
    fs.writeFileSync(
      path.join(process.env.EMERGENT_HOME, 'config.json'),
      JSON.stringify({ provider: 'ollama', model: 'fixture', ollamaUrl: url }),
    );
    const send = win.webContents.send;
    let full = 0, updates = 0;
    win.webContents.send = (channel, ...args) => {
      if (channel === 'web:backgroundJobsUpdated') full++;
      if (channel === 'web:jobProgress') {
        assert.deepEqual(Object.keys(args[0]).sort(), ['currentUrl','id','step']);
        updates++;
      }
      return send(channel, ...args);
    };
    for (let i = 0; i < 10; i++) {
      rounds = 0;
      start = performance.now();
      const result = await command('exec', { goal: 'Count 버튼 한 번 클릭 후 숫자 확인', url });
      assert.ok(result.ok && result.result.includes('checked'), JSON.stringify(result));
      assert.equal(rounds, 2);
      tasks.push(performance.now() - start);
      firstCalls.push(first);
    }
    win.webContents.send = send;
    console.log('job IPC', { full, updates });
    if (process.env.SWANN_PERF !== 'baseline') {
      assert.ok(updates >= 10);
      assert.equal(full, 40); // start, approval, resolution, completion
    }
    stats('first model request', firstCalls);
    stats('two step agent', tasks);
    if (process.env.SWANN_PERF !== 'baseline') {
      assert.equal(images.length, 20);
      assert.ok(images.every((value) => !value));
      rounds = 0;
      const visual = await command('exec', {
        goal: '화면 이미지에서 Count 버튼 한 번 클릭 후 숫자 확인',
        url,
      });
      assert.equal(visual.ok, true);
      assert.equal(images.at(20), true);
      await command('open', { url: url + '/remove' });
      const ref = (await command('snapshot')).match(/^(e[0-9]+) button.*"Replace"/m)?.[1];
      assert.ok(ref);
      assert.equal((await command('click', { ref })).trusted, true);
      assert.match(await command('text'), /clicked/);
      console.log('PASS DOM routing, visual routing and self-removing click target');
      async function target(path) {
        await command('open', { url: url + path, here: true });
        const ref = (await command('snapshot')).match(/^(e[0-9]+) /m)?.[1];
        assert.ok(ref, path);
        return { ref };
      }
      await command('click', await target('/busy'));
      assert.match(await command('text'), /Ready/);
      const travel = await command('click', await target('/delayed'));
      assert.equal(travel.url, url + '/arrived');
      assert.match(await command('text'), /Destination ready/);
      assert.equal((await command('click', await target('/hash'))).url, url + '/hash#target');
      for (const path of ['/blocked', '/disabled']) {
        const args = await target(path);
        await assert.rejects(command('click', args), /클릭할 수 없/);
        assert.match(await command('text'), /Blocked/);
      }
      console.log('PASS busy, delayed navigation, hash, occluded and disabled targets');
      await command('open', { url: url + '/fill', here: true });
      const field = async label => {
        const line = (await command('snapshot')).split('\n').find(row => /^e[0-9]+ /.test(row) && row.includes('"' + label + '"'));
        assert.ok(line, label);
        return { ref: line.split(' ')[0], text: '한강의 봄' };
      };
      await command('type', await field('Title'));
      assert.match(await command('text'), /한강의 봄/);
      assert.doesNotMatch(await command('snapshot'),/private-default-value/);
      await assert.rejects(command('type', await field('Read only')), /읽기 전용/);
      await assert.rejects(command('type', await field('Rejected')), /반영되지/);
      console.log('PASS Korean input, readonly and rejected values');
      await command('open', { url: url + '/deep', here: true });
      assert.doesNotMatch(await command('snapshot'), /^e[0-9]+ .*"Case-1841"/m);
      const found = [...(await command('snapshot', {find: 'case-1841'})).matchAll(/^(e[0-9]+) button.*"Case-1841"/gm)];
      assert.equal(found.length, 1);
      await command('click', {ref: found[0][1]});
      assert.match(await command('snapshot', {find:'Found'}), /"Found"/);
      for (const maxSteps of [0, 41, 1.5, '10'])
        await assert.rejects(command('exec',{goal:'test', maxSteps}), /1~40/);
      console.log('PASS deep lookup and step budget');
      const sendButton = await target('/confirm-action');
      await run('window.stopFixtureConsent();window.stopFixtureJobs();true');
      for (const [cmd,args] of [['click',sendButton], ['press',{key:'Enter'}], ['send-to-phone',{note:'fixture'}]]) {
        const denied = assert.rejects(command(cmd,args), /거부|승인하지/);
        await wait('.vibe-modal[role=dialog] .pill-btn.danger');
        assert.equal(await run("document.querySelectorAll('.vibe-modal[role=dialog] .pill-btn').length"),2);
        await click('.vibe-modal[role=dialog] .pill-btn.danger');
        await denied;
      }
      assert.match(await command('text'), /Send/);
      await consent();
      await assert.rejects(command('open',{url:url+'/verification',here:true}),/민감/);
      for (const cmd of ['text','snapshot','screenshot']) await assert.rejects(command(cmd), /민감/);
      await command('open',{url,here:true});
      console.log('PASS one-time CLI gates and protected OTP page');
      const description = await win.webContents.executeJavaScript(`(async()=>{
         const canvas=document.createElement('canvas');
         canvas.width=1600;canvas.height=480;
         canvas.getContext('2d').fillRect(45,90,90,250);
         return window.emergent.attach.describe(canvas.toDataURL().split(',')[1]);
      })()`);
      assert.equal(description,'fixture-width-1280');
      console.log('PASS opted-in image -> resized JPEG -> local vision fixture');
      const { ipcMain } = require('electron');
      const calls = [];
      let finish;
      for (const channel of ['plan:assess', 'ai:complete', 'web:runAgent', 'web:runAgentBackground']) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () => {
          calls.push(channel);
          if (channel === 'plan:assess')
            return new Promise((resolve) => {
              finish = resolve;
            });
          return { ok: false, error: 'unexpected call' };
        });
      }
      await click('.sw-task');
      await click('.site-agent-modes [aria-label="에이전트 모드"] button:last-child');
      const send = async () => {
        await run(`{
          const input=document.querySelector('.site-agent-form textarea');
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'세로 탭바를 만들어줘');
          input.dispatchEvent(new Event('input',{bubbles:true}));
        }`);
        await click('.site-submit-btn:enabled');
        await wait('.site-agent-form .danger');
      };
      await send();
      await click('.site-agent-form .danger');
      finish({ ok: true, evolve: false, complex: false, reason: '' });
      await send();
      finish({ ok: true, evolve: true, complex: false, reason: '' });
      await wait('.vibe-modal .vibe-textarea');
      assert.deepEqual(calls, ['plan:assess', 'plan:assess']);
      console.log('PASS stopped routing request and evolution review without execution');
    }
  } finally {
    server.close();
  }
};
