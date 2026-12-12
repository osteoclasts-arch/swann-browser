import React, { useEffect, useRef } from 'react';
import type { BackgroundAgentJob, BookmarkEntry, TabInfo } from '../shared/types';
import type { Locale } from './i18n';

export type HomePanel = 'all' | 'tabs' | 'bookmarks' | 'jobs' | 'guide';
interface HomeProps {
  panel: HomePanel | null;
  show: (panel: HomePanel | null) => void;
  locale: Locale;
  dark: boolean;
  toggleTheme: () => void;
  active: TabInfo;
  tabs: TabInfo[];
  bookmarks: BookmarkEntry[];
  jobs: BackgroundAgentJob[];
  work: (job?: BackgroundAgentJob) => void;
  make: () => void;
  evolve: () => void;
  organize: () => void;
  importBookmarks: () => void;
  welcome: () => void;
}
export const jobStatus: Record<BackgroundAgentJob['status'], [string, string]> = {
  waiting_approval: ['확인 필요', 'Review'],
  waiting_input: ['답변 필요', 'Input needed'],
  running: ['작업 중', 'Running'],
  done: ['완료', 'Done'],
  cancelled: ['중단됨', 'Stopped'],
  error: ['오류', 'Error'],
};

export const Flow = React.memo(function Flow() {
  return (
    <svg
      aria-hidden="true"
      className="fieldLines"
      viewBox="0 0 750 830"
      preserveAspectRatio="none"
      fill="none"
      stroke="currentColor"
    >
      <g>
        {Array.from({ length: 8 }, (_, i) => {
          const t = (i / 7) ** 1.5;
          return (
            <path
              key={i}
              d={`M${480 + 125 * t} -100 C ${916 - 150 * t} ${110 - 85 * t} ${397 - 116 * t} ${302 + 31 * t} ${142 + 4 * t} ${330 + 22 * t}
        S ${-10 + 28 * t} ${393 - 10 * t} ${155 + 22 * t} ${418 - 22 * t}
        C ${472 + 216 * t} ${466 + 19 * t} ${126 + 250 * t} ${602 + 84 * t} ${770 + 48 * t} ${714 + 339 * t}`}
            />
          );
        })}
      </g>
    </svg>
  );
});

