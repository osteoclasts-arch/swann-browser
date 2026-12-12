// Run after npm run build. Never launch against the user's profile.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swann-museum-'));
  try {
    const env = {
      ...process.env,
      HOME: dir,
      EMERGENT_HOME: path.join(dir, 'profile'),
      SWANN_KANT_RELAY: 'http://127.0.0.1:1',
    };
    delete env.VITE_DEV_SERVER_URL;
    delete env.ELECTRON_RUN_AS_NODE;
    for (const name of Object.keys(env)) if (name.endsWith('_API_KEY')) delete env[name];
    fs.mkdirSync(env.EMERGENT_HOME);
    fs.writeFileSync(path.join(env.EMERGENT_HOME, 'config.json'), JSON.stringify({ provider: 'demo' }));
    env.AGY_BIN = path.join(dir, 'agy');
    fs.writeFileSync(env.AGY_BIN, '#!/bin/sh\n[ "$1" = models ] || exit 1\necho agy-test-model\n', {
      mode: 0o700,
    });
    const profile = path.join(dir, 'Library/Application Support/Google/Chrome/Default');
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(
      path.join(profile, 'Bookmarks'),
      JSON.stringify({
        roots: { bar: { children: [{ type: 'url', name: 'Guide', url: 'https://guide.test' }] } },
      }),
    );
    require('node:child_process').execFileSync('/usr/bin/sqlite3', [
      path.join(profile, 'History'),
      `
      CREATE TABLE urls(url,title,last_visit_time,visit_count,hidden);
      INSERT INTO urls VALUES('https://guide.test','Guide',13344473600000000,3,0),
      ('file:///private','private',13344473600000000,2,0),('https://hidden.test','hidden',13344473600000000,1,1);`,
    ]);
    const tabs = [
      { url: 'https://archive.test/art', title: '물성과 빛 · 전시 기록' },
      { url: 'https://archive.test/space', title: '공간을 읽는 방법' },
      { url: 'https://studio.test/plan', title: '가을 전시 기획안' },
      { url: 'https://studio.test/week', title: '이번 주 일정' },
      { url: 'emergent://newtab', title: '새 탭' },
    ];
    if (env.SWANN_PERF) tabs.splice(0, tabs.length, ...Array.from({length:100}, (_,i)=>({url:'emergent://newtab',title:'Tab '+i})));
    fs.writeFileSync(
      path.join(env.EMERGENT_HOME, 'session.json'),
      JSON.stringify({ tabs, activeIndex: tabs.length - 1 }),
    );
    for (const phase of (env.SWANN_WORKFLOW || env.SWANN_COMPARE || env.SWANN_CODEX_TEST) ? ['workflow'] : env.SWANN_PERF ? ['perf'] : env.SWANN_TEST_ISLAND
      ? ['island']
      : env.SWANN_TEST_TAB_GENE
        ? ['extension']
        : ['initial', 'resume', 'extension']) {
      if (phase === 'extension') {
        const target = path.join(env.EMERGENT_HOME, 'repo/genes/vertical-project-tabs');
        fs.mkdirSync(target, { recursive: true });
        if (env.SWANN_TEST_TAB_GENE) {
          for (const f of ['gene.json', 'index.tsx'])
            fs.copyFileSync(path.join(env.SWANN_TEST_TAB_GENE, f), path.join(target, f));
        } else {
          fs.writeFileSync(
            path.join(target, 'gene.json'),
            JSON.stringify({
              id: 'vertical-project-tabs',
              name: 'Test tabs',
              version: '1.0.7',
              kind: ['ui'],
              enabled: true,
              slots: { mount: 'tab-strip', hide: ['tab-strip'] },
              permissions: ['tabs:read', 'tabs:write'],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            }),
          );
          fs.writeFileSync(
            path.join(target, 'index.tsx'),
            `
            import React from 'react';
            export default function Tabs({sdk}) {
              return <div>{sdk.tabs.list.map(t=><button key={t.id} onClick={()=>sdk.tabs.activate(t.id)}>{t.title}</button>)}</div>
            }
          `,
          );
        }
        fs.writeFileSync(
          path.join(env.EMERGENT_HOME, 'session.json'),
          JSON.stringify({
            tabs: [
              { url: 'emergent://newtab', title: '새 탭' },
              { url: 'emergent://studio', title: '진화 스튜디오' },
            ],
            activeIndex: 1,
          }),
        );
      }
      env.SWANN_TEST_PHASE = phase;
      require('node:child_process').execFileSync(
        require('electron'),
        [__filename, '--user-data-dir=' + path.join(dir, 'chromium')],
        { env, stdio: 'inherit', timeout: env.SWANN_COMPARE ? 1200000 : env.SWANN_WORKFLOW ? 600000 : 150000 },
      );
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
} else {
  const { app } = require('electron');
  assert.equal(path.join(os.homedir(), 'profile'), process.env.EMERGENT_HOME);
  assert.ok(path.basename(os.homedir()).startsWith('swann-museum-'));
  // Mock subscription tokens belong to the disposable profile. Never prompt for the user's Keychain.
  if (process.env.SWANN_TEST_PHASE === 'initial' || process.env.SWANN_CODEX_TEST) {
    require('electron').safeStorage.isEncryptionAvailable = () => false;
  }
  const restored = [];
  app.once('browser-window-created', (_, win) => {
    if (process.env.SWANN_PERF) {
      const send = win.webContents.send.bind(win.webContents);
      win.webContents.send = (channel, ...args) => {
        if (channel === 'tabs:updated') restored.push(args[0].tabs.length);
        return send(channel, ...args);
      };
    }
    win.setIgnoreMouseEvents(true);
    win.setOpacity(0);
    win.webContents.setBackgroundThrottling(false);
    win.webContents.once('did-finish-load', () =>
      check(win, restored.slice())
        .then(() => delay(400))
        .then(() => app.exit(0))
        .catch((e) => {
          console.error(e);
          app.exit(1);
        }),
    );
  });
  const appPath = process.env.SWANN_TEST_APP;
  require(appPath ? path.resolve(appPath, 'Contents/Resources/app.asar/dist-electron/main.cjs') : '../dist-electron/main.cjs');
}
async function check(win, restored) {
  const run = (code) => win.webContents.executeJavaScript(code, true);
  const wait = async (selector) => {
    for (let n = 0; n < 100; n++) {
      if (await run(`!!document.querySelector(${JSON.stringify(selector)})`)) return;
      await delay(60);
    }
    throw Error('Missing ' + selector + ' ' + (await run('document.body.innerText.slice(0,350)')));
  };
  const click = async (selector) => {
    await wait(selector);
    await run(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await delay(80);
  };
  const shot = async (name) => {
    if (!process.env.SWANN_SHOTS) return;
    if (process.env.SWANN_TEST_TAB_GENE && !['Extension', 'Welcome', 'Native'].includes(name)) return;
    if (name === 'Welcome') {
      await win.webContents.capturePage(undefined, { stayHidden: true });
      await delay(550);
    }
    await delay(520);
    const image = await win.webContents.capturePage(undefined, { stayHidden: true });
    fs.writeFileSync(
      path.join(process.env.SWANN_SHOTS, name + '.png'),
      image.resize({ width: win.getContentSize()[0] }).toPNG(),
    );
  };
  if (process.env.SWANN_CODEX_TEST) return require('./verify-codex.cjs')({click,wait,run});
  if (process.env.SWANN_COMPARE) return require('./paired/server.cjs')({wait,click});
  if (process.env.SWANN_WORKFLOW) return require('./verify-workflow.cjs')({ win, click, wait });
  if (process.env.SWANN_PERF) return require('./verify-performance.cjs')({ win, run, click, wait, restored });
  if (process.env.SWANN_TEST_ISLAND) return require('./verify-island.cjs')({ win, run, click, wait, shot });
  const tabMode = () => run('window.emergent.shell.getTabBarMode()');
  const vertical = '.sw-positions button:last-child';
  const top = '.sw-positions button:first-child';
  const cancel = '.sw-layout > button:not(.apply)';
  if (process.env.SWANN_TEST_PHASE === 'extension') {
    if (process.env.SWANN_TEST_TAB_GENE) {
      await wait('.firstGuest:enabled');
      await shot('Welcome');
      await click('.firstSkip');
    }
    await wait('.tab-pill.active');
    assert.equal(await run("document.querySelectorAll('.tab-pill').length"), 2);
    assert.ok(await run("document.querySelector('.sw-new-tab').nextElementSibling.matches('.sw-task')"));
    await click('.tab-pill:not(.active)');
    await wait('.wayRow');
    await run("document.querySelector('.toast-ribbon .icon-btn')?.click()");
    await shot('Native');
    assert.ok(await run(`(() => {
      const active = document.querySelector('.tab-pill.active');
      return getComputedStyle(active, '::after').borderBottomStyle === 'solid'
        && getComputedStyle(active.querySelector('.tab-pill-dot')).backgroundColor !== 'rgba(0, 0, 0, 0)'
        && document.querySelector('.url-form .mode-switch').offsetWidth === 0;
    })()`));
    await run("document.querySelector('.url-capsule-input').focus()");
    assert.ok(await run("document.querySelector('.url-form .mode-switch').offsetWidth > 0"));
    await run("document.querySelector('.url-capsule-input').blur()");
    await click('.sw-focus');
    assert.equal(await run("document.querySelector('.tab-strip').offsetHeight"), 0);
    await click('.sw-focus');
    await click('.tab-pill:not(.active)');
    await wait('.internal-page');
    await click('.menuKey');
    await click('#swMenu button:nth-child(3)');
    await wait('.sw-layout option[value="extension"]');
    await run(
      "const ext=document.querySelector('.sw-layout select');ext.value='extension';ext.dispatchEvent(new Event('change',{bubbles:true}));",
    );
    await wait('.sw-tab-replacement iframe');
    await click('.sw-layout .apply');
    let frame;
    for (let i = 0; i < 100 && !frame; i++) {
      frame = win.webContents.mainFrame.frames.find((f) => f.url.startsWith('about:srcdoc'));
      if (!frame) await delay(60);
    }
    assert.ok(frame, 'tab frame mounted');
    const findTab = `[...document.querySelectorAll('*')].find(n=>n.children.length===0 && n.textContent.trim()==='새 탭')`;
    for (let i = 0; i < 80 && !(await frame.executeJavaScript('!!' + findTab)); i++) await delay(80);
    assert.ok(
      await frame.executeJavaScript('!!' + findTab),
      await frame.executeJavaScript('document.body.innerText.slice(0,180)'),
    );
    await shot('Extension');
    const rect = await run(
      "document.querySelector('.sw-tab-replacement iframe').getBoundingClientRect().toJSON()",
    );
    assert.ok(rect.width > 300 && rect.height >= 32);
    await frame.executeJavaScript('(' + findTab + ').click()');
    await wait('.wayRow');
    const state = await run('window.emergent.tabs.list()');
    assert.equal(state.tabs.length, 2);
    assert.equal(state.tabs.find((t) => t.id === state.activeTabId)?.url, 'emergent://newtab');
    await click('.menuKey');
    await click('#swMenu button:nth-child(3)');
    await click(vertical);
    await wait('.builtin-vtab-row.active');
    await click('.sw-layout .apply');
    await click('.tabSettings');
    await click(top);
    await wait('.sw-tab-replacement iframe');
    await run(
      "const pick=document.querySelector('.sw-layout select');pick.value='none';pick.dispatchEvent(new Event('change',{bubbles:true}));",
    );
    await click('.sw-layout .apply');
    await wait('.tab-pill.active');
    await click('.tab-pill:not(.active)');
    await wait('.internal-page');
    assert.ok(
      await run(
        "window.emergent.genes.list().then(items=>items.find(g=>g.manifest.id==='vertical-project-tabs').manifest.enabled)",
      ),
    );
    console.log('PASS self-replacing tab strip, tab click, vertical switch and native recovery');
    return;
  }
  if (process.env.SWANN_TEST_PHASE === 'resume') {
    await wait('.builtin-vtab-row.active');
    assert.equal(await run("!!document.querySelector('.firstRun')"), false);
    assert.equal(await tabMode(), 'vertical');
    await click('.tabSettings');
    await click(top);
    await wait('.tab-pill.active');
    await click('.sw-layout .apply');
    assert.equal(await tabMode(), 'top');
    console.log('PASS persisted vertical tabs after restart and restored top position');
    return;
  }
  await wait('.firstRun:modal');
  await wait('.firstGuest:enabled');
  await shot('Welcome');
  // The account site and sign-in session are entirely local fixtures.
  const { session, BrowserWindow } = require('electron');
  const account = session.fromPartition('persist:swann-member');
  account.protocol.handle('https', (request) => {
    const u = new URL(request.url);
    if (u.origin !== 'https://swann.kr') return new Response(null, { status: 403 });
    if (u.pathname === '/api/auth')
      return Response.json({ user: { name: 'Test', email: 'member@example.test' } });
    return new Response('<button id="swAuthBtn" onclick="document.title=123">Login</button>', {
      headers: { 'Content-Type': 'text/html' },
    });
  });
  const popup = () => BrowserWindow.getAllWindows().find((b) => b.getParentWindow() === win);
  await click('.login:enabled');
  for (let n = 0; n < 100 && !popup(); n++) await delay(50);
  assert.ok(popup());
  popup().close();
  await wait('.login:enabled');
  await click('.login:enabled');
  for (let n = 0; n < 100 && popup()?.getTitle() !== '123'; n++) await delay(50);
  assert.equal(popup()?.getTitle(), '123');
  await account.cookies.set({
    url: 'https://swann.kr',
    name: 'sw_session',
    value: 'mock',
    httpOnly: true,
    secure: true,
  });
  await wait('.firstAccount p');
  assert.match(await run("document.querySelector('.firstAccount').innerText"), /member@example.test/);
  await click('.firstAccount button:last-child');
  await wait('.login:enabled');
  assert.equal(await run('window.emergent.member.current()'), null);
  account.protocol.unhandle('https');
  console.log('PASS isolated account sign-in, cancellation and sign-out with mock Swann session');
  const proceed = '.firstNext';
  await click('.firstGuest');
  await wait('.firstPreview.top');
  await click('.firstChoices > div:last-of-type button:last-child');
  await click('.firstChoices > div:first-child button:last-child');
  await wait('.firstRun.night .firstPreview.vertical');
  assert.equal(await tabMode(), 'top');
  await shot('Appearance');
  await click('.firstChoices > div:last-of-type button:first-of-type');
  await click('.firstChoices > div:first-child button:first-of-type');
  await click(proceed);
  await wait('.firstImport:disabled');
  assert.equal(await run('window.emergent.history.list().then(h=>h.length)'), 0);
  await click('.firstDetails input');
  await click('.firstDetails label:last-of-type input');
  await shot('Import');
  for (let i = 0; i < 2; i++) {
    await click('.firstImport:enabled');
    await wait('.firstImport:enabled');
    assert.equal(await run('window.emergent.history.list().then(h=>h.length)'), 1);
    assert.equal(await run('window.emergent.bookmarks.list().then(b=>b.length)'), 1);
  }
  await click(proceed);
  await wait('.firstConnect');
  await shot('Agent');
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (url === 'https://swann.kr/api/chat' && options.headers['x-license-key'] === 'swk_fixture')
      return Response.json({ plan: 'pro' });
    throw Error('Unmocked network request during setup');
  };
  try {
    await run(`{
      const input=document.querySelector('.firstDetails input[type=password]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'swk_fixture');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }`);
    await click('.firstConnect:enabled');
    await wait('.firstNext:enabled');
    assert.equal(await run('window.emergent.ai.getConfig().then(c=>c.provider)'), 'swann');
    assert.match(await run('document.querySelector(".firstMessage").innerText'), /PRO/);
  } finally {
    globalThis.fetch = oldFetch;
  }
  await click('.firstMethods button:nth-child(2)');
  await wait('.firstDetails input[type=password]');
  await click('.firstMethods button:last-child');
  assert.equal(await run("document.querySelector('.firstDetails select').value"), 'antigravity');
  await click('.firstConnect:enabled');
  await wait('.firstNext:enabled');
  assert.equal(await run('window.emergent.ai.getConfig().then(c=>c.provider)'), 'antigravity');
  await run("window.emergent.ai.saveConfig({provider:'demo',model:'built-in-demo'})");
  console.log('PASS subscription and agy CLI setup using test providers');
  await click(proceed);
  await click('.firstList button:nth-child(2)');
  await shot('Tour');
  await click(proceed);
  await wait('.wayRow');
  await click('.menuKey');
  await run(
    "Array.from(document.querySelectorAll('#swMenu button')).find(b=>b.innerText.includes('계정과')).click()",
  );
  await wait('.firstRun:modal');
  await click('.firstSkip');
  assert.ok(!(await run("!!document.querySelector('.firstRun')")));
  console.log(
    'PASS setup, preview, guest, history/bookmark import and deduplication, agent choices, guide, replay',
  );
  await wait('.wayRow');
  await wait('.tab-pill.active');
  await shot('Home');
  await click('.menuKey');
  await wait('#swMenu:popover-open');
  await shot('Menu');
  await click('#swMenu button:nth-child(2)');
  await wait('.brdRow');
  assert.match(await run('document.querySelector(".boardRows").innerText'), /물성과 빛/);
  await shot('Index');
  await click('.stepBack');
  await click('.wallTone');
  await wait('.wall.night');
  await run("Promise.allSettled(document.querySelector('.menuKey').getAnimations().map(a => a.finished)).then(() => true)");
  await shot('Night');
  assert.equal(await run("getComputedStyle(document.querySelector('.menuKey')).color"), 'rgb(237, 236, 232)');
  await click('.wallNote .wayRow:nth-of-type(2)');
  await wait('.site-agent');
  await shot('Work');
  const panelWidth = () => run("document.querySelector('.site-agent').offsetWidth");
  const initialWidth = await panelWidth();
  const { x, y } = await run(`(() => {
    const rect = document.querySelector('.agent-resizer').getBoundingClientRect();
    return { x: Math.round(rect.left + 3), y: Math.round(rect.top + 50) };
  })()`);
  win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  win.webContents.sendInputEvent({ type: 'mouseMove', x: x - 80, y, modifiers: ['leftButtonDown'] });
  await delay(100);
  win.webContents.sendInputEvent({ type: 'mouseUp', x: x - 80, y, button: 'left', clickCount: 1 });
  assert.equal(await panelWidth(), initialWidth + 80);
  await click('.sw-task');
  await click('.sw-task');
  assert.equal(await panelWidth(), initialWidth + 80);
  await run(`document.querySelector('.agent-resizer').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowRight', bubbles:true}))`);
  await delay(80);
  assert.equal(await panelWidth(), initialWidth + 64);
  console.log('PASS Agent Studio drag, reopen and keyboard resize');
  await click('.sw-task');
  await click('.wallTone');
  await click('.guideLink');
  await shot('Guide');
  await click('.brdRow:first-child');
  await wait('.sw-layout');
  await shot('Tabs');
  await click(vertical);
  await wait('.builtin-vtab-row.active');
  assert.equal(await tabMode(), 'top');
  await click('.sw-fold');
  assert.equal(await run("document.querySelectorAll('.builtin-vtab-row').length"), 1);
  await click('.sw-fold');
  await click(cancel);
  await wait('.tab-pill.active');
  assert.equal(await run('document.querySelectorAll(".tab-pill").length'), 5);
  await click('.menuKey');
  await click('#swMenu button:nth-child(3)');
  assert.equal(await run('document.querySelector(".sw-layout select").value'), 'none');
  await click(vertical);
  await shot('Choose');
  await click('.sw-layout .apply');
  assert.equal(await tabMode(), 'vertical');
  await wait('.builtin-vtab-row.active');

  await run("document.querySelector('.toast-ribbon .icon-btn')?.click()");
  await shot('Vertical');
  await click('.tabSettings');
  await click(top);
  await click(cancel);
  await wait('.builtin-vtab-row.active');
  await click('.tabSettings');
  await run(
    "const by = document.querySelector('.sw-layout select'); by.value='site'; by.dispatchEvent(new Event('change',{bubbles:true}));",
  );
  await click('.sw-layout .apply');
  await wait('.sw-fold');
  await run("document.querySelector('.toast-ribbon .icon-btn')?.click()");
  await shot('Grouped');
  await click('.railDirectory button');
  await wait('.stepBack');
  await click('.stepBack');
  const [w, h] = win.getContentSize();
  win.setContentSize(965, 710);
  await click('.wallTone');
  await shot('Small');
  await click('.wallTone');
  win.setContentSize(w, h);
  const server = require('node:http').createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Swann test page</title><input id="draft">');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    await run(
      "document.querySelector('#query input').value='" +
        url +
        "';document.querySelector('#query').requestSubmit()",
    );
    await wait('[aria-label="Bookmark"]');
    const child = () => win.contentView.children.find((v) => v.webContents?.getURL() === url);
    for (let n = 0; n < 100 && !child(); n++) await delay(60);
    const view = child();
    assert.ok(view);
    await view.webContents.executeJavaScript('document.querySelector("#draft").value="kept"');
    await click('[aria-label="Bookmark"]');
    await click('.tabSettings');
    await run(`{
      const select = document.querySelector('.sw-layout select');
      select.value='task';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    }`);
    await wait('.sw-layout input:enabled');
    await run(`{
      const input=document.querySelector('.sw-layout input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'테스트 작업');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }`);
    await wait('.sw-group[title="테스트 작업"]');
    await click('.sw-layout .apply');
    await click('.sw-fold');
    await wait('.builtin-vtab-row.active');
    await click('.sw-fold');
    await click('.tabSettings');
    await click(top);
    await wait('.tab-pill.active');
    await wait('.sw-group[title="테스트 작업"]');
    for (let n = 0; n < 50 && view.getBounds().x > 10; n++) await delay(60);
    assert.ok(view.getBounds().x < 10);
    await click(cancel);
    await wait('.builtin-vtab-row.active');
    for (let n = 0; n < 50 && view.getBounds().x < 220; n++) await delay(60);
    assert.ok(view.getBounds().x > 220);
    assert.equal(await view.webContents.executeJavaScript('document.querySelector("#draft").value'), 'kept');
    await click('.railDirectory button');
    await wait('.brdRow');
    assert.ok(!child());
    await click('.stepBack');
    await click('.railCreate button');
    await wait('#query');
    console.log('PASS local navigation, bookmarks, native viewport and draft preservation');
  } finally {
    server.close();
  }
  await click('.taskLink');
  await wait('.maker');
  await shot('Maker');
  console.log('PASS home, menu, tab index, appearance, agent, guide, layout preview, maker');
}
