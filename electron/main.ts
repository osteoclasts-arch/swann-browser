import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { app, BrowserWindow, clipboard, ipcMain, Menu, session, shell, WebContentsView } from 'electron';
import {
  checkForOpenSourceUpdate,
  commitSnapshot,
  EMERGENT_HOME,
  ensureStorageInitialized,
  evaluateWatchdogCrash,
  exportGeneBundle,
  getBlockedDomains,
  getGeneStorageValue,
  getLLMConfig,
  getTimeMachineHistory,
  getUpdateRepo,
  loadAllGenes,
  loadShellOverride,
  removeGene,
  resetShellOverride,
  resolveNonCollidingImportId,
  rollbackToSnapshot,
  runUpgradeGuard,
  saveGene,
  saveLLMConfig,
  setBlockedDomains,
  setGeneStorageValue,
  setUpdateRepo,
  toggleGene,
} from './store';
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
  pickDomElementOnWebContents,
  runWebAgentLoop,
  stopWebAgent,
  urlMatchesPatterns,
} from './web-agent';
import type {
  BookmarkEntry,
  CompiledGene,
  DownloadNotice,
  EvolutionProgress,
  EvolutionRequest,
  GeneExportBundle,
  GeneManifest,
  UpdateInfo,
  HistoryEntry,
  LLMProvider,
  McpServerConfig,
  PermissionDecision,
  PermissionRequest,
  SaveLLMConfigInput,
  TabInfo,
  ViewportBounds,
} from '../shared/types';

// Official brand name in macOS Menu Bar
app.setName('Immanuel Browser');

// Chromium GPU & compositor acceleration flags (must run before app.whenReady)
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('enable-smooth-scrolling');
app.commandLine.appendSwitch('enable-accelerated-2d-canvas');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

interface ManagedTab {
  info: TabInfo;
  view: WebContentsView | null;
  loadedUrl: string;
  lastActiveAt: number;
  injectedCssKeys: Map<string, string>;
  injectedJsVersions: Map<string, string>;
}

let isSafeMode = process.argv.includes('--safe-mode');
const VIEW_BORDER_RADIUS = 18;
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
let attachedTabId: string | null = null;
let viewportBounds: ViewportBounds = { x: 10, y: 94, width: 1200, height: 700 };
let lastAppliedBounds: ViewportBounds | null = null;
let viewportVisible = true;
let lastGeneMutationAt = 0;
let tabsBroadcastTimer: NodeJS.Timeout | null = null;
let sessionSaveTimer: NodeJS.Timeout | null = null;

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

// --- Phase 2: Live Web Gene Injection Engine ---

async function syncWebGenesForTab(tab: ManagedTab, allGenes?: CompiledGene[]) {
  if (!tab.view || tab.info.url.startsWith('emergent://')) return;
  const wc = tab.view.webContents;
  if (wc.isDestroyed()) return;

  const genes = isSafeMode ? [] : allGenes || (await loadAllGenes());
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

async function syncWebGenesAcrossAllTabs() {
  const genes = isSafeMode ? [] : await loadAllGenes();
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
  };
}

function scheduleBroadcastTabs(immediate = false) {
  scheduleSessionSave();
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
  const genes = isSafeMode ? [] : await loadAllGenes();
  mainWindow?.webContents.send('genes:updated', genes);
  await syncWebGenesAcrossAllTabs();
}

function broadcastShellOverride() {
  const override = isSafeMode ? null : loadShellOverride();
  mainWindow?.webContents.send('shell:updated', override);
}

function boundsEqual(a: ViewportBounds | null, b: ViewportBounds): boolean {
  return Boolean(a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);
}

function detachCurrentView() {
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
    .filter((t) => t.view && t.info.id !== activeTabId)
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
    recordHistory(wc.getURL() || tab.info.url, wc.getTitle() || tab.info.title);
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

  wc.on('page-favicon-updated', (_e, favicons) => {
    const tab = tabs.get(id);
    if (!tab || !favicons[0] || tab.info.favicon === favicons[0]) return;
    tab.info.favicon = favicons[0];
    scheduleBroadcastTabs();
  });

  wc.setWindowOpenHandler(({ url }) => {
    createTab(url);
    return { action: 'deny' };
  });

  // Native Right-Click Context Menu on every webpage (with AI Element Evolve!)
  wc.on('context-menu', (_e, params) => {
    const items: Electron.MenuItemConstructorOptions[] = [
      {
        label: '✦ 이 요소 AI로 개조하기 (Ask agents)',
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
            label: 'Immanuel Browser',
            submenu: [
              { role: 'about' as const },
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
    vibrancy: 'under-window',
    visualEffectState: 'active',
    backgroundColor: '#00000000',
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
    mainWindow?.webContents.send('genes:updated', genes);
    await syncWebGenesAcrossAllTabs();
    return genes;
  });

  ipcMain.handle('genes:remove', async (_e, id: string) => {
    const genes = await removeGene(id);
    mainWindow?.webContents.send('genes:updated', genes);
    await syncWebGenesAcrossAllTabs();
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

  ipcMain.handle('web:runAgent', async (_e, goal: string, maxSteps = 8) => {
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
      }
    );
  });

  ipcMain.handle('web:stopAgent', () => stopWebAgent());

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
  ipcMain.handle('ai:classify', (_e, items, instruction) => classifyItems(items, instruction));
  ipcMain.handle('ai:complete', async (_e, prompt: string) => {
    try {
      return await callLLM('You are a concise helpful assistant inside a web browser.', prompt);
    } catch {
      return '(데모 모드: 설정에서 API 키를 입력하면 AI 응답이 활성화됩니다.)';
    }
  });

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
  // Download progress notifications
  session.defaultSession.on('will-download', (_event, item) => {
    const filename = item.getFilename();
    mainWindow?.webContents.send('system:downloadNotice', {
      filename,
      state: 'started',
    } satisfies DownloadNotice);

    item.once('done', (_e, state) => {
      mainWindow?.webContents.send('system:downloadNotice', {
        filename,
        state: state === 'completed' ? 'completed' : 'failed',
        savePath: item.getSavePath(),
      } satisfies DownloadNotice);
    });
  });

  // Safe media / camera / microphone / notifications handler routed through Permission Gate
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    const safeAuto = new Set(['fullscreen', 'clipboard-sanitized-write']);
    if (safeAuto.has(permission)) {
      callback(true);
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
      if (tab.view && !tab.view.webContents.isDestroyed()) {
        const pid = tab.view.webContents.getOSProcessId();
        nextMB = memByPid.get(pid) ?? 0;
      }
      const prevMB = tab.info.memoryMB ?? 0;
      if (Math.abs(nextMB - prevMB) >= 2) {
        tab.info.memoryMB = nextMB;
        changed = true;
      }
    }
    if (changed) scheduleBroadcastTabs();
  }, 3000);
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

app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    const iconPath = path.join(__dirname, '../build/icon.png');
    if (fs.existsSync(iconPath)) app.dock?.setIcon(iconPath);
  }
  setupSessionHandlers();
  registerIpcHandlers();
  createWindow();
  startTabMemorySampler();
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
