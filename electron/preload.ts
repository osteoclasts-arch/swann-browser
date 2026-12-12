import type {CodexChoice} from '../shared/types';
import { contextBridge, ipcRenderer } from 'electron';
import type {
  AdBlockStatus,
  BackgroundAgentJob,
  JobProgress,
  CompiledGene,
  DownloadItemInfo,
  DownloadNotice,
  EmergentBridge,
  EmergentHabitSuggestion,
  AskProgress,
  EvolutionProgress,
  EvolutionRequest,
  GeneExportBundle,
  GeneManifest,
  GoogleAuthNotice,
  LLMProvider,
  McpServerConfig,
  MemoryKind,
  PageSelectionEvent,
  PermissionDecision,
  PermissionRequest,
  PickedDomElement,
  SaveLLMConfigInput,
  ShellOverrideConfig,
  TabInfo,
  UpdateInfo,
  UpgradeReport,
  ViewportBounds,
  WebAgentStep,
} from '../shared/types';

const api: EmergentBridge = {
  maker: {
    sources: () => ipcRenderer.invoke('maker:sources'),
    list: () => ipcRenderer.invoke('maker:list'),
    save: (draft, id, revision) => ipcRenderer.invoke('maker:save', draft, id, revision),
    generate: (prompt, html, provider, model) => ipcRenderer.invoke('maker:generate', prompt, html, provider, model),
    test: draft => ipcRenderer.invoke('maker:test', draft),
    export: draft => ipcRenderer.invoke('maker:export', draft),
  },
  tabs: {
    list: () => ipcRenderer.invoke('tabs:list'),
    create: (url?: string, options?: { activate?: boolean; incognito?: boolean }) => ipcRenderer.invoke('tabs:create', url, options),
    activate: (id: string) => ipcRenderer.invoke('tabs:activate', id),
    close: (id: string) => ipcRenderer.invoke('tabs:close', id),
    reopenClosed: () => ipcRenderer.invoke('tabs:reopenClosed'),
    navigate: (id: string, url: string) => ipcRenderer.invoke('tabs:navigate', id, url),
    goBack: (id: string) => ipcRenderer.invoke('tabs:goBack', id),
    goForward: (id: string) => ipcRenderer.invoke('tabs:goForward', id),
    reload: (id: string, ignoreCache?: boolean) => ipcRenderer.invoke('tabs:reload', id, ignoreCache),
    stop: (id: string) => ipcRenderer.invoke('tabs:stop', id),
    showHistoryMenu: (id: string, direction: 'back' | 'forward', x?: number, y?: number) =>
      ipcRenderer.invoke('tabs:showHistoryMenu', id, direction, x, y),
    setZoom: (delta: 'in' | 'out' | 'reset') => ipcRenderer.invoke('tabs:setZoom', delta),
    reorder: (fromId: string, toId: string) => ipcRenderer.invoke('tabs:reorder', fromId, toId),
    togglePin: (id: string) => ipcRenderer.invoke('tabs:togglePin', id),
    toggleMute: (id: string) => ipcRenderer.invoke('tabs:toggleMute', id),
    duplicate: (id: string) => ipcRenderer.invoke('tabs:duplicate', id),
    setSplit: (tabId: string | null) => ipcRenderer.invoke('tabs:setSplit', tabId),
    print: (id?: string) => ipcRenderer.invoke('tabs:print', id),
    savePdf: (id?: string) => ipcRenderer.invoke('tabs:savePdf', id),
    openDevTools: (id?: string) => ipcRenderer.invoke('tabs:openDevTools', id),
    onActivate: (cb: (id: string) => void) => {
      const listener = (_: Electron.IpcRendererEvent, id: string) => cb(id);
      ipcRenderer.on('tabs:active', listener);
      return () => ipcRenderer.removeListener('tabs:active', listener);
    },
    onUpdate: (cb: (state: { tabs: TabInfo[]; activeTabId: string; splitTabId?: string | null }) => void) => {
      const listener = (_: Electron.IpcRendererEvent, state: { tabs: TabInfo[]; activeTabId: string; splitTabId?: string | null }) => cb(state);
      ipcRenderer.on('tabs:updated', listener);
      return () => ipcRenderer.removeListener('tabs:updated', listener);
    },
  },
  vault: {
    list: () => ipcRenderer.invoke('vault:list'),
    save: (e: unknown) => ipcRenderer.invoke('vault:save', e),
    remove: (id: string) => ipcRenderer.invoke('vault:remove', id),
    copy: (id: string, field?: string) => ipcRenderer.invoke('vault:copy', id, field),
    fill: (id: string, field?: string) => ipcRenderer.invoke('vault:fill', id, field),
  },
  downloads: {
    list: () => ipcRenderer.invoke('downloads:list'),
    open: (id: string) => ipcRenderer.invoke('downloads:open', id),
    showInFolder: (id: string) => ipcRenderer.invoke('downloads:showInFolder', id),
    cancel: (id: string) => ipcRenderer.invoke('downloads:cancel', id),
    clear: () => ipcRenderer.invoke('downloads:clear'),
    onUpdate: (cb: (items: DownloadItemInfo[]) => void) => {
      const listener = (_: Electron.IpcRendererEvent, items: DownloadItemInfo[]) => cb(items);
      ipcRenderer.on('downloads:updated', listener);
      return () => ipcRenderer.removeListener('downloads:updated', listener);
    },
  },
  adblock: {
    getStatus: () => ipcRenderer.invoke('adblock:getStatus'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('adblock:setEnabled', enabled),
    onUpdate: (cb: (status: AdBlockStatus) => void) => {
      const listener = (_: Electron.IpcRendererEvent, status: AdBlockStatus) => cb(status);
      ipcRenderer.on('adblock:updated', listener);
      return () => ipcRenderer.removeListener('adblock:updated', listener);
    },
  },
  member:{
    current:()=>ipcRenderer.invoke('member:current'),
    open:(login)=>ipcRenderer.invoke('member:open',login),
    logout:()=>ipcRenderer.invoke('member:logout'),
  },
  history: {
    importFromBrowser:(source)=>ipcRenderer.invoke('history:importFromBrowser',source),
    search: (query: string) => ipcRenderer.invoke('history:search', query),
    list: () => ipcRenderer.invoke('history:list'),
    remove: (url: string) => ipcRenderer.invoke('history:remove', url),
    clear: () => ipcRenderer.invoke('history:clear'),
  },
  observer: {
    getSuggestions: (dismissedIds: string[] = []) =>
      ipcRenderer.invoke('observer:getSuggestions', dismissedIds),
  },
  bookmarks: {
    list: () => ipcRenderer.invoke('bookmarks:list'),
    toggle: (url: string, title: string) => ipcRenderer.invoke('bookmarks:toggle', url, title),
    importFromBrowser: (source) => ipcRenderer.invoke('bookmarks:importFromBrowser',source),
  },
  viewport: {
    setBounds: (bounds: ViewportBounds) => ipcRenderer.send('viewport:setBounds', bounds),
    setVisible: (visible: boolean) => ipcRenderer.send('viewport:setVisible', visible),
  },
  genes: {
    list: () => ipcRenderer.invoke('genes:list'),
    plan: (req: EvolutionRequest) => ipcRenderer.invoke('genes:plan', req),
    evolve: (req: EvolutionRequest) => ipcRenderer.invoke('genes:evolve', req),
    saveAgentGene: (name: string, goal: string, intervalMinutes?: number) =>
      ipcRenderer.invoke('genes:saveAgentGene', name, goal, intervalMinutes),
    saveCode: (id: string, code: string, manifestPatch?: Partial<GeneManifest>) =>
      ipcRenderer.invoke('genes:saveCode', id, code, manifestPatch),
    toggle: (id: string, enabled: boolean) => ipcRenderer.invoke('genes:toggle', id, enabled),
    remove: (id: string) => ipcRenderer.invoke('genes:remove', id),
    exportGene: (id: string) => ipcRenderer.invoke('genes:export', id),
    auditGene: (bundle: GeneExportBundle) => ipcRenderer.invoke('genes:audit', bundle),
    importGene: (bundle: GeneExportBundle) => ipcRenderer.invoke('genes:import', bundle),
    listGallery: () => ipcRenderer.invoke('genes:listGallery'),
    installGallery: (id: string) => ipcRenderer.invoke('genes:installGallery', id),
    checkCompatibility: () => ipcRenderer.invoke('genes:checkCompatibility'),
    migrateGene: (id: string) => ipcRenderer.invoke('genes:migrateGene', id),
    onUpdate: (cb: (genes: CompiledGene[]) => void) => {
      const listener = (_: Electron.IpcRendererEvent, genes: CompiledGene[]) => cb(genes);
      ipcRenderer.on('genes:updated', listener);
      return () => ipcRenderer.removeListener('genes:updated', listener);
    },
    onProgress: (cb: (progress: EvolutionProgress) => void) => {
      const listener = (_: Electron.IpcRendererEvent, progress: EvolutionProgress) => cb(progress);
      ipcRenderer.on('genes:progress', listener);
      return () => ipcRenderer.removeListener('genes:progress', listener);
    },
  },
  shell: {
    browserMenu: (items, x, y) => ipcRenderer.invoke('shell:browserMenu', items, x, y),
    getOverride: () => ipcRenderer.invoke('shell:getOverride'),
    resetOverride: () => ipcRenderer.invoke('shell:resetOverride'),
    onUpdate: (cb: (override: ShellOverrideConfig | null) => void) => {
      const listener = (_: Electron.IpcRendererEvent, override: ShellOverrideConfig | null) => cb(override);
      ipcRenderer.on('shell:updated', listener);
      return () => ipcRenderer.removeListener('shell:updated', listener);
    },
    getTabBarMode: () => ipcRenderer.invoke('shell:getTabBarMode'),
    setTabBarMode: (mode: 'top' | 'vertical') => ipcRenderer.invoke('shell:setTabBarMode', mode),
    onTabBarMode: (cb: (mode: 'top' | 'vertical') => void) => {
      const listener = (_: Electron.IpcRendererEvent, mode: 'top' | 'vertical') => cb(mode);
      ipcRenderer.on('shell:tabBarMode', listener);
      return () => ipcRenderer.removeListener('shell:tabBarMode', listener);
    },
  },
  kant: {
    link: () => ipcRenderer.invoke('kant:link') as Promise<boolean>,
    getPower: () => ipcRenderer.invoke('kant:getPower'),
    setPreventSleep: (on: boolean) => ipcRenderer.invoke('kant:setPreventSleep', on) as Promise<boolean>,
    setLoginLaunch: (on: boolean) => ipcRenderer.invoke('kant:setLoginLaunch', on) as Promise<boolean>,
    enableNetworkWake: () => ipcRenderer.invoke('kant:enableNetworkWake'),
    onPowerUpdate: (cb: (preventSleep: boolean) => void) => {
      const listener = (_: Electron.IpcRendererEvent, on: boolean) => cb(on);
      ipcRenderer.on('kant:powerUpdated', listener);
      return () => ipcRenderer.removeListener('kant:powerUpdated', listener);
    },
    getPermissions: () => ipcRenderer.invoke('kant:getPermissions'),
    openPermission: (kind: 'screen' | 'accessibility') => ipcRenderer.invoke('kant:openPermission', kind) as Promise<boolean>,
    relaunch: () => ipcRenderer.invoke('kant:relaunch') as Promise<void>,
    onOpenSetupGuide: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on('kant:openSetupGuide', listener);
      return () => ipcRenderer.removeListener('kant:openSetupGuide', listener);
    },
  },
  codex: {
    cancelPlan:()=>ipcRenderer.invoke('codex:cancelPlan'),
    account: (action:'status'|'login'|'logout'|'cancel')=>ipcRenderer.invoke('codex:account',action),
    plan: (goal:string,history:string,choice:CodexChoice)=>ipcRenderer.invoke('codex:plan',goal,history,choice),
  },
  attach: { describe: (base64: string,codex?:CodexChoice) => ipcRenderer.invoke('attach:describe', base64,codex), extract: (name: string, base64: string) => ipcRenderer.invoke('attach:extract', name, base64) },
  plan: {
    assess: (goal: string, history: string) => ipcRenderer.invoke('plan:assess', goal, history),
    consensus: (goal: string, history: string) => ipcRenderer.invoke('plan:consensus', goal, history),
    emergent: (goal: string, history: string) => ipcRenderer.invoke('plan:emergent', goal, history),
  },
  computer: {
    getMode: () => ipcRenderer.invoke('computer:getMode') as Promise<boolean>,
    setMode: (on: boolean) => ipcRenderer.invoke('computer:setMode', on) as Promise<boolean>,
  },
  persona: {
    draft: (request: string, to?: string) => ipcRenderer.invoke('persona:draft', request, to),
    learnEdit: (draft: string, final: string, audience?: string) => ipcRenderer.invoke('persona:learnEdit', draft, final, audience) as Promise<boolean>,
    remember: (note: string) => ipcRenderer.invoke('persona:remember', note) as Promise<boolean>,
    status: () => ipcRenderer.invoke('persona:status'),
  },
  web: {
    inspectActive: () => ipcRenderer.invoke('web:inspectActive'),
    captureScreenshot: () => ipcRenderer.invoke('web:captureScreenshot'),
    pickElement: () => ipcRenderer.invoke('web:pickElement'),
    cancelPickElement: () => ipcRenderer.invoke('web:cancelPickElement'),
    findInPage: (text: string, forward = true) => ipcRenderer.invoke('web:findInPage', text, forward),
    stopFindInPage: () => ipcRenderer.invoke('web:stopFindInPage'),
    sheet: (action:import('../shared/types').SheetAction)=>ipcRenderer.invoke('web:sheet',action),
    runAgent: (goal: string, maxSteps?: number, history?: string, codex?: CodexChoice) => ipcRenderer.invoke('web:runAgent', goal, maxSteps, history,codex),
    runAgentBackground: (goal: string, maxSteps?: number, history?: string, codex?: CodexChoice, sources?: {id:string;url:string}[]) => ipcRenderer.invoke('web:runAgentBackground', goal, maxSteps, history,codex,sources),
    steerAgent: (text: string) => ipcRenderer.invoke('web:steer', text),
    stopAgent: () => ipcRenderer.invoke('web:stopAgent'),
    startBackgroundAgent: (goal: string, startUrl?: string, maxSteps?: number) =>
      ipcRenderer.invoke('web:startBackgroundAgent', goal, startUrl, maxSteps),
    listBackgroundAgents: () => ipcRenderer.invoke('web:listBackgroundAgents'),
    cancelBackgroundAgent: (jobId: string) => ipcRenderer.invoke('web:cancelBackgroundAgent', jobId),
    deleteBackgroundAgent: (jobId: string) => ipcRenderer.invoke('web:deleteBackgroundAgent', jobId),
    replySession: (jobId: string, reply: string) => ipcRenderer.invoke('web:replySession', jobId, reply),
    approveSession: (jobId: string, approved: boolean, approvalId: string) => ipcRenderer.invoke('web:approveSession', jobId, approved, approvalId),
    getSelection: () => ipcRenderer.invoke('web:getSelection'),
    querySelectorText: (selector: string) => ipcRenderer.invoke('web:querySelectorText', selector),
    highlightText: (text: string) => ipcRenderer.invoke('web:highlightText', text),
    scrollTo: (y: number) => ipcRenderer.invoke('web:scrollTo', y),
    onAgentStep: (cb: (step: WebAgentStep) => void) => {
      const listener = (_: Electron.IpcRendererEvent, step: WebAgentStep) => cb(step);
      ipcRenderer.on('web:agentStep', listener);
      return () => ipcRenderer.removeListener('web:agentStep', listener);
    },
    onJobProgress: (cb: (update: JobProgress) => void) => {
      const listener = (_: Electron.IpcRendererEvent, update: JobProgress) => cb(update);
      ipcRenderer.on('web:jobProgress', listener);
      return () => ipcRenderer.removeListener('web:jobProgress', listener);
    },
    onBackgroundJobsUpdate: (cb: (jobs: BackgroundAgentJob[]) => void) => {
      const listener = (_: Electron.IpcRendererEvent, jobs: BackgroundAgentJob[]) => cb(jobs);
      ipcRenderer.on('web:backgroundJobsUpdated', listener);
      return () => ipcRenderer.removeListener('web:backgroundJobsUpdated', listener);
    },
    onPageSelection: (cb: (sel: PageSelectionEvent) => void) => {
      const listener = (_: Electron.IpcRendererEvent, sel: PageSelectionEvent) => cb(sel);
      ipcRenderer.on('web:pageSelection', listener);
      return () => ipcRenderer.removeListener('web:pageSelection', listener);
    },
    onContextEvolve: (cb: (picked: PickedDomElement) => void) => {
      const listener = (_: Electron.IpcRendererEvent, picked: PickedDomElement) => cb(picked);
      ipcRenderer.on('web:contextEvolve', listener);
      return () => ipcRenderer.removeListener('web:contextEvolve', listener);
    },
    onFindResult: (cb: (res: { matches: number; activeMatchOrdinal: number; finalUpdate: boolean }) => void) => {
      const listener = (_: Electron.IpcRendererEvent, res: { matches: number; activeMatchOrdinal: number; finalUpdate: boolean }) => cb(res);
      ipcRenderer.on('web:findResult', listener);
      return () => ipcRenderer.removeListener('web:findResult', listener);
    },
  },
  memory: {
    list: () => ipcRenderer.invoke('memory:list'),
    search: (query: string, domain?: string, limit?: number) =>
      ipcRenderer.invoke('memory:search', query, domain, limit),
    save: (item: { kind: MemoryKind; title: string; content: string; domain?: string; tags?: string[] }) =>
      ipcRenderer.invoke('memory:save', item),
    remove: (id: string) => ipcRenderer.invoke('memory:remove', id),
  },
  habits: {
    listSuggestions: () => ipcRenderer.invoke('habits:listSuggestions'),
    dismiss: (patternKey: string) => ipcRenderer.invoke('habits:dismiss', patternKey),
    onSuggestion: (cb: (suggestion: EmergentHabitSuggestion) => void) => {
      const listener = (_: Electron.IpcRendererEvent, suggestion: EmergentHabitSuggestion) => cb(suggestion);
      ipcRenderer.on('habits:suggestion', listener);
      return () => ipcRenderer.removeListener('habits:suggestion', listener);
    },
  },
  mcp: {
    listServers: () => ipcRenderer.invoke('mcp:listServers'),
    addServer: (cfg: Omit<McpServerConfig, 'id'>) => ipcRenderer.invoke('mcp:addServer', cfg),
    removeServer: (id: string) => ipcRenderer.invoke('mcp:removeServer', id),
    connectServer: (id: string) => ipcRenderer.invoke('mcp:connectServer', id),
    listTools: () => ipcRenderer.invoke('mcp:listTools'),
    callTool: (serverId: string, toolName: string, args: Record<string, unknown>) =>
      ipcRenderer.invoke('mcp:callTool', serverId, toolName, args),
  },
  permissions: {
    onRequest: (cb: (req: PermissionRequest) => void) => {
      const listener = (_: Electron.IpcRendererEvent, req: PermissionRequest) => cb(req);
      ipcRenderer.on('permission:request', listener);
      return () => ipcRenderer.removeListener('permission:request', listener);
    },
    respond: (id: string, decision: PermissionDecision) =>
      ipcRenderer.invoke('permission:respond', id, decision),
    listAlwaysAllowed: () => ipcRenderer.invoke('permission:listAlwaysAllowed'),
    revoke: (scopeKey: string) => ipcRenderer.invoke('permission:revoke', scopeKey),
    getBlockedDomains: () => ipcRenderer.invoke('permission:getBlockedDomains'),
    setBlockedDomains: (domains: string[]) =>
      ipcRenderer.invoke('permission:setBlockedDomains', domains),
  },
  timemachine: {
    history: () => ipcRenderer.invoke('timemachine:history'),
    rollback: (hash?: string) => ipcRenderer.invoke('timemachine:rollback', hash),
  },
  ask: {
    island: state => ipcRenderer.send('ask:island', state),
    onAction: cb => {
      const listener = (_: Electron.IpcRendererEvent, action: 'close' | 'connect') => cb(action);
      ipcRenderer.on('ask:action', listener);
      return () => ipcRenderer.removeListener('ask:action', listener);
    },
    run: (question: string, context?: string) => ipcRenderer.invoke('ask:run', question, context),
    onProgress: (cb: (progress: AskProgress) => void) => {
      const listener = (_: Electron.IpcRendererEvent, progress: AskProgress) => cb(progress);
      ipcRenderer.on('ask:progress', listener);
      return () => ipcRenderer.removeListener('ask:progress', listener);
    },
  },
  ai: {
    getConfig: () => ipcRenderer.invoke('ai:getConfig'),
    saveConfig: (cfg: SaveLLMConfigInput) => ipcRenderer.invoke('ai:saveConfig', cfg),
    listModels: (provider: LLMProvider, apiKey?: string, ollamaUrl?: string) =>
      ipcRenderer.invoke('ai:listModels', provider, apiKey, ollamaUrl),
    classify: (items, instruction) => ipcRenderer.invoke('ai:classify', items, instruction),
    complete: (prompt: string) => ipcRenderer.invoke('ai:complete', prompt),
    getUsage: () => ipcRenderer.invoke('ai:getUsage'),
    resetUsage: () => ipcRenderer.invoke('ai:resetUsage'),
  },
  storage: {
    get: (geneId: string, key: string) => ipcRenderer.invoke('storage:get', geneId, key),
    set: (geneId: string, key: string, value: unknown) =>
      ipcRenderer.invoke('storage:set', geneId, key, value),
  },
  system: {
    isSafeMode: () => ipcRenderer.invoke('system:isSafeMode'),
    exitSafeMode: () => ipcRenderer.invoke('system:exitSafeMode'),
    openDevTools: () => ipcRenderer.invoke('system:openDevTools'),
    getMetrics: () => ipcRenderer.invoke('system:getMetrics'),
    getSandboxRuntime: () => ipcRenderer.invoke('system:getSandboxRuntime'),
    getUpdateRepo: () => ipcRenderer.invoke('system:getUpdateRepo'),
    setUpdateRepo: (repo: string) => ipcRenderer.invoke('system:setUpdateRepo', repo),
    checkForUpdates: () => ipcRenderer.invoke('system:checkForUpdates'),
    applyUpdateAndSelfImprove: (info: UpdateInfo) =>
      ipcRenderer.invoke('system:applyUpdateAndSelfImprove', info),
    openExternal: (url: string) => ipcRenderer.invoke('system:openExternal', url),
    retryGoogleCompat: (targetUrl?: string) => ipcRenderer.invoke('system:retryGoogleCompat', targetUrl),
    onRollbackNotice: (cb: (msg: string) => void) => {
      const listener = (_: Electron.IpcRendererEvent, msg: string) => cb(msg);
      ipcRenderer.on('system:rollbackNotice', listener);
      return () => ipcRenderer.removeListener('system:rollbackNotice', listener);
    },
    onDownloadNotice: (cb: (notice: DownloadNotice) => void) => {
      const listener = (_: Electron.IpcRendererEvent, notice: DownloadNotice) => cb(notice);
      ipcRenderer.on('system:downloadNotice', listener);
      return () => ipcRenderer.removeListener('system:downloadNotice', listener);
    },
    onUpgradeNotice: (cb: (report: UpgradeReport) => void) => {
      const listener = (_: Electron.IpcRendererEvent, report: UpgradeReport) => cb(report);
      ipcRenderer.on('system:upgradeNotice', listener);
      return () => ipcRenderer.removeListener('system:upgradeNotice', listener);
    },
    onUpdateAvailable: (cb: (info: UpdateInfo) => void) => {
      const listener = (_: Electron.IpcRendererEvent, info: UpdateInfo) => cb(info);
      ipcRenderer.on('system:updateAvailable', listener);
      return () => ipcRenderer.removeListener('system:updateAvailable', listener);
    },
    onGoogleAuthNotice: (cb: (notice: GoogleAuthNotice | null) => void) => {
      const listener = (_: Electron.IpcRendererEvent, notice: GoogleAuthNotice | null) => cb(notice);
      ipcRenderer.on('system:googleAuthNotice', listener);
      return () => ipcRenderer.removeListener('system:googleAuthNotice', listener);
    },
    onShortcut: (cb: (action: 'focus-url' | 'find' | 'slot-picker' | 'dom-picker' | 'ask-agents' | 'command-palette' | 'history' | 'bookmarks-bar' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'print' | 'devtools-tab') => void) => {
      const listener = (
        _: Electron.IpcRendererEvent,
        action: 'focus-url' | 'find' | 'slot-picker' | 'dom-picker' | 'ask-agents' | 'command-palette' | 'history' | 'bookmarks-bar' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'print' | 'devtools-tab'
      ) => cb(action);
      ipcRenderer.on('system:shortcut', listener);
      return () => ipcRenderer.removeListener('system:shortcut', listener);
    },
  },
};

contextBridge.exposeInMainWorld('emergent', api);
