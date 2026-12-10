import { execFile } from 'node:child_process';

// 화면 클릭 대신 쓰는 사이트 도구. GitHub는 `gh` CLI를 인자 배열로 호출한다(셸 보간 없음).

export interface SiteTool {
  name: string;
  description: string;
  args: Record<string, string>;
  risk: 'low' | 'high';
  run: (args: Record<string, unknown>) => Promise<string>;
}

const FALLBACK = '화면 조작으로 대신하세요';
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const NUM_RE = /^[1-9]\d{0,8}$/;
const METHODS = ['merge', 'squash', 'rebase'];

export function validRepo(v: unknown): string {
  if (typeof v !== 'string' || !REPO_RE.test(v) || v.includes('..')) throw new Error('repo는 owner/name 형식이어야 합니다.');
  return v;
}
export function validNumber(v: unknown): string {
  const s = String(v ?? '');
  if (!NUM_RE.test(s)) throw new Error('number는 양의 정수여야 합니다.');
  return s;
}
export function validMethod(v: unknown): string {
  if (typeof v !== 'string' || !METHODS.includes(v)) throw new Error('method는 merge|squash|rebase 중 하나여야 합니다.');
  return v;
}

function gh(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'gh',
      args,
      {
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}` },
      },
      (err, stdout, stderr) => {
        const out = `${stdout || ''}${stderr || ''}`.trim();
        if (err) {
          const e = err as NodeJS.ErrnoException;
          if (e.code === 'ENOENT') return reject(new Error(`gh CLI가 설치되어 있지 않습니다. ${FALLBACK}.`));
          if (/auth login|not logged|authentication|GH_TOKEN/i.test(out)) {
            return reject(new Error(`gh에 로그인되어 있지 않습니다. ${FALLBACK}.`));
          }
          return reject(new Error(out.slice(0, 500) || e.message));
        }
        resolve(out.length > 4000 ? `${out.slice(0, 4000)}\n…(잘림)` : out);
      }
    );
  });
}

export const SITE_TOOLS: SiteTool[] = [
  {
    name: 'gh_my_prs',
    description: '내가 만든 열린 GitHub PR과 리뷰 요청받은 PR 목록을 저장소 이름 없이 바로 조회',
    args: {},
    risk: 'low',
    run: async () => {
      const authored = await gh(['search', 'prs', '--author=@me', '--state=open', '--limit', '20']).catch(() => '');
      const review = await gh(['search', 'prs', '--review-requested=@me', '--state=open', '--limit', '20']).catch(() => '');
      const sections: string[] = [];
      sections.push(`[내가 만든 열린 PR]\n${authored || '(없음)'}`);
      sections.push(`[리뷰 요청받은 PR]\n${review || '(없음)'}`);
      return sections.join('\n\n');
    },
  },
  {
    name: 'pr_list',
    description: 'GitHub 저장소의 열린 PR 목록',
    args: { repo: 'owner/name' },
    risk: 'low',
    run: (a) => gh(['pr', 'list', '--repo', validRepo(a.repo), '--limit', '30']),
  },
  {
    name: 'pr_view',
    description: 'GitHub PR 상세(제목·상태·본문·리뷰)',
    args: { repo: 'owner/name', number: 'PR 번호' },
    risk: 'low',
    run: (a) => gh(['pr', 'view', validNumber(a.number), '--repo', validRepo(a.repo)]),
  },
  {
    name: 'pr_checks',
    description: 'GitHub PR의 CI 체크 상태',
    args: { repo: 'owner/name', number: 'PR 번호' },
    risk: 'low',
    run: (a) => gh(['pr', 'checks', validNumber(a.number), '--repo', validRepo(a.repo)]),
  },
  {
    name: 'pr_merge',
    description: 'GitHub PR 머지(되돌리기 어려움, 사용자 승인 필요)',
    args: { repo: 'owner/name', number: 'PR 번호', method: 'merge|squash|rebase' },
    risk: 'high',
    run: (a) => {
      const method = validMethod(a.method);
      return gh(['pr', 'merge', validNumber(a.number), '--repo', validRepo(a.repo), `--${method}`]);
    },
  },
];
