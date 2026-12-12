import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type {
  TabBarMode,
  BrowserSource,
  SwannMember,
  LLMConfig,
  LLMProvider,
  BookmarkEntry,
} from '../shared/types';
import type { Locale } from './i18n';
import { Flow } from './SwannHome';
import './firstRun.css';

export const welcomeKey = 'swann.welcome.completed';
export type StartAction = 'browse' | 'tabs' | 'work' | 'make' | 'evolve';
type Props = {
  locale: Locale;
  dark: boolean;
  mode: TabBarMode;
  custom: boolean;
  config: LLMConfig;
  setConfig: (cfg: LLMConfig) => void;
  providers: Record<Exclude<LLMProvider, 'demo'>, string>;
  setBookmarks: (items: BookmarkEntry[]) => void;
  onFinish: (
    action: StartAction,
    changes?: { dark: boolean; mode: TabBarMode; locale: Locale },
  ) => Promise<void>;
};

function Wing() {
  return (
    <svg
      className="firstWing"
      viewBox="0 0 840 900"
      preserveAspectRatio="none"
      fill="none"
      stroke="currentColor"
      aria-hidden="true"
    >
      {Array.from({ length: 23 }, (_, i) => {
        const t = i / 22;
        return (
          <path
            key={i}
            d={`M${760 - 520 * t} -85 C ${1130 - 355 * t} ${280 + 170 * t} ${36 + 580 * t} ${236 - 148 * t} ${91 + 110 * t} ${475 + 55 * t}
        C ${148 - 185 * t} ${713 + 77 * t} ${729 + 108 * t} ${498 - 251 * t} ${958 - 175 * t} ${955 + 180 * t}`}
          />
        );
      })}
    </svg>
  );
}

