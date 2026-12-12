export type SlotName =
  | 'top-bar'
  | 'tab-strip'
  | 'left-rail'
  | 'right-rail'
  | 'bottom-bar'
  | 'overlay'
  | 'new-tab';

export interface TabInfo {
  id: string;
  url: string;
  title: string;
  favicon?: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  memoryMB?: number;
  pinned?: boolean;
  audible?: boolean;
  muted?: boolean;
  zoomLevel?: number;
  incognito?: boolean;
}

export interface ViewportBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GeneCapability {
  capability: string;
  description: string;
}

export interface WebGeneConfig {
  /** Wildcard URL patterns e.g. ["*://*.youtube.com/*", "*"] */
  urlPatterns: string[];
  css?: string;
  js?: string;
}

export interface AgentGeneConfig {
  goal: string;
  maxSteps?: number;
  intervalMinutes?: number;
}

export type TabBarMode = 'top' | 'vertical';

export interface ShellOverrideConfig {
  themeName: string;
  layoutMode: 'default' | 'bottom-nav' | 'zen-compact';
  tabBarMode?: TabBarMode;
  customCss: string;
  prompt?: string;
  updatedAt: string;
}

export interface GeneManifest {
  id: string;
  name: string;
  version: string;
  sdkVersion?: number;
  origin?: 'user' | 'gallery' | 'builtin';
  upgradeConflict?: string;
  tier: 1 | 2;
  kind: Array<'ui' | 'web' | 'agent'>;
  description: string;
  createdFromPrompt: string;
  enabled: boolean;
  sandboxMode?: 'iframe' | 'trusted';
  slots: {
    mount: SlotName;
    hide?: SlotName[];
  };
  web?: WebGeneConfig;
  agent?: AgentGeneConfig;
  permissions: string[];
  riskLevel: 0 | 1 | 2;
  provides?: GeneCapability[];
  subscribes?: string[];
  emits?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CompiledGene {
  manifest: GeneManifest;
  code: string;
  bundle: string;
  error?: string;
}

export interface TimeMachineEntry {
  hash: string;
  shortHash: string;
  message: string;
  date: string;
}

export type LLMProvider = 'swann' | 'gemini' | 'anthropic' | 'openai' | 'deepseek' | 'ollama' | 'antigravity' | 'demo';

export type ModelRole = 'plan' | 'evolve' | 'agent' | 'ask' | 'classify' | 'complete';
export type RoleModels = Partial<Record<ModelRole, string>>;

export interface LLMConfig {
  plan?: 'pro' | 'max';
  provider: LLMProvider;
  model: string;
  hasApiKey: boolean;
  keyDecryptFailed?: boolean;
  ollamaUrl?: string;
  stepModel?: string; // 웹 에이전트 단계 판단용 가벼운 모델(비우면 기본 모델)
  roleModels?: RoleModels; // 역할별 모델(없는 역할은 기본 모델)
}

export interface SaveLLMConfigInput {
  provider: LLMProvider;
  model: string;
  apiKey?: string;
  ollamaUrl?: string;
  stepModel?: string; // undefined면 기존 값 유지, ''면 해제
  roleModels?: RoleModels; // undefined면 기존 값 유지
}

export type ApiUsageOperation = 'plan' | 'evolve' | 'migrate' | 'agent' | 'classify' | 'complete' | 'ask';

export interface ApiUsageEntry {
  id: string;
  timestamp: string;
  provider: LLMProvider;
  model: string;
  operation: ApiUsageOperation;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  estimated?: boolean;
  label?: string;
}

export interface ApiUsageSummary {
  totalCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCostUsd: number;
  todayCalls: number;
  todayInputTokens: number;
  todayOutputTokens: number;
  todayCostUsd: number;
  byProvider: Record<
    string,
    { calls: number; inputTokens: number; outputTokens: number; costUsd: number }
  >;
  recent: ApiUsageEntry[];
}

export interface AskIslandState {
  offset: number;
  bottom: boolean;
  message: string;
  body: string;
  error: string;
  reasons: string[];
  premises: string[];
}

export interface AskProgress {
  stage: 'probe' | 'embed' | 'generate' | 'judge';
  message: string;
  consensus?: Array<{ text: string; distance: number }>;
  premises?: string[];
}

export interface AskCandidate {
  key: string;
  strategy: string;
  body: string;
  /** 컨센서스 중심과의 코사인 거리 */
  distance: number;
  /** 새로움: 평범한 답들의 평균 거리와 견준 값(0~1) */
  N: number;
  /** 품질(0~1) */
  Q: number;
  /** 종합 점수 Q^0.6 · N^0.4 (Q<0.6이면 0) */
  S: number;
}

export interface AskResult {
  question: string;
  best: AskCandidate;
  candidates: AskCandidate[];
  consensus: Array<{ text: string; distance: number }>;
  premises: string[];
  /** 평범한 답들이 컨센서스 중심에서 떨어진 평균 거리 */
  radius: number;
  embedder: string;
  seconds: number;
}

export interface EvolutionProgress {
  stage: 'planning' | 'coding' | 'verifying' | 'committing' | 'done' | 'error';
  message: string;
  attempt?: number;
  streamPreview?: string;
}

export interface HistoryEntry {
  url: string;
  title: string;
  visitedAt: number;
  visitCount: number;
}

export interface BookmarkEntry {
  id: string;
  url: string;
  title: string;
  createdAt: number;
}

export interface DownloadNotice {
  filename: string;
  state: 'started' | 'completed' | 'failed';
  savePath?: string;
}

export interface GoogleAuthNotice {
  reason: 'rejected' | 'localhost-oauth' | 'error-400' | 'stalled';
  openUrl: string;
  retryUrl?: string;
  isPopup?: boolean;
}

export interface DownloadItemInfo {
  id: string;
  filename: string;
  url: string;
  savePath: string;
  receivedBytes: number;
  totalBytes: number;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  startedAt: string;
}

export interface AdBlockStatus {
  enabled: boolean;
  blockedCount: number;
}

export interface ProactiveSuggestion {
  id: string;
  badge: string;
  title: string;
  description: string;
  prompt: string;
  targetSlot?: SlotName;
  reason?: string;
}

export interface UpgradeReport {
  previousVersion: string;
  currentVersion: string;
  upgraded: boolean;
  preservedCount: number;
  migratedIds: string[];
  conflictGenes: Array<{ id: string; name: string; reason: string }>;
  autoHealedIds: string[];
  snapshotCreated: boolean;
}

export interface UpdateInfo {
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  repo: string;
  releaseName?: string;
  releaseNotes?: string;
  releaseUrl?: string;
  downloadUrl?: string;
  error?: string;
}

export type MemoryKind = 'preference' | 'site-pattern' | 'research' | 'workflow';

export interface MemoryItem {
  id: string;
  kind: MemoryKind;
  title: string;
  content: string;
  domain?: string;
  tags: string[];
  useCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AgentSessionMessage {
  id: string;
  role: 'user' | 'agent';
  text: string;
  ts: string;
}

export interface PendingSessionApproval {
  id: string;
  title: string;
  description: string;
  screenshot?: string;
  details?: string;
}

export interface MacCursor {
  x: number;
  y: number;
  action?: string;
  tool?: string;
  clicking?: boolean;
  step?: string;
}

export type JobProgress = { id: string; currentUrl?: string; step: WebAgentStep };

export interface BackgroundAgentJob {
  id: string;
  threadId?: string;
  goal: string;
  startUrl: string;
  currentUrl?: string;
  mode?: 'here' | 'background';
  isPanel?: boolean;
  status: 'running' | 'waiting_input' | 'waiting_approval' | 'done' | 'error' | 'cancelled';
  pendingQuestion?: string;
  pendingApproval?: PendingSessionApproval;
  steps: WebAgentStep[];
  messages?: AgentSessionMessage[];
  summary?: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface EmergentHabitSuggestion {
  id: string;
  patternKey: string;
  title: string;
  description: string;
  domains: string[];
  occurrences: number;
  suggestedPrompt: string;
}

export interface PageSelectionEvent {
  text: string;
  url: string;
  title: string;
}

export interface PickedDomElement {
  selector: string;
  tag: string;
  text: string;
  url: string;
  hostname: string;
}

export interface SiteReaBlueprint {
  url: string;
  title: string;
  metaDescription?: string;
  frameworks: string[];
  uiFeatures: string[];
  apiEndpoints: string[];
  storageKeys: string[];
  designTokens: {
    background: string;
    color: string;
    fontFamily: string;
    cssVars: Record<string, string>;
  };
  scriptCount: number;
  captureDir?: string;
  reaUsed: boolean;
  reaSummary?: string;
  reaNote?: string;
}

export interface EvolutionPlan {
  title: string;
  summary: string;
  targetSlot: SlotName;
  behaviorSteps: string[];
  permissions: string[];
  mockupHtml: string;
  /** 시안이 새 Gene이 아니라 이미 설치된 이 Gene에 기능을 얹는 것일 때 그 Gene id */
  extendsGeneId?: string;
  reaBlueprint?: SiteReaBlueprint;
}

export interface EvolutionAttachment {
  id: string;
  name: string;
  mimeType: string;
  kind: 'image' | 'text';
  /** Base64 (without data: prefix) for images, or UTF-8 text for code/text files */
  data: string;
  sizeBytes: number;
}

export interface EvolutionRequest {
  prompt: string;
  targetSlot?: SlotName;
  existingGeneId?: string;
  activeTabUrl?: string;
  pickedElement?: PickedDomElement;
  approvedPlan?: EvolutionPlan;
  attachments?: EvolutionAttachment[];
  contextTabs?: Array<{ id: string; title: string; url: string }>;
  useRea?: boolean;
  reaBlueprint?: SiteReaBlueprint;
}

export interface EvolutionPlanResult {
  ok: boolean;
  plan?: EvolutionPlan;
  error?: string;
  needsApiKey?: boolean;
}

export interface EvolutionResult {
  ok: boolean;
  action?: 'upsert' | 'delete' | 'shell';
  deletedNames?: string[];
  gene?: CompiledGene;
  shellOverride?: ShellOverrideConfig;
  tabBarMode?: TabBarMode;
  error?: string;
  usedDemo?: boolean;
  needsApiKey?: boolean;
}

export interface GeneExportBundle {
  format: 'emergent-gene-v1';
  manifest: GeneManifest;
  code: string;
}

export interface GeneSecurityAudit {
  riskLevel: 0 | 1 | 2;
  summary: string;
  findings: Array<{ severity: 'low' | 'medium' | 'high'; message: string }>;
}

export interface SystemMetrics {
  appMemoryMB: number;
  processCount: number;
  cpuPercent: number;
  systemTotalGB: number;
  systemUsedGB: number;
  systemUsedPercent: number;
  breakdown: Array<{ type: string; memoryMB: number; count: number }>;
}

// --- Phase 2: Web Action Agent ---

export interface PageElementRef {
  selected?: string;
  offscreen?: boolean;
  ref: string;
  tag: string;
  role: string;
  text: string;
  href?: string;
  type?: string;
  placeholder?: string;
}

export interface PageSnapshot {
  requiresHuman?: boolean;
  tabId: string;
  url: string;
  title: string;
  textExcerpt: string;
  elements: PageElementRef[];
}

export interface CodexChoice { model: string }
export interface CodexStatus {
  models?: { model: string; name: string; isDefault: boolean; images: boolean }[];
  state: 'out'|'waiting'|'in';
  plan?: string;
  error?: string;
  windows: { remaining: number; minutes: number|null; reset: number|null }[];
}
export interface WebAgentStep {
  step: number;
  thought: string;
  action: string;
  detail?: string;
  screenshot?: string;
  question?: string;
  answer?: string;
  status: 'running' | 'awaiting-permission' | 'awaiting-input' | 'done' | 'error';
}

export interface WebAgentResult {
  ok: boolean;
  summary: string;
  steps: WebAgentStep[];
  suggestions?: string[];
  needsApiKey?: boolean;
  error?: string;
}

// --- Phase 2: MCP Host ---

export interface McpServerConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  enabled: boolean;
}

export interface McpToolInfo {
  serverId: string;
  serverName: string;
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerStatus {
  config: McpServerConfig;
  connected: boolean;
  tools: McpToolInfo[];
  error?: string;
}

// --- Phase 2: Risk-Tiered Permission Gate ---

export interface PermissionRequest {
  oneTime?: boolean;
  id: string;
  riskLevel: 1 | 2;
  category: 'mcp' | 'web-action' | 'gene-import' | 'local-file';
  title: string;
  description: string;
  screenshot?: string;
  details: string;
  scopeKey: string;
}

/** work 모드 첨부를 글자로 바꾼 결과 */
export interface AttachmentInfo {
  name: string;
  kind: 'text' | 'image' | 'pdf' | 'unsupported';
  text: string;
  note: string;
}

/** 일을 시키기 전에 사용자가 고르고 고치는 작업 계획 */
export interface WorkPlan {
  title: string;
  why: string;
  steps: string[];
  where: 'background' | 'here';
  estimate: string;
  risks: string;
}

export type PermissionDecision = 'deny' | 'allow-once' | 'allow-always';

export interface SwannMember { name:string; email:string }
export type BrowserSource = 'Chrome'|'Safari'|'Edge';
export interface EmergentBridge {
  member: {
    current:()=>Promise<SwannMember|null>;
    open:(login:boolean)=>Promise<SwannMember|null>;
    logout:()=>Promise<void>;
  };
  maker: {
    sources: () => Promise<import('./maker').SourceTab[]>;
    list: () => Promise<import('./maker').Project[]>;
    save: (draft: import('./maker').Draft, id: string | null, revision: number) => Promise<import('./maker').Project>;
    generate: (prompt: string, html: string, provider: LLMProvider, codexModel?:string) => Promise<string>;
    test: (draft: import('./maker').Draft) => Promise<void>;
    export: (draft: import('./maker').Draft) => Promise<boolean>;
  };
  tabs: {
    list: () => Promise<{ tabs: TabInfo[]; activeTabId: string; splitTabId: string | null }>;
    create: (url?: string, options?: { activate?: boolean; incognito?: boolean }) => Promise<TabInfo>;
    activate: (id: string) => Promise<void>;
    close: (id: string) => Promise<void>;
    reopenClosed: () => Promise<TabInfo | null>;
    navigate: (id: string, url: string) => Promise<void>;
    goBack: (id: string) => Promise<void>;
    goForward: (id: string) => Promise<void>;
    reload: (id: string, ignoreCache?: boolean) => Promise<void>;
    stop: (id: string) => Promise<void>;
    showHistoryMenu: (id: string, direction: 'back' | 'forward', x?: number, y?: number) => Promise<void>;
    setZoom: (delta: 'in' | 'out' | 'reset') => Promise<number>;
    reorder: (fromId: string, toId: string) => Promise<void>;
    togglePin: (id: string) => Promise<void>;
    toggleMute: (id: string) => Promise<void>;
    duplicate: (id: string) => Promise<TabInfo | null>;
    setSplit: (tabId: string | null) => Promise<void>;
    print: (id?: string) => Promise<boolean>;
    savePdf: (id?: string) => Promise<string | null>;
    openDevTools: (id?: string) => Promise<void>;
    onActivate: (cb: (id: string) => void) => () => void;
    onUpdate: (cb: (state: { tabs: TabInfo[]; activeTabId: string; splitTabId?: string | null }) => void) => () => void;
  };
  vault: {
    list: () => Promise<{ id: string; kind: 'password' | 'apikey'; label: string; site?: string; username?: string }[]>;
    save: (e: { kind: 'password' | 'apikey'; label: string; site?: string; username?: string; secret: string }) => Promise<void>;
    remove: (id: string) => Promise<void>;
    copy: (id: string, field?: 'secret' | 'username') => Promise<void>;
    fill: (id: string, field?: 'secret' | 'username') => Promise<boolean>;
  };
  downloads: {
    list: () => Promise<DownloadItemInfo[]>;
    open: (id: string) => Promise<void>;
    showInFolder: (id: string) => Promise<void>;
    cancel: (id: string) => Promise<void>;
    clear: () => Promise<void>;
    onUpdate: (cb: (items: DownloadItemInfo[]) => void) => () => void;
  };
  adblock: {
    getStatus: () => Promise<AdBlockStatus>;
    setEnabled: (enabled: boolean) => Promise<AdBlockStatus>;
    onUpdate: (cb: (status: AdBlockStatus) => void) => () => void;
  };
  history: {
    importFromBrowser:(source:BrowserSource)=>Promise<{imported:number;full:boolean}>;
    search: (query: string) => Promise<HistoryEntry[]>;
    list: () => Promise<HistoryEntry[]>;
    remove: (url: string) => Promise<HistoryEntry[]>;
    clear: () => Promise<void>;
  };
  observer: {
    getSuggestions: (dismissedIds?: string[]) => Promise<ProactiveSuggestion[]>;
  };
  bookmarks: {
    list: () => Promise<BookmarkEntry[]>;
    toggle: (url: string, title: string) => Promise<{ bookmarked: boolean; bookmarks: BookmarkEntry[] }>;
    importFromBrowser: (source?:BrowserSource) => Promise<{ imported: number; source: string; bookmarks: BookmarkEntry[]; error?: string }>;
  };
  viewport: {
    setBounds: (bounds: ViewportBounds) => void;
    setVisible: (visible: boolean) => void;
  };
  genes: {
    list: () => Promise<CompiledGene[]>;
    plan: (req: EvolutionRequest) => Promise<EvolutionPlanResult>;
    evolve: (req: EvolutionRequest) => Promise<EvolutionResult>;
    saveAgentGene: (name: string, goal: string, intervalMinutes?: number) => Promise<EvolutionResult>;
    saveCode: (id: string, code: string, manifestPatch?: Partial<GeneManifest>) => Promise<EvolutionResult>;
    toggle: (id: string, enabled: boolean) => Promise<CompiledGene[]>;
    remove: (id: string) => Promise<CompiledGene[]>;
    exportGene: (id: string) => Promise<GeneExportBundle | null>;
    auditGene: (bundle: GeneExportBundle) => Promise<GeneSecurityAudit>;
    importGene: (bundle: GeneExportBundle) => Promise<EvolutionResult>;
    listGallery: () => Promise<GeneExportBundle[]>;
    installGallery: (id: string) => Promise<EvolutionResult>;
    checkCompatibility: () => Promise<UpgradeReport>;
    migrateGene: (id: string) => Promise<EvolutionResult>;
    onUpdate: (cb: (genes: CompiledGene[]) => void) => () => void;
    onProgress: (cb: (progress: EvolutionProgress) => void) => () => void;
  };
  shell: {
    browserMenu: (items: {label: string; group: boolean}[], x: number, y: number) => Promise<number>;
    getOverride: () => Promise<ShellOverrideConfig | null>;
    resetOverride: () => Promise<void>;
    onUpdate: (cb: (override: ShellOverrideConfig | null) => void) => () => void;
    getTabBarMode: () => Promise<TabBarMode>;
    setTabBarMode: (mode: TabBarMode) => Promise<TabBarMode>;
    onTabBarMode: (cb: (mode: TabBarMode) => void) => () => void;
  };
  kant: {
    link: () => Promise<boolean>;
    getPower: () => Promise<{ preventSleep: boolean; loginLaunch: boolean; womp: boolean; powernap: boolean }>;
    setPreventSleep: (on: boolean) => Promise<boolean>;
    setLoginLaunch: (on: boolean) => Promise<boolean>;
    enableNetworkWake: () => Promise<{ ok: boolean; womp: boolean; powernap: boolean; error?: string }>;
    onPowerUpdate: (cb: (preventSleep: boolean) => void) => () => void;
    getPermissions: () => Promise<{
      platform: string;
      screen: boolean;
      accessibility: boolean;
      computerMode: boolean;
      linked: boolean;
      preventSleep: boolean;
    }>;
    openPermission: (kind: 'screen' | 'accessibility') => Promise<boolean>;
    relaunch: () => Promise<void>;
    onOpenSetupGuide: (cb: () => void) => () => void;
  };
  codex: {
    cancelPlan:()=>Promise<void>;
    account: (action:'status'|'login'|'logout'|'cancel')=>Promise<CodexStatus>;
    plan: (goal:string, history:string, choice:CodexChoice)=>Promise<{ok:true;plan:WorkPlan}|{ok:false;error:string}>;
  };
  attach: { describe: (base64: string, codex?: CodexChoice) => Promise<string>; extract: (name: string, base64: string) => Promise<AttachmentInfo> };
  plan: {
    assess: (goal: string, history: string) => Promise<{ ok: true; evolve: boolean; complex: boolean; reason: string } | { ok: false; error: string }>;
    consensus: (goal: string, history: string) => Promise<{ ok: true; plan: WorkPlan } | { ok: false; error: string }>;
    emergent: (goal: string, history: string) => Promise<{ ok: true; plan: WorkPlan } | { ok: false; error: string }>;
  };
  computer: { getMode: () => Promise<boolean>; setMode: (on: boolean) => Promise<boolean> };
  persona: {
    draft: (request: string, to?: string) => Promise<{ ok: true; text: string; to: string; audience: string; thin: boolean } | { ok: false; error: string }>;
    learnEdit: (draft: string, final: string, audience?: string) => Promise<boolean>;
    remember: (note: string) => Promise<boolean>;
    status: () => Promise<
      | { ok: true; exportedAt: string; nodes: number; samples: number; people: number; pending: number }
      | { ok: false; error: string }
    >;
  };
  web: {
    inspectActive: () => Promise<PageSnapshot | null>;
    captureScreenshot: () => Promise<EvolutionAttachment | null>;
    pickElement: () => Promise<PickedDomElement | null>;
    cancelPickElement: () => Promise<void>;
    findInPage: (text: string, forward?: boolean) => Promise<void>;
    stopFindInPage: () => Promise<void>;
    sheet: (action:SheetAction)=>Promise<WorkSheet[]>;
    runAgent: (goal: string, maxSteps?: number, history?: string, codex?: CodexChoice) => Promise<WebAgentResult>;
    runAgentBackground: (goal: string, maxSteps?: number, history?: string, codex?: CodexChoice, sources?: {id:string;url:string}[]) => Promise<WebAgentResult & { jobId?: string; finalUrl?: string }>;
    steerAgent: (text: string) => Promise<{ ok: boolean; mode?: 'answered' | 'steered' | 'followup'; error?: string }>;
    stopAgent: () => Promise<void>;
    startBackgroundAgent: (goal: string, startUrl?: string, maxSteps?: number) => Promise<BackgroundAgentJob>;
    listBackgroundAgents: () => Promise<BackgroundAgentJob[]>;
    cancelBackgroundAgent: (jobId: string) => Promise<void>;
    deleteBackgroundAgent: (jobId: string) => Promise<void>;
    replySession: (jobId: string, reply: string) => Promise<{ ok: boolean; mode?: 'answered' | 'steered' | 'followup'; error?: string }>;
    approveSession: (jobId: string, approved: boolean, approvalId: string) => Promise<{ ok: boolean }>;
    getSelection: () => Promise<PageSelectionEvent | null>;
    querySelectorText: (selector: string) => Promise<string[]>;
    highlightText: (text: string) => Promise<number>;
    scrollTo: (y: number) => Promise<void>;
    onAgentStep: (cb: (step: WebAgentStep) => void) => () => void;
    onJobProgress: (cb: (update: JobProgress) => void) => () => void;
    onBackgroundJobsUpdate: (cb: (jobs: BackgroundAgentJob[]) => void) => () => void;
    onPageSelection: (cb: (sel: PageSelectionEvent) => void) => () => void;
    onContextEvolve: (cb: (picked: PickedDomElement) => void) => () => void;
    onFindResult: (cb: (res: { matches: number; activeMatchOrdinal: number; finalUpdate: boolean }) => void) => () => void;
  };
  memory: {
    list: () => Promise<MemoryItem[]>;
    search: (query: string, domain?: string, limit?: number) => Promise<MemoryItem[]>;
    save: (item: { kind: MemoryKind; title: string; content: string; domain?: string; tags?: string[] }) => Promise<MemoryItem>;
    remove: (id: string) => Promise<MemoryItem[]>;
  };
  habits: {
    listSuggestions: () => Promise<EmergentHabitSuggestion[]>;
    dismiss: (patternKey: string) => Promise<void>;
    onSuggestion: (cb: (suggestion: EmergentHabitSuggestion) => void) => () => void;
  };
  mcp: {
    listServers: () => Promise<McpServerStatus[]>;
    addServer: (cfg: Omit<McpServerConfig, 'id'>) => Promise<McpServerStatus[]>;
    removeServer: (id: string) => Promise<McpServerStatus[]>;
    connectServer: (id: string) => Promise<McpServerStatus>;
    listTools: () => Promise<McpToolInfo[]>;
    callTool: (serverId: string, toolName: string, args: Record<string, unknown>) => Promise<{ ok: boolean; content?: unknown; error?: string }>;
  };
  permissions: {
    onRequest: (cb: (req: PermissionRequest) => void) => () => void;
    respond: (id: string, decision: PermissionDecision) => Promise<void>;
    listAlwaysAllowed: () => Promise<string[]>;
    revoke: (scopeKey: string) => Promise<string[]>;
    getBlockedDomains: () => Promise<string[]>;
    setBlockedDomains: (domains: string[]) => Promise<string[]>;
  };
  timemachine: {
    history: () => Promise<TimeMachineEntry[]>;
    rollback: (hash?: string) => Promise<{ ok: boolean; genes: CompiledGene[]; error?: string }>;
  };
  ask: {
    island: (state: AskIslandState | null) => void;
    onAction: (cb: (action: 'close' | 'connect') => void) => () => void;
    run: (question: string, context?: string) => Promise<{ ok: true; result: AskResult } | { ok: false; error: string }>;
    onProgress: (cb: (progress: AskProgress) => void) => () => void;
  };
  ai: {
    getConfig: () => Promise<LLMConfig>;
    saveConfig: (cfg: SaveLLMConfigInput) => Promise<LLMConfig>;
    listModels: (provider: LLMProvider, apiKey?: string, ollamaUrl?: string) => Promise<{ models: string[]; recommended: string; error?: string }>;
    classify: (items: Array<{ id: string; title: string; url: string }>, instruction?: string) => Promise<Record<string, string>>;
    complete: (prompt: string) => Promise<string>;
    getUsage: () => Promise<ApiUsageSummary>;
    resetUsage: () => Promise<ApiUsageSummary>;
  };
  storage: {
    get: (geneId: string, key: string) => Promise<unknown>;
    set: (geneId: string, key: string, value: unknown) => Promise<void>;
  };
  system: {
    isSafeMode: () => Promise<boolean>;
    exitSafeMode: () => Promise<boolean>;
    openDevTools: () => Promise<void>;
    getMetrics: () => Promise<SystemMetrics>;
    getSandboxRuntime: () => Promise<string>;
    getUpdateRepo: () => Promise<string>;
    setUpdateRepo: (repo: string) => Promise<string>;
    checkForUpdates: () => Promise<UpdateInfo>;
    applyUpdateAndSelfImprove: (info: UpdateInfo) => Promise<{ ok: boolean; message: string; report?: UpgradeReport }>;
    openExternal: (url: string) => Promise<boolean>;
    retryGoogleCompat: (targetUrl?: string) => Promise<boolean>;
    onRollbackNotice: (cb: (msg: string) => void) => () => void;
    onDownloadNotice: (cb: (notice: DownloadNotice) => void) => () => void;
    onUpgradeNotice: (cb: (report: UpgradeReport) => void) => () => void;
    onUpdateAvailable: (cb: (info: UpdateInfo) => void) => () => void;
    onGoogleAuthNotice: (cb: (notice: GoogleAuthNotice | null) => void) => () => void;
    onShortcut: (cb: (action: 'focus-url' | 'find' | 'find-next' | 'find-prev' | 'bookmark-page' | 'slot-picker' | 'dom-picker' | 'ask-agents' | 'command-palette' | 'history' | 'bookmarks-bar' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'print' | 'devtools-tab') => void) => () => void;
  };
}

declare global {
  interface Window {
    emergent: EmergentBridge;
  }
}

export interface WorkSheetInput {
  name: string;
  mode: 'scan' | 'work' | 'project';
  roles?: string[];
  instruction: string;
  urls: string[];
  model?: string;
  calls: number;
}
export interface ProjectReport { body: string; table: string[][] }
export interface WorkRow {
  role?: string;
  source?: string;
  quotes?: string[];
  excerpt?: boolean;
  url: string;
  status: 'pending' | 'running' | 'found' | 'absent' | 'blocked' | 'review' | 'answered' | 'verified';
  note: string;
  updated?: string;
}
export interface WorkSheet extends Omit<WorkSheetInput, 'urls' | 'roles'> {
  checks?: {item:string;proof:string}[];
  draft?: ProjectReport;
  report?: ProjectReport;
  correction?: string;
  id: string;
  rows: WorkRow[];
  used: number;
  reason: string;
  running: boolean;
}
export type SheetAction =
  | { op: 'list' }
  | { op: 'prepare'; input: WorkSheetInput }
  | { op: 'start' | 'pause' | 'remove' | 'extend'; id: string }
  | { op: 'export'; id:string; format:'md'|'csv' }
  | { op: 'verify'; id: string; index: number };
