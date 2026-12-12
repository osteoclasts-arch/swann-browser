import type { TabInfo } from './types';

export type Draft = { name: string; html: string };
export type Project = Draft & { id: string; revision: number; previous?: Draft };
export type SourceTab = Pick<TabInfo, 'id' | 'title' | 'url'>;
export const MAX_HTML = 512_000;

export function checkDraft(draft: Draft): Draft {
  if (typeof draft?.name !== 'string' || !draft.name.trim() || draft.name.length > 80)
    throw new Error('이름은 1~80자로 입력해 주세요.');
  if (typeof draft.html !== 'string' || !draft.html.trim() || draft.html.length > MAX_HTML)
    throw new Error('HTML은 비어 있지 않은 512,000자 이하 파일이어야 합니다.');
  return { name: draft.name.trim(), html: draft.html };
}

export function nextProject(id: string, draft: Draft, revision: number, current?: Project): Project {
  if ((current?.revision ?? 0) !== revision || (current && current.id !== id))
    throw new Error('저장본이 달라졌어요. 현재 코드를 내보낸 뒤 다시 열어 주세요.');
  return { ...checkDraft(draft), id, revision: revision + 1, previous: current && checkDraft(current) };
}

export function sourceTab(tab: TabInfo): SourceTab | null {
  if (tab.incognito || !/^https?:\/\//i.test(tab.url)) return null;
  try {
    const url = new URL(tab.url);
    if (url.username || url.password) return null;
    const title = tab.title && tab.title !== tab.url ? tab.title.slice(0, 180) : url.hostname;
    url.search = url.hash = '';
    return { id: tab.id, title, url: url.href };
  } catch { return null; }
}

export function readGeneratedPage(raw: string): string {
  const html = (raw.match(/```(?:html)?\s*([\s\S]*?)```/i)?.[1] ?? raw).trim();
  if (!/^(?:<!doctype html\s*>\s*)?<html\b/i.test(html) || !/<\/html>$/i.test(html))
    throw new Error('완전한 HTML 문서를 받지 못했어요. 원래 코드를 유지했습니다.');
  return checkDraft({ name: 'draft', html }).html;
}

// The embedded design surface is inert. Script execution belongs to the separate test window.
export function previewDocument(html: string, interactive = false): string {
  const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;" +
    (interactive ? " script-src 'unsafe-inline';" : '');
  return '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy + '">' + html;
}