export function FirstRun({
  locale,
  dark,
  mode,
  custom,
  config,
  setConfig,
  providers,
  setBookmarks,
  onFinish,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState(0);
  const [language, setLanguage] = useState(locale);
  const [night, setNight] = useState(dark);
  const [choice, setChoice] = useState<TabBarMode>();
  const [feature, setFeature] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [checking, setChecking] = useState(true);
  const [member, setMember] = useState<SwannMember | null>(null);
  const [message, setMessage] = useState('');
  const [source, setSource] = useState<BrowserSource>('Chrome');
  const [visits, setVisits] = useState(false);
  const [marks, setMarks] = useState(false);
  const [provider, setProvider] = useState<Exclude<LLMProvider, 'demo'>>(
    config.provider === 'demo' ? 'swann' : config.provider,
  );
  const [key, setKey] = useState('');
  const [localUrl, setLocalUrl] = useState(config.ollamaUrl || 'http://localhost:11434');
  const local = provider === 'ollama' || provider === 'antigravity';
  const plan = provider === 'swann';
  const connected = config.provider !== 'demo' && config.hasApiKey;
  const position = custom ? mode : (choice ?? mode);
  function l<T extends React.ReactNode>(ko: T, en: T): T {
    return language === 'ko' ? ko : en;
  }
  useEffect(() => {
    let live = true;
    window.emergent.member
      .current()
      .then((m) => {
        if (live) setMember(m);
      })
      .catch(() => {
        if (live) setMessage(l('계정 상태를 확인하지 못했습니다.', 'Could not check your account.'));
      })
      .finally(() => {
        if (live) setChecking(false);
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (config.provider !== 'demo') setProvider(config.provider);
    if (config.ollamaUrl) setLocalUrl(config.ollamaUrl);
  }, [config.provider, config.ollamaUrl]);
  function go(i: number) {
    setMessage('');
    setKey('');
    setStep(i);
  }
  async function account(action: 'login' | 'logout' | 'engine') {
    setBusy(true);
    setMessage('');
    try {
      if (action === 'logout') {
        await window.emergent.member.logout();
        setMember(null);
      } else {
        const result = await window.emergent.member.open(action === 'login');
        setMember(result);
        if (!result)
          setMessage(
            l('로그인하지 않았습니다. 계정 없이 계속할 수 있어요.', 'You can continue without an account.'),
          );
      }
    } catch {
      setMessage(
        l(
          'Swann에 연결하지 못했습니다. 다시 시도하거나 로그인 없이 시작하세요.',
          'Swann is unavailable. Retry or continue without signing in.',
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  async function migrate() {
    setBusy(true);
    const results: string[] = [];
    const fail = l(
      '파일을 열 수 없습니다. 브라우저를 종료하고 파일 접근 권한을 확인하세요.',
      'Could not read the file. Close the source browser and check file permissions.',
    );
    try {
      if (visits)
        try {
          const r = await window.emergent.history.importFromBrowser(source);
          results.push(
            l('방문 기록 ' + r.imported + '개 추가', 'History added · ' + r.imported) +
              (r.full ? l(' (저장 한도 도달)', ' (limit reached)') : ''),
          );
        } catch {
          results.push(l('방문 기록 · ', 'History · ') + fail);
        }
      if (marks)
        try {
          const r = await window.emergent.bookmarks.importFromBrowser(source);
          if (r.error) throw new Error();
          setBookmarks(r.bookmarks);
          results.push(l('북마크 ' + r.imported + '개 추가', 'Bookmarks added · ' + r.imported));
        } catch {
          results.push(l('북마크 · ', 'Bookmarks · ') + fail);
        }
      setMessage(results.join('  /  '));
    } finally {
      setBusy(false);
    }
  }
  async function connect() {
    setBusy(true);
    setMessage('');
    try {
      const apiKey = local ? undefined : key.trim();
      const ollamaUrl = provider === 'ollama' ? localUrl.trim() : undefined;
      const models = await window.emergent.ai.listModels(provider, apiKey, ollamaUrl);
      if (models.error) throw new Error();
      const saved = await window.emergent.ai.saveConfig({ provider, model: 'auto', apiKey, ollamaUrl });
      setConfig(saved);
      setKey('');
      setMessage(
        saved.plan
          ? 'Swann ' + saved.plan.toUpperCase() + ' · ' + l('구독 확인 완료', 'Plan verified')
          : l('에이전트 설정을 저장했습니다.', 'Agent settings saved.'),
      );
    } catch {
      setMessage(
        plan
          ? l(
              '요금제를 확인하지 못했습니다. 구독 키와 네트워크를 확인하세요.',
              'Check your subscription key and connection.',
            )
          : local
            ? l('로컬 모델을 확인할 수 없습니다. 실행 상태를 확인하세요.', 'Check your local model service.')
            : l(
                '연결하지 못했습니다. 키와 모델 접근 권한을 확인하세요.',
                'Check your key and model permissions.',
              ),
      );
    } finally {
      setBusy(false);
    }
  }
  const features = [
    {
      key: 'tabs',
      title: l('탭 정리', 'Organize tabs'),
      note: l(
        '탭 배치에서 사이트별 또는 작업별을 선택하세요. 묶음을 한 번에 접어도 보고 있던 탭은 남습니다.',
        'Choose Tab Layout to group tabs by site or task. Collapse all groups and keep the current tab in view.',
      ),
      action: l('탭 정리 열기', 'Organize tabs'),
    },
    {
      key: 'work',
      title: l('작업실', 'Agent Studio'),
      note: l(
        '작업을 열어 “보고 있는 글의 근거를 찾아줘”처럼 요청하세요. 세션에서 진행 상황을 확인하고 이어서 지시할 수 있습니다.',
        'Open Tasks and ask “Find sources for this article.” Return to a session to see progress or give more instructions.',
      ),
      action: l('작업실 열기', 'Open Tasks'),
    },
    {
      key: 'make',
      title: l('만들기', 'Build'),
      note: l(
        '새 탭 아래의 앱·사이트 만들기를 열어 보세요. 예제에서 시작해 코드를 편집하고 실행 결과를 확인할 수 있습니다.',
        'Choose Build on a new tab. Start with an example, edit its code and preview the result.',
      ),
      action: l('만들기 열기', 'Open Build'),
    },
    {
      key: 'evolve',
      title: l('진화', 'Evolve'),
      note: l(
        '메뉴에서 브라우저 진화를 열고 “탭을 왼쪽에 사이트별로 묶어 줘”처럼 요청하세요. 미리 보고 마음에 들 때만 적용하세요.',
        'Choose Evolve in the menu. Try “Group my tabs by site on the left.” Preview the new layout before applying it.',
      ),
      action: l('진화 열기', 'Open Evolve'),
    },
  ] as const;
  const selected = features[feature];
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => heading.current?.focus(), [step]);
  async function finish(action: StartAction, save = true) {
    if (busy) return;
    setBusy(true);
    try {
      await onFinish(action, save ? { dark: night, mode: position, locale: language } : undefined);
    } catch {
      setError(true);
      setBusy(false);
    }
  }
  const skip = () => void finish('browse', false);
  const next = () => (step === 4 ? void finish('browse') : go(step + 1));
  return createPortal(
    <dialog
      ref={dialog}
      className={'wall firstRun' + (night ? ' night' : '')}
      lang={language}
      aria-labelledby="startTitle"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && e.target === heading.current) {
          e.preventDefault();
          next();
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) step ? go(step - 1) : skip();
      }}
    >
      <section className="wallPage firstSheet" data-step={step}>
        <header>
          <span className="firstWord">
            <span className="swanMark" />
            Swann
          </span>
          <button className="firstLanguage" onClick={() => setLanguage(language === 'ko' ? 'en' : 'ko')}>
            {l('English', '한국어')}
          </button>
          <button className="firstSkip" disabled={busy} onClick={skip}>
            {step ? l('설정 종료', 'Close setup') : l('건너뛰기', 'Skip')}
          </button>
        </header>
        {step === 0 && <Wing />}
        {step === 1 && (
          <div className={'firstPreview ' + position} aria-hidden="true">
            <div className="firstBar">
              <span />
              <span />
              <span />
              <i>swann</i>
            </div>
            <div className="firstTabs">
              <span>{l('새 탭', 'New Tab')}</span>
              <span>{l('전시 기록', 'Exhibitions')}</span>
              <span>{l('작업 노트', 'Notes')}</span>
            </div>
            <div className="firstPaper">
              <Flow />
              <span className="swanMark" />
              <b>Swann</b>
              <div>{l('검색어 또는 주소 입력', 'Search or enter an address')}</div>
            </div>
          </div>
        )}
        <main key={step} className="firstCopy">
          <h1 id="startTitle" ref={heading} tabIndex={-1}>
            {step === 0
              ? l(
                  <>
                    Swann에 오신 것을
                    <br />
                    환영합니다.
                  </>,
                  <>
                    Welcome
                    <br />
                    to Swann.
                  </>,
                )
              : step === 1
                ? l('화면을 정해 보세요.', 'Set up your view.')
                : step === 2
                  ? l('익숙한 곳에서 이어가기', 'Pick up where you left off')
                  : step === 3
                    ? l('에이전트 연결', 'Connect your agent')
                    : l('무엇부터 해 볼까요?', 'Where to start?')}
          </h1>
          {step === 0 && (
            <p>
              {l(
                <>
                  탭을 정리하고, 에이전트와 일하고,
                  <br />
                  필요한 도구를 직접 만드는 브라우저입니다.
                </>,
                <>
                  Organize tabs, work with agents and build
                  <br />
                  the tools you need in your browser.
                </>,
              )}
            </p>
          )}
          {step === 0 && member && (
            <div className="firstAccount">
              <p>
                {member.name} · {member.email}
              </p>
              <button disabled={busy} onClick={() => void account('engine')}>
                {l('Swann 회원 페이지', 'Swann account')}
              </button>
              <button disabled={busy} onClick={() => void account('logout')}>
                {l('로그아웃', 'Sign out')}
              </button>
            </div>
          )}
          {step === 2 && (
            <p>
              {l(
                <>
                  이 Mac의 다른 브라우저에서 가져옵니다.
                  <br />
                  기존 항목과 중복되는 주소는 건너뜁니다.
                </>,
                <>
                  Import from another browser on this Mac.
                  <br />
                  Existing entries are kept. Duplicates are skipped.
                </>,
              )}
            </p>
          )}
          {step === 3 && (
            <p>
              {l(
                <>
                  Swann 로그인과 별도로 사용할 모델을 선택합니다.
                  <br />
                  나중에 연결해도 웹 탐색은 가능합니다.
                </>,
                <>
                  Choose a model independently of your account.
                  <br />
                  You can browse without connecting one.
                </>,
              )}
            </p>
          )}
          {step === 1 && (
            <div className="firstChoices">
              <div role="group" aria-label={l('화면', 'Appearance')}>
                <span>{l('화면', 'Appearance')}</span>
                {[false, true].map((value) => (
                  <button key={String(value)} aria-pressed={value === night} onClick={() => setNight(value)}>
                    <span className={'firstTone' + (value ? ' ink' : '')} />
                    {value ? l('어둡게', 'Dark') : l('밝게', 'Light')}
                  </button>
                ))}
              </div>
              {custom ? (
                <p>
                  {l(
                    '탭 미리보기를 마친 뒤 위치를 바꿀 수 있습니다.',
                    'Finish previewing your tabs before changing their position.',
                  )}
                </p>
              ) : (
                <div role="group" aria-label={l('탭 위치', 'Tabs')}>
                  <span>{l('탭 위치', 'Tabs')}</span>
                  {(['top', 'vertical'] as const).map((value) => (
                    <button key={value} aria-pressed={position === value} onClick={() => setChoice(value)}>
                      <span className={'firstPosition ' + value} />
                      {value === 'top' ? l('상단 탭', 'Top') : l('수직 탭', 'Vertical')}
                    </button>
                  ))}
                </div>
              )}
              <p>{l('설정은 마지막에 적용합니다.', 'Your choices apply when you finish.')}</p>
            </div>
          )}
          {step === 4 && (
            <div className="firstList">
              {features.map((item, i) => (
                <button key={item.key} aria-pressed={i === feature} onClick={() => setFeature(i)}>
                  <small>0{i + 1}</small>
                  {item.title}
                </button>
              ))}
            </div>
          )}
        </main>
        {step === 2 && (
          <aside className="firstDetails">
            <label>
              {l('가져올 브라우저', 'Import from')}
              <select
                value={source}
                disabled={busy}
                onChange={(e) => {
                  setSource(e.target.value as BrowserSource);
                  setMessage('');
                }}
              >
                <option value="Chrome">Chrome · {l('기본 프로필', 'Default')}</option>
                <option value="Edge">Edge · {l('기본 프로필', 'Default')}</option>
                <option>Safari</option>
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={visits}
                disabled={busy}
                onChange={(e) => {
                  setVisits(e.target.checked);
                  setMessage('');
                }}
              />
              {l('방문 기록', 'Browsing history')}
            </label>
            <label>
              <input
                type="checkbox"
                checked={marks}
                disabled={busy}
                onChange={(e) => {
                  setMarks(e.target.checked);
                  setMessage('');
                }}
              />
              {l('북마크', 'Bookmarks')}
            </label>
            <p>
              {l(
                '방문 기록은 기존 기록을 포함해 최근 주소 최대 500개를 보관합니다. 비밀번호와 쿠키는 가져오지 않습니다.',
                'Up to 500 addresses including existing history. Passwords and cookies stay in your other browser.',
              )}
            </p>
            <button className="firstImport" disabled={busy || (!marks && !visits)} onClick={migrate}>
              {l('선택한 항목 가져오기', 'Import selected items')}
            </button>
          </aside>
        )}
        {step === 3 && (
          <aside className="firstDetails">
            {connected && (
              <p>
                {l('현재 설정', 'Current')} · {config.provider} / {config.model}
              </p>
            )}
            <div className="firstMethods">
              {(['swann', 'openai', 'antigravity'] as const).map((id, i) => (
                <button
                  key={id}
                  disabled={busy}
                  aria-pressed={i === (plan ? 0 : local ? 2 : 1)}
                  onClick={() => {
                    setProvider(id);
                    setKey('');
                    setMessage('');
                  }}
                >
                  {
                    [
                      l('Swann 요금제', 'Swann plan'),
                      l('개인 API', 'My API'),
                      l('CLI · 로컬', 'CLI · Local'),
                    ][i]
                  }
                </button>
              ))}
            </div>
            {plan ? (
              <p>
                DeepSeek Flash ·{' '}
                {l('구독 키로 요금제를 확인합니다.', 'Verify your plan with a subscription key.')}
              </p>
            ) : (
              <label>
                {l('모델 제공자', 'Provider')}
                <select
                  disabled={busy}
                  value={provider}
                  onChange={(e) => {
                    setProvider(e.target.value as typeof provider);
                    setKey('');
                    setMessage('');
                  }}
                >
                  {Object.entries(providers)
                    .filter(([id]) => id !== 'swann' && local === (id === 'ollama' || id === 'antigravity'))
                    .map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {!local && (
              <label>
                {plan ? l('구독 키', 'Plan key') : 'API Key'}
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={key}
                  disabled={busy}
                  placeholder={plan ? 'swk_…' : l('키를 입력하세요', 'Enter API key')}
                  onChange={(e) => setKey(e.target.value)}
                />
              </label>
            )}
            {provider === 'ollama' && (
              <label>
                URL
                <input
                  type="url"
                  value={localUrl}
                  disabled={busy}
                  onChange={(e) => setLocalUrl(e.target.value)}
                />
              </label>
            )}
            <p>
              {plan
                ? l(
                    'Swann 구독 키를 입력하세요. 키는 이 기기에 암호화해 저장합니다.',
                    'Signing in and linking a subscription are separate. Your key is encrypted on this device.',
                  )
                : local
                  ? provider === 'antigravity'
                    ? l(
                        '터미널에서 agy에 로그인한 뒤 연결하세요. agy models로 사용할 수 있는 모델을 확인합니다.',
                        'Sign in with agy in Terminal first. Swann checks available models with agy models.',
                      )
                    : l(
                        'Ollama를 실행하고 사용할 모델을 내려받은 뒤 연결하세요.',
                        'Run Ollama and install a model before connecting.',
                      )
                  : l(
                      '키는 이 기기에 암호화해 저장합니다. 모델 사용료는 제공자에 따라 별도로 부과될 수 있습니다.',
                      'Your key is encrypted on this device. Provider charges may apply.',
                    )}
            </p>
            <button
              className="firstConnect"
              disabled={busy || (!local && !key.trim()) || (provider === 'ollama' && !localUrl.trim())}
              onClick={connect}
            >
              {plan ? l('요금제 확인 후 연결', 'Verify & connect') : l('연결 설정 저장', 'Save connection')}
            </button>
          </aside>
        )}
        {step === 4 && (
          <aside className="firstDetails" aria-live="polite">
            <h2>{selected.title}</h2>
            <p>{selected.note}</p>
            <button disabled={busy} onClick={() => void finish(selected.key)}>
              {selected.action}
            </button>
            {selected.key === 'work' && !connected && (
              <button disabled={busy} onClick={() => go(3)}>
                {l('AI 모델 연결', 'Connect a model')}
              </button>
            )}
            {selected.key === 'tabs' && (
              <button disabled={busy} onClick={() => go(2)}>
                {l('기록 가져오기', 'Import history')}
              </button>
            )}
          </aside>
        )}
        <div className="firstMessage" role="status">
          {busy ? l('확인 중…', 'Checking…') : message}
        </div>
        <footer>
          <span className="firstCount">
            0{step + 1} <span>/</span> 05
          </span>
          <span>
            {
              [
                l('시작 안내', 'Welcome'),
                l('기본 설정', 'Preferences'),
                l('가져오기', 'Import'),
                l('에이전트', 'Agent'),
                l('이용 안내', 'Guide'),
              ][step]
            }
          </span>
          {error && (
            <span role="alert">
              {l('설정을 저장하지 못했습니다. 다시 시도해 주세요.', 'Could not save. Please try again.')}
            </span>
          )}
          {step > 0 && (
            <button disabled={busy} onClick={() => go(step - 1)}>
              {l('이전', 'Back')}
            </button>
          )}
          {step === 0 && !member ? (
            <div className="firstFold">
              <button className="login" disabled={busy || checking} onClick={() => void account('login')}>
                <span>{l('로그인 · 회원가입', 'Sign in or join')}</span>
                <span lang={l('en', 'ko')}>{l('Sign in or join', '로그인 · 회원가입')}</span>
              </button>
              <svg viewBox="0 0 42 62" aria-hidden="true">
                {[0, 1, 2, 3, 4].map((i) => (
                  <path
                    key={i}
                    d={`M${11 + i * 3.6} 1 C ${61 - i * 7.8} 20 ${-24 + i * 9} 42 ${16 + i * 3.6} 61`}
                  />
                ))}
              </svg>
              <button className="firstGuest" disabled={busy || checking} onClick={next}>
                <span>{l('로그인 없이 시작', 'Continue as guest')}</span>
                <span lang={l('en', 'ko')}>{l('Continue as guest', '로그인 없이 시작')}</span>
              </button>
            </div>
          ) : (
            <button className="firstNext" disabled={busy} onClick={next}>
              {step === 0
                ? l('계속하기', 'Continue')
                : step === 4
                  ? l('Swann 시작하기', 'Start browsing')
                  : l('다음', 'Next')}
            </button>
          )}
        </footer>
      </section>
    </dialog>,
    document.body,
  );
}
