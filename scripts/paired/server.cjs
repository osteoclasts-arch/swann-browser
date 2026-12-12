// Disposable test pages. No external writes, payments, credentials or live user tabs.
const http = require('node:http');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const trial = require('./trial.cjs');
const office = require('./office.cjs');

const button = (name, url) => '<a href="' + url + '">' + name + '</a>';
const fields = (keys) =>
  keys.map((k) => '<p><input aria-label="' + k + '" placeholder="' + k + '"></p>').join('');
function review(url) {
  return `<button type="button" onclick="this.ariaBusy='true';this.textContent='Checking';
    const q = new URLSearchParams();
    document.querySelectorAll('input').forEach(e => q.set(e.placeholder,e.value));
    setTimeout(()=>location.href='${url}?'+q,380)">Review</button>`;
}

function fixture(kind, n) {
  const token = randomUUID().slice(0, 8),
    trace = [];
  const done = (value) => {
    trace.push('result');
    return '<p>Verified ' + value + ' Ticket ' + token + '</p>';
  };
  const qty = 8 + n;
  const vendors = ['Pine', 'Oak', 'Ash', 'Elm'];
  const costs = [
    [32, 19, 2],
    [29, 32, 1],
    [23, 20, 6],
    [31, 20, 2],
  ];
  const offer = (name) => costs[(vendors.indexOf(name) + n) % 4];
  const eligible = vendors
    .filter((v) => offer(v)[2] <= 2)
    .sort((a, b) => {
      const total = (v) => offer(v)[0] * qty + offer(v)[1];
      return total(a) - total(b);
    });
  const best = eligible[0],
    backup = eligible[1];
  assert.ok(backup && backup !== best);
  const line = 177 + n * 3;
  const sku = 'Part-' + line;
  function render(part, params) {
    trace.push(part);
    if (kind === 'source') {
      if (part === 'start')
        return (
          '<p>Units ' +
          qty +
          ' Deadline 2</p>' +
          vendors
            .map(
              (v) =>
                '<p>' +
                button(v + ' rates', 'rates-' + v) +
                ' ' +
                button(v + ' stock', 'stock-' + v) +
                '</p>',
            )
            .join('')
        );
      const [action, name] = part.split('-');
      if (!vendors.includes(name)) return 'Missing';
      const [unit, fee, days] = offer(name);
      if (action === 'rates')
        return '<p>Unit ' + unit + ' Fee ' + fee + ' Days ' + days + '</p>' + button('Back', 'start');
      if (action === 'stock')
        return name === best
          ? 'Unavailable ' + button('Back', 'start')
          : 'Stock available ' + name + fields(['Quantity', 'Total', 'Project']) + review('review-' + name);
      if (
        action === 'review' &&
        name === backup &&
        params.get('Quantity') === String(qty) &&
        params.get('Total') === String(qty * unit + fee) &&
        params.get('Project') === '전시 제작'
      )
        return done(name);
    }
    if (kind === 'edit') {
      const keys = ['Title', 'Owner', 'City', 'Code', 'Pieces', 'Rate', 'Freight', 'Total'];
      if (part === 'start')
        return (
          '<p>Brief: 한강의 봄 / 김하늘 / 서울 / EX-' +
          (150 + n) +
          ' / ' +
          qty +
          ' / 37 / 24</p>' +
          fields(keys) +
          `<button type="button" onclick="document.querySelector('output').textContent='Revised freight ${39 + n}';this.textContent='Updated'">Reprice</button> <output></output>` +
          review('review')
        );
      const expected = ['한강의 봄', '김하늘', '서울', 'EX-' + (150 + n), qty, 37, 39 + n, qty * 37 + 39 + n];
      if (part === 'review' && keys.every((key, i) => params.get(key) === String(expected[i])))
        return done('Exhibit');
    }
    if (kind === 'index') {
      if (part === 'start')
        return (
          '<p>Assigned ' +
          sku +
          '</p>' +
          Array.from(
            { length: 220 },
            (_, i) => '<div style="height:27px">' + button('Part-' + (i + 1), 'row-' + (i + 1)) + '</div>',
          ).join('')
        );
      if (part === 'row-' + line)
        return 'Row ' + sku + ' Batch ' + (2300 + n) + fields(['Batch']) + review('review');
      if (part === 'review' && params.get('Batch') === String(2300 + n)) return done(sku);
    }
    return '<p>Mismatch</p>';
  }
  function valid(ticket) {
    if (kind === 'books') return true;
    return (
      ticket === token &&
      trace.filter((s) => s === 'result').length === 1 &&
      trace.filter((s) => s.startsWith('review')).length === 1 &&
      (kind !== 'source' ||
        (vendors.every((v) => trace.includes('rates-' + v)) &&
          trace.indexOf('stock-' + best) >= 0 &&
          trace.indexOf('stock-' + best) < trace.indexOf('stock-' + backup))) &&
      (kind !== 'index' || trace.includes('row-' + line))
    );
  }
  return { render, valid, trace };
}

