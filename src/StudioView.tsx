import { mergeJobProgress } from './jobProgress';
import { StudioRibbon } from './StudioRibbon';
import React, { useEffect, useState } from 'react';
import { getRecentEmergentEvents, listLiveCapabilities } from './GeneHost';
import { t, type Locale } from './i18n';
import type {
  ApiUsageSummary,
  BackgroundAgentJob,
  CompiledGene,
  EmergentHabitSuggestion,
  GeneExportBundle,
  LLMConfig,
  LLMProvider,
  McpServerStatus,
  MemoryItem,
  MemoryKind,
  ShellOverrideConfig,
  TabBarMode,
  TimeMachineEntry,
} from '../shared/types';

interface StudioViewProps {
  locale?: Locale;
  genes: CompiledGene[];
  shellOverride: ShellOverrideConfig | null;
  tabBarMode: TabBarMode;
  onChangeTabBarMode: (mode: TabBarMode) => Promise<void> | void;
  llmConfig: LLMConfig;
  onRefreshConfig: () => Promise<void>;
  onOpenEvolution: (existingGeneId?: string, prefillPrompt?: string) => void;
  onRollback: (hash?: string) => Promise<void>;
  onBookmarksImported?: () => void;
  showToast: (msg: string) => void;
}

const PROVIDER_DEFAULTS: Record<LLMProvider, { label: string; defaultModel: string; needsKey: boolean }> = {
  demo: { label: '내장 데모 모드 (API 키 불필요)', defaultModel: 'built-in-demo', needsKey: false },
  gemini: { label: 'Google Gemini (BYOK)', defaultModel: 'auto', needsKey: true },
  anthropic: { label: 'Anthropic Claude (BYOK)', defaultModel: 'auto', needsKey: true },
  openai: { label: 'OpenAI (BYOK)', defaultModel: 'auto', needsKey: true },
  swann: { label: 'Swann 요금제', defaultModel: 'deepseek-flash', needsKey: true },
  deepseek: { label: 'DeepSeek (BYOK)', defaultModel: 'auto', needsKey: true },
  ollama: { label: 'Ollama 로컬 모델', defaultModel: 'auto', needsKey: false },
  antigravity: { label: 'Antigravity CLI (로컬 agy)', defaultModel: 'auto', needsKey: false },
};

