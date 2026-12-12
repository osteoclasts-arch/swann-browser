// Use only local test fixtures. No profile, model or remote site required.
const { app, WebContentsView } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'swann-reading-'));
app.setPath('userData', dir);
app.on('quit', () => fs.rmSync(dir, { force: true, recursive: true }));
app
  .whenReady()
  .then(async () => {
    const url = new URL(process.argv[2]);
    assert.equal(url.hostname, '127.0.0.1');
    const file = path.join(dir, 'read.cjs');
    require('esbuild').buildSync({
      entryPoints: ['electron/research-tabs.ts'],
      platform: 'node',
      bundle: true,
      outfile: file,
    });
    const { readResearchTab } = require(file);
    const views = Array.from({ length: 4 }, () => new WebContentsView({ webPreferences: { sandbox: true } }));
    const pages = views.map((v) => v.webContents);
    await Promise.all(pages.map((p, i) => p.loadURL(url.origin + '/' + (i + 1))));
    const times = [];
    for (let n = 0; n < 11; n++) {
      const t = performance.now();
      const data = await Promise.all(pages.map((p) => readResearchTab(p, p.getURL())));
      assert.ok(data.every((d, i) => d.text.includes('Evidence-' + (i + 1) + '-end')));
      times.push(+(performance.now() - t).toFixed(2));
    }
    console.log(times);
    pages.forEach((p) => p.close());
    app.exit();
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
