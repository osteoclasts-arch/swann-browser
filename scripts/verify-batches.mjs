import assert from 'node:assert/strict';
import path from 'node:path';

export default async function verify({ tmpHome, require }) {
  const load = (file) => require(path.join(tmpHome, 'compiled', file + '.js'));
  const { prepareSheet, recoverSheet, runSheet, scanText } = load('work-sheet');
  const { selectPassages } = load('research-tabs');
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
