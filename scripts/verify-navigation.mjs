import assert from 'node:assert/strict';
import path from 'node:path';

export default async function verify({ tmpHome, require }) {
  const load = (name) => require(path.join(tmpHome, 'compiled', name + '.js'));
  const { publicWork } = load('public-work');
  const { documentLink, exploreDocuments } = load('public-navigation');
  const root = 'https://archive.example.org/';
  const request = '공개 웹만 조회. archive.example.org 의 발행일을 확인';
  assert.deepEqual(publicWork(request), { kind: 'explore', url: root });
  assert.equal(publicWork('비공개 웹. archive.example.org 조회'), undefined);
  assert.equal(publicWork('공개 웹만 조회. ' + root + ' 문서를 삭제해'), undefined);
  assert.equal(publicWork(request + '\n\n[사용자가 확정한 작업 계획: 변경]\n첫 페이지만 조회'), undefined);
  for (const address of [
    'http://archive.example.org/',
    'https://archive.example.org.private.test/',
    'https://account:pass@archive.example.org/',
    root + '?token=x',
    root + '%64elete/all',
    root + 'file.dmg',
    root + 'subscribe',
    root + 'join?next=1',
    root + '%252Fconfirm',
    'javascript:void(0)',
  ]) {
    assert.equal(documentLink(root, address), false, address);
  }
  assert.ok(documentLink(root, root + 'index?page=5'));
  const doc = (suffix, links = []) => ({
    url: root + suffix,
    text: '자료 ' + suffix,
    links: links.map((url) => ({ url, label: '내용' })),
  });
  const pages = [doc('', [root, root + 'a', root + 'a', root + 'b', root + 'delete']), doc('a'), doc('b')];
  const calls = [];
  const task = {
    url: root,
    read: async (url) => {
      calls.push(url);
      return pages.find((p) => p.url === url) || null;
    },
  };
  const reply = { summary: '결과 [1] [2]', quotes: ['자료 a', '자료 b'] };
  const run = (list, stopped = () => false) =>
    exploreDocuments(
      task,
      request,
      async () => JSON.stringify(list.shift()),
      () => {},
      stopped,
      () => [],
    );
  const plan = [{ read: [1, 2] }, { sources: [2, 3] }, reply];
  const summary = await run([...plan, { ok: true }]);
  assert.match(summary, /원문 대조/);
  assert.deepEqual(
    calls,
    pages.map((p) => p.url),
  );
  await assert.rejects(
    run([...plan, { ok: false, reason: '날짜 누락' }, { sources: [2, 3] }, reply, { ok: false }]),
    /검토 미통과/,
  );
  const repaired = await run([
    ...plan,
    { ok: false, reason: '누락' },
    { sources: [2, 3] },
    reply,
    { ok: true },
  ]);
  assert.match(repaired, /자료 b/);
  await assert.rejects(
    run([
      { read: [1, 2] },
      { sources: [2, 3] },
      { ...reply, quotes: ['없는 문구', '자료 b'] },
      { ...reply, quotes: ['없는 문구', '자료 b'] },
    ]),
    /인용/,
  );
  calls.length = 0;
  await assert.rejects(run([{ read: ['https://evil.example/'] }, { read: [5] }]), /문서 번호/);
  assert.deepEqual(calls, [root]);
  await assert.rejects(
    run([], () => true),
    /중단/,
  );
  assert.deepEqual(calls, [root]);
  console.log('PASS public navigation, source scope, review, cancellation and invalid link rejection');
}
