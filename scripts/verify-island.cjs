// Called inside verify-museum's disposable Electron profile.
module.exports = async function verifyIsland({ win, run, click, wait, shot }) {
  const { ipcMain } = require('electron');
  const assert = require('node:assert/strict');
  const { setTimeout: delay } = require('node:timers/promises');
  await wait('.firstGuest:enabled');
  await click('.firstSkip');
  await run("window.emergent.tabs.create('emergent://studio')");
  await wait('.studioRibbon');
  await delay(500);
  await shot('Studio');
  const y = () => run("document.querySelector('.studioRibbon').getBoundingClientRect().top");
  const top = await y();
  ipcMain.removeHandler('ask:run');
  let finish;
  ipcMain.handle('ask:run', () => new Promise((resolve) => (finish = resolve)));
  await run("document.querySelector('.url-capsule-input').focus()");
  await click('.mode-switch button:last-child');
  await run(`{
    const input=document.querySelector('.url-capsule-input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'너는 뭘 할 수 있어?');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  }`);
  await delay(100);
  await run("document.querySelector('.url-form').requestSubmit()");
  let island;
  for (let i = 0; i < 100; i++) {
    island = win.contentView.children.find((v) => v.webContents.getURL().startsWith('data:text/html'));
    if (island && !island.webContents.isLoading()) break;
    await delay(100);
  }
  assert.ok(island, 'missing native island');
  island.webContents.setBackgroundThrottling(false);
  const inspect = (code) => island.webContents.executeJavaScript(code);
  const settled = async (open) => {
    for (let i = 0; i < 150; i++) {
      const ready = await inspect(`document.querySelector('aside').classList.contains('open') === ${open}
        && getComputedStyle(document.querySelector('aside')).opacity === '1'
        && !document.getAnimations().some(a => a instanceof CSSTransition)`);
      if (ready && (island.getBounds().height > 100) === open) return;
      await delay(80);
    }
    throw Error('Ask transition timed out');
  };
  await settled(false);
  assert.equal(await y(), top);
  assert.equal(await inspect("document.querySelector('aside').offsetHeight"), 62);
  console.log(
    'busy',
    island.getBounds(),
    await inspect(
      "[document.body.innerText,getComputedStyle(document.querySelector('aside')).opacity,document.visibilityState]",
    ),
  );
  if (process.env.SWANN_SHOTS)
    require('fs').writeFileSync(
      process.env.SWANN_SHOTS + '/Island.png',
      (await island.webContents.capturePage()).toPNG(),
    );
  finish({
    ok: true,
    result: {
      seconds: 2,
      best: { body: '페이지를 요약하고 여러 탭의 내용을 비교할 수 있어요.' },
      premises: ['test'],
      consensus: [{ text: 'test' }],
    },
  });
  await settled(true);
  assert.equal(await y(), top);
  assert.ok(island.getBounds().height > 100);
  console.log('open', island.getBounds());
  await inspect("document.querySelector('#fold').click()");
  await settled(false);
  assert.equal(await inspect("document.querySelector('aside').offsetHeight"), 62);
  const protocol = win.webContents.session.protocol;
  protocol.handle(
    'https',
    () =>
      new Response('<!doctype html><title>Local test</title><main style="height:3000px">Swann</main>', {
        headers: { 'Content-Type': 'text/html' },
      }),
  );
  await run("window.emergent.tabs.create('https://archive.test/art')");
  await delay(1100);
  assert.ok(win.contentView.children.length >= 2);
  assert.equal(win.contentView.children.at(-1), island);
  const tab = win.contentView.children.at(-2);
  assert.equal(tab.webContents.getTitle(), 'Local test');
  await tab.webContents.executeJavaScript('window.scrollTo(0,450)');
  const before = tab.getBounds();
  await inspect("document.querySelector('#fold').click()");
  await settled(true);
  assert.deepEqual(tab.getBounds(), before);
  await inspect("document.querySelector('#dismiss').click()");
  await delay(350);
  assert.ok(!win.contentView.children.includes(island));
  assert.deepEqual(tab.getBounds(), before);
  assert.equal(await tab.webContents.executeJavaScript('window.scrollY'), 450);
  protocol.unhandle('https');
  console.log('PASS Studio, Ask, native tab bounds, collapse, expand and close');
};
