// SWANN_LIVE=1 SWANN_PUBLIC_CASE=paper node scripts/paired/live-work.cjs
// Run a single fixed public prompt in a fresh profile. Accept only the initial plan.
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
module.exports = async ({ app, win, run, model }) => {
  const id = process.env.SWANN_PUBLIC_CASE;
  const cases = require('./navigation-cases.json');
  const prompt = Object.hasOwn(cases, id)
    ? cases[id]
    : require('../../docs/work-public-2026-12-13.json').find((item) => item.case === id)?.request;
  if (!/^[a-z]+$/.test(id) || !prompt) throw Error('Unknown public case');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'swann-' + id + '-'));
  console.log('Evidence', d);
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const wait = async (s, ms = 18000) => {
    const t = performance.now();
    while (performance.now() - t < ms) {
      if (await run('!!document.querySelector(' + JSON.stringify(s) + ')')) return;
      await delay(125);
    }
    throw Error('UI wait ' + s + ' ' + (await run('document.body.innerText.slice(-280)')));
  };
  const click = async (s) => {
    await wait(s);
    await run('document.querySelector(' + JSON.stringify(s) + ').click()');
    await delay(100);
  };
  const visits = [];
  app.on('web-contents-created', (_, c) => {
    c.on('did-navigate', (_, url, status) => {
      if (/^https?:/.test(url)) visits.push([url.split('?')[0], status, c.isAudioMuted()]);
    });
  });
  await click('.firstSkip:enabled');
  await wait('.tab-pill.active');
  await click('.sw-task');
  await click('.site-agent-modes [aria-label="에이전트 모드"] button:last-child');
  await click('.work-account button:nth-of-type(2)');
  await wait('.work-model select:enabled');
  await run(
    `{const s=document.querySelector('.work-model select');s.value='${model}';s.dispatchEvent(new Event('change',{bubbles:true}));}`,
  );
  await delay(250);
  if ((await run("localStorage.getItem('swann.work.model')")) !== model) throw Error('wrong model');
  await run(`{const input=document.querySelector('.site-agent-form textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(prompt)});
      input.dispatchEvent(new Event('input',{bubbles:true}));}`);
  const t = performance.now(),
    elapsed = () => Math.round(performance.now() - t) / 1000;
  await click('.site-submit-btn:enabled');
  await wait(
    '.plan-draft .plan-actions button:enabled:first-child,.site-agent-summary:not(.plan-draft)',
    60000,
  );
  const plan = await run("document.querySelector('.plan-draft textarea')?.value||''");
  const planSeconds = elapsed();
  console.log(id, 'plan', planSeconds, plan.slice(0, 170));
  if (!plan || !/공개|Google 항공편/.test(plan)) throw Error('Review unexpected plan manually');
  await click('.plan-draft .plan-actions button:enabled:first-child');
  let state = '',
    jobs = [];
  while (elapsed() < 240) {
    if (await run("!!document.querySelector('.site-agent-summary:not(.plan-draft)')")) break;
    jobs = await run(
      "window.emergent.web.listBackgroundAgents().then(a=>a.map(j=>[j.status,j.steps.map(s=>s.action),j.currentUrl?.split('?')[0]]))",
    );
    if (JSON.stringify(jobs) !== state) {
      state = JSON.stringify(jobs);
      console.log(id, elapsed(), state);
    }
    if (jobs.some((j) => j[0].startsWith('waiting'))) break;
    await delay(400);
  }
  const seconds = elapsed();
  const result =
    await run(`(async()=>{const box=document.querySelector('.site-agent-summary:not(.plan-draft)');
      const j=(await window.emergent.web.listBackgroundAgents())[0];
      return {answer:box?.innerText,urls:Array.from(box?.querySelectorAll('a')||[],a=>a.href),status:j?.status,steps:j?.steps.map(s=>[s.action,s.detail?.slice(0,220)]),summary:j?.summary,error:j?.error}})()`);
  fs.writeFileSync(
    d + '/' + id + '.swann',
    JSON.stringify({ id, model, prompt, seconds, planSeconds, plan, visits, ...result }, null, 2),
  );
  console.log(id, seconds, result.status, result.answer?.slice(0, 140));
  fs.writeFileSync(d + '/' + id + '.png', (await win.webContents.capturePage()).toPNG());
};
