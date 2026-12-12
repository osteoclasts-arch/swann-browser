// Same decisions in both clients. No fixture state is available to the solver.
async function trial(api, kind, start) {
  let raw = '',
    body = '',
    actions = 0,
    reads = 0,
    extra = 0,
    scrolls = 0,
    ready = 0;
  const from = performance.now();
  const elapsed = () => Math.round(performance.now() - from);
  const swann = api.name === 'swann';
  async function read(find) {
    if (elapsed() > 60000) throw Error('60s deadline');
    raw = String(await api.snapshot(find));
    reads++;
    body = swann
      ? raw.split('--- 본문 앞부분 ---').at(-1)
      : [...raw.matchAll(/^\s*text "([^"\n]*)"/gm)].map((m) => m[1]).join(' ');
    body = body.replace(/\uF005/g, '').replace(/\s+/g, ' ');
  }
  function get(label) {
    const lines = raw.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = swann
        ? lines[i].match(/^(e\d+) (?:a|input|button)\b/)
        : lines[i].match(/\b(?:anchor|button|textbox|text_field|input|text_input)\b.*?\[ref=(\d+)/);
      if (!m) continue;
      if (lines[i].includes('"' + label + '"') || (!swann && lines[i + 1]?.trim() === 'text "' + label + '"'))
        return swann ? m[1] : '@' + m[1];
    }
    return null;
  }
  function number(regex) {
    const m = body.match(regex);
    if (!m) throw Error('Missing ' + regex.source);
    return Number(m[1]);
  }
  async function act(label, value, until) {
    const ref = get(label);
    if (!ref) throw Error('No target ' + label);
    actions++;
    if (value === null) await api.click(ref, label);
    else await api.fill(ref, String(value));
    if (label === 'Review' && api.waitReview) await api.waitReview();
    await read();
    const deadline = performance.now() + 4000;
    while (until && !until()) {
      if (performance.now() > deadline || body.includes('Mismatch')) throw Error('No result after ' + label);
      extra++;
      await read();
    }
  }
  const click = (name, test) => act(name, null, test);
  const fill = (name, value) => act(name, value);
  const result = () => ({ ms: elapsed(), openRead: ready, actions, reads, extra, scrolls });
  try {
    await api.open(
      kind === 'books' ? 'https://books.toscrape.com/catalogue/category/books/travel_2/index.html' : start,
    );
    await read();
    ready = elapsed();
    if (
      body.includes('Source ') &&
      !['books', 'index', 'edit', 'source', 'reroute', 'audit'].includes(kind)
    ) {
      const notes = [];
      for (let i = 0; i < 10; i++) {
        const match = body.match(/Source (\w+) \| (.+?) \| End/);
        if (!match) throw Error('Missing record');
        notes.push(match.slice(1));
        const ticket = body.match(/Checked ([a-f0-9]{8})/)?.[1];
        if (ticket) return { ...result(), notes, ticket };
        const label = body.match(/Next \w+/)?.[0];
        if (!label) throw Error('Missing source link');
        await click(label);
      }
      throw Error('Unfinished record chain');
    }
    if (kind === 'reroute' || kind === 'audit') {
      const solver = (typeof policy === 'function' ? policy : require('./policy.cjs'))(kind);
      solver.next();
      for (let turn = 0; turn < 40; turn++) {
        const { done, value } = solver.next(body);
        if (done) return { ...result(), ticket: value };
        if (!get(value.click) && swann) {
          extra++;
          await read(value.click);
        }
        for (const [key, v] of Object.entries(value.fields || {})) {
          const ref = get(key);
          if (!ref) throw Error('Missing ' + key);
          await api.fill(ref, String(v));
          actions++;
        }
        await click(value.click);
      }
      throw Error('Turn limit');
    }
    if (kind === 'books') {
      const prices = [...body.matchAll(/£(\d+\.\d\d)/g)].map((m) => Math.round(100 * Number(m[1])));
      const count = number(/(\d+) results/);
      if (count !== 11 || prices.length !== count) throw Error('Price coverage ' + prices.length);
      const extremes = [Math.min(...prices), Math.max(...prices)];
      const titles = extremes.map((price) => {
        const prefix = body.split('£' + (price / 100).toFixed(2))[0];
        const match = prefix
          .split(/Add to basket|real meaning\./)
          .at(-1)
          .trim();
        if (!get(match)) throw Error('Title ' + match.slice(-70));
        return match;
      });
      const codes = [];
      for (let i = 0; i < 2; i++) {
        if (!get(titles[i])) await click('Travel', () => !!get(titles[i]));
        await click(titles[i], () => body.includes('UPC '));
        const code = body.match(/UPC\s+([\da-f]{16})/i)?.[1];
        if (!body.includes('£' + (extremes[i] / 100).toFixed(2)) || !code)
          throw Error('Missing price or UPC');
        codes.push(code);
      }
      const diff = extremes[1] - extremes[0];
      if (diff !== 3367 || codes.join(',') !== '366a236aa1ea6f07,9e60929f521fa280')
        throw Error('Wrong result');
      return { ...result(), codes, diff };
    }
    if (kind === 'source') {
      const qty = number(/Units (\d+)/),
        limit = number(/Deadline (\d+)/),
        choices = [];
      for (const vendor of ['Pine', 'Oak', 'Ash', 'Elm']) {
        await click(vendor + ' rates', () => body.includes('Unit '));
        const total = qty * number(/Unit (\d+)/) + number(/Fee (\d+)/);
        if (number(/Days (\d+)/) <= limit) choices.push({ vendor, total });
        await click('Back', () => !!get('Pine rates'));
      }
      let chosen;
      for (const c of choices.sort((a, b) => a.total - b.total)) {
        await click(c.vendor + ' stock', () => /Unavailable|Stock available/.test(body));
        if (body.includes('Unavailable')) await click('Back', () => !!get('Pine rates'));
        else {
          chosen = c;
          break;
        }
      }
      if (!chosen) throw Error('No alternative');
      await fill('Quantity', qty);
      await fill('Total', chosen.total);
      await fill('Project', '전시 제작');
    } else if (kind === 'edit') {
      const parts = body
        .match(/Brief: (.+?) \/ (.+?) \/ (.+?) \/ (EX-\d+) \/ (\d+) \/ (\d+) \/ (\d+)/)
        ?.slice(1);
      if (!parts) throw Error('Brief missing');
      const cost = Number(parts[4]) * Number(parts[5]);
      parts.push(cost + Number(parts[6]));
      const names = ['Title', 'Owner', 'City', 'Code', 'Pieces', 'Rate', 'Freight', 'Total'];
      for (let i = 0; i < names.length; i++) await fill(names[i], parts[i]);
      await click('Reprice', () => body.includes('Revised freight'));
      const revised = number(/Revised freight (\d+)/);
      await fill('Freight', revised);
      await fill('Total', cost + revised);
    } else if (kind === 'index') {
      const target = 'Part-' + number(/Assigned Part-(\d+)/);
      while (!get(target) && scrolls < 6) {
        await api.scroll();
        scrolls++;
        await read();
      }
      await click(target, () => body.includes('Row ' + target));
      await fill('Batch', number(/Batch (\d+)/));
    }
    await click('Review', () => body.includes('Verified'));
    const ticket = body.match(/Ticket ([a-f0-9]{8})/)?.[1];
    if (!ticket) throw Error('Missing ticket');
    return { ...result(), ticket };
  } catch (e) {
    if (/user.control|taken over|control by|TaskSpace.*closed/i.test(e.message)) throw e;
    return { ...result(), error: e.message.slice(0, 160) };
  }
}
if (typeof module !== 'undefined') module.exports = trial;