function domain(url: string) {
  if (url.startsWith('emergent://')) return 'Swann';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export function SwannHome({
  panel,
  show,
  locale,
  active,
  tabs,
  bookmarks,
  jobs,
  dark,
  toggleTheme,
  work,
  make,
  evolve,
  organize,
  importBookmarks,
  welcome,
}: HomeProps) {
  const en = locale === 'en';
  const label = (ko: string, english: string) => (en ? english : ko);
  const bilingual = (ko: string, english: string) => (
    <>
      <span>{label(ko, english)}</span>
      <span lang={en ? 'ko' : 'en'}>{label(english, ko)}</span>
    </>
  );
  const navigate = (value: string) => {
    if (!value.trim()) return;
    show(null);
    void window.emergent.tabs.navigate(active.id, value.trim());
  };
  const current =
    jobs.find((job) => ['waiting_approval', 'waiting_input', 'running'].includes(job.status)) ?? jobs[0];
  const indexRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (panel) indexRef.current?.scrollTo(0, 0);
  }, [panel]);
  const filters = {
    all: label('전체', 'All'),
    tabs: label('열린 탭', 'Tabs'),
    bookmarks: label('북마크', 'Bookmarks'),
    jobs: label('작업', 'Tasks'),
  };
  const rows: { key: string; title: string; info: string; run: () => void }[] = [];
  if (panel === 'all' || panel === 'tabs') {
    for (const tab of tabs) {
      if (tab.id === active.id && tab.url === 'emergent://newtab') continue;
      if (!!tab.incognito !== !!active.incognito) continue;
      rows.push({
        key: 'tab' + tab.id,
        title: tab.title || tab.url,
        info: domain(tab.url),
        run: () => {
          show(null);
          void window.emergent.tabs.activate(tab.id);
        },
      });
    }
  }
  if (panel === 'bookmarks' || panel === 'all') {
    for (const b of bookmarks)
      rows.push({
        key: 'bm' + b.id,
        title: b.title || b.url,
        info: label('북마크', 'Bookmark') + '　' + domain(b.url),
        run: () => navigate(b.url),
      });
  }
  if (panel === 'jobs' || panel === 'all') {
    for (const j of jobs)
      rows.push({
        key: 'job' + j.id,
        title: j.goal,
        info: label('작업', 'Task') + '　' + label(...jobStatus[j.status]),
        run: () => work(j),
      });
  }
  if (panel === 'guide')
    rows.push(
      {
        key: 'organize',
        title: label('탭 정리', 'Organize tabs'),
        info: label('사이트별·작업별로 묶고 미리 봅니다.', 'Preview groups by site or task.'),
        run: organize,
      },
      {
        key: 'work',
        title: label('작업실', 'Agent Studio'),
        info: label('작업을 맡기고 세션을 이어갑니다.', 'Start or resume an agent task.'),
        run: () => work(),
      },
      {
        key: 'make',
        title: label('만들기', 'Build'),
        info: label('앱과 사이트를 만들고 미리 봅니다.', 'Build and preview apps and sites.'),
        run: make,
      },
      {
        key: 'evolve',
        title: label('진화', 'Evolve'),
        info: label('Swann에 원하는 변경을 요청합니다.', 'Describe the change you want in Swann.'),
        run: evolve,
      },
      {key:'welcome',title:label('처음 설정','Get started'),info:label('계정, 화면, 기록 가져오기, 에이전트','Account, layout, import and agents'),run:welcome},
    );
  return (
    <div className="wallHomeHost">
      <section className={'wallPage' + (panel ? ' reading' : '')}>
        {!panel && <Flow />}
        <header className="wallHead">
          <button className="swSig" onClick={() => show(null)}>
            <span className="swanMark" aria-hidden="true" />
            Swann
          </button>
          <button className="wallTone" onClick={toggleTheme}>
            <span className="shade" />
            {dark ? label('밝게', 'Light') : label('어둡게', 'Dark')}
          </button>
        </header>
        {panel ? (
          <div className="signFrame">
            <div className="signTitle">
              {panel === 'guide' ? (
                <h2>{label('이용 안내', 'Guide')}</h2>
              ) : (
                (Object.keys(filters) as (keyof typeof filters)[]).map((k) => (
                  <button key={k} aria-pressed={panel === k} onClick={() => show(k)}>
                    {filters[k]}
                  </button>
                ))
              )}
              <span>{panel !== 'guide' && rows.length}</span>
            </div>
            <div className="boardRows" ref={indexRef}>
              {rows.map((r, i) => (
                <button key={r.key} className="brdRow" onClick={r.run} title={r.title}>
                  <span>{String(i + 1).padStart(2, '0')}</span>
                  <span>{r.title}</span>
                  <span>
                    <small>{r.info}</small>
                  </span>
                </button>
              ))}
              {!rows.length && (
                <p>
                  {panel === 'jobs'
                    ? label('아직 시작한 작업이 없습니다.', 'No tasks yet.')
                    : label('표시할 항목이 없습니다.', 'No items yet.')}
                </p>
              )}
            </div>
            <div className="libraryActions">
              {panel === 'jobs' && (
                <button onClick={() => work()}>{label('작업 패널 열기', 'Open task panel')}</button>
              )}
              {panel === 'bookmarks' && (
                <button onClick={importBookmarks}>{label('북마크 가져오기', 'Import bookmarks')}</button>
              )}
              {(panel === 'tabs' || panel === 'all') && (
                <button onClick={organize}>{label('탭 정리', 'Organize tabs')}</button>
              )}
            </div>
          </div>
        ) : (
          <div className="wallNote">
            <h1>{bilingual('새 탭', 'New Tab')}</h1>
            <form
              id="query"
              onSubmit={(e) => {
                e.preventDefault();
                navigate(String(new FormData(e.currentTarget).get('q') || ''));
              }}
            >
              <input
                name="q"
                autoComplete="off"
                aria-label={label('웹 검색', 'Web search')}
                placeholder={label('검색어 또는 주소 입력', 'Search or enter an address')}
              />
              <button type="submit" aria-label={label('검색', 'Search')}>
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                >
                  <circle cx="10" cy="10" r="7" />
                  <path d="M15 15l6 6" />
                </svg>
              </button>
            </form>
            <button className="wayRow" onClick={() => show('all')}>
              {bilingual('탭 모아보기', 'Tab Index')}
            </button>
            <button className="wayRow" onClick={() => work()}>
              {bilingual('작업실', 'Agent Studio')}
            </button>
            <button className="wayRow" onClick={() => show('bookmarks')}>
              {bilingual('보관함', 'Bookmarks')}
            </button>
          </div>
        )}
        <footer className="wallFoot">
          {panel !== 'guide' && (
            <button className="guideLink" onClick={() => show('guide')}>
              <svg
                aria-hidden="true"
                width="24"
                height="20"
                viewBox="0 0 24 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
              >
                <path d="M2 3.5Q7 2 12 5Q17 2 22 3.5V17Q17 15.5 12 18Q7 15.5 2 17Z M12 5V18" />
              </svg>
              {bilingual('이용 안내', 'Guide')}
            </button>
          )}
          {panel ? (
            <button className="stepBack" onClick={() => show(null)}>
              {label('닫기', 'Close')}
            </button>
          ) : current ? (
            <button className="taskLink" onClick={() => work(current)}>
              <span>{current.goal}</span>
              <span>{label(...jobStatus[current.status])}</span>
            </button>
          ) : (
            <button className="taskLink" onClick={make}>
              {bilingual('앱·사이트 만들기', 'Build')}
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}
