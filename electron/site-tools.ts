import {workMath} from './work-math';
import { drafts } from './work-drafts';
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

const detailFields = 'number,title,url,state,createdAt,updatedAt,headRefOid,baseRefName,isDraft,mergeable,reviewDecision';
export async function mergeReviewed(a: Record<string,unknown>, run=gh){
 const repo=validRepo(a.repo), number=validNumber(a.number), method=validMethod(a.method);
 const head=a.head;
 if(typeof head!=='string'||!/^[a-f0-9]{40}$/i.test(head))throw Error('pr_view에서 현재 커밋을 먼저 확인하세요.');
 const view=['pr','view',number,'--repo',repo,'--json',detailFields];
 const before=JSON.parse(await run(view));
 if(before.headRefOid!==head||before.state!=='OPEN'||before.isDraft||before.mergeable!=='MERGEABLE'||['CHANGES_REQUESTED','REVIEW_REQUIRED'].includes(before.reviewDecision))
    throw Error('커밋 또는 병합 상태가 달라졌습니다. 재검토와 새 승인이 필요합니다.');
 await run(['pr','checks',number,'--repo',repo]);
 await run(['pr','merge',number,'--repo',repo,'--'+method,'--match-head-commit',head]);
 const result=await run(view);
 const after=JSON.parse(result);
 if(after.state!=='MERGED'||after.headRefOid!==head)
    throw Error('병합 요청 이후 동일 커밋의 병합 완료를 확인하지 못했습니다. 다시 실행하지 마세요.');
 return result;
}

export const SITE_TOOLS: SiteTool[] = [
  ...drafts,
  ...workMath,
  {
    name: 'gh_direct_reviews',
    description: '나에게 직접 리뷰 요청된 열린 GitHub PR만 조회. user-review-requested:@me. 팀 요청이나 내가 작성한 PR 목록은 조회하지 않음',
    args: {},
    risk: 'low',
    run: async () => {
      if (await gh(['api', 'user', '--jq', '.login != null']) !== 'true')
        throw Error('GitHub 로그인 상태를 확인하지 못했습니다.');
      const query = 'is:pr is:open user-review-requested:@me';
      const data = await gh(['api', '-X', 'GET', 'search/issues', '-f', 'q=' + query,
        '-f', 'sort=updated', '-F', 'per_page=10', '--jq',
        '{total_count,incomplete_results,items:[.items[]|{html_url,title,draft,created_at,updated_at}]}']);
      const result = JSON.parse(data);
      if (result.incomplete_results !== false || !Number.isInteger(result.total_count))
        throw Error('GitHub 검색이 불완전해 전체 건수를 확인할 수 없습니다.');
      return JSON.stringify({ authenticated: true, query, scope: '최근 업데이트 10건까지', ...result });
    },
  },
  {
    name: 'gh_my_prs',
    description: '내가 만든 열린 GitHub PR과 리뷰 요청받은 PR 목록을 저장소 이름 없이 바로 조회',
    args: {},
    risk: 'low',
    run: async () => {
      const search=(filter:string)=>gh(['search','prs',filter,'--state=open','--sort','created','--order','desc','--json','number,title,url,createdAt','--limit','20']);
      const [authored,review]=await Promise.all([search('--author=@me'),search('--review-requested=@me')]);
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
    run: (a) => gh(['pr', 'list', '--repo', validRepo(a.repo), '--limit', '30','--json','number,title,url,createdAt,headRefOid']),
  },
  {
    name: 'pr_view',
    description: 'GitHub PR 상태·최신 커밋·대상 브랜치·리뷰',
    args: { repo: 'owner/name', number: 'PR 번호' },
    risk: 'low',
    run: (a) => gh(['pr', 'view', validNumber(a.number), '--repo', validRepo(a.repo),'--json',detailFields]),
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
    args: { repo: 'owner/name', number: 'PR 번호', method: 'merge|squash|rebase', head:'pr_view에서 확인한 headRefOid 40자' },
    risk: 'high',
    run: a=>mergeReviewed(a),
  },
];
