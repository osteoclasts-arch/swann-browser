import React, { useState } from 'react';
import { groupTabs, tabRequest, type TabLayout } from '../shared/tabLayout';
import type { TabBarMode, TabInfo } from '../shared/types';

const key = 'swann.tabGrouping';
type View = TabLayout & { extension: string | null };
type Settings = Omit<View, 'mode'>;
export function useTabLayout(
  tabs: TabInfo[],
  activeId: string,
  mode: TabBarMode,
  changeMode: (next: TabBarMode) => Promise<void>,
  notify: (msg: string) => void,
  extensions: Partial<Record<TabBarMode, { id: string; name: string } | undefined>>,
) {
  const [settings, setSettings] = useState<Settings>(() => {
    const by = localStorage.getItem(key);
    return {
      by: by === 'site' ? 'site' : 'none',
      tasks: {},
      collapsed: [],
      extension: localStorage.getItem('swann.tabExtension'),
    };
  });
  const [candidate, setCandidate] = useState<View>();
  const [previous, setPrevious] = useState<{ layout: View; appliedMode: TabBarMode }>();
  const [pending, setPending] = useState(false);
  const current = { ...settings, mode };
  const view = candidate ?? current;
  const available = extensions[view.mode];
  const custom = !!available && view.extension === available.id && view.by === 'none';
  const groups = React.useMemo(() => groupTabs(tabs, {
    mode: view.mode, by: view.by, tasks: view.tasks, collapsed: view.collapsed,
  }), [tabs, view.mode, view.by, view.tasks, view.collapsed]);
  const active = tabs.find((t) => t.id === activeId);
  const assignable = active && !active.incognito && !active.pinned && /^https?:\/\//i.test(active.url);

  function previewPosition(next = view.mode) {
    if (!pending) setCandidate({ ...view, mode: next });
  }
  function start(prompt?: string) {
    const request = prompt
      ? tabRequest(prompt)
      : { by: settings.by === 'none' ? ('site' as const) : settings.by };
    if (!request) return false;
    if (request === 'keep') notify('탭 표시를 변경하지 않았습니다.');
    else setCandidate({ ...current, ...request });
    return true;
  }
  async function apply(next: View, undo = false) {
    if (pending) return;
    setPending(true);
    try {
      if (mode !== next.mode) await changeMode(next.mode);
      setSettings({ extension: next.extension, by: next.by, tasks: next.tasks, collapsed: next.collapsed });
      setPrevious(undo ? undefined : { layout: current, appliedMode: next.mode });
      setCandidate(undefined);
      // Task membership uses live tab IDs. Do not silently reassign URLs on restart.
      try {
        if (next.extension) localStorage.setItem('swann.tabExtension', next.extension);
        else localStorage.removeItem('swann.tabExtension');
        localStorage.setItem(key, next.by === 'site' ? 'site' : 'none');
      } catch {
        notify('이번 세션에만 탭 보기를 적용했어요.');
        return;
      }
      notify(undo ? '탭 정리를 되돌렸어요.' : '탭 보기를 적용했어요. 메뉴에서 되돌릴 수 있어요.');
    } catch {
      notify('탭 설정을 저장하지 못했어요. 현재 상태를 확인해 주세요.');
    } finally {
      setPending(false);
    }
  }
  const rows = React.useCallback((render: (tab: TabInfo) => React.ReactNode) => {
    const keys = groups.filter((g) => g.key).map((g) => g.key);
    const allClosed = keys.length > 0 && keys.every((k) => view.collapsed.includes(k));
    function fold(collapsed: string[]) {
      if (candidate) setCandidate({ ...candidate, collapsed });
      else setSettings({ ...settings, collapsed });
    }
    const foldAll = keys.length > 0 && (
      <button type="button" className="sw-group sw-fold" onClick={() => fold(allClosed ? [] : keys)}>
        {allClosed ? '모두 펼치기' : '모두 접기'}
      </button>
    );
    return (
      <>
        {foldAll}
        {groups.map((g) => {
          const closed = view.collapsed.includes(g.key);
          return (
            <React.Fragment key={g.key}>
              {g.key && (
                <button
                  className="sw-group"
                  aria-expanded={!closed}
                  aria-label={g.label + ' 탭 ' + g.tabs.length + '개 ' + (closed ? '펼치기' : '접기')}
                  title={g.label}
                  onClick={(e) => {
                    e.stopPropagation();
                    fold(closed ? view.collapsed.filter((k) => k !== g.key) : [...view.collapsed, g.key]);
                  }}
                >
                  <span aria-hidden="true">{closed ? '+' : '−'}</span>
                  <span>{g.label}</span>
                  <small>{g.tabs.length}</small>
                  {g.tabs.some((t) => t.audible && !t.muted) ? ' ♪' : ''}
                </button>
              )}
              {g.tabs.filter((t) => !closed || t.id === activeId).map(render)}
            </React.Fragment>
          );
        })}
      </>
    );
  }, [groups, view.collapsed, candidate, settings, activeId]);
  const controls = candidate && (
    <fieldset disabled={pending} className="sw-layout" role="region" aria-label="탭 정리 미리보기">
      <b>탭 미리보기</b>
      <div className="sw-positions" role="group" aria-label="탭 위치">
        {(['top', 'vertical'] as const).map((position) => (
          <button
            type="button"
            key={position}
            aria-pressed={view.mode === position}
            onClick={() => previewPosition(position)}
          >
            <svg
              width="17"
              height="15"
              viewBox="0 0 18 16"
              stroke="currentColor"
              fill="none"
              aria-hidden="true"
            >
              <rect x="1" y="1" width="16" height="14" rx="1.5" />
              <path d={position === 'top' ? 'M1 5h16' : 'M6 1v14'} />
            </svg>
            {position === 'top' ? '상단 탭' : '수직 탭'}
          </button>
        ))}
      </div>
      <select
        aria-label="탭 표시 방식"
        value={custom ? 'extension' : view.by}
        onChange={(e) => {
          const value = e.currentTarget.value;
          setCandidate({
            ...view,
            extension: value === 'extension' && available ? available.id : null,
            by: value === 'extension' ? 'none' : (value as Settings['by']),
          });
        }}
      >
        {available && <option value="extension">확장 탭 · {available.name}</option>}
        <option value="none">기본 탭 · 원래 순서</option>
        <option value="site">사이트별</option>
        <option value="task">작업별</option>
      </select>
      {view.by === 'task' ? (
        <>
          <input
            aria-label="현재 탭의 작업 이름"
            maxLength={30}
            disabled={!assignable}
            placeholder={assignable ? '현재 탭의 작업 이름' : '일반 웹 탭을 선택하세요'}
            value={view.tasks[activeId] || ''}
            onChange={(e) => setCandidate({ ...view, tasks: { ...view.tasks, [activeId]: e.target.value } })}
          />
          <span>같은 이름끼리 묶습니다 · 이번 세션만</span>
        </>
      ) : (
        <span>탭 위치는 다시 열어도 유지됩니다.</span>
      )}
      <button disabled={pending} onClick={() => setCandidate(undefined)}>
        취소
      </button>
      <button className="apply" disabled={pending} onClick={() => void apply(view)}>
        이대로 적용
      </button>
    </fieldset>
  );
  return {
    start,
    previewPosition,
    rows,
    controls,
    custom,
    grouped: view.by !== 'none',
    preview: Boolean(candidate),
    mode: view.mode,
    undo:
      previous && previous.appliedMode === mode && !candidate && !pending
        ? () => void apply(previous.layout, true)
        : undefined,
  };
}