export const StudioView: React.FC<StudioViewProps> = ({
  locale = 'ko',
  genes,
  shellOverride,
  tabBarMode,
  onChangeTabBarMode,
  llmConfig,
  onRefreshConfig,
  onOpenEvolution,
  onRollback,
  onBookmarksImported,
  showToast,
}) => {
  const [section, setSection] = useState<'genes' | 'emergence' | 'mcp' | 'timemachine' | 'settings'>('genes');
  const [busEvents, setBusEvents] = useState(() => getRecentEmergentEvents());
  const [liveCaps, setLiveCaps] = useState<string[]>(() => listLiveCapabilities());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftCode, setDraftCode] = useState('');
  const [draftWebCss, setDraftWebCss] = useState('');
  const [saveError, setSaveError] = useState('');
  const [history, setHistory] = useState<TimeMachineEntry[]>([]);

  // Phase 2 + Sprint A: MCP Host & Permissions state
  const [mcpServers, setMcpServers] = useState<McpServerStatus[]>([]);
  const [allowedScopes, setAllowedScopes] = useState<string[]>([]);
  const [blockedDomains, setBlockedDomains] = useState<string[]>([]);
  const [newBlockedDomain, setNewBlockedDomain] = useState('');
  const [mcpName, setMcpName] = useState('');
  const [mcpCommand, setMcpCommand] = useState('npx');
  const [mcpArgs, setMcpArgs] = useState('-y @modelcontextprotocol/server-filesystem /tmp');
  const [mcpTestOutput, setMcpTestOutput] = useState('');
  const [connectingMcpId, setConnectingMcpId] = useState<string | null>(null);
  const [expandedToolServers, setExpandedToolServers] = useState<Record<string, boolean>>({});

  // Settings form state + Live Model Discovery
  const [provider, setProvider] = useState<LLMProvider>(llmConfig.provider);
  const [model, setModel] = useState(llmConfig.model);
  const [stepModel, setStepModel] = useState(llmConfig.stepModel || '');
  const [roleModels, setRoleModels] = useState<Record<string, string>>(llmConfig.roleModels || {});
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [recommendedModel, setRecommendedModel] = useState('');
  const [fetchingModels, setFetchingModels] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [ollamaUrl, setOllamaUrl] = useState(llmConfig.ollamaUrl || 'http://localhost:11434');

  useEffect(() => {
    setProvider(llmConfig.provider);
    setModel(llmConfig.model);
    setStepModel(llmConfig.stepModel || '');
    setRoleModels(llmConfig.roleModels || {});
    setOllamaUrl(llmConfig.ollamaUrl || 'http://localhost:11434');
  }, [llmConfig]);

  const loadHistory = async () => {
    const entries = await window.emergent.timemachine.history();
    setHistory(entries);
  };

  const loadMcp = async () => {
    const [list, perms, blocked] = await Promise.all([
      window.emergent.mcp.listServers(),
      window.emergent.permissions.listAlwaysAllowed(),
      window.emergent.permissions.getBlockedDomains(),
    ]);
    setMcpServers(list);
    setAllowedScopes(perms);
    setBlockedDomains(blocked);
  };

  const loadModels = async (targetProvider = provider, keyOverride = apiKey, urlOverride = ollamaUrl) => {
    if (targetProvider === 'demo') {
      setAvailableModels([]);
      setRecommendedModel('');
      return;
    }
    setFetchingModels(true);
    try {
      const res = await window.emergent.ai.listModels(targetProvider, keyOverride || undefined, urlOverride);
      setAvailableModels(res.models || []);
      setRecommendedModel(res.recommended || '');
    } finally {
      setFetchingModels(false);
    }
  };

  useEffect(() => {
    if (section === 'timemachine') loadHistory();
    if (section === 'mcp' || section === 'emergence') loadMcp();
    if (section === 'settings') {
      loadModels();
      loadUsage();
    }
  }, [section]);

  useEffect(() => {
    if (section === 'emergence') {
      setBusEvents(getRecentEmergentEvents());
      setLiveCaps(listLiveCapabilities());
    }
  }, [section, genes]);

  const startEditing = (gene: CompiledGene) => {
    setEditingId(gene.manifest.id);
    setDraftCode(gene.code);
    setDraftWebCss(gene.manifest.web?.css || '');
    setSaveError('');
  };

  const handleSaveCode = async (gene: CompiledGene) => {
    setSaveError('');
    const patch = gene.manifest.web
      ? { web: { ...gene.manifest.web, css: draftWebCss } }
      : undefined;
    const res = await window.emergent.genes.saveCode(gene.manifest.id, draftCode, patch);
    if (!res.ok) {
      setSaveError(res.error || '컴파일 오류');
      return;
    }
    showToast('코드가 컴파일되어 라이브 브라우저에 즉시 반영되었습니다.');
    setEditingId(null);
  };

  const handleExport = async (id: string) => {
    const bundle = await window.emergent.genes.exportGene(id);
    if (!bundle) return;
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${id}.gene.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`${id}.gene.json 내보내기 완료`);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const bundle = JSON.parse(text) as GeneExportBundle;
      const res = await window.emergent.genes.importGene(bundle);
      if (res.ok) {
        showToast(`"${bundle.manifest.name}" 보안 검사를 통과해 설치·적용했습니다.`);
      } else {
        showToast(`가져오기 중단: ${res.error}`);
      }
    } catch (err) {
      showToast(`파일 파싱 오류: ${err instanceof Error ? err.message : String(err)}`);
    }
    e.target.value = '';
  };

  const handleAddMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mcpName.trim() || !mcpCommand.trim()) return;
    const args = mcpArgs
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const next = await window.emergent.mcp.addServer({
      name: mcpName.trim(),
      command: mcpCommand.trim(),
      args,
      enabled: true,
    });
    setMcpServers(next);
    setMcpName('');
    showToast('MCP 서버가 등록되었습니다. "연결" 버튼을 눌러 도구를 불러오세요.');
  };

  const handleConnectMcp = async (id: string) => {
    setConnectingMcpId(id);
    try {
      const status = await window.emergent.mcp.connectServer(id);
      await loadMcp();
      if (status.connected) {
        showToast(`${status.config.name} 연결 완료 (도구 ${status.tools.length}개)`);
      } else {
        showToast(`연결 실패: ${status.error || '알 수 없는 오류'}`);
      }
    } finally {
      setConnectingMcpId(null);
    }
  };

  const handleTestLocalNote = async () => {
    const res = await window.emergent.mcp.callTool('emergent-local', 'save_note', {
      filename: 'emergent-hello.md',
      content: `# 창발모델 MCP 테스트\n\n저장 시각: ${new Date().toLocaleString('ko-KR')}\n`,
    });
    setMcpTestOutput(JSON.stringify(res, null, 2));
  };

  const [checkingCompat, setCheckingCompat] = useState(false);
  const [migratingId, setMigratingId] = useState<string | null>(null);
  const [updateRepo, setUpdateRepo] = useState('');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [galleryGenes, setGalleryGenes] = useState<GeneExportBundle[]>([]);
  const [installingGalleryId, setInstallingGalleryId] = useState<string | null>(null);
  const [usageSummary, setUsageSummary] = useState<ApiUsageSummary | null>(null);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [newMemTitle, setNewMemTitle] = useState('');
  const [newMemContent, setNewMemContent] = useState('');
  const [newMemKind, setNewMemKind] = useState<MemoryKind>('preference');
  const [bgJobs, setBgJobs] = useState<BackgroundAgentJob[]>([]);
  const [habitSuggestions, setHabitSuggestions] = useState<EmergentHabitSuggestion[]>([]);

  const loadUsage = () => {
    window.emergent.ai.getUsage().then(setUsageSummary).catch(() => {});
  };

  const loadEmergentState = () => {
    window.emergent.memory.list().then(setMemories).catch(() => {});
    window.emergent.web.listBackgroundAgents().then(setBgJobs).catch(() => {});
    window.emergent.habits.listSuggestions().then(setHabitSuggestions).catch(() => {});
  };

  useEffect(() => {
    window.emergent.system.getUpdateRepo().then(setUpdateRepo).catch(() => {});
    window.emergent.genes.listGallery().then(setGalleryGenes).catch(() => {});
    loadUsage();
    loadEmergentState();
    const offProgress = window.emergent.web.onJobProgress(update => {
      setBgJobs(jobs => mergeJobProgress(jobs, update));
    });
    const offBg = window.emergent.web.onBackgroundJobsUpdate(setBgJobs);
    return () => { offProgress(); offBg(); };
  }, []);

  const handleInstallGallery = async (bundle: GeneExportBundle) => {
    setInstallingGalleryId(bundle.manifest.id);
    const res = await window.emergent.genes.installGallery(bundle.manifest.id);
    setInstallingGalleryId(null);
    if (res.ok) {
      showToast(`"${bundle.manifest.name}" 스타터 Gene 설치 완료`);
    } else {
      showToast(`설치 실패: ${res.error || '오류'}`);
    }
  };

  const handleSaveUpdateRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    const saved = await window.emergent.system.setUpdateRepo(updateRepo);
    setUpdateRepo(saved);
    showToast(saved ? `업데이트 저장소 설정 완료: ${saved}` : '업데이트 저장소 설정이 해제되었습니다.');
  };

  const handleCheckUpdateNow = async () => {
    setCheckingUpdate(true);
    const info = await window.emergent.system.checkForUpdates();
    setCheckingUpdate(false);
    if (info.error) {
      showToast(info.error);
    } else if (info.available) {
      showToast(`새 버전 v${info.latestVersion} 감지됨 — 상단 알림에서 업데이트와 자기 개선을 진행할 수 있습니다.`);
    } else {
      showToast(`현재 최신 버전(v${info.currentVersion})을 사용 중입니다.`);
    }
  };

  const handleCheckCompatibility = async () => {
    setCheckingCompat(true);
    const report = await window.emergent.genes.checkCompatibility();
    setCheckingCompat(false);
    if (report.conflictGenes.length > 0) {
      showToast(
        `호환성 점검 완료: ${report.preservedCount}개 정상 · ${report.conflictGenes.length}개 충돌 감지 (자동 업그레이드 가능)`
      );
    } else {
      showToast(`호환성 점검 완료: 모든 사용자 Gene(${report.preservedCount}개) 정상 호환`);
    }
  };

  const handleMigrateGene = async (id: string, name: string) => {
    setMigratingId(id);
    const res = await window.emergent.genes.migrateGene(id);
    setMigratingId(null);
    if (res.ok) {
      showToast(`"${name}" 최신 버전 호환 업그레이드 완료`);
    } else {
      showToast(`"${name}" 업그레이드 실패: ${res.error || '오류'}`);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await window.emergent.ai.saveConfig({
      provider,
      model,
      apiKey: apiKey || undefined,
      ollamaUrl,
      stepModel,
      roleModels: Object.fromEntries(Object.entries(roleModels).filter(([, v]) => v)),
    });
    }catch{showToast('키와 연결 상태를 확인해 주세요. 설정은 저장되지 않았습니다.');return;}
    setApiKey('');
    await onRefreshConfig();
    showToast('AI 모델 설정이 안전하게 저장되었습니다 (OS 키체인 암호화).');
  };

  const handleImportBookmarks = async () => {
    const res = await window.emergent.bookmarks.importFromBrowser();
    if (res.error) {
      showToast(res.error);
    } else {
      onBookmarksImported?.();
      showToast(`${res.source || '브라우저'}에서 북마크 ${res.imported}개를 가져왔습니다.`);
    }
  };

  return (
    <div className="internal-page">
      <div style={{ maxWidth: 1170, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16 }}>
          <div>
            <h1
              style={{
                margin: 0,
                fontSize: 22,
                fontWeight: 700,
                letterSpacing: '-0.024em',
                display: 'flex',
                alignItems: 'center',
                gap: 9,
              }}
            >
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <defs>
                  <linearGradient id="studio-sparkle" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#007aff" />
                    <stop offset="55%" stopColor="#5856d6" />
                    <stop offset="100%" stopColor="#32ade6" />
                  </linearGradient>
                </defs>
                <path
                  d="M12 2.4C13.2 8.0 16.0 10.8 21.6 12C16.0 13.2 13.2 16.0 12 21.6C10.8 16.0 8.0 13.2 2.4 12C8.0 10.8 10.8 8.0 12 2.4Z"
                  fill="url(#studio-sparkle)"
                />
              </svg>
              <span>{t(locale, 'studioTitle')}</span>
              <span style={{ fontSize: 16, fontWeight: 500, color: 'var(--muted)' }}>Evolution Studio</span>
            </h1>
            {section !== 'genes' && <p style={{ margin: '5px 0 0', color: 'var(--muted)', fontSize: 13 }}>
              {t(locale, 'studioSubtitle')}
            </p>}
          </div>
          {section !== 'genes' && <button className="pill-btn primary" onClick={() => onOpenEvolution()}>
            {t(locale, 'studioAddFeature')}
          </button>}
        </div>
        {section === 'genes' && (
          <StudioRibbon korean={locale === 'ko'} onCreate={() => onOpenEvolution()} label={t(locale, 'studioAddFeature')} />
        )}

        {/* Apple Segmented Control Sub-nav */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div className="segmented-bar">
            <button
              className={`seg-btn ${section === 'genes' ? 'active' : ''}`}
              onClick={() => setSection('genes')}
            >
              <span>{t(locale, 'studioTabGenes')}</span>
              <span
                style={{
                  fontSize: 11,
                  padding: '0 6px',
                  borderRadius: 999,
                  background: section === 'genes' ? 'var(--accent-soft)' : 'var(--well-bg)',
                  color: section === 'genes' ? 'var(--accent)' : 'var(--muted)',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {genes.length}
              </span>
            </button>
            <button
              className={`seg-btn ${section === 'emergence' ? 'active' : ''}`}
              onClick={() => setSection('emergence')}
            >
              <span>{t(locale, 'studioTabEmergence')}</span>
            </button>
            <button
              className={`seg-btn ${section === 'mcp' ? 'active' : ''}`}
              onClick={() => setSection('mcp')}
            >
              <span>{t(locale, 'studioTabMcp')}</span>
            </button>
            <button
              className={`seg-btn ${section === 'timemachine' ? 'active' : ''}`}
              onClick={() => setSection('timemachine')}
            >
              <span>{t(locale, 'studioTabTimeMachine')}</span>
            </button>
            <button
              className={`seg-btn ${section === 'settings' ? 'active' : ''}`}
              onClick={() => setSection('settings')}
            >
              <span>{t(locale, 'studioTabSettings')} ({llmConfig.provider})</span>
            </button>
          </div>

          {section === 'genes' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                className="pill-btn"
                style={{ height: 30, fontSize: 12 }}
                disabled={checkingCompat}
                onClick={handleCheckCompatibility}
                title="오픈소스 업데이트 후 사용자 Gene 호환성 및 충돌 여부를 점검합니다"
              >
                {checkingCompat ? t(locale, 'studioChecking') : t(locale, 'studioCompatCheck')}
              </button>
              <label className="pill-btn" style={{ height: 30, fontSize: 12, cursor: 'pointer' }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 3v12M7 10l5 5 5-5" />
                  <path d="M5 21h14" />
                </svg>
                <span>{t(locale, 'studioImportGene')}</span>
                <input
                  type="file"
                  accept=".json"
                  style={{ display: 'none' }}
                  onChange={handleImportFile}
                />
              </label>
            </div>
          )}
        </div>

        {/* 1. Gene Library */}
        {section === 'genes' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontSize: 12, color: 'var(--muted-light)', padding: '0 2px' }}>
              로컬 Git 저장소 <code style={{ color: 'var(--muted)' }}>~/.emergent-browser/repo/genes</code> · 외부 Gene 설치 시 자동 보안 감사 실행
            </div>

            {galleryGenes.length > 0 && (
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <strong style={{ fontSize: 13.5 }}>{t(locale, 'studioStarterGallery')} ({galleryGenes.length})</strong>
                  <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>원클릭 설치 · 기존 사용자 코드 덮어쓰기 방지</span>
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))',
                    gap: 8,
                  }}
                >
                  {galleryGenes.map((item) => {
                    const alreadyInstalled = genes.some((g) => g.manifest.id === item.manifest.id);
                    return (
                      <div
                        key={item.manifest.id}
                        style={{
                          padding: '10px 12px',
                          borderRadius: 12,
                          background: 'var(--well-bg, rgba(15,23,42,0.035))',
                          border: '0.5px solid var(--border-subtle)',
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: 12.5 }}>{item.manifest.name}</strong>
                            <span className="badge accent" style={{ fontSize: 10 }}>
                              {item.manifest.web ? 'web' : item.manifest.slots.mount}
                            </span>
                          </div>
                          <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 4, lineHeight: 1.4 }}>
                            {item.manifest.description}
                          </div>
                        </div>
                        <button
                          className={`pill-btn ${alreadyInstalled ? 'quiet' : 'primary'}`}
                          style={{ height: 26, fontSize: 11, alignSelf: 'flex-start' }}
                          disabled={installingGalleryId === item.manifest.id}
                          onClick={() => handleInstallGallery(item)}
                        >
                          {installingGalleryId === item.manifest.id
                            ? '설치 중...'
                            : alreadyInstalled
                              ? '+ 사본 설치'
                              : '+ 바로 설치'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {genes.length === 0 ? (
              <div className="card" style={{ textAlign: 'center', padding: 42 }}>
                <div style={{ fontSize: 16, fontWeight: 650, marginBottom: 8 }}>
                  {t(locale, 'studioNoGenes')}
                </div>
                <p style={{ color: 'var(--muted)', fontSize: 13, marginBottom: 16 }}>
                  상단 <strong>Ask agents</strong> 버튼을 눌러 UI 기능이나 웹페이지 개조 Gene을 만들어 보세요.
                </p>
                <button className="pill-btn primary" onClick={() => onOpenEvolution()}>
                  {t(locale, 'studioCreateFirst')}
                </button>
              </div>
            ) : (
              genes.map((gene) => (
                <div
                  key={gene.manifest.id}
                  className="card gene-card"
                  style={{ opacity: gene.manifest.enabled ? 1 : 0.72 }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16 }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 15, fontWeight: 650, letterSpacing: '-0.015em' }}>
                          {gene.manifest.name}
                        </strong>
                        {gene.manifest.web ? (
                          <span className="badge accent">
                            Web · {gene.manifest.web.urlPatterns.join(', ')}
                          </span>
                        ) : (
                          <span className="badge accent">{gene.manifest.slots.mount}</span>
                        )}
                        <span className="badge">v{gene.manifest.version}</span>
                        <span className="badge">SDK v{gene.manifest.sdkVersion ?? 1}</span>
                        <span className="badge">Risk L{gene.manifest.riskLevel}</span>
                        <span className="badge shield" title="Chromium iframe sandbox='allow-scripts' + Strict CSP">
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                          </svg>
                          Sandboxed
                        </span>
                      </div>
                      <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--muted)', lineHeight: 1.45 }}>
                        {gene.manifest.description}
                      </p>
                      <div style={{ marginTop: 4, fontSize: 11.5, color: 'var(--muted-light)' }}>
                        “{gene.manifest.createdFromPrompt}”
                      </div>
                      {(gene.manifest.upgradeConflict || gene.error) && (
                        <div
                          style={{
                            marginTop: 8,
                            padding: '8px 10px',
                            borderRadius: 10,
                            background: 'rgba(225, 29, 72, 0.08)',
                            border: '1px solid rgba(225, 29, 72, 0.25)',
                            fontSize: 12,
                            color: 'var(--danger)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 10,
                            flexWrap: 'wrap',
                          }}
                        >
                          <span style={{ flex: 1 }}>
                            <strong>업데이트 호환성 충돌 감지:</strong> {gene.manifest.upgradeConflict || gene.error}
                          </span>
                          <button
                            className="pill-btn primary"
                            style={{ height: 28, fontSize: 11.5, padding: '0 10px' }}
                            disabled={migratingId === gene.manifest.id}
                            onClick={() => handleMigrateGene(gene.manifest.id, gene.manifest.name)}
                          >
                            {migratingId === gene.manifest.id
                              ? '자동 업그레이드 중...'
                              : '새 버전에 맞게 자동 업그레이드'}
                          </button>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={gene.manifest.enabled}
                      className="apple-switch"
                      title={gene.manifest.enabled ? '활성화됨 (클릭하여 끄기)' : '비활성화됨 (클릭하여 켜기)'}
                      onClick={() => window.emergent.genes.toggle(gene.manifest.id, !gene.manifest.enabled)}
                    >
                      <span className="apple-switch-thumb" />
                    </button>
                  </div>

                  <div className="gene-card-footer">
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <button
                        className="pill-btn quiet"
                        onClick={() => onOpenEvolution(gene.manifest.id)}
                      >
                        {t(locale, 'studioImprove')}
                      </button>
                      <button
                        className="pill-btn quiet"
                        onClick={() =>
                          editingId === gene.manifest.id ? setEditingId(null) : startEditing(gene)
                        }
                      >
                        {editingId === gene.manifest.id ? t(locale, 'studioCloseEditor') : t(locale, 'studioEditCode')}
                      </button>
                      <button
                        className="pill-btn quiet"
                        onClick={() => handleExport(gene.manifest.id)}
                      >
                        {t(locale, 'studioExport')}
                      </button>
                    </div>
                    <button
                      className="pill-btn danger"
                      style={{ height: 28, padding: '0 11px', fontSize: 12 }}
                      onClick={() => window.emergent.genes.remove(gene.manifest.id)}
                    >
                      {t(locale, 'studioDelete')}
                    </button>
                  </div>

                  {editingId === gene.manifest.id && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 4 }}>
                      {gene.manifest.web && (
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                            주입 CSS (Web Gene)
                          </div>
                          <textarea
                            className="code-editor"
                            style={{ minHeight: 110 }}
                            value={draftWebCss}
                            onChange={(e) => setDraftWebCss(e.target.value)}
                            spellCheck={false}
                          />
                        </div>
                      )}
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
                          React / TypeScript 소스코드 (index.tsx)
                        </div>
                        <textarea
                          className="code-editor"
                          value={draftCode}
                          onChange={(e) => setDraftCode(e.target.value)}
                          spellCheck={false}
                        />
                      </div>
                      {saveError && (
                        <div style={{ color: 'var(--danger)', fontSize: 12, whiteSpace: 'pre-wrap' }}>
                          컴파일 오류: {saveError}
                        </div>
                      )}
                      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                        <button className="pill-btn" onClick={() => setEditingId(null)}>
                          {t(locale, 'studioCancel')}
                        </button>
                        <button
                          className="pill-btn primary"
                          onClick={() => handleSaveCode(gene)}
                        >
                          {t(locale, 'studioSaveHotswap')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* 1.5 Phase 3: Emergence Graph & Tier 2 Shell Manager */}
        {section === 'emergence' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* Tier 2 Core Shell Status */}
            <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div>
                <strong style={{ fontSize: 15 }}>Tier 2 코어 셸 테마 · 레이아웃</strong>
                <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 4 }}>
                  {shellOverride
                    ? `현재 적용됨: ${shellOverride.themeName} (레이아웃: ${shellOverride.layoutMode})`
                    : '기본 Apple Liquid Glass 코어 셸 실행 중'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="pill-btn quiet"
                  onClick={() => onOpenEvolution(undefined, '전체 브라우저를 옵시디언 다크 리퀴드 글래스 테마로 바꿔줘')}
                >
                  옵시디언 다크 글래스
                </button>
                <button
                  className="pill-btn quiet"
                  onClick={() => onChangeTabBarMode(tabBarMode === 'vertical' ? 'top' : 'vertical')}
                >
                  {tabBarMode === 'vertical' ? '상단 탭바로 전환' : '수직 탭바로 전환'}
                </button>
                <button
                  className="pill-btn quiet"
                  onClick={() => onOpenEvolution(undefined, '주소창을 화면 하단으로 내려줘')}
                >
                  하단 주소창 전환
                </button>
                {shellOverride && (
                  <button
                    className="pill-btn danger"
                    onClick={async () => {
                      await window.emergent.shell.resetOverride();
                      showToast('기본 리퀴드 글래스 셸로 복원했습니다.');
                    }}
                  >
                    기본 셸 복원
                  </button>
                )}
              </div>
            </div>

            {/* Interactive SVG Emergence Graph */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <div>
                  <strong style={{ fontSize: 15 }}>실시간 워크플로우 맵 (Swann Engine Graph)</strong>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--muted)' }}>
                    물리 샌드박스(iframe)로 격리된 Gene과 MCP 하드웨어 도구가 Swann Engine 위에서 서로 연결되는 구조입니다.
                  </p>
                </div>
                <button
                  className="pill-btn primary"
                  onClick={() =>
                    onOpenEvolution(
                      undefined,
                      '유튜브 탭 닫으면 자동으로 맥북 헤드폰 연결 끊어주는 워크플로우 만들어줘'
                    )
                  }
                >
                  + 새 워크플로우 자동화 만들기
                </button>
              </div>

              {(() => {
                const svgHeight = Math.max(250, 56 + Math.max(genes.length, mcpServers.length, 4) * 56);
                const busEventsList = ['browser:tabCreated', 'browser:tabClosed', 'browser:tabActivated', 'browser:navigated'];
                const geneY = (idx: number) => 30 + idx * 56;
                const interGeneEdges: Array<{ fromIdx: number; toIdx: number; event: string }> = [];
                genes.forEach((src, i) => {
                  (src.manifest.emits || []).forEach((ev) => {
                    genes.forEach((dst, j) => {
                      if (i !== j && (dst.manifest.subscribes || []).includes(ev)) {
                        interGeneEdges.push({ fromIdx: i, toIdx: j, event: ev });
                      }
                    });
                  });
                });

                return (
                  <svg
                    viewBox={`0 0 860 ${svgHeight}`}
                    style={{
                      width: '100%',
                      height: Math.min(460, svgHeight),
                      borderRadius: 14,
                      background: 'rgba(15, 23, 42, 0.025)',
                      border: '0.5px solid var(--border-subtle)',
                    }}
                  >
                    <defs>
                      <linearGradient id="edge-grad" x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="#007aff" stopOpacity="0.65" />
                        <stop offset="100%" stopColor="#32ade6" stopOpacity="0.85" />
                      </linearGradient>
                    </defs>

                    {/* Left Column: Browser Core Lifecycle Events */}
                    <g transform="translate(24, 30)">
                      <rect width="180" height="200" rx="14" fill="var(--surface)" stroke="var(--border)" />
                      <text x="16" y="28" fontSize="12" fontWeight="650" fill="var(--text)">Browser Core Bus</text>
                      {busEventsList.map((ev, i) => (
                        <g key={ev} transform={`translate(14, ${48 + i * 34})`}>
                          <rect width="152" height="26" rx="8" fill="var(--accent-soft)" />
                          <text x="10" y="17" fontSize="11" fill="var(--accent)">{ev}</text>
                        </g>
                      ))}
                    </g>

                    {/* Gene-to-Gene Emergent Event Arcs */}
                    {interGeneEdges.map((edge, k) => {
                      const y1 = geneY(edge.fromIdx) + 22;
                      const y2 = geneY(edge.toIdx) + 22;
                      const ctrlX = 592 + (k % 3) * 14;
                      return (
                        <path
                          key={`${edge.fromIdx}-${edge.toIdx}-${edge.event}`}
                          d={`M 552 ${y1} C ${ctrlX} ${y1}, ${ctrlX} ${y2}, 552 ${y2}`}
                          fill="none"
                          stroke="#5856d6"
                          strokeWidth="2"
                          strokeDasharray="4 3"
                        />
                      );
                    })}

                    {/* Center Column: All Sandboxed Genes */}
                    {genes.map((g, idx) => {
                      const y = geneY(idx);
                      const usesMcp = g.manifest.permissions.includes('mcp:call');
                      const subs = g.manifest.subscribes || [];
                      const subBrowserIdx = busEventsList.findIndex((ev) => subs.includes(ev));
                      const usesBrowserBus = subBrowserIdx >= 0;
                      const srcBusY = usesBrowserBus ? 91 + subBrowserIdx * 34 : 112;
                      const usesBus = Boolean(subs.length || g.manifest.emits?.length || g.manifest.provides?.length);
                      return (
                        <g key={g.manifest.id}>
                          {(usesBrowserBus || g.manifest.permissions.includes('tabs:read')) && (
                            <path
                              d={`M 204 ${srcBusY} C 260 ${srcBusY}, 270 ${y + 22}, 322 ${y + 22}`}
                              fill="none"
                              stroke={usesBrowserBus ? 'url(#edge-grad)' : 'rgba(0,122,255,0.22)'}
                              strokeWidth={usesBrowserBus ? 2.2 : 1.2}
                              strokeDasharray={usesBrowserBus ? undefined : '3 3'}
                            />
                          )}
                          {usesMcp && (
                            <path
                              d={`M 552 ${y + 22} C 600 ${y + 22}, 612 118, 654 118`}
                              fill="none"
                              stroke="url(#edge-grad)"
                              strokeWidth="2.2"
                            />
                          )}
                          <g transform={`translate(322, ${y})`}>
                            <rect
                              width="230"
                              height="44"
                              rx="12"
                              fill="var(--surface)"
                              fillOpacity={g.manifest.enabled ? 1 : 0.5}
                              stroke={usesBus ? 'var(--accent)' : 'var(--border)'}
                              strokeWidth={usesBus ? 1.4 : 1}
                            />
                            <text x="14" y="19" fontSize="12" fontWeight="600" fill="var(--text)">
                              {g.manifest.name.slice(0, 22)}
                            </text>
                            <text x="14" y="34" fontSize="10.5" fill="var(--muted)">
                              {g.manifest.web ? 'Web Gene' : g.manifest.slots.mount}
                              {g.manifest.provides?.length ? ` · +${g.manifest.provides.length} cap` : ''}
                            </text>
                          </g>
                        </g>
                      );
                    })}
                    {genes.length === 0 && (
                      <text x="360" y="140" fontSize="13" fill="var(--muted)">
                        설치된 Gene이 여기에 표시됩니다
                      </text>
                    )}

                    {/* Right Column: MCP & OS Hardware */}
                    <g transform="translate(654, 30)">
                      <rect
                        width="182"
                        height={Math.max(200, 56 + mcpServers.length * 36)}
                        rx="14"
                        fill="var(--surface)"
                        stroke="var(--border)"
                      />
                      <text x="16" y="28" fontSize="12" fontWeight="650" fill="var(--text)">MCP · macOS OS</text>
                      {mcpServers.map((s, i) => (
                        <g key={s.config.id} transform={`translate(12, ${48 + i * 36})`}>
                          <rect
                            width="158"
                            height="28"
                            rx="8"
                            fill={s.connected ? 'var(--accent-soft)' : 'var(--well-bg)'}
                          />
                          <text x="10" y="18" fontSize="10.5" fill={s.connected ? 'var(--accent)' : 'var(--muted)'}>
                            {s.config.name.slice(0, 18)} ({s.tools.length})
                          </text>
                        </g>
                      ))}
                    </g>
                  </svg>
                );
              })()}

              {/* Live CapabilityRegistry & EmergentBus Signal Log */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 650, color: 'var(--muted)' }}>
                    CapabilityRegistry ({liveCaps.length}) · 최근 EmergentBus 신호 ({busEvents.length})
                  </span>
                  <button
                    className="pill-btn"
                    style={{ height: 24, fontSize: 11 }}
                    onClick={() => {
                      setBusEvents(getRecentEmergentEvents());
                      setLiveCaps(listLiveCapabilities());
                    }}
                  >
                    새로고침
                  </button>
                </div>
                {liveCaps.length > 0 && (
                  <div className="chip-row" style={{ marginBottom: 8 }}>
                    {liveCaps.map((cap) => (
                      <span key={cap} className="badge accent">
                        {cap}
                      </span>
                    ))}
                  </div>
                )}
                <div className="chip-row">
                  {busEvents.length === 0 ? (
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                      탭을 열거나 닫으면 실시간 워크플로우 이벤트가 여기에 흐릅니다.
                    </span>
                  ) : (
                    busEvents.slice(0, 8).map((ev) => (
                      <span key={ev.id} className="badge">
                        {ev.event} ← {ev.from}
                      </span>
                    ))
                  )}
                </div>
              </div>
            </div>

            {/* Background Parallel Web Agents Pool */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ fontSize: 14.5 }}>백그라운드 병렬 에이전트 ({bgJobs.filter((j) => j.status === 'running').length} 실행 중)</strong>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                    현재 탭을 방해하지 않고 숨겨진 샌드박스 탭에서 여러 에이전트가 병렬 리서치·자동화를 수행합니다.
                  </div>
                </div>
                <button className="pill-btn quiet" onClick={loadEmergentState}>새로고침</button>
              </div>
              {bgJobs.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Ask agents → 자율 웹 조작 에이전트에서 <strong>백그라운드 실행</strong>을 눌러 병렬 작업을 시작할 수 있습니다.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {bgJobs.slice(0, 8).map((job) => (
                    <div
                      key={job.id}
                      style={{
                        padding: '8px 12px',
                        borderRadius: 12,
                        background: 'var(--well-bg)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 10,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className={`badge ${job.status === 'running' ? 'accent' : job.status === 'error' ? 'danger' : ''}`}>
                            {job.status}
                          </span>
                          <strong style={{ fontSize: 12.5 }}>{job.goal}</strong>
                          <span style={{ fontSize: 11, color: 'var(--muted)' }}>({job.steps.length} steps)</span>
                        </div>
                        {job.summary && (
                          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4, whiteSpace: 'pre-wrap' }}>
                            {job.summary.slice(0, 260)}
                          </div>
                        )}
                      </div>
                      {job.status === 'running' ? (
                        <button
                          className="pill-btn danger"
                          style={{ height: 24, fontSize: 11 }}
                          onClick={() => window.emergent.web.cancelBackgroundAgent(job.id)}
                        >
                          중지
                        </button>
                      ) : (
                        <button
                          className="pill-btn"
                          style={{ height: 24, fontSize: 11 }}
                          onClick={() => void window.emergent.web.deleteBackgroundAgent(job.id)}
                        >
                          삭제
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Persistent Local Long-Term Memory */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ fontSize: 14.5 }}>로컬 장기 메모리 ({memories.length})</strong>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                    사용자 선호·성공 워크플로우·웹 리서치 결과가 자동 축적되어 다음 시안·코딩·에이전트에 자동 반영됩니다.
                  </div>
                </div>
              </div>
              <form
                style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newMemTitle.trim() || !newMemContent.trim()) return;
                  await window.emergent.memory.save({
                    kind: newMemKind,
                    title: newMemTitle.trim(),
                    content: newMemContent.trim(),
                  });
                  setNewMemTitle('');
                  setNewMemContent('');
                  loadEmergentState();
                  showToast('장기 메모리에 저장했습니다.');
                }}
              >
                <select
                  className="glass-select"
                  style={{ width: 120 }}
                  value={newMemKind}
                  onChange={(e) => setNewMemKind(e.target.value as MemoryKind)}
                >
                  <option value="preference">선호/규칙</option>
                  <option value="workflow">워크플로우</option>
                  <option value="site-pattern">사이트 패턴</option>
                  <option value="research">리서치</option>
                </select>
                <input
                  className="url-input"
                  style={{ flex: 1, minWidth: 140 }}
                  value={newMemTitle}
                  onChange={(e) => setNewMemTitle(e.target.value)}
                  placeholder="제목 (예: 내 UI 취향)"
                />
                <input
                  className="url-input"
                  style={{ flex: 2, minWidth: 200 }}
                  value={newMemContent}
                  onChange={(e) => setNewMemContent(e.target.value)}
                  placeholder="기억할 내용 (예: 사이드바는 우측에 콤팩트하게, 다크 글래스 선호)"
                />
                <button type="submit" className="pill-btn primary">기억 추가</button>
              </form>
              {memories.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 200, overflowY: 'auto' }}>
                  {memories.slice(0, 20).map((m) => (
                    <div
                      key={m.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        padding: '6px 10px',
                        borderRadius: 10,
                        background: 'var(--well-bg)',
                        fontSize: 12,
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <span className="badge accent" style={{ fontSize: 10, marginRight: 6 }}>{m.kind}</span>
                        <strong>{m.title}</strong>
                        {m.domain && <span style={{ color: 'var(--muted)', marginLeft: 6 }}>({m.domain})</span>}
                        <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 2 }}>{m.content}</div>
                      </div>
                      <button
                        className="gene-mini-btn del"
                        aria-label={t(locale, 'studioDelete')}
                        onClick={async () => {
                          const next = await window.emergent.memory.remove(m.id);
                          setMemories(next);
                        }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Detected Emergent Habit Routines */}
            {habitSuggestions.length > 0 && (
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <strong style={{ fontSize: 14.5 }}>감지된 반복 루틴 ({habitSuggestions.length})</strong>
                {habitSuggestions.map((h) => (
                  <div
                    key={h.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      padding: '8px 10px',
                      borderRadius: 10,
                      background: 'var(--well-bg)',
                      fontSize: 12,
                    }}
                  >
                    <div>
                      <strong>{h.title}</strong>
                      <div style={{ color: 'var(--muted)', fontSize: 11.5 }}>{h.description}</div>
                    </div>
                    <button
                      className="pill-btn primary"
                      style={{ height: 26, fontSize: 11 }}
                      onClick={() => onOpenEvolution(undefined, h.suggestedPrompt)}
                    >
                      워크플로우 합성
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 2. Phase 2 MCP Host */}
        {section === 'mcp' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong style={{ fontSize: 15 }}>내장 & 외부 MCP 서버 (stdio JSON-RPC 2.0)</strong>
                  <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--muted)' }}>
                    연결된 MCP 도구는 웹 에이전트와 모든 커스텀 Gene(`sdk.mcp.callTool`)에서 Level 2 승인 후 즉시 호출할 수 있습니다.
                  </p>
                </div>
                <button className="pill-btn" onClick={handleTestLocalNote}>
                  내장 save_note 테스트 (권한 팝업)
                </button>
              </div>

              {mcpServers.map((s) => {
                const isAlwaysOnBuiltin = s.config.id === 'emergent-local' || s.config.id === 'emergent-macos';
                const isProtectedPreset = isAlwaysOnBuiltin || s.config.id === 'rea';
                const isConnecting = connectingMcpId === s.config.id;
                const isExpanded = Boolean(expandedToolServers[s.config.id]);
                const visibleTools = isExpanded ? s.tools : s.tools.slice(0, 12);
                const hiddenToolCount = s.tools.length - visibleTools.length;

                return (
                  <div
                    key={s.config.id}
                    style={{
                      padding: 14,
                      borderRadius: 14,
                      background: 'var(--well-bg)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div>
                        <strong>{s.config.name}</strong>{' '}
                        <span className={`badge ${s.connected ? 'accent' : ''}`}>
                          {isConnecting
                            ? '연결 중…'
                            : s.connected
                              ? `연결됨 · 도구 ${s.tools.length}개`
                              : '미연결'}
                        </span>
                        <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>
                          <code>{s.config.command} {s.config.args.join(' ')}</code>
                        </div>
                      </div>
                      {!isAlwaysOnBuiltin && (
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button
                            className="pill-btn"
                            disabled={isConnecting}
                            onClick={() => handleConnectMcp(s.config.id)}
                          >
                            {isConnecting ? '연결 중…' : s.connected ? '재연결' : '연결'}
                          </button>
                          {!isProtectedPreset && (
                            <button
                              className="pill-btn danger"
                              disabled={isConnecting}
                              onClick={async () => setMcpServers(await window.emergent.mcp.removeServer(s.config.id))}
                            >
                              삭제
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    {s.error && <div style={{ color: 'var(--danger)', fontSize: 12 }}>{s.error}</div>}
                    {s.tools.length > 0 && (
                      <div className="chip-row">
                        {visibleTools.map((t) => (
                          <span key={t.name} className="badge" title={t.description}>
                            {t.name}
                          </span>
                        ))}
                        {hiddenToolCount > 0 && (
                          <button
                            type="button"
                            className="pill-btn"
                            style={{ padding: '2px 8px', fontSize: 11 }}
                            onClick={() =>
                              setExpandedToolServers((prev) => ({ ...prev, [s.config.id]: true }))
                            }
                          >
                            +{hiddenToolCount}개 더 보기
                          </button>
                        )}
                        {isExpanded && s.tools.length > 12 && (
                          <button
                            type="button"
                            className="pill-btn"
                            style={{ padding: '2px 8px', fontSize: 11 }}
                            onClick={() =>
                              setExpandedToolServers((prev) => ({ ...prev, [s.config.id]: false }))
                            }
                          >
                            접기
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {mcpTestOutput && (
                <pre
                  style={{
                    margin: 0,
                    padding: 10,
                    borderRadius: 10,
                    background: 'rgba(15, 23, 42, 0.88)',
                    color: '#e2e8f0',
                    fontSize: 12,
                  }}
                >
                  {mcpTestOutput}
                </pre>
              )}
            </div>

            <form className="card" onSubmit={handleAddMcp} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <strong style={{ fontSize: 14 }}>+ 새 stdio MCP 서버 등록</strong>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 2fr auto', gap: 8 }}>
                <input
                  className="url-input"
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="서버 이름 (예: Filesystem)"
                />
                <input
                  className="url-input"
                  value={mcpCommand}
                  onChange={(e) => setMcpCommand(e.target.value)}
                  placeholder="실행 명령 (예: npx)"
                />
                <input
                  className="url-input"
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  placeholder="인자 (공백 구분)"
                />
                <button type="submit" className="pill-btn primary">
                  등록
                </button>
              </div>
            </form>

            {/* Sprint A: Always-Allowed Permission Revocation */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <strong style={{ fontSize: 14 }}>항상 허용된 고위험 권한 (Revoke 관리)</strong>
              {allowedScopes.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                  항상 허용으로 저장된 권한이 없습니다. 모든 Level 2 작업은 실행 전 승인 팝업을 거칩니다.
                </div>
              ) : (
                allowedScopes.map((scope) => (
                  <div
                    key={scope}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '8px 12px',
                      borderRadius: 12,
                      background: 'var(--well-bg)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    <code style={{ fontSize: 12.5 }}>{scope}</code>
                    <button
                      className="pill-btn danger"
                      style={{ height: 28, fontSize: 11.5 }}
                      onClick={async () => {
                        const next = await window.emergent.permissions.revoke(scope);
                        setAllowedScopes(next);
                        showToast(`권한 철회 완료: ${scope}`);
                      }}
                    >
                      권한 철회
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Privacy Excluded Domains (PRD 8.3) */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <strong style={{ fontSize: 14 }}>프라이버시 제외 도메인 (Web Gene · 웹 에이전트 · REA 차단)</strong>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)' }}>
                주요 금융·인증 도메인은 기본 차단됩니다. 사내망이나 민감한 사이트를 추가하면 모든 자동화 및 스크립트 주입에서 즉시 보호됩니다.
              </p>
              <form
                style={{ display: 'flex', gap: 8 }}
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newBlockedDomain.trim()) return;
                  const next = await window.emergent.permissions.setBlockedDomains([
                    ...blockedDomains,
                    newBlockedDomain.trim(),
                  ]);
                  setBlockedDomains(next);
                  setNewBlockedDomain('');
                  showToast('제외 도메인이 저장되어 즉시 보호가 적용되었습니다.');
                }}
              >
                <input
                  className="url-input"
                  style={{ flex: 1 }}
                  value={newBlockedDomain}
                  onChange={(e) => setNewBlockedDomain(e.target.value)}
                  placeholder="예: intranet.company.com"
                />
                <button type="submit" className="pill-btn primary">
                  도메인 추가
                </button>
              </form>
              {blockedDomains.length > 0 && (
                <div className="chip-row">
                  {blockedDomains.map((dom) => (
                    <span
                      key={dom}
                      className="badge"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                      <span>{dom}</span>
                      <button
                        type="button"
                        style={{
                          border: 'none',
                          background: 'transparent',
                          cursor: 'pointer',
                          padding: 0,
                          color: 'var(--danger)',
                          fontWeight: 700,
                        }}
                        onClick={async () => {
                          const next = await window.emergent.permissions.setBlockedDomains(
                            blockedDomains.filter((d) => d !== dom)
                          );
                          setBlockedDomains(next);
                        }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 3. Git Time Machine */}
        {section === 'timemachine' && (
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Git 타임머신 스냅샷 (Tier 0 보호)</strong>
              <button className="pill-btn" onClick={loadHistory}>
                새로고침
              </button>
            </div>
            {history.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: 13 }}>기록된 스냅샷이 없습니다.</div>
            ) : (
              history.map((item, idx) => (
                <div
                  key={item.hash}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '10px 14px',
                    borderRadius: 12,
                    background: idx === 0 ? 'var(--surface)' : 'var(--well-bg)',
                    border: '1px solid var(--border)',
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13.5, fontWeight: 550 }}>
                      <code style={{ color: 'var(--accent)', marginRight: 8 }}>{item.shortHash}</code>
                      {item.message}
                      {idx === 0 && (
                        <span className="badge accent" style={{ marginLeft: 8 }}>
                          현재 시점
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--muted)', marginTop: 3 }}>
                      {new Date(item.date).toLocaleString('ko-KR')}
                    </div>
                  </div>
                  {idx > 0 && (
                    <button
                      className="pill-btn"
                      onClick={async () => {
                        await onRollback(item.hash);
                        await loadHistory();
                      }}
                    >
                      이 시점으로 복원
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* 4. BYOK AI Settings */}
        {section === 'settings' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 650, fontSize: 15 }}>{t(locale, 'studioSettingsTabBar')}</div>
              <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 3 }}>
                상단 가로 탭바 또는 좌측 수직 탭바(사이드탭 접기 지원)를 선택하거나 코딩 요청으로 바로 전환할 수 있습니다.
              </div>
            </div>
            <div className="segmented-bar">
              <button
                type="button"
                className={`seg-btn ${tabBarMode === 'top' ? 'active' : ''}`}
                onClick={() => onChangeTabBarMode('top')}
              >
                {t(locale, 'studioSettingsTopBar')}
              </button>
              <button
                type="button"
                className={`seg-btn ${tabBarMode === 'vertical' ? 'active' : ''}`}
                onClick={() => onChangeTabBarMode('vertical')}
              >
                {t(locale, 'studioSettingsVerticalBar')}
              </button>
            </div>
          </div>
          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 650, fontSize: 15 }}>{t(locale, 'importBookmarks')}</div>
              <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 3 }}>
                Chrome, Safari 등 기존 브라우저에 저장된 북마크를 가져옵니다.
              </div>
            </div>
            <button type="button" className="pill-btn" onClick={() => void handleImportBookmarks()}>
              {t(locale, 'importBookmarks')}
            </button>
          </div>
          <form className="card" onSubmit={handleSaveSettings} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontWeight: 650, fontSize: 15 }}>{t(locale, 'studioSettingsByok')}</div>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--muted)' }}>
              API 키는 외부 서버로 전송되지 않으며 OS 보안 키체인(Electron safeStorage)에 암호화 저장됩니다.
            </p>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
              {t(locale, 'studioSettingsProvider')}
              <select
                className="glass-select"
                value={provider}
                onChange={(e) => {
                  const p = e.target.value as LLMProvider;
                  setProvider(p);
                  setModel(PROVIDER_DEFAULTS[p].defaultModel);
                  setApiKey('');
                  loadModels(p, '', ollamaUrl);
                }}
              >
                {(Object.keys(PROVIDER_DEFAULTS) as LLMProvider[]).map((p) => (
                  <option key={p} value={p}>
                    {PROVIDER_DEFAULTS[p].label}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>{t(locale, 'studioSettingsModel')}</span>
                {provider !== 'demo' && (
                  <button
                    type="button"
                    className="pill-btn quiet"
                    onClick={() => loadModels(provider, apiKey, ollamaUrl)}
                  >
                    {fetchingModels ? '조회 중...' : t(locale, 'studioSettingsRefreshModels')}
                  </button>
                )}
              </div>
              {provider === 'demo' ? (
                <input className="url-input" value="built-in-demo" disabled />
              ) : (
                <select
                  className="glass-select"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                >
                  <option value="auto">
                    최신 모델 자동 선택{recommendedModel ? ` (현재 추천: ${recommendedModel})` : ''}
                  </option>
                  {availableModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                  {model !== 'auto' && !availableModels.includes(model) && (
                    <option value={model}>{model}</option>
                  )}
                </select>
              )}
            </label>

            {provider !== 'demo' && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                <span>웹 에이전트 단계 판단 모델 (가벼운 모델 지정 시 비용 절감)</span>
                <select
                  className="glass-select"
                  value={stepModel}
                  onChange={(e) => setStepModel(e.target.value)}
                >
                  <option value="">기본 모델과 같음</option>
                  {availableModels.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                  {stepModel && !availableModels.includes(stepModel) && (
                    <option value={stepModel}>{stepModel}</option>
                  )}
                </select>
              </label>
            )}

            {provider !== 'demo' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
                <span>역할별 모델 (비우면 위 기본 모델 사용)</span>
                {([['plan', '시안 (plan)'], ['evolve', '코딩 (evolve)'], ['agent', '웹 에이전트'], ['ask', '질문 엔진 (ask)'], ['classify', '탭 분류'], ['complete', '일반 호출 (sdk.ai)']] as const).map(([role, label]) => (
                  <label key={role} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ width: 130, color: 'var(--muted)' }}>{label}</span>
                    <select
                      className="glass-select"
                      style={{ flex: 1 }}
                      value={roleModels[role] || ''}
                      onChange={(e) => setRoleModels({ ...roleModels, [role]: e.target.value })}
                    >
                      <option value="">기본 모델</option>
                      {availableModels.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                      {roleModels[role] && !availableModels.includes(roleModels[role]) && (
                        <option value={roleModels[role]}>{roleModels[role]}</option>
                      )}
                    </select>
                  </label>
                ))}
              </div>
            )}

            {PROVIDER_DEFAULTS[provider].needsKey && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                {provider==='swann'?'Swann 구독 키':'API Key'} {llmConfig.provider === provider && llmConfig.hasApiKey ? '(이미 저장됨 — 변경 시에만 입력)' : ''}
                <input
                  className="url-input"
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={provider==='swann'?'swk_…':'API 키를 입력하세요'}
                />
              </label>
            )}

            {provider === 'ollama' && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13 }}>
                Ollama 서버 주소
                <input
                  className="url-input"
                  value={ollamaUrl}
                  onChange={(e) => setOllamaUrl(e.target.value)}
                  placeholder="http://localhost:11434"
                />
              </label>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="submit" className="pill-btn primary">
                {t(locale, 'studioSettingsSave')}
              </button>
            </div>
          </form>

          <form className="card" onSubmit={handleSaveUpdateRepo} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ fontWeight: 650, fontSize: 15 }}>오픈소스 자동 업데이트 · 자기 개선 채널</div>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--muted)' }}>
              GitHub 저장소(<code>owner/repo</code>)를 연결하면 새 릴리스가 배포될 때 브라우저 한쪽에 알림이 뜨고, 사용자 Gene 백업·자기 개선과 함께 업데이트를 진행할 수 있습니다.
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                className="url-input"
                style={{ flex: 1, minWidth: 220 }}
                value={updateRepo}
                onChange={(e) => setUpdateRepo(e.target.value)}
                placeholder="예: yourname/swann-browser"
              />
              <button type="submit" className="pill-btn">
                저장소 저장
              </button>
              <button
                type="button"
                className="pill-btn primary"
                disabled={checkingUpdate}
                onClick={handleCheckUpdateNow}
              >
                {checkingUpdate ? '확인 중...' : '지금 업데이트 확인'}
              </button>
            </div>
          </form>

          {/* Coding & Agent API Usage Aggregation Card */}
          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <div>
                <div style={{ fontWeight: 650, fontSize: 15 }}>코딩 · 에이전트 API 사용량 집계</div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                  시안(plan), 코딩(evolve), 자율 웹 에이전트 호출의 실제 입·출력 토큰과 예상 비용(USD)을 로컬 집계합니다.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="pill-btn quiet" onClick={loadUsage}>
                  새로고침
                </button>
                <button
                  type="button"
                  className="pill-btn danger"
                  style={{ height: 28, fontSize: 11.5 }}
                  onClick={async () => {
                    const next = await window.emergent.ai.resetUsage();
                    setUsageSummary(next);
                    showToast('API 사용량 집계를 초기화했습니다.');
                  }}
                >
                  초기화
                </button>
              </div>
            </div>

            {usageSummary && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
                  <div style={{ padding: '10px 12px', borderRadius: 12, background: 'var(--well-bg)' }}>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>오늘 사용량</div>
                    <strong style={{ fontSize: 15, fontVariantNumeric: 'tabular-nums' }}>
                      {usageSummary.todayCalls}회 · ${usageSummary.todayCostUsd.toFixed(4)}
                    </strong>
                    <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                      {(usageSummary.todayInputTokens + usageSummary.todayOutputTokens).toLocaleString()} tok
                    </div>
                  </div>
                  <div style={{ padding: '10px 12px', borderRadius: 12, background: 'var(--well-bg)' }}>
                    <div style={{ fontSize: 11, color: 'var(--muted)' }}>누적 호출 · 예상 비용</div>
                    <strong style={{ fontSize: 15, fontVariantNumeric: 'tabular-nums' }}>
                      {usageSummary.totalCalls}회 · ${usageSummary.totalCostUsd.toFixed(4)}
                    </strong>
                    <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 2 }}>
                      입력 {usageSummary.totalInputTokens.toLocaleString()} / 출력 {usageSummary.totalOutputTokens.toLocaleString()}
                    </div>
                  </div>
                </div>

                {Object.keys(usageSummary.byProvider).length > 0 && (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {Object.entries(usageSummary.byProvider).map(([prov, stat]) => (
                      <span key={prov} className="badge" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {prov}: {stat.calls}회 · {(stat.inputTokens + stat.outputTokens).toLocaleString()} tok · ${stat.costUsd.toFixed(4)}
                      </span>
                    ))}
                  </div>
                )}

                {usageSummary.recent.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 200, overflowY: 'auto' }}>
                    {usageSummary.recent.slice(0, 15).map((item) => (
                      <div
                        key={item.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          padding: '6px 10px',
                          borderRadius: 10,
                          background: 'var(--well-bg)',
                          fontSize: 11.5,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span className="badge accent" style={{ fontSize: 10 }}>{item.operation}</span>
                          <span style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>{item.model}</span>
                          {item.label && (
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {item.label}
                            </span>
                          )}
                        </div>
                        <span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', color: 'var(--muted)' }}>
                          {item.inputTokens.toLocaleString()}→{item.outputTokens.toLocaleString()} tok · ${item.estimatedCostUsd.toFixed(4)}
                          {item.estimated ? ' (추정)' : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>아직 기록된 API 호출이 없습니다.</div>
                )}
              </>
            )}
          </div>
          </div>
        )}
      </div>
    </div>
  );
};
