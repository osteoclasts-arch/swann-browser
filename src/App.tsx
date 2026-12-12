import { WorkSheets } from './WorkSheets';
import { videoSummary } from '../shared/video';
import {CodexWork} from './CodexWork';
import { mergeJobProgress } from './jobProgress';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collectParentCssVars, emitEmergentEvent, GeneHost, listRegisteredCommands } from './GeneHost';
import { getInitialLocale, t, type Locale } from './i18n';
import { useTabLayout } from './useTabLayout';
import { SwannHome, jobStatus, type HomePanel } from './SwannHome';
import { FirstRun, welcomeKey } from './FirstRun';
import { SwannMenu } from './SwannMenu';
import { StudioView } from './StudioView';
import type {
  AdBlockStatus,
  ApiUsageSummary,
  BackgroundAgentJob,
  BookmarkEntry,
  CompiledGene,
  DownloadItemInfo,
  EmergentHabitSuggestion,
  EvolutionAttachment,
  EvolutionPlan,
  EvolutionProgress,
  GoogleAuthNotice,
  HistoryEntry,
  LLMConfig,
  LLMProvider,
  PermissionDecision,
  PermissionRequest,
  PickedDomElement,
  ProactiveSuggestion,
  ShellOverrideConfig,
  SlotName,
  TabBarMode,
  TabInfo,
  UpdateInfo,
  ViewportBounds,
  WebAgentStep,
  AskProgress,
  AskResult,
  WorkPlan,
  AttachmentInfo,
} from '../shared/types';

const Maker = React.lazy(() => import('./Maker').then(m => ({ default: m.Maker })));

function getSlotLabels(locale: Locale): Record<SlotName, { title: string; desc: string }> {
  return {
    'tab-strip': { title: t(locale, 'slotTabStripTitle'), desc: t(locale, 'slotTabStripDesc') },
    'top-bar': { title: t(locale, 'slotTopBarTitle'), desc: t(locale, 'slotTopBarDesc') },
    'left-rail': { title: t(locale, 'slotLeftRailTitle'), desc: t(locale, 'slotLeftRailDesc') },
    'right-rail': { title: t(locale, 'slotRightRailTitle'), desc: t(locale, 'slotRightRailDesc') },
    'bottom-bar': { title: t(locale, 'slotBottomBarTitle'), desc: t(locale, 'slotBottomBarDesc') },
    overlay: { title: t(locale, 'slotOverlayTitle'), desc: t(locale, 'slotOverlayDesc') },
    'new-tab': { title: t(locale, 'slotNewTabTitle'), desc: t(locale, 'slotNewTabDesc') },
  };
}

const EVOLVE_EXAMPLES = [
  '탭이 너무 많아. 왼쪽에 프로젝트별로 자동 분류되는 수직 탭바 만들어줘',
  '맥북에 연결된 헤드폰 바로 끄고 볼륨 조절하는 블루투스 컨트롤 만들어줘',
  '유튜브 탭 닫으면 자동으로 맥북 헤드폰 연결 끊어주는 워크플로우 만들어줘',
  '전체 브라우저를 옵시디언 다크 리퀴드 글래스 테마로 바꿔줘',
  '하단에 브라우저 메모리 차지량과 CPU를 실시간으로 보여줘',
  '이 사이트의 기능 분해하고 이 브라우저 전용 패널로 만들어줘',
];

const PICKED_DOM_EXAMPLES = [
  '이 요소 영구히 숨겨줘',
  '이 요소 강조 테두리 붙여줘',
  '이 요소 글자 크기 키워줘',
];

const AGENT_EXAMPLES = [
  '현재 열려 있는 페이지 핵심 내용을 3줄로 요약하고 로컬 노트에 저장해줘',
  'Hacker News에서 AI 관련 상위 글 3개를 찾아 제목과 요약을 정리해줘',
];

const QUICK_PROVIDER_LABELS: Record<Exclude<LLMProvider, 'demo'>, string> = {
  gemini: 'Gemini',
  anthropic: 'Claude',
  openai: 'OpenAI',
  swann: 'Swann 요금제',
  deepseek: 'DeepSeek',
  ollama: 'Ollama (로컬)',
  antigravity: 'Antigravity CLI (agy)',
};

