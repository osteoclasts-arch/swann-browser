// Deterministic, observation-driven controller shared by both clients and the local agent test.
function* policy(kind) {
  let body = yield;
  const read = (re) => {
    const v = body.match(re)?.[1];
    if (v === undefined) throw Error('Missing ' + re.source);
    return v;
  };
  const num = (re) => Number(read(re));
  const preview = (fields) => ({ fields, click: 'Preview' });
  if (kind === 'reroute') {
    const capacity = num(/Capacity (\d+)/),
      book = [];
    function choose() {
      const days = num(/Days (\d+)/),
        limit = num(/Limit (\d+)/),
        closed = body.match(/Closed (\w)/)?.[1];
      const available = book.filter((q) => q.days <= days && q.id !== closed);
      let best;
      for (const [i, x] of available.entries())
        for (const y of available.slice(i + 1)) {
          const Pair = x.id + y.id,
            Total = x.price + y.price;
          if (x.size + y.size < capacity || Total > limit) continue;
          if (!best || best.Total > Total || (best.Total === Total && best.Pair > Pair))
            best = { Pair, Total, Proof: x.code + '-' + y.code };
        }
      return best;
    }
    for (const id of read(/Bids ([A-Z,]+)/)
      .split(',')
      .sort()) {
      body = yield { click: 'Bid ' + id };
      book.push({
        id,
        size: num(/Space (\d+)/),
        days: num(/Arrival (\d+)/),
        price: num(/Cost (\d+)/),
        code: read(/Code (\w+)/),
      });
      body = yield { click: 'Return' };
    }
    body = yield preview(choose());
    read(/Closed (\w)/);
    const next = choose();
    body = yield next ? preview(next) : { click: 'Escalate' };
  } else {
    const ledger = new Map(),
      seen = new Set();
    let duplicate;
    let key = read(/Begin (Doc-\d+)/);
    while (true) {
      if (seen.has(key)) throw Error('Cycle');
      seen.add(key);
      body = yield { click: key };
      const id = read(/Invoice (\w+)/),
        value = num(/Amount (-?\d+)/);
      if (ledger.has(id)) {
        if (ledger.get(id) !== value) throw Error('Conflict');
        duplicate = id;
      }
      ledger.set(id, value);
      if (body.includes('End')) break;
      key = read(/Next (Doc-\d+)/);
      body = yield { click: 'Index' };
    }
    const totals = (credit = 0) => ({
      Unique: ledger.size,
      Total: [...ledger.values()].reduce((a, b) => a + b, 0) - credit,
      Duplicate: duplicate,
    });
    body = yield preview(totals());
    const revision = read(/Stale Revision (Doc-\d+)/);
    body = yield { click: 'Index' };
    body = yield { click: revision };
    const id = read(/Replace (\w+)/);
    if (!ledger.has(id)) throw Error('Unknown correction');
    ledger.set(id, num(/Value (-?\d+)/));
    body = yield preview({ ...totals(num(/Credit (\d+)/)), Version: read(/Version (\w+)/) });
  }
  return read(/Verified \w+ Ticket ([a-f0-9]{8})/);
}
if (typeof module !== 'undefined') module.exports = policy;
