const NAME = 'Swann local performance',
  entry = (await listTaskSpaces()).find((s) => s.name === NAME);
if (entry && entry.ownership === 'agentDelegatedToUser') throw Error('User control');
const task = !entry
  ? await createTaskSpace(NAME)
  : entry.ownership === 'user'
    ? await claimTaskSpace(NAME)
    : await useTaskSpace(NAME);
const page = task.page('p1');
const endpoint = 'ENDPOINT';
async function request(payload) {
  const response = await fetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
  if (!response.ok) throw Error('Test server ' + response.status);
  return response.json();
}
const api = {
  name: 'ego',
  waitReview: () =>
    page.waitForFunction(() => /Verified|Mismatch/.test(document.body.innerText), undefined, {
      timeout: 4000,
    }),
  open: (url) => page.goto(url),
  snapshot: () => page.snapshot({ scope: 'full_page' }),
  click: (ref, label) => page.click(ref, { label }),
  fill: (ref, text) => page.fill(ref, text),
  scroll: async () => {
    await page.mouse.move(120, 240);
    await page.mouse.wheel(0, 1200, { label: 'Inspect more rows' });
  },
};

for (const n of ROUNDS) {
  const kinds =
    typeof SUITE !== 'undefined'
      ? SUITE
      : typeof policy === 'function'
        ? ['reroute', 'audit']
        : ['source', 'edit', 'index', 'books'];
  for (const kind of kinds.slice(n % kinds.length).concat(kinds.slice(0, n % kinds.length))) {
    const order = (n + kinds.indexOf(kind)) % 2 === 0 ? ['swann', 'ego'] : ['ego', 'swann'];
    for (const app of order) {
      const args = { op: 'run', kind, n, app };
      const start = await request(args);
      const out = app === 'swann' ? start : await trial(api, kind, start.url);
      const check = await request({ op: 'check', ticket: out.ticket, notes: out.notes });
      const ok = Boolean(!out.error && check.valid);
      console.log(JSON.stringify({ n, kind, app, first: app === order[0], ok, ...out, trace: check.trace }));
    }
  }
}
