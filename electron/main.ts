import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { app, BrowserWindow, clipboard, ipcMain, Menu, session, shell, systemPreferences, WebContentsView } from 'electron';
import {
  checkForOpenSourceUpdate,
  commitSnapshot,
  detectEmergentHabits,
  dismissHabitSuggestion,
  EMERGENT_HOME,
  ensureStorageInitialized,
  evaluateWatchdogCrash,
  exportGeneBundle,
  getApiUsageSummary,
  getBlockedDomains,
  getGeneStorageValue,
  getLLMConfig,
  getResolvedApiKey,
  getTimeMachineHistory,
  getUpdateRepo,
  listMemory,
  loadAllGenes,
  loadShellOverride,
  recordHabitVisit,
  removeGene,
  removeMemory,
  resetApiUsage,
  resetShellOverride,
  resolveNonCollidingImportId,
  rollbackToSnapshot,
  runUpgradeGuard,
  saveGene,
  saveLLMConfig,
  saveMemory,
  searchMemory,
  setBlockedDomains,
  setGeneStorageValue,
  setUpdateRepo,
  toggleGene,
  listSecrets,
  saveSecret,
  removeSecret,
  revealSecret,
} from './store';
import { askResearch } from './ask-engine';
import { pairWithQR, research, startKantBridge } from './kant-bridge';
import { startAgentApi, getCliPermissionLevel, setCliPermissionLevel } from './agent-api';
import { draftAsMe, teach, editLine, personaStatus } from './persona';
import { isComputerMode, setComputerMode } from './computer-control';
import { assessGoal, consensusPlan, emergentPlan } from './plan-engine';
import { extractAttachment } from './attachments';
import {
  callLLM,
  classifyItems,
  createScheduledAgentGene,
  evolveGene,
  fetchAvailableModels,
  migrateGeneForUpgrade,
  planEvolution,
} from './llm';
import {
  addMcpServer,
  auditGeneBundle,
  callMcpTool,
  connectMcpServer,
  listAllMcpTools,
  listMcpServers,
  removeMcpServer,
  shutdownMcpHost,
} from './mcp-host';
import { deconstructSiteWithRea, shouldAutoUseRea } from './rea-deconstruct';
import { getProactiveSuggestionsWithAI } from './observer';
import {
  cancelDomPickerOnWebContents,
  describeElementAtPoint,
  inspectWebContents,
  isSensitiveDomain,
  maskSensitiveText,
  pickDomElementOnWebContents,
  runWebAgentLoop,
  stopWebAgent,
  urlMatchesPatterns,
} from './web-agent';
import type {
  AdBlockStatus,
  BackgroundAgentJob,
  BookmarkEntry,
  CompiledGene,
  DownloadItemInfo,
  DownloadNotice,
  EvolutionProgress,
  EvolutionRequest,
  GeneExportBundle,
  GeneManifest,
  UpdateInfo,
  HistoryEntry,
  LLMProvider,
  McpServerConfig,
  MemoryKind,
  PermissionDecision,
  PermissionRequest,
  SaveLLMConfigInput,
  TabInfo,
  ViewportBounds,
  WebAgentResult,
  WebAgentStep,
} from '../shared/types';

// Official brand name in macOS Menu Bar
app.setName('Swann Browser');

// Use Chromium's native macOS Metal compositor + VideoToolbox hardware video decoding
app.commandLine.appendSwitch('enable-smooth-scrolling');
if (process.platform === 'darwin') {
  app.commandLine.appendSwitch('enable-features', 'VideoToolboxVideoDecoder');
}

interface ManagedTab {
  info: TabInfo;
  view: WebContentsView | null;
  loadedUrl: string;
  lastActiveAt: number;
  injectedCssKeys: Map<string, string>;
  injectedJsVersions: Map<string, string>;
}

let isSafeMode = process.argv.includes('--safe-mode');
// Keep WebContentsView border radius at 0 so macOS CoreAnimation uses direct hardware video overlay (no offscreen 60fps alpha mask!)
const VIEW_BORDER_RADIUS = 0;
const MAX_LIVE_BACKGROUND_VIEWS = 5;
const PERMISSIONS_PATH = path.join(EMERGENT_HOME, 'permissions.json');
const SESSION_PATH = path.join(EMERGENT_HOME, 'session.json');
const HISTORY_PATH = path.join(EMERGENT_HOME, 'history.json');
const BOOKMARKS_PATH = path.join(EMERGENT_HOME, 'bookmarks.json');
const WATCHDOG_PATH = path.join(EMERGENT_HOME, 'watchdog.json');

interface WatchdogState {
  crashTimestamps: number[];
}

function readWatchdogState(): WatchdogState {
  try {
    if (fs.existsSync(WATCHDOG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(WATCHDOG_PATH, 'utf8')) as WatchdogState;
      if (Array.isArray(parsed.crashTimestamps)) return parsed;
    }
  } catch {
    // ignore
  }
  return { crashTimestamps: [] };
}

function recordCrashAndDecideRecovery(): { shouldRollback: boolean; enterSafeMode: boolean } {
  ensureStorageInitialized();
  const prev = readWatchdogState();
  const decision = evaluateWatchdogCrash(prev.crashTimestamps, Date.now(), lastGeneMutationAt);
  try {
    fs.writeFileSync(
      WATCHDOG_PATH,
      JSON.stringify({ crashTimestamps: decision.nextTimestamps }, null, 2),
      'utf8'
    );
  } catch {
    // ignore
  }
  return { shouldRollback: decision.shouldRollback, enterSafeMode: decision.enterSafeMode };
}

function clearWatchdogCrashes(): void {
  try {
    if (fs.existsSync(WATCHDOG_PATH)) fs.rmSync(WATCHDOG_PATH, { force: true });
  } catch {
    // ignore
  }
}

let mainWindow: BrowserWindow | null = null;
const tabs = new Map<string, ManagedTab>();
let tabOrder: string[] = [];
const closedTabsStack: Array<{ url: string; title: string }> = [];
let activeTabId = '';
let splitTabId: string | null = null;
let attachedTabId: string | null = null;
let attachedSplitTabId: string | null = null;
let viewportBounds: ViewportBounds = { x: 10, y: 94, width: 1200, height: 700 };
let lastAppliedBounds: ViewportBounds | null = null;
let lastAppliedSplitBounds: ViewportBounds | null = null;
let viewportVisible = true;
let lastGeneMutationAt = 0;
let tabsBroadcastTimer: NodeJS.Timeout | null = null;
let sessionSaveTimer: NodeJS.Timeout | null = null;

// Built-in Fast Network Ad & Tracker Blocker + Download Manager state
let adBlockEnabled = true;
let adBlockCount = 0;
let adBlockNotifyTimer: NodeJS.Timeout | null = null;
const downloadItems = new Map<string, DownloadItemInfo>();

const AD_BLOCK_HOSTS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'ads.youtube.com',
  'amazon-adsystem.com',
  'taboola.com',
  'outbrain.com',
  'criteo.com',
  'adnxs.com',
  'pubmatic.com',
  'rubiconproject.com',
  'scorecardresearch.com',
  'hotjar.com',
  'ads-twitter.com',
  'analytics.tiktok.com',
  'adroll.com',
  'moatads.com',
];

function isBlockedAdUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    for (const suffix of AD_BLOCK_HOSTS) {
      if (host === suffix || host.endsWith(`.${suffix}`)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isOAuthOrPopupWindow(url: string, disposition: string, features: string): boolean {
  if (disposition === 'new-window' && /width=|height=|popup/i.test(features || '')) return true;
  if (/accounts\.google\.com|kauth\.kakao\.com|nid\.naver\.com|appleid\.apple\.com|login\.microsoftonline\.com|auth0\.com|okta\.com|github\.com\/login\/oauth/i.test(url)) {
    return true;
  }
  return false;
}

function broadcastDownloads() {
  const list = Array.from(downloadItems.values())
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 30);
  mainWindow?.webContents.send('downloads:updated', list);
}

function broadcastAdBlockStatus(immediate = false) {
  const send = () => {
    adBlockNotifyTimer = null;
    mainWindow?.webContents.send('adblock:updated', {
      enabled: adBlockEnabled,
      blockedCount: adBlockCount,
    } satisfies AdBlockStatus);
  };
  if (immediate) {
    if (adBlockNotifyTimer) clearTimeout(adBlockNotifyTimer);
    send();
    return;
  }
  if (!adBlockNotifyTimer) {
    adBlockNotifyTimer = setTimeout(send, 400);
  }
}

interface PersistedSession {
  tabs: Array<{ url: string; title: string }>;
  activeIndex: number;
}

function saveSessionNow() {
  if (tabOrder.length === 0) return;
  try {
    ensureStorageInitialized();
    const list = tabOrder
      .map((id) => tabs.get(id)?.info)
      .filter((t): t is TabInfo => Boolean(t))
      .map((t) => ({ url: t.url, title: t.title }));
    const activeIndex = Math.max(0, tabOrder.indexOf(activeTabId));
    fs.writeFileSync(
      SESSION_PATH,
      JSON.stringify({ tabs: list, activeIndex } satisfies PersistedSession, null, 2),
      'utf8'
    );
  } catch {
    // ignore session write failure
  }
}

function scheduleSessionSave() {
  if (sessionSaveTimer) clearTimeout(sessionSaveTimer);
  sessionSaveTimer = setTimeout(() => {
    sessionSaveTimer = null;
    saveSessionNow();
  }, 500);
}

// --- Local History & Bookmarks (100% Local-First) ---

let historyCache: HistoryEntry[] | null = null;
function loadHistory(): HistoryEntry[] {
  if (historyCache) return historyCache;
  ensureStorageInitialized();
  if (!fs.existsSync(HISTORY_PATH)) return (historyCache = []);
  try {
    return (historyCache = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8')) as HistoryEntry[]);
  } catch {
    return (historyCache = []);
  }
}

function recordHistory(url: string, title: string) {
  if (!url || url.startsWith('emergent://')) return;
  const list = loadHistory();
  const existing = list.find((h) => h.url === url);
  if (existing) {
    existing.title = title || existing.title;
    existing.visitedAt = Date.now();
    existing.visitCount += 1;
  } else {
    list.unshift({ url, title: title || url, visitedAt: Date.now(), visitCount: 1 });
  }
  if (list.length > 500) list.length = 500;
  try {
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(list, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

function searchHistory(query: string): HistoryEntry[] {
  const q = query.trim().toLowerCase();
  const list = loadHistory();
  const filtered = q
    ? list.filter((h) => h.url.toLowerCase().includes(q) || h.title.toLowerCase().includes(q))
    : list;
  return filtered.sort((a, b) => b.visitedAt - a.visitedAt).slice(0, 8);
}

function loadBookmarks(): BookmarkEntry[] {
  ensureStorageInitialized();
  if (!fs.existsSync(BOOKMARKS_PATH)) return [];
  try {
    return JSON.parse(fs.readFileSync(BOOKMARKS_PATH, 'utf8')) as BookmarkEntry[];
  } catch {
    return [];
  }
}

function toggleBookmark(url: string, title: string): { bookmarked: boolean; bookmarks: BookmarkEntry[] } {
  const list = loadBookmarks();
  const idx = list.findIndex((b) => b.url === url);
  let bookmarked = false;
  if (idx >= 0) {
    list.splice(idx, 1);
  } else if (url && !url.startsWith('emergent://')) {
    list.unshift({ id: `bm-${Date.now().toString(36)}`, url, title: title || url, createdAt: Date.now() });
    bookmarked = true;
  }
  fs.writeFileSync(BOOKMARKS_PATH, JSON.stringify(list, null, 2), 'utf8');
  return { bookmarked, bookmarks: list };
}

function loadSavedSession(): PersistedSession | null {
  if (!fs.existsSync(SESSION_PATH)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(SESSION_PATH, 'utf8')) as PersistedSession;
    if (Array.isArray(parsed.tabs) && parsed.tabs.length > 0) return parsed;
  } catch {
    // ignore
  }
  return null;
}

// --- Phase 2: Risk-Tiered Permission Gate ---

const alwaysAllowedScopes = new Set<string>();
const pendingPermissions = new Map<string, (decision: PermissionDecision) => void>();

function loadPersistedPermissions() {
  ensureStorageInitialized();
  if (!fs.existsSync(PERMISSIONS_PATH)) return;
  try {
    const arr = JSON.parse(fs.readFileSync(PERMISSIONS_PATH, 'utf8')) as string[];
    arr.forEach((s) => alwaysAllowedScopes.add(s));
  } catch {
    // ignore
  }
}

function savePersistedPermissions() {
  ensureStorageInitialized();
  fs.writeFileSync(PERMISSIONS_PATH, JSON.stringify(Array.from(alwaysAllowedScopes), null, 2), 'utf8');
}

function requestUserPermission(req: Omit<PermissionRequest, 'id'>): Promise<PermissionDecision> {
  if (alwaysAllowedScopes.has(req.scopeKey)) {
    return Promise.resolve('allow-always');
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    return Promise.resolve('deny');
  }
  const id = `perm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return new Promise((resolve) => {
    pendingPermissions.set(id, (decision) => {
      if (decision === 'allow-always') {
        alwaysAllowedScopes.add(req.scopeKey);
        savePersistedPermissions();
      }
      resolve(decision);
    });
    mainWindow?.webContents.send('permission:request', { ...req, id } satisfies PermissionRequest);
  });
}

// --- Phase 2: Live Web Gene Injection Engine (in-memory cached so navigation NEVER blocks main process) ---

let cachedGenesMemory: CompiledGene[] | null = null;

async function getCachedGenes(forceReload = false): Promise<CompiledGene[]> {
  if (isSafeMode) return [];
  if (!forceReload && cachedGenesMemory) return cachedGenesMemory;
  cachedGenesMemory = await loadAllGenes();
  return cachedGenesMemory;
}

async function syncWebGenesForTab(tab: ManagedTab, allGenes?: CompiledGene[]) {
  if (!tab.view || tab.info.url.startsWith('emergent://')) return;
  const wc = tab.view.webContents;
  if (wc.isDestroyed()) return;

  const genes = isSafeMode ? [] : allGenes || (await getCachedGenes(false));
  const url = wc.getURL() || tab.info.url;
  const blocked = isSensitiveDomain(url, getBlockedDomains());
  const matching = blocked
    ? []
    : genes.filter(
        (g) => g.manifest.enabled && g.manifest.web && urlMatchesPatterns(url, g.manifest.web.urlPatterns)
      );
  const matchingIds = new Set(matching.map((g) => g.manifest.id));

  // Remove stale CSS and run JS cleanup functions from disabled/deleted/non-matching Web Genes live
  const staleIds = new Set<string>([
    ...Array.from(tab.injectedCssKeys.keys()),
    ...Array.from(tab.injectedJsVersions.keys()),
  ]);
  for (const geneId of staleIds) {
    if (!matchingIds.has(geneId)) {
      const cssKey = tab.injectedCssKeys.get(geneId);
      if (cssKey) {
        await wc.removeInsertedCSS(cssKey).catch(() => {});
        tab.injectedCssKeys.delete(geneId);
      }
      await wc
        .executeJavaScript(
          `try {
            if (window.__emergentWebGenes && typeof window.__emergentWebGenes[${JSON.stringify(geneId)}] === 'function') {
              window.__emergentWebGenes[${JSON.stringify(geneId)}]();
              delete window.__emergentWebGenes[${JSON.stringify(geneId)}];
            }
          } catch {}`,
          true
        )
        .catch(() => {});
      tab.injectedJsVersions.delete(geneId);
    }
  }

  // Inject matching Web Genes cleanly
  for (const g of matching) {
    const web = g.manifest.web!;
    const versionKey = `${g.manifest.updatedAt}`;

    if (web.css) {
      const prevKey = tab.injectedCssKeys.get(g.manifest.id);
      if (prevKey && tab.injectedJsVersions.get(g.manifest.id) !== versionKey) {
        await wc.removeInsertedCSS(prevKey).catch(() => {});
        tab.injectedCssKeys.delete(g.manifest.id);
      }
      if (!tab.injectedCssKeys.has(g.manifest.id)) {
        const key = await wc.insertCSS(web.css).catch(() => '');
        if (key) tab.injectedCssKeys.set(g.manifest.id, key);
      }
    }

    if (web.js && tab.injectedJsVersions.get(g.manifest.id) !== versionKey) {
      let host = 'unknown';
      try {
        host = new URL(url).hostname;
      } catch {
        // ignore
      }
      const decision = await requestUserPermission({
        riskLevel: 2,
        category: 'web-action',
        title: `Web Gene JS 실행 승인: ${g.manifest.name}`,
        description: `로그인된 웹사이트(${host})에 커스텀 JavaScript를 주입하려 합니다.`,
        details: web.js.slice(0, 600),
        scopeKey: `webjs:${g.manifest.id}:${host}`,
      });
      if (decision !== 'deny') {
        const wrapped = `try {
          window.__emergentWebGenes = window.__emergentWebGenes || {};
          if (typeof window.__emergentWebGenes[${JSON.stringify(g.manifest.id)}] === 'function') {
            try { window.__emergentWebGenes[${JSON.stringify(g.manifest.id)}](); } catch {}
          }
          const cleanup = (() => { ${web.js} })();
          window.__emergentWebGenes[${JSON.stringify(g.manifest.id)}] = typeof cleanup === 'function' ? cleanup : null;
        } catch (e) { console.error('[WebGene:${g.manifest.id}]', e); }`;
        await wc.executeJavaScript(wrapped, true).catch(() => {});
      }
    }

    tab.injectedJsVersions.set(g.manifest.id, versionKey);
  }
}

async function syncWebGenesAcrossAllTabs(preloaded?: CompiledGene[]) {
  const genes = preloaded || (await getCachedGenes(false));
  for (const tab of tabs.values()) {
    if (tab.view) {
      await syncWebGenesForTab(tab, genes);
    }
  }
}

// --- Core Tab & Viewport Management ---

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'emergent://newtab';
  if (trimmed.startsWith('emergent://')) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[\w-]+(\.[\w-]+)+/.test(trimmed) && !trimmed.includes(' ')) {
    return `https://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

function getTabsState() {
  return {
    tabs: tabOrder.map((id) => tabs.get(id)!.info),
    activeTabId,
    splitTabId,
  };
}

function scheduleBroadcastTabs(immediate = false, skipSessionSave = false) {
  if (!skipSessionSave) scheduleSessionSave();
  if (immediate) {
    if (tabsBroadcastTimer) {
      clearTimeout(tabsBroadcastTimer);
      tabsBroadcastTimer = null;
    }
    mainWindow?.webContents.send('tabs:updated', getTabsState());
    return;
  }
  if (tabsBroadcastTimer) return;
  tabsBroadcastTimer = setTimeout(() => {
    tabsBroadcastTimer = null;
    mainWindow?.webContents.send('tabs:updated', getTabsState());
  }, 16);
}

async function broadcastGenes() {
  const genes = await getCachedGenes(true);
  mainWindow?.webContents.send('genes:updated', genes);
  await syncWebGenesAcrossAllTabs(genes);
}

function broadcastShellOverride() {
  const override = isSafeMode ? null : loadShellOverride();
  mainWindow?.webContents.send('shell:updated', override);
}

function boundsEqual(a: ViewportBounds | null, b: ViewportBounds): boolean {
  return Boolean(a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

function detachSplitView() {
  if (!mainWindow || !attachedSplitTabId) return;
  const prev = tabs.get(attachedSplitTabId);
  if (prev?.view && attachedSplitTabId !== attachedTabId) {
    try {
      mainWindow.contentView.removeChildView(prev.view);
      prev.view.webContents.setBackgroundThrottling(true);
    } catch {
      // ignore
    }
  }
  attachedSplitTabId = null;
  lastAppliedSplitBounds = null;
}

function detachCurrentView() {
  detachSplitView();
  if (!mainWindow || !attachedTabId) return;
  const prev = tabs.get(attachedTabId);
  if (prev?.view) {
    try {
      mainWindow.contentView.removeChildView(prev.view);
      prev.view.webContents.setBackgroundThrottling(true);
    } catch {
      // ignore
    }
  }
  attachedTabId = null;
  lastAppliedBounds = null;
}

function trimBackgroundViews() {
  const liveBackground = Array.from(tabs.values())
    .filter((t) => t.view && t.info.id !== activeTabId && t.info.id !== splitTabId)
    .sort((a, b) => a.lastActiveAt - b.lastActiveAt);

  while (liveBackground.length > MAX_LIVE_BACKGROUND_VIEWS) {
    const victim = liveBackground.shift();
    if (!victim?.view) continue;
    try {
      victim.view.webContents.close();
    } catch {
      // ignore
    }
    victim.view = null;
    victim.loadedUrl = '';
    victim.injectedCssKeys.clear();
    victim.injectedJsVersions.clear();
    victim.info.loading = false;
  }
}

function syncActiveView() {
  if (!mainWindow) return;

  const active = tabs.get(activeTabId);
  const isInternal = !active || active.info.url.startsWith('emergent://');
  const shouldShow = Boolean(active && viewportVisible && !isInternal);

  if (!shouldShow) {
    detachCurrentView();
    return;
  }

  const splitTab =
    splitTabId && splitTabId !== activeTabId
      ? tabs.get(splitTabId)
      : undefined;
  const hasSplit = Boolean(splitTab && !splitTab.info.url.startsWith('emergent://') && viewportBounds.width >= 600);

  const view = ensureTabView(active!);
  if (active!.loadedUrl !== active!.info.url && !active!.info.loading) {
    active!.loadedUrl = active!.info.url;
    view.webContents.loadURL(active!.info.url).catch(() => {});
  }

  if (attachedTabId !== activeTabId) {
    detachCurrentView();
    mainWindow.contentView.addChildView(view);
    view.setBorderRadius(VIEW_BORDER_RADIUS);
    view.webContents.setBackgroundThrottling(false);
    attachedTabId = activeTabId;
    active!.lastActiveAt = Date.now();
    trimBackgroundViews();
  }

  if (!hasSplit) {
    detachSplitView();
    const nextBounds: ViewportBounds = {
      x: Math.round(viewportBounds.x),
      y: Math.round(viewportBounds.y),
      width: Math.max(0, Math.round(viewportBounds.width)),
      height: Math.max(0, Math.round(viewportBounds.height)),
    };
    if (!boundsEqual(lastAppliedBounds, nextBounds)) {
      view.setBounds(nextBounds);
      lastAppliedBounds = nextBounds;
    }
    return;
  }

  // Side-by-side Split View (left = activeTab, right = splitTab, 8px gap)
  const gap = 8;
  const leftW = Math.floor((viewportBounds.width - gap) / 2);
  const rightW = Math.max(0, Math.round(viewportBounds.width) - leftW - gap);
  const leftBounds: ViewportBounds = {
    x: Math.round(viewportBounds.x),
    y: Math.round(viewportBounds.y),
    width: Math.max(0, leftW),
    height: Math.max(0, Math.round(viewportBounds.height)),
  };
  const rightBounds: ViewportBounds = {
    x: Math.round(viewportBounds.x) + leftW + gap,
    y: Math.round(viewportBounds.y),
    width: rightW,
    height: Math.max(0, Math.round(viewportBounds.height)),
  };

  const splitView = ensureTabView(splitTab!);
  if (splitTab!.loadedUrl !== splitTab!.info.url && !splitTab!.info.loading) {
    splitTab!.loadedUrl = splitTab!.info.url;
    splitView.webContents.loadURL(splitTab!.info.url).catch(() => {});
  }
  if (attachedSplitTabId !== splitTab!.info.id) {
    detachSplitView();
    mainWindow.contentView.addChildView(splitView);
    splitView.setBorderRadius(VIEW_BORDER_RADIUS);
    splitView.webContents.setBackgroundThrottling(false);
    attachedSplitTabId = splitTab!.info.id;
    splitTab!.lastActiveAt = Date.now();
  }

  if (!boundsEqual(lastAppliedBounds, leftBounds)) {
    view.setBounds(leftBounds);
    lastAppliedBounds = leftBounds;
  }
  if (!boundsEqual(lastAppliedSplitBounds, rightBounds)) {
    splitView.setBounds(rightBounds);
    lastAppliedSplitBounds = rightBounds;
  }
}

function attachViewEvents(id: string, view: WebContentsView) {
  const wc = view.webContents;

  const updateMeta = () => {
    const tab = tabs.get(id);
    if (!tab) return;
    const nextUrl = wc.getURL() || tab.info.url;
    tab.info.url = nextUrl;
    tab.loadedUrl = nextUrl;
    tab.info.title = wc.getTitle() || nextUrl;
    tab.info.canGoBack = wc.navigationHistory.canGoBack();
    tab.info.canGoForward = wc.navigationHistory.canGoForward();
    scheduleBroadcastTabs();
  };

  wc.on('did-start-loading', () => {
    const tab = tabs.get(id);
    if (!tab) return;
    tab.info.loading = true;
    scheduleBroadcastTabs();
  });

  wc.on('did-stop-loading', () => {
    const tab = tabs.get(id);
    if (!tab) return;
    tab.info.loading = false;
    updateMeta();
  });

  wc.on('did-finish-load', () => {
    const tab = tabs.get(id);
    if (!tab) return;
    const loadedUrl = wc.getURL() || tab.info.url;
    recordHistory(loadedUrl, wc.getTitle() || tab.info.title);
    if (loadedUrl && /^https?:\/\//i.test(loadedUrl) && !isSensitiveDomain(loadedUrl, getBlockedDomains())) {
      try {
        const host = new URL(loadedUrl).hostname;
        const suggestion = recordHabitVisit(host);
        if (suggestion) {
          mainWindow?.webContents.send('habits:suggestion', suggestion);
        }
      } catch {
        // ignore invalid URL
      }
    }
    tab.injectedCssKeys.clear();
    tab.injectedJsVersions.clear();
    syncWebGenesForTab(tab).catch(() => {});
  });

  wc.on('did-navigate-in-page', () => {
    updateMeta();
    const tab = tabs.get(id);
    if (tab) syncWebGenesForTab(tab).catch(() => {});
  });

  wc.on('page-title-updated', (_e, title) => {
    const tab = tabs.get(id);
    if (!tab || tab.info.title === title) return;
    tab.info.title = title;
    scheduleBroadcastTabs();
  });

  wc.on('did-navigate', updateMeta);

  wc.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // -3 is ERR_ABORTED (normal on redirects/SPA)
    const tab = tabs.get(id);
    if (tab) {
      tab.info.loading = false;
      scheduleBroadcastTabs();
    }
    console.warn(`[WebView] Failed to load ${validatedURL}: ${errorDescription} (${errorCode})`);
  });

  wc.on('page-favicon-updated', (_e, favicons) => {
    const tab = tabs.get(id);
    if (!tab || !favicons[0] || tab.info.favicon === favicons[0]) return;
    tab.info.favicon = favicons[0];
    scheduleBroadcastTabs();
  });

  wc.on('media-started-playing', () => {
    const tab = tabs.get(id);
    if (!tab) return;
    tab.info.audible = true;
    scheduleBroadcastTabs();
  });

  wc.on('media-paused', () => {
    const tab = tabs.get(id);
    if (!tab) return;
    tab.info.audible = false;
    scheduleBroadcastTabs();
  });

  wc.setWindowOpenHandler(({ url, disposition, features }) => {
    // Allow OAuth/login/payment popups as real child windows so window.opener works natively!
    if (isOAuthOrPopupWindow(url, disposition, features)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
          },
        },
      };
    }
    createTab(url);
    return { action: 'deny' };
  });

  // Native Right-Click Context Menu on every webpage (with AI Element Evolve!)
  wc.on('context-menu', (_e, params) => {
    const items: Electron.MenuItemConstructorOptions[] = [
      {
        label: '이 요소 AI로 개조하기 (Ask agents)',
        click: async () => {
          const picked = await describeElementAtPoint(wc, params.x, params.y);
          if (picked) {
            mainWindow?.webContents.send('web:contextEvolve', picked);
          }
        },
      },
      { type: 'separator' },
    ];

    if (params.linkURL) {
      items.push(
        { label: '새 탭에서 링크 열기', click: () => createTab(params.linkURL) },
        { label: '링크 주소 복사', click: () => clipboard.writeText(params.linkURL) },
        { type: 'separator' }
      );
    }
    if (params.selectionText) {
      items.push({ label: '복사', role: 'copy' });
    }
    if (params.isEditable) {
      items.push({ label: '붙여넣기', role: 'paste' });
    }
    items.push(
      { label: '뒤로', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: '앞으로', enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
      { label: '새로고침', click: () => wc.reload() },
      { type: 'separator' },
      { label: '요소 검사 (DevTools)', click: () => wc.inspectElement(params.x, params.y) }
    );

    Menu.buildFromTemplate(items).popup({ window: mainWindow || undefined });
  });
}

function ensureTabView(tab: ManagedTab): WebContentsView {
  if (tab.view) return tab.view;
  const view = new WebContentsView({
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: true,
      spellcheck: false,
    },
  });
  view.setBackgroundColor('#ffffff');
  view.setBorderRadius(VIEW_BORDER_RADIUS);
  tab.view = view;
  attachViewEvents(tab.info.id, view);
  return view;
}

function createTab(
  rawUrl = 'emergent://newtab',
  presetTitle?: string,
  opts?: { lazy?: boolean; activate?: boolean }
): TabInfo {
  const id = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const url = normalizeUrl(rawUrl);
  const title =
    presetTitle ||
    (url === 'emergent://studio'
      ? '진화 스튜디오'
      : url === 'emergent://newtab'
        ? '새 탭'
        : url);

  const shouldActivate = opts?.activate ?? true;
  const isLazy = opts?.lazy ?? false;

  const tab: ManagedTab = {
    info: {
      id,
      url,
      title,
      loading: false,
      canGoBack: false,
      canGoForward: false,
    },
    view: null,
    loadedUrl: '',
    lastActiveAt: Date.now(),
    injectedCssKeys: new Map(),
    injectedJsVersions: new Map(),
  };

  tabs.set(id, tab);
  tabOrder.push(id);
  if (shouldActivate) activeTabId = id;

  if (!isLazy && !url.startsWith('emergent://')) {
    const view = ensureTabView(tab);
    tab.loadedUrl = url;
    view.webContents.loadURL(url).catch(() => {});
  }

  syncActiveView();
  scheduleBroadcastTabs(true);
  return tab.info;
}

function navigateTab(id: string, rawUrl: string) {
  const tab = tabs.get(id);
  if (!tab) return;
  const url = normalizeUrl(rawUrl);
  tab.info.url = url;
  tab.lastActiveAt = Date.now();

  if (url.startsWith('emergent://')) {
    tab.info.title = url === 'emergent://studio' ? '진화 스튜디오' : '새 탭';
    tab.info.loading = false;
    syncActiveView();
    scheduleBroadcastTabs(true);
    return;
  }

  const view = ensureTabView(tab);
  tab.loadedUrl = url;
  syncActiveView();
  view.webContents.loadURL(url).catch(() => {});
  scheduleBroadcastTabs(true);
}

function closeTab(id: string) {
  const tab = tabs.get(id);
  if (!tab) return;
  if (!tab.info.url.startsWith('emergent://')) {
    closedTabsStack.push({ url: tab.info.url, title: tab.info.title });
    if (closedTabsStack.length > 20) closedTabsStack.shift();
  }
  if (attachedTabId === id) {
    detachCurrentView();
  }
  if (splitTabId === id) {
    detachSplitView();
    splitTabId = null;
  }
  if (tab.view) {
    try {
      tab.view.webContents.close();
    } catch {
      // ignore
    }
  }
  tabs.delete(id);
  tabOrder = tabOrder.filter((t) => t !== id);

  if (tabOrder.length === 0) {
    createTab('emergent://newtab');
    return;
  }
  if (activeTabId === id) {
    activeTabId = tabOrder[tabOrder.length - 1];
  }
  syncActiveView();
  scheduleBroadcastTabs(true);
}

function installApplicationMenu() {
  const sendShortcut = (
    action: 'focus-url' | 'find' | 'slot-picker' | 'dom-picker' | 'ask-agents' | 'command-palette'
  ) => {
    mainWindow?.webContents.send('system:shortcut', action);
  };

  const tabSwitchItems: Electron.MenuItemConstructorOptions[] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(
    (num) => ({
      label: `탭 ${num}로 이동`,
      accelerator: `CmdOrCtrl+${num}`,
      click: () => {
        const idx = num === 9 ? tabOrder.length - 1 : num - 1;
        const targetId = tabOrder[idx];
        if (targetId && tabs.has(targetId)) {
          activeTabId = targetId;
          syncActiveView();
          scheduleBroadcastTabs(true);
        }
      },
    })
  );

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: 'Swann Browser',
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { label: 'KANT 연결 (아이폰으로 QR 찍기)…', click: () => void pairWithQR() },
              { id: 'computer-mode', label: '컴퓨터 제어 모드 (KANT에서 파일·셸 사용)', type: 'checkbox' as const, checked: isComputerMode(), click: (m: Electron.MenuItem) => setComputerMode(m.checked) },
              {
                label: '터미널 에이전트(swann CLI) 권한',
                submenu: [
                  { label: '민감한 동작마다 묻기', type: 'radio' as const, checked: getCliPermissionLevel() === 'ask', click: () => setCliPermissionLevel('ask') },
                  { label: '모두 허용 (벤치마크용, 앱을 끄면 꺼짐)', type: 'radio' as const, checked: getCliPermissionLevel() === 'allow-all', click: () => setCliPermissionLevel('allow-all') },
                ],
              },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: '파일',
      submenu: [
        { label: '새 탭', accelerator: 'CmdOrCtrl+T', click: () => createTab('emergent://newtab') },
        {
          label: '닫은 탭 다시 열기',
          accelerator: 'CmdOrCtrl+Shift+T',
          click: () => {
            const last = closedTabsStack.pop();
            if (last) createTab(last.url, last.title);
          },
        },
        { label: '탭 닫기', accelerator: 'CmdOrCtrl+W', click: () => activeTabId && closeTab(activeTabId) },
        { label: '주소창 포커스', accelerator: 'CmdOrCtrl+L', click: () => sendShortcut('focus-url') },
        { type: 'separator' },
        { label: '페이지 내 찾기', accelerator: 'CmdOrCtrl+F', click: () => sendShortcut('find') },
        { type: 'separator' },
        {
          label: '확대',
          accelerator: 'CmdOrCtrl+=',
          click: () => {
            const wc = tabs.get(activeTabId)?.view?.webContents;
            if (wc) wc.setZoomLevel(Math.min(3, wc.getZoomLevel() + 0.5));
          },
        },
        {
          label: '축소',
          accelerator: 'CmdOrCtrl+-',
          click: () => {
            const wc = tabs.get(activeTabId)?.view?.webContents;
            if (wc) wc.setZoomLevel(Math.max(-3, wc.getZoomLevel() - 0.5));
          },
        },
        {
          label: '실제 크기',
          accelerator: 'CmdOrCtrl+0',
          click: () => tabs.get(activeTabId)?.view?.webContents.setZoomLevel(0),
        },
      ],
    },
    {
      label: '편집',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '탐색',
      submenu: [
        {
          label: '뒤로',
          accelerator: 'CmdOrCtrl+[',
          click: () => tabs.get(activeTabId)?.view?.webContents.navigationHistory.goBack(),
        },
        {
          label: '앞으로',
          accelerator: 'CmdOrCtrl+]',
          click: () => tabs.get(activeTabId)?.view?.webContents.navigationHistory.goForward(),
        },
        {
          label: '새로고침',
          accelerator: 'CmdOrCtrl+R',
          click: () => tabs.get(activeTabId)?.view?.webContents.reload(),
        },
        { type: 'separator' },
        ...tabSwitchItems,
      ],
    },
    {
      label: '진화 (Evolve)',
      submenu: [
        { label: '커맨드 팔레트 (Command Palette)', accelerator: 'CmdOrCtrl+K', click: () => sendShortcut('command-palette') },
        { label: 'Ask agents 열기', accelerator: 'CmdOrCtrl+Shift+A', click: () => sendShortcut('ask-agents') },
        { label: '웹페이지 요소 찍어 개조 (DOM Picker)', accelerator: 'CmdOrCtrl+Shift+D', click: () => sendShortcut('dom-picker') },
        { label: '브라우저 슬롯 선택', accelerator: 'CmdOrCtrl+Shift+E', click: () => sendShortcut('slot-picker') },
        { type: 'separator' },
        { label: '진화 스튜디오 열기', click: () => createTab('emergent://studio') },
        {
          label: '개발자 도구 (Shell DevTools)',
          accelerator: 'Alt+CmdOrCtrl+I',
          click: () => mainWindow?.webContents.openDevTools({ mode: 'detach' }),
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  ensureStorageInitialized();
  loadPersistedPermissions();
  installApplicationMenu();

  mainWindow = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 17 },
    // Opaque native window avoids macOS WindowServer 60fps desktop-blur recompositing behind video playback
    backgroundColor: '#f6f6f6',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  // Tier 0 Crash & Hang Watchdog (auto-rollback on mutation crash or 2x crash loop; Safe Mode on 3x)
  let stabilityTimer: NodeJS.Timeout | null = null;
  let unresponsiveTimer: NodeJS.Timeout | null = null;

  mainWindow.webContents.on('did-finish-load', () => {
    if (stabilityTimer) clearTimeout(stabilityTimer);
    stabilityTimer = setTimeout(() => {
      clearWatchdogCrashes();
    }, 20_000);
  });

  const recoverFromRendererFailure = async (reason: string) => {
    console.error('[Tier 0 Watchdog] Renderer failure:', reason);
    const { shouldRollback, enterSafeMode } = recordCrashAndDecideRecovery();
    let notice = '';
    if (enterSafeMode) {
      isSafeMode = true;
      rollbackToSnapshot();
      lastGeneMutationAt = 0;
      notice = 'Tier 0 워치독이 연속 크래시를 감지해 직전 스냅샷 복구 후 Safe Mode로 전환했습니다.';
    } else if (shouldRollback) {
      rollbackToSnapshot();
      lastGeneMutationAt = 0;
      notice = 'Tier 0 워치독이 렌더러 이상을 감지해 직전 안정 스냅샷으로 자동 복구했습니다.';
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      await loadShellUrl(mainWindow);
      if (notice) {
        mainWindow.webContents.once('did-finish-load', () => {
          mainWindow?.webContents.send('system:rollbackNotice', notice);
        });
      }
    }
  };

  mainWindow.webContents.on('render-process-gone', async (_event, details) => {
    if (details.reason === 'clean-exit') return;
    await recoverFromRendererFailure(details.reason);
  });

  mainWindow.on('unresponsive', () => {
    if (unresponsiveTimer) clearTimeout(unresponsiveTimer);
    unresponsiveTimer = setTimeout(() => {
      void recoverFromRendererFailure('renderer-unresponsive-12s');
    }, 12_000);
  });

  mainWindow.on('responsive', () => {
    if (unresponsiveTimer) {
      clearTimeout(unresponsiveTimer);
      unresponsiveTimer = null;
    }
  });

  // macOS trackpad 2-finger horizontal swipe for Back / Forward
  mainWindow.on('swipe', (_event, direction) => {
    const wc = tabs.get(activeTabId)?.view?.webContents;
    if (!wc || wc.isDestroyed()) return;
    if (direction === 'left' && wc.navigationHistory.canGoBack()) {
      wc.navigationHistory.goBack();
    } else if (direction === 'right' && wc.navigationHistory.canGoForward()) {
      wc.navigationHistory.goForward();
    }
  });

  loadShellUrl(mainWindow);

  if (tabOrder.length === 0) {
    const saved = loadSavedSession();
    if (saved && saved.tabs.length > 0) {
      saved.tabs.forEach((t, idx) => {
        const isActive = idx === Math.min(saved.activeIndex, saved.tabs.length - 1);
        createTab(t.url, t.title, { lazy: !isActive, activate: isActive });
      });
    } else {
      createTab('https://react.dev', 'React Docs', { lazy: true, activate: false });
      createTab('https://www.electronjs.org/docs/latest', 'Electron Docs', { lazy: true, activate: false });
      createTab('https://deepmind.google', 'Google DeepMind', { lazy: true, activate: false });
      createTab('https://news.ycombinator.com', 'Hacker News', { lazy: true, activate: false });
      createTab('emergent://newtab', '새 탭', { activate: true });
    }
  }
}

async function loadShellUrl(win: BrowserWindow) {
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    await win.loadURL(devUrl);
  } else {
    await win.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

function registerIpcHandlers() {
  ipcMain.handle('tabs:list', () => getTabsState());
  ipcMain.handle('tabs:create', (_e, url?: string) => createTab(url));
  ipcMain.handle('tabs:activate', (_e, id: string) => {
    const tab = tabs.get(id);
    if (!tab) return;
    activeTabId = id;
    tab.lastActiveAt = Date.now();
    syncActiveView();
    scheduleBroadcastTabs(true);
  });
  ipcMain.handle('tabs:close', (_e, id: string) => closeTab(id));
  ipcMain.handle('tabs:reopenClosed', () => {
    const last = closedTabsStack.pop();
    return last ? createTab(last.url, last.title) : null;
  });
  ipcMain.handle('tabs:navigate', (_e, id: string, url: string) => navigateTab(id, url));
  ipcMain.handle('tabs:goBack', (_e, id: string) => {
    tabs.get(id)?.view?.webContents.navigationHistory.goBack();
  });
  ipcMain.handle('tabs:goForward', (_e, id: string) => {
    tabs.get(id)?.view?.webContents.navigationHistory.goForward();
  });
  ipcMain.handle('tabs:reload', (_e, id: string) => {
    tabs.get(id)?.view?.webContents.reload();
  });
  ipcMain.handle('tabs:setZoom', (_e, delta: 'in' | 'out' | 'reset') => {
    const wc = tabs.get(activeTabId)?.view?.webContents;
    if (!wc) return 0;
    const next =
      delta === 'reset'
        ? 0
        : delta === 'in'
          ? Math.min(3, wc.getZoomLevel() + 0.5)
          : Math.max(-3, wc.getZoomLevel() - 0.5);
    wc.setZoomLevel(next);
    return next;
  });
  ipcMain.handle('tabs:reorder', (_e, fromId: string, toId: string) => {
    const fromIdx = tabOrder.indexOf(fromId);
    const toIdx = tabOrder.indexOf(toId);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;
    const [moved] = tabOrder.splice(fromIdx, 1);
    tabOrder.splice(toIdx, 0, moved);
    scheduleBroadcastTabs(true);
  });
  ipcMain.handle('tabs:togglePin', (_e, id: string) => {
    const tab = tabs.get(id);
    if (!tab) return;
    tab.info.pinned = !tab.info.pinned;
    // Keep pinned tabs sorted to the left
    const pinned = tabOrder.filter((tid) => tabs.get(tid)?.info.pinned);
    const unpinned = tabOrder.filter((tid) => !tabs.get(tid)?.info.pinned);
    tabOrder = [...pinned, ...unpinned];
    scheduleBroadcastTabs(true);
  });
  ipcMain.handle('tabs:toggleMute', (_e, id: string) => {
    const tab = tabs.get(id);
    if (!tab) return;
    const nextMuted = !tab.info.muted;
    tab.info.muted = nextMuted;
    if (tab.view?.webContents && !tab.view.webContents.isDestroyed()) {
      tab.view.webContents.setAudioMuted(nextMuted);
    }
    scheduleBroadcastTabs(true);
  });
  ipcMain.handle('tabs:duplicate', (_e, id: string) => {
    const tab = tabs.get(id);
    if (!tab) return null;
    return createTab(tab.info.url, tab.info.title);
  });
  ipcMain.handle('tabs:setSplit', (_e, tabId: string | null) => {
    splitTabId = tabId && tabs.has(tabId) && tabId !== activeTabId ? tabId : null;
    syncActiveView();
    scheduleBroadcastTabs(true);
  });

  // Touch ID로 잠금 해제, 5분간 유지. shortcut: Touch ID 없는 기기는 잠금 없이 통과(앱 수준 잠금일 뿐, 파일 암호화 키와는 별개)
  let vaultUnlockedUntil = 0;
  const unlockVault = async () => {
    if (Date.now() < vaultUnlockedUntil) return true;
    if (process.platform === 'darwin' && systemPreferences.canPromptTouchID()) {
      try { await systemPreferences.promptTouchID('보관함의 비밀번호·API 키를 사용합니다'); } catch { return false; }
    }
    vaultUnlockedUntil = Date.now() + 5 * 60_000;
    return true;
  };
  ipcMain.handle('vault:list', () => listSecrets());
  ipcMain.handle('vault:save', (_e, entry) => saveSecret(entry));
  ipcMain.handle('vault:remove', async (_e, id: string) => { if (await unlockVault()) removeSecret(id); });
  // 클립보드 복사: 30초 뒤 (아직 그 값이면) 비운다
  ipcMain.handle('vault:copy', async (_e, id: string, field?: 'secret' | 'username') => {
    if (!(await unlockVault())) return;
    const v = revealSecret(id, field);
    if (!v) return;
    clipboard.writeText(v);
    setTimeout(async () => { if ((await clipboard.readText()) === v) clipboard.clear(); }, 30000);
  });
  // 현재 페이지의 커서 있는 입력칸에 바로 입력 (값은 렌더러를 거치지 않음)
  ipcMain.handle('vault:fill', async (_e, id: string, field?: 'secret' | 'username') => {
    if (!(await unlockVault())) return false;
    const wc = tabs.get(activeTabId)?.view?.webContents;
    const v = revealSecret(id, field);
    if (!wc || !v) return false;
    wc.focus();
    wc.insertText(v);
    return true;
  });
  ipcMain.handle('downloads:list', () =>
    Array.from(downloadItems.values()).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 30)
  );
  ipcMain.handle('downloads:open', async (_e, id: string) => {
    const item = downloadItems.get(id);
    if (item?.savePath) await shell.openPath(item.savePath);
  });
  ipcMain.handle('downloads:showInFolder', (_e, id: string) => {
    const item = downloadItems.get(id);
    if (item?.savePath) shell.showItemInFolder(item.savePath);
  });
  ipcMain.handle('downloads:clear', () => {
    for (const [id, item] of downloadItems.entries()) {
      if (item.state !== 'progressing') downloadItems.delete(id);
    }
    broadcastDownloads();
  });

  ipcMain.handle('adblock:getStatus', () => ({ enabled: adBlockEnabled, blockedCount: adBlockCount }));
  ipcMain.handle('adblock:setEnabled', (_e, enabled: boolean) => {
    adBlockEnabled = Boolean(enabled);
    broadcastAdBlockStatus(true);
    return { enabled: adBlockEnabled, blockedCount: adBlockCount };
  });

  ipcMain.handle('history:search', (_e, query: string) => searchHistory(query));
  ipcMain.handle('observer:getSuggestions', async (_e, dismissedIds: string[] = []) => {
    const allGenes = isSafeMode ? [] : await loadAllGenes();
    return getProactiveSuggestionsWithAI({
      tabs: tabOrder.map((id) => tabs.get(id)!.info),
      activeTabId,
      genes: allGenes,
      history: loadHistory(),
      dismissedIds,
    });
  });
  ipcMain.handle('bookmarks:list', () => loadBookmarks());
  ipcMain.handle('bookmarks:toggle', (_e, url: string, title: string) => toggleBookmark(url, title));

  ipcMain.on('viewport:setBounds', (_e, bounds: ViewportBounds) => {
    viewportBounds = bounds;
    syncActiveView();
  });
  ipcMain.on('viewport:setVisible', (_e, visible: boolean) => {
    if (viewportVisible === visible) return;
    viewportVisible = visible;
    syncActiveView();
  });

  ipcMain.handle('genes:list', async () => (isSafeMode ? [] : loadAllGenes()));

  ipcMain.handle('genes:plan', async (_e, req: EvolutionRequest) => {
    const active = tabs.get(activeTabId);
    const activeUrl = req.activeTabUrl || active?.info.url;
    const sendProgress = (progress: EvolutionProgress) => {
      mainWindow?.webContents.send('genes:progress', progress);
    };

    let reaBlueprint = req.reaBlueprint || req.approvedPlan?.reaBlueprint;
    const activeWc = active?.view?.webContents;
    if (!reaBlueprint && activeWc && !activeWc.isDestroyed() && (req.useRea || shouldAutoUseRea(req.prompt, activeUrl))) {
      try {
        reaBlueprint = await deconstructSiteWithRea(activeWc, activeUrl || '', sendProgress);
      } catch (err) {
        sendProgress({
          stage: 'planning',
          message: `REA 사이트 분해 건너뜀: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    return planEvolution(
      { ...req, activeTabUrl: activeUrl, reaBlueprint },
      sendProgress
    );
  });

  ipcMain.handle('genes:evolve', async (_e, req: EvolutionRequest) => {
    lastGeneMutationAt = Date.now();
    const active = tabs.get(activeTabId);
    const activeUrl = req.activeTabUrl || active?.info.url;
    const sendProgress = (progress: EvolutionProgress) => {
      mainWindow?.webContents.send('genes:progress', progress);
    };

    let reaBlueprint = req.reaBlueprint || req.approvedPlan?.reaBlueprint;
    const activeWc = active?.view?.webContents;
    if (!reaBlueprint && activeWc && !activeWc.isDestroyed() && (req.useRea || shouldAutoUseRea(req.prompt, activeUrl))) {
      try {
        reaBlueprint = await deconstructSiteWithRea(activeWc, activeUrl || '', sendProgress);
      } catch (err) {
        sendProgress({
          stage: 'planning',
          message: `REA 사이트 분해 건너뜀: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }

    const res = await evolveGene(
      { ...req, activeTabUrl: activeUrl, reaBlueprint },
      sendProgress
    );
    if (res.ok) {
      if (res.action === 'shell') {
        broadcastShellOverride();
      } else {
        await broadcastGenes();
      }
    }
    return res;
  });

  ipcMain.handle(
    'genes:saveAgentGene',
    async (_e, name: string, goal: string, intervalMinutes = 0) => {
      lastGeneMutationAt = Date.now();
      const res = await createScheduledAgentGene(name, goal, intervalMinutes);
      if (res.ok) await broadcastGenes();
      return res;
    }
  );

  ipcMain.handle('shell:getOverride', () => (isSafeMode ? null : loadShellOverride()));
  ipcMain.handle('shell:resetOverride', () => {
    resetShellOverride();
    broadcastShellOverride();
  });

  ipcMain.handle(
    'genes:saveCode',
    async (_e, id: string, code: string, manifestPatch?: Partial<GeneManifest>) => {
      const all = await loadAllGenes();
      const target = all.find((g) => g.manifest.id === id);
      if (!target) return { ok: false, error: 'Gene을 찾을 수 없습니다.' };
      lastGeneMutationAt = Date.now();
      const nextManifest: GeneManifest = {
        ...target.manifest,
        ...manifestPatch,
        updatedAt: new Date().toISOString(),
      };
      const saved = await saveGene(nextManifest, code, `edit(gene): ${nextManifest.name}`);
      if (saved.ok) await broadcastGenes();
      return saved;
    }
  );

  ipcMain.handle('genes:toggle', async (_e, id: string, enabled: boolean) => {
    const genes = await toggleGene(id, enabled);
    cachedGenesMemory = genes;
    mainWindow?.webContents.send('genes:updated', genes);
    await syncWebGenesAcrossAllTabs(genes);
    return genes;
  });

  ipcMain.handle('genes:remove', async (_e, id: string) => {
    const genes = await removeGene(id);
    cachedGenesMemory = genes;
    mainWindow?.webContents.send('genes:updated', genes);
    await syncWebGenesAcrossAllTabs(genes);
    return genes;
  });

  ipcMain.handle('genes:export', (_e, id: string) => exportGeneBundle(id));
  ipcMain.handle('genes:audit', (_e, bundle: GeneExportBundle) => auditGeneBundle(bundle));

  ipcMain.handle('genes:import', async (_e, bundle: GeneExportBundle) => {
    if (!bundle || bundle.format !== 'emergent-gene-v1' || !bundle.manifest || !bundle.code) {
      return { ok: false, error: '유효하지 않은 .gene.json 형식입니다.' };
    }
    const audit = auditGeneBundle(bundle);
    if (audit.riskLevel >= 1) {
      const decision = await requestUserPermission({
        riskLevel: audit.riskLevel as 1 | 2,
        category: 'gene-import',
        title: `외부 Gene 설치 승인: ${bundle.manifest.name}`,
        description: audit.summary,
        details: audit.findings.map((f) => `[${f.severity.toUpperCase()}] ${f.message}`).join('\n'),
        scopeKey: `import:${bundle.manifest.id}`,
      });
      if (decision === 'deny') {
        return { ok: false, error: '사용자가 외부 Gene 설치를 거부했습니다.' };
      }
    }
    lastGeneMutationAt = Date.now();
    const safeImportId = resolveNonCollidingImportId(bundle.manifest.id);
    const saved = await saveGene(
      { ...bundle.manifest, id: safeImportId, origin: 'gallery', enabled: true },
      bundle.code,
      `import(gene): ${bundle.manifest.name}`
    );
    if (saved.ok) await broadcastGenes();
    return saved;
  });

  ipcMain.handle('genes:listGallery', () => {
    const galleryDir = path.join(__dirname, '../genes-gallery');
    if (!fs.existsSync(galleryDir)) return [];
    const files = fs.readdirSync(galleryDir).filter((f) => f.endsWith('.gene.json')).sort();
    const out: GeneExportBundle[] = [];
    for (const file of files) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(galleryDir, file), 'utf8')) as GeneExportBundle;
        if (parsed?.format === 'emergent-gene-v1' && parsed.manifest && parsed.code) {
          out.push(parsed);
        }
      } catch {
        // skip malformed
      }
    }
    return out;
  });

  ipcMain.handle('genes:installGallery', async (_e, id: string) => {
    const galleryDir = path.join(__dirname, '../genes-gallery');
    if (!fs.existsSync(galleryDir)) return { ok: false, error: '갤러리 디렉터리를 찾을 수 없습니다.' };
    const files = fs.readdirSync(galleryDir).filter((f) => f.endsWith('.gene.json'));
    let bundle: GeneExportBundle | null = null;
    for (const file of files) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(galleryDir, file), 'utf8')) as GeneExportBundle;
        if (parsed?.manifest?.id === id) {
          bundle = parsed;
          break;
        }
      } catch {
        // ignore
      }
    }
    if (!bundle) return { ok: false, error: `갤러리 Gene "${id}"을 찾을 수 없습니다.` };

    lastGeneMutationAt = Date.now();
    const safeId = resolveNonCollidingImportId(bundle.manifest.id);
    const saved = await saveGene(
      { ...bundle.manifest, id: safeId, origin: 'gallery', enabled: true },
      bundle.code,
      `install(gallery): ${bundle.manifest.name}`
    );
    if (saved.ok) await broadcastGenes();
    return saved;
  });

  ipcMain.handle('genes:checkCompatibility', async () => {
    const report = await runUpgradeGuard(app.getVersion(), true);
    await broadcastGenes();
    return report;
  });

  ipcMain.handle('genes:migrateGene', async (_e, id: string) => {
    lastGeneMutationAt = Date.now();
    const res = await migrateGeneForUpgrade(id, (progress) => {
      mainWindow?.webContents.send('genes:progress', progress);
    });
    if (res.ok) await broadcastGenes();
    return res;
  });

  // --- Phase 2 + Sprint A: Web Action Agent, DOM Picker & Find-in-Page ---
  ipcMain.handle('web:inspectActive', async () => {
    const active = tabs.get(activeTabId);
    if (!active?.view) return null;
    return inspectWebContents(active.info.id, active.view.webContents);
  });

  ipcMain.handle('web:captureScreenshot', async () => {
    const active = tabs.get(activeTabId);
    if (!active?.view || active.view.webContents.isDestroyed()) return null;
    try {
      const img = await active.view.webContents.capturePage();
      if (img.isEmpty()) return null;
      const orig = img.getSize();
      const resized = orig.width > 1280 ? img.resize({ width: 1280, quality: 'good' }) : img;
      const jpeg = resized.toJPEG(80);
      return {
        id: `cap-${Date.now().toString(36)}`,
        name: `${(active.info.title || 'screenshot').replace(/[^\w가-힣-]+/g, '_').slice(0, 28)}.jpg`,
        mimeType: 'image/jpeg',
        kind: 'image' as const,
        data: jpeg.toString('base64'),
        sizeBytes: jpeg.byteLength,
      };
    } catch {
      return null;
    }
  });

  ipcMain.handle('web:pickElement', async () => {
    const active = tabs.get(activeTabId);
    if (!active?.view || active.info.url.startsWith('emergent://')) return null;
    return pickDomElementOnWebContents(active.view.webContents);
  });

  ipcMain.handle('web:cancelPickElement', async () => {
    const active = tabs.get(activeTabId);
    if (active?.view) await cancelDomPickerOnWebContents(active.view.webContents);
  });

  ipcMain.handle('web:findInPage', (_e, text: string, forward = true) => {
    const wc = tabs.get(activeTabId)?.view?.webContents;
    if (!wc) return;
    if (!text) wc.stopFindInPage('clearSelection');
    else wc.findInPage(text, { forward });
  });

  ipcMain.handle('web:stopFindInPage', () => {
    tabs.get(activeTabId)?.view?.webContents.stopFindInPage('clearSelection');
  });

  // 현재 페이지 대행: 사용자가 보는 탭을 직접 조작한다(조작 위치 표시, 사용자가 직접 입력하면 중단)
  const steerQueue: string[] = [];
  const takeSteer = () => steerQueue.splice(0);
  ipcMain.handle('kant:link', () => pairWithQR());
  for (const [ch, fn] of [['assess', assessGoal], ['consensus', consensusPlan], ['emergent', emergentPlan]] as const) {
    ipcMain.handle(`plan:${ch}`, async (_e, goal: string, history: string) => {
      try {
        const r = await fn(String(goal ?? ''), String(history ?? ''));
        return ch === 'assess' ? { ok: true, ...(r as object) } : { ok: true, plan: r };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
  }
  ipcMain.handle('attach:extract', (_e, name: string, base64: string) => extractAttachment(name, base64));
  ipcMain.handle('computer:getMode', () => isComputerMode());
  ipcMain.handle('computer:setMode', (_e, on: boolean) => {
    setComputerMode(Boolean(on));
    const item = Menu.getApplicationMenu()?.getMenuItemById('computer-mode');
    if (item) item.checked = isComputerMode();
    return isComputerMode();
  });
  // 내 클론(KANT 두뇌·말투): 초안, 배운 것 폰으로 돌려보내기, 상태
  ipcMain.handle('persona:draft', async (_e, request: string, to?: string) => {
    if (typeof request !== 'string' || !request.trim()) return { ok: false, error: '무엇을 쓸지 알려 주세요' };
    try { return { ok: true, ...(await draftAsMe(request.slice(0, 2000), typeof to === 'string' ? to.slice(0, 40) : '')) }; }
    catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  ipcMain.handle('persona:learnEdit', (_e, draft: string, final: string, audience?: string) => {
    if (typeof draft !== 'string' || typeof final !== 'string' || !final.trim()) return false;
    return teach({ lines: [editLine(draft.slice(0, 4000), final.slice(0, 4000), typeof audience === 'string' ? audience : '')] });
  });
  ipcMain.handle('persona:remember', (_e, note: string) => typeof note === 'string' && teach({ notes: [note.slice(0, 2000)] }));
  ipcMain.handle('persona:status', () => personaStatus());
  ipcMain.handle('web:steer', (_e, text: string) => {
    if (typeof text === 'string' && text.trim()) steerQueue.push(text.trim().slice(0, 800));
  });

  ipcMain.handle('web:runAgent', async (_e, goal: string, maxSteps = 8, history?: string) => {
    steerQueue.length = 0;
    return runWebAgentLoop(
      goal,
      maxSteps,
      {
        getActiveTab: () => {
          const active = tabs.get(activeTabId);
          if (!active) return null;
          return { info: active.info, wc: active.view?.webContents || null };
        },
        listTabs: () => tabOrder.map((id) => tabs.get(id)!.info),
        navigateActive: async (url: string) => {
          if (activeTabId) navigateTab(activeTabId, url);
        },
        createTab: async (url: string) => createTab(url),
        activateTab: async (id: string) => {
          if (!tabs.has(id)) return;
          activeTabId = id;
          syncActiveView();
          scheduleBroadcastTabs(true);
        },
        requestPermission: requestUserPermission,
      },
      (step) => {
        mainWindow?.webContents.send('web:agentStep', step);
      },
      { visible: true, history, takeSteer }
    );
  });

  // --- Background Web Agent (Aside처럼: 사용자가 보는 화면은 그대로 두고 보이지 않는 뷰에서 작업) ---
  // 오프스크린 렌더링 뷰를 숨은 창에 붙여야 capturePage가 비지 않는다(창에 안 붙인 뷰는 스크린샷이 빈 이미지라 비전 클릭이 불가).
  // 기본 세션을 쓰므로 사용자의 로그인 상태를 그대로 쓴다.
  const backgroundJobs = new Map<
    string,
    { job: BackgroundAgentJob; view: WebContentsView | null; cancelled: boolean }
  >();
  let agentHostWin: BrowserWindow | null = null;
  let panelBgJobId: string | null = null;

  const broadcastBackgroundJobs = () => {
    const list = Array.from(backgroundJobs.values())
      .map((entry) => entry.job)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, 20);
    mainWindow?.webContents.send('web:backgroundJobsUpdated', list);
  };

  const releaseHostIfIdle = () => {
    // 숨은 창이 남아 있으면 window-all-closed가 안 불려 앱이 안 끝나므로, 돌고 있는 작업이 없으면 닫는다
    if ([...backgroundJobs.values()].some((e) => e.view)) return;
    if (agentHostWin && !agentHostWin.isDestroyed()) agentHostWin.destroy();
    agentHostWin = null;
  };

  const cancelBackgroundJob = (jobId: string) => {
    const entry = backgroundJobs.get(jobId);
    if (!entry) return;
    entry.cancelled = true;
    if (entry.job.status === 'running') {
      entry.job.status = 'cancelled';
      entry.job.finishedAt = new Date().toISOString();
      entry.job.summary = '사용자가 백그라운드 작업을 취소했습니다.';
    }
    try {
      if (entry.view && !entry.view.webContents.isDestroyed()) {
        entry.view.webContents.close();
      }
    } catch {
      // ignore
    }
    entry.view = null;
    releaseHostIfIdle();
    broadcastBackgroundJobs();
  };

  const startBackgroundJob = (
    goal: string,
    startUrl: string | undefined,
    maxSteps: number,
    onStep?: (step: WebAgentStep) => void,
    history?: string,
    steer?: () => string[]
  ): { job: BackgroundAgentJob; done: Promise<WebAgentResult> } => {
    const id = `bg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const active = tabs.get(activeTabId);
    const resolvedStart =
      startUrl?.trim() ||
      (active?.info.url && /^https?:\/\//i.test(active.info.url)
        ? active.info.url
        : 'https://www.google.com');

    if (!agentHostWin || agentHostWin.isDestroyed()) {
      agentHostWin = new BrowserWindow({ show: false, width: 1280, height: 800, skipTaskbar: true });
    }
    const bgView = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
        spellcheck: false,
        offscreen: true,
      },
    });
    agentHostWin.contentView.addChildView(bgView);
    bgView.setBounds({ x: 0, y: 0, width: 1280, height: 800 });

    const job: BackgroundAgentJob = {
      id,
      goal,
      startUrl: resolvedStart,
      currentUrl: resolvedStart,
      status: 'running',
      steps: [],
      startedAt: new Date().toISOString(),
    };
    const entry = { job, view: bgView as WebContentsView | null, cancelled: false };
    backgroundJobs.set(id, entry);
    broadcastBackgroundJobs();
    const wcAlive = () => !bgView.webContents.isDestroyed();

    const done = (async (): Promise<WebAgentResult> => {
      try {
        await bgView.webContents.loadURL(normalizeUrl(resolvedStart)).catch(() => {});
        await new Promise((r) => setTimeout(r, 900));

        const res = await runWebAgentLoop(
          goal,
          maxSteps,
          {
            getActiveTab: () => ({
              info: {
                id,
                url: wcAlive() ? bgView.webContents.getURL() : resolvedStart,
                title: wcAlive() ? bgView.webContents.getTitle() : 'Background Agent',
                loading: false,
                canGoBack: false,
                canGoForward: false,
              },
              wc: wcAlive() ? bgView.webContents : null,
            }),
            listTabs: () => tabOrder.map((tid) => tabs.get(tid)!.info),
            navigateActive: async (url: string) => {
              if (wcAlive()) await bgView.webContents.loadURL(normalizeUrl(url)).catch(() => {});
            },
            // 새 탭도 사용자 탭을 늘리지 않고 같은 숨은 뷰에서 연다
            createTab: async (url: string) => {
              if (wcAlive()) await bgView.webContents.loadURL(normalizeUrl(url)).catch(() => {});
              return { id, url: normalizeUrl(url), title: url, loading: false, canGoBack: false, canGoForward: false };
            },
            activateTab: async () => {},
            requestPermission: requestUserPermission,
            showHumanCheck: async (url: string) => {
              const prevActive = activeTabId;
              const helper = createTab(url);
              const view = tabs.get(helper.id)?.view;
              if (!view) return null;
              return {
                wc: view.webContents,
                done: async () => {
                  const solvedUrl = view.webContents.isDestroyed() ? '' : view.webContents.getURL();
                  closeTab(helper.id);
                  if (tabs.has(prevActive)) {
                    activeTabId = prevActive;
                    syncActiveView();
                    scheduleBroadcastTabs(true);
                  }
                  return solvedUrl;
                },
              };
            },
          },
          (step) => {
            if (wcAlive()) job.currentUrl = bgView.webContents.getURL();
            job.steps = [...job.steps.filter((s) => s.step !== step.step), step];
            onStep?.(step);
            broadcastBackgroundJobs();
          },
          { shouldAbort: () => entry.cancelled, history, takeSteer: steer }
        );

        if (wcAlive()) job.currentUrl = bgView.webContents.getURL();
        if (!entry.cancelled) {
          job.status = res.ok ? 'done' : 'error';
          job.summary = res.summary || res.error;
          job.error = res.error;
          job.finishedAt = new Date().toISOString();
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!entry.cancelled) {
          job.status = 'error';
          job.error = msg;
          job.summary = msg;
          job.finishedAt = new Date().toISOString();
        }
        return { ok: false, summary: '', steps: job.steps, error: msg };
      } finally {
        try {
          if (wcAlive()) bgView.webContents.close();
        } catch {
          // ignore
        }
        entry.view = null;
        releaseHostIfIdle();
        broadcastBackgroundJobs();
      }
    })();

    return { job, done };
  };

  // 사이트 채팅 패널의 백그라운드 실행: 결과를 기다려 돌려주고, 단계는 현재 페이지 모드와 같은 채널로 보낸다
  ipcMain.handle('web:runAgentBackground', async (_e, goal: string, maxSteps = 8, history?: string) => {
    steerQueue.length = 0;
    const { job, done } = startBackgroundJob(
      goal,
      undefined,
      maxSteps,
      (step) => mainWindow?.webContents.send('web:agentStep', step),
      history,
      takeSteer
    );
    panelBgJobId = job.id;
    const res = await done;
    if (panelBgJobId === job.id) panelBgJobId = null;
    return { ...res, jobId: job.id, finalUrl: job.currentUrl };
  });

  ipcMain.handle('web:stopAgent', () => {
    stopWebAgent();
    if (panelBgJobId) cancelBackgroundJob(panelBgJobId);
  });

  ipcMain.handle('web:listBackgroundAgents', () =>
    Array.from(backgroundJobs.values())
      .map((e) => e.job)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, 20)
  );

  ipcMain.handle('web:cancelBackgroundAgent', (_e, jobId: string) => cancelBackgroundJob(jobId));

  ipcMain.handle(
    'web:startBackgroundAgent',
    async (_e, goal: string, startUrl?: string, maxSteps = 8) => startBackgroundJob(goal, startUrl, maxSteps).job
  );

  // KANT(아이폰)가 맡긴 일: 웹 작업은 위의 백그라운드 에이전트로, 조사는 리서치 엔진으로 (kant-bridge.ts)
  startKantBridge({
    browser: async (goal, onCapture) => {
      const { job, done } = startBackgroundJob(goal, undefined, 15);
      onCapture(async () => {
        const v = backgroundJobs.get(job.id)?.view;
        if (!v || v.webContents.isDestroyed()) return '';
        // 폰 화면에 맞춰 줄인다: 한 장 50KB 안팎
        return (await v.webContents.capturePage()).resize({ width: 900 }).toJPEG(55).toString('base64');
      });
      const res = await done;
      return { ok: res.ok, result: [res.summary || res.error || '', job.currentUrl ? `마지막 페이지: ${job.currentUrl}` : ''].filter(Boolean).join('\n\n') };
    },
    env: (): Record<string, string> => {
      const key = getLLMConfig().provider === 'deepseek' ? getResolvedApiKey() : '';
      return key ? { DEEPSEEK_API_KEY: key } : {};
    },
  });

  // 터미널 에이전트(Claude Code·Codex)용 `swann` CLI 통로: 127.0.0.1 + 토큰 파일 (agent-api.ts)
  startAgentApi({
    state: () => ({ tabs: tabOrder.map((id) => tabs.get(id)!.info), activeTabId }),
    wc: (id) => {
      const tab = tabs.get(id || activeTabId);
      if (!tab || tab.info.url.startsWith('emergent://')) return null;
      const view = ensureTabView(tab);
      if (!tab.loadedUrl) { tab.loadedUrl = tab.info.url; view.webContents.loadURL(tab.info.url).catch(() => {}); }
      return { id: tab.info.id, wc: view.webContents };
    },
    open: (url) => createTab(url),
    navigate: (id, url) => navigateTab(id, url),
    activate: (id) => {
      const tab = tabs.get(id);
      if (!tab) return;
      activeTabId = id;
      tab.lastActiveAt = Date.now();
      syncActiveView();
      scheduleBroadcastTabs(true);
    },
    close: (id) => closeTab(id),
    requestPermission: (req) => {
      // 사용자는 터미널을 보고 있다: 권한 창이 보이게 브라우저를 앞으로
      if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); app.focus({ steal: true }); }
      return requestUserPermission(req);
    },
    exec: async (goal, startUrl) => {
      const { job, done } = startBackgroundJob(goal, startUrl, 15);
      const res = await done;
      return { ok: res.ok, result: [res.summary || res.error || '', job.currentUrl ? `마지막 페이지: ${job.currentUrl}` : ''].filter(Boolean).join('\n\n') };
    },
    research,
  });

  // --- Live Webpage <-> UI Gene Bidirectional Bridge (sensitive-domain guarded) ---
  ipcMain.handle('web:getSelection', async () => {
    const active = tabs.get(activeTabId);
    if (!active?.view || active.view.webContents.isDestroyed()) return null;
    const url = active.view.webContents.getURL();
    if (!url || url.startsWith('emergent://') || isSensitiveDomain(url, getBlockedDomains())) return null;
    try {
      const text = (await active.view.webContents.executeJavaScript(
        'String(window.getSelection ? window.getSelection().toString() : "").trim().slice(0, 1200)',
        true
      )) as string;
      if (!text) return null;
      return { text: maskSensitiveText(text), url, title: active.view.webContents.getTitle() };
    } catch {
      return null;
    }
  });

  ipcMain.handle('web:querySelectorText', async (_e, selector: string) => {
    const active = tabs.get(activeTabId);
    if (!active?.view || active.view.webContents.isDestroyed() || !selector?.trim()) return [];
    const url = active.view.webContents.getURL();
    if (!url || url.startsWith('emergent://') || isSensitiveDomain(url, getBlockedDomains())) return [];
    try {
      const selJson = JSON.stringify(selector.trim());
      const items = (await active.view.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll(${selJson})).slice(0, 20).map(el => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 300)).filter(Boolean)`,
        true
      )) as string[];
      return items.map((s) => maskSensitiveText(s));
    } catch {
      return [];
    }
  });

  ipcMain.handle('web:highlightText', async (_e, text: string) => {
    const active = tabs.get(activeTabId);
    if (!active?.view || active.view.webContents.isDestroyed() || !text?.trim()) return 0;
    const url = active.view.webContents.getURL();
    if (!url || url.startsWith('emergent://') || isSensitiveDomain(url, getBlockedDomains())) return 0;
    try {
      const queryJson = JSON.stringify(text.trim().slice(0, 120));
      return (await active.view.webContents.executeJavaScript(
        `(() => {
          const q = ${queryJson}.toLowerCase();
          if (!q) return 0;
          let count = 0;
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          const targets = [];
          let n;
          while ((n = walker.nextNode()) && targets.length < 30) {
            if (n.nodeValue && n.nodeValue.toLowerCase().includes(q) && n.parentElement && !/SCRIPT|STYLE|MARK/.test(n.parentElement.tagName)) {
              targets.push(n);
            }
          }
          for (const node of targets) {
            const val = node.nodeValue || '';
            const idx = val.toLowerCase().indexOf(q);
            if (idx === -1) continue;
            const mark = document.createElement('mark');
            mark.style.cssText = 'background:rgba(255,214,10,0.45);color:inherit;padding:0 2px;border-radius:4px;';
            mark.textContent = val.slice(idx, idx + q.length);
            const frag = document.createDocumentFragment();
            frag.appendChild(document.createTextNode(val.slice(0, idx)));
            frag.appendChild(mark);
            frag.appendChild(document.createTextNode(val.slice(idx + q.length)));
            node.parentNode?.replaceChild(frag, node);
            count++;
          }
          return count;
        })()`,
        true
      )) as number;
    } catch {
      return 0;
    }
  });

  ipcMain.handle('web:scrollTo', async (_e, y: number) => {
    const active = tabs.get(activeTabId);
    if (!active?.view || active.view.webContents.isDestroyed()) return;
    await active.view.webContents
      .executeJavaScript(`window.scrollTo({ top: ${Math.max(0, Math.round(Number(y) || 0))}, behavior: 'smooth' })`, true)
      .catch(() => {});
  });

  // --- Long-Term Local Memory & Emergent Habit Synthesizer IPC ---
  ipcMain.handle('memory:list', () => listMemory());
  ipcMain.handle('memory:search', (_e, query: string, domain?: string, limit?: number) =>
    searchMemory(query, domain, limit)
  );
  ipcMain.handle(
    'memory:save',
    (_e, item: { kind: MemoryKind; title: string; content: string; domain?: string; tags?: string[] }) =>
      saveMemory(item)
  );
  ipcMain.handle('memory:remove', (_e, id: string) => removeMemory(id));

  ipcMain.handle('habits:listSuggestions', () => detectEmergentHabits());
  ipcMain.handle('habits:dismiss', (_e, patternKey: string) => dismissHabitSuggestion(patternKey));

  // --- Phase 2: MCP Host IPC ---
  ipcMain.handle('mcp:listServers', () => listMcpServers());
  ipcMain.handle('mcp:addServer', (_e, cfg: Omit<McpServerConfig, 'id'>) => addMcpServer(cfg));
  ipcMain.handle('mcp:removeServer', (_e, id: string) => removeMcpServer(id));
  ipcMain.handle('mcp:connectServer', (_e, id: string) => connectMcpServer(id));
  ipcMain.handle('mcp:listTools', () => listAllMcpTools());
  ipcMain.handle(
    'mcp:callTool',
    async (_e, serverId: string, toolName: string, args: Record<string, unknown>) => {
      const isReadOnlyBuiltin =
        (serverId === 'emergent-local' && (toolName === 'list_notes' || toolName === 'read_note')) ||
        (serverId === 'emergent-macos' && (toolName === 'bt_list_devices' || toolName === 'audio_get'));
      if (!isReadOnlyBuiltin) {
        const decision = await requestUserPermission({
          riskLevel: 2,
          category: 'mcp',
          title: `MCP 도구 호출 승인: ${toolName}`,
          description: `${serverId} 서버의 "${toolName}" 도구를 실행하려 합니다.`,
          details: JSON.stringify(args, null, 2),
          scopeKey: `mcp:${serverId}:${toolName}`,
        });
        if (decision === 'deny') {
          return { ok: false, error: '사용자가 MCP 도구 실행을 거부했습니다.' };
        }
      }
      return callMcpTool(serverId, toolName, args);
    }
  );

  // --- Phase 2 + Sprint A: Permission Gate Response & Revoke ---
  ipcMain.handle('permission:respond', (_e, id: string, decision: PermissionDecision) => {
    const resolver = pendingPermissions.get(id);
    if (resolver) {
      pendingPermissions.delete(id);
      resolver(decision);
    }
  });
  ipcMain.handle('permission:listAlwaysAllowed', () => Array.from(alwaysAllowedScopes));
  ipcMain.handle('permission:revoke', (_e, scopeKey: string) => {
    alwaysAllowedScopes.delete(scopeKey);
    savePersistedPermissions();
    return Array.from(alwaysAllowedScopes);
  });
  ipcMain.handle('permission:getBlockedDomains', () => getBlockedDomains());
  ipcMain.handle('permission:setBlockedDomains', async (_e, domains: string[]) => {
    const saved = setBlockedDomains(domains);
    await syncWebGenesAcrossAllTabs();
    return saved;
  });

  ipcMain.handle('timemachine:history', () => getTimeMachineHistory());
  ipcMain.handle('timemachine:rollback', async (_e, hash?: string) => {
    const res = rollbackToSnapshot(hash);
    const genes = await loadAllGenes();
    mainWindow?.webContents.send('genes:updated', genes);
    broadcastShellOverride();
    await syncWebGenesAcrossAllTabs();
    return { ...res, genes };
  });

  ipcMain.handle('ai:getConfig', () => getLLMConfig());
  ipcMain.handle('ai:saveConfig', (_e, cfg: SaveLLMConfigInput) => saveLLMConfig(cfg));
  ipcMain.handle(
    'ai:listModels',
    (_e, provider: LLMProvider, apiKey?: string, ollamaUrl?: string) =>
      fetchAvailableModels(provider, apiKey, ollamaUrl)
  );
  ipcMain.handle('ask:run', async (_e, question: string, context?: string) => {
    try {
      const result = await askResearch(String(question ?? ''), (p) => mainWindow?.webContents.send('ask:progress', p), String(context ?? ''));
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle('ai:classify', (_e, items, instruction) => classifyItems(items, instruction));
  ipcMain.handle('ai:complete', async (_e, prompt: string) => {
    try {
      return await callLLM('You are a concise helpful assistant inside a web browser.', prompt, {
        operation: 'complete',
        label: prompt.slice(0, 50),
      });
    } catch {
      return '(데모 모드: 설정에서 API 키를 입력하면 AI 응답이 활성화됩니다.)';
    }
  });
  ipcMain.handle('ai:getUsage', () => getApiUsageSummary());
  ipcMain.handle('ai:resetUsage', () => resetApiUsage());

  ipcMain.handle('storage:get', (_e, geneId: string, key: string) =>
    getGeneStorageValue(geneId, key)
  );
  ipcMain.handle('storage:set', (_e, geneId: string, key: string, value: unknown) =>
    setGeneStorageValue(geneId, key, value)
  );

  ipcMain.handle('system:isSafeMode', () => isSafeMode);
  ipcMain.handle('system:exitSafeMode', async () => {
    isSafeMode = false;
    clearWatchdogCrashes();
    await broadcastGenes();
    broadcastShellOverride();
    return false;
  });
  ipcMain.handle('system:openDevTools', () => {
    mainWindow?.webContents.openDevTools({ mode: 'detach' });
  });
  ipcMain.handle('system:getSandboxRuntime', () => {
    const prodPath = path.join(__dirname, '../dist/sandbox-runtime.js');
    const devPath = path.join(__dirname, '../public/sandbox-runtime.js');
    const target = fs.existsSync(prodPath) ? prodPath : devPath;
    return fs.readFileSync(target, 'utf8');
  });
  ipcMain.handle('system:getUpdateRepo', () => getUpdateRepo());
  ipcMain.handle('system:setUpdateRepo', (_e, repo: string) => setUpdateRepo(repo));
  ipcMain.handle('system:checkForUpdates', async () => {
    const info = await checkForOpenSourceUpdate(app.getVersion());
    if (info.available) {
      mainWindow?.webContents.send('system:updateAvailable', info);
    }
    return info;
  });
  ipcMain.handle('system:applyUpdateAndSelfImprove', async (_e, info: UpdateInfo) => {
    commitSnapshot(`chore(update): pre-update backup before v${info.latestVersion}`);
    const report = await runUpgradeGuard(app.getVersion(), true);

    const cfg = getLLMConfig();
    if (report.conflictGenes.length > 0 && cfg.provider !== 'demo' && cfg.hasApiKey) {
      const remaining: typeof report.conflictGenes = [];
      for (const c of report.conflictGenes) {
        const healed = await migrateGeneForUpgrade(c.id);
        if (healed.ok) {
          report.autoHealedIds.push(c.id);
          report.preservedCount++;
        } else {
          remaining.push(c);
        }
      }
      report.conflictGenes = remaining;
    }

    await broadcastGenes();
    const targetUrl = info.downloadUrl || info.releaseUrl;
    if (targetUrl) {
      await shell.openExternal(targetUrl);
    }

    return {
      ok: true,
      report,
      message: targetUrl
        ? `사전 백업 및 사용자 Gene ${report.preservedCount}개 점검 완료 · v${info.latestVersion} 다운로드를 열었습니다. 새 버전 실행 시 자기 개선이 자동 이어집니다.`
        : `사전 백업 및 사용자 Gene ${report.preservedCount}개 자기 개선 점검 완료`,
    };
  });
  ipcMain.handle('system:getMetrics', () => {
    const metrics = app.getAppMetrics();
    let appMemoryKB = 0;
    let cpuPercent = 0;
    const byType = new Map<string, { memoryKB: number; count: number }>();

    for (const m of metrics) {
      const mem = m.memory?.workingSetSize || 0;
      appMemoryKB += mem;
      cpuPercent += m.cpu?.percentCPUUsage || 0;
      const cur = byType.get(m.type) || { memoryKB: 0, count: 0 };
      cur.memoryKB += mem;
      cur.count += 1;
      byType.set(m.type, cur);
    }

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;

    return {
      appMemoryMB: Math.round(appMemoryKB / 1024),
      processCount: metrics.length,
      cpuPercent: Math.round(cpuPercent * 10) / 10,
      systemTotalGB: Math.round((totalMem / 1024 ** 3) * 10) / 10,
      systemUsedGB: Math.round((usedMem / 1024 ** 3) * 10) / 10,
      systemUsedPercent: Math.round((usedMem / totalMem) * 100),
      breakdown: Array.from(byType.entries())
        .map(([type, v]) => ({
          type,
          memoryMB: Math.round(v.memoryKB / 1024),
          count: v.count,
        }))
        .sort((a, b) => b.memoryMB - a.memoryMB),
    };
  });
}

function setupSessionHandlers() {
  // Strip Electron / custom app tokens from User-Agent so YouTube, Google, and Cloudflare serve full Chrome pages without throttling
  const cleanChromeUA = session.defaultSession
    .getUserAgent()
    .replace(/\s*Swann\s?Browser\/[^\s]+/gi, '')
    .replace(/\s*Emergent\/[^\s]+/gi, '')
    .replace(/\s*Electron\/[^\s]+/gi, '');
  session.defaultSession.setUserAgent(cleanChromeUA);

  // Built-in Fast Network Ad & Tracker Blocker
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
    if (adBlockEnabled && details.resourceType !== 'mainFrame' && isBlockedAdUrl(details.url)) {
      adBlockCount += 1;
      broadcastAdBlockStatus(false);
      callback({ cancel: true });
      return;
    }
    callback({});
  });

  // Download progress notifications & Download Manager tracking
  session.defaultSession.on('will-download', (_event, item) => {
    const dlId = `dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const filename = item.getFilename();
    const record: DownloadItemInfo = {
      id: dlId,
      filename,
      url: item.getURL(),
      savePath: item.getSavePath(),
      receivedBytes: 0,
      totalBytes: item.getTotalBytes(),
      state: 'progressing',
      startedAt: new Date().toISOString(),
    };
    downloadItems.set(dlId, record);
    broadcastDownloads();
    mainWindow?.webContents.send('system:downloadNotice', {
      filename,
      state: 'started',
    } satisfies DownloadNotice);

    item.on('updated', () => {
      record.receivedBytes = item.getReceivedBytes();
      record.totalBytes = item.getTotalBytes();
      record.savePath = item.getSavePath() || record.savePath;
      broadcastDownloads();
    });

    item.once('done', (_e, state) => {
      record.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted';
      record.receivedBytes = item.getReceivedBytes();
      record.totalBytes = item.getTotalBytes() || record.receivedBytes;
      record.savePath = item.getSavePath() || record.savePath;
      broadcastDownloads();
      mainWindow?.webContents.send('system:downloadNotice', {
        filename,
        state: state === 'completed' ? 'completed' : 'failed',
        savePath: record.savePath,
      } satisfies DownloadNotice);
    });
  });

  // Allow benign playback/DRM/fullscreen permissions automatically so YouTube & media apps never stall;
  // only prompt for real privacy permissions (camera, microphone, notifications, geolocation, screen capture).
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    const safeAuto = new Set([
      'fullscreen',
      'clipboard-sanitized-write',
      'mediaKeySystem',
      'storage-access',
      'top-level-storage-access',
      'pointerLock',
      'speaker-selection',
    ]);
    if (safeAuto.has(permission)) {
      callback(true);
      return;
    }
    const promptPerms = new Set(['media', 'camera', 'microphone', 'notifications', 'geolocation', 'display-capture']);
    if (!promptPerms.has(permission)) {
      callback(false);
      return;
    }
    let host = 'unknown';
    try {
      host = new URL(wc.getURL()).hostname;
    } catch {
      // ignore
    }
    requestUserPermission({
      riskLevel: 2,
      category: 'web-action',
      title: `웹사이트 권한 요청: ${permission}`,
      description: `${host} 사이트가 "${permission}" 권한을 요청했습니다.`,
      details: `Origin: ${host}\nPermission: ${permission}`,
      scopeKey: `siteperm:${host}:${permission}`,
    })
      .then((decision) => callback(decision !== 'deny'))
      .catch(() => callback(false));
  });
}

function startTabMemorySampler() {
  setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed() || tabs.size === 0) return;
    const metrics = app.getAppMetrics();
    const memByPid = new Map<number, number>();
    for (const m of metrics) {
      memByPid.set(m.pid, Math.round((m.memory?.workingSetSize || 0) / 1024));
    }

    let changed = false;
    for (const tab of tabs.values()) {
      let nextMB = 0;
      if (tab.view?.webContents && !tab.view.webContents.isDestroyed()) {
        const pid = tab.view.webContents.getOSProcessId();
        nextMB = memByPid.get(pid) ?? 0;
      }
      const prevMB = tab.info.memoryMB ?? 0;
      if (Math.abs(nextMB - prevMB) >= 8) {
        tab.info.memoryMB = nextMB;
        changed = true;
      }
    }
    if (changed) scheduleBroadcastTabs(false, true);
  }, 10_000);
}

async function runStartupUpgradeGuard() {
  if (isSafeMode) return;
  try {
    const report = await runUpgradeGuard(app.getVersion(), false);
    const cfg = getLLMConfig();
    const canAutoHeal = cfg.provider !== 'demo' && cfg.hasApiKey;

    if (report.conflictGenes.length > 0 && canAutoHeal) {
      const remaining: typeof report.conflictGenes = [];
      for (const conflict of report.conflictGenes) {
        const res = await migrateGeneForUpgrade(conflict.id);
        if (res.ok) {
          report.autoHealedIds.push(conflict.id);
          report.preservedCount++;
        } else {
          remaining.push(conflict);
        }
      }
      report.conflictGenes = remaining;
    }

    if (report.upgraded || report.conflictGenes.length > 0 || report.autoHealedIds.length > 0) {
      await broadcastGenes();
      mainWindow?.webContents.send('system:upgradeNotice', report);
    }
  } catch (err) {
    console.error('[UpgradeGuard] startup check failed:', err);
  }
}

let lastNotifiedUpdateVersion = '';

function startOpenSourceUpdateWatcher() {
  const poll = async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const repo = getUpdateRepo();
    if (!repo) return;
    const info = await checkForOpenSourceUpdate(app.getVersion(), repo);
    if (info.available && info.latestVersion !== lastNotifiedUpdateVersion) {
      lastNotifiedUpdateVersion = info.latestVersion;
      mainWindow.webContents.send('system:updateAvailable', info);
    }
  };
  setTimeout(() => void poll(), 12_000);
  setInterval(() => void poll(), 30 * 60_000);
}

function startPageSelectionWatcher() {
  let lastKey = '';
  setInterval(async () => {
    if (!mainWindow || mainWindow.isDestroyed() || !viewportVisible) return;
    // Skip polling completely unless an enabled Gene actually subscribes to page:selection
    const genes = cachedGenesMemory || [];
    const hasSelectionSubscriber = genes.some(
      (g) => g.manifest.enabled && g.manifest.subscribes?.includes('page:selection')
    );
    if (!hasSelectionSubscriber) return;
    const active = tabs.get(activeTabId);
    if (!active?.view || active.info.loading || active.view.webContents.isDestroyed()) return;
    const url = active.view.webContents.getURL();
    if (!url || url.startsWith('emergent://') || isSensitiveDomain(url, getBlockedDomains())) return;
    try {
      const sel = (await active.view.webContents.executeJavaScript(
        'String(window.getSelection ? window.getSelection().toString() : "").trim().slice(0, 800)',
        true
      )) as string;
      if (sel.length < 2) {
        lastKey = '';
        return;
      }
      const key = `${url}::${sel}`;
      if (key === lastKey) return;
      lastKey = key;
      mainWindow.webContents.send('web:pageSelection', {
        text: maskSensitiveText(sel),
        url,
        title: active.view.webContents.getTitle(),
      });
    } catch {
      // ignore
    }
  }, 2000);
}

app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    const iconPath = path.join(__dirname, '../build/icon.png');
    if (fs.existsSync(iconPath)) app.dock?.setIcon(iconPath);
  }
  setupSessionHandlers();
  registerIpcHandlers();
  createWindow();
  startTabMemorySampler();
  startPageSelectionWatcher();
  mainWindow?.webContents.once('did-finish-load', () => {
    void runStartupUpgradeGuard();
    startOpenSourceUpdateWatcher();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  saveSessionNow();
  shutdownMcpHost();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
