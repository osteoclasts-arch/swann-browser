import type { TabBarMode, TabInfo } from './types';

export type GroupBy = 'none' | 'site' | 'task';
export type TabLayout = {
  mode: TabBarMode;
  by: GroupBy;
  tasks: Record<string, string>;
  collapsed: string[];
};

export function tabRequest(prompt: string): Partial<Pick<TabLayout,'mode' | 'by'>> | 'keep' | null {
  if (!/(탭|\btabs?\b)/i.test(prompt)) return null;
  const vertical = /(수직|세로|사이드|왼쪽)\s*탭|vertical\s*tabs?/i.test(prompt);
  const top = /(상단|가로|위쪽|기본)\s*탭|(top|horizontal)\s*tabs?/i.test(prompt);
  const group = /(그룹|분류|정렬|묶|모아|접기|작업별|프로젝트별|사이트별|group tabs)/i.test(prompt);
  if (!vertical && !top && !group) return null;
  if (/(하지\s*마|말고|말아|바꾸지|끄지|유지해|그대로|don't|do not)/i.test(prompt)) return 'keep';
  if (/(삭제|제거|메모리|검색|색상|자동화|워크플로|테마|스크립트|닫아|이름순|최근순|시간순|디자인|버튼|폰트|다크|라이트|추가|요약|편집|수정|바탕|알림|화면\s*분할|웹사이트|대시보드|앱을)/.test(prompt)) return null;
  if (group) return {
    by: /(작업|프로젝트)/.test(prompt) ? 'task' : 'site',
    ...(vertical ? { mode: 'vertical' } : top ? { mode: 'top' } : {}),
  };
  return /(전환|바꿔|바꾸|변경|켜|돌려|복원|사용|보여|쓰고|모드|해줘|switch|enable|restore|use)/i.test(prompt)
    ? { mode: vertical ? 'vertical' : 'top' } : null;
}

export type TabGroup = { key: string; label: string; tabs: TabInfo[] };
export function groupTabs(tabs: TabInfo[], layout: TabLayout): TabGroup[] {
  if (layout.by === 'none') return [{ key: '', label: '', tabs }];
  const groups = new Map<string, TabGroup>();
  const fixed = { key: '', label: '', tabs: [] as TabInfo[] };
  for (const tab of tabs) {
    if (tab.pinned || tab.incognito || !/^https?:\/\//i.test(tab.url)) {
      fixed.tabs.push(tab);
      continue;
    }
    let name = layout.tasks[tab.id];
    if (layout.by === 'site') {
      try { name = new URL(tab.url).hostname; } catch { fixed.tabs.push(tab); continue; }
    }
    const key = layout.by + ':' + (name || '');
    if (!groups.has(key)) groups.set(key, { key, label: name || '미지정', tabs: [] });
    groups.get(key)!.tabs.push(tab);
  }
  return [fixed, ...groups.values()];
}
