import type { CompiledGene, HistoryEntry, ProactiveSuggestion, TabInfo } from '../shared/types';
import { callLLM } from './llm';
import { getBlockedDomains, getLLMConfig } from './store';
import { isSensitiveDomain, urlMatchesPatterns } from './web-agent';

export interface ObserverInput {
  tabs: TabInfo[];
  activeTabId: string;
  genes: CompiledGene[];
  history: HistoryEntry[];
  dismissedIds: string[];
}

function safeHost(url: string): string {
  try {
    if (!url || url.startsWith('emergent://')) return '';
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

/**
 * 100% Local-First Behavioral Observer (PRD 4.4)
 * Analyzes open tabs, live per-tab RAM usage, local browsing history frequency,
 * and installed Gene capabilities to surface contextual, non-intrusive evolution ideas.
 */
export function computeProactiveSuggestions(input: ObserverInput): ProactiveSuggestion[] {
  const { tabs, activeTabId, genes, history, dismissedIds } = input;
  const dismissed = new Set(dismissedIds || []);
  const geneIds = new Set(genes.map((g) => g.manifest.id));
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const suggestions: ProactiveSuggestion[] = [];

  const pushIfNew = (s: ProactiveSuggestion) => {
    if (!dismissed.has(s.id)) suggestions.push(s);
  };

  // 1. Cross-Gene Emergent Synthesis (YouTube + macOS Bluetooth coexist)
  const hasYouTube =
    tabs.some((t) => /youtube\.com/i.test(t.url)) || geneIds.has('youtube-zen-web-gene');
  if (hasYouTube && geneIds.has('macos-bluetooth-audio') && !geneIds.has('emergent-media-exit-guard')) {
    pushIfNew({
      id: 'proactive-emergent-bt',
      badge: '🕸 창발 합성 제안',
      title: '유튜브 탭 닫으면 헤드폰 자동 해제할까요?',
      description: '유튜브와 맥북 블루투스 Gene이 모두 활성화되어 있습니다. 두 기능을 엮어 자동화할 수 있어요.',
      prompt: '유튜브 탭 닫으면 자동으로 맥북 헤드폰 연결 끊어주는 창발 자동화 만들어줘',
      targetSlot: 'bottom-bar',
      reason: 'gene-combination',
    });
  }

  // 2. Heavy-RAM Tab Signal (>= 300MB live workingSetSize)
  const heavyTab = tabs
    .filter((t) => (t.memoryMB ?? 0) >= 300)
    .sort((a, b) => (b.memoryMB ?? 0) - (a.memoryMB ?? 0))[0];
  if (heavyTab && !geneIds.has('memory-monitor')) {
    pushIfNew({
      id: 'proactive-heavy-ram',
      badge: '⚡ 리소스 옵저버',
      title: `"${heavyTab.title.slice(0, 18)}" 탭이 ${heavyTab.memoryMB}MB 사용 중이에요`,
      description: '하단에 실시간 탭별 메모리·CPU 모니터를 붙여 무거운 탭을 바로 정리할 수 있어요.',
      prompt: '하단에 브라우저 메모리 차지량과 CPU를 실시간으로 보여줘',
      targetSlot: 'bottom-bar',
      reason: 'high-memory',
    });
  }

  // 3. Same-Domain Multi-Tab Cluster (>= 3 open tabs on the same host)
  const hostCounts = new Map<string, TabInfo[]>();
  for (const t of tabs) {
    const h = safeHost(t.url);
    if (!h) continue;
    const arr = hostCounts.get(h) || [];
    arr.push(t);
    hostCounts.set(h, arr);
  }
  const topCluster = Array.from(hostCounts.entries())
    .filter(([, arr]) => arr.length >= 3)
    .sort((a, b) => b[1].length - a[1].length)[0];
  if (topCluster) {
    const [host, clusterTabs] = topCluster;
    pushIfNew({
      id: `proactive-cluster-${host}`,
      badge: '📚 반복 패턴 감지',
      title: `${host} 탭이 ${clusterTabs.length}개 열려 있어요`,
      description: `${host} 탭들을 한곳에 모아 비교·정리하는 전용 사이드 패널 Gene을 만들어 드릴까요?`,
      prompt: `${host}에서 열린 여러 탭을 우측 사이드바에 모아 빠르게 전환하고 요약하는 전용 패널 만들어줘`,
      targetSlot: 'right-rail',
      reason: 'domain-cluster',
    });
  }

  // 4. Frequent Repeat Domain in Local History (visitCount >= 5 without a matching Web Gene)
  const visitByHost = new Map<string, { visits: number; sampleUrl: string }>();
  for (const h of history) {
    const host = safeHost(h.url);
    if (!host) continue;
    const cur = visitByHost.get(host) || { visits: 0, sampleUrl: h.url };
    cur.visits += h.visitCount || 1;
    visitByHost.set(host, cur);
  }
  const frequent = Array.from(visitByHost.entries())
    .filter(([, meta]) => meta.visits >= 5)
    .filter(
      ([, meta]) =>
        !genes.some(
          (g) => g.manifest.web && urlMatchesPatterns(meta.sampleUrl, g.manifest.web.urlPatterns)
        )
    )
    .sort((a, b) => b[1].visits - a[1].visits)[0];
  if (frequent) {
    const [host, meta] = frequent;
    pushIfNew({
      id: `proactive-repeat-${host}`,
      badge: '🧠 로컬 히스토리 학습',
      title: `${host}에 ${meta.visits}번 방문하셨어요`,
      description: `자주 쓰는 ${host}의 불필요한 요소를 줄이고 읽기/작업 집중 UI로 개조하는 Web Gene을 만들어볼까요?`,
      prompt: `${host} 사이트에서 방해 요소를 숨기고 집중 모드로 개조하는 Web Gene 만들어줘`,
      targetSlot: 'overlay',
      reason: 'frequent-domain',
    });
  }

  // 5. YouTube Focus Mode
  if (activeTab && /youtube\.com/i.test(activeTab.url) && !geneIds.has('youtube-zen-web-gene')) {
    pushIfNew({
      id: 'proactive-youtube-zen',
      badge: '✨ 능동 제안 · Web Gene',
      title: '유튜브 쇼츠·추천 피드를 숨길까요?',
      description: '영상에만 집중할 수 있도록 유튜브 화면을 실시간 개조하는 Web Gene을 바로 붙일 수 있어요.',
      prompt: '유튜브 쇼츠와 추천 피드 숨기는 집중 모드 Web Gene 만들어줘',
      reason: 'active-site',
    });
  }

  // 6. Tab Clutter (>= 6 open tabs)
  if (tabs.length >= 6 && !geneIds.has('vertical-project-tabs')) {
    pushIfNew({
      id: 'proactive-vertical-tabs',
      badge: '✨ 능동 제안 · UI 진화',
      title: `열린 탭이 ${tabs.length}개예요. 수직 탭바로 정리할까요?`,
      description: '프로젝트별로 자동 분류되는 리퀴드 글래스 수직 탭바를 재시작 없이 즉시 붙여드릴게요.',
      prompt: '탭이 너무 많아. 왼쪽에 프로젝트별로 자동 분류되는 수직 탭바 만들어줘',
      targetSlot: 'left-rail',
      reason: 'tab-clutter',
    });
  }

  return suggestions;
}

let lastAiObserverRunAt = 0;
let cachedAiFingerprint = '';
let cachedAiSuggestion: ProactiveSuggestion | null = null;

/**
 * Optional BYOK LLM Proactive Observer (PRD 4.4 P2):
 * Only runs when fast local heuristics have no pending card, a real BYOK key is configured,
 * and at least 3 non-sensitive web tabs are open. Throttled to once per 10 minutes & cached by domain set.
 */
export async function getProactiveSuggestionsWithAI(
  input: ObserverInput
): Promise<ProactiveSuggestion[]> {
  const heuristic = computeProactiveSuggestions(input);
  if (heuristic.length > 0) return heuristic;

  const cfg = getLLMConfig();
  if (cfg.provider === 'demo' || !cfg.hasApiKey) return [];

  const blocked = getBlockedDomains();
  const safeTabs = input.tabs.filter(
    (t) => /^https?:\/\//i.test(t.url) && !isSensitiveDomain(t.url, blocked)
  );
  if (safeTabs.length < 3) return [];

  const domains = Array.from(new Set(safeTabs.map((t) => safeHost(t.url)).filter(Boolean))).sort();
  const fingerprint = domains.join('|');
  const dismissed = new Set(input.dismissedIds || []);

  if (cachedAiSuggestion && cachedAiFingerprint === fingerprint) {
    return dismissed.has(cachedAiSuggestion.id) ? [] : [cachedAiSuggestion];
  }

  if (Date.now() - lastAiObserverRunAt < 10 * 60_000) return [];
  lastAiObserverRunAt = Date.now();

  try {
    const raw = await callLLM(
      'You are the Proactive Observer Agent inside Immanuel Browser. Given open tab domains and installed Genes, suggest ONE concise, practical browser Gene (UI or Web Gene) that saves the user time. Return ONLY JSON: {"id":"proactive-ai-slug","title":"<=28 chars Korean title","description":"<=70 chars Korean description","prompt":"clear Korean prompt to build this Gene","targetSlot":"left-rail"|"right-rail"|"bottom-bar"|"overlay"}',
      `Open domains: ${JSON.stringify(domains.slice(0, 10))}\nInstalled Gene IDs: ${JSON.stringify(input.genes.map((g) => g.manifest.id))}`
    );
    const s = raw.indexOf('{');
    const e = raw.lastIndexOf('}');
    if (s === -1 || e === -1) return [];
    const parsed = JSON.parse(raw.slice(s, e + 1)) as Partial<ProactiveSuggestion>;
    if (!parsed.title || !parsed.prompt) return [];
    const suggestion: ProactiveSuggestion = {
      id: parsed.id || `proactive-ai-${fingerprint.slice(0, 16)}`,
      badge: '🧠 AI 능동 제안',
      title: parsed.title,
      description: parsed.description || '현재 브라우징 패턴을 분석해 맞춤 기능을 제안했습니다.',
      prompt: parsed.prompt,
      targetSlot: parsed.targetSlot || 'right-rail',
      reason: 'ai-observer',
    };
    cachedAiFingerprint = fingerprint;
    cachedAiSuggestion = suggestion;
    return dismissed.has(suggestion.id) ? [] : [suggestion];
  } catch {
    return [];
  }
}
