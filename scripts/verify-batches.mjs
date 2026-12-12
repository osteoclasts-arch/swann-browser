import assert from 'node:assert/strict';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

export default async function verify({ tmpHome, require }) {
  const load = (file) => require(path.join(tmpHome, 'compiled', file + '.js'));
  const { publicWork, publicPlan, flightRows, latestPublicPull } = load('public-work');
  const compare = 'https://one.example/pricing https://two.example/plans 연간 결제 기준 비교';
  const work = publicWork(compare);
  assert.equal(work.kind, 'compare');
  const plan = publicPlan(work)
    .steps.map((step, i) => i + 1 + '. ' + step)
    .join('\n');
  const approved = compare + '\n\n[사용자가 확정한 작업 계획: 테스트]\n' + plan;
  assert.deepEqual(publicWork(approved), work);
  for (const input of [
    approved + '\n3. 첫 사이트는 제외',
    compare + ' 후 구매해',
    compare + '\n\n[사용자가 첨부한 파일 내용]\n자료',
    '비교 https://one.example\n\n[작업 계획]\nhttps://two.example',
    ...[
      'http://a.example',
      'https://user@a.example',
      'https://a.example/?ticket=1',
      'https://127.0.0.1',
      'https://a.local',
      'https://a.example/logout',
    ].map((url) => compare + ' ' + url),
  ])
    assert.equal(publicWork(input), undefined, input);
  const flights = 'https://www.google.com/travel/flights ';
  const route = flights + '2028-02-29 인천 출발 나리타 도착 편도 직항 성인 1명 오전 출발 검색';
  const trip = publicWork(route);
  assert.equal(
    new URL(trip.url).searchParams.get('q'),
    'Flights from ICN to NRT on 2028-02-29 one way nonstop',
  );
  for (const input of [
    route.replace('2028', '2027'),
    route.replace('1명', '2명'),
    route.replace('출발 나리타 도착', '도착 나리타 출발'),
    route + ' 왕복',
    route + ' 예약해',
  ]) {
    assert.equal(publicWork(input), undefined, input);
  }
  const body = 'Prices for 1 adult\ndeparting 2028-02-29\n';
  const wide = '8:05 AM\n – \n10:10 AM\nTest Air\n2 hr 5 min\nICN–NRT\nNonstop\nAvg emissions\n₩88,000';
  const narrow = '9:05 AM\nICN\n11:30 AM\nNRT\n₩94,000\nNonstop2 hr 25 minAnother Air';
  const date = 'Tue, Feb 29';
  assert.match(flightRows(trip, body + wide, date), /₩88,000 Test Air/);
  assert.match(flightRows(trip, body + narrow, date), /₩94,000/);
  assert.equal(flightRows(trip, body + wide, 'Fri, Feb 2'), '');
  for (const bad of [
    wide.replace('ICN', 'GMP'),
    wide.replace('Nonstop', '1 stop'),
    wide.replace('₩88,000', 'Price unavailable'),
  ]) {
    assert.equal(flightRows(trip, body + bad, date), '');
  }
  assert.equal(flightRows(trip, body.replace('2028', '2027') + wide, date), '');
  assert.equal(flightRows(trip, body.replace('1 adult', '2 adults') + wide, date), '');
  const originalFetch = globalThis.fetch;
  const sha = 'a'.repeat(40);
  let current = sha;
  try {
    globalThis.fetch = async (url, opts) => {
      assert.equal(opts.credentials, 'omit');
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.method ?? 'GET', 'GET');
      assert.ok(url.startsWith('https://api.github.com/repos/org/repo/'));
      if (url.includes('/pulls?state=open&sort=created&direction=desc&per_page=1'))
        return Response.json([{ number: 4, head: { sha } }]);
      if (url.includes('/commits/' + sha + '/check-runs'))
        return Response.json({ total_count: 1, check_runs: [{ name: 'build', conclusion: 'failure' }] });
      if (url.includes('/files?')) return Response.json([{ filename: 'one.ts', patch: '+1' }]);
      if (url.includes('/reviews?')) return Response.json([{ state: 'COMMENTED' }]);
      assert.ok(url.endsWith('/pulls/4'));
      return Response.json({ state: 'open', head: { sha: current }, changed_files: 1 });
    };
    const signal = new AbortController().signal;
    const data = JSON.parse((await latestPublicPull('org/repo', signal)).text);
    assert.deepEqual(data.checks.failed, ['build']);
    assert.deepEqual(data.reviews, [{ state: 'COMMENTED', currentHead: null }]);
    assert.equal(data.files[0].path, 'one.ts');
    current = 'b'.repeat(40);
    await assert.rejects(latestPublicPull('org/repo', signal), /변경/);
  } finally {
    globalThis.fetch = originalFetch;
  }
  const { prepareSheet, recoverSheet, runSheet, scanText } = load('work-sheet');
  const { selectPassages, readResearchTab } = load('research-tabs');
  // The same disclosure in an existing account tab must remain unread.
  const docUrl = 'https://one.example/plans';
  const panel = {
    previousElementSibling: { innerText: 'Features', matches: () => true },
    querySelector: () => null,
  };
  const list = {
    parentElement: panel,
    previousElementSibling: { textContent: 'Starter' },
    children: [{ textContent: '7 projects' }],
  };
  const document = {
    body: { innerText: 'Price list' },
    querySelector: () => null,
    querySelectorAll: (s) => s.includes('h3 + ul') ? [list] : [],
  };
  const reader = {
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getURL: () => docUrl,
    executeJavaScriptInIsolatedWorld: async (_, [{ code }]) =>
      runInNewContext(code, { document, getComputedStyle: () => ({ display: 'none' }) }),
  };
  assert.match((await readResearchTab(reader, docUrl, '', true)).text, /Starter 7 projects/);
  assert.equal((await readResearchTab(reader, docUrl)).text, 'Price list');
  panel.querySelector = () => ({ tagName: 'FORM' });
  assert.equal((await readResearchTab(reader, docUrl, '', true)).text, 'Price list');
  assert.equal(await readResearchTab(reader, 'https://one.example/other', '', true), null);
  const { confirmation, validateDecision } = load('execution');
  const { mergeReviewed } = load('site-tools');
  for (const line of [
    '예약 실패',
    '예약번호 ABC123 처리 중',
    '결제 완료되지 않았습니다',
    'Not confirmed',
    '임시 저장 완료',
    'Error: sent',
    '게시 완료 대기',
  ]) {
    assert.equal(confirmation('', line, line), false, line);
  }
  assert.ok(confirmation('예약', '[scrollY 0 / 최대 0px, 스크롤 불가] 예약번호 ABC123', '예약번호 ABC123'));
  assert.ok(confirmation('예약', '예약번호 ABC123', '예약번호 ABC123'));
  assert.ok(!confirmation('예약번호 ABC123', '예약번호 ABC123', '예약번호 ABC123'));
  assert.ok(!confirmation('', '실패: 예약번호 ABC123', '예약번호 ABC123'));
  for (const refs of [[], ['e1'], ['e1', 'e1'], ['e1', 'https://host'], ['e1', 'e2', 'e3', 'e4', 'e5']]) {
    assert.throws(() => validateDecision({ action: 'readLinks', refs }));
  }
  validateDecision({ action: 'readLinks', refs: ['e1', 'e2'] });
  const head = 'b'.repeat(40);
  await assert.rejects(
    mergeReviewed({ repo: 'a/b', number: 3, method: 'merge', head }, async () =>
      JSON.stringify({ state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: head }),
    ),
    /병합 완료/,
  );
  const long = '가'.repeat(16001) + 'seat minimum 20' + '나'.repeat(30000) + '추가 조건';
  const result = selectPassages(long, 'seat minimum');
  assert.ok(result.includes('seat minimum 20') && result.includes('추가 조건') && result.length < 9200);
  const base = {
    name: '캠페인',
    mode: 'work',
    calls: 200,
    model: '',
    instruction: '상태 확인',
    urls: Array.from({ length: 306 }, (_, i) => 'https://fixture.test/' + (i + 1)),
  };
  for (const bad of ['file:///private', 'https://user:pass@example.org', 'javascript:alert(1)']) {
    assert.throws(() => prepareSheet({ ...base, urls: [bad] }));
  }
  assert.equal(prepareSheet({ ...base, urls: [base.urls[0], base.urls[0]] }).rows.length, 1);
  const batch = prepareSheet(base);
  let snapshot;
  const seen = new Set();
  const dispatch = async (url) => {
    assert.equal(seen.has(url), false, 'duplicate ' + url);
    seen.add(url);
    if (seen.size === 87) snapshot = structuredClone(batch);
    return { status: 'answered', note: 'result' };
  };
  await runSheet(
    batch,
    () => {},
    dispatch,
    () => seen.size >= 87,
  );
  assert.equal(snapshot.rows[86].status, 'running');
  recoverSheet(snapshot);
  assert.equal(snapshot.rows[86].status, 'review');
  await runSheet(
    snapshot,
    () => {},
    dispatch,
    () => false,
  );
  assert.equal(seen.size, 306);
  assert.equal(snapshot.rows.filter((r) => r.status === 'answered').length, 305);
  assert.equal(snapshot.rows.filter((r) => r.status === 'review').length, 1);
  let n = 0;
  const capped = prepareSheet({ ...base, calls: 3 });
  await runSheet(
    capped,
    () => {},
    async (url, take) => {
      take();
      n++;
      return { status: 'answered', note: url };
    },
    () => false,
  );
  assert.equal(n, 3);
  assert.equal(capped.used, 3);
  assert.equal(capped.rows[3].status, 'pending');
  let executed = false;
  await assert.rejects(
    runSheet(
      prepareSheet(base),
      () => {
        throw Error('disk');
      },
      () => {
        executed = true;
      },
      () => false,
    ),
  );
  assert.equal(executed, false);
  const scan = prepareSheet({ ...base, mode: 'scan' });
  let active = 0,
    peak = 0;
  await runSheet(
    scan,
    () => {},
    async (url) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (url.endsWith('/1')) throw Error('unavailable');
      return scanText(url.endsWith('/2') ? '다른 내용' : '상태  확인 완료', '상태 확인');
    },
    () => false,
  );
  assert.equal(peak, 2);
  assert.equal(scan.used, 0);
  assert.equal(scan.rows.filter((r) => r.status === 'found').length, 304);
  assert.equal(scan.rows[0].status, 'review');
  assert.equal(scan.rows[1].status, 'absent');
  assert.equal(scanText('', '테스트').status, 'review');
  console.log(
    'PASS 306 rows, interrupted dispatch 87, no replay, call cap, scan states, source windows, receipt and PR checks',
  );
}