// Render model output as text. Only ordinary web citations can open a Swann tab.
const Md: React.FC<{ text: string }> = ({ text }) => {
  const inline = (line: string, bold = true): React.ReactNode =>
    line
      .split(
        bold ? /(\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^\s()]+\))/g : /(\[[^\]]+\]\(https?:\/\/[^\s()]+\))/g,
      )
      .map((part, i) => {
        if (i % 2 === 0) return part;
        if (bold && part.startsWith('**')) return <b key={i}>{inline(part.slice(2, -2), false)}</b>;
        const sep = part.indexOf('](');
        let url: URL;
        try {
          url = new URL(part.slice(sep + 2, -1));
        } catch {
          return part;
        }
        if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) return part;
        return (
          <a
            key={i}
            href={url.href}
            title={url.href}
            style={{ color: 'inherit' }}
            onClick={(e) => {
              e.preventDefault();
              void window.emergent.tabs.create(url.href);
            }}
          >
            {part.slice(1, sep)}
          </a>
        );
      });
  const lines = text.split(/\r?\n/);
  const cells = (line = '') =>
    /^\s*\|.+\|\s*$/.test(line)
      ? line
          .trim()
          .slice(1, -1)
          .split('|')
          .map((cell) => cell.trim())
      : [];
  const blocks: React.ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      header = cells(line),
      rule = cells(lines[i + 1]);
    if (
      header.length &&
      rule.length === header.length &&
      rule.every((c) => /^:?-{2,}:?$/.test(c)) &&
      cells(lines[i + 2]).length === header.length
    ) {
      const start = i,
        rows: string[][] = [];
      i++;
      while (cells(lines[i + 1]).length === header.length) rows.push(cells(lines[++i]));
      blocks.push(
        <div key={start} className="md-table" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {header.map((cell, k) => (
                  <th key={k} scope="col">
                    {inline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, n) => (
                <tr key={n}>
                  {row.map((cell, k) => (
                    <td key={k} style={{ textAlign: rule[k].endsWith(':') ? 'right' : 'left' }}>
                      {inline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const heading = line.match(/^#{1,4}\s+(.+)$/);
    blocks.push(
      <React.Fragment key={i}>
        {i > 0 && <br />}
        {heading ? <b className="md-h">{inline(heading[1])}</b> : inline(line.replace(/^\s*[-*]\s+/, '• '))}
      </React.Fragment>,
    );
  }
  return <div className="md">{blocks}</div>;
};

const CopyBtn: React.FC<{ text: string; label?: string }> = ({ text, label = '복사' }) => {
  const [copied, setCopied] = useState(false);
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };
  return (
    <button
      type="button"
      className={`site-copy-btn ${copied ? 'copied' : ''}`}
      onClick={() => void onCopy()}
      title="답변 복사"
    >
      {copied ? (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="9" width="13" height="13" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
      <span>{copied ? '복사됨' : label}</span>
    </button>
  );
};

const SwannIcon: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <span className="swanMark" aria-hidden="true" style={{width:size, height:size}} />
);

const IconSvg: React.FC<{ size?: number; children: React.ReactNode }> = ({ size = 15, children }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

interface VibeModalState {
  open: boolean;
  mode: 'evolve' | 'agent';
  targetSlot?: SlotName;
  existingGeneId?: string;
  pickedElement?: PickedDomElement;
  prompt: string;
  useRea?: boolean;
}

interface ToastState {
  message: string;
  geneId?: string;
  showRollback?: boolean;
}

// 시안을 실제 슬롯 크기와 앱의 실제 CSS 변수로 그려, 미리보기가 구현 결과와 같아 보이게 한다
function mockupSrcDoc(html: string, slot: SlotName): string {
  const vars = Object.entries(collectParentCssVars()).map(([k, v]) => `${k}:${v}`).join(';');
  const frame = /rail/.test(slot)
    ? 'width:256px;padding:10px;background:var(--surface, #ffffff);border:1px solid var(--border, #ececec);border-radius:16px'
    : 'width:100%';
  return `<!doctype html><html><head><meta charset="utf-8"/><style>:root{${vars}}*{box-sizing:border-box}body{margin:0;padding:12px;background:var(--bg, #f6f6f6);color:var(--text, #0a0a0a);font-family:-apple-system,BlinkMacSystemFont,'Pretendard',sans-serif;font-size:12px}</style></head><body><div style="${frame}">${html}</div></body></html>`;
}

// IPC clones TabInfo on every broadcast. Pass only visible fields so unchanged rows can skip work.
const BrowserTab = React.memo(function BrowserTab({
  id, label, active, split, vertical, incognito, loading, pinned, audible, muted,
  locale, drag, onMenu, onSelect,
}: Pick<TabInfo, 'id' | 'incognito' | 'loading' | 'pinned' | 'audible' | 'muted'> & {
  label: string; active: boolean; split: boolean; vertical: boolean; locale: Locale;
  drag: React.MutableRefObject<string | null>;
  onMenu: (e: React.MouseEvent, id: string) => void;
  onSelect: (e: React.MouseEvent, id: string) => void;
}) {
  const closeClass = vertical ? 'builtin-vtab-close' : 'tab-pill-close';
  const muteLabel = t(locale, muted ? 'tabUnmute' : 'tabMute');
  return (
    <div draggable role="button" tabIndex={0} aria-current={active ? 'page' : undefined}
      className={`${vertical ? 'builtin-vtab-row' : 'tab-pill'} ${active ? 'active' : ''} ${incognito ? 'incognito' : ''}`}
      style={{
        ...(pinned && !vertical ? { minWidth: 38, maxWidth: 88, padding: '0 8px' } : {}),
        ...(split ? { boxShadow: '0 0 0 1.5px var(--accent)' } : {}),
      }}
      title={`${label}\n(우클릭으로 탭 메뉴 열기)`}
      onDragStart={() => { drag.current = id; }}
      onDragOver={e => e.preventDefault()}
      onDrop={e => {
        e.preventDefault();
        if (drag.current && drag.current !== id) window.emergent.tabs.reorder(drag.current, id);
        drag.current = null;
      }}
      onDragEnd={() => { drag.current = null; }}
      onContextMenu={e => onMenu(e, id)}
      onMouseDown={e => { if (e.button === 1) e.preventDefault(); }}
      onAuxClick={e => {
        if (e.button !== 1 || pinned) return;
        e.preventDefault();
        e.stopPropagation();
        window.emergent.tabs.close(id);
      }}
      onKeyDown={e => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          e.currentTarget.click();
        }
      }}
      onClick={e => onSelect(e, id)}
    >
      {loading ? <span className="tab-spinner" aria-hidden="true" /> :
        pinned && !vertical ? <span style={{ fontSize: 10 }}>📌</span> :
        <span className={vertical ? 'builtin-vtab-dot' : 'tab-pill-dot'} />}
      {incognito && <span className="incognito-tag" title={t(locale,'incognito')}>{t(locale,'incognito')}</span>}
      <span className={vertical ? 'builtin-vtab-title' : 'tab-pill-title'}>
        {pinned && vertical ? '📌 ' : ''}{split ? '◫ ' : ''}{label}
      </span>
      {(audible || muted) && (
        <button type="button" className={closeClass} title={muteLabel} aria-label={muteLabel}
          style={{ opacity: 0.9, fontSize: 11, marginRight: vertical ? undefined : 2 }}
          onClick={e => { e.stopPropagation(); window.emergent.tabs.toggleMute(id); }}>
          {muted ? '🔇' : '🔊'}
        </button>
      )}
      {!pinned && (
        <button type="button" className={closeClass} title={t(locale,'tabClose')}
          aria-label={`${t(locale,'tabClose')}: ${label}`}
          onClick={e => { e.stopPropagation(); window.emergent.tabs.close(id); }}>
          {vertical ? '×' : <IconSvg size={12}><path d="M18 6L6 18M6 6l12 12" /></IconSvg>}
        </button>
      )}
    </div>
  );
});

function AgentSidebar({ locale, children }: React.PropsWithChildren<{ locale: Locale }>) {
  const [width, setWidth] = useState(() => Number(localStorage.getItem('swann.agentWidth')) || undefined);
  const dragStart = useRef(0);

  function resize(next: number) {
    setWidth(Math.round(Math.max(320, Math.min(next, window.innerWidth * 0.6))));
  }

  useEffect(() => {
    if (width) localStorage.setItem('swann.agentWidth', String(width));
  }, [width]);

  return (
    <aside className="site-agent" style={{ width }}>
      <div
        className="agent-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={locale === 'ko' ? '작업실 너비 조절' : 'Resize Agent Studio'}
        tabIndex={0}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          e.preventDefault();
          dragStart.current = e.currentTarget.parentElement!.offsetWidth + e.clientX;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(dragStart.current - e.clientX);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          resize(e.currentTarget.parentElement!.offsetWidth + (e.key === 'ArrowLeft' ? 16 : -16));
        }}
      />
      {children}
    </aside>
  );
}

export const App: React.FC = () => {
  const [locale, setLocale] = useState<Locale>(getInitialLocale);
  const [tabs, setTabs] = useState<TabInfo[]>([]);
  const [activeTabId, setActiveTabId] = useState('');
  const [splitTabId, setSplitTabId] = useState<string | null>(null);
  const draggingTabId = useRef<string | null>(null);
  const [downloads, setDownloads] = useState<DownloadItemInfo[]>([]);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);
  const [vaultItems, setVaultItems] = useState<Awaited<ReturnType<typeof window.emergent.vault.list>>>([]);
  const [vaultForm, setVaultForm] = useState({ kind: 'password' as 'password' | 'apikey', label: '', site: '', username: '', secret: '' });
  const [confirmDeleteVaultId, setConfirmDeleteVaultId] = useState<string | null>(null);
  const refreshVault = () => window.emergent.vault.list().then(setVaultItems).catch(() => {});
  const [adBlock, setAdBlock] = useState<AdBlockStatus>({ enabled: true, blockedCount: 0 });
  const [showBookmarksBar, setShowBookmarksBar] = useState<boolean>(() => {
    try {
      return localStorage.getItem('emergent:showBookmarksBar') !== '0';
    } catch {
      return true;
    }
  });
  const [bookmarksExpanded, setBookmarksExpanded] = useState(false);
  const toggleBookmarksBar = useCallback((force?: boolean) => {
    setShowBookmarksBar((prev) => {
      const next = typeof force === 'boolean' ? force : !prev;
      try {
        localStorage.setItem('emergent:showBookmarksBar', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  }, []);
  const [addressInput, setAddressInput] = useState('');
  const [urlFocused, setUrlFocused] = useState(false);
  const [omniboxActiveIdx, setOmniboxActiveIdx] = useState(-1);
  const [askMode, setAskMode] = useState(false);
  const [askHidden, setAskHidden] = useState(false);
  const [askBusy, setAskBusy] = useState(false);
  const [askProgress, setAskProgress] = useState<AskProgress | null>(null);
  const [askResult, setAskResult] = useState<AskResult | null>(null);
  const [askError, setAskError] = useState('');
  useEffect(() => window.emergent.ask.onProgress(setAskProgress), []);
  const [historySuggestions, setHistorySuggestions] = useState<HistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyList, setHistoryList] = useState<HistoryEntry[]>([]);
  const [historyQuery, setHistoryQuery] = useState('');
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [welcome,setWelcome]=useState(()=>localStorage.getItem(welcomeKey)!=='1');
  const [homePanel, setHomePanel] = useState<HomePanel | null>(null);
  const [dark, setDark] = useState(() => localStorage.getItem('swann.appearance') === 'dark');
  const toggleTheme = () => {
    localStorage.setItem('swann.appearance', dark ? 'light' : 'dark');
    setDark(!dark);
  };
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [tabContextMenu, setTabContextMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [zoomOverrides, setZoomOverrides] = useState<Record<string, number>>({});
  const [bookmarks, setBookmarks] = useState<BookmarkEntry[]>([]);
  const [genes, setGenes] = useState<CompiledGene[]>([]);
  const [shellOverride, setShellOverride] = useState<ShellOverrideConfig | null>(null);
  const [tabBarMode, setTabBarMode] = useState<TabBarMode>(() => {
    try {
      return localStorage.getItem('emergent:tabBarMode') === 'vertical' ? 'vertical' : 'top';
    } catch {
      return 'top';
    }
  });
  const [leftRailHidden, setLeftRailHidden] = useState<boolean>(() => {
    try {
      return localStorage.getItem('emergent:leftRailHidden') === '1';
    } catch {
      return false;
    }
  });
  const [leftRailWidth, setLeftRailWidth] = useState<number | null>(null);
  const [rightRailWidth, setRightRailWidth] = useState<number | null>(null);
  const [llmConfig, setLlmConfig] = useState<LLMConfig>({
    provider: 'demo',
    model: 'built-in-demo',
    hasApiKey: true,
  });
  const [safeMode, setSafeMode] = useState(false);
  const autoHealedVersionsRef = useRef<Set<string>>(new Set());

  const toggleLocale = useCallback(() => {
    setLocale((prev) => {
      const next: Locale = prev === 'en' ? 'ko' : 'en';
      try {
        localStorage.setItem('emergent:locale', next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const [inspectMode, setInspectMode] = useState(false);
  const [domPicking, setDomPicking] = useState(false);
  const [findBarOpen, setFindBarOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findResult, setFindResult] = useState<{ matches: number; active: number }>({ matches: 0, active: 0 });
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState('');
  const [cmdActiveIdx, setCmdActiveIdx] = useState(0);

  // Phase 3: Proactive Observer suggestion card
  const [proactiveCard, setProactiveCard] = useState<ProactiveSuggestion | null>(null);
  const [habitSuggestion, setHabitSuggestion] = useState<EmergentHabitSuggestion | null>(null);
  const [googleAuthNotice, setGoogleAuthNotice] = useState<GoogleAuthNotice | null>(null);
  const [dismissedGoogleAuthKey, setDismissedGoogleAuthKey] = useState('');
  const [bgJobs, setBgJobs] = useState<BackgroundAgentJob[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [projectSeed,setProjectSeed]=useState<string>();
  const [sessionsViewOpen, setSessionsViewOpen] = useState(false);
  const [sessionReplyText, setSessionReplyText] = useState('');
  const selectedJob = useMemo(
    () => bgJobs.find((j) => j.id === selectedSessionId) || null,
    [bgJobs, selectedSessionId]
  );
  const renderApprovalCard = (job: BackgroundAgentJob) =>
    job.status === 'waiting_approval' && job.pendingApproval ? (
      <div className="session-approval-card">
        <div className="session-approval-title">{job.pendingApproval.title}</div>
        <div className="session-approval-desc">{job.pendingApproval.description}</div>
        {job.pendingApproval.details && (
          <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:220,overflow:'auto',fontSize:12}}
            dir="ltr">{job.pendingApproval.details}</pre>
        )}
        {job.pendingApproval.screenshot && (
          <img
            src={job.pendingApproval.screenshot}
            alt="Action review"
            className="session-step-shot"
            style={{ maxWidth: '100%' }}
          />
        )}
        <div className="session-approval-actions">
          <button
            type="button"
            className="btn ghost"
            style={{ height: 28, padding: '0 12px', fontSize: 12 }}
            onClick={() => window.emergent.web.approveSession(job.id, false, job.pendingApproval!.id)}
          >
            취소
          </button>
          <button
            type="button"
            className="btn"
            style={{ height: 28, padding: '0 14px', fontSize: 12 }}
            onClick={() => window.emergent.web.approveSession(job.id, true, job.pendingApproval!.id)}
          >
            한 번 허용
          </button>
        </div>
      </div>
    ) : null;
  const prevBgStatusRef = useRef<Map<string, string>>(new Map());
  const [availableUpdate, setAvailableUpdate] = useState<UpdateInfo | null>(null);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [dismissedSuggestions, setDismissedSuggestions] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('emergent:dismissedSuggestions') || '[]');
    } catch {
      return [];
    }
  });
  const prevTabsRef = useRef<TabInfo[]>([]);
  const prevActiveIdRef = useRef<string>('');

  const [vibeModal, setVibeModal] = useState<VibeModalState>({
    open: false,
    mode: 'evolve',
    prompt: '',
  });
  const [planning, setPlanning] = useState(false);
  const [draftPlan, setDraftPlan] = useState<EvolutionPlan | null>(null);
  const [planFeedback, setPlanFeedback] = useState('');
  const [attachments, setAttachments] = useState<EvolutionAttachment[]>([]);
  const [evolving, setEvolving] = useState(false);
  const [progress, setProgress] = useState<EvolutionProgress | null>(null);
  const [apiUsage, setApiUsage] = useState<ApiUsageSummary | null>(null);

  // Phase 2 + 3: Web Agent + Scheduled Agent Gene state (separated between Site Agent and Vibe Modal)
  const activeAgentSourceRef = useRef<'site' | 'vibe' | null>(null);
  const autoHealingCountRef = useRef(0);
  const manualEvolutionActiveRef = useRef(false);
  const [agentRunning, setAgentRunning] = useState(false);
  const [vibeAgentRunning, setVibeAgentRunning] = useState(false);
  const [vibeAgentSteps, setVibeAgentSteps] = useState<WebAgentStep[]>([]);
  const [vibeAgentSummary, setVibeAgentSummary] = useState('');
  const [vibeReplyText, setVibeReplyText] = useState('');
  const activePanelJob = useMemo(
    () =>
      agentRunning
        ? bgJobs.find(
            (j) =>
              j.isPanel &&
              (j.status === 'running' || j.status === 'waiting_input' || j.status === 'waiting_approval')
          ) || null
        : null,
    [agentRunning, bgJobs]
  );
  const activeVibeJob = useMemo(
    () =>
      vibeModal.open && vibeAgentRunning
        ? bgJobs.find(
            (j) =>
              j.isPanel &&
              (j.status === 'running' || j.status === 'waiting_input' || j.status === 'waiting_approval')
          ) || null
        : null,
    [vibeModal.open, vibeAgentRunning, bgJobs]
  );

  const refreshApiUsage = useCallback(() => {
    window.emergent.ai.getUsage().then(setApiUsage).catch(() => {});
  }, []);

  useEffect(() => {
    if (vibeModal.open) refreshApiUsage();
  }, [vibeModal.open, planning, evolving, vibeAgentRunning, refreshApiUsage]);
  const [agentSteps, setAgentSteps] = useState<WebAgentStep[]>([]);
  const [agentSummary, setAgentSummary] = useState('');
  const [agentIntervalMin, setAgentIntervalMin] = useState(0);
  // Site Agent: persistent side panel (Aside-style) that works on the current page
  const [siteAgentOpen, setSiteAgentOpen] = useState(false);
  const [computerMode, setComputerMode] = useState(false);
  const [preventSleep, setPreventSleep] = useState(true);
  const [macSetupOpen, setMacSetupOpen] = useState(false);
  const [macPerms, setMacPerms] = useState<{
    platform: string;
    screen: boolean;
    accessibility: boolean;
    computerMode: boolean;
    linked: boolean;
    preventSleep: boolean;
  } | null>(null);
  const refreshMacPerms = useCallback(async () => {
    try {
      const p = await window.emergent.kant.getPermissions();
      setMacPerms(p);
      setComputerMode(p.computerMode);
      setPreventSleep(p.preventSleep);
      return p;
    } catch {
      return null;
    }
  }, []);
  useEffect(() => {
    void refreshMacPerms().then((p) => {
      if (
        p &&
        p.platform === 'darwin' &&
        p.computerMode &&
        (!p.screen || !p.accessibility) &&
        localStorage.getItem('swann.macSetupDismissed') !== '1'
      ) {
        setMacSetupOpen(true);
      }
    });
    const offPower = window.emergent.kant.onPowerUpdate(setPreventSleep);
    const offGuide = window.emergent.kant.onOpenSetupGuide(() => {
      void refreshMacPerms();
      setMacSetupOpen(true);
    });
    return () => {
      offPower();
      offGuide();
    };
  }, [refreshMacPerms]);
  useEffect(() => {
    if (!macSetupOpen) return;
    const id = window.setInterval(() => {
      void refreshMacPerms();
    }, 1200);
    return () => window.clearInterval(id);
  }, [macSetupOpen, refreshMacPerms]);
  const [siteAgentGoal, setSiteAgentGoal] = useState('');
  const [siteAgentNeedsKey, setSiteAgentNeedsKey] = useState(false);
  const [codexModel,setCodexModel]=useState(()=>localStorage.getItem('swann.work.model')||'');
  const [codexReady,setCodexReady]=useState(false);
  const [useCodex,setUseCodex]=useState(()=>localStorage.getItem('swann.work.codex')==='1');
  const [sideMode, setSideMode] = useState<'search' | 'ask' | 'work'>(() => (localStorage.getItem('swann.sideMode') as 'search' | 'ask' | 'work') || 'ask');
  const [sideIdea, setSideIdea] = useState<AskResult | null>(null);
  const [sideIdeaBusy, setSideIdeaBusy] = useState(false);
  const [sideAsked, setSideAsked] = useState('');
  const [sideStatus, setSideStatus] = useState('');
  const [sideSuggest, setSideSuggest] = useState<string[]>([]);
  const siteTurnsRef = useRef<Array<{ goal: string; summary: string; url: string }>>([]);
  // 지난 대화(화면용): 새 질문을 보내도 위에 그대로 남는다. 새 채팅에서만 비운다
  const siteLogRef = useRef<HTMLDivElement>(null);
  // 계획 먼저: 복잡한 일이면 일반·창발 계획을 보여 주고 사용자가 고른 계획으로 실행한다
  type PlanDraft = {
    codex?: boolean;
    files: string;   // 확정 때 다시 넘길 첨부 내용
    goal: string;
    reason: string;
    consensus: WorkPlan | null;
    emergent: WorkPlan | null;
    emergentBusy: boolean;
    error: string;
    picked: 'consensus' | 'emergent';
    text: string;   // 고를 수 있는 계획의 단계(한 줄에 하나) — 사용자가 고친다
  };
  const [planDraft, setPlanDraft] = useState<PlanDraft | null>(null);
  // work 모드 첨부: 글자로 바꿔서 에이전트에 넘긴다(최대 5개, 파일당 15MB)
  const [workFiles, setWorkFiles] = useState<(AttachmentInfo & { photo?: string })[]>([]);
  const [attachBusy, setAttachBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const describePhoto = async (file: typeof workFiles[number]) => {
    if (!file.photo || (useCodex && !codexReady) || attachBusy || !window.confirm('사진을 축소해 연결된 모델로 보냅니다. 모델 요금이 발생할 수 있습니다. 분석할까요?')) return;
    setAttachBusy(true);
    try {
      const description = await window.emergent.attach.describe(file.photo,useCodex?{model:codexModel}:undefined);
      setWorkFiles(files => files.map(f => f !== file ? f : {
        name:f.name,kind:f.kind,note:'사진 분석됨', text:'[사진 관찰] '+description+'\n[문자 인식] '+f.text,
      }));
    } catch (error) {
      setWorkFiles(files => files.map(f => f !== file ? f : {...f,note:'사진 분석 실패 · 모델 또는 파일 형식 확인'}));
    } finally { setAttachBusy(false); }
  };
  const addFiles = async (list: FileList | File[]) => {
    const files = Array.from(list).slice(0, Math.max(0, 5 - workFiles.length));
    if (files.length === 0) return;
    setAttachBusy(true);
    const done: typeof workFiles = [];
    for (const f of files) {
      if (f.size > 15 * 1024 * 1024) {
        done.push({ name: f.name, kind: 'unsupported', text: '', note: '15MB보다 커서 읽지 못했어요' });
        continue;
      }
      const b64 = await new Promise<string>((res) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result).split(',')[1] || '');
        r.onerror = () => res('');
        r.readAsDataURL(f);
      });
      const info = await window.emergent.attach.extract(f.name || 'image.png', b64);
      done.push(info.kind === 'image' ? { ...info, photo:b64 } : info);
    }
    setWorkFiles((p) => [...p, ...done].slice(0, 5));
    setAttachBusy(false);
  };
  const [researchTabs, setResearchTabs] = useState<{id:string;url:string}[]>([]);
  const [longTask, setLongTask] = useState(false);
  const [autoPlan, setAutoPlan] = useState(() => localStorage.getItem('swann.autoPlan') !== '0');
  const [pastTurns, setPastTurns] = useState<Array<{ goal: string; summary: string; idea?: AskResult }>>([]);
  const lastDraftRef = useRef<{ text: string; audience: string } | null>(null); // 내 말투 초안: 바로 다음 "고친 거: …"가 말투 학습이 된다
  const [steerSent, setSteerSent] = useState<string[]>([]);
  // 어디서 작업할지: 뒤에서(보이지 않는 페이지, 화면 그대로) / 이 페이지(보고 있는 탭을 대신 조작) / 자동
  const [runWhere, setRunWhere] = useState<'auto' | 'background' | 'here'>('auto');
  const [bgResultUrl, setBgResultUrl] = useState('');

  // Inline 1-Step BYOK Connect (Auto Latest Model by default!)
  const [showKeyConnect, setShowKeyConnect] = useState(false);
  const [quickProvider, setQuickProvider] = useState<Exclude<LLMProvider, 'demo'>>('deepseek');
  const [quickModel, setQuickModel] = useState('auto');
  const [quickModels, setQuickModels] = useState<string[]>([]);
  const [quickStepModel, setQuickStepModel] = useState<string | null>(null); // null = 건드리지 않음
  const [quickOllamaUrl, setQuickOllamaUrl] = useState('http://localhost:11434');
  const [quickRecommended, setQuickRecommended] = useState('');
  const [quickApiKey, setQuickApiKey] = useState('');

  // Phase 2: Level 2 Permission Gate Modal
  const [permissionReq, setPermissionReq] = useState<PermissionRequest | null>(null);

  const [toast, setToast] = useState<ToastState | null>(null);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const lastBoundsRef = useRef<ViewportBounds | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const navHoldTimerRef = useRef<number | null>(null);
  const navHoldFiredRef = useRef(false);

  const showToast = useCallback(
    (message: string, opts?: { geneId?: string; showRollback?: boolean }) => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      setToast({ message, geneId: opts?.geneId, showRollback: opts?.showRollback });
      toastTimerRef.current = window.setTimeout(() => setToast(null), 7000);
    },
    []
  );

  const changeTabBarMode = useCallback(async (mode: TabBarMode) => {
    const saved = await window.emergent.shell.setTabBarMode(mode);
    setTabBarMode(saved);
    if (saved === 'vertical') {
      setLeftRailHidden(false);
      setLeftRailWidth(null);
    }
    try {
      if (saved === 'vertical') localStorage.setItem('emergent:leftRailHidden', '0');
      localStorage.setItem('emergent:tabBarMode', saved);
    } catch {
      // ignore
    }
    showToast(saved === 'vertical' ? '수직 탭바로 전환했습니다.' : '상단 탭바로 전환했습니다.');
  }, [showToast]);

  const toggleLeftRailHidden = useCallback(() => {
    setLeftRailHidden((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('emergent:leftRailHidden', next ? '1' : '0');
      } catch {
        // ignore
      }
      if (!next) {
        setLeftRailWidth(null);
        emitEmergentEvent('rail:expand', { slot: 'left-rail' });
      }
      return next;
    });
  }, []);

  const refreshConfig = useCallback(async () => {
    const cfg = await window.emergent.ai.getConfig();
    setLlmConfig(cfg);
  }, []);

  const refreshQuickModels = useCallback(
    async (prov: Exclude<LLMProvider, 'demo'>, key?: string, ollamaUrlOverride?: string) => {
      const res = await window.emergent.ai.listModels(prov, key, ollamaUrlOverride);
      setQuickModels(res.models || []);
      setQuickRecommended(res.recommended || '');
    },
    []
  );

  useEffect(() => {
    if (showKeyConnect) {
      refreshQuickModels(quickProvider, quickApiKey || undefined, quickProvider === 'ollama' ? quickOllamaUrl : undefined);
    }
  }, [showKeyConnect, quickProvider, quickOllamaUrl, refreshQuickModels]);

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId),
    [tabs, activeTabId]
  );

  useEffect(() => setHomePanel(null), [activeTabId, activeTab?.url]);

  const clearNavHoldTimer = useCallback(() => {
    if (navHoldTimerRef.current) {
      window.clearTimeout(navHoldTimerRef.current);
      navHoldTimerRef.current = null;
    }
  }, []);

  const navButtonProps = useCallback(
    (direction: 'back' | 'forward', enabled: boolean) => ({
      disabled: !enabled,
      onMouseDown: (e: React.MouseEvent<HTMLButtonElement>) => {
        if (e.button !== 0 || !enabled || !activeTab) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const tabId = activeTab.id;
        navHoldFiredRef.current = false;
        clearNavHoldTimer();
        navHoldTimerRef.current = window.setTimeout(() => {
          navHoldFiredRef.current = true;
          void window.emergent.tabs.showHistoryMenu(tabId, direction, rect.left, rect.bottom + 4);
        }, 350);
      },
      onMouseUp: clearNavHoldTimer,
      onMouseLeave: clearNavHoldTimer,
      onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => {
        if (!enabled || !activeTab) return;
        e.preventDefault();
        e.stopPropagation();
        void window.emergent.tabs.showHistoryMenu(activeTab.id, direction, e.clientX, e.clientY);
      },
      onClick: () => {
        if (navHoldFiredRef.current) {
          navHoldFiredRef.current = false;
          return;
        }
        if (!activeTab) return;
        if (direction === 'back') void window.emergent.tabs.goBack(activeTab.id);
        else void window.emergent.tabs.goForward(activeTab.id);
      },
    }),
    [activeTab, clearNavHoldTimer]
  );

  const closeVibeModal = useCallback(() => {
    setDraftPlan(null);
    setPlanFeedback('');
    setAttachments([]);
    setProgress(null);
    setVibeAgentSteps([]);
    setVibeAgentSummary('');
    setVibeReplyText('');
    setVibeModal((prev) => ({
      ...prev,
      open: false,
      useRea: false,
      pickedElement: undefined,
    }));
  }, []);

  const openEvolution = useCallback(
    (
      existingGeneId?: string,
      prefillPrompt = '',
      targetSlot?: SlotName,
      mode: 'evolve' | 'agent' = 'evolve',
      pickedElement?: PickedDomElement
    ) => {
      setInspectMode(false);
      setProgress(null);
      setDraftPlan(null);
      setPlanFeedback('');
      setAttachments([]);
      setShowKeyConnect(llmConfig.provider !== 'demo' && !llmConfig.hasApiKey);
      if (llmConfig.provider !== 'demo') {
        setQuickProvider(llmConfig.provider);
      }
      setQuickOllamaUrl(llmConfig.ollamaUrl || 'http://localhost:11434');
      setQuickStepModel(llmConfig.stepModel ?? null);
      setVibeAgentSteps([]);
      setVibeAgentSummary('');
      setVibeReplyText('');
      setVibeModal({
        open: true,
        mode,
        existingGeneId,
        targetSlot,
        pickedElement,
        prompt: prefillPrompt,
        useRea: false,
      });
    },
    [llmConfig.provider, llmConfig.hasApiKey, llmConfig.ollamaUrl, llmConfig.stepModel]
  );

  const triggerDomPicker = useCallback(async () => {
    if (!activeTab || activeTab.url.startsWith('emergent://')) {
      showToast('실제 웹사이트 탭(예: YouTube, React Docs 등)을 연 상태에서 웹 요소를 찍을 수 있습니다.');
      return;
    }
    setInspectMode(false);
    setVibeModal((p) => ({ ...p, open: false }));
    setDomPicking(true);
    showToast('웹페이지에서 개조할 요소를 클릭하세요 (ESC 취소)');
    const picked = await window.emergent.web.pickElement();
    setDomPicking(false);
    if (picked) {
      openEvolution(undefined, '', 'overlay', 'evolve', picked);
    }
  }, [activeTab, openEvolution, showToast]);

  useEffect(() => {
    window.emergent.tabs.list().then((s) => {
      setTabs(s.tabs);
      setActiveTabId(s.activeTabId);
      setSplitTabId(s.splitTabId ?? null);
    });
    window.emergent.downloads.list().then(setDownloads).catch(() => {});
    window.emergent.adblock.getStatus().then(setAdBlock).catch(() => {});
    window.emergent.genes.list().then(setGenes);
    window.emergent.shell.getOverride().then(setShellOverride);
    window.emergent.shell.getTabBarMode().then((mode) => {
      setTabBarMode(mode);
      try { localStorage.setItem('emergent:tabBarMode', mode); } catch {}
    }).catch(() => {});
    window.emergent.bookmarks.list().then(setBookmarks);
    refreshConfig();
    window.emergent.system.isSafeMode().then(setSafeMode);

    const offActive = window.emergent.tabs.onActivate(setActiveTabId);
    const offTabs = window.emergent.tabs.onUpdate((s) => {
      setTabs(s.tabs);
      setActiveTabId(s.activeTabId);
      setSplitTabId(s.splitTabId ?? null);
      setZoomOverrides((prev) => {
        if (Object.keys(prev).length === 0) return prev;
        const next = { ...prev };
        for (const t of s.tabs) {
          if (typeof t.zoomLevel === 'number') delete next[t.id];
        }
        return next;
      });
    });
    const offFindResult = window.emergent.web.onFindResult((res) => {
      setFindResult({ matches: res.matches, active: res.activeMatchOrdinal });
    });
    const offDownloads = window.emergent.downloads.onUpdate((items) => {
      setDownloads(items);
      if (items.some((d) => d.state === 'progressing')) setDownloadsOpen(true);
    });
    const offAdBlock = window.emergent.adblock.onUpdate(setAdBlock);
    const offGenes = window.emergent.genes.onUpdate(setGenes);
    const offShell = window.emergent.shell.onUpdate(setShellOverride);
    const offTabBarMode = window.emergent.shell.onTabBarMode((mode) => {
      setTabBarMode(mode);
      try { localStorage.setItem('emergent:tabBarMode', mode); } catch {}
    });
    const offProgress = window.emergent.genes.onProgress((p) => {
      if (autoHealingCountRef.current > 0 && !manualEvolutionActiveRef.current) return;
      setProgress(p);
    });
    const offAgentStep = window.emergent.web.onAgentStep((step) => {
      if (activeAgentSourceRef.current === 'vibe') {
        setVibeAgentSteps((prev) => [...prev.filter((s) => s.step !== step.step), step]);
      } else {
        setAgentSteps((prev) => [...prev.filter((s) => s.step !== step.step), step]);
      }
    });
    const offContextEvolve = window.emergent.web.onContextEvolve((picked) => {
      openEvolution(undefined, '', 'overlay', 'evolve', picked);
    });
    const offPermission = window.emergent.permissions.onRequest((req) => {
      setPermissionReq(req);
    });
    const offRollback = window.emergent.system.onRollbackNotice((msg) => {
      showToast(msg);
    });
    const offDownload = window.emergent.system.onDownloadNotice((d) => {
      if (d.state === 'started') showToast(`Downloading: ${d.filename}`);
      else if (d.state === 'completed') showToast(`Downloaded: ${d.filename}`);
      else showToast(`Download failed: ${d.filename}`);
    });
    const offUpgrade = window.emergent.system.onUpgradeNotice((report) => {
      if (report.conflictGenes.length > 0) {
        showToast(
          `업데이트 v${report.currentVersion}: 사용자 Gene ${report.preservedCount}개 유지 · 호환성 점검 필요 ${report.conflictGenes.length}개 (스튜디오에서 자동 업그레이드 가능)`,
          { showRollback: true }
        );
      } else if (report.autoHealedIds.length > 0) {
        showToast(
          `업데이트 v${report.currentVersion}: 충돌 Gene ${report.autoHealedIds.length}개 자동 업그레이드 완료 (총 ${report.preservedCount}개 유지)`,
          { showRollback: true }
        );
      } else if (report.upgraded && report.preservedCount > 0) {
        showToast(
          `업데이트 v${report.currentVersion}: 사용자 Gene ${report.preservedCount}개 충돌 없이 안전하게 유지됨`
        );
      }
    });
    const offUpdateAvail = window.emergent.system.onUpdateAvailable((info) => {
      if (info.available) setAvailableUpdate(info);
    });
    const offGoogleAuth = window.emergent.system.onGoogleAuthNotice((notice) => {
      setGoogleAuthNotice(notice);
      if (!notice) setDismissedGoogleAuthKey('');
    });
    const offPageSel = window.emergent.web.onPageSelection((sel) => {
      emitEmergentEvent('page:selection', sel);
    });
    const offHabit = window.emergent.habits.onSuggestion((s) => {
      setHabitSuggestion(s);
    });
    const offJobProgress = window.emergent.web.onJobProgress(update => {
      setBgJobs(jobs => mergeJobProgress(jobs, update));
    });
    const offBgJobs = window.emergent.web.onBackgroundJobsUpdate((jobs) => {
      for (const j of jobs) {
        const prevStatus = prevBgStatusRef.current.get(j.id);
        if (prevStatus === 'running' && j.status === 'waiting_input') {
          showToast(`세션 질문 도착: ${(j.pendingQuestion || j.goal).slice(0, 48)}`);
        } else if (prevStatus === 'running' && j.status === 'waiting_approval') {
          showToast(`실행 확인 필요: ${(j.pendingApproval?.title || j.goal).slice(0, 44)}`);
        } else if (prevStatus === 'running' && j.status === 'done') {
          showToast(`작업 완료: ${j.goal.slice(0, 32)} — ${(j.summary || '').slice(0, 60)}`);
        } else if (prevStatus === 'running' && j.status === 'error') {
          showToast(`작업 오류: ${j.goal.slice(0, 28)}`);
        }
        prevBgStatusRef.current.set(j.id, j.status);
      }
      setBgJobs(jobs);
    });
    window.emergent.web.listBackgroundAgents().then(setBgJobs).catch(() => {});
    window.emergent.habits
      .listSuggestions()
      .then((list) => {
        if (list[0]) setHabitSuggestion(list[0]);
      })
      .catch(() => {});

    return () => {
      offActive();
      offTabs();
      offFindResult();
      offDownloads();
      offAdBlock();
      offGenes();
      offShell();
      offTabBarMode();
      offProgress();
      offAgentStep();
      offContextEvolve();
      offPermission();
      offRollback();
      offDownload();
      offUpgrade();
      offUpdateAvail();
      offGoogleAuth();
      offPageSel();
      offHabit();
      offJobProgress();
      offBgJobs();
    };
  }, [refreshConfig, showToast, openEvolution]);

  const loadHistoryDrawer = useCallback(async () => {
    try {
      const entries = await window.emergent.history.list();
      setHistoryList(entries);
    } catch {
      // ignore
    }
  }, []);

  const handleZoom = useCallback(async (delta: 'in' | 'out' | 'reset') => {
    const next = await window.emergent.tabs.setZoom(delta);
    if (activeTabId) {
      setZoomOverrides((prev) => ({ ...prev, [activeTabId]: next }));
    }
  }, [activeTabId]);

  const handleImportBookmarks = useCallback(async () => {
    const res = await window.emergent.bookmarks.importFromBrowser();
    if (res.error) {
      showToast(res.error);
    } else {
      setBookmarks(res.bookmarks);
      showToast(`${res.source || '브라우저'}에서 북마크 ${res.imported}개를 가져왔습니다.`);
    }
  }, [showToast]);

  const handleSplitToggle = useCallback(
    (targetTabId?: string) => {
      if (targetTabId && targetTabId === splitTabId) {
        window.emergent.tabs.setSplit(null);
        return;
      }
      if (!targetTabId && splitTabId) {
        window.emergent.tabs.setSplit(null);
        return;
      }
      if (!activeTab || activeTab.url.startsWith('emergent://')) {
        showToast('내장 페이지(새 탭/스튜디오)에서는 화면 분할을 사용할 수 없습니다.');
        return;
      }
      const viewportW = viewportRef.current?.clientWidth ?? window.innerWidth;
      if (viewportW < 600) {
        showToast('창 너비가 600px 이상일 때 화면 분할을 사용할 수 있습니다.');
        return;
      }
      if (targetTabId) {
        const target = tabs.find((tb) => tb.id === targetTabId);
        if (!target || target.id === activeTabId || target.url.startsWith('emergent://')) {
          showToast('분할할 다른 웹사이트 탭을 선택해 주세요.');
          return;
        }
        window.emergent.tabs.setSplit(target.id);
        showToast(`◫ 화면 분할 활성화: ${target.title.slice(0, 24)}`);
        return;
      }
      const candidate = tabs.find((tb) => tb.id !== activeTabId && !tb.url.startsWith('emergent://'));
      if (candidate) {
        window.emergent.tabs.setSplit(candidate.id);
        showToast(`◫ 화면 분할 활성화: ${candidate.title.slice(0, 24)}`);
      } else {
        showToast('분할할 다른 웹페이지 탭을 하나 더 열어주세요.');
      }
    },
    [activeTab, activeTabId, splitTabId, tabs, showToast]
  );

  const openTabContextMenu = useCallback((e: React.MouseEvent, tabId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 220;
    const menuH = 310;
    const x = Math.min(Math.max(8, e.clientX), Math.max(8, window.innerWidth - menuW - 8));
    const y = Math.min(Math.max(8, e.clientY), Math.max(8, window.innerHeight - menuH - 8));
    setTabContextMenu({ tabId, x, y });
  }, []);

  // Wire native macOS Application Menu shortcuts
  useEffect(() => {
    const offShortcut = window.emergent.system.onShortcut((action) => {
      if(welcome) return;
      if (action === 'focus-url') {
        urlInputRef.current?.focus();
        urlInputRef.current?.select();
      } else if (action === 'find') {
        setFindBarOpen(true);
        setTimeout(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        }, 20);
      } else if (action === 'find-next') {
        if (!findBarOpen) {
          setFindBarOpen(true);
          setTimeout(() => {
            findInputRef.current?.focus();
            findInputRef.current?.select();
          }, 20);
        } else if (findQuery) {
          window.emergent.web.findInPage(findQuery, true);
        }
      } else if (action === 'find-prev') {
        if (!findBarOpen) {
          setFindBarOpen(true);
          setTimeout(() => {
            findInputRef.current?.focus();
            findInputRef.current?.select();
          }, 20);
        } else if (findQuery) {
          window.emergent.web.findInPage(findQuery, false);
        }
      } else if (action === 'bookmark-page') {
        if (activeTab && !activeTab.url.startsWith('emergent://')) {
          void window.emergent.bookmarks.toggle(activeTab.url, activeTab.title).then((res) => {
            setBookmarks(res.bookmarks);
            showToast(res.bookmarked ? `Bookmarked: ${activeTab.title}` : 'Bookmark removed');
          });
        }
      } else if (action === 'slot-picker') {
        setInspectMode((prev) => !prev);
      } else if (action === 'dom-picker') {
        triggerDomPicker();
      } else if (action === 'ask-agents') {
        openEvolution(undefined, '', undefined, 'evolve');
      } else if (action === 'command-palette') {
        setCommandQuery('');
        setCmdActiveIdx(0);
        setCommandPaletteOpen((prev) => !prev);
      } else if (action === 'history') {
        setHistoryOpen((prev) => {
          const next = !prev;
          if (next) void loadHistoryDrawer();
          return next;
        });
      } else if (action === 'bookmarks-bar') {
        toggleBookmarksBar();
      } else if (action === 'zoom-in') {
        void handleZoom('in');
      } else if (action === 'zoom-out') {
        void handleZoom('out');
      } else if (action === 'zoom-reset') {
        void handleZoom('reset');
      } else if (action === 'print') {
        if (activeTabId) void window.emergent.tabs.print(activeTabId);
      } else if (action === 'devtools-tab') {
        if (activeTabId) void window.emergent.tabs.openDevTools(activeTabId);
      }
    });
    return offShortcut;
  }, [welcome, triggerDomPicker, openEvolution, loadHistoryDrawer, toggleBookmarksBar, handleZoom, activeTabId, activeTab, findBarOpen, findQuery, showToast]);

  useEffect(() => {
    if (activeTab && !urlFocused && !askMode) {
      setAddressInput(activeTab.url === 'emergent://newtab' ? '' : activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url, urlFocused, askMode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (tabContextMenu) {
          setTabContextMenu(null);
        } else if (macSetupOpen) {
          setMacSetupOpen(false);
        } else if (commandPaletteOpen) {
          setCommandPaletteOpen(false);
        } else if (homePanel) {
          setHomePanel(null);
        } else if (moreMenuOpen) {
          setMoreMenuOpen(false);
        } else if (findBarOpen) {
          setFindBarOpen(false);
          setFindQuery('');
          setFindResult({ matches: 0, active: 0 });
          window.emergent.web.stopFindInPage();
        } else if (vibeModal.open && !evolving && !planning && !vibeAgentRunning) {
          closeVibeModal();
        } else if (inspectMode) {
          setInspectMode(false);
        } else if (domPicking) {
          window.emergent.web.cancelPickElement();
          setDomPicking(false);
        } else if (activeTab?.loading) {
          void window.emergent.tabs.stop(activeTab.id);
        }
      } else if (!e.defaultPrevented) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        const editable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement | null)?.isContentEditable;
        const isMacPlatform = navigator.platform.toLowerCase().includes('mac');
        const navCombo = isMacPlatform
          ? e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
          : e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
        if (!editable && navCombo && activeTab) {
          if (e.key === 'ArrowLeft' && activeTab.canGoBack) {
            e.preventDefault();
            void window.emergent.tabs.goBack(activeTab.id);
          } else if (e.key === 'ArrowRight' && activeTab.canGoForward) {
            e.preventDefault();
            void window.emergent.tabs.goForward(activeTab.id);
          }
        }
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (!activeTab) return;
      if (e.button === 3 && activeTab.canGoBack) {
        e.preventDefault();
        void window.emergent.tabs.goBack(activeTab.id);
      } else if (e.button === 4 && activeTab.canGoForward) {
        e.preventDefault();
        void window.emergent.tabs.goForward(activeTab.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mouseup', onMouseUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mouseup', onMouseUp, true);
    };
  }, [homePanel, moreMenuOpen, tabContextMenu, macSetupOpen, commandPaletteOpen, inspectMode, vibeModal.open, evolving, planning, vibeAgentRunning, findBarOpen, domPicking, closeVibeModal, activeTab]);

  // Phase 3: Emit live browser lifecycle events onto EmergentBus for cross-Gene emergence
  useEffect(() => {
    const prev = prevTabsRef.current;
    if (prev.length > 0) {
      const prevMap = new Map(prev.map((t) => [t.id, t]));
      const currMap = new Map(tabs.map((t) => [t.id, t]));

      for (const t of tabs) {
        const old = prevMap.get(t.id);
        if (!old) emitEmergentEvent('browser:tabCreated', { id: t.id, url: t.url, title: t.title });
        else if (old.url !== t.url) emitEmergentEvent('browser:navigated', { id: t.id, url: t.url, title: t.title });
      }
      for (const old of prev) {
        if (!currMap.has(old.id)) {
          emitEmergentEvent('browser:tabClosed', { id: old.id, url: old.url, title: old.title });
        }
      }
      if (activeTabId && prevActiveIdRef.current && activeTabId !== prevActiveIdRef.current) {
        const currActive = currMap.get(activeTabId);
        if (currActive) {
          emitEmergentEvent('browser:tabActivated', {
            id: currActive.id,
            url: currActive.url,
            title: currActive.title,
          });
        }
      }
    }
    prevTabsRef.current = tabs;
    prevActiveIdRef.current = activeTabId;
  }, [tabs, activeTabId]);

  const activeGenes = useMemo(
    () => genes.filter((g) => g.manifest.enabled),
    [genes]
  );

  const isMaker = activeTab?.url === 'emergent://build';
  // Phase 3: Proactive Observer Agent (100% local pattern observation -> inline evolution card)
  const dismissSuggestion = useCallback((id: string) => {
    setProactiveCard(null);
    setDismissedSuggestions((prev) => {
      const next = prev.includes(id) ? prev : [...prev, id];
      try {
        localStorage.setItem('emergent:dismissedSuggestions', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (isMaker || vibeModal.open || inspectMode || permissionReq) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      window.emergent.observer
        .getSuggestions(dismissedSuggestions)
        .then((list) => {
          if (!alive) return;
          const next = list[0] || null;
          setProactiveCard((prev) => (prev?.id === next?.id && prev?.title === next?.title ? prev : next));
        })
        .catch(() => {});
    }, 450);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [tabs, activeTabId, genes, dismissedSuggestions, vibeModal.open, inspectMode, permissionReq, isMaker]);

  const googleAuthKey = googleAuthNotice ? `${googleAuthNotice.reason}:${googleAuthNotice.openUrl}` : '';
  const showGoogleAuthRibbon = Boolean(
    googleAuthNotice &&
      googleAuthKey !== dismissedGoogleAuthKey &&
      !vibeModal.open &&
      !inspectMode &&
      !permissionReq
  );

  // Hide native WebContentsView whenever an HTML overlay blocks it
  useEffect(() => {
    const overlayBlocking =
      welcome || inspectMode ||
      vibeModal.open ||
      Boolean(permissionReq) ||
      macSetupOpen ||
      commandPaletteOpen ||
      Boolean(tabContextMenu) || Boolean(homePanel);
    window.emergent.viewport.setVisible(!overlayBlocking);
  }, [welcome, inspectMode, vibeModal.open, permissionReq, macSetupOpen, commandPaletteOpen, tabContextMenu, homePanel]);

  useEffect(() => {
    if (!urlFocused || askMode) {
      setHistorySuggestions([]);
      setOmniboxActiveIdx(-1);
      return;
    }
    setOmniboxActiveIdx(-1);
    let current = true;
    window.emergent.history.search(addressInput).then(items => {
      if (current) setHistorySuggestions(prev => !items.length && !prev.length ? prev : items);
    }).catch(() => {});
    return () => { current = false; };
  }, [urlFocused, addressInput, askMode]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const flushBounds = () => {
      rafIdRef.current = null;
      const rect = el.getBoundingClientRect();
      const next: ViewportBounds = {
        x: Math.round(rect.left) + 1,
        y: Math.round(rect.top) + 1,
        width: Math.max(0, Math.round(rect.width) - 2),
        height: Math.max(0, Math.round(rect.height) - 2),
      };
      const prev = lastBoundsRef.current;
      if (
        prev &&
        prev.x === next.x &&
        prev.y === next.y &&
        prev.width === next.width &&
        prev.height === next.height
      ) {
        return;
      }
      lastBoundsRef.current = next;
      window.emergent.viewport.setBounds(next);
    };

    const scheduleBounds = () => {
      if (rafIdRef.current !== null) return;
      rafIdRef.current = window.requestAnimationFrame(flushBounds);
    };

    flushBounds();
    const ro = new ResizeObserver(scheduleBounds);
    ro.observe(el);
    window.addEventListener('resize', scheduleBounds);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', scheduleBounds);
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [activeGenes.length, findBarOpen, Boolean(proactiveCard), Boolean(habitSuggestion), Boolean(availableUpdate), showGoogleAuthRibbon, Boolean(toast), historySuggestions.length, showBookmarksBar, bookmarks.length, bookmarksExpanded, downloadsOpen, downloads.length, vaultOpen, confirmDeleteVaultId, historyOpen, moreMenuOpen, leftRailWidth, rightRailWidth, tabBarMode, leftRailHidden, siteAgentOpen]);

  const genesForSlot = useCallback(
    (slot: SlotName) =>
      activeGenes.filter(
        (g) =>
          g.manifest.slots.mount === slot &&
          !(g.manifest.kind.length === 1 && g.manifest.kind[0] === 'web')
      ),
    [activeGenes]
  );

  // A replacement hides native rows, never the slot that mounts it.
  const replacesTabs = (g: CompiledGene) => g.manifest.slots.hide?.includes('tab-strip');
  const canReplaceTabs = (g: CompiledGene) => replacesTabs(g) && !g.error && !!g.bundle;
  const topReplacement = genesForSlot('tab-strip').find(canReplaceTabs);
  const leftReplacement = genesForSlot('left-rail').find(canReplaceTabs);
  const layout = useTabLayout(tabs, activeTabId, tabBarMode, changeTabBarMode, showToast, {
    top: topReplacement?.manifest, vertical: leftReplacement?.manifest,
  });
  useEffect(() => {
    document.querySelector('.tab-pill.active, .builtin-vtab-row.active')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }, [activeTabId, layout.mode, layout.custom, layout.grouped, leftRailHidden]);

  const [makerPrompt, setMakerPrompt] = useState('');
  const makerTab = tabs.find(t => t.url === 'emergent://build' && !t.incognito);
  const openMaker = () => {
    if (makerTab) void window.emergent.tabs.activate(makerTab.id);
    else void window.emergent.tabs.create('emergent://build');
  };

  const openStudioTab = useCallback(() => {
    const existing = tabs.find((t) => t.url === 'emergent://studio');
    if (existing) {
      window.emergent.tabs.activate(existing.id);
    } else {
      window.emergent.tabs.create('emergent://studio');
    }
  }, [tabs]);

  const handleRollback = useCallback(
    async (hash?: string) => {
      const res = await window.emergent.timemachine.rollback(hash);
      if (res.ok) {
        showToast('⏱ Git 타임머신으로 직전 안정 상태로 복원했습니다.');
      } else {
        showToast(res.error || '롤백할 스냅샷이 없습니다.');
      }
    },
    [showToast]
  );

  const handleDisableGene = useCallback(
    async (id: string) => {
      await window.emergent.genes.toggle(id, false);
      showToast('Gene을 안전하게 비활성화했습니다.');
    },
    [showToast]
  );

  const handleRemoveGene = useCallback(
    async (id: string, name: string) => {
      await window.emergent.genes.remove(id);
      showToast(`"${name}" 삭제 완료`, { showRollback: true });
    },
    [showToast]
  );

  const addFilesAsAttachments = useCallback(async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).slice(0, 6);
    const added: EvolutionAttachment[] = [];

    for (const file of files) {
      if (file.type.startsWith('image/')) {
        try {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => reject(new Error('이미지 읽기 실패'));
            reader.readAsDataURL(file);
          });
          const resizedBase64 = await new Promise<{ base64: string; mimeType: string }>((resolve) => {
            const img = new Image();
            img.onload = () => {
              const maxW = 1280;
              const scale = img.width > maxW ? maxW / img.width : 1;
              const w = Math.max(1, Math.round(img.width * scale));
              const h = Math.max(1, Math.round(img.height * scale));
              const canvas = document.createElement('canvas');
              canvas.width = w;
              canvas.height = h;
              const ctx = canvas.getContext('2d');
              if (!ctx) {
                resolve({ base64: dataUrl.split(',')[1] || '', mimeType: file.type || 'image/png' });
                return;
              }
              ctx.drawImage(img, 0, 0, w, h);
              const out = canvas.toDataURL('image/jpeg', 0.82);
              resolve({ base64: out.split(',')[1] || '', mimeType: 'image/jpeg' });
            };
            img.onerror = () => resolve({ base64: dataUrl.split(',')[1] || '', mimeType: file.type || 'image/png' });
            img.src = dataUrl;
          });
          if (resizedBase64.base64) {
            added.push({
              id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
              name: file.name || `screenshot-${Date.now()}.jpg`,
              mimeType: resizedBase64.mimeType,
              kind: 'image',
              data: resizedBase64.base64,
              sizeBytes: Math.round((resizedBase64.base64.length * 3) / 4),
            });
          }
        } catch {
          // skip unreadable image
        }
      } else {
        try {
          const text = (await file.text()).slice(0, 24000);
          added.push({
            id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name: file.name || 'attached-file.txt',
            mimeType: file.type || 'text/plain',
            kind: 'text',
            data: text,
            sizeBytes: file.size,
          });
        } catch {
          // skip unreadable binary
        }
      }
    }

    if (added.length > 0) {
      setAttachments((prev) => [...prev, ...added].slice(0, 6));
    }
  }, []);

  const handleCapturePageScreenshot = useCallback(async () => {
    const cap = await window.emergent.web.captureScreenshot();
    if (cap) {
      setAttachments((prev) => [...prev, cap].slice(0, 6));
      showToast('현재 탭 스크린샷을 첨부했습니다.');
    } else {
      showToast('캡처할 웹페이지 탭이 열려 있지 않습니다.');
    }
  }, [showToast]);

  const runPlan = async (reviseFeedback?: string) => {
    const basePrompt = vibeModal.prompt.trim();
    const combinedPrompt = reviseFeedback?.trim()
      ? `${basePrompt}\n\n[시안 수정 요청]: ${reviseFeedback.trim()}`
      : basePrompt;
    if (!combinedPrompt || planning || evolving) return;
    if (!reviseFeedback && !vibeModal.existingGeneId && !vibeModal.pickedElement && !attachments.length && layout.start(basePrompt)) {
      closeVibeModal();
      return;
    }

    setPlanning(true);
    manualEvolutionActiveRef.current = true;
    setShowKeyConnect(false);
    setProgress({ stage: 'planning', message: '미니 PRD와 시각 시안을 생성하는 중...' });

    let res;
    try {
      res = await window.emergent.genes.plan({
        prompt: combinedPrompt,
        targetSlot: vibeModal.targetSlot,
        existingGeneId: vibeModal.existingGeneId ?? (reviseFeedback?.trim() ? draftPlan?.extendsGeneId : undefined),
        pickedElement: vibeModal.pickedElement,
        approvedPlan: reviseFeedback?.trim() && draftPlan ? draftPlan : undefined,
        attachments: attachments.length > 0 ? attachments : undefined,
        activeTabUrl: activeTab?.url,
        contextTabs: tabs.map((t) => ({ id: t.id, title: t.title, url: t.url })),
        useRea: vibeModal.useRea,
        reaBlueprint: reviseFeedback?.trim() && draftPlan?.reaBlueprint ? draftPlan.reaBlueprint : undefined,
      });
    } finally {
      manualEvolutionActiveRef.current = false;
      setPlanning(false);
    }

    if (res.ok && res.plan) {
      setDraftPlan(res.plan);
      setPlanFeedback('');
      setProgress(null);
    } else {
      if (res.needsApiKey) setShowKeyConnect(true);
      setProgress({ stage: 'error', message: res.error || '시안 생성 실패' });
    }
  };

  const runEvolution = async (override?: {
    prompt: string;
    targetSlot?: SlotName;
    existingGeneId?: string;
    pickedElement?: PickedDomElement;
    approvedPlan?: EvolutionPlan;
  }) => {
    const prompt = (override?.prompt ?? vibeModal.prompt).trim();
    if (!prompt || evolving || planning) return;
    if (!(override?.existingGeneId ?? vibeModal.existingGeneId) && !(override?.pickedElement ?? vibeModal.pickedElement)
      && !attachments.length && !draftPlan && !override?.approvedPlan && layout.start(prompt)) {
      closeVibeModal();
      return;
    }

    setEvolving(true);
    manualEvolutionActiveRef.current = true;
    setShowKeyConnect(false);
    setProgress({ stage: 'planning', message: '진화 파이프라인 시작...' });

    let res;
    try {
      res = await window.emergent.genes.evolve({
        prompt,
        targetSlot: override?.targetSlot ?? override?.approvedPlan?.targetSlot ?? vibeModal.targetSlot,
        existingGeneId:
          override?.existingGeneId ?? vibeModal.existingGeneId ?? (override?.approvedPlan ?? draftPlan)?.extendsGeneId,
        pickedElement: override?.pickedElement ?? vibeModal.pickedElement,
        approvedPlan: override?.approvedPlan ?? draftPlan ?? undefined,
        attachments: attachments.length > 0 ? attachments : undefined,
        activeTabUrl: activeTab?.url,
        contextTabs: tabs.map((t) => ({ id: t.id, title: t.title, url: t.url })),
        useRea: vibeModal.useRea,
        reaBlueprint: override?.approvedPlan?.reaBlueprint ?? draftPlan?.reaBlueprint,
      });
    } finally {
      manualEvolutionActiveRef.current = false;
      setEvolving(false);
    }

    if (res.ok) {
      closeVibeModal();
      setVibeModal((p) => ({ ...p, prompt: '' }));
      if (res.action === 'shell') {
        showToast(
          res.tabBarMode
            ? res.tabBarMode === 'vertical'
              ? '수직 탭바로 전환했습니다.'
              : '상단 탭바로 전환했습니다.'
            : `Tier 2 코어 셸 변이 완료: ${res.shellOverride?.themeName || '기본 셸 복원'}`,
          { showRollback: true }
        );
      } else if (res.action === 'delete') {
        showToast(`삭제 완료: ${(res.deletedNames || []).join(', ') || '대상 Gene'}`, {
          showRollback: true,
        });
      } else if (res.gene) {
        showToast(
          `"${res.gene.manifest.name}" 실시간 적용 완료${res.usedDemo ? ' (내장 모드)' : ''}`,
          { geneId: res.gene.manifest.id, showRollback: true }
        );
      }
    } else {
      if (res.needsApiKey) setShowKeyConnect(true);
      setProgress({ stage: 'error', message: res.error || '진화 중 오류가 발생했습니다.' });
    }
  };

  const handleSaveAgentGene = async () => {
    const goal = vibeModal.prompt.trim();
    if (!goal || evolving || vibeAgentRunning) return;
    const res = await window.emergent.genes.saveAgentGene(
      goal.slice(0, 22),
      goal,
      agentIntervalMin
    );
    if (res.ok && res.gene) {
      closeVibeModal();
      setVibeModal((p) => ({ ...p, prompt: '' }));
      showToast(`재사용 Agent Gene "${res.gene.manifest.name}" 저장 완료!`, {
        geneId: res.gene.manifest.id,
        showRollback: true,
      });
    } else {
      showToast(`Agent Gene 저장 실패: ${res.error}`);
    }
  };

  const runWebAgent = async () => {
    const goal = vibeModal.prompt.trim();
    if (!goal || vibeAgentRunning) return;
    activeAgentSourceRef.current = 'vibe';
    setVibeAgentRunning(true);
    setVibeAgentSteps([]);
    setVibeAgentSummary('');
    setVibeReplyText('');
    setShowKeyConnect(false);

    let res;
    try {
      res = await window.emergent.web.runAgent(goal, 8);
    } finally {
      setVibeAgentRunning(false);
      if (activeAgentSourceRef.current === 'vibe') activeAgentSourceRef.current = null;
    }
    if (res.ok) {
      setVibeAgentSummary(res.summary);
      showToast('웹 에이전트 작업이 완료되었습니다.');
    } else {
      if (res.needsApiKey) setShowKeyConnect(true);
      setVibeAgentSummary(res.error || res.summary || '에이전트 실행이 중단되었습니다.');
    }
  };

  const siteRun = useRef(0);
  useEffect(() => {
    const el = siteLogRef.current;
    if (el) el.scrollTop = el.scrollHeight;   // 대화가 길어져도 새 질문·답이 보이게
  }, [pastTurns.length, sideAsked, agentSummary, sideIdea, agentSteps.length, sideIdeaBusy, activePanelJob?.status, steerSent.length]);
  // 에이전트·아이디어 엔진에 넘기는 이전 대화(맥락). 최근 6턴
  const buildHistory = () =>
    siteTurnsRef.current
      .slice(-6)
      .map((t) => `사용자: ${t.goal.slice(0, 1000)}\n답: ${t.summary.slice(0, 1200)}${t.url ? `\n마지막 URL: ${t.url}` : ''}`)
      .join('\n---\n');
  // 지금 화면의 질문·답을 지난 대화로 넘긴다. 실패해서 입력칸에 되돌려진 질문은 넘기지 않는다
  const archiveTurn = () => {
    if (!sideAsked || (!agentSummary && !sideIdea) || siteAgentGoal.trim() === sideAsked) return;
    setPastTurns((p) => [...p, { goal: sideAsked, summary: agentSummary, idea: sideIdea ?? undefined }].slice(-20));
  };
  const runSiteAgent = async (override?: string, opts?: { plan?: string; files?: string }) => {
    let goal = (override ?? siteAgentGoal).trim();
    const forcePlan = /^(계획|plan)\s*[:：]/i.test(goal);   // "계획: …"으로 시작하면 복잡도 판정 없이 계획부터
    if (forcePlan) goal = goal.replace(/^(계획|plan)\s*[:：]\s*/i, '');
    if (!goal) return;
    if (agentRunning) {
      const res = await window.emergent.web.steerAgent(goal);
      if (!res?.ok) { showToast('실행 준비 중입니다. 지시를 다시 보내 주세요.'); return; }
      if (res.mode !== 'answered') {
        setSteerSent((p) => [...p, goal]);
      }
      setSiteAgentGoal('');
      return;
    }
    if (attachBusy) return;
    if (sideMode === 'search' && researchTabs.length && (activeTab?.incognito || researchTabs.some(r => !tabs.some(t => t.id === r.id && t.url === r.url)))) {
      setResearchTabs([]);
      showToast('탭이 변경되었습니다. 자료를 다시 선택하세요.');
      return;
    }
    const codex = sideMode !== 'ask' && useCodex;
    const video = sideMode !== 'ask' && !workFiles.length && videoSummary(goal, activeTab?.url || '');
    if(codex && !codexReady){showToast('ChatGPT 연결 상태와 남은 한도를 확인하세요.');return;}
    const runId = ++siteRun.current;
    archiveTurn();
    setPlanDraft(null);
    // work 모드 첨부(글자로 바꾼 것). 에이전트가 단계마다 목표를 다시 읽으니 전체 12,000자까지만 붙인다
    const filesBlock =
      opts?.files ??
      (sideMode === 'work' ? workFiles.filter((f) => f.text).map((f) => `[첨부 파일: ${f.name}]\n${f.text.length <= 6000 ? f.text : f.text.slice(0, 3600) + '\n[중간 생략]\n' + f.text.slice(-2350)}`).join('\n\n').slice(0, 12000) : '');
    const fileNames = opts?.files === undefined && sideMode === 'work' ? workFiles.map((f) => f.name).join(', ') : '';
    const goalForPlan = filesBlock ? `${goal}\n\n[첨부 파일 내용 일부]\n${filesBlock.slice(0, 3000)}` : goal;
    // "스완 앱 연결해줘"는 에이전트를 돌리지 않고 QR 창을 띄워 바로 연결한다
    // 아이폰 연결 = 스완 앱 연결. 블루투스·에어드롭·USB로 연결하라는 말이면 제외
    if (
      sideMode !== 'search' && /(kant|칸트|swann\s*(?:앱|app)|스완\s*앱|아이폰|iphone|폰)/i.test(goal) &&
      /(연결|붙여|페어링|\blink\b)/i.test(goal) &&
      !/(보내|전송|전달|공유|send|share|블루투스|bluetooth|에어드롭|airdrop|usb|케이블|미러링)/i.test(goal)
    ) {
      setSideAsked(goal);
      setSiteAgentGoal('');
      setAgentSteps([]);
      setSideIdea(null);
      setSideSuggest([]);
      setAgentSummary('QR 창을 띄웠어요. 아이폰 기본 카메라로 찍고 스완에서 "연결"을 눌러 주세요.');
      const ok = await window.emergent.kant.link();
      setAgentSummary(ok ? '스완 앱과 연결했어요. 이제 아이폰 스완이 맡긴 조사·웹 작업을 이 브라우저에서 실행해요.' : '연결하지 않고 QR 창이 닫혔어요. 다시 시키면 새 QR을 띄워요.');
      return;
    }
    // 내 클론(KANT 두뇌·말투): 초안 → "고친 거: …"는 폰의 말투 학습으로, "기억해: …"는 폰의 두뇌로 간다(iCloud Drive)
    const fixed = goal.match(/^(?:고친\s*(?:거|글|본)?|수정본|최종본?|이렇게\s*보냈(?:어)?)\s*[:：]\s*([\s\S]+)/);
    const memo = goal.match(/^(?:기억해(?:\s*둬)?|내\s*클론에\s*(?:넣어|기억해))\s*[:：]\s*([\s\S]+)/);
    const draftAsk = /(내\s*말투|초안|답장|문자|카톡)/.test(goal) && /(써|쓰|작성|만들|적어)/.test(goal);
    if (sideMode !== 'search' && !codex && ((fixed && lastDraftRef.current) || memo || draftAsk)) {
      setSideAsked(goal);
      setSiteAgentGoal('');
      setAgentSteps([]);
      setSideIdea(null);
      setSideSuggest([]);
      if (fixed && lastDraftRef.current) {
        const ok = await window.emergent.persona.learnEdit(lastDraftRef.current.text, fixed[1].trim(), lastDraftRef.current.audience);
        lastDraftRef.current = null;
        setAgentSummary(ok ? '고친 글을 내 말투로 배워 두라고 스완에 보냈어요. 폰에서 스완을 열면 반영되고, 이 브라우저 초안에는 지금부터 써요.' : '고친 글을 스완으로 보내지 못했어요.');
        return;
      }
      if (memo) {
        const ok = await window.emergent.persona.remember(memo[1].trim());
        setAgentSummary(ok ? '스완 클론에 넣으라고 보냈어요. 폰에서 스완을 열면 두뇌에 정리돼요.' : '스완으로 보내지 못했어요.');
        return;
      }
      setAgentRunning(true);
      setAgentSummary('');
      setSideStatus('내 말투로 쓰는 중');
      const to = goal.match(/([가-힣A-Za-z0-9]{1,10}?)\s*(?:한테|에게|께)(?=[\s,.]|$)/)?.[1] ?? '';
      const r = await window.emergent.persona.draft(goal, to);
      setAgentRunning(false);
      setSideStatus('');
      if (!r.ok) {
        setSiteAgentGoal(goal);
        if (/AI 연결|API 키/.test(r.error)) setSiteAgentNeedsKey(true);
        setAgentSummary(r.error);
        return;
      }
      lastDraftRef.current = { text: r.text, audience: r.audience };
      siteTurnsRef.current.push({ goal, summary: r.text, url: '' });
      setAgentSummary(
        r.text +
          '\n\n— 고쳐서 보냈다면 "고친 거: (보낸 글)"이라고 알려 주세요. 내 말투로 배워 둬요.' +
          (r.thin ? '\n(내 말투 표본이 아직 적어요. 카톡 대화나 평소 쓴 글을 더 넣으면 더 닮아져요.)' : '')
      );
      return;
    }
    if (sideMode === 'work' && opts?.files === undefined) setWorkFiles([]);
    setSteerSent([]);
    setSideSuggest([]);
    setAgentRunning(true);
    setAgentSteps([]);
    setAgentSummary('');
    setSiteAgentNeedsKey(false);
    setSideIdea(null);
    // 누르는 즉시 보낸 글을 대화창에 올리고 입력칸을 비운다(실패하면 되돌려 다시 보낼 수 있게)
    setSideAsked(fileNames ? `${goal}\n📎 ${fileNames}` : goal);
    setSiteAgentGoal('');
    setSideStatus(sideMode === 'search' ? '검색하는 중' : sideMode === 'ask' ? '' : '요청을 파악하는 중');
    const assessment = sideMode !== 'work' || (video && !forcePlan) ? null : codex ? (opts?.plan === undefined ? {ok:true as const,complex:true,evolve:false,reason:'Codex 계획을 검토한 뒤 실행하세요.'} : null) : opts?.plan === undefined
      ? await window.emergent.plan.assess(autoPlan && !forcePlan ? goalForPlan : goal,
          autoPlan && !forcePlan ? buildHistory() : '')
      : null;
    if (siteRun.current !== runId) return;
    if (assessment && !assessment.ok) {
      setAgentRunning(false);
      setSideStatus('');
      setSiteAgentGoal(forcePlan ? '계획: ' + goal : goal);
      if (opts?.files === undefined) setWorkFiles(workFiles);
      setSiteAgentNeedsKey(llmConfig.provider === 'demo' || !llmConfig.hasApiKey);
      setAgentSummary(assessment.error === 'DEMO_MODE' ? '작업을 시작하려면 에이전트를 연결해 주세요.' : assessment.error);
      return;
    }
    const kind = sideMode === 'search' ? 'search' : sideMode === 'ask' ? 'idea' :
      assessment?.evolve ? 'evolve' : 'task';
    setSideStatus(kind === 'idea' || kind === 'evolve' ? '' : '에이전트가 작업하는 중');
    if (kind === 'evolve') {
      setAgentRunning(false);
      const msg = 'UI 진화 창에서 이어서 진행합니다. 원하는 변경 내용을 확인하고 적용해 주세요.';
      setAgentSummary(msg);
      siteTurnsRef.current.push({ goal, summary: msg, url: activeTab?.url || '' });
      openEvolution(undefined, goal, undefined, 'evolve');
      return;
    }
    if (kind === 'idea') {
      setSideIdeaBusy(true);
      const hist = buildHistory();
      const r = await window.emergent.ask.run(goal, hist);
      if (siteRun.current !== runId) return;
      setSideIdeaBusy(false);
      setAgentRunning(false);
      if (r.ok) {
        setSideIdea(r.result);
        siteTurnsRef.current.push({ goal, summary: r.result.best.body, url: '' });
      } else {
        setSiteAgentGoal(goal);
        if (/AI 연결|API 키/.test(r.error)) setSiteAgentNeedsKey(true);
        setAgentSummary(r.error);
      }
      return;
    }
    // Reuse the routing decision so Work starts after one model round trip.
    if (kind === 'task' && assessment) {
      const reason = forcePlan ? '직접 계획을 요청하셨어요'
        : autoPlan && assessment.complex ? assessment.reason || '여러 단계가 필요한 작업입니다.' : '';
      if (reason) {
        setAgentRunning(false);
        setSideStatus('');
        const hist = buildHistory();
        setPlanDraft({ codex, files: filesBlock, goal, reason, consensus: null, emergent: null, emergentBusy: !codex, error: '', picked: 'consensus', text: '' });
        void (codex ? window.emergent.codex.plan(goalForPlan,hist,{model:codexModel}) : window.emergent.plan.consensus(goalForPlan, hist)).then((r) => {
          setPlanDraft((d) => (siteRun.current === runId && d && d.goal === goal ? (r.ok ? { ...d, consensus: r.plan, text: d.text || r.plan.steps.join('\n') } : { ...d, error: r.error }) : d));
        });
        if (!codex) void window.emergent.plan.emergent(goalForPlan, hist).then((r) => {
          setPlanDraft((d) => (siteRun.current === runId && d && d.goal === goal ? { ...d, emergentBusy: false, emergent: r.ok ? r.plan : null, error: r.ok ? d.error : d.error || r.error } : d));
        });
        return;
      }
      setSideStatus('에이전트가 작업하는 중');
    }
    // 자동: 지금 보는 페이지를 가리키는 말이 있으면 이 페이지에서, 아니면 화면을 건드리지 않게 뒤에서
    const selected = kind === 'search' && researchTabs.length ? researchTabs : undefined;
    const here = !selected && (runWhere === 'here' ||
      (runWhere === 'auto' && !video && /(이\s*페이지|이\s*화면|여기|지금\s*(보는|화면|페이지)|현재\s*(페이지|화면)|이\s*(글|사이트|탭)|this page|current page|here)/i.test(goal)));
    setBgResultUrl('');
    setSideStatus(selected ? '선택한 탭 읽는 중' : here ? '이 페이지에서 작업하는 중' : '뒤에서 작업하는 중 · 화면은 그대로');
    const goalWithFiles = filesBlock ? `${goal}\n\n[사용자가 첨부한 파일 내용 — 글자로 바꾼 것]\n${filesBlock}` : goal;
    const task =
      kind === 'search'
        ? `[검색 모드] ${longTask ? '심층 조사. 질문을 나누고 독립적인 원문 3곳 이상을 찾아 날짜와 조건을 교차 검증하세요. 충돌과 미확인 사항을 구분하세요.' : '질문과 관련된 공식 원문을 우선 확인하세요.'} 필요하면 직접 웹을 검색하고 각 페이지를 떠나기 전 핵심 문장을 quote에 기록하세요. 주장별로 근거 링크와 기준일을 표시하세요. 결제·제출·삭제 등 변경 금지.\n요청: ${goal}`
        : opts?.plan
          ? `${goalWithFiles}\n\n[사용자가 확정한 작업 계획: 이 순서와 방식을 따르되, 막히면 조정하고 바꾼 이유를 요약에 남기세요]\n${opts.plan}`
          : goalWithFiles;
    const steps = longTask ? 40 : kind === 'search' ? 15 : opts?.plan ? 22 : 15;
    setLongTask(false);
    const history = buildHistory();
    let res;
    activeAgentSourceRef.current = 'site';
    try {
      if (here) {
        res = await window.emergent.web.runAgent(task, steps, history || undefined,codex?{model:codexModel}:undefined);
      } else {
        res = await window.emergent.web.runAgentBackground(task, steps, history || undefined,codex?{model:codexModel}:undefined, selected);
        if (selected && res.ok && runId === siteRun.current) setResearchTabs([]);
        if (runId === siteRun.current && res.finalUrl && /^https?:/i.test(res.finalUrl)) setBgResultUrl(res.finalUrl);
      }
    } finally {
      if (runId === siteRun.current && activeAgentSourceRef.current === 'site') activeAgentSourceRef.current = null;
    }
    if (siteRun.current !== runId) return;
    setAgentRunning(false);
    setSideStatus('');
    if (!res.ok) setSiteAgentGoal(goal);
    if (res.needsApiKey) setSiteAgentNeedsKey(true);
    setAgentSummary(res.ok ? res.summary : res.error || res.summary || '에이전트 실행이 중단되었습니다.');
    if (res.ok && res.summary) {
      siteTurnsRef.current.push({ goal, summary: res.summary, url: ('finalUrl' in res ? String(res.finalUrl || '') : '') });
      setSideSuggest(res.suggestions ?? []);
    }
  };

  const stopSiteRun = () => {
    ++siteRun.current;
    if (activeAgentSourceRef.current === 'site') {
      activeAgentSourceRef.current = null;
      if (activePanelJob) void window.emergent.web.cancelBackgroundAgent(activePanelJob.id);
      else void window.emergent.web.stopAgent();
    }
    setAgentRunning(false);
    setSideIdeaBusy(false);
    setSideStatus('');
    setAgentSummary('작업을 중지했습니다.');
  };

  const newSideChat = () => {
    stopSiteRun();
    setSelectedSessionId(null);
    setSessionsViewOpen(false);
    setSessionReplyText('');
    setPlanDraft(null);
    siteTurnsRef.current = [];
    setPastTurns([]);
    setSteerSent([]);
    setAgentSteps([]);
    setAgentSummary('');
    setSideIdea(null);
    setSideSuggest([]);
    setSideAsked('');
    setSideStatus('');
    setBgResultUrl('');
    setSiteAgentGoal('');
    setSiteAgentNeedsKey(false);
  };

  // Opens the Ask agents window with the API key form forced visible (also when provider is 'demo').
  const openKeyConnect = () => {
    openEvolution(undefined, '', undefined, 'agent');
    setShowKeyConnect(true);
  };

  const handleQuickConnectKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (quickProvider !== 'ollama' && quickProvider !== 'antigravity' && !quickApiKey.trim()) return;
    try { await window.emergent.ai.saveConfig({
      provider: quickProvider,
      model: quickModel || 'auto',
      apiKey: quickApiKey.trim() || undefined,
      ollamaUrl: quickProvider === 'ollama' ? quickOllamaUrl : undefined,
      stepModel: quickStepModel ?? undefined,
    });
    }catch{showToast('키와 연결 상태를 확인해 주세요. 설정은 저장되지 않았습니다.');return;}
    setQuickApiKey('');
    setShowKeyConnect(false);
    await refreshConfig();
    showToast(
      `${QUICK_PROVIDER_LABELS[quickProvider]} (${quickModel === 'auto' ? '최신 모델 자동' : quickModel}) 연결 완료!`
    );
    if (vibeModal.mode === 'evolve' && vibeModal.prompt.trim()) {
      runEvolution();
    } else if (vibeModal.mode === 'agent' && vibeModal.prompt.trim()) {
      runWebAgent();
    }
  };

  const handlePermissionDecision = async (decision: PermissionDecision) => {
    if (!permissionReq) return;
    const id = permissionReq.id;
    setPermissionReq(null);
    await window.emergent.permissions.respond(id, decision);
  };

  const handleSlotPick = (slot: SlotName, e?: React.MouseEvent) => {
    if (!inspectMode) return;
    e?.preventDefault();
    e?.stopPropagation();
    openEvolution(undefined, '', slot);
  };

  const handleAddressSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (askMode) {
      const q = addressInput.trim();
      if (!q || askBusy) return;
      setAskHidden(false);
      setAskBusy(true);
      setAskResult(null);
      setAskError('');
      setAskProgress({ stage: 'probe', message: '요청을 살펴보고 있어요' });
      window.emergent.ask.run(q).then((res) => {
        if (res.ok) setAskResult(res.result);
        else setAskError(res.error);
      }).catch(() => setAskError('요청을 처리하지 못했어요. 다시 시도해 주세요.')).finally(() => {
        setAskBusy(false);
        setAskProgress(null);
      });
      return;
    }
    if (!activeTab) return;
    window.emergent.tabs.navigate(activeTab.id, addressInput);
  };

  // Automatic Runtime Self-Heal Loop: repairs sandboxed Gene runtime errors automatically when BYOK LLM is active
  const handleAutoHealGene = useCallback(
    async (geneId: string, errorMessage: string) => {
      if (llmConfig.provider === 'demo' || !llmConfig.hasApiKey) return;
      const target = genes.find((g) => g.manifest.id === geneId);
      if (!target) return;
      const key = `${geneId}@${target.manifest.updatedAt}`;
      if (autoHealedVersionsRef.current.has(key)) return;
      autoHealedVersionsRef.current.add(key);

      showToast(`Auto Self-Heal: repairing "${target.manifest.name}"...`);
      autoHealingCountRef.current += 1;
      try {
        const res = await window.emergent.genes.evolve({
          existingGeneId: geneId,
          prompt: `Fix this runtime error cleanly without changing features: ${errorMessage}`,
          activeTabUrl: activeTab?.url,
        });
        if (res.ok) {
          showToast(`Auto Self-Heal succeeded for "${target.manifest.name}"!`, { showRollback: true });
        }
      } finally {
        autoHealingCountRef.current = Math.max(0, autoHealingCountRef.current - 1);
      }
    },
    [llmConfig, genes, activeTab?.url, showToast]
  );

  const hostCtx = useMemo(
    () => ({
      tabs,
      activeTabId,
      themeVersion: shellOverride?.updatedAt || 'default',
      showToast: (msg: string) => showToast(msg),
      openEvolution: (existingGeneId?: string, prefillPrompt?: string) =>
        openEvolution(existingGeneId, prefillPrompt || ''),
      onAutoHealGene: handleAutoHealGene,
      onDisableGene: handleDisableGene,
      onRollback: () => handleRollback(),
      onRailWidthChange: (slot: 'left-rail' | 'right-rail', width: number | null) => {
        if (slot === 'left-rail') {
          setLeftRailWidth(width);
          if (width === 0) {
            setLeftRailHidden(true);
            try { localStorage.setItem('emergent:leftRailHidden', '1'); } catch {}
          } else {
            setLeftRailHidden(false);
            try { localStorage.setItem('emergent:leftRailHidden', '0'); } catch {}
          }
        } else {
          setRightRailWidth(width);
        }
      },
    }),
    [tabs, activeTabId, shellOverride?.updatedAt, showToast, openEvolution, handleAutoHealGene, handleDisableGene, handleRollback]
  );

  const isInternalStudio = activeTab?.url === 'emergent://studio';
  const isInternalNewTab = activeTab?.url === 'emergent://newtab';
  const isLiveWebPage = Boolean(activeTab && !activeTab.url.startsWith('emergent://'));

  const leftGenes = genesForSlot('left-rail').filter(g => !replacesTabs(g) ||
    (layout.mode==='vertical' && layout.custom && g===leftReplacement));
  const rightGenes = genesForSlot('right-rail');
  const bottomGenes = genesForSlot('bottom-bar');
  const topGenes = genesForSlot('top-bar');
  const tabStripGenes = genesForSlot('tab-strip').filter(g=>!replacesTabs(g));
  const overlayGenes = genesForSlot('overlay');
  const newTabGenes = genesForSlot('new-tab');
  const activeWebGenesCount = activeGenes.filter((g) => Boolean(g.manifest.web)).length;
  const hasLeftTabGene = leftGenes.some((g) => g.manifest.slots.hide?.includes('tab-strip'));
  const showBuiltinVerticalTabs = layout.mode === 'vertical' && !hasLeftTabGene;
  const showTopTabs = layout.mode === 'top';
  const [focusView, setFocusView] = useState(false);
  const selectTab = useCallback((event: React.MouseEvent, id: string) => {
    if (layout.mode === 'vertical') event.stopPropagation();
    else if (inspectMode) return; // Bubble to the tab-strip picker.
    setHomePanel(null);
    window.emergent.tabs.activate(id);
  }, [layout.mode, inspectMode]);
  const tabRows = useMemo(() => layout.rows((tab: TabInfo) => (
    <BrowserTab key={tab.id} id={tab.id} label={tab.title || tab.url}
      vertical={layout.mode === 'vertical'} active={tab.id === activeTabId} split={tab.id === splitTabId}
      incognito={tab.incognito} loading={tab.loading} pinned={tab.pinned} audible={tab.audible}
      muted={tab.muted} locale={locale} drag={draggingTabId} onSelect={selectTab} onMenu={openTabContextMenu} />
  )), [layout.rows, layout.mode, activeTabId, splitTabId, locale, draggingTabId, selectTab, openTabContextMenu]);
  useEffect(() => setFocusView(false), [activeTabId, layout.mode, layout.preview]);
  const showLeftRail = leftGenes.length > 0 || showBuiltinVerticalTabs;
  const isLeftRailHidden = showLeftRail && !layout.preview && (focusView || leftRailHidden || leftRailWidth === 0);
  const effectiveLeftRailWidth = leftGenes.length > 0 && leftRailWidth && leftRailWidth > 0 ? leftRailWidth : null;
  const isLeftRailCollapsed =
    effectiveLeftRailWidth !== null && effectiveLeftRailWidth > 0 && effectiveLeftRailWidth < 120;
  const isRightRailZero = rightRailWidth === 0;
  const isRightRailCollapsed =
    rightRailWidth !== null && rightRailWidth > 0 && rightRailWidth < 120;

  const isBottomNav = shellOverride?.layoutMode === 'bottom-nav';
  useEffect(() => window.emergent.ask.onAction(action => {
    setAskHidden(true);
    if (action === 'connect') openKeyConnect();
  }), [openKeyConnect]);

  const showAsk = askMode && !askHidden && (askBusy || !!askResult || !!askError) &&
    !welcome && !inspectMode && !vibeModal.open && !permissionReq && !macSetupOpen &&
    !commandPaletteOpen && !tabContextMenu && !homePanel;
  useEffect(() => {
    const bar = urlInputRef.current?.closest('.top-bar');
    if (!showAsk || !bar) {
      window.emergent.ask.island(null);
      return;
    }
    const render = () => {
      const rect = bar.getBoundingClientRect();
      window.emergent.ask.island({
        bottom: isBottomNav,
        offset: Math.round(isBottomNav ? window.innerHeight - rect.top : rect.bottom),
        message: askBusy ? (askProgress?.message || '분석 중') : 'Swann Engine' + (askResult ? ' · ' + askResult.seconds + '초' : ''),
        body: askResult?.best.body ?? '',
        error: askError,
        reasons: (askResult?.consensus ?? (askBusy ? askProgress?.consensus : undefined) ?? []).map(c => c.text),
        premises: askResult?.premises ?? [],
      });
    };
    const observer = new ResizeObserver(render);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [showAsk, askBusy, askProgress, askResult, askError, isBottomNav]);
  const activeZoomLevel = activeTab ? (zoomOverrides[activeTab.id] ?? activeTab.zoomLevel ?? 0) : 0;
  const slotLabels = useMemo(() => getSlotLabels(locale), [locale]);
  const openWork = (job?: BackgroundAgentJob) => {
    setHomePanel(null);
    setSiteAgentOpen(true);
    if (job) {
      if (selectedSessionId !== job.id) setSessionReplyText('');
      setSelectedSessionId(job.id);
      setSessionsViewOpen(false);
    } else {
      setSessionsViewOpen(bgJobs.length > 0);
      if (!bgJobs.length && !agentRunning && !sideAsked && !siteAgentGoal) setSideMode('work');
    }
  };
  const makePage = () => { setHomePanel(null); openMaker(); };
  const requestChange = () => { setHomePanel(null); openEvolution(undefined, '', undefined, 'evolve'); };
  const organize = () => { setHomePanel(null); layout.start(); };
  const tabSettings = () => {
    setHomePanel(null);
    setMoreMenuOpen(false);
    if (!layout.preview) layout.previewPosition();
  };
  const openWelcome=()=>{setHomePanel(null);setMoreMenuOpen(false);setWelcome(true);};
  const taskButton = (
    <button className="sw-task" aria-expanded={siteAgentOpen} title={t(locale, 'siteChat')}
      onClick={e=>{e.stopPropagation();setSiteAgentOpen(open=>!open);}}>
      <span className="swanMark" aria-hidden="true"/>
      {locale === 'ko' ? '작업' : 'Tasks'}{bgJobs.length > 0 && !activeTab?.incognito && <span>{bgJobs.length}</span>}
    </button>
  );
  const hasActiveSecondaryTool =
    computerMode || domPicking || inspectMode || Boolean(splitTabId) || vaultOpen;

  return (
    <div
      className={`app-shell wall ${dark ? 'night' : ''} ${inspectMode ? 'inspect-mode' : ''}`}
      data-shell-layout={shellOverride?.layoutMode || 'default'}
    >
      {welcome && <FirstRun locale={locale} dark={dark} mode={tabBarMode}
        custom={layout.preview} config={llmConfig} setConfig={setLlmConfig}
        providers={QUICK_PROVIDER_LABELS} setBookmarks={setBookmarks}
        onFinish={async(action,changes)=>{
          if(changes){
            if(changes.mode!==tabBarMode && !layout.preview) await changeTabBarMode(changes.mode);
            if(changes.dark!==dark) toggleTheme();
            if(changes.locale!==locale) toggleLocale();
          }
          localStorage.setItem(welcomeKey,'1');
          setWelcome(false);
          if(action==='tabs')organize();
          if(action==='work')openWork();
          if(action==='make')makePage();
          if(action==='evolve')requestChange();

        }}/>}
      {/* Phase 3: Tier 2 Core Shell Live CSS Override (Git Time Machine tracked!) */}
      {shellOverride?.customCss && (
        <style id="emergent-tier2-shell">{shellOverride.customCss}</style>
      )}
      {/* Tab strip with user layout and extension slots */}
      {showTopTabs && (
        <div
          className="tab-strip inspect-target"
          style={focusView && !layout.preview ? {display:"none"} : undefined}
          data-slot="tab-strip"
          onClick={(e) => handleSlotPick('tab-strip', e)}
        >
          <div
            className="tab-strip-items"
            onDoubleClick={(e) => {
              if (e.target === e.currentTarget) {
                window.emergent.tabs.create('emergent://newtab');
              }
            }}
          >
            {layout.custom && topReplacement ? (
              <div className="sw-tab-replacement">
                <GeneHost key={topReplacement.manifest.id} gene={topReplacement} ctx={hostCtx} />
              </div>
            ) : tabRows}
          </div>
          <button className="icon-btn sw-new-tab" title={t(locale, 'newTab')}
            aria-label={t(locale, 'newTab')} onClick={() => window.emergent.tabs.create('emergent://newtab')}>
            <IconSvg size={18}><path d="M12 5v14M5 12h14" /></IconSvg>
          </button>
          {taskButton}
          {tabStripGenes.map((g) => (
            <div key={g.manifest.id} className="sw-tab-extra"><GeneHost gene={g} ctx={hostCtx} /></div>
          ))}
        </div>
      )}

      {/* Navigation and commands */}
      <header
        className={`top-bar inspect-target ${!isBottomNav ? 'with-mac-inset' : ''}`}
        data-slot="top-bar"
        onClick={(e) => handleSlotPick('top-bar', e)}
      >
        <div className="toolbar-capsule">
          <button
            className="capsule-icon-btn"
            {...navButtonProps('back', Boolean(activeTab?.canGoBack))}
            title={t(locale, 'back')}
            aria-label={t(locale, 'back')}
          >
            <IconSvg size={18}>
              <path d="M15 5l-7 7 7 7" />
            </IconSvg>
          </button>
          <button
            className="capsule-icon-btn"
            {...navButtonProps('forward', Boolean(activeTab?.canGoForward))}
            title={t(locale, 'forward')}
            aria-label={t(locale, 'forward')}
          >
            <IconSvg size={18}>
              <path d="M9 5l7 7-7 7" />
            </IconSvg>
          </button>
          <button
            className="capsule-icon-btn"
            onClick={(e) => {
              if (!activeTab) return;
              if (activeTab.loading) {
                void window.emergent.tabs.stop(activeTab.id);
              } else {
                void window.emergent.tabs.reload(activeTab.id, e.shiftKey);
              }
            }}
            title={activeTab?.loading ? t(locale, 'stop') : t(locale, 'reload')}
            aria-label={activeTab?.loading ? t(locale, 'stop') : t(locale, 'reload')}
          >
            {activeTab?.loading ? (
              <IconSvg size={13.5}>
                <path d="M18 6L6 18M6 6l12 12" />
              </IconSvg>
            ) : (
              <IconSvg size={17}>
                <path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6" />
              </IconSvg>
            )}
          </button>
          {showLeftRail && (
            <button
              className={`capsule-icon-btn ${!isLeftRailHidden ? 'active' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                toggleLeftRailHidden();
              }}
              title={isLeftRailHidden ? t(locale, 'showSidebar') : t(locale, 'hideSidebar')}
              aria-label={isLeftRailHidden ? t(locale, 'showSidebar') : t(locale, 'hideSidebar')}
            >
              <IconSvg size={14}>
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <path d="M9 4v16" />
              </IconSvg>
            </button>
          )}
        </div>

        <form className="url-form" onSubmit={handleAddressSubmit}>
          <div className={`url-capsule ${askMode ? 'ask-on' : ''}`}>
            <span className="mode-switch" role="tablist" aria-label="검색 모드">
              <button
                type="button"
                role="tab"
                aria-selected={!askMode}
                className={!askMode ? 'on' : ''}
                onClick={() => {
                  setAskMode(false);
                  if (!addressInput.trim() && activeTab) {
                    setAddressInput(activeTab.url === 'emergent://newtab' ? '' : activeTab.url);
                  }
                }}
              >
                {t(locale, 'modeExplore')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={askMode}
                className={askMode ? 'on' : ''}
                title="Swann Engine · 최적의 워크플로우와 해법 탐색"
                onClick={() => {
                  setAskMode(true);
                  setAskHidden(false);
                  if (activeTab && addressInput === activeTab.url) {
                    setAddressInput('');
                  }
                  urlInputRef.current?.focus();
                }}
              >
                {t(locale, 'modeAsk')}
              </button>
            </span>
            <span
              className="url-leading-icon"
              title={
                activeTab?.incognito
                  ? t(locale, 'incognito')
                  : activeTab?.url.startsWith('emergent://')
                    ? t(locale, 'secInternal')
                    : activeTab?.url.startsWith('https://')
                      ? t(locale, 'secHttps')
                      : activeTab?.url.startsWith('http://')
                        ? t(locale, 'secHttp')
                        : undefined
              }
              style={{
                color: activeTab?.url.startsWith('https://')
                  ? 'var(--accent)'
                  : activeTab?.url.startsWith('http://')
                    ? 'var(--warning)'
                    : 'var(--muted)',
              }}
            >
              {activeTab?.url.startsWith('emergent://') ? (
                <IconSvg size={15}><circle cx="10" cy="10" r="6.5"/><path d="M15 15l6 6"/></IconSvg>
              ) : activeTab?.url.startsWith('http://') ? (
                <IconSvg size={13}>
                  <path d="M12 3L2 20h20L12 3z" />
                  <path d="M12 10v4M12 17h.01" />
                </IconSvg>
              ) : (
                <IconSvg size={13}>
                  <rect x="4" y="11" width="16" height="10" rx="2.5" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </IconSvg>
              )}
            </span>
            {activeTab?.incognito && (
              <span className="incognito-tag">{t(locale, 'incognito')}</span>
            )}
            {activeTab?.url.startsWith('http://') && (
              <span className="url-security-warn">{t(locale, 'secNotSecureBadge')}</span>
            )}
            <input
              ref={urlInputRef}
              className="url-capsule-input"
              aria-label={t(locale, askMode ? 'askPlaceholder' : 'urlPlaceholder')}
              value={addressInput}
              onFocus={() => setUrlFocused(true)}
              onBlur={() => setTimeout(() => setUrlFocused(false), 160)}
              onChange={(e) => setAddressInput(e.target.value)}
              onKeyDown={(e) => {
                if (!urlFocused || askMode || historySuggestions.length === 0) {
                  if (e.key === 'Escape') {
                    setHistorySuggestions([]);
                    setUrlFocused(false);
                    urlInputRef.current?.blur();
                  }
                  return;
                }
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setOmniboxActiveIdx((prev) => (prev + 1) % historySuggestions.length);
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setOmniboxActiveIdx((prev) => (prev <= 0 ? historySuggestions.length - 1 : prev - 1));
                } else if (e.key === 'Enter' && omniboxActiveIdx >= 0 && historySuggestions[omniboxActiveIdx]) {
                  e.preventDefault();
                  const chosen = historySuggestions[omniboxActiveIdx];
                  setUrlFocused(false);
                  setOmniboxActiveIdx(-1);
                  if (activeTab) window.emergent.tabs.navigate(activeTab.id, chosen.url);
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setHistorySuggestions([]);
                  setUrlFocused(false);
                  setOmniboxActiveIdx(-1);
                  urlInputRef.current?.blur();
                }
              }}
              placeholder={askMode ? t(locale,'askPlaceholder') : (locale==='ko'?'검색 또는 웹 주소 입력':'Search or enter web address')}
            />
            {isLiveWebPage && Math.abs(activeZoomLevel) > 0.01 && (
              <span className="url-zoom-group">
                <button
                  type="button"
                  className="url-zoom-btn"
                  title={t(locale, 'zoomOut')}
                  aria-label={t(locale, 'zoomOut')}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleZoom('out');
                  }}
                >
                  −
                </button>
                <button
                  type="button"
                  className="url-zoom-btn"
                  title={t(locale, 'zoomReset')}
                  aria-label={t(locale, 'zoomReset')}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleZoom('reset');
                  }}
                >
                  {Math.round(Math.pow(1.2, activeZoomLevel) * 100)}%
                </button>
                <button
                  type="button"
                  className="url-zoom-btn"
                  title={t(locale, 'zoomIn')}
                  aria-label={t(locale, 'zoomIn')}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleZoom('in');
                  }}
                >
                  +
                </button>
              </span>
            )}
            {activeWebGenesCount > 0 && (
              <span className="badge accent" title="Active Web Genes">
                Web {activeWebGenesCount}
              </span>
            )}
            {safeMode && <span className="badge danger">Safe</span>}
            <button type="button" className="capsule-icon-btn" style={{width:24,height:25}}
              title={isLiveWebPage ? (locale==='ko'?'북마크 전환':'Toggle bookmark') : (locale==='ko'?'보관함':'Bookmarks')}
              aria-label={isLiveWebPage ? 'Bookmark' : (locale==='ko'?'보관함':'Bookmarks')}
              onClick={async (e) => {
                e.stopPropagation();
                if (!isLiveWebPage || !activeTab) {
                  setHomePanel(p=>p==='bookmarks'?null:'bookmarks');
                  return;
                }
                const res = await window.emergent.bookmarks.toggle(activeTab.url,activeTab.title);
                setBookmarks(res.bookmarks);
                showToast(res.bookmarked ? `Bookmarked: ${activeTab.title}` : 'Bookmark removed');
              }}>
              <IconSvg size={16}><path d="M6 4h12v17l-6-4-6 4Z" fill={isLiveWebPage && bookmarks.some(b=>b.url===activeTab?.url) ? 'currentColor':'none'} /></IconSvg>
            </button>
          </div>
        </form>

        {topGenes.map((g) => (
          <GeneHost key={g.manifest.id} gene={g} ctx={hostCtx} />
        ))}

        {!showTopTabs && taskButton}
        {/* Compact Primary Utility Capsule (keeps .url-form generous at 960px) */}
        <div className="toolbar-capsule">
          <button className="capsule-icon-btn" aria-label={locale==='ko'?'새 탭 화면':'New tab page'}
            title={locale==='ko'?'새 탭 화면':'New tab page'} onClick={()=>{
              setHomePanel(null);
              const home = tabs.find(tab=>tab.url==='emergent://newtab' && !!tab.incognito===!!activeTab?.incognito);
              if (home) void window.emergent.tabs.activate(home.id);
              else void window.emergent.tabs.create('emergent://newtab',{incognito:activeTab?.incognito});
            }}>
            <IconSvg size={18}><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 17h6m-3-3v6"/></IconSvg>
          </button>
          <button className="capsule-icon-btn" aria-label={locale==='ko'?'탭 모아보기':'Tab Index'}
            title={locale==='ko'?'탭 모아보기':'Tab Index'} onClick={()=>setHomePanel(p=>p==='all'?null:'all')}>
            <IconSvg size={18}><path d="M12 3 2 8l10 5 10-5-10-5ZM2 12l10 5 10-5M2 16l10 5 10-5"/></IconSvg>
          </button>
          <button className="capsule-icon-btn sw-focus" aria-label={locale==='ko'?'집중 보기':'Focus view'}
            aria-pressed={focusView} disabled={layout.preview}
            title={focusView ? (locale==='ko'?'탭 다시 표시':'Show tabs') : (locale==='ko'?'집중 보기':'Focus view')}
            onClick={()=>{if(!focusView)setSiteAgentOpen(false);setFocusView(!focusView);}}>
            <IconSvg size={18}><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5M9 12h6"/></IconSvg>
          </button>
          {downloads.length > 0 && (
            <button
              className={`capsule-action-btn ${downloadsOpen ? 'active' : ''}`}
              style={{ padding: '0 8px', fontSize: 11, fontVariantNumeric: 'tabular-nums' }}
              onClick={(e) => {
                e.stopPropagation();
                setDownloadsOpen((v) => !v);
              }}
              title={t(locale, 'downloads')}
            >
              {t(locale, 'downloads')} {downloads.length}
            </button>
          )}

          <SwannMenu locale={locale} native={isLiveWebPage && !homePanel} active={moreMenuOpen || hasActiveSecondaryTool} items={[
            {ko:'새 탭',en:'New Tab',run:()=>void window.emergent.tabs.create('emergent://newtab'),hint:'+'},
            {ko:'탭 모아보기',en:'Tab Index',run:()=>setHomePanel('all'),hint:tabs.filter(x=>!!x.incognito===!!activeTab?.incognito && !(x.id===activeTabId && isInternalNewTab)).length},
            {ko:'탭 배치와 정리',en:'Tab Layout',run:tabSettings,hint:t(locale,layout.mode==='top'?'topTabs':'verticalTabs')},
            ...(layout.undo ? [{ko:'탭 정리 되돌리기',en:'Undo Layout',run:layout.undo}] : []),
            {ko:'보관함',en:'Bookmarks',run:()=>setHomePanel('bookmarks'),hint:bookmarks.length},
            {ko:'새 시크릿 탭',en:'New Private Tab',run:()=>void window.emergent.tabs.create(undefined,{incognito:true})},
            {ko:'방문 기록',en:'History',run:()=>{setHistoryOpen(!historyOpen);if(!historyOpen)void loadHistoryDrawer();},hint:'⌘Y'},
            {ko:'작업실',en:'Agent Studio',run:()=>openWork(),group:true},
            {ko:'앱·사이트 만들기',en:'Build',run:makePage},
            {ko:'브라우저 진화',en:'Evolve',run:requestChange},
            {ko:'진화 스튜디오',en:'Evolution Studio',run:()=>{setHomePanel(null);openStudioTab();}},
            {ko:dark?'밝게':'어둡게',en:dark?'Light':'Dark',run:toggleTheme,hint:<span className="shade"/>,group:true},
            {ko:'계정과 처음 설정',en:'Account & Setup',run:openWelcome},
            {ko:'이용 안내',en:'Guide',run:()=>setHomePanel('guide')},
            {ko:moreMenuOpen?'도구 닫기':'추가 도구',en:moreMenuOpen?'Hide Tools':'More Tools',run:()=>setMoreMenuOpen(v=>!v)}
          ]}/>
        </div>
      </header>

      {layout.controls}
      {/* Docked Secondary Utility Strip (zero WebContentsView occlusion, zero blanking) */}
      {moreMenuOpen && (
        <div className="more-tools-bar">
          <button className="pill-btn quiet" onClick={() => { setMoreMenuOpen(false); layout.start(); }}>탭 정리</button>
          {layout.undo && <button className="pill-btn quiet" onClick={layout.undo}>탭 정리 되돌리기</button>}
          <button
            className={`pill-btn quiet ${computerMode ? 'active-mode' : ''}`}
            onClick={() => void window.emergent.computer.setMode(!computerMode).then(setComputerMode)}
            title="컴퓨터 제어 모드: 켜면 스완에서 이 맥의 파일·셸·화면을 쓸 수 있어요"
          >
            {computerMode ? t(locale, 'controlModeOn') : t(locale, 'controlMode')}
          </button>
          <button
            className={`pill-btn quiet ${macPerms && (!macPerms.screen || !macPerms.accessibility) ? 'active-mode' : ''}`}
            onClick={() => {
              void refreshMacPerms();
              setMacSetupOpen(true);
            }}
            title="맥 컨트롤 · 스완 초기 권한 설정 가이드 열기"
          >
            {macPerms && (!macPerms.screen || !macPerms.accessibility) ? '권한 설정 ⚠' : '맥 설정 가이드'}
          </button>
          <button
            className={`pill-btn quiet ${preventSleep ? 'active-mode' : ''}`}
            onClick={() => void window.emergent.kant.setPreventSleep(!preventSleep).then(setPreventSleep)}
            title="절전 방지: 켜면 Swann 앱 연결 중 맥이 잠자기 모드로 들어가지 않아요"
          >
            {preventSleep ? t(locale, 'preventSleepOn') : t(locale, 'preventSleep')}
          </button>
          <button
            className={`pill-btn quiet ${domPicking ? 'active-mode' : ''}`}
            disabled={!isLiveWebPage}
            onClick={() => {
              if (domPicking) {
                window.emergent.web.cancelPickElement();
                setDomPicking(false);
              } else {
                triggerDomPicker();
              }
            }}
            title="Pick live webpage element (Cmd+Shift+D)"
          >
            {domPicking ? t(locale, 'domPicking') : t(locale, 'domPicker')}
          </button>
          <button
            className={`pill-btn quiet ${inspectMode ? 'active-mode' : ''}`}
            onClick={() => setInspectMode((prev) => !prev)}
            title="Browser Shell Slots (Cmd+Shift+E)"
          >
            {t(locale, 'slotPicker')}
          </button>
          <button
            className={`pill-btn quiet ${layout.mode === 'vertical' ? 'active-mode' : ''}`}
            onClick={() => {
              const nextMode: TabBarMode = layout.mode === 'vertical' ? 'top' : 'vertical';
              setMoreMenuOpen(false);
              layout.previewPosition(nextMode);
            }}
          >
            {layout.mode === 'vertical' ? t(locale, 'topTabs') : t(locale, 'verticalTabs')}
          </button>
          <button
            className={`pill-btn quiet ${splitTabId ? 'active-mode' : ''}`}
            onClick={() => handleSplitToggle()}
            title={splitTabId ? t(locale, 'splitExit') : t(locale, 'splitView')}
          >
            ◫ {splitTabId ? t(locale, 'splitExit') : t(locale, 'splitView')}
          </button>
          <button
            className={`pill-btn quiet ${adBlock.enabled ? 'active-mode' : ''}`}
            onClick={async () => {
              const next = await window.emergent.adblock.setEnabled(!adBlock.enabled);
              setAdBlock(next);
              showToast(next.enabled ? '내장 광고·트래커 차단 켜짐' : '내장 광고·트래커 차단 꺼짐');
            }}
          >
            {t(locale, 'adBlock')} {adBlock.blockedCount > 0 ? adBlock.blockedCount : ''}
          </button>
          <button
            className={`pill-btn quiet ${vaultOpen ? 'active-mode' : ''}`}
            onClick={() => {
              setVaultOpen((v) => !v);
              refreshVault();
            }}
          >
            {t(locale, 'vault')}
          </button>
          <button
            className={`pill-btn quiet ${showBookmarksBar ? 'active-mode' : ''}`}
            onClick={() => toggleBookmarksBar()}
          >
            {t(locale, 'bookmarksBar')}
          </button>
          <button
            className="pill-btn quiet"
            onClick={() => window.emergent.tabs.create(undefined, { incognito: true })}
          >
            {t(locale, 'newIncognitoTab')}
          </button>
          <button
            className="pill-btn quiet"
            style={{ marginLeft: 'auto' }}
            onClick={toggleLocale}
            title="Switch Language (English / 한국어)"
          >
            {locale === 'en' ? 'EN' : '한'}
          </button>
        </div>
      )}

      {/* Slim Docked Bookmarks Bar (never occluded by WebContentsView!) */}
      {showBookmarksBar && bookmarks.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '2px 14px 6px',
            flexWrap: bookmarksExpanded ? 'wrap' : 'nowrap',
            overflowX: 'auto',
            flexShrink: 0,
          }}
        >
          {(bookmarksExpanded ? bookmarks : bookmarks.slice(0, 14)).map((bm) => (
            <button
              key={bm.id}
              className="chip"
              style={{ height: 24, fontSize: 11.5, padding: '0 9px', whiteSpace: 'nowrap' }}
              onClick={() => activeTab && window.emergent.tabs.navigate(activeTab.id, bm.url)}
              title={bm.url}
            >
              {bm.title.slice(0, 22)}
            </button>
          ))}
          {bookmarks.length > 14 && (
            <button
              className="gene-mini-btn"
              onClick={() => setBookmarksExpanded((v) => !v)}
              title={bookmarksExpanded ? t(locale, 'collapseBookmarks') : `${bookmarks.length - 14} ${t(locale, 'moreBookmarks')}`}
            >
              {bookmarksExpanded ? t(locale, 'collapseBookmarks') : `+${bookmarks.length - 14}`}
            </button>
          )}
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              className="gene-mini-btn"
              onClick={() => void handleImportBookmarks()}
              title={t(locale, 'importBookmarks')}
            >
              + {t(locale, 'importBookmarks')}
            </button>
            <button
              className="gene-mini-btn"
              onClick={() => toggleBookmarksBar(false)}
              title={t(locale, 'hideBookmarksBar')}
              aria-label={t(locale, 'hideBookmarksBar')}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {vaultOpen && (
        <div className="proactive-ribbon" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <strong style={{ fontSize: 12 }}>{t(locale, 'vaultTitle')}</strong>
            <span style={{ fontSize: 11, color: 'var(--muted)', flex: 1 }}>{t(locale, 'vaultDesc')}</span>
            <button className="gene-mini-btn" onClick={() => setVaultOpen(false)}>{t(locale, 'close')}</button>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <select
              className="glass-select"
              style={{ height: 30, fontSize: 12 }}
              value={vaultForm.kind}
              onChange={(e) => setVaultForm({ ...vaultForm, kind: e.target.value as 'password' | 'apikey' })}
            >
              <option value="password">{t(locale, 'vaultKindPassword')}</option>
              <option value="apikey">{t(locale, 'vaultKindApikey')}</option>
            </select>
            <input className="url-input" style={{ height: 30, width: 130, fontSize: 12 }} placeholder={t(locale, 'vaultLabelPlaceholder')} value={vaultForm.label} onChange={(e) => setVaultForm({ ...vaultForm, label: e.target.value })} />
            <input className="url-input" style={{ height: 30, width: 130, fontSize: 12 }} placeholder={t(locale, 'vaultSitePlaceholder')} value={vaultForm.site} onChange={(e) => setVaultForm({ ...vaultForm, site: e.target.value })} />
            {vaultForm.kind === 'password' && (
              <input className="url-input" style={{ height: 30, width: 130, fontSize: 12 }} placeholder={t(locale, 'vaultUsernamePlaceholder')} value={vaultForm.username} onChange={(e) => setVaultForm({ ...vaultForm, username: e.target.value })} />
            )}
            <input className="url-input" style={{ height: 30, width: 140, fontSize: 12 }} type="password" placeholder={vaultForm.kind === 'apikey' ? t(locale, 'vaultApiKeyPlaceholder') : t(locale, 'vaultSecretPlaceholder')} value={vaultForm.secret} onChange={(e) => setVaultForm({ ...vaultForm, secret: e.target.value })} />
            <button
              className="gene-mini-btn"
              disabled={!vaultForm.label.trim() || !vaultForm.secret}
              onClick={async () => {
                await window.emergent.vault.save(vaultForm);
                setVaultForm({ ...vaultForm, label: '', site: '', username: '', secret: '' });
                refreshVault();
              }}
            >
              {t(locale, 'vaultSave')}
            </button>
          </div>
          {vaultItems.map((it) => (
            <div key={it.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
              <span style={{ flex: 1 }}>
                {it.kind === 'apikey' ? '🔑' : '🔒'} {it.label}
                {it.site ? ` · ${it.site}` : ''}{it.username ? ` · ${it.username}` : ''}
              </span>
              {it.username && (
                <button
                  className="gene-mini-btn"
                  onClick={async () => {
                    const ok = await window.emergent.vault.fill(it.id, 'username');
                    showToast(ok ? t(locale, 'vaultFilledToast') : t(locale, 'vaultFillFailedToast'));
                  }}
                >
                  {t(locale, 'vaultFillUser')}
                </button>
              )}
              <button
                className="gene-mini-btn"
                onClick={async () => {
                  const ok = await window.emergent.vault.fill(it.id);
                  showToast(ok ? t(locale, 'vaultFilledToast') : t(locale, 'vaultFillFailedToast'));
                }}
              >
                {it.kind === 'apikey' ? t(locale, 'vaultFillKey') : t(locale, 'vaultFillSecret')}
              </button>
              <button
                className="gene-mini-btn"
                onClick={async () => {
                  await window.emergent.vault.copy(it.id);
                  showToast(t(locale, 'vaultCopiedToast'));
                }}
              >
                {t(locale, 'vaultCopy')}
              </button>
              {confirmDeleteVaultId === it.id ? (
                <>
                  <button
                    className="gene-mini-btn del"
                    onClick={async () => {
                      await window.emergent.vault.remove(it.id);
                      setConfirmDeleteVaultId(null);
                      refreshVault();
                    }}
                  >
                    {t(locale, 'vaultConfirmDelete')}
                  </button>
                  <button className="gene-mini-btn" onClick={() => setConfirmDeleteVaultId(null)}>
                    {t(locale, 'vaultCancel')}
                  </button>
                </>
              ) : (
                <button className="gene-mini-btn" onClick={() => setConfirmDeleteVaultId(it.id)}>
                  {t(locale, 'vaultDelete')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Docked Download Manager Ribbon */}
      {downloadsOpen && downloads.length > 0 && (
        <div className="proactive-ribbon" style={{ gap: 8, alignItems: 'flex-start' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', maxHeight: 112, overflowY: 'auto', flex: 1 }}>
            <strong style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{t(locale, 'downloadsTitle')} ({downloads.length})</strong>
            {downloads.map((dl) => {
              const pct = dl.totalBytes > 0 ? Math.round((dl.receivedBytes / dl.totalBytes) * 100) : 0;
              const statusLabel =
                dl.state === 'progressing'
                  ? `${pct}%`
                  : dl.state === 'completed'
                    ? t(locale, 'downloadsCompleted')
                    : dl.state === 'cancelled'
                      ? t(locale, 'downloadsCancelled')
                      : t(locale, 'downloadsFailed');
              return (
                <div
                  key={dl.id}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 8px',
                    borderRadius: 999,
                    background: 'var(--well-bg)',
                    border: '1px solid var(--border)',
                    fontSize: 11.5,
                    whiteSpace: 'nowrap',
                  }}
                >
                  <span>{dl.filename.slice(0, 24)}</span>
                  <span style={{ color: 'var(--muted)', fontSize: 10.5 }}>{statusLabel}</span>
                  {dl.state === 'progressing' && (
                    <button
                      className="gene-mini-btn del"
                      onClick={() => void window.emergent.downloads.cancel(dl.id)}
                    >
                      {t(locale, 'downloadsCancel')}
                    </button>
                  )}
                  {dl.state === 'completed' && (
                    <>
                      <button className="gene-mini-btn" onClick={() => window.emergent.downloads.open(dl.id)}>
                        {t(locale, 'downloadsOpen')}
                      </button>
                      <button className="gene-mini-btn" onClick={() => window.emergent.downloads.showInFolder(dl.id)}>
                        {t(locale, 'downloadsShowFolder')}
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button
              className="pill-btn quiet"
              style={{ height: 24, fontSize: 11 }}
              onClick={() => window.emergent.downloads.clear()}
            >
              {t(locale, 'downloadsClear')}
            </button>
            <button
              className="gene-mini-btn"
              aria-label={t(locale, 'close')}
              onClick={() => setDownloadsOpen(false)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {/* Docked Omnibox History Autocomplete (never occluded by WebContentsView!) */}
      {urlFocused && !askMode && historySuggestions.length > 0 && (
        <div className="omnibox-dropdown">
          {historySuggestions.map((h, idx) => (
            <button
              key={h.url}
              className={`omnibox-item ${omniboxActiveIdx === idx ? 'selected' : ''}`}
              onMouseEnter={() => setOmniboxActiveIdx(idx)}
              onMouseDown={(e) => {
                e.preventDefault();
                setUrlFocused(false);
                setOmniboxActiveIdx(-1);
                if (activeTab) window.emergent.tabs.navigate(activeTab.id, h.url);
              }}
            >
              <span style={{ fontWeight: 550, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {h.title}
              </span>
              <span style={{ color: 'var(--muted)', fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 320 }}>
                {h.url}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Tier 0 Safe Mode Recovery Ribbon (PRD 8.1) */}
      {safeMode && (
        <div
          className="proactive-ribbon"
          style={{
            borderColor: 'rgba(225, 29, 72, 0.45)',
            background: 'rgba(255, 59, 48, 0.12)',
            color: 'var(--danger)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span className="badge danger">Tier 0 Safe Mode</span>
            <strong style={{ fontSize: 13, whiteSpace: 'nowrap' }}>
              모든 Gene이 격리된 안전 복구 모드로 실행 중입니다
            </strong>
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button
              className="pill-btn danger"
              style={{ height: 28, fontSize: 11.5 }}
              onClick={() => handleRollback()}
            >
              ⏱ 직전 스냅샷 롤백
            </button>
            <button
              className="pill-btn"
              style={{ height: 28, fontSize: 11.5 }}
              onClick={openStudioTab}
            >
              진화 스튜디오
            </button>
            <button
              className="pill-btn primary"
              style={{ height: 28, fontSize: 11.5 }}
              onClick={async () => {
                const next = await window.emergent.system.exitSafeMode();
                setSafeMode(next);
                showToast('Safe Mode를 해제하고 Gene을 다시 활성화했습니다.');
              }}
            >
              Safe Mode 해제
            </button>
          </div>
        </div>
      )}

      {/* Docked Toast Notification Ribbon (never occluded by WebContentsView!) */}
      {toast && (
        <div className="toast-ribbon">
          <span style={{ flex: 1 }}>{toast.message}</span>
          {toast.geneId && (
            <button
              className="pill-btn"
              style={{ height: 26, fontSize: 11.5, padding: '0 10px' }}
              onClick={() => openEvolution(toast.geneId)}
            >
              {t(locale, 'refine')}
            </button>
          )}
          {toast.showRollback && (
            <button
              className="pill-btn danger"
              style={{ height: 26, fontSize: 11.5, padding: '0 10px' }}
              onClick={() => handleRollback()}
            >
              {t(locale, 'undo')}
            </button>
          )}
          <button
            className="icon-btn"
            style={{ width: 22, height: 22 }}
            aria-label={t(locale, 'close')}
            onClick={() => setToast(null)}
          >
            ×
          </button>
        </div>
      )}

      {/* Sleek Liquid Glass Find-in-Page Bar (Cmd+F) */}
      {findBarOpen && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '0 12px 8px',
            justifyContent: 'flex-end',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 10px',
              borderRadius: 999,
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              boxShadow: 'var(--glass-shadow-sm)',
            }}
          >
            <input
              ref={findInputRef}
              value={findQuery}
              aria-label={t(locale, 'findPlaceholder')}
              onChange={(e) => {
                const next = e.target.value;
                setFindQuery(next);
                if (!next) {
                  setFindResult({ matches: 0, active: 0 });
                }
                window.emergent.web.findInPage(next, true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  window.emergent.web.findInPage(findQuery, !e.shiftKey);
                }
              }}
              placeholder={t(locale, 'findPlaceholder')}
              style={{
                border: 'none',
                background: 'transparent',
                outline: 'none',
                fontSize: 12.5,
                color: 'var(--text)',
                width: 190,
              }}
            />
            {findQuery && (
              <>
                <span style={{ fontSize: 11, color: 'var(--muted)', fontVariantNumeric: 'tabular-nums', minWidth: 32, textAlign: 'center' }}>
                  {findResult.active}/{findResult.matches}
                </span>
                <button
                  className="gene-mini-btn"
                  title={t(locale, 'findClear')}
                  aria-label={t(locale, 'findClear')}
                  onClick={() => {
                    setFindQuery('');
                    setFindResult({ matches: 0, active: 0 });
                    window.emergent.web.stopFindInPage();
                    findInputRef.current?.focus();
                  }}
                >
                  ⌫
                </button>
              </>
            )}
            <button
              className="gene-mini-btn"
              title={t(locale, 'findPrev')}
              aria-label={t(locale, 'findPrev')}
              onClick={() => window.emergent.web.findInPage(findQuery, false)}
            >
              ↑
            </button>
            <button
              className="gene-mini-btn"
              title={t(locale, 'findNext')}
              aria-label={t(locale, 'findNext')}
              onClick={() => window.emergent.web.findInPage(findQuery, true)}
            >
              ↓
            </button>
            <button
              className="gene-mini-btn del"
              title={t(locale, 'close')}
              aria-label={t(locale, 'close')}
              onClick={() => {
                setFindBarOpen(false);
                setFindQuery('');
                setFindResult({ matches: 0, active: 0 });
                window.emergent.web.stopFindInPage();
              }}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {/* Open-Source Release Update & Self-Improvement Prompt Ribbon (never occluded by WebContentsView!) */}
      {availableUpdate && !vibeModal.open && !inspectMode && !permissionReq && (
        <div
          className="proactive-ribbon"
          style={{
            borderColor: 'var(--accent)',
            background: 'var(--surface)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <span className="badge accent">새 버전 v{availableUpdate.latestVersion}</span>
            <strong style={{ fontSize: 13, whiteSpace: 'nowrap' }}>
              업데이트와 자기 개선을 진행할까요?
            </strong>
            {availableUpdate.releaseNotes && (
              <span
                style={{
                  fontSize: 12,
                  color: 'var(--muted)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {availableUpdate.releaseNotes.split('\n')[0]}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button
              className="pill-btn primary"
              style={{ height: 28, fontSize: 11.5 }}
              disabled={applyingUpdate}
              onClick={async () => {
                setApplyingUpdate(true);
                const res = await window.emergent.system.applyUpdateAndSelfImprove(availableUpdate);
                setApplyingUpdate(false);
                setAvailableUpdate(null);
                showToast(res.message, { showRollback: true });
              }}
            >
              {applyingUpdate ? '백업 · 자기 개선 중...' : '업데이트 · 자기 개선 진행'}
            </button>
            <button
              className="pill-btn"
              style={{ height: 28, fontSize: 11.5 }}
              disabled={applyingUpdate}
              onClick={() => setAvailableUpdate(null)}
            >
              나중에
            </button>
          </div>
        </div>
      )}

      {/* Google Login External Browser Fallback Ribbon */}
      {showGoogleAuthRibbon && googleAuthNotice && (
        <div className="proactive-ribbon">
          <div className="proactive-ribbon-lead">
            <span className="proactive-ribbon-dot" />
            <span className="proactive-ribbon-tag">Google 로그인</span>
            <span className="proactive-ribbon-title">
              {googleAuthNotice.reason === 'rejected'
                ? 'Google이 내장 브라우저 로그인을 차단했습니다'
                : googleAuthNotice.reason === 'error-400'
                  ? 'Google 로그인 세션이 만료되었거나 오류(400)가 발생했습니다'
                  : googleAuthNotice.reason === 'stalled'
                    ? 'Google 로그인 화면이 응답하지 않습니다'
                    : '로컬 콜백(localhost) Google 로그인 감지'}
            </span>
            <span className="proactive-ribbon-desc">
              {googleAuthNotice.reason === 'rejected'
                ? '호환 모드로 다시 로그인하거나 기본 브라우저(Chrome/Safari)에서 진행할 수 있습니다.'
                : googleAuthNotice.reason === 'error-400' || googleAuthNotice.reason === 'stalled'
                  ? '원래 사이트에서 다시 시작하거나 기본 브라우저에서 로그인하세요.'
                  : '기본 브라우저에서 로그인하면 앱으로 인증이 돌아옵니다.'}
            </span>
          </div>
          <div className="proactive-ribbon-actions">
            {googleAuthNotice.reason === 'rejected' && (
              <button
                className="pill-btn primary"
                style={{ height: 28, fontSize: 11.5 }}
                onClick={async () => {
                  const ok = await window.emergent.system.retryGoogleCompat(googleAuthNotice.openUrl);
                  if (ok) {
                    setDismissedGoogleAuthKey('');
                    showToast('호환 모드로 Google 로그인을 다시 시작합니다.');
                  }
                }}
              >
                호환 모드로 로그인
              </button>
            )}
            {googleAuthNotice.retryUrl && !googleAuthNotice.isPopup && activeTab && (
              <button
                className="pill-btn"
                style={{ height: 28, fontSize: 11.5 }}
                onClick={() => {
                  setDismissedGoogleAuthKey(googleAuthKey);
                  void window.emergent.tabs.navigate(activeTab.id, googleAuthNotice.retryUrl!);
                }}
              >
                원래 사이트에서 다시 시도
              </button>
            )}
            <button
              className={googleAuthNotice.reason === 'rejected' ? 'pill-btn' : 'pill-btn primary'}
              style={{ height: 28, fontSize: 11.5 }}
              onClick={async () => {
                const ok = await window.emergent.system.openExternal(googleAuthNotice.openUrl);
                if (ok) {
                  setDismissedGoogleAuthKey(googleAuthKey);
                  showToast('기본 브라우저에서 로그인 페이지를 열었습니다.');
                }
              }}
            >
              기본 브라우저로 열기
            </button>
            <button
              className="btn ghost"
              style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              onClick={() => setDismissedGoogleAuthKey(googleAuthKey)}
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {/* Repeated Flow Suggestion Ribbon */}
      {habitSuggestion && !availableUpdate && !vibeModal.open && !inspectMode && !permissionReq && (
        <div className="proactive-ribbon">
          <div className="proactive-ribbon-lead">
            <span className="proactive-ribbon-dot" />
            <span className="proactive-ribbon-title">{habitSuggestion.title}</span>
            <span className="proactive-ribbon-desc">{habitSuggestion.description}</span>
          </div>
          <div className="proactive-ribbon-actions">
            <button
              className="btn"
              style={{ height: 28, padding: '0 12px', fontSize: 12 }}
              onClick={() => {
                const s = habitSuggestion;
                setHabitSuggestion(null);
                openEvolution(undefined, s.suggestedPrompt, 'right-rail', 'evolve');
              }}
            >
              자동화 만들기
            </button>
            <button
              className="btn ghost"
              style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              onClick={() => {
                window.emergent.habits.dismiss(habitSuggestion.patternKey);
                setHabitSuggestion(null);
              }}
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {/* Proactive Observer Inline Ribbon */}
      {proactiveCard && !isMaker && !layout.preview && !(layout.grouped && proactiveCard.reason === 'tab-clutter')
        && !vibeModal.open && !inspectMode && !permissionReq && (
        <div className="proactive-ribbon">
          <div className="proactive-ribbon-lead">
            <span className="proactive-ribbon-dot" />
            {proactiveCard.badge && proactiveCard.badge !== 'AI 능동 제안' && (
              <span className="proactive-ribbon-tag">{proactiveCard.badge}</span>
            )}
            <span className="proactive-ribbon-title">{proactiveCard.title}</span>
            <span className="proactive-ribbon-desc">{proactiveCard.description}</span>
          </div>
          <div className="proactive-ribbon-actions">
            <button
              className="btn"
              style={{ height: 28, padding: '0 12px', fontSize: 12 }}
              onClick={() => {
                const card = proactiveCard;
                dismissSuggestion(card.id);
                if (card.reason === 'tab-clutter') layout.start();
                else openEvolution(undefined, card.prompt, card.targetSlot);
              }}
            >
              {proactiveCard.reason === 'tab-clutter' ? '미리보기' : '요청 확인'}
            </button>
            <button
              className="btn ghost"
              style={{ height: 28, padding: '0 10px', fontSize: 12 }}
              onClick={() => dismissSuggestion(proactiveCard.id)}
            >
              닫기
            </button>
          </div>
        </div>
      )}

      {/* Main Workspace: Vertical Crystal Rails + Floating Webpage Pane */}
      <div className={`main-body ${!showTopTabs && isBottomNav ? 'with-mac-inset' : ''}`}>
        {showLeftRail && (
          <div
            className={`rail-slot inspect-target ${isLeftRailCollapsed ? 'collapsed' : ''}`}
            data-slot="left-rail"
            style={
              isLeftRailHidden
                ? { display: 'none' }
                : effectiveLeftRailWidth !== null
                ? { width: effectiveLeftRailWidth }
                : undefined
            }
            onClick={(e) => handleSlotPick('left-rail', e)}
          >
            {showBuiltinVerticalTabs && (
              <div className="rail-gene-card tabRail">
                <div className="builtin-vtabs">
                  <div className="railDirectory">
                    <button onClick={()=>setHomePanel(homePanel==='bookmarks'?null:'bookmarks')} aria-pressed={homePanel==='bookmarks'}>
                      {locale==='ko'?'북마크':'Bookmarks'} <small>{bookmarks.length}</small>
                    </button>
                    <button onClick={()=>openWork()} aria-expanded={siteAgentOpen}>
                      {locale==='ko'?'작업실':'Agent Studio'} <small>{activeTab?.incognito ? '' : bgJobs.length}</small>
                    </button>
                    {!activeTab?.incognito && bgJobs.slice(0,3).map(job=>
                      <button key={job.id} className="railJob" onClick={()=>openWork(job)} title={job.goal}>
                        <span>{job.goal}</span><small>{jobStatus[job.status][locale==='ko'?0:1]}</small>
                      </button>
                    )}
                    {!activeTab?.incognito && bgJobs.length>3 && <button className="railJob" onClick={()=>setHomePanel('jobs')}>
                      {locale==='ko'?'작업 모두 보기':'All tasks'}
                    </button>}
                  </div>
                  <div className="builtin-vtabs-head">
                    <button onClick={()=>setHomePanel(homePanel==='tabs'?null:'tabs')} aria-pressed={homePanel==='tabs'}>
                      {t(locale,'tabsLabel')} <small>{tabs.length}</small>
                    </button>
                    <button type="button" className="tabSettings" onClick={tabSettings} aria-expanded={layout.preview}>
                      {locale==='ko'?'탭 배치':'Layout'}
                    </button>
                  </div>
                  <div className="railCreate">
                    <button onClick={()=>void window.emergent.tabs.create('emergent://newtab')}>
                      <IconSvg><path d="M12 4v16M4 12h16"/></IconSvg>{locale==='ko'?'새 탭':'New Tab'}<small>⌘T</small>
                    </button>
                    <button title={t(locale,'newIncognitoTab')} aria-label={t(locale,'newIncognitoTab')}
                      onClick={()=>void window.emergent.tabs.create(undefined,{incognito:true})}>
                      <IconSvg><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6zM4 4l16 16"/><circle cx="12" cy="12" r="2.5"/></IconSvg>
                    </button>
                  </div>
                  <div className="builtin-vtabs-list">
                    {tabRows}
                  </div>
                </div>
              </div>
            )}
            {leftGenes.map((g) => (
              <div key={g.manifest.id} className="rail-gene-card">
                <div className="rail-gene-actions">
                  <button
                    className="gene-mini-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      openEvolution(g.manifest.id);
                    }}
                    title="이 섹션 개선"
                  >
                    개선
                  </button>
                  <button
                    className="gene-mini-btn del"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveGene(g.manifest.id, g.manifest.name);
                    }}
                    title="이 섹션 삭제"
                  >
                    ×
                  </button>
                </div>
                <GeneHost gene={g} ctx={hostCtx} />
              </div>
            ))}
          </div>
        )}

        <main ref={viewportRef} className="viewport-container">
          {makerTab && (
            <div hidden={!isMaker || activeTab?.incognito} style={{ position: 'absolute', inset: 0 }}>
              <React.Suspense fallback={<p>만들기 준비 중…</p>}>
                <Maker codexModel={useCodex?codexModel:undefined} config={llmConfig} openSettings={openKeyConnect} request={makerPrompt} onRequest={setMakerPrompt} />
              </React.Suspense>
            </div>
          )}
          {isMaker && activeTab?.incognito && <div className="internal-page">일반 창에서 만들기를 열어 주세요.</div>}
          {isInternalStudio && (
            <StudioView
              locale={locale}
              genes={genes}
              shellOverride={shellOverride}
              tabBarMode={layout.mode}
              onChangeTabBarMode={layout.previewPosition}
              llmConfig={llmConfig}
              onRefreshConfig={refreshConfig}
              onOpenEvolution={(geneId, prefill) => openEvolution(geneId, prefill || '')}
              onRollback={handleRollback}
              onBookmarksImported={() => void window.emergent.bookmarks.list().then(setBookmarks)}
              showToast={(msg) => showToast(msg)}
            />
          )}

          {isInternalNewTab && newTabGenes.map(g => (
            <GeneHost key={g.manifest.id} gene={g} ctx={hostCtx} />
          ))}
          {activeTab && (homePanel || (isInternalNewTab && !newTabGenes.length)) && (
            <SwannHome key={activeTab.id} active={activeTab} panel={homePanel} show={setHomePanel}
              dark={dark} toggleTheme={toggleTheme} locale={locale} tabs={tabs} bookmarks={bookmarks}
              jobs={activeTab.incognito ? [] : bgJobs} work={openWork} make={makePage} evolve={requestChange}
              organize={organize} importBookmarks={handleImportBookmarks} welcome={openWelcome} />
          )}

          {/* Browser Shell Slot Picker Overlay */}
          {inspectMode && (
            <div className="slot-pick-grid" onClick={() => setInspectMode(false)}>
              <div style={{ textAlign: 'center', marginBottom: 4 }}>
                <div style={{ fontSize: 18, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <SwannIcon size={20} />
                  <span>어떤 브라우저 슬롯을 진화시킬까요?</span>
                </div>
                <div style={{ fontSize: 13, color: 'var(--muted)', marginTop: 4 }}>
                  상단 바/탭바를 직접 클릭하거나, 아래 슬롯을 선택하세요 (ESC 취소)
                </div>
              </div>
              <div className="slot-pick-cards" onClick={(e) => e.stopPropagation()}>
                {(Object.keys(slotLabels) as SlotName[]).map((slot) => (
                  <button
                    key={slot}
                    className="slot-pick-card"
                    onClick={() => openEvolution(undefined, '', slot)}
                  >
                    <div style={{ fontWeight: 650, fontSize: 13, marginBottom: 4 }}>
                      {slotLabels[slot].title}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.45 }}>
                      {slotLabels[slot].desc}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </main>

        {historyOpen && (
          <aside className="site-agent" aria-label={t(locale, 'historyTitle')}>
            <div className="site-agent-head">
              <strong>{t(locale, 'historyTitle')}</strong>
              <div style={{ display: 'flex', gap: 4, marginLeft: 'auto' }}>
                {confirmClearHistory ? (
                  <>
                    <button
                      type="button"
                      className="gene-mini-btn del"
                      onClick={async () => {
                        await window.emergent.history.clear();
                        setHistoryList([]);
                        setConfirmClearHistory(false);
                        showToast('방문 기록을 모두 지웠습니다.');
                      }}
                    >
                      {t(locale, 'historyConfirmClear')}
                    </button>
                    <button
                      type="button"
                      className="gene-mini-btn"
                      onClick={() => setConfirmClearHistory(false)}
                    >
                      {t(locale, 'vaultCancel')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="gene-mini-btn del"
                    disabled={historyList.length === 0}
                    onClick={() => setConfirmClearHistory(true)}
                  >
                    {t(locale, 'historyClearAll')}
                  </button>
                )}
                <button
                  type="button"
                  className="gene-mini-btn"
                  aria-label={t(locale, 'close')}
                  onClick={() => {
                    setHistoryOpen(false);
                    setConfirmClearHistory(false);
                  }}
                >
                  ×
                </button>
              </div>
              <div style={{ flexBasis: '100%' }}>
                <input
                  className="url-input"
                  style={{ height: 30, fontSize: 12 }}
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  placeholder={t(locale, 'historySearchPlaceholder')}
                />
              </div>
            </div>
            <div className="site-agent-log">
              {(() => {
                const q = historyQuery.trim().toLowerCase();
                const filtered = historyList.filter(
                  (h) => !q || h.title.toLowerCase().includes(q) || h.url.toLowerCase().includes(q)
                );
                if (filtered.length === 0) {
                  return <p className="site-agent-empty">{t(locale, 'historyEmpty')}</p>;
                }
                return filtered.map((h) => (
                  <div
                    key={`${h.url}-${h.visitedAt}`}
                    role="button"
                    tabIndex={0}
                    className="history-row"
                    onClick={() => {
                      if (activeTab) window.emergent.tabs.navigate(activeTab.id, h.url);
                      else void window.emergent.tabs.create(h.url);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (activeTab) window.emergent.tabs.navigate(activeTab.id, h.url);
                        else void window.emergent.tabs.create(h.url);
                      }
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 550, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {h.title || h.url}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {h.url}
                      </div>
                      <div style={{ fontSize: 10.5, color: 'var(--muted-light)', marginTop: 2 }}>
                        {new Date(h.visitedAt).toLocaleString(locale === 'ko' ? 'ko-KR' : 'en-US')} · {h.visitCount} {t(locale, 'historyVisits')}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="gene-mini-btn"
                        title={t(locale, 'newTab')}
                        aria-label={`${t(locale, 'newTab')}: ${h.title || h.url}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void window.emergent.tabs.create(h.url);
                        }}
                      >
                        {t(locale, 'newTab')}
                      </button>
                      <button
                        type="button"
                        className="gene-mini-btn del"
                        title={t(locale, 'historyRemove')}
                        aria-label={`${t(locale, 'historyRemove')}: ${h.title || h.url}`}
                        onClick={async (e) => {
                          e.stopPropagation();
                          const next = await window.emergent.history.remove(h.url);
                          setHistoryList(next);
                        }}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ));
              })()}
            </div>
          </aside>
        )}

        {siteAgentOpen && (
          <AgentSidebar locale={locale}>
            <div className="site-agent-head">
              <strong>{locale==='ko'?'작업실':'Agent Studio'}</strong>
              <button
                className="gene-mini-btn"
                style={{ marginLeft: 'auto', marginRight: 8 }}
                onClick={() => setAutoPlan((v) => { localStorage.setItem('swann.autoPlan', v ? '0' : '1'); return !v; })}
                title="복잡한 일은 시키기 전에 계획부터 세워 보여 줘요(계획: 으로 시작하면 항상 계획부터)"
              >
                계획 {autoPlan ? '켬' : '끔'}
              </button>
              <button
                className={`gene-mini-btn ${sessionsViewOpen ? 'active' : ''}`}
                style={{
                  marginRight: 4,
                  ...(bgJobs.some((j) => j.status === 'waiting_input' || j.status === 'waiting_approval')
                    ? { borderColor: 'var(--accent)', color: 'var(--accent)' }
                    : {}),
                }}
                onClick={() => {
                  setProjectSeed(undefined);setSessionsViewOpen((v) => !v);
                }}
                title="작업 세션 목록 보기"
              >
                세션{bgJobs.length > 0 ? ` ${bgJobs.length}` : ''}
                {bgJobs.some((j) => j.status === 'waiting_input' || j.status === 'waiting_approval')
                  ? ' · ?'
                  : bgJobs.some((j) => j.status === 'running')
                    ? ' · •'
                    : ''}
              </button>
              <button className="gene-mini-btn" style={{ marginRight: 8 }} onClick={newSideChat} title="새 채팅">
                + 새 채팅
              </button>
              <button className="gene-mini-btn" onClick={() => setSiteAgentOpen(false)} title="닫기">
                ×
              </button>
              <div className="site-agent-modes">
              <span className="mode-switch" role="tablist" aria-label="에이전트 모드">
                {([
                  ['search', '리서치', '페이지는 건드리지 않고 읽고 검색해서 출처와 함께 답해요'],
                  ['ask', 'ask', 'Swann Engine이 최적의 워크플로우와 해법을 탐색해요'],
                  ['work', 'work', '일을 대신 해내요. 복잡한 일은 계획부터 세워 보여 줘요'],
                ] as const).map(([m, label, tip]) => (
                  <button
                    key={m}
                    type="button"
                    role="tab"
                    aria-selected={sideMode === m}
                    className={sideMode === m ? 'on' : ''}
                    title={tip}
                    onClick={() => {
                      setSideMode(m);
                      setLongTask(false);
                      setResearchTabs([]);
                      localStorage.setItem('swann.sideMode', m);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </span>
              <span className="mode-switch" role="tablist" aria-label="작업 위치">
                {([
                  ['auto', '자동', '이 페이지를 가리키는 요청이면 이 페이지에서, 아니면 뒤에서'],
                  ['background', '뒤에서', '보고 있는 화면은 그대로 두고 보이지 않는 페이지에서 작업'],
                  ['here', '이 페이지', '보고 있는 페이지를 대신 클릭·입력 (직접 누르면 멈춤)'],
                ] as const).map(([k, label, tip]) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={runWhere === k}
                    className={runWhere === k ? 'on' : ''}
                    title={tip}
                    disabled={agentRunning}
                    onClick={() => setRunWhere(k)}
                  >
                    {label}
                  </button>
                ))}
              </span>
              </div>
            </div>
            {sideMode!=='ask' && !sessionsViewOpen && <CodexWork model={codexModel} choose={model=>{setCodexModel(model);localStorage.setItem('swann.work.model',model);}} onReady={setCodexReady} enabled={useCodex} busy={agentRunning||attachBusy||!!planDraft} select={v=>{setUseCodex(v);localStorage.setItem('swann.work.codex',v?'1':'0');}}/>}
            <div className="site-agent-log" ref={siteLogRef}>
              {sessionsViewOpen ? (
                <div className="session-list">
                  <div className="session-detail-bar">
                    <strong style={{ fontSize: 12.5 }}>작업 세션 ({bgJobs.length})</strong>
                    <button
                      type="button"
                      className="gene-mini-btn"
                      onClick={() => {
                        setSessionsViewOpen(false);
                        setSelectedSessionId(null);
                      }}
                    >
                      + 새 작업
                    </button>
                  </div>
                  {!activeTab?.incognito && <WorkSheets Md={Md} seed={projectSeed} model={useCodex?codexModel:undefined} urls={tabs.filter(t=>!t.incognito&&/^https?:/.test(t.url)).map(t=>t.url)}/>}
                  {bgJobs.length === 0 ? (
                    <p className="site-agent-empty">시작한 작업이 여기에 모입니다. 작업을 선택하면 이어서 요청할 수 있습니다.</p>
                  ) : (
                    bgJobs.map((job) => {
                      const statusLabel =
                        job.status === 'waiting_approval'
                          ? '확인 필요'
                          : job.status === 'waiting_input'
                            ? '질문 대기'
                            : job.status === 'running'
                              ? '작업 중'
                              : job.status === 'done'
                                ? '완료'
                                : job.status === 'cancelled'
                                  ? '중단됨'
                                  : '오류';
                      let host = '';
                      try {
                        host = new URL(job.currentUrl || job.startUrl).hostname;
                      } catch {
                        host = '';
                      }
                      return (
                        <div
                          key={job.id}
                          role="button"
                          tabIndex={0}
                          className={`session-card ${job.status === 'waiting_input' || job.status === 'waiting_approval' ? 'waiting' : ''}`}
                          onClick={() => {
                            setSelectedSessionId(job.id);
                            setSessionsViewOpen(false);
                            setSessionReplyText('');
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedSessionId(job.id);
                              setSessionsViewOpen(false);
                              setSessionReplyText('');
                            }
                          }}
                        >
                          <div className="session-card-head">
                            <span className={`session-status-pill ${job.status === 'waiting_approval' ? 'waiting_input' : job.status}`}>
                              {(job.status === 'running' || job.status === 'waiting_input' || job.status === 'waiting_approval') && (
                                <span className="site-chat-dots" style={{ width: 6, height: 6 }} />
                              )}
                              {statusLabel}
                            </span>
                            {(job.status === 'running' || job.status === 'waiting_input' || job.status === 'waiting_approval') ? (
                              <button
                                type="button"
                                className="gene-mini-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  window.emergent.web.cancelBackgroundAgent(job.id);
                                }}
                              >
                                중단
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="gene-mini-btn del"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void window.emergent.web.deleteBackgroundAgent(job.id);
                                  if (selectedSessionId === job.id) setSelectedSessionId(null);
                                }}
                              >
                                삭제
                              </button>
                            )}
                          </div>
                          <div className="session-card-title">{job.goal}</div>
                          <div className="session-card-meta">
                            {job.mode === 'here' ? '이 페이지' : '뒤에서'} · 단계 {job.steps.length}
                            {host ? ` · ${host}` : ''}
                          </div>
                          {job.pendingQuestion && (
                            <div className="session-question-card" style={{ marginTop: 2, padding: '6px 8px', fontSize: 11.5 }}>
                              질문: {job.pendingQuestion}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              ) : selectedJob ? (
                <>
                  <div className="session-detail-bar">
                    <button
                      type="button"
                      className="gene-mini-btn"
                      onClick={() => {
                        setSelectedSessionId(null);
                        setSessionsViewOpen(true);
                      }}
                    >
                      ← 세션 목록
                    </button>
                    <span className={`session-status-pill ${selectedJob.status === 'waiting_approval' ? 'waiting_input' : selectedJob.status}`}>
                      {selectedJob.status === 'waiting_approval'
                        ? '확인 필요'
                        : selectedJob.status === 'waiting_input'
                          ? '질문 대기'
                          : selectedJob.status === 'running'
                            ? '작업 중'
                            : selectedJob.status === 'done'
                              ? '완료'
                              : selectedJob.status === 'cancelled'
                                ? '중단됨'
                                : '오류'}
                    </span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {selectedJob.currentUrl && /^https?:/i.test(selectedJob.currentUrl) && (
                        <button
                          type="button"
                          className="gene-mini-btn"
                          onClick={() => window.emergent.tabs.create(selectedJob.currentUrl)}
                          title="이 세션이 보고 있는 페이지 탭으로 열기"
                        >
                          페이지
                        </button>
                      )}
                      {(selectedJob.status === 'running' || selectedJob.status === 'waiting_input' || selectedJob.status === 'waiting_approval') ? (
                        <button
                          type="button"
                          className="gene-mini-btn del"
                          onClick={() => window.emergent.web.cancelBackgroundAgent(selectedJob.id)}
                        >
                          중단
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="gene-mini-btn del"
                          onClick={() => {
                            void window.emergent.web.deleteBackgroundAgent(selectedJob.id);
                            setSelectedSessionId(null);
                            setSessionsViewOpen(true);
                          }}
                        >
                          삭제
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="site-chat-me">{selectedJob.goal}</div>

                  {selectedJob.steps.map((s) => (
                    <div key={s.step} className="site-agent-step" style={{ flexDirection: 'column', gap: 4 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                        <span className="badge accent">#{s.step}</span>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <strong>{s.thought}</strong>
                          {s.detail && s.action !== 'ask' && (
                            <div className="site-agent-detail">
                              <Md text={s.detail} />
                            </div>
                          )}
                          {s.screenshot && (
                            <img
                              src={s.screenshot}
                              alt={`Step ${s.step}`}
                              className="session-step-shot"
                            />
                          )}
                          {s.action === 'ask' && s.question && (
                            <div className="session-question-card">
                              <div className="session-question-label">에이전트 질문</div>
                              <div>{s.question}</div>
                            </div>
                          )}
                          {s.answer && (
                            <div className="site-chat-me" style={{ marginTop: 6, marginLeft: 'auto' }}>
                              {s.answer}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}

                  {selectedJob.status === 'running' && (
                    <div className="site-chat-status">
                      <span className="site-chat-dots" />
                      생각하고 실행하는 중…
                    </div>
                  )}

                  {selectedJob.status === 'waiting_input' && selectedJob.pendingQuestion && (
                    <div className="session-question-card">
                      <div className="session-question-label">답변을 기다리고 있어요</div>
                      <div>{selectedJob.pendingQuestion}</div>
                    </div>
                  )}

                  {renderApprovalCard(selectedJob)}

                  {selectedJob.summary && selectedJob.status !== 'running' && (
                    <div className="site-agent-summary">
                      <Md text={selectedJob.summary} />
                      <div className="site-msg-actions">
                        <CopyBtn text={selectedJob.summary} />
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <>
              {pastTurns.map((t, i) => (
                <React.Fragment key={i}>
                  <div className="site-chat-me">{t.goal}</div>
                  {t.idea && (
                    <div className="site-agent-summary">
                      <div className="site-agent-detail">Swann Engine</div>
                      <Md text={t.idea.best.body} />
                      <div className="site-msg-actions">
                        <CopyBtn text={t.idea.best.body} />
                      </div>
                    </div>
                  )}
                  {t.summary && (
                    <div className="site-agent-summary">
                      <Md text={t.summary} />
                      <div className="site-msg-actions">
                        <CopyBtn text={t.summary} />
                      </div>
                    </div>
                  )}
                </React.Fragment>
              ))}
              {sideAsked && <div className="site-chat-me">{sideAsked}</div>}
              {agentRunning && sideStatus && agentSteps.length === 0 && (
                <div className="site-chat-status"><span className="site-chat-dots" />{sideStatus}…</div>
              )}
              {!sideAsked && agentSteps.length === 0 && !agentSummary && !sideIdea && !sideIdeaBusy && (
                <p className="site-agent-empty">
                  {sideMode === 'search'
                    ? '찾을 내용을 입력하세요. 열어 둔 페이지와 웹에서 관련 자료를 찾습니다.'
                    : sideMode === 'ask'
                      ? '궁금한 점을 물어보세요. 예를 들어 “이 글에서 근거가 약한 부분은 어디야?”'
                      : '자료 수집부터 비교·재계산까지 맡겨 보세요. “회의실 세 곳의 요금과 출처를 표로 정리하고, 추가 비용을 포함해 3시간 총액을 계산해 줘.”'}
                  {sideMode==='work'&&!activeTab?.incognito&&<button className="project-entry" type="button" onClick={()=>{setProjectSeed(siteAgentGoal);setSessionsViewOpen(true)}}>프로젝트 만들기 <span>자료별 분담 · 보고서와 CSV</span></button>}
                </p>
              )}
              {sideIdeaBusy && <div className="site-chat-status"><span className="site-chat-dots" />{askProgress?.message ?? 'Swann Engine이 최적의 워크플로우를 탐색하는 중'}…</div>}
              {sideIdea && (
                <div className="site-agent-summary">
                  <div className="site-agent-detail">
                    Swann Engine · {sideIdea.seconds}초
                  </div>
                  <Md text={sideIdea.best.body} />
                  <div className="site-msg-actions">
                    <CopyBtn text={sideIdea.best.body} />
                  </div>
                </div>
              )}
              {agentSteps.map((s) => (
                <div key={s.step} className="site-agent-step">
                  <span className="badge accent">#{s.step}</span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <strong>{s.thought}</strong>
                    {s.detail && s.action !== 'ask' && <div className="site-agent-detail"><Md text={s.detail} /></div>}
                    {s.screenshot && (
                      <img src={s.screenshot} alt={`Step ${s.step}`} className="session-step-shot" />
                    )}
                    {s.action === 'ask' && s.question && (
                      <div className="session-question-card">
                        <div className="session-question-label">에이전트 질문</div>
                        <div>{s.question}</div>
                      </div>
                    )}
                    {s.answer && (
                      <div className="site-chat-me" style={{ marginTop: 6 }}>{s.answer}</div>
                    )}
                  </div>
                </div>
              ))}
              {steerSent.map((t, i) => (
                <div key={i} className="site-agent-detail">추가 지시: {t}</div>
              ))}
              {activePanelJob && renderApprovalCard(activePanelJob)}
              {agentSummary && (
                <div className="site-agent-summary">
                  <Md text={agentSummary} />
                  <div className="site-msg-actions">
                    <CopyBtn text={agentSummary} />
                  </div>
                </div>
              )}
              {planDraft && sideMode==='work' && (
                <div className="site-agent-summary plan-draft">
                  <strong>{planDraft.codex?'Codex 작업 계획':'계획을 먼저 세웠어요'}</strong>
                  <div className="site-agent-detail">{planDraft.reason}</div>
                  {(['consensus', 'emergent'] as const).map((k) => {
                    if(planDraft.codex && k==='emergent')return null;
                    const p = k === 'consensus' ? planDraft.consensus : planDraft.emergent;
                    const busy = k === 'consensus' ? !p && !planDraft.error : planDraft.emergentBusy;
                    return (
                      <div
                        key={k}
                        role="button"
                        tabIndex={0}
                        className={`plan-opt ${planDraft.picked === k ? 'picked' : ''} ${p ? '' : 'idle'}`}
                        onClick={() => {
                          if (!p) return;
                          setPlanDraft((d) => (d ? { ...d, picked: k, text: p.steps.join('\n') } : d));
                          setRunWhere(p.where);
                        }}
                        onKeyDown={(e) => {
                          if ((e.key === 'Enter' || e.key === ' ') && p) {
                            e.preventDefault();
                            setPlanDraft((d) => (d ? { ...d, picked: k, text: p.steps.join('\n') } : d));
                            setRunWhere(p.where);
                          }
                        }}
                      >
                        <div className="plan-opt-head">
                          <span className="badge accent">{k === 'consensus' ? '기본 계획' : 'Swann Engine 계획'}</span>
                          {p && <strong>{p.title}</strong>}
                        </div>
                        {busy && <div className="site-chat-status"><span className="site-chat-dots" />{k === 'consensus' ? '계획 세우는 중' : 'Swann Engine이 최적의 워크플로우를 탐색하는 중(20~40초)'}…</div>}
                        {!busy && !p && <div className="site-agent-detail">{k === 'consensus' ? planDraft.error || '계획을 만들지 못했어요' : 'Swann Engine 계획을 만들지 못했어요. 기본 계획으로 진행할 수 있어요.'}</div>}
                        {p && (
                          <>
                            <div className="site-agent-detail">{p.why}</div>
                            <ol className="plan-steps">{p.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                            <div className="site-agent-detail">
                              {p.where === 'here' ? '이 페이지에서' : '뒤에서'} · {p.estimate}{p.risks ? ` · 주의: ${p.risks}` : ''}
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                  <div className="site-agent-detail">고른 계획의 단계를 아래에서 고칠 수 있어요(한 줄에 한 단계).</div>
                  <textarea
                    className="plan-edit"
                    rows={Math.min(12, Math.max(4, planDraft.text.split('\n').length + 1))}
                    value={planDraft.text}
                    onChange={(e) => setPlanDraft((d) => (d ? { ...d, text: e.target.value } : d))}
                  />
                  <div className="plan-actions">
                    <button
                      type="button"
                      className="btn"
                      disabled={!planDraft.text.trim()}
                      onClick={() => {
                        const steps = planDraft.text.split('\n').map((l) => l.replace(/^\s*\d+[.)]\s*/, '').trim()).filter(Boolean);
                        void runSiteAgent(planDraft.goal, { plan: steps.map((s, i) => `${i + 1}. ${s}`).join('\n'), files: planDraft.files });
                      }}
                    >
                      이 계획으로 실행
                    </button>
                    <button type="button" className="btn secondary" onClick={() => void runSiteAgent(planDraft.goal, { plan: '', files: planDraft.files })}>계획 없이 바로 실행</button>
                    <button type="button" className="btn ghost" onClick={() => {if(planDraft.codex)void window.emergent.codex.cancelPlan();setPlanDraft(null);}}>취소</button>
                  </div>
                </div>
              )}
              {bgResultUrl && !agentRunning && (
                <button type="button" className="site-open-tab-btn" onClick={() => window.emergent.tabs.create(bgResultUrl)}>
                  <span>작업한 페이지를 탭으로 열기</span>
                </button>
              )}
              {!agentRunning && sideSuggest.length > 0 && (
                <div className="site-suggest-list">
                  {sideSuggest.map((q) => (
                    <button key={q} type="button" className="site-suggest-chip" onClick={() => runSiteAgent(q)}>
                      <span>{q}</span>
                    </button>
                  ))}
                </div>
              )}
              {siteAgentNeedsKey && (
                <button type="button" className="btn" onClick={openKeyConnect}>API 키 연결하기</button>
              )}
                </>
              )}
            </div>
            {!sessionsViewOpen && selectedJob ? (
              <form
                className="site-agent-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const text = sessionReplyText.trim();
                  if (!text) return;
                  setSessionReplyText('');
                  const res = await window.emergent.web.replySession(selectedJob.id, text);
                  if (!res.ok && res.error === 'followup') {
                    setSelectedSessionId(null);
                    setSessionsViewOpen(false);
                    void runSiteAgent(`${text}\n\n[이전 세션(${selectedJob.goal}) 요약]\n${selectedJob.summary || ''}`);
                  }
                }}
              >
                <textarea
                  value={sessionReplyText}
                  onChange={(e) => setSessionReplyText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  placeholder={
                    selectedJob.status === 'waiting_input'
                      ? '질문에 답장하기 (예: 로그인했어)...'
                      : selectedJob.status === 'running'
                        ? '작업 중인 세션에 추가 지시...'
                        : '이 세션에 이어서 시키기...'
                  }
                  rows={2}
                />
                <div className="site-agent-form-actions">
                  {(selectedJob.status === 'running' || selectedJob.status === 'waiting_input' || selectedJob.status === 'waiting_approval') && (
                    <button
                      type="button"
                      className="btn danger"
                      onClick={() => window.emergent.web.cancelBackgroundAgent(selectedJob.id)}
                    >
                      중지
                    </button>
                  )}
                  <button type="submit" className="btn site-submit-btn" disabled={!sessionReplyText.trim()}>
                    {selectedJob.status === 'waiting_input' ? '답장 보내기' : selectedJob.status === 'running' ? '추가 지시' : '이어서 실행'}
                  </button>
                </div>
              </form>
            ) : (
            <form
              className="site-agent-form"
              onSubmit={(e) => {
                e.preventDefault();
                runSiteAgent();
              }}
            >
              {sideMode === 'search' && !agentRunning && !activeTab?.incognito && (
                <details className="research-tabs">
                  <summary>{researchTabs.length ? `선택한 탭 ${researchTabs.length}개만 조사 · 웹 검색 끔` : '열린 탭에서 자료 선택'}</summary>
                  <small>최대 6개 탭에서 본문을 약 9,000자씩 보냅니다. 긴 글은 앞뒤와 질문 관련 구간을 발췌합니다.</small>
                  {researchTabs.length > 0 && <button type="button" onClick={() => setResearchTabs([])}>선택 해제</button>}
                  {tabs.filter(t => !t.incognito && /^https?:/.test(t.url)).map(t => {
                    const checked = researchTabs.some(r => r.id === t.id && r.url === t.url);
                    return <label key={t.id} title={t.url}>
                      <input type="checkbox" checked={checked} disabled={!checked && researchTabs.length >= 6}
                        onChange={() => {
                          setLongTask(false);
                          setResearchTabs(prev => [...prev.filter(r => r.id !== t.id), ...(checked ? [] : [{id:t.id,url:t.url}])]);
                        }}/>
                      {t.title || t.url}
                    </label>;
                  })}
                </details>
              )}
              {sideMode === 'work' && !agentRunning && !activeTab?.incognito && !workFiles.length &&
                /(?:앱|웹사이트|사이트|웹페이지|app|website).{0,36}(?:만들|제작|개발)|(?:build|create).{0,24}(?:app|website)/i.test(siteAgentGoal) && (
                  <button type="button" className="gene-mini-btn" onClick={()=>{
                    setMakerPrompt(siteAgentGoal.trim()); openMaker();
                  }}>만들기에서 코드와 미리보기 열기</button>
                )}
              {sideMode === 'work' && (workFiles.length > 0 || attachBusy) && (
                <div className="attach-chips">
                  {workFiles.map((f, i) => (
                    <span key={i} className={`attach-chip ${f.text ? '' : 'bad'}`} title={f.note || `${f.text.length.toLocaleString()}자 읽음`}>
                      📎 {f.name}{f.note ? ` · ${f.note}` : ''}
                      {f.photo && <button type="button" disabled={attachBusy||(useCodex&&!codexReady)} onClick={() => void describePhoto(f)}>사진 분석</button>}
                      <button type="button" onClick={() => setWorkFiles((p) => p.filter((_, j) => j !== i))} aria-label="첨부 빼기">×</button>
                    </span>
                  ))}
                  {attachBusy && <span className="attach-chip">읽는 중…</span>}
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                accept=".txt,.md,.csv,.tsv,.json,.xml,.html,.log,.yaml,.yml,.js,.ts,.tsx,.py,.java,.c,.cpp,.swift,.go,.sql,.sh,.pdf,image/*"
                onChange={(e) => {
                  if (e.target.files) void addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <textarea
                value={siteAgentGoal}
                onChange={(e) => setSiteAgentGoal(e.target.value)}
                onPaste={(e) => {
                  if (sideMode === 'work' && e.clipboardData.files.length > 0) {
                    e.preventDefault();
                    void addFiles(e.clipboardData.files);
                  }
                }}
                onDrop={(e) => {
                  if (sideMode === 'work' && e.dataTransfer.files.length > 0) {
                    e.preventDefault();
                    void addFiles(e.dataTransfer.files);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    runSiteAgent();
                  }
                }}
                placeholder={
                  activePanelJob?.status === 'waiting_input'
                    ? '질문에 답장하기...'
                    : sideMode === 'search'
                      ? '찾을 정보를 입력'
                      : sideMode === 'ask'
                        ? '질문을 입력'
                        : '시킬 일을 입력'
                }
                rows={3}
              />
              <div className="site-agent-form-actions">
                {agentRunning && (
                  <button type="button" className="btn danger" onClick={stopSiteRun}>
                    중지
                  </button>
                )}
                {sideMode === 'work' && !agentRunning && (
                  <button type="button" className="btn secondary" disabled={attachBusy || workFiles.length >= 5} onClick={() => fileInputRef.current?.click()} title="파일·사진 첨부 · 사진은 기본으로 글자만 읽고, 사진 분석을 선택하면 모델에 보냅니다">
                    📎 첨부
                  </button>
                )}
                {sideMode !== 'ask' && !agentRunning && researchTabs.length !== 1 && (
                  <label className="work-step-limit" title="이번 작업에만 최대 40단계 허용 · 모델 사용량이 늘 수 있습니다">
                    <input type="checkbox" checked={longTask} onChange={e=>setLongTask(e.target.checked)} /> {researchTabs.length > 1 ? '자료별 병렬 조사 · 모델 사용량 증가' : sideMode === 'search' ? '심층 조사 · 최대 40단계' : '최대 40단계'}
                  </label>
                )}
                <button type="submit" className="btn site-submit-btn" disabled={attachBusy || !siteAgentGoal.trim() || (sideMode!=='ask' && useCodex && !codexReady && !agentRunning)}>
                  {activePanelJob?.status === 'waiting_input' ? '답장 보내기' : agentRunning ? '추가 지시' : '실행'}
                </button>
              </div>
            </form>
            )}
          </AgentSidebar>
        )}

        {rightGenes.length > 0 && !isRightRailZero && (
          <div
            className={`rail-slot inspect-target ${isRightRailCollapsed ? 'collapsed' : ''}`}
            data-slot="right-rail"
            style={rightRailWidth !== null ? { width: rightRailWidth } : undefined}
            onClick={(e) => handleSlotPick('right-rail', e)}
          >
            {rightGenes.map((g) => (
              <div key={g.manifest.id} className="rail-gene-card">
                <div className="rail-gene-actions">
                  <button
                    className="gene-mini-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      openEvolution(g.manifest.id);
                    }}
                    title="이 섹션 개선"
                  >
                    개선
                  </button>
                  <button
                    className="gene-mini-btn del"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveGene(g.manifest.id, g.manifest.name);
                    }}
                    title="이 섹션 삭제"
                  >
                    ×
                  </button>
                </div>
                <GeneHost gene={g} ctx={hostCtx} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bottom Bar + Overlay UI Genes (docked below WebContentsView so NEVER occluded!) */}
      {(bottomGenes.length > 0 || overlayGenes.length > 0) && (
        <div
          className="bottom-slot inspect-target"
          data-slot="bottom-bar"
          onClick={(e) => handleSlotPick('bottom-bar', e)}
        >
          {[...bottomGenes, ...overlayGenes].map((g) => (
            <div key={g.manifest.id} className="bottom-gene-bar">
              <div className="rail-gene-actions" style={{ top: 6 }}>
                <button
                  className="gene-mini-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    openEvolution(g.manifest.id);
                  }}
                >
                  개선
                </button>
                <button
                  className="gene-mini-btn del"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemoveGene(g.manifest.id, g.manifest.name);
                  }}
                >
                  ×
                </button>
              </div>
              <GeneHost gene={g} ctx={hostCtx} />
            </div>
          ))}
        </div>
      )}

      {/* Unified Super-Agentic "Ask agents" Modal */}
      {vibeModal.open && (
        <div
          className="vibe-modal-backdrop"
          onClick={() => {
            if (!evolving && !planning && !vibeAgentRunning) {
              closeVibeModal();
            }
          }}
        >
          <div
            className="vibe-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t(locale, 'askAgents')}
            onClick={(e) => e.stopPropagation()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (e.dataTransfer?.files?.length) {
                void addFilesAsAttachments(e.dataTransfer.files);
              }
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="glass-orb">
                  <SwannIcon size={15} />
                </span>
                <strong style={{ fontSize: 16 }}>{t(locale, 'askAgents')}</strong>
                {vibeModal.targetSlot && !vibeModal.pickedElement && (
                  <span className="badge accent">슬롯: {vibeModal.targetSlot}</span>
                )}
                {vibeModal.existingGeneId && (
                  <span className="badge accent">Gene: {vibeModal.existingGeneId}</span>
                )}
                {vibeModal.pickedElement && (
                  <span className="badge accent">
                    {vibeModal.pickedElement.hostname} · {vibeModal.pickedElement.selector.slice(0, 32)}
                  </span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {apiUsage && apiUsage.totalCalls > 0 && (
                  <span
                    className="badge"
                    title={`누적 ${apiUsage.totalCalls}회 · 입력 ${apiUsage.totalInputTokens.toLocaleString()} / 출력 ${apiUsage.totalOutputTokens.toLocaleString()} 토큰 · 총 $${apiUsage.totalCostUsd.toFixed(4)}`}
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    오늘 {apiUsage.todayCalls}회 · ${apiUsage.todayCostUsd.toFixed(3)}
                  </span>
                )}
                <button
                  className={`badge ${llmConfig.provider !== 'demo' && !llmConfig.hasApiKey ? 'danger' : ''}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setShowKeyConnect((v) => !v)}
                  title="AI 모델 빠른 연결"
                >
                  {llmConfig.provider === 'demo'
                    ? t(locale, 'demoBadge')
                    : !llmConfig.hasApiKey
                      ? `${llmConfig.provider} API 키 재입력 필요`
                      : `● ${llmConfig.provider} · ${llmConfig.model === 'auto' ? t(locale, 'autoLatest') : llmConfig.model}`}
                </button>
              </div>
            </div>

            {/* Picked DOM Element Preview Banner */}
            {vibeModal.pickedElement && (
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: 12,
                  background: 'rgba(99, 102, 241, 0.10)',
                  border: '1px solid rgba(99, 102, 241, 0.28)',
                  fontSize: 12,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  <strong>선택된 웹 요소:</strong> <code>{vibeModal.pickedElement.selector}</code>
                  {vibeModal.pickedElement.text ? ` — "${vibeModal.pickedElement.text.slice(0, 40)}"` : ''}
                </div>
                <button
                  className="gene-mini-btn"
                  onClick={() => setVibeModal((p) => ({ ...p, pickedElement: undefined }))}
                >
                  해제
                </button>
              </div>
            )}

            {/* Mode Switcher */}
            <div className="segmented-bar">
              <button
                className={`seg-btn ${vibeModal.mode === 'evolve' ? 'active' : ''}`}
                disabled={evolving || planning || vibeAgentRunning}
                onClick={() => {
                  setDraftPlan(null);
                  setPlanFeedback('');
                  setVibeModal((p) => ({ ...p, mode: 'evolve' }));
                }}
              >
                <SwannIcon size={13} />
                <span>{t(locale, 'modeEvolve')}</span>
              </button>
              <button
                className={`seg-btn ${vibeModal.mode === 'agent' ? 'active' : ''}`}
                disabled={evolving || planning || vibeAgentRunning}
                onClick={() => {
                  setDraftPlan(null);
                  setPlanFeedback('');
                  setVibeModal((p) => ({ ...p, mode: 'agent' }));
                }}
              >
                <span>{t(locale, 'modeAgent')}</span>
              </button>
              <button className="seg-btn" disabled={evolving || planning || vibeAgentRunning || !!attachments.length}
                title="입력한 요청을 만들기로 가져갑니다. AI에 자동 전송하지 않습니다."
                onClick={() => {
                  setMakerPrompt(vibeModal.prompt.trim());
                  closeVibeModal();
                  openMaker();
                }}>앱·웹사이트 만들기</button>
            </div>

            {/* REA Site Deconstruction Toggle (evolve mode) */}
            {vibeModal.mode === 'evolve' && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '8px 12px',
                  borderRadius: 12,
                  background: vibeModal.useRea
                    ? 'var(--accent-soft)'
                    : 'var(--well-bg)',
                  border: vibeModal.useRea
                    ? '1px solid var(--accent)'
                    : '1px solid var(--border)',
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span style={{ fontWeight: 650, whiteSpace: 'nowrap' }}>REA 사이트 기능 분해</span>
                  <span
                    style={{
                      color: 'var(--muted)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {activeTab?.url && /^https?:\/\//i.test(activeTab.url)
                      ? `현재 사이트(${(() => {
                          try {
                            return new URL(activeTab.url).hostname;
                          } catch {
                            return activeTab.url;
                          }
                        })()})의 JS·UI·API를 분해해 브라우저 기능으로 이식`
                      : '웹사이트 탭을 열면 현재 사이트 기능을 REA로 자동 분해할 수 있습니다'}
                  </span>
                </div>
                <button
                  type="button"
                  className={`pill-btn ${vibeModal.useRea ? 'primary' : ''}`}
                  style={{ height: 26, fontSize: 11.5, padding: '0 10px', flexShrink: 0 }}
                  disabled={evolving || planning || !(activeTab?.url && /^https?:\/\//i.test(activeTab.url))}
                  onClick={() =>
                    setVibeModal((p) => ({
                      ...p,
                      useRea: !p.useRea,
                      prompt:
                        !p.useRea && !p.prompt.trim()
                          ? '이 사이트의 기능 분해하고 이 브라우저 전용 패널로 만들어줘'
                          : p.prompt,
                    }))
                  }
                >
                  {vibeModal.useRea ? 'REA 활성' : 'REA 켜기'}
                </button>
              </div>
            )}

            <textarea
              className="vibe-textarea"
              autoFocus
              disabled={evolving || planning || vibeAgentRunning}
              value={vibeModal.prompt}
              onChange={(e) => setVibeModal((p) => ({ ...p, prompt: e.target.value }))}
              onPaste={(e) => {
                const items = Array.from(e.clipboardData?.items || []);
                const pastedFiles = items
                  .filter((it) => it.kind === 'file')
                  .map((it) => it.getAsFile())
                  .filter((f): f is File => Boolean(f));
                if (pastedFiles.length > 0) {
                  e.preventDefault();
                  void addFilesAsAttachments(pastedFiles);
                }
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  if (vibeModal.mode === 'evolve') runEvolution();
                  else runWebAgent();
                }
              }}
              placeholder={
                vibeModal.pickedElement
                  ? '선택한 웹 요소를 어떻게 개조할까요? (예: 이 요소 영구히 숨겨줘 / 여기에 요약 버튼 붙여줘)'
                  : vibeModal.mode === 'evolve'
                    ? vibeModal.useRea
                      ? '현재 열린 사이트의 어떤 기능을 REA로 분해해서 이 브라우저에 만들까요? (예: 이 사이트의 기능 분해하고 이 브라우저 전용 패널로 만들어줘)'
                      : '원하는 브라우저 UI, 사이트 기능 분해·이식(REA), 웹페이지 개조를 지시하세요 — 스크린샷 붙여넣기(Cmd+V) · 파일 드래그 가능'
                    : '현재 로그인된 웹페이지에서 AI가 대신 수행할 작업을 지시하세요 (Cmd+Enter)'
              }
            />

            {/* Screenshot & File Attachment Bar (Evolve mode) */}
            {vibeModal.mode === 'evolve' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <label
                    className="pill-btn quiet"
                    style={{ height: 26, fontSize: 11.5, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                  >
                    <span>스크린샷 · 파일 첨부</span>
                    <input
                      type="file"
                      multiple
                      accept="image/*,.ts,.tsx,.js,.jsx,.json,.css,.html,.md,.txt,.csv,.py,.yaml,.yml"
                      style={{ display: 'none' }}
                      disabled={evolving || planning}
                      onChange={(e) => {
                        if (e.target.files?.length) void addFilesAsAttachments(e.target.files);
                        e.target.value = '';
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="pill-btn quiet"
                    style={{ height: 26, fontSize: 11.5 }}
                    disabled={evolving || planning || !(activeTab?.url && /^https?:\/\//i.test(activeTab.url))}
                    onClick={handleCapturePageScreenshot}
                  >
                    현재 화면 캡처 첨부
                  </button>
                  <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                    Cmd+V 붙여넣기 · 드래그 앤 드롭 지원 (최대 6개)
                  </span>
                </div>

                {attachments.length > 0 && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {attachments.map((att) => (
                      <div
                        key={att.id}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: att.kind === 'image' ? '3px 8px 3px 3px' : '4px 8px',
                          borderRadius: 10,
                          background: 'var(--well-bg)',
                          border: '1px solid var(--border)',
                          fontSize: 11.5,
                          maxWidth: 220,
                        }}
                      >
                        {att.kind === 'image' ? (
                          <img
                            src={`data:${att.mimeType};base64,${att.data}`}
                            alt={att.name}
                            style={{ width: 28, height: 28, objectFit: 'cover', borderRadius: 6 }}
                          />
                        ) : (
                          <span>파일</span>
                        )}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {att.name}
                        </span>
                        <button
                          type="button"
                          className="gene-mini-btn del"
                          onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="chip-row">
              {(vibeModal.pickedElement
                ? PICKED_DOM_EXAMPLES
                : vibeModal.mode === 'evolve'
                  ? EVOLVE_EXAMPLES
                  : AGENT_EXAMPLES
              ).map((ex) => (
                <button
                  key={ex}
                  className="chip"
                  disabled={evolving || vibeAgentRunning}
                  onClick={() =>
                    setVibeModal((p) => ({
                      ...p,
                      prompt: ex,
                      useRea: ex.includes('분해') ? true : p.useRea,
                    }))
                  }
                >
                  {ex}
                </button>
              ))}
            </div>

            {/* Inline 1-Step BYOK Connect Panel — Auto Latest Model Discovery! */}
            {showKeyConnect && (
              <form
                onSubmit={handleQuickConnectKey}
                style={{
                  padding: 14,
                  borderRadius: 16,
                  background: 'var(--well-bg)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 650 }}>
                  1단계 AI 연결 — 최신 모델 자동 탐색 · OS 키체인 암호화 저장
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(Object.keys(QUICK_PROVIDER_LABELS) as Array<Exclude<LLMProvider, 'demo'>>).map((p) => (
                    <button
                      type="button"
                      key={p}
                      className={`pill-btn ${quickProvider === p ? 'active-mode' : ''}`}
                      style={{ height: 28, fontSize: 12 }}
                      onClick={() => {
                        setQuickProvider(p);
                        setQuickModel('auto');
                        setQuickApiKey('');
                        refreshQuickModels(p, undefined, p === 'ollama' ? quickOllamaUrl : undefined);
                      }}
                    >
                      {QUICK_PROVIDER_LABELS[p]}
                    </button>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <select
                    value={quickModel}
                    onChange={(e) => setQuickModel(e.target.value)}
                    className="glass-select"
                    style={{
                      flex: 1,
                      height: 34,
                      borderRadius: 999,
                      fontSize: 12.5,
                    }}
                  >
                    <option value="auto">
                      최신 모델 자동{quickRecommended ? ` (${quickRecommended})` : ''}
                    </option>
                    {quickModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  {quickProvider === 'ollama' && (
                    <input
                      className="url-input"
                      style={{ flex: 1.4, height: 34 }}
                      value={quickOllamaUrl}
                      onChange={(e) => setQuickOllamaUrl(e.target.value)}
                      onBlur={() => refreshQuickModels('ollama', undefined, quickOllamaUrl)}
                      placeholder="http://localhost:11434"
                    />
                  )}
                  {quickProvider !== 'ollama' && quickProvider !== 'antigravity' && (
                    <input
                      className="url-input"
                      style={{ flex: 1.4, height: 34 }}
                      type="password"
                      value={quickApiKey}
                      onChange={(e) => setQuickApiKey(e.target.value)}
                      onBlur={() => quickApiKey.trim() && refreshQuickModels(quickProvider, quickApiKey.trim())}
                      placeholder={quickProvider==='swann'?'Swann 구독 키 · swk_…':`${QUICK_PROVIDER_LABELS[quickProvider]} API Key 붙여넣기`}
                    />
                  )}
                  <button type="submit" className="pill-btn primary" style={{ height: 34 }}>
                    연결 & 실행
                  </button>
                </div>
                <select
                  value={quickStepModel ?? llmConfig?.stepModel ?? ''}
                  onChange={(e) => setQuickStepModel(e.target.value)}
                  className="glass-select"
                  title="에이전트가 클릭·입력을 정하는 단계에 쓸 모델. 가벼운 모델을 고르면 비용이 줄어듭니다."
                  style={{ height: 34, borderRadius: 999, fontSize: 12.5 }}
                >
                  <option value="">단계 판단 모델: 기본 모델과 같음</option>
                  {quickModels.map((m) => (
                    <option key={m} value={m}>단계 판단 모델: {m}</option>
                  ))}
                </select>
              </form>
            )}

            {/* 2-Step Visual Mockup & Mini-PRD Review Card */}
            {vibeModal.mode === 'evolve' && draftPlan && (
              <div
                style={{
                  padding: 14,
                  borderRadius: 18,
                  background: 'var(--well-bg)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 14 }}>미니 PRD · {draftPlan.title}</strong>
                    <span className="badge accent">slot: {draftPlan.targetSlot}</span>
                    {draftPlan.extendsGeneId && (
                      <span className="badge accent">기존 Gene 확장: {draftPlan.extendsGeneId}</span>
                    )}
                    {draftPlan.permissions.map((perm) => (
                      <span key={perm} className="badge">{perm}</span>
                    ))}
                  </div>
                  <button
                    className="gene-mini-btn"
                    onClick={() => setDraftPlan(null)}
                  >
                    닫기
                  </button>
                </div>

                <div style={{ fontSize: 12.5, color: 'var(--text)', lineHeight: 1.5 }}>
                  {draftPlan.summary}
                </div>

                {draftPlan.reaBlueprint && (
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 10,
                      background: 'rgba(99, 102, 241, 0.1)',
                      fontSize: 11.5,
                      color: 'var(--text)',
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 8,
                      alignItems: 'center',
                    }}
                  >
                    <strong>REA 사이트 분해 반영</strong>
                    <span>UI 요소 {draftPlan.reaBlueprint.uiFeatures.length}개</span>
                    <span>API {draftPlan.reaBlueprint.apiEndpoints.length}개</span>
                    <span>스크립트 {draftPlan.reaBlueprint.scriptCount}개</span>
                    <span className="badge accent">
                      {draftPlan.reaBlueprint.reaUsed ? 'REA 정적 JS 분석 완료' : 'DOM·리소스 블루프린트'}
                    </span>
                  </div>
                )}

                {draftPlan.behaviorSteps.length > 0 && (
                  <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--muted)', display: 'flex', flexDirection: 'column', gap: 3 }}>
                    {draftPlan.behaviorSteps.map((step, i) => (
                      <li key={i}>{step}</li>
                    ))}
                  </ol>
                )}

                {draftPlan.mockupHtml && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--muted)' }}>
                      시각 시안 프리뷰 (스크립트 차단 미리보기)
                    </div>
                    <iframe
                      title="Visual Mockup Preview"
                      sandbox=""
                      srcDoc={mockupSrcDoc(draftPlan.mockupHtml, draftPlan.targetSlot)}
                      style={{
                        width: '100%',
                        height: /rail/.test(draftPlan.targetSlot) ? 460 : /bar|strip/.test(draftPlan.targetSlot) ? 110 : 300,
                        border: '1px solid var(--border)',
                        borderRadius: 14,
                        background: 'transparent',
                      }}
                    />
                  </div>
                )}

                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="url-input"
                    style={{ height: 32, flex: 1, fontSize: 12 }}
                    value={planFeedback}
                    disabled={planning || evolving}
                    onChange={(e) => setPlanFeedback(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && planFeedback.trim()) {
                        e.preventDefault();
                        runPlan(planFeedback);
                      }
                    }}
                    placeholder="시안 수정 요청 (예: 하단 바 말고 우측 사이드바에 넣어줘)..."
                  />
                  <button
                    className="pill-btn"
                    style={{ height: 32, fontSize: 12 }}
                    disabled={planning || evolving || !planFeedback.trim()}
                    onClick={() => runPlan(planFeedback)}
                  >
                    {planning ? '수정 중...' : '↻ 시안 수정'}
                  </button>
                </div>
              </div>
            )}

            {/* Evolve Progress + Live Streaming Code Preview */}
            {vibeModal.mode === 'evolve' && progress && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div
                  style={{
                    padding: '10px 14px',
                    borderRadius: 12,
                    background:
                      progress.stage === 'error'
                        ? 'rgba(225, 29, 72, 0.10)'
                        : 'rgba(99, 102, 241, 0.10)',
                    border:
                      progress.stage === 'error'
                        ? '1px solid rgba(225, 29, 72, 0.30)'
                        : '1px solid rgba(99, 102, 241, 0.28)',
                    fontSize: 12.5,
                  }}
                >
                  <strong>[{progress.stage.toUpperCase()}]</strong> {progress.message}
                </div>
                {progress.streamPreview && (
                  <pre className="stream-preview">{progress.streamPreview}</pre>
                )}
              </div>
            )}

            {/* Web Agent Live Trace + Approval / Question Resolution */}
            {vibeModal.mode === 'agent' && (vibeAgentSteps.length > 0 || vibeAgentSummary || activeVibeJob) && (
              <div
                style={{
                  padding: 12,
                  borderRadius: 14,
                  background: 'var(--well-bg)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  maxHeight: 260,
                  overflowY: 'auto',
                  fontSize: 12.5,
                }}
              >
                {vibeAgentSteps.map((s) => (
                  <div key={s.step} style={{ display: 'flex', gap: 8 }}>
                    <span className="badge accent">#{s.step}</span>
                    <div>
                      <strong>{s.thought}</strong>
                      {s.detail && <div style={{ color: 'var(--muted)', fontSize: 11.5 }}>{s.detail}</div>}
                    </div>
                  </div>
                ))}
                {activeVibeJob && renderApprovalCard(activeVibeJob)}
                {activeVibeJob?.status === 'waiting_input' && (
                  <div className="session-question-card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div className="session-question-label">에이전트 질문</div>
                    <div>{activeVibeJob.pendingQuestion || '에이전트가 답변을 기다리고 있습니다.'}</div>
                    <form
                      style={{ display: 'flex', gap: 6 }}
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const reply = vibeReplyText.trim();
                        if (!reply) return;
                        setVibeReplyText('');
                        await window.emergent.web.replySession(activeVibeJob.id, reply);
                      }}
                    >
                      <input
                        className="url-input"
                        style={{ height: 30, flex: 1, fontSize: 12 }}
                        value={vibeReplyText}
                        onChange={(e) => setVibeReplyText(e.target.value)}
                        placeholder="답변을 입력하세요..."
                      />
                      <button type="submit" className="btn" style={{ height: 30, fontSize: 12 }} disabled={!vibeReplyText.trim()}>
                        답장 보내기
                      </button>
                    </form>
                  </div>
                )}
                {vibeAgentSummary && (
                  <div
                    style={{
                      marginTop: 4,
                      paddingTop: 8,
                      borderTop: '1px solid var(--border-subtle)',
                      whiteSpace: 'pre-wrap',
                      lineHeight: 1.5,
                    }}
                  >
                    {vibeAgentSummary}
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                {vibeModal.mode === 'evolve' ? t(locale, 'evolveHint') : t(locale, 'agentHint')}
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                {vibeAgentRunning ? (
                  <button
                    className="pill-btn danger"
                    onClick={() => {
                      if (activeVibeJob) void window.emergent.web.cancelBackgroundAgent(activeVibeJob.id);
                      else void window.emergent.web.stopAgent();
                    }}
                  >
                    {t(locale, 'stop')}
                  </button>
                ) : (
                  <button
                    className="pill-btn"
                    disabled={evolving || planning}
                    onClick={closeVibeModal}
                  >
                    {t(locale, 'close')}
                  </button>
                )}
                {vibeModal.mode === 'evolve' ? (
                  draftPlan ? (
                    <button
                      className="pill-btn primary"
                      disabled={evolving || planning}
                      onClick={() => runEvolution({ prompt: vibeModal.prompt, approvedPlan: draftPlan })}
                    >
                      {evolving ? t(locale, 'evolving') : '이 시안대로 구현하기'}
                    </button>
                  ) : (
                    <>
                      <button
                        className="pill-btn"
                        disabled={evolving || planning || !vibeModal.prompt.trim()}
                        onClick={() => runEvolution()}
                      >
                        {evolving ? t(locale, 'evolving') : '바로 구현'}
                      </button>
                      <button
                        className="pill-btn primary"
                        disabled={evolving || planning || !vibeModal.prompt.trim()}
                        onClick={() => runPlan()}
                      >
                        {planning ? '시안 · PRD 생성 중...' : '시안 · PRD 먼저 보기'}
                      </button>
                    </>
                  )
                ) : (
                  <>
                    <select
                      value={agentIntervalMin}
                      onChange={(e) => setAgentIntervalMin(Number(e.target.value))}
                      className="glass-select"
                      style={{
                        height: 34,
                        borderRadius: 999,
                        fontSize: 12,
                      }}
                      title="저장 시 자동 실행 주기"
                    >
                      <option value={0}>수동 실행</option>
                      <option value={15}>15분마다</option>
                      <option value={30}>30분마다</option>
                      <option value={60}>1시간마다</option>
                    </select>
                    <button
                      className="pill-btn"
                      disabled={vibeAgentRunning || !vibeModal.prompt.trim()}
                      onClick={handleSaveAgentGene}
                      title="이 웹 에이전트를 재사용/스케줄 가능한 Gene으로 브라우저에 영구 저장"
                    >
                      {t(locale, 'saveAgentGene')}
                    </button>
                    <button
                      className="pill-btn"
                      disabled={!vibeModal.prompt.trim()}
                      onClick={async () => {
                        const goal = vibeModal.prompt.trim();
                        if (!goal) return;
                        await window.emergent.web.startBackgroundAgent(goal, activeTab?.url, 8);
                        closeVibeModal();
                        setVibeModal((p) => ({ ...p, prompt: '' }));
                        showToast(`백그라운드 에이전트 시작: "${goal.slice(0, 32)}" (다른 탭에서 계속 작업 가능)`);
                      }}
                      title="현재 탭을 점유하지 않고 백그라운드에서 병렬 실행합니다"
                    >
                      백그라운드 실행{bgJobs.filter((j) => j.status === 'running').length > 0 ? ` (${bgJobs.filter((j) => j.status === 'running').length})` : ''}
                    </button>
                    <button
                      className="pill-btn primary"
                      disabled={vibeAgentRunning || !vibeModal.prompt.trim()}
                      onClick={runWebAgent}
                    >
                      {vibeAgentRunning ? t(locale, 'running') : t(locale, 'runNow')}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Cmd+K Command Palette (Built-in Actions + Open Tabs + Live Gene Commands) */}
      {commandPaletteOpen && (() => {
        const q = commandQuery.trim().toLowerCase();
        const cmdItems: Array<{ id: string; badge: string; label: string; run: () => void }> = [
          ...listRegisteredCommands().map((cmd) => ({
            id: `gene-cmd:${cmd.id}`,
            badge: `Gene · ${cmd.geneName.slice(0, 14)}`,
            label: cmd.label,
            run: () => {
              setCommandPaletteOpen(false);
              void cmd.run().catch((err) => showToast(`Command error: ${err instanceof Error ? err.message : String(err)}`));
            },
          })),
          {
            id: 'builtin:ask-agents',
            badge: 'AI',
            label: 'Ask agents (Evolve Browser / Web Agent)',
            run: () => {
              setCommandPaletteOpen(false);
              openEvolution(undefined, '', undefined, 'evolve');
            },
          },
          {
            id: 'builtin:dom-picker',
            badge: 'Web',
            label: 'Pick Web DOM Element (Cmd+Shift+D)',
            run: () => {
              setCommandPaletteOpen(false);
              void triggerDomPicker();
            },
          },
          {
            id: 'builtin:slot-picker',
            badge: 'UI',
            label: 'Pick Browser Shell Slot (Cmd+Shift+E)',
            run: () => {
              setCommandPaletteOpen(false);
              setInspectMode(true);
            },
          },
          {
            id: 'builtin:tab-groups',
            badge: 'Tabs',
            label: '탭 정리 · 사이트별 / 작업별 묶기 (Group tabs)',
            run: () => { setCommandPaletteOpen(false); layout.start(); },
          },
          {
            id: 'builtin:maker',
            badge: 'Build',
            label: '만들기 · 앱, 웹사이트, HTML 편집 (Build)',
            run: () => { setCommandPaletteOpen(false); openMaker(); },
          },
          {
            id: 'builtin:studio',
            badge: 'Studio',
            label: 'Open Evolution Studio (Genes · Emergence · MCP · Git)',
            run: () => {
              setCommandPaletteOpen(false);
              openStudioTab();
            },
          },
          {
            id: 'builtin:history',
            badge: 'History',
            label: t(locale, 'cmdOpenHistory'),
            run: () => {
              setCommandPaletteOpen(false);
              setHistoryOpen(true);
              void loadHistoryDrawer();
            },
          },
          {
            id: 'builtin:bookmarks-bar',
            badge: 'Bookmarks',
            label: t(locale, 'cmdToggleBookmarksBar'),
            run: () => {
              setCommandPaletteOpen(false);
              toggleBookmarksBar();
            },
          },
          {
            id: 'builtin:incognito',
            badge: 'Private',
            label: t(locale, 'cmdNewIncognito'),
            run: () => {
              setCommandPaletteOpen(false);
              void window.emergent.tabs.create(undefined, { incognito: true });
            },
          },
          {
            id: 'builtin:zoom-in',
            badge: 'Zoom',
            label: t(locale, 'cmdZoomIn'),
            run: () => {
              setCommandPaletteOpen(false);
              void handleZoom('in');
            },
          },
          {
            id: 'builtin:zoom-out',
            badge: 'Zoom',
            label: t(locale, 'cmdZoomOut'),
            run: () => {
              setCommandPaletteOpen(false);
              void handleZoom('out');
            },
          },
          {
            id: 'builtin:zoom-reset',
            badge: 'Zoom',
            label: t(locale, 'cmdZoomReset'),
            run: () => {
              setCommandPaletteOpen(false);
              void handleZoom('reset');
            },
          },
          {
            id: 'builtin:print',
            badge: 'Tab',
            label: t(locale, 'cmdPrint'),
            run: () => {
              setCommandPaletteOpen(false);
              if (activeTabId) void window.emergent.tabs.print(activeTabId);
            },
          },
          {
            id: 'builtin:save-pdf',
            badge: 'Tab',
            label: t(locale, 'cmdSavePdf'),
            run: () => {
              setCommandPaletteOpen(false);
              if (activeTabId) void window.emergent.tabs.savePdf(activeTabId);
            },
          },
          {
            id: 'builtin:devtools',
            badge: 'Dev',
            label: t(locale, 'cmdDevTools'),
            run: () => {
              setCommandPaletteOpen(false);
              if (activeTabId) void window.emergent.tabs.openDevTools(activeTabId);
            },
          },
          {
            id: 'builtin:rollback',
            badge: 'Git',
            label: 'Rollback to Previous Time Machine Snapshot',
            run: () => {
              setCommandPaletteOpen(false);
              void handleRollback();
            },
          },
          ...tabs.map((tab) => ({
            id: `tab:${tab.id}`,
            badge: tab.incognito ? t(locale, 'incognito') : 'Tab',
            label: `${tab.title || tab.url}`,
            run: () => {
              setCommandPaletteOpen(false);
              void window.emergent.tabs.activate(tab.id);
            },
          })),
        ]
          .filter((item) => !q || item.label.toLowerCase().includes(q) || item.badge.toLowerCase().includes(q))
          .slice(0, 14);
        const safeCmdIdx = cmdItems.length > 0 ? Math.min(cmdActiveIdx, cmdItems.length - 1) : 0;

        return (
          <div
            className="vibe-modal-backdrop"
            style={{ zIndex: 1150, alignItems: 'flex-start', paddingTop: 92 }}
            onClick={() => setCommandPaletteOpen(false)}
          >
            <div
              className="vibe-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Command Palette"
              style={{ maxWidth: 560, gap: 10 }}
              onClick={(e) => e.stopPropagation()}
            >
              <input
                className="url-input"
                autoFocus
                value={commandQuery}
                onChange={(e) => {
                  setCommandQuery(e.target.value);
                  setCmdActiveIdx(0);
                }}
                onKeyDown={(e) => {
                  if (cmdItems.length === 0) return;
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setCmdActiveIdx((prev) => (prev + 1) % cmdItems.length);
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setCmdActiveIdx((prev) => (prev <= 0 ? cmdItems.length - 1 : prev - 1));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    cmdItems[safeCmdIdx]?.run();
                  }
                }}
                placeholder={t(locale, 'cmdPlaceholder')}
              />
              <div style={{ maxHeight: 320, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                {cmdItems.length === 0 ? (
                  <div style={{ padding: 14, textAlign: 'center', color: 'var(--muted)', fontSize: 12.5 }}>
                    {t(locale, 'cmdEmpty')}
                  </div>
                ) : (
                  cmdItems.map((item, idx) => (
                    <button
                      key={item.id}
                      className={`omnibox-item ${safeCmdIdx === idx ? 'selected' : ''}`}
                      onMouseEnter={() => setCmdActiveIdx(idx)}
                      onClick={item.run}
                    >
                      <span style={{ fontWeight: 550, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {item.label}
                      </span>
                      <span className="badge">{item.badge}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Tab Right-Click Context Menu */}
      {tabContextMenu && (() => {
        const ctxTab = tabs.find((tb) => tb.id === tabContextMenu.tabId);
        if (!ctxTab) return null;
        const closeMenu = () => setTabContextMenu(null);
        return (
          <div className="tab-context-backdrop" onClick={closeMenu} onContextMenu={(e) => { e.preventDefault(); closeMenu(); }}>
            <div
              className="tab-context-menu"
              role="menu"
              style={{ left: tabContextMenu.x, top: tabContextMenu.y }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="tab-context-header">{ctxTab.title || ctxTab.url}</div>
              <button
                type="button"
                role="menuitem"
                className="tab-context-item"
                onClick={() => {
                  closeMenu();
                  void window.emergent.tabs.togglePin(ctxTab.id);
                }}
              >
                <span>{ctxTab.pinned ? t(locale, 'tabUnpin') : t(locale, 'tabPin')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="tab-context-item"
                onClick={() => {
                  closeMenu();
                  void window.emergent.tabs.duplicate(ctxTab.id);
                }}
              >
                <span>{t(locale, 'tabDuplicate')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="tab-context-item"
                onClick={() => {
                  closeMenu();
                  void window.emergent.tabs.toggleMute(ctxTab.id);
                }}
              >
                <span>{ctxTab.muted ? t(locale, 'tabUnmute') : t(locale, 'tabMute')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="tab-context-item"
                disabled={ctxTab.id === activeTabId && !splitTabId}
                onClick={() => {
                  closeMenu();
                  if (ctxTab.id === activeTabId && splitTabId) {
                    window.emergent.tabs.setSplit(null);
                  } else {
                    handleSplitToggle(ctxTab.id);
                  }
                }}
              >
                <span>{ctxTab.id === splitTabId ? t(locale, 'tabExitSplit') : t(locale, 'tabSplitWith')}</span>
              </button>
              <div className="tab-context-sep" />
              <button
                type="button"
                role="menuitem"
                className="tab-context-item"
                disabled={ctxTab.url.startsWith('emergent://')}
                onClick={() => {
                  closeMenu();
                  void window.emergent.tabs.print(ctxTab.id);
                }}
              >
                <span>{t(locale, 'tabPrint')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="tab-context-item"
                disabled={ctxTab.url.startsWith('emergent://')}
                onClick={async () => {
                  closeMenu();
                  const saved = await window.emergent.tabs.savePdf(ctxTab.id);
                  if (saved) showToast(`PDF 저장 완료: ${saved}`);
                }}
              >
                <span>{t(locale, 'tabSavePdf')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="tab-context-item"
                disabled={ctxTab.url.startsWith('emergent://')}
                onClick={() => {
                  closeMenu();
                  void window.emergent.tabs.openDevTools(ctxTab.id);
                }}
              >
                <span>{t(locale, 'tabDevTools')}</span>
              </button>
              <div className="tab-context-sep" />
              <button
                type="button"
                role="menuitem"
                className="tab-context-item danger"
                onClick={() => {
                  closeMenu();
                  void window.emergent.tabs.close(ctxTab.id);
                }}
              >
                <span>{t(locale, 'tabClose')}</span>
              </button>
            </div>
          </div>
        );
      })()}

      {/* Phase 2: Risk-Tiered Permission Gate Modal (Level 1 / 2) */}
      {permissionReq && (
        <div className="vibe-modal-backdrop" style={{ zIndex: 1200 }}>
          <div className="vibe-modal" role="dialog" aria-modal="true" aria-label={permissionReq.title} style={{ maxWidth: 540 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <strong style={{ fontSize: 16 }}>{permissionReq.title}</strong>
              <span className="badge danger">{t(locale, 'permRiskLevel')} {permissionReq.riskLevel}</span>
            </div>
            <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text)' }}>
              {permissionReq.description}
            </p>
            <pre
              style={{
                margin: 0,
                padding: 12,
                borderRadius: 12,
                background: 'rgba(15, 23, 42, 0.88)',
                color: '#e2e8f0',
                fontSize: 12,
                maxHeight: 200,
                overflow: 'auto',
                whiteSpace: 'pre-wrap',
              }}
            >
              {permissionReq.details}
            </pre>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                className="pill-btn danger"
                onClick={() => handlePermissionDecision('deny')}
              >
                {t(locale, 'permDeny')}
              </button>
              <button
                className="pill-btn"
                onClick={() => handlePermissionDecision('allow-once')}
              >
                {t(locale, 'permAllowOnce')}
              </button>
              {!permissionReq.oneTime && <button
                className="pill-btn primary"
                onClick={() => handlePermissionDecision('allow-always')}
              >
                {t(locale, 'permAllowAlways')}
              </button>}
            </div>
          </div>
        </div>
      )}

      {/* First-Run / Mac Control Permission & Swann Pairing Setup Guide Modal */}
      {macSetupOpen && (
        <div className="vibe-modal-backdrop" style={{ zIndex: 1180 }} onClick={() => setMacSetupOpen(false)}>
          <div
            className="vibe-modal"
            role="dialog"
            aria-modal="true"
            aria-label="맥 컨트롤 · 초기 권한 가이드"
            style={{ maxWidth: 560, gap: 12 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <strong style={{ fontSize: 16.5 }}>맥 컨트롤 · 스완 초기 설정 가이드</strong>
                <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 3 }}>
                  이 Mac에서 최초 1회만 허용하면 이후 브라우저를 업데이트하거나 재설치해도 설정을 다시 하지 않아도 돼요.
                </div>
              </div>
              <button className="pill-btn quiet" onClick={() => void refreshMacPerms()}>
                새로고침
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="card" style={{ padding: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: 13.5 }}>1. 화면 및 시스템 오디오 녹음</strong>
                    <span className={`badge ${macPerms?.screen ? 'accent' : 'danger'}`}>
                      {macPerms?.screen ? '허용됨 ✓' : '설정 필요'}
                    </span>
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.4 }}>
                    폰 실시간 화면 보기와 맥 앱 제어에 필수예요. 목록에서 <b>Swann Browser</b>를 켠 뒤
                    macOS가 묻는 <b>‘종료 및 다시 열기’</b>를 꼭 눌러 주세요.
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flexShrink: 0 }}>
                  <button
                    className="pill-btn primary"
                    onClick={() => void window.emergent.kant.openPermission('screen')}
                  >
                    설정 열기
                  </button>
                  {!macPerms?.screen && (
                    <button
                      className="pill-btn"
                      onClick={() => void window.emergent.kant.relaunch()}
                      title="권한 스위치를 켠 뒤 앱을 다시 시작해 적용합니다"
                    >
                      지금 재시작
                    </button>
                  )}
                </div>
              </div>

              <div className="card" style={{ padding: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: 13.5 }}>2. 손쉬운 사용 (Accessibility)</strong>
                    <span className={`badge ${macPerms?.accessibility ? 'accent' : 'danger'}`}>
                      {macPerms?.accessibility ? '허용됨 ✓' : '설정 필요'}
                    </span>
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.4 }}>
                    클릭·드래그·키보드 입력·UI 탐색으로 다른 맥 앱을 대신 조작할 때 필요해요.
                  </span>
                </div>
                <button
                  className="pill-btn primary"
                  style={{ flexShrink: 0 }}
                  onClick={() => void window.emergent.kant.openPermission('accessibility')}
                >
                  설정 열기
                </button>
              </div>

              <div className="card" style={{ padding: 12, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: 13.5 }}>3. 컴퓨터 제어 모드 &amp; Swann 앱 연결</strong>
                    <span className={`badge ${macPerms?.computerMode && macPerms?.linked ? 'accent' : ''}`}>
                      {macPerms?.computerMode ? '제어 켜짐' : '제어 꺼짐'} · {macPerms?.linked ? 'Swann 앱 연결됨' : 'QR 미연결'}
                    </span>
                  </div>
                  <span style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.4 }}>
                    메뉴나 상단 ⋯ 도구에서 컴퓨터 제어 모드와 절전 방지를 켜 두고, 아이폰 Swann QR과 연결하세요.
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  <button
                    className={`pill-btn ${computerMode ? 'active-mode' : ''}`}
                    onClick={() => {
                      void window.emergent.computer.setMode(!computerMode).then((next) => {
                        setComputerMode(next);
                        void refreshMacPerms();
                      });
                    }}
                  >
                    {computerMode ? '제어 끄기' : '제어 켜기'}
                  </button>
                  <button
                    className="pill-btn"
                    onClick={() => {
                      setMacSetupOpen(false);
                      void window.emergent.kant.link().then(() => void refreshMacPerms());
                    }}
                  >
                    QR 연결
                  </button>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 4 }}>
              <button
                className="pill-btn quiet"
                onClick={() => {
                  try {
                    localStorage.setItem('swann.macSetupDismissed', '1');
                  } catch {}
                  setMacSetupOpen(false);
                }}
              >
                다시 자동으로 안 띄우기
              </button>
              <button
                className="pill-btn primary"
                onClick={() => {
                  if (macPerms?.screen && macPerms?.accessibility) {
                    try {
                      localStorage.setItem('swann.macSetupDismissed', '1');
                    } catch {}
                  }
                  setMacSetupOpen(false);
                }}
              >
                확인
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};