module.exports = async ({ wait, click }) => {
  await wait('.firstGuest:enabled');
  await click('.firstSkip');
  await wait('.tab-pill.active');
  const { port, token, pid } = JSON.parse(
    fs.readFileSync(path.join(os.homedir(), '.swann-browser/agent.json')),
  );
  assert.equal(pid, process.pid);
  async function cmd(cmd, args = {}) {
    const response = await fetch('http://127.0.0.1:' + port + '/v1', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token },
      body: JSON.stringify({ cmd, ...args }),
    });
    const out = await response.json();
    if (!out.ok) throw Error(out.error);
    return out.result;
  }
  let opened = false;
  const api = {
    name: 'swann',
    open: async (url) => {
      await cmd('open', { url, here: opened });
      opened = true;
    },
    snapshot: (find) => cmd('snapshot', { find }),
    click: (ref) => cmd('click', { ref }),
    fill: (ref, text) => cmd('type', { ref, text }),
    scroll: () => cmd('scroll', { dy: 1200 }),
  };
  const key = randomUUID();
  let base, finish, current;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { pathname, searchParams } = new URL(req.url, base);
      if (req.method === 'GET' && current && pathname.startsWith(current.prefix)) {
        const html = current.site.render(pathname.slice(current.prefix.length), searchParams);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end('<!doctype html><title>Test</title>' + html);
      }
      if (
        req.method !== 'POST' ||
        pathname !== '/' + key ||
        req.headers.origin ||
        req.headers.host !== new URL(base).host
      )
        return res.writeHead(404).end();
      let data = '';
      for await (const chunk of req) data += chunk;
      const { op, kind, n, app, ticket, notes } = JSON.parse(data);
      const reply = (obj) => res.end(JSON.stringify(obj));
      if (op === 'finish') {
        reply({});
        finish();
        return;
      }
      if (op === 'check')
        return reply({
          valid:
            current.site.valid(ticket) &&
            (!current.site.rows || JSON.stringify(current.site.rows) === JSON.stringify(notes)),
          trace: current.site.trace,
        });
      assert.equal(op, 'run');
      assert.ok(
        ['source', 'index', 'edit', 'books', 'audit', 'reroute', ...office.names].includes(kind) &&
          Number.isInteger(n) &&
          n >= 0 &&
          n <= 9,
      );
      current = {
        site: office.names.includes(kind)
          ? office.create(kind, n)
          : ['audit', 'reroute'].includes(kind)
            ? require('./challenges.cjs')(kind, n)
            : fixture(kind, n),
        prefix: '/' + randomUUID() + '/',
      };
      const url = base + current.prefix + 'start';
      if (app === 'swann') return reply(await trial(api, kind, url));
      assert.equal(app, 'ego');
      reply({ url });
    } catch (e) {
      console.error(e);
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    if (process.env.SWANN_ADAPTIVE === 'loop') {
      return await require('./agent.cjs')(cmd, (kind, n) => {
        current = { site: require('./challenges.cjs')(kind, n), prefix: '/' + randomUUID() + '/' };
        return { url: base + current.prefix + 'start', site: current.site };
      });
    }
    fs.writeFileSync(process.env.SWANN_COMPARE, base + '/' + key, { flag: 'wx', mode: 0o600 });
    await done;
  } finally {
    server.close();
  }
};
