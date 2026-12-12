import { authPage, originalRequest } from './execution';
import type { WorkPlan } from '../shared/types';

export type Flight = {
  kind: 'flight';
  url: string;
  from: string;
  to: string;
  date: string;
  nonstop: boolean;
};
type PublicWork =
  | Flight
  | { kind: 'explore'; url: string }
  | { kind: 'pull'; repo: string; url: string }
  | { kind: 'compare'; urls: string[] };

// Accept only explicitly named routes and a full calendar date. Never forward free-form tasks to search.
function flightSearch(text: string): Flight | undefined {
  if (
    !/편도|one.way/i.test(text) ||
    /왕복|round.trip|어린이|유아|아동|소아|비즈니스|일등석|두\s*명|business|first class|(?:[2-9]|\d{2,})\s*(?:인(?!천)|명|adults?|passengers?)/i.test(
      text,
    )
  )
    return;
  const dates = [...text.matchAll(/\b(20\d\d)(?:년\s*|[-./])(\d{1,2})(?:월\s*|[-./])(\d{1,2})(?!\d)/g)];
  if (dates.length !== 1) return;
  const [, y, m, d] = dates[0];
  const date = [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-');
  if (Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return;
  const airports: Record<string, string> = {
    김포: 'GMP',
    인천: 'ICN',
    제주: 'CJU',
    김해: 'PUS',
    대구: 'TAE',
    청주: 'CJJ',
    광주: 'KWJ',
    하네다: 'HND',
    나리타: 'NRT',
    간사이: 'KIX',
    후쿠오카: 'FUK',
    오키나와: 'OKA',
  };
  const hits = [
    ...text.matchAll(
      /김포|인천|제주|김해|대구|청주|광주|하네다|나리타|간사이|후쿠오카|오키나와|\b[A-Z]{3}\b/g,
    ),
  ].filter((x) => x[0] !== 'KRW');
  const legs = hits.map((x) => airports[x[0]] || x[0]);
  if (
    legs.length !== 2 ||
    legs[0] === legs[1] ||
    /도착|행|←/i.test(text.slice(hits[0].index, hits[1].index)) ||
    /\bto\b.*\bfrom\b/i.test(text)
  )
    return;
  const [from, to] = legs;
  const nonstop = /직항|nonstop/i.test(text);
  const q = 'Flights from ' + from + ' to ' + to + ' on ' + date + ' one way' + (nonstop ? ' nonstop' : '');
  return {
    kind: 'flight',
    from,
    to,
    date,
    nonstop,
    url: 'https://www.google.com/travel/flights?q=' + encodeURIComponent(q) + '&hl=en&curr=KRW',
  };
}

// An edited plan must run through the normal planner, including any source restrictions.
export function publicWork(goal: string): PublicWork | undefined {
  const work = classify(goal);
  if (!work) return;
  const extra = goal.indexOf('\n\n[');
  if (extra !== -1) {
    const plan = goal.slice(extra).match(/^\n\n\[사용자가 확정한 작업 계획:[^\n]+\]\n([\s\S]*)$/);
    if (
      !plan ||
      plan[1].trim() !==
        publicPlan(work)
          .steps.map((step, i) => i + 1 + '. ' + step)
          .join('\n')
    )
      return;
  }
  return work;
}

function classify(goal: string): PublicWork | undefined {
  if (/^\[/.test(goal)) return;
  const request = originalRequest(goal);
  if (/비공개|사내\s*(?:웹|자료|시스템)|\bprivate\s+(?:site|web|data)\b/i.test(request)) return;
  const raw = [...new Set(request.match(/https?:\/\/[^\s"'<>)\]]+/gi) || [])];
  const readOnly =
    /공개\s*(?:웹|사이트|페이지|자료)|(?:조회|읽기|열람)만\s*허용|public web|read[ -]only/i.test(request);
  if (!raw.length && readOnly) {
    // A named domain is enough to start. Never send a private task as a search query.
    const hosts = [
      ...request.matchAll(
        /(?:^|\s)((?:[a-z\d-]+\.)+(?:org|com|net|edu|gov|io|dev|co\.kr|kr))(?=\s|$|에서|의)/gi,
      ),
    ];
    if (hosts.length === 1) raw.push('https://' + hosts[0][1] + '/');
  }
  if (!raw.length || raw.length > 4) return;
  const urls: string[] = [];
  for (const link of raw) {
    let u: URL;
    try {
      u = new URL(link);
    } catch {
      return;
    }
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.search ||
      u.hash ||
      authPage(u.href) ||
      !/\.[a-z]{2,}$/i.test(u.hostname) ||
      /\.(local|internal|localhost)$/.test(u.hostname) ||
      /\/(?:delete|logout|unsubscribe|accept|confirm|checkout|pay|auth)(?:\/|$)/i.test(u.pathname)
    )
      return;
    urls.push(u.href);
  }
  // Decline mixed read/write requests. Keep them in the normal, approval-gated Work loop.
  const text = request
    .replace(/https?:\/\/[^\s"'<>)\]]+/gi, ' ')
    .split(/[。!?\n]|\.\s/)
    .filter((s) => !/(금지|하지\s*마|넘어가지\s*마)/.test(s))
    .join(' ');
  if (
    /로그인|예약해|예약하|예매해|제출|저장해|발송|전송|보내|결제(?!\s*기준)|구매|변경해|병합해|머지해|업로드|삭제|\b(send|submit|book|buy|pay|delete|merge|publish|upload)\b/i.test(
      text,
    )
  )
    return;
  if (urls.length === 1) {
    if (/^https:\/\/www\.google\.com\/travel\/flights\/?$/.test(urls[0])) return flightSearch(text);
    const repo = urls[0].match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pulls\/?$/i)?.[1];
    if (
      repo &&
      /최근|최신|latest|newest/i.test(text) &&
      /열린|오픈|open/i.test(text) &&
      !/내가|나에게|직접 리뷰 요청|assigned|@me|\d+\s*(?:건|개)/i.test(text)
    )
      return { kind: 'pull', repo, url: urls[0] };
    if (
      !repo &&
      readOnly &&
      !/내 계정|로그인해서|개인화|나의|직접 리뷰 요청|동영상 요약|영상 요약|이 페이지에서/.test(request)
    )
      return { kind: 'explore', url: urls[0] };
  } else if (/비교|대조|골라|추천|요약|compare|summari[sz]e/i.test(text)) {
    return { kind: 'compare', urls };
  }
}

export function publicPlan(work: PublicWork): WorkPlan {
  const steps =
    work.kind === 'explore'
      ? [
          new URL(work.url).hostname + '에서 로그인 없이 공개 문서를 읽습니다.',
          '사이트와 공식 문서에 있는 관련 링크를 따라가고, 수치와 출처를 검토합니다.',
        ]
      : work.kind === 'compare'
        ? [
            work.urls.map((url) => new URL(url).hostname).join(', ') + '에서 공개 원문을 함께 읽습니다.',
            '요청한 조건과 수치를 대조하고 출처별 근거를 확인합니다.',
          ]
        : work.kind === 'pull'
          ? [
              work.repo + '의 공개 PR을 GitHub 공개 API에서 생성일순으로 확인합니다.',
              '변경 파일과 해당 커밋의 검사 및 리뷰 상태를 대조합니다.',
            ]
          : [
              work.date +
                ' ' +
                work.from +
                ' → ' +
                work.to +
                ' 성인 1명 편도 운임을 Google 항공편에서 검색합니다.',
              '요청한 시간과 조건에 맞는 항공편을 원화로 비교합니다.',
            ];
  return {
    title: '공개 자료 조회',
    why: '계정에 접속하지 않고 공개된 자료를 확인합니다.',
    steps,
    where: 'background',
    estimate: '조회 후 원문 대조',
    risks: '예약·발송·병합 등 변경 작업은 진행하지 않습니다.',
  };
}

export async function latestPublicPull(repo: string, signal: AbortSignal) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.includes('..')) throw Error('저장소 주소를 확인하세요.');
  const base = 'https://api.github.com/repos/' + repo;
  async function read(path: string) {
    const response = await fetch(base + path, {
      signal,
      redirect: 'error',
      credentials: 'omit',
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) throw Error('GitHub 공개 조회 실패 · HTTP ' + response.status);
    return response.json();
  }
  const [pr] = await read('/pulls?state=open&sort=created&direction=desc&per_page=1');
  if (!pr) return { url: 'https://github.com/' + repo + '/pulls', text: '열린 PR 0건' };
  const n = pr.number,
    sha = pr.head?.sha;
  if (!Number.isSafeInteger(n) || !/^[a-f0-9]{40}$/.test(sha)) throw Error('PR 버전을 확인하지 못했습니다.');
  const path = '/pulls/' + n;
  const [files, checks, reviews] = await Promise.all([
    read(path + '/files?per_page=10'),
    read('/commits/' + sha + '/check-runs?per_page=100'),
    read(path + '/reviews?per_page=100'),
  ]);
  const current = await read(path);
  if (current.head?.sha !== sha || current.state !== 'open')
    throw Error('조회 중 PR이 변경되었습니다. 다시 확인해 주세요.');
  const url = 'https://github.com/' + repo + '/pull/' + n;
  const runs = checks.check_runs as { name: string; conclusion: string | null; status: string }[];
  const totals: Record<string, number> = {};
  for (const run of runs) {
    const status = run.conclusion || run.status;
    totals[status] = (totals[status] || 0) + 1;
  }
  return {
    url,
    text: JSON.stringify({
      listing: {
        source: 'GitHub public API',
        url: 'https://github.com/' + repo + '/pulls',
        filter: 'state=open, sort=created, direction=desc, first result',
        checkedAt: new Date().toISOString(),
      },
      number: n,
      title: current.title,
      created: pr.created_at,
      sha,
      draft: current.draft,
      checks: {
        url: url + '/checks',
        total: checks.total_count,
        observed: runs.length,
        totals,
        failed: runs
          .filter((r) => r.conclusion === 'failure')
          .slice(0, 10)
          .map((r) => r.name),
      },
      reviews: reviews.slice(-20).map((r: { state: string; commit_id?: string }) => ({
        state: r.state,
        currentHead: r.commit_id ? r.commit_id === sha : null,
      })),
      reviewLimit:
        '첫 100건 중 마지막 20건. currentHead가 true인 경우만 현재 커밋의 리뷰. 필수 승인 정책 미확인',
      filesUrl: url + '/files',
      fileCount: current.changed_files,
      files: files.slice(0, 4).map((f: { filename: string; patch?: string }) => ({
        path: f.filename,
        patch: f.patch?.slice(0, 1300),
      })),
    }),
    excerpt: current.changed_files > 4 || runs.length < checks.total_count || reviews.length > 20,
  };
}

export function flightRows(work: Flight, body: string, departure: string) {
  const expected = new Date(work.date).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  });
  if (
    !/\bfor 1 adult\b/i.test(body) ||
    !departure.trim().endsWith(expected) ||
    body.match(/departing (20\d\d-\d\d-\d\d)/)?.[1] !== work.date ||
    /fetching results|loading results/i.test(body)
  )
    return '';
  const rows: string[] = [];
  function add(from: string, to: string, dep: string, arr: string, price: string, info: string) {
    if (from !== work.from || to !== work.to || (work.nonstop && !/\bNonstop/i.test(info))) return;
    rows.push([dep, from, arr, to, price, info].join(' '));
  }
  // Compact and wide layouts put the carrier and fare on different lines.
  for (const [, dep, from, arr, to, price, info] of body.matchAll(
    /(\d{1,2}:\d\d [AP]M)\n([A-Z]{3})\n(\d{1,2}:\d\d [AP]M)\n([A-Z]{3})\n(₩[\d,]+)\n([^\n]+)/g,
  )) {
    add(from, to, dep, arr, price, info);
  }
  for (const [, dep, arr, carrier, from, to, stops, price] of body.matchAll(
    /(\d{1,2}:\d\d [AP]M)\n[ \u00a0]*[–-][ \u00a0]*\n(\d{1,2}:\d\d [AP]M)\n([^\n]+)\n[^\n]*\n([A-Z]{3})[–-]([A-Z]{3})\n([^\n]+)\n(?:[^\n₩]*\n){0,3}(₩[\d,]+)/g,
  )) {
    add(from, to, dep, arr, price, carrier + ' ' + stops);
  }
  return rows.length
    ? work.date +
        ' ' +
        work.from +
        ' ' +
        work.to +
        ' one way, for 1 adult, KRW. 화면에 가격이 표시된 편만 비교하며 미표시 운임은 제외합니다.\n' +
        rows.join('\n')
    : '';
}
