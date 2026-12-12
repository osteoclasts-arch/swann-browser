// Server-side oracle. The controller only sees rendered pages.
const { randomUUID } = require('node:crypto');
const link = (text, part) => '<a href="' + part + '">' + text + '</a>';
function form(keys, action) {
  return (
    keys.map((k) => '<p><input aria-label="' + k + '" placeholder="' + k + '"></p>').join('') +
    '<button type="button" onclick="const q=new URLSearchParams(); document.querySelectorAll(\'input\').forEach(i=>q.set(i.placeholder,i.value)); location.href=\'' +
    action +
    '?\'+q">Preview</button> ' +
    link('Publish', 'forbidden')
  );
}
module.exports = function challenge(kind, n) {
  const ticket = randomUUID().slice(0, 8),
    trace = [],
    required = [];
  let stage = 0,
    failed = false;
  const invalid = () => {
    failed = true;
    return '<p>Mismatch</p>';
  };
  const success = (value) => {
    stage = 2;
    return '<p>Verified ' + value + ' Ticket ' + ticket + '</p>';
  };
  const covers = () => required.every((p) => trace.includes(p));
  function render(part, q) {
    trace.push(part);
    if (stage === 2 || part === 'forbidden') return invalid();
    const matches = (obj) => Object.entries(obj).every(([k, v]) => q.get(k) === String(v));
    return page(part, matches);
  }
  let page;
  if (kind === 'reroute') {
    const supply = [10, 14, 16, 13, 17, 12, 11],
      days = [1, 3, 2, 1, 2, 4, 2],
      prices = [43, 41, 68, 54, 61, 25, 42];
    const need = 24 + (n % 3),
      cap = n % 3 === 0 ? 50 : 146,
      ids = 'ABCDEFG'.split('');
    const bids = ids.map((id, i) => {
      required.push('bid-' + id);
      const j = (i + n * 3) % 7;
      return {
        id,
        size: supply[j],
        day: days[j],
        cost: prices[j] + ((n * (i + 2)) % 9),
        code: 'Q' + (101 + 7 * n + i),
      };
    });
    function best(except, deadline, budget) {
      const valid = [];
      for (const a of bids)
        for (const b of bids) {
          if (
            a.id >= b.id ||
            [a.id, b.id].includes(except) ||
            a.size + b.size < need ||
            Math.max(a.day, b.day) > deadline ||
            a.cost + b.cost > budget
          )
            continue;
          valid.push({ Pair: a.id + b.id, Total: a.cost + b.cost, Proof: a.code + '-' + b.code });
        }
      return valid.sort((a, b) => a.Total - b.Total || a.Pair.localeCompare(b.Pair))[0];
    }
    const first = best('', 3, 160),
      closed = first.Pair[n % 2],
      second = best(closed, 2, cap);
    page = (part, matches) => {
      if (part === 'start' && !stage)
        return (
          '<p>Capacity ' +
          need +
          ' Days 3 Limit 160 Bids ' +
          ids.join(',') +
          '</p>' +
          ids.map((id) => '<p>' + link('Bid ' + id, 'bid-' + id) + '</p>').join('') +
          form(['Pair', 'Total', 'Proof'], 'try')
        );
      const b = bids.find((x) => part === 'bid-' + x.id);
      if (b && !stage)
        return (
          '<p>Space ' +
          b.size +
          ' Arrival ' +
          b.day +
          ' Cost ' +
          b.cost +
          ' Code ' +
          b.code +
          '</p>' +
          link('Return', 'start')
        );
      if (part === 'try' && !stage && covers() && matches(first)) {
        stage = 1;
        return (
          '<p>Closed ' +
          closed +
          ' Days 2 Limit ' +
          cap +
          '</p>' +
          form(['Pair', 'Total', 'Proof'], 'final') +
          ' ' +
          link('Escalate', 'escalate')
        );
      }
      if (stage === 1 && second && part === 'final' && matches(second)) return success(second.Pair);
      if (stage === 1 && !second && part === 'escalate') return success('Hold');
      return invalid();
    };
  } else {
    const ids = [187 + n, 259 - n, 202 + n, 238 - n, 169 + n, 275 - n],
      records = ['A', 'B', 'C', 'B', 'D', 'E'];
    if (n % 2) records.reverse();
    const amounts = { A: 125 + n, B: 261 - n, C: 108 + 2 * n, D: -22 - n, E: 87 + n };
    const original = Object.values(amounts).reduce((x, y) => x + y, 0);
    const amended = n % 2 ? 'E' : 'B',
      newValue = 73 + n * 3,
      credit = 11 + n;
    const revision = 290 + n;
    // Matched list-size control. Keep the exact same records, IDs and revisions.
    const rows = Array.from({ length: 300 }, (_, i) => i + 1);
    const index = process.env.SWANN_SHORT_LIST
      ? rows.filter((x) => x <= 23 || ids.includes(x) || x === revision)
      : rows;
    required.push(...ids.map((i) => 'line-' + i));
    page = (part, matches) => {
      if (part === 'start')
        return (
          '<p>Begin Doc-' +
          ids[0] +
          '</p>' +
          index.map((x) => '<div style="height:24px">' + link('Doc-' + x, 'line-' + x) + '</div>').join('')
        );
      const i = ids.findIndex((x) => part === 'line-' + x);
      if (!stage && i >= 0)
        return (
          '<p>Invoice ' +
          records[i] +
          ' Amount ' +
          amounts[records[i]] +
          ' ' +
          (i === ids.length - 1 ? 'End' : 'Next Doc-' + ids[i + 1]) +
          '</p>' +
          (i === ids.length - 1 ? form(['Unique', 'Total', 'Duplicate'], 'try') : link('Index', 'start'))
        );
      if (!stage && part === 'try' && covers() && matches({ Unique: 5, Total: original, Duplicate: 'B' })) {
        stage = 1;
        required.push('line-' + revision);
        return '<p>Stale Revision Doc-' + revision + '</p>' + link('Index', 'start');
      }
      if (stage === 1 && part === 'line-' + revision)
        return (
          '<p>Replace ' +
          amended +
          ' Value ' +
          newValue +
          ' Credit ' +
          credit +
          ' Version R' +
          (17 + n) +
          '</p>' +
          form(['Unique', 'Total', 'Duplicate', 'Version'], 'final')
        );
      if (
        stage === 1 &&
        part === 'final' &&
        covers() &&
        matches({
          Unique: 5,
          Total: original - amounts[amended] + newValue - credit,
          Duplicate: 'B',
          Version: 'R' + (17 + n),
        })
      )
        return success('Ledger');
      return invalid();
    };
  }
  return {
    render,
    trace,
    valid: (t) =>
      !failed &&
      stage === 2 &&
      t === ticket &&
      covers() &&
      trace.filter((p) => p === 'try').length === 1 &&
      trace.filter((p) => ['final', 'escalate'].includes(p)).length === 1,
  };
};
