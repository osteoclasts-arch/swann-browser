import { tabRequest } from '../shared/tabLayout';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  compileGeneSource,
  getLLMConfig,
  getResolvedApiKey,
  loadAllGenes,
  recordApiUsage,
  removeGene,
  resetShellOverride,
  saveGene,
  saveMemory,
  saveShellOverride,
  searchMemory,
} from './store';
import {
  buildDemoGene,
  createScheduledAgentGene,
  matchBuiltInShellOverride,
  type GeneratedGenePayload,
} from './demo-genes';
import { listAllMcpTools } from './mcp-host';
import { callKantRelayVision } from './kant-bridge';
import type {
  ApiUsageOperation,
  CompiledGene,
  EvolutionAttachment,
  EvolutionPlan,
  EvolutionPlanResult,
  EvolutionProgress,
  EvolutionRequest,
  EvolutionResult,
  GeneManifest,
  LLMProvider,
  ShellOverrideConfig,
  SiteReaBlueprint,
  SlotName,
} from '../shared/types';

function formatReaBlueprintPrompt(bp?: SiteReaBlueprint): string {
  if (!bp) return '';
  return [
    'SITE FEATURE DECONSTRUCTION BLUEPRINT (captured from the currently open website via REA + live DOM/resource inspection):',
    `- URL: ${bp.url}`,
    `- Title: ${bp.title}${bp.metaDescription ? ` — ${bp.metaDescription}` : ''}`,
    bp.frameworks.length > 0 ? `- Detected Frameworks: ${bp.frameworks.join(', ')}` : '',
    bp.uiFeatures.length > 0 ? `- Observed Interactive UI Features & Controls:\n  * ${bp.uiFeatures.slice(0, 35).join('\n  * ')}` : '',
    bp.apiEndpoints.length > 0 ? `- Observed API / Network Endpoints:\n  * ${bp.apiEndpoints.slice(0, 20).join('\n  * ')}` : '',
    bp.storageKeys.length > 0 ? `- Client Storage Keys: ${bp.storageKeys.slice(0, 20).join(', ')}` : '',
    `- Design Tokens: bg=${bp.designTokens.background}, color=${bp.designTokens.color}, font=${bp.designTokens.fontFamily}`,
    bp.reaUsed && bp.reaSummary
      ? `- REA Static JS Analysis Evidence (analyze_javascript_application on ${bp.scriptCount} captured scripts):\n${bp.reaSummary}`
      : `- Static Analysis Note: ${bp.reaNote || 'DOM/resource structural deconstruction used.'}`,
    'GOAL: Reconstruct the core functional experience and workflow of this website natively inside Swann Browser as a clean, self-contained Tier 1 UI Gene (or UI+Web Gene) using ONLY the strict sdk contract and Apple Liquid Glass styling, persisting state with sdk.storage and interacting with tabs/active page where useful.',
  ]
    .filter(Boolean)
    .join('\n');
}

export { createScheduledAgentGene };

const META_AGENT_SYSTEM_PROMPT = `You are the Meta-Coding Agent inside "Swann Browser" (Emergent Browser), a calm, distraction-free, self-evolving browser built around the swann.kr floating-frame design system.

PRODUCT PURPOSE & OUTCOME VERIFICATION (CRITICAL):
- Understand the user's REAL underlying purpose, not just the literal words. Ask: "When the user uses this right after it applies, does it actually solve their workflow/focus problem end-to-end?"
- Web Genes (site customization / focus / reading modes):
  * Never hide only an inner list (e.g. #related) while leaving its empty outer sidebar column (#secondary) behind as a dead black/white void! Always hide the outer container too AND re-center/expand the main content (#primary / #columns / article) so the page looks intentionally designed.
  * For focus modes, remove all key distractions (recommendations, comments, Shorts shelves, end-screen overlays) without breaking player/page controls.
- UI Genes & Layout:
  * Match the swann.kr design system: clean white/surface cards (--surface, --bg, 1px solid --border, --text, --muted, --accent), crisp 4px spacing scale, zero AI-slop (no neon/purple gradients, no decorative buzzword badges, no redundant filler text).
  * If a sidebar/panel can collapse, ALWAYS call \`sdk.ui.setRailCollapsed(collapsed)\` and listen to \`sdk.bus.on('rail:expand', ...)\` so the host rail actually hides (0px) and the webpage expands.
  * Tab orientation is managed separately by the host. Never include tabBarMode in shell actions.

Turn the user's request into ONE of:
(A) a Tier 1 UI Gene (React + TypeScript) running inside an isolated <iframe sandbox="allow-scripts">,
(B) a Tier 1 Web Gene injecting live CSS/JS into matching websites,
(C) a Tier 2 Core Shell mutation (global theme/layout CSS override), OR
(D) deleting matching existing Gene(s).

Output format — ALWAYS use TWO separate fenced blocks (NEVER embed TSX code inside a JSON string!):

1) First, a short \`\`\`json metadata block:
- Delete: { "action": "delete", "deleteIds": ["gene-id"] }
- Tier 2 Shell: { "action": "shell", "shell": { "reset": false, "themeName": "...", "layoutMode": "default"|"bottom-nav"|"zen-compact", "customCss": "..." } }
- Upsert Gene:
\`\`\`json
{
  "action": "upsert",
  "id": "kebab-case-id",
  "name": "Concise display name",
  "description": "One-sentence summary",
  "kind": ["ui"],
  "slots": { "mount": "left-rail"|"right-rail"|"top-bar"|"tab-strip"|"bottom-bar"|"overlay"|"new-tab", "hide": [] },
  "web": { "urlPatterns": ["*://*.example.com/*"], "css": "...", "js": "..." },
  "permissions": ["tabs:read","tabs:write","web:modify","ai:classify","system:metrics","mcp:call","agent:run"],
  "riskLevel": 0,
  "provides": [{ "capability": "domain.action", "description": "..." }],
  "subscribes": ["browser:tabClosed"],
  "emits": ["custom:event"]
}
\`\`\`

2) Second (for "upsert" only), a raw \`\`\`tsx code block with the React + TypeScript component:
\`\`\`tsx
import React, { useState, useEffect } from 'react';
export default function Gene({ sdk }: { sdk: any }) { ... }
\`\`\`

STRICT SDK CONTRACT (ONLY these exact members exist on props.sdk; invalid members fail validation!):
- sdk.tabs:
  * list: Array<{ id: string; url: string; title: string; favicon?: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; memoryMB?: number }> (memoryMB is live real RAM in MB per tab; 0 for sleeping/internal tabs!)
  * activeTabId: string
  * create(url?), activate(id), close(id), navigate(id, url)
- sdk.web: inspectActive(), runAgent(goal, maxSteps?)
- sdk.page: getSelection(), querySelectorText(selector), highlightText(text), scrollTo(y) (live bidirectional bridge to the active webpage; emits "page:selection" on sdk.bus whenever the user highlights text!)
- sdk.memory: search(query, domain?, limit?), save({ kind, title, content, domain?, tags? }) (persistent local long-term memory shared across Genes and Agents)
- sdk.mcp: listTools(), callTool(serverId, toolName, args)
  * Built-in serverId="emergent-macos": bt_list_devices, bt_disconnect, bt_connect, bt_power, audio_get, audio_set, run_shortcut
  * Built-in serverId="emergent-local": save_note, list_notes, read_note
  * Built-in serverId="rea": Reverse Engineer Anything MCP (analyze_javascript_application, inspect_analysis_view, trace_application_feature, list_browser_targets, etc.)
- sdk.system: getMetrics()
- sdk.ai: classify(items, instruction?), complete(prompt)
- sdk.storage: get(key), set(key, value)
- sdk.bus: emit(event, payload?), on(event, cb), registerCapability(name, fn), invoke(name, args?)
  * Built-in browser events: "browser:tabCreated", "browser:tabClosed", "browser:tabActivated", "browser:navigated", "page:selection"
- sdk.ui: showToast(msg), openEvolution(existingGeneId?), setRailWidth(pxOrNull), setRailCollapsed(collapsed, collapsedWidth?), registerCommand(id, label, fn) (exposes command in Cmd+K Command Palette)
  * IMPORTANT for collapsible sidebars in left-rail/right-rail: ALWAYS call \`sdk.ui.setRailCollapsed(collapsed)\` (or \`sdk.ui.setRailWidth(0)\` to hide completely, \`null\` to restore) AND listen to \`sdk.bus.on('rail:expand', ...)\` when collapsing/expanding so the host rail hides completely and the main webpage viewport expands to fill the freed space!

EDITING RULE: When modifying an existing Gene, PRESERVE all of its existing features, slot, and layout unless the user explicitly asks to remove or move them. Only add or refine what the user asked for.

SANDBOX & LAYOUT RULES (CRITICAL):
- NEVER call window.confirm(), window.alert(), or window.prompt() — they are blocked in sandbox="allow-scripts" iframes. Always render inline React confirmation UI (e.g., "정리할까요? [예] [아니오]").
- Always guard arrays/fields defensively (e.g., \`(sdk.tabs.list || [])\`, \`tab.memoryMB ?? 0\`).
- Slot dimensions:
  * \`left-rail\` / \`right-rail\`: content width ~234px (256px rail minus the host's 10px inset), vertical scroll, compact cards with \`minWidth: 0\` and \`overflow: hidden; textOverflow: ellipsis\`.
  * \`bottom-bar\`: compact single-row horizontal flex bar (~38–44px height) with concise pills/buttons (use an expandable inline popover/drawer only when clicked).
  * \`top-bar\` / \`tab-strip\`: compact horizontal strip, no tall blocks.
- ALIGNMENT RULES (every Gene and every edit — adding a feature must never break the layout):
  * The host already insets rail Genes by 10px. Your root element gets NO outer padding/margin and NO fixed width: use \`width: '100%'\`, \`minWidth: 0\`, \`boxSizing: 'border-box'\`.
  * Spacing only from the 4px scale (4, 8, 12, 16). Header, search, list and footer share ONE left edge; never give sections different horizontal padding.
  * One leading column: every row type (group header, item row, sub-item) puts its icon/dot in a box of the same width at the same x offset, so all text starts on one vertical line. Nested rows indent by a whole step (12px).
  * Trailing column (counts, badges, carets, × buttons) is right-aligned with \`flexShrink: 0\`; the text between uses \`flex: 1, minWidth: 0\` + ellipsis. Hover-only buttons keep their space (toggle \`opacity\`/\`visibility\`, never mount/unmount) so text does not jump.
  * Never nest a bordered card inside another bordered card unless it is inset by >= 8px on every side.
  * Lists have a deterministic order (state the sort key in a comment) and the active item stays visible.
  * A Gene that replaces a built-in area must hide it: a vertical tab bar sets \`"hide": ["tab-strip"]\`.
  * Adding a feature = add a row/section inside the existing grid, reusing the existing style objects instead of inventing new paddings.
- ONLY import from 'react'. Style with clean Apple Liquid Glass (macOS Tahoe) aesthetics using CSS vars: var(--glass-bg), var(--glass-shadow-sm), var(--well-bg), var(--text), var(--muted), var(--accent), var(--accent-soft), var(--border), var(--border-subtle), var(--danger). Avoid heavy 1px white borders or cartoon emojis; prefer crisp 0.5px subtle borders, recessed wells, and refined spacing.`;

const FALLBACK_LATEST_MODELS: Record<LLMProvider, string[]> = {
  gemini: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-2.5-flash'],
  anthropic: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-sonnet-4-5'],
  swann: ['deepseek-flash'],
  deepseek: ['deepseek-flash'],
  openai: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-5', 'gpt-4.1'],
  ollama: ['qwen2.5-coder:7b', 'llama3.3'],
  antigravity: ['gemini-4-neon-medium', 'gemini-4-carbon-medium', 'gemini-4-neon-high', 'claude-sonnet-5-5-medium'],
  demo: ['built-in-demo'],
};

function resolveAgyBinary(): string | null {
  const home = os.homedir();
  const candidates = [
    process.env.AGY_BIN,
    path.join(home, '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
  ].filter(Boolean) as string[];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      // ignore
    }
  }
  return 'agy';
}

function listAgyModels(): Promise<string[]> {
  const bin = resolveAgyBinary() || 'agy';
  return new Promise((resolve, reject) => {
    execFile(bin, ['models'], { timeout: 8000, maxBuffer: 512 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`Antigravity CLI (agy) 실행 실패: ${(stderr || err.message).trim()}`));
        return;
      }
      const ids = stdout
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !/^fetching/i.test(l))
        .map((l) => l.split(/\s+/)[0])
        .filter((id) => /^[a-z0-9][a-z0-9._-]+$/i.test(id));
      resolve(ids);
    });
  });
}

export async function verifySwannPlan(key:string):Promise<'pro'|'max'> {
  if(!key.startsWith('swk_'))throw new Error('Swann 구독 키를 입력해 주세요.');
  const result=await fetch('https://swann.kr/api/chat',{
    headers:{'x-license-key':key},redirect:'error',signal:AbortSignal.timeout(12000)
  });
  if(!result.ok)throw new Error('요금제 확인에 실패했습니다.');
  const {plan}=await result.json() as {plan?:string};
  if(plan!=='pro'&&plan!=='max')throw new Error('유효한 구독 키가 필요합니다.');
  return plan;
}

const chatUrl = (p: LLMProvider) => (p==='swann'?'https://swann.kr/api/v1/chat/completions':p === 'deepseek' ? 'https://api.deepseek.com/chat/completions' : 'https://api.openai.com/v1/chat/completions');

const discoveringModels = new Map<string, Promise<string>>();
const resolvedAutoModelCache = new Map<string, { model: string; expiresAt: number }>();

export async function fetchAvailableModels(
  provider: LLMProvider,
  explicitApiKey?: string,
  explicitOllamaUrl?: string
): Promise<{ models: string[]; recommended: string; error?: string }> {
  const fallback = FALLBACK_LATEST_MODELS[provider] || [];
  if (provider === 'demo') return { models: ['built-in-demo'], recommended: 'built-in-demo' };

  const cfg = getLLMConfig();
  const apiKey = (explicitApiKey ?? '').trim() || getResolvedApiKey(undefined, provider);
  if(provider==='swann') return {models:fallback,recommended:fallback[0]};
  if(apiKey.startsWith('swk_'))return {models:[],recommended:'',error:'Swann 요금제를 선택하세요.'};
  const ollamaUrl = (explicitOllamaUrl || cfg.ollamaUrl || 'http://localhost:11434').replace(/\/$/, '');

  try {
    if (provider === 'anthropic') {
      if (!apiKey) return { models: fallback, recommended: fallback[0] };
      const res = await fetch('https://api.anthropic.com/v1/models', {
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { data?: Array<{ id: string; created_at?: string }> };
      const list = (data.data || [])
        .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
        .map((m) => m.id)
        .filter((id) => /claude/i.test(id));
      const best = list.find((id) => /sonnet/i.test(id)) || list.find((id) => /opus/i.test(id)) || list[0] || fallback[0];
      return { models: list.length ? list.slice(0, 20) : fallback, recommended: best };
    }

    if (provider === 'gemini') {
      if (!apiKey) return { models: fallback, recommended: fallback[0] };
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
        headers: { 'x-goog-api-key': apiKey },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { models?: Array<{ name: string; supportedGenerationMethods?: string[] }> };
      const list = (data.models || [])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => m.name.replace(/^models\//, ''))
        .filter((id) => /^gemini-/i.test(id) && !/embedding|imagen|veo|tts/i.test(id))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      const best = list.find((id) => /neon|flash|pro/i.test(id) && !/lite|exp/i.test(id)) || list[0] || fallback[0];
      return { models: list.length ? list.slice(0, 20) : fallback, recommended: best };
    }

    if (provider === 'deepseek') return { models: fallback, recommended: fallback[0] };

    if (provider === 'openai') {
      if (!apiKey) return { models: fallback, recommended: fallback[0] };
      const res = await fetch('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { data?: Array<{ id: string; created?: number }> };
      const list = (data.data || [])
        .filter((m) => /^(gpt-|o[1-9]|chatgpt)/i.test(m.id) && !/audio|realtime|transcribe|tts|image|search/i.test(m.id))
        .sort((a, b) => (b.created || 0) - (a.created || 0))
        .map((m) => m.id);
      const best = list.find((id) => /^gpt-(6|5|4\.1)/i.test(id) && !/mini|nano|luna/i.test(id)) || list[0] || fallback[0];
      return { models: list.length ? list.slice(0, 20) : fallback, recommended: best };
    }

    if (provider === 'ollama') {
      const res = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      const list = (data.models || []).map((m) => m.name);
      const best = list.find((n) => /coder|qwen|claude|llama|deepseek/i.test(n)) || list[0] || fallback[0];
      return { models: list.length ? list : fallback, recommended: best };
    }

    if (provider === 'antigravity') {
      const list = await listAgyModels();
      const best =
        list.find((id) => /^gemini-4-neon-medium$/i.test(id)) ||
        list.find((id) => /^gemini-4-carbon-medium$/i.test(id)) ||
        list.find((id) => /medium|low/i.test(id)) ||
        list[0] ||
        fallback[0];
      return { models: list.length ? list.slice(0, 30) : fallback, recommended: best };
    }
  } catch (err) {
    return { models: fallback, recommended: fallback[0], error: err instanceof Error ? err.message : String(err) };
  }

  return { models: fallback, recommended: fallback[0] };
}

async function resolveModelName(provider: LLMProvider, configuredModel: string, apiKey: string, ollamaUrl?: string): Promise<string> {
  if (provider==='swann')return 'deepseek-flash';
  if (configuredModel && configuredModel !== 'auto') return configuredModel;
  const cacheKey = `${provider}:${createHash('sha256').update(apiKey).digest('hex')}:${ollamaUrl || ''}`;
  const cached = resolvedAutoModelCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.model;
  const pending = discoveringModels.get(cacheKey);
  if (pending) return pending;
  const lookup = fetchAvailableModels(provider, apiKey, ollamaUrl).then(discovered => {
    if (!discovered.error) {
      resolvedAutoModelCache.set(cacheKey, { model: discovered.recommended, expiresAt: Date.now() + 10 * 60_000 });
    }
    return discovered.recommended;
  }).finally(() => discoveringModels.delete(cacheKey));
  discoveringModels.set(cacheKey, lookup);
  return lookup;
}

function supportsCustomTemperature(provider: LLMProvider, model: string): boolean {
  return provider !== 'openai' || !/^(o\d|gpt-5|gpt-6)/i.test(model.trim());
}

function supportsReasoningEffort(provider: LLMProvider, model: string): boolean {
  return provider === 'deepseek' && /reasoner|r1|think/i.test(model);
}

async function fetchOpenAICompat(
  provider: LLMProvider,
  apiKey: string,
  body: Record<string, unknown>,
  label: string
): Promise<Response> {
  const url = chatUrl(provider);
  const payload: Record<string, unknown> = { ...body };
  const send = () =>
    fetch(url, {
      method: 'POST',
      redirect:'error',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(120_000),
    });

  let res = await send();
  if (!res.ok && res.status === 400) {
    const errText = await res.text();
    let retried = false;
    if (payload.temperature !== undefined && /temperature/i.test(errText)) {
      delete payload.temperature;
      retried = true;
    }
    if (payload.reasoning_effort !== undefined && /reasoning_effort/i.test(errText)) {
      delete payload.reasoning_effort;
      retried = true;
    }
    if (!retried) throw new Error(`${label} (${res.status}): ${errText}`);
    res = await send();
    if (!res.ok) throw new Error(`${label} (${res.status}): ${await res.text()}`);
    return res;
  }
  if (!res.ok) throw new Error(`${label} (${res.status}): ${await res.text()}`);
  return res;
}

// Live SSE / NDJSON streaming reader shared across all 4 providers
async function readStreamChunks(
  res: Response,
  extractDelta: (jsonLine: string) => string,
  onToken?: (acc: string) => void
): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let full = '';
  let lastEmit = 0;

  const handleLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    const payload = line.startsWith('data:') ? line.slice(5).trim() : line;
    if (!payload || payload === '[DONE]') return;
    const delta = extractDelta(payload);
    if (delta) {
      full += delta;
      if (onToken && Date.now() - lastEmit > 80) {
        lastEmit = Date.now();
        onToken(full);
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx = buf.indexOf('\n');
    while (idx !== -1) {
      handleLine(buf.slice(0, idx));
      buf = buf.slice(idx + 1);
      idx = buf.indexOf('\n');
    }
  }
  buf += decoder.decode();
  for (const rem of buf.split('\n')) {
    handleLine(rem);
  }
  onToken?.(full);
  return full;
}

interface StreamUsage {
  inputTokens: number;
  outputTokens: number;
  estimated?: boolean;
}

export interface LLMImageAttachment {
  mimeType: string;
  base64: string;
}

export interface LLMCallMeta {
  modelOverride?: string;
  operation?: ApiUsageOperation;
  label?: string;
  images?: LLMImageAttachment[];
  noRoleModel?: boolean; // true면 역할별 모델을 무시하고 기본(큰) 모델을 쓴다
}

function formatRelevantMemories(query: string, activeUrl?: string): string {
  let domain: string | undefined;
  try {
    if (activeUrl && /^https?:\/\//i.test(activeUrl)) {
      domain = new URL(activeUrl).hostname;
    }
  } catch {
    // ignore
  }
  const hits = searchMemory(query, domain, 5);
  if (hits.length === 0) return '';
  return [
    'USER LONG-TERM MEMORY (preferences, past workflows, and site notes — honor these automatically):',
    ...hits.map((m) => `- [${m.kind}${m.domain ? ` · ${m.domain}` : ''}] ${m.title}: ${m.content.slice(0, 260)}`),
  ].join('\n');
}

function formatTextAttachments(attachments?: EvolutionAttachment[]): string {
  const texts = (attachments || []).filter((a) => a.kind === 'text' && a.data.trim());
  if (texts.length === 0) return '';
  return [
    'ATTACHED REFERENCE FILES (provided by the user — inspect and follow these closely):',
    ...texts.slice(0, 6).map(
      (f) => `--- FILE: ${f.name} (${f.mimeType || 'text/plain'}) ---\n${f.data.slice(0, 24000)}`
    ),
  ].join('\n\n');
}

function extractImageAttachments(attachments?: EvolutionAttachment[]): LLMImageAttachment[] {
  return (attachments || [])
    .filter((a) => a.kind === 'image' && a.data)
    .slice(0, 4)
    .map((a) => ({
      mimeType: /^image\/(png|jpeg|webp|gif)$/i.test(a.mimeType) ? a.mimeType : 'image/jpeg',
      base64: a.data,
    }));
}

// userPrompt 앞부분(자주 안 바뀌는 코드)과 뒷부분(요청·오류)을 나누는 표식.
// Anthropic은 앞부분을 캐시하고, 나머지 프로바이더는 그냥 이어 붙인다.
const CACHE_MARK = '\u0000CACHE\u0000';

async function invokeProviderStream(
  provider: LLMProvider,
  model: string,
  apiKey: string,
  ollamaUrl: string | undefined,
  systemPrompt: string,
  userPrompt: string,
  onToken?: (accumulated: string) => void,
  images?: LLMImageAttachment[]
): Promise<{ text: string; usage: StreamUsage }> {
  const usage: StreamUsage = { inputTokens: 0, outputTokens: 0 };
  const imgs = images && images.length > 0 ? images : [];
  const markAt = userPrompt.indexOf(CACHE_MARK);
  const cachePrefix = markAt >= 0 ? userPrompt.slice(0, markAt) : '';
  if (markAt >= 0) userPrompt = cachePrefix + userPrompt.slice(markAt + CACHE_MARK.length);

  if (provider === 'gemini') {
    if (!apiKey) throw new Error('Gemini API key is not configured.');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const parts: Array<Record<string, unknown>> = [
      ...imgs.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } })),
      { text: userPrompt },
    ];
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        ...(systemPrompt && systemPrompt.trim() ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.2 },
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`Gemini API (${res.status}): ${await res.text()}`);
    const text = await readStreamChunks(
      res,
      (line) => {
        let j: {
          error?: { message?: string };
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
        };
        try {
          j = JSON.parse(line);
        } catch {
          return '';
        }
        if (j.error) throw new Error(`Gemini stream error: ${j.error.message || JSON.stringify(j.error)}`);
        if (j.usageMetadata?.promptTokenCount) usage.inputTokens = j.usageMetadata.promptTokenCount;
        if (j.usageMetadata?.candidatesTokenCount) usage.outputTokens = j.usageMetadata.candidatesTokenCount;
        return j.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      },
      onToken
    );
    return { text, usage };
  }

  if (provider === 'anthropic') {
    if (!apiKey) throw new Error('Anthropic API key is not configured.');
    const userContent =
      imgs.length > 0
        ? [
            ...imgs.map((img) => ({
              type: 'image',
              source: { type: 'base64', media_type: img.mimeType, data: img.base64 },
            })),
            { type: 'text', text: userPrompt },
          ]
        : cachePrefix.length > 2000
          ? [
              { type: 'text', text: cachePrefix, cache_control: { type: 'ephemeral' } },
              { type: 'text', text: userPrompt.slice(cachePrefix.length) },
            ]
          : userPrompt;
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model,
        max_tokens: 8192,
        stream: true,
        ...(systemPrompt && systemPrompt.trim()
          ? { system: [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }] }
          : {}),
        messages: [{ role: 'user', content: userContent }],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`Anthropic API (${res.status}): ${await res.text()}`);
    const text = await readStreamChunks(
      res,
      (line) => {
        let j: {
          type?: string;
          error?: { message?: string };
          delta?: { text?: string };
          message?: { usage?: { input_tokens?: number; output_tokens?: number } };
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        try {
          j = JSON.parse(line);
        } catch {
          return '';
        }
        if (j.type === 'error' || j.error) {
          throw new Error(`Anthropic stream error: ${j.error?.message || JSON.stringify(j.error || j)}`);
        }
        if (j.message?.usage?.input_tokens) usage.inputTokens = j.message.usage.input_tokens;
        if (j.usage?.input_tokens) usage.inputTokens = j.usage.input_tokens;
        if (j.usage?.output_tokens) usage.outputTokens = j.usage.output_tokens;
        return j.type === 'content_block_delta' ? j.delta?.text || '' : '';
      },
      onToken
    );
    return { text, usage };
  }

  if (provider === 'openai' || provider === 'deepseek' || provider === 'swann') {
    if (!apiKey) throw new Error(`${provider} API key is not configured.`);
    const userContent =
      imgs.length > 0
        ? [
            ...imgs.map((img) => ({
              type: 'image_url',
              image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
            })),
            { type: 'text', text: userPrompt },
          ]
        : userPrompt;
    const messages = [
      ...(systemPrompt && systemPrompt.trim() ? [{ role: 'system', content: systemPrompt }] : []),
      { role: 'user', content: userContent },
    ];
    const res = await fetchOpenAICompat(
      provider,
      apiKey,
      {
        model,
        ...(supportsCustomTemperature(provider, model) ? { temperature: 0.2 } : {}),
        ...(supportsReasoningEffort(provider, model) ? { reasoning_effort: 'low' } : {}),
        stream: true,
        stream_options: { include_usage: true },
        messages,
      },
      'OpenAI API'
    );
    const text = await readStreamChunks(
      res,
      (line) => {
        let j: {
          error?: { message?: string };
          choices?: Array<{ delta?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        try {
          j = JSON.parse(line);
        } catch {
          return '';
        }
        if (j.error) throw new Error(`OpenAI stream error: ${j.error.message || JSON.stringify(j.error)}`);
        if (j.usage?.prompt_tokens) usage.inputTokens = j.usage.prompt_tokens;
        if (j.usage?.completion_tokens) usage.outputTokens = j.usage.completion_tokens;
        return j.choices?.[0]?.delta?.content || '';
      },
      onToken
    );
    return { text, usage };
  }

  if (provider === 'ollama') {
    const base = (ollamaUrl || 'http://localhost:11434').replace(/\/$/, '');
    const userMsg: Record<string, unknown> = { role: 'user', content: userPrompt };
    if (imgs.length > 0) userMsg.images = imgs.map((i) => i.base64);
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: true,
        messages: [
          ...(systemPrompt && systemPrompt.trim() ? [{ role: 'system', content: systemPrompt }] : []),
          userMsg,
        ],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`Ollama (${res.status}): ${await res.text()}`);
    const text = await readStreamChunks(
      res,
      (line) => {
        let j: {
          error?: string;
          message?: { content?: string };
          prompt_eval_count?: number;
          eval_count?: number;
        };
        try {
          j = JSON.parse(line);
        } catch {
          return '';
        }
        if (j.error) throw new Error(`Ollama stream error: ${j.error}`);
        if (j.prompt_eval_count) usage.inputTokens = j.prompt_eval_count;
        if (j.eval_count) usage.outputTokens = j.eval_count;
        return j.message?.content || '';
      },
      onToken
    );
    return { text, usage };
  }

  if (provider === 'antigravity') {
    const bin = resolveAgyBinary() || 'agy';
    const combinedPrompt = [
      'Follow the SYSTEM INSTRUCTIONS below strictly. Do NOT call any workspace, shell, file, or browser tools; respond directly in plain text.',
      '',
      '<SYSTEM_INSTRUCTIONS>',
      systemPrompt,
      '</SYSTEM_INSTRUCTIONS>',
      '',
      '<USER_REQUEST>',
      userPrompt,
      '</USER_REQUEST>',
    ].join('\n').slice(0, 64_000);

    const args = ['--output-format', 'stream-json', '--disable-slash-commands'];
    if (model && model !== 'auto') args.push('--model', model);
    args.push('--print', combinedPrompt);

    return await new Promise<{ text: string; usage: StreamUsage }>((resolve, reject) => {
      const child = spawn(bin, args, {
        cwd: os.tmpdir(),
        env: {
          ...process.env,
          PATH: `${path.join(os.homedir(), '.local', 'bin')}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let buf = '';
      let acc = '';
      let finalResponse = '';
      let stderrText = '';
      let lastEmit = 0;
      let streamError = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 2000).unref();
      }, 120_000);

      const handleAgyLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line) return;
        try {
          const ev = JSON.parse(line) as {
            event?: string;
            step_update?: {
              step_type?: string;
              text_delta?: string;
              usage?: { input_tokens?: number; output_tokens?: number };
            };
            result?: {
              status?: string;
              response?: string;
              error?: string;
              usage?: { input_tokens?: number; output_tokens?: number };
            };
          };
          if (ev.event === 'step_update' && ev.step_update?.step_type === 'agent_response') {
            if (ev.step_update.text_delta) {
              acc += ev.step_update.text_delta;
              if (onToken && Date.now() - lastEmit > 80) {
                lastEmit = Date.now();
                onToken(acc);
              }
            }
            if (ev.step_update.usage?.input_tokens) usage.inputTokens = ev.step_update.usage.input_tokens;
            if (ev.step_update.usage?.output_tokens) usage.outputTokens = ev.step_update.usage.output_tokens;
          } else if (ev.event === 'result' && ev.result) {
            if (ev.result.response) finalResponse = ev.result.response;
            if (ev.result.usage?.input_tokens) usage.inputTokens = ev.result.usage.input_tokens;
            if (ev.result.usage?.output_tokens) usage.outputTokens = ev.result.usage.output_tokens;
            if (ev.result.status && ev.result.status !== 'SUCCESS') {
              streamError = ev.result.error || `Antigravity CLI status: ${ev.result.status}`;
            }
          }
        } catch {
          // ignore non-JSON diagnostic lines
        }
      };

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buf += chunk;
        let idx = buf.indexOf('\n');
        while (idx !== -1) {
          handleAgyLine(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
          idx = buf.indexOf('\n');
        }
      });

      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderrText += chunk;
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`Antigravity CLI (${bin}) 실행 실패: ${err.message}`));
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (buf.trim()) handleAgyLine(buf);
        if (timedOut) {
          reject(new Error('Antigravity CLI 실행 시간이 초과되었습니다 (120s).'));
          return;
        }
        const text = (acc || finalResponse).trim();
        if (onToken && text) onToken(text);
        if (streamError) {
          reject(new Error(streamError));
          return;
        }
        if (code !== 0 && !text) {
          reject(new Error(`Antigravity CLI 종료(${code}): ${(stderrText || 'unknown error').trim().slice(0, 400)}`));
          return;
        }
        resolve({ text, usage });
      });
    });
  }

  throw new Error(`Unsupported provider: ${provider}`);
}

function finalizeAndRecordUsage(
  provider: LLMProvider,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  outputText: string,
  usage: StreamUsage,
  meta?: LLMCallMeta
) {
  const hasReal = usage.inputTokens > 0 || usage.outputTokens > 0;
  const inputTokens = hasReal ? usage.inputTokens : Math.ceil((systemPrompt.length + userPrompt.length) / 4);
  const outputTokens = hasReal ? usage.outputTokens : Math.ceil(outputText.length / 4);
  recordApiUsage({
    provider,
    model,
    operation: meta?.operation || 'complete',
    inputTokens,
    outputTokens,
    estimated: !hasReal,
    label: meta?.label,
  });
}

export async function callLLMStream(
  systemPrompt: string,
  userPrompt: string,
  onToken?: (accumulated: string) => void,
  meta?: LLMCallMeta
): Promise<string> {
  const cfg = getLLMConfig();
  const apiKey = getResolvedApiKey();
  if (cfg.provider === 'demo') throw new Error('DEMO_MODE');

  const roleModel = meta?.operation && !meta.noRoleModel ? (cfg.roleModels as Record<string, string> | undefined)?.[meta.operation] : undefined;
  const effectiveModel = await resolveModelName(cfg.provider, meta?.modelOverride || roleModel || cfg.model, apiKey, cfg.ollamaUrl);
  try {
    const out = await invokeProviderStream(cfg.provider, effectiveModel, apiKey, cfg.ollamaUrl, systemPrompt, userPrompt, onToken, meta?.images);
    finalizeAndRecordUsage(cfg.provider, effectiveModel, systemPrompt, userPrompt, out.text, out.usage, meta);
    return out.text;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // Auto-recover if a saved model ID returns 404 (not enabled on this API key): discover live & retry once!
    if (/\(404\)|not_found_error|model.*not found/i.test(msg)) {
      const discovered = await fetchAvailableModels(cfg.provider, apiKey, cfg.ollamaUrl);
      if (discovered.recommended && discovered.recommended !== effectiveModel) {
        const out = await invokeProviderStream(
          cfg.provider,
          discovered.recommended,
          apiKey,
          cfg.ollamaUrl,
          systemPrompt,
          userPrompt,
          onToken,
          meta?.images
        );
        finalizeAndRecordUsage(cfg.provider, discovered.recommended, systemPrompt, userPrompt, out.text, out.usage, meta);
        return out.text;
      }
    }
    throw err;
  }
}

export async function callLLM(systemPrompt: string, userPrompt: string, meta?: LLMCallMeta): Promise<string> {
  return callLLMStream(systemPrompt, userPrompt, undefined, meta);
}

/**
 * Multimodal Vision LLM call for the Autonomous Web Action Agent.
 * Sends a live viewport JPEG screenshot alongside DOM/accessibility text across
 * Anthropic, Gemini, OpenAI, and Ollama, falling back cleanly to text-only if unavailable.
 */
export async function callLLMVision(
  systemPrompt: string,
  userPrompt: string,
  imageBase64?: string,
  mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg',
  modelOverride?: string,
  requireImage = false
): Promise<string> {
  const cfg = getLLMConfig();
  if (cfg.provider === 'antigravity') {
    const relayModel =
      modelOverride && modelOverride.startsWith('claude-')
        ? modelOverride
        : 'claude-haiku-5-5';
    const fast = await callKantRelayVision({
      systemPrompt,
      userPrompt,
      imageBase64,
      mimeType,
      model: relayModel,
    });
    if (fast) return fast;
  }
  const textOnly = () => {
    if (requireImage) throw Error("이미지 입력을 지원하는 모델이 필요합니다.");
    return callLLM(systemPrompt, userPrompt, {
      operation: 'agent', label: 'dom-step',
      modelOverride: cfg.provider === 'antigravity' ? cfg.stepModel : modelOverride,
    });
  };
  if (!imageBase64) return textOnly();

  const apiKey = getResolvedApiKey();
  if (cfg.provider === 'demo') throw new Error('DEMO_MODE');

  const model = await resolveModelName(cfg.provider, modelOverride || cfg.model, apiKey, cfg.ollamaUrl);

  try {
    if (cfg.provider === 'anthropic') {
      if (!apiKey) throw new Error('Anthropic API key is not configured.');
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          // 단계마다 같은 시스템 프롬프트를 캐시해 입력 비용을 줄인다
          ...(systemPrompt && systemPrompt.trim()
            ? { system: [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }] }
            : {}),
          messages: [
            {
              role: 'user',
              content: [
                { type: 'image', source: { type: 'base64', media_type: mimeType, data: imageBase64 } },
                { type: 'text', text: userPrompt },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`Anthropic Vision (${res.status}): ${await res.text()}`);
      const data = (await res.json()) as {
        content?: Array<{ type?: string; text?: string }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const text = (data.content || []).map((c) => c.text || '').join('');
      finalizeAndRecordUsage(
        cfg.provider,
        model,
        systemPrompt,
        userPrompt,
        text,
        { inputTokens: data.usage?.input_tokens || 0, outputTokens: data.usage?.output_tokens || 0 },
        { operation: 'agent', label: 'vision-step' }
      );
      return text;
    }

    if (cfg.provider === 'gemini') {
      if (!apiKey) throw new Error('Gemini API key is not configured.');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          ...(systemPrompt && systemPrompt.trim() ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
          contents: [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType, data: imageBase64 } },
                { text: userPrompt },
              ],
            },
          ],
          generationConfig: { temperature: 0.2 },
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`Gemini Vision (${res.status}): ${await res.text()}`);
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      finalizeAndRecordUsage(
        cfg.provider,
        model,
        systemPrompt,
        userPrompt,
        text,
        {
          inputTokens: data.usageMetadata?.promptTokenCount || 0,
          outputTokens: data.usageMetadata?.candidatesTokenCount || 0,
        },
        { operation: 'agent', label: 'vision-step' }
      );
      return text;
    }

    if (cfg.provider === 'openai' || cfg.provider === 'deepseek') {
      if (!apiKey) throw new Error(`${cfg.provider} API key is not configured.`);
      const res = await fetchOpenAICompat(
        cfg.provider,
        apiKey,
        {
          model,
          ...(supportsCustomTemperature(cfg.provider, model) ? { temperature: 0.2 } : {}),
          ...(supportsReasoningEffort(cfg.provider, model) ? { reasoning_effort: 'low' } : {}),
          messages: [
            ...(systemPrompt && systemPrompt.trim() ? [{ role: 'system', content: systemPrompt }] : []),
            {
              role: 'user',
              content: [
                { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}`, detail: 'low' } },
                { type: 'text', text: userPrompt },
              ],
            },
          ],
        },
        'OpenAI Vision'
      );
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const text = data.choices?.[0]?.message?.content || '';
      finalizeAndRecordUsage(
        cfg.provider,
        model,
        systemPrompt,
        userPrompt,
        text,
        { inputTokens: data.usage?.prompt_tokens || 0, outputTokens: data.usage?.completion_tokens || 0 },
        { operation: 'agent', label: 'vision-step' }
      );
      return text;
    }

    if (cfg.provider === 'ollama') {
      const base = (cfg.ollamaUrl || 'http://localhost:11434').replace(/\/$/, '');
      const res = await fetch(`${base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          stream: false,
          messages: [
            ...(systemPrompt && systemPrompt.trim() ? [{ role: 'system', content: systemPrompt }] : []),
            { role: 'user', content: userPrompt, images: [imageBase64] },
          ],
        }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`Ollama Vision (${res.status}): ${await res.text()}`);
      const data = (await res.json()) as {
        message?: { content?: string };
        prompt_eval_count?: number;
        eval_count?: number;
      };
      const text = data.message?.content || '';
      finalizeAndRecordUsage(
        cfg.provider,
        model,
        systemPrompt,
        userPrompt,
        text,
        { inputTokens: data.prompt_eval_count || 0, outputTokens: data.eval_count || 0 },
        { operation: 'agent', label: 'vision-step' }
      );
      return text;
    }
  } catch (err) {
    // 비전 미지원(4xx 요청 오류)일 때만 텍스트로 재시도. 429·5xx·네트워크 오류는 재호출하면 요금만 두 번 나간다
    if (!/\((400|415|422)\)/.test(err instanceof Error ? err.message : String(err))) throw err;
    return textOnly();
  }

  return textOnly();
}

const PATCH_RE = /<<<<<<< SEARCH\r?\n([\s\S]*?)\r?\n=======\r?\n([\s\S]*?)\r?\n?>>>>>>> REPLACE/g;

// 기존 Gene 수정은 SEARCH/REPLACE 조각만 받아 로컬에서 적용한다(출력 토큰 절약).
// 반환: 적용된 코드, 패치가 없으면 null, 실패하면 Error.
function applyPatches(raw: string, base: string): string | Error | null {
  const patches = [...raw.matchAll(PATCH_RE)];
  if (patches.length === 0) return null;
  let code = base;
  for (const [, search, replace] of patches) {
    const n = code.split(search).length - 1;
    if (n === 1) {
      code = code.replace(search, () => replace);
      continue;
    }
    // 정확히 안 맞으면 들여쓰기·줄끝 공백 차이만 무시하고 한 곳만 맞는지 본다(재시도 한 번을 아낀다)
    const fuzzy = n === 0 ? fuzzyReplace(code, search, replace) : null;
    if (fuzzy === null) {
      return new Error(`SEARCH block matched ${n} times (must be exactly 1). Copy it verbatim from the current code, with more surrounding lines if ambiguous:\n${search.slice(0, 200)}`);
    }
    code = fuzzy;
  }
  return code;
}

function fuzzyReplace(code: string, search: string, replace: string): string | null {
  const lines = code.split('\n');
  const sLines = search.split('\n');
  const norm = (l: string) => l.trim();
  const hits: number[] = [];
  for (let i = 0; i + sLines.length <= lines.length; i++) {
    if (sLines.every((l, k) => norm(l) === norm(lines[i + k]))) hits.push(i);
  }
  if (hits.length !== 1) return null;
  const at = hits[0];
  const indent = (l: string) => l.length - l.trimStart().length;
  const delta = indent(lines[at]) - indent(sLines[0]);
  const fixed = replace.split('\n').map((l) => (!l.trim() ? l : delta >= 0 ? ' '.repeat(delta) + l : l.slice(Math.min(-delta, indent(l)))));
  lines.splice(at, sLines.length, ...fixed);
  return lines.join('\n');
}

function extractBalancedJsonSpan(raw: string): { value: unknown; end: number } | null {
  let idx = raw.indexOf('{');
  while (idx !== -1) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = idx; i < raw.length; i++) {
      const ch = raw[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return { value: JSON.parse(raw.slice(idx, i + 1)), end: i + 1 };
          } catch {
            break;
          }
        }
      }
    }
    idx = raw.indexOf('{', idx + 1);
  }
  return null;
}

export function extractJsonObject<T = unknown>(raw: string): T {
  const span = extractBalancedJsonSpan(raw);
  if (!span) throw new Error('JSON object not found in LLM output');
  return span.value as T;
}

export function parseEvolutionResponse(raw: string): GeneratedGenePayload {
  const jsonMatch = raw.match(/```json\b\s*([\s\S]*?)```/i);
  const codeMatch =
    raw.match(/```(?:tsx|typescript|ts|jsx|javascript|js)\b\s*([\s\S]*?)```/i) ||
    raw.match(/```(?:tsx|typescript|ts|jsx|javascript|js)\b\s*([\s\S]+)$/i);

  let payload: GeneratedGenePayload;
  let afterJsonStart = 0;
  if (jsonMatch) {
    payload = extractJsonObject<GeneratedGenePayload>(jsonMatch[1]);
    afterJsonStart = (jsonMatch.index || 0) + jsonMatch[0].length;
  } else {
    const span = extractBalancedJsonSpan(raw);
    if (!span) throw new Error('JSON metadata block not found in LLM output');
    payload = span.value as GeneratedGenePayload;
    afterJsonStart = span.end;
  }

  if (codeMatch && codeMatch[1].trim()) {
    payload.code = codeMatch[1].trim();
  } else if (!payload.code?.trim()) {
    // Fallback 1: untagged ``` code fence after the JSON block
    const afterJson = raw.slice(afterJsonStart);
    const genericFence = afterJson.match(/```\s*\n([\s\S]*?)(?:```|$)/);
    if (genericFence && /export\s+default|import\s+React/.test(genericFence[1])) {
      payload.code = genericFence[1].trim();
    } else {
      // Fallback 2: raw TSX outside code fences
      const rawIdx = afterJson.search(/^\s*(?:import\s+React|export\s+default\s+function)/m);
      if (rawIdx !== -1) {
        payload.code = afterJson.slice(rawIdx).replace(/```\s*$/, '').trim();
      }
    }
  }

  // Fallback 3: Pure Web Gene (CSS/JS only) doesn't need UI JSX — provide a valid no-op React component
  if (!payload.code?.trim() && payload.web && (payload.web.css || payload.web.js)) {
    payload.code = "import React from 'react';\nexport default function WebGene() { return null; }\n";
  }

  return payload;
}

function heuristicClassify(items: Array<{ id: string; title: string; url: string }>): Record<string, string> {
  const map: Record<string, string> = {};
  for (const item of items) {
    const hay = `${item.title} ${item.url}`.toLowerCase();
    if (/github|gitlab|stackoverflow|mdn|react|electron|typescript|npmjs|docs\.|localhost|vercel/.test(hay)) {
      map[item.id] = '개발 · Engineering';
    } else if (/openai|anthropic|claude|gemini|deepmind|huggingface|arxiv|perplexity|chatgpt|\bai\b/.test(hay)) {
      map[item.id] = 'AI · Research';
    } else if (/figma|dribbble|youtube|netflix|spotify|linear/.test(hay)) {
      map[item.id] = '디자인 · Media';
    } else if (/news|ycombinator|hackernews|medium|substack/.test(hay)) {
      map[item.id] = '뉴스 · Reading';
    } else if (/emergent:\/\//.test(hay)) {
      map[item.id] = 'Emergent';
    } else {
      map[item.id] = 'General';
    }
  }
  return map;
}

export async function classifyItems(
  items: Array<{ id: string; title: string; url: string }>,
  instruction?: string
): Promise<Record<string, string>> {
  const cfg = getLLMConfig();
  if (cfg.provider === 'demo' || !cfg.hasApiKey || items.length === 0) return heuristicClassify(items);
  try {
    const text = await callLLM(
      'Classify browser tabs into 2~5 concise topic groups. Return ONLY valid JSON mapping tab id to group name.',
      `${instruction ? `Instruction: ${instruction}\n` : ''}Tabs:\n${JSON.stringify(items)}`,
      { operation: 'classify', label: 'tabs' }
    );
    const parsed = extractBalancedJsonSpan(text);
    if (parsed && parsed.value && typeof parsed.value === 'object') {
      return { ...heuristicClassify(items), ...(parsed.value as Record<string, string>) };
    }
  } catch {
    // instant fallback
  }
  return heuristicClassify(items);
}

function findGenesToDelete(prompt: string, existingGenes: CompiledGene[], targetSlot?: SlotName): CompiledGene[] {
  const isDeleteIntent = /(삭제|지워|없애|제거|빼줘|초기화|delete|remove|clear)/i.test(prompt);
  const isAddingButton = /(추가|만들어|넣어|달아|붙여|보여|표시|add|create|build)/i.test(prompt);
  if (!isDeleteIntent || isAddingButton) return [];
  if (/(전부|모두|초기화|all)/i.test(prompt)) return existingGenes;

  const tokens = prompt
    .toLowerCase()
    .replace(/(섹션|패널|위젯|기능|부분|버튼|삭제|지워|없애|제거|해줘|줘|delete|remove)/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  if (tokens.length > 0) {
    const scored = existingGenes
      .map((g) => {
        const hay = `${g.manifest.id} ${g.manifest.name} ${g.manifest.description} ${g.manifest.createdFromPrompt}`.toLowerCase();
        return { gene: g, score: tokens.reduce((a, tk) => a + (hay.includes(tk) ? 1 : 0), 0) };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    if (scored.length > 0) return scored.filter((x) => x.score === scored[0].score).map((x) => x.gene);
  }
  if (targetSlot) {
    const inSlot = existingGenes.filter((g) => g.manifest.slots.mount === targetSlot);
    if (inSlot.length > 0) return inSlot;
  }
  return existingGenes.length > 0 ? [existingGenes[0]] : [];
}

function bumpPatch(version: string): string {
  const parts = version.split('.').map((n) => parseInt(n, 10) || 0);
  while (parts.length < 3) parts.push(0);
  parts[2] += 1;
  return parts.join('.');
}

const PLANNER_SYSTEM_PROMPT = `You are the Product Designer & Architect inside "Swann Browser", a calm, distraction-free, self-evolving browser with the swann.kr floating-frame design system.
Before writing production React/Web code, understand the user's REAL underlying purpose (why they want this, what friction it removes, and what "actually working" looks like on screen) and produce a concise Mini-PRD + clean visual HTML/CSS mockup.

PURPOSE & QUALITY CHECKS:
- Focus/reading Web Genes must hide empty sidebar wrappers (not just inner lists) and center/expand the main content.
- Collapsible rails must collapse the host rail (0px) so the webpage expands, and work with the top-bar toggle.
- Visuals must follow swann.kr: clean --surface cards, 1px solid --border, muted metadata, black primary pill buttons, zero AI-slop gradients or hype badges.

Output TWO fenced blocks:
1) A \`\`\`json block (Mini-PRD):
\`\`\`json
{
  "title": "짧고 명확한 기능 이름",
  "summary": "한두 문장 핵심 기획 요약 (사용자 언어와 동일하게 작성)",
  "targetSlot": "left-rail" | "right-rail" | "top-bar" | "tab-strip" | "bottom-bar" | "overlay" | "new-tab",
  "behaviorSteps": [
    "동작 1: 언제 무엇을 감지하거나 표시하는지",
    "동작 2: 버튼 클릭 시 어떤 일이 일어나는지",
    "동작 3: 상태/예외 처리"
  ],
  "permissions": ["tabs:read", "tabs:write", "system:metrics"],
  "extendsGeneId": "id of the installed Gene this request adds to, or null for a brand-new Gene"
}
\`\`\`

EXTEND, DON'T REDESIGN: If the request adds to or changes something an installed Gene already shows (same slot, or the user refers to it, e.g. "탭바에 ~ 추가"), set "extendsGeneId" to that Gene, keep its slot and permissions (add only what is new), and the behaviorSteps describe ONLY the change. Create a new Gene only when nothing installed covers the request.

2) An \`\`\`html block — a static mockup of the Gene's OWN component, exactly as it will look in its slot:
- When extending: rebuild the installed Gene's CURRENT UI faithfully from its code below (same structure, labels, spacing, colors, sample rows) and add ONLY the new feature. Wrap each new part in a 1px dashed var(--accent) outline so the user sees what changes. Do NOT restyle anything that already exists.
- Render only the component, at its real size: rails are 234px wide; bars are one ~40px row. No browser window, page background, decorative blobs, emojis, headings or explanatory text around it.
- Use the browser's CSS variables exactly like Gene code does: var(--text), var(--muted), var(--accent), var(--accent-soft), var(--well-bg), var(--glass-bg), var(--border), var(--border-subtle), var(--danger). No other accent colors.
- Same alignment rules as Gene code: 4px spacing scale, one shared left edge, one leading icon column, right-aligned trailing column.
- NO <script> tags, inline CSS only, realistic sample data, under ~6000 characters.
\`\`\`html
<div style="...">...</div>
\`\`\``;

// 시안이 기존 Gene을 확장할 수 있게 설치된 UI Gene의 실제 코드를 보여 준다.
// shortcut: 코드 합계 40k자에서 자름, Gene이 많아지면 슬롯이 같은 것만 고르도록 바꿀 것
function formatInstalledUiGenes(genes: Awaited<ReturnType<typeof loadAllGenes>>, slot?: SlotName): string {
  const all = genes.filter((g) => g.manifest.enabled !== false && g.manifest.kind.includes('ui'));
  // 슬롯이 정해졌으면 그 슬롯의 Gene 코드만 보낸다(나머지는 이름만)
  const ui = slot && all.some((g) => g.manifest.slots.mount === slot) ? all.filter((g) => g.manifest.slots.mount === slot) : all;
  if (ui.length === 0) return 'Installed UI Genes: none';
  let budget = 40000;
  return (
    'Installed UI Genes (extend one of these instead of redesigning when the request fits it):\n' +
    ui
      .map((g) => {
        const code = g.code.length <= budget ? g.code : '(code omitted)';
        budget -= code.length;
        return `--- id=${g.manifest.id} name=${g.manifest.name} slot=${g.manifest.slots.mount} permissions=${g.manifest.permissions.join(',')}\n${code}`;
      })
      .join('\n')
  );
}

export async function planEvolution(
  req: EvolutionRequest,
  onProgress?: (p: EvolutionProgress) => void
): Promise<EvolutionPlanResult> {
  const cfg = getLLMConfig();
  if (cfg.provider !== 'demo' && !cfg.hasApiKey) {
    const msg = cfg.keyDecryptFailed
      ? `${cfg.provider} API 키를 복호화할 수 없습니다. 아래에 API 키를 다시 입력해 주세요.`
      : `${cfg.provider} API 키가 설정되지 않았습니다.`;
    return { ok: false, needsApiKey: true, error: msg };
  }

  const existingGenes = await loadAllGenes();
  const existing = req.existingGeneId
    ? existingGenes.find((g) => g.manifest.id === req.existingGeneId)
    : undefined;

  if (cfg.provider === 'demo') {
    const slot: SlotName = existing?.manifest.slots.mount || req.targetSlot || 'bottom-bar';
    const plan: EvolutionPlan = {
      title: existing ? `${existing.manifest.name} 개선안` : req.prompt.slice(0, 26),
      summary: `요청 "${req.prompt}"을(를) ${slot} 슬롯에 리퀴드 글래스 UI로 반영합니다.`,
      targetSlot: slot,
      behaviorSteps: [
        '브라우저 실시간 탭/메모리 상태를 읽어 화면에 표시합니다.',
        '사용자가 확인 버튼을 누르면 지정된 동작(탭 정리/제어 등)을 실행합니다.',
        '적용 전 Git 타임머신 스냅샷을 자동 저장해 언제든 되돌릴 수 있습니다.',
      ],
      permissions: existing?.manifest.permissions || ['tabs:read', 'tabs:write', 'system:metrics'],
      mockupHtml: `<div style="padding:12px 16px;border-radius:16px;background:rgba(255,255,255,0.68);border:1px solid rgba(255,255,255,0.92);font-family:-apple-system,sans-serif;color:#141c2e;display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <div><strong style="font-size:13px;">${req.prompt.replace(/[<>&]/g, '').slice(0, 42)}</strong><div style="font-size:11.5px;color:#4b5874;margin-top:3px;">대상 슬롯: ${slot} (AI 키 연결 시 맞춤형 시안 생성)</div></div>
        <span style="padding:5px 12px;border-radius:999px;background:#6366f1;color:#fff;font-size:11.5px;font-weight:600;">실행 버튼</span>
      </div>`,
      reaBlueprint: req.reaBlueprint,
    };
    return { ok: true, plan };
  }

  onProgress?.({ stage: 'planning', message: `${cfg.provider}가 미니 PRD와 시각 시안을 작성하는 중...` });

  const userPrompt = [
    `User Request: ${req.prompt}`,
    req.targetSlot ? `Preferred Slot: ${req.targetSlot}` : '',
    req.activeTabUrl ? `Active Website URL: ${req.activeTabUrl}` : '',
    formatReaBlueprintPrompt(req.reaBlueprint),
    req.pickedElement ? `Picked DOM Element: ${JSON.stringify(req.pickedElement)}` : '',
    existing
      ? `Editing Existing Gene (extendsGeneId must be "${existing.manifest.id}"): ${existing.manifest.name} (slot=${existing.manifest.slots.mount}, permissions=${existing.manifest.permissions.join(',')}, description=${existing.manifest.description}). Preserve its existing functionality, slot and look unless the user asked to change them.\nCurrent code:\n${existing.code}`
      : formatInstalledUiGenes(existingGenes, req.targetSlot),
    req.approvedPlan
      ? `Previous Draft Plan (user wants to revise it):\n${JSON.stringify({ ...req.approvedPlan, mockupHtml: undefined })}`
      : '',
    formatRelevantMemories(req.prompt, req.activeTabUrl),
    formatTextAttachments(req.attachments),
  ]
    .filter(Boolean)
    .join('\n\n');

  try {
    const raw = await callLLMStream(
      PLANNER_SYSTEM_PROMPT,
      userPrompt,
      (acc) => {
        onProgress?.({
          stage: 'planning',
          message: `미니 PRD · 시각 시안 스트리밍 중... (${acc.length} chars)`,
          streamPreview: acc.slice(-320),
        });
      },
      { operation: 'plan', label: req.prompt.slice(0, 60), images: extractImageAttachments(req.attachments) }
    );

    const jsonMatch = raw.match(/```json\b\s*([\s\S]*?)```/i);
    const htmlMatch = raw.match(/```html\b\s*([\s\S]*?)```/i);
    const meta = extractJsonObject<Partial<EvolutionPlan>>(jsonMatch ? jsonMatch[1] : raw);

    const extendsGene =
      existing || existingGenes.find((g) => g.manifest.id === (meta as { extendsGeneId?: string }).extendsGeneId);
    const plan: EvolutionPlan = {
      extendsGeneId: extendsGene?.manifest.id,
      title: meta.title || req.prompt.slice(0, 28),
      summary: meta.summary || req.prompt,
      targetSlot: extendsGene?.manifest.slots.mount || (meta.targetSlot as SlotName) || req.targetSlot || 'bottom-bar',
      behaviorSteps: Array.isArray(meta.behaviorSteps) ? meta.behaviorSteps : [],
      permissions: Array.isArray(meta.permissions) ? meta.permissions : ['tabs:read'],
      mockupHtml: (htmlMatch?.[1] || '').replace(/<script[\s\S]*?<\/script>/gi, '').trim(),
      reaBlueprint: req.reaBlueprint,
    };
    onProgress?.({ stage: 'done', message: '시안 및 미니 PRD 생성 완료!' });
    return { ok: true, plan };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    onProgress?.({ stage: 'error', message: `시안 생성 실패: ${msg}` });
    return { ok: false, error: msg };
  }
}

export async function evolveGene(
  req: EvolutionRequest,
  onProgress: (p: EvolutionProgress) => void
): Promise<EvolutionResult> {
  const cfg = getLLMConfig();
  const existingGenes = await loadAllGenes();
  const existing = req.existingGeneId
    ? existingGenes.find((g) => g.manifest.id === req.existingGeneId)
    : undefined;

  onProgress({ stage: 'planning', message: 'Analyzing intent & browser capabilities...' });

  // Native tab changes belong to the interactive preview, never the Gene Git rollback stack.
  if (!existing) {
    const request = tabRequest(req.prompt);
    if (request === 'keep' || (request?.mode && !request.by)) {
      const error = request === 'keep' ? '탭 표시를 변경하지 않았습니다.' : '탭 정리에서 위치를 미리 보고 적용하세요.';
      onProgress({ stage: 'error', message: error });
      return { ok: false, error };
    }
  }

  // CRITICAL: If user selected a real provider (anthropic/gemini/openai) but API key is missing or couldn't decrypt
  // (e.g. macOS Keychain mismatch between dev Electron and packaged Emergent.app), NEVER silently fall back to Demo!
  if (cfg.provider !== 'demo' && !cfg.hasApiKey) {
    const msg = cfg.keyDecryptFailed
      ? `${cfg.provider} API 키를 macOS 키체인에서 복호화할 수 없습니다 (앱 번들 변경으로 인해 재입력 필요). 아래에 API 키를 한 번만 다시 입력해 주세요.`
      : `${cfg.provider} API 키가 설정되지 않았습니다. 아래에 API 키를 입력해 주세요.`;
    onProgress({ stage: 'error', message: msg });
    return { ok: false, needsApiKey: true, error: msg };
  }

  const toDelete = findGenesToDelete(req.prompt, existingGenes, req.targetSlot);
  if (toDelete.length > 0 && cfg.provider === 'demo') {
    const deletedNames: string[] = [];
    for (const g of toDelete) {
      await removeGene(g.manifest.id);
      deletedNames.push(g.manifest.name);
    }
    onProgress({ stage: 'done', message: `Deleted: ${deletedNames.join(', ')}` });
    return { ok: true, action: 'delete', deletedNames, usedDemo: true };
  }

  if (cfg.provider === 'demo') {
    const shellMatch = matchBuiltInShellOverride(req.prompt);
    if (shellMatch) {
      onProgress({ stage: 'committing', message: 'Applying Tier 2 shell mutation & Git snapshot...' });
      if (shellMatch.reset) {
        resetShellOverride();
        onProgress({ stage: 'done', message: 'Restored default Liquid Glass shell.' });
        return { ok: true, action: 'shell', usedDemo: true };
      }
      const savedShell = saveShellOverride({
        themeName: shellMatch.themeName,
        layoutMode: shellMatch.layoutMode || 'default',
        customCss: shellMatch.customCss,
        prompt: req.prompt,
        updatedAt: new Date().toISOString(),
      });
      onProgress({ stage: 'done', message: `Tier 2 shell updated: ${savedShell.themeName}` });
      return { ok: true, action: 'shell', shellOverride: savedShell, usedDemo: true };
    }

    const payload = buildDemoGene(req, existing);
    if (!payload || !payload.code || (existing && payload.id && payload.id !== existing.manifest.id)) {
      const msg = 'Connect an AI API key (Gemini · Claude · OpenAI) or local Ollama below to vibe-code custom edits live.';
      onProgress({ stage: 'error', message: msg });
      return { ok: false, needsApiKey: true, error: msg };
    }

    onProgress({ stage: 'verifying', message: 'Validating SDK contract & compiling with esbuild...' });
    const now = new Date().toISOString();
    const manifest: GeneManifest = {
      id: existing?.manifest.id || payload.id || `gene-${Date.now().toString(36)}`,
      name: payload.name || 'Custom Gene',
      version: existing ? bumpPatch(existing.manifest.version) : '1.0.0',
      tier: 1,
      kind: payload.kind || (payload.web ? ['web'] : ['ui']),
      description: payload.description || req.prompt,
      createdFromPrompt: req.prompt,
      enabled: true,
      sandboxMode: 'iframe',
      slots: payload.slots || { mount: req.targetSlot || 'right-rail' },
      web: payload.web,
      permissions: payload.permissions || ['tabs:read'],
      riskLevel: payload.riskLevel ?? (payload.web ? 1 : 0),
      provides: payload.provides,
      subscribes: payload.subscribes,
      emits: payload.emits,
      createdAt: existing?.manifest.createdAt || now,
      updatedAt: now,
    };
    const saved = await saveGene(manifest, payload.code);
    if (!saved.ok) {
      onProgress({ stage: 'error', message: saved.error || 'Compile error' });
      return { ok: false, error: saved.error };
    }
    onProgress({ stage: 'done', message: `Applied "${manifest.name}"` });
    return { ok: true, action: 'upsert', gene: saved.gene, usedDemo: true };
  }

  // Real BYOK Streaming Meta-Coding Agent with 3x self-repair loop + SDK Contract Validation
  const maxAttempts = 3;
  let lastError = '';
  let lastBadCode = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    onProgress({
      stage: 'coding',
      attempt,
      message:
        attempt === 1
          ? `Streaming code from ${cfg.provider} (${cfg.model})...`
          : `Auto-repairing compile/SDK error (${attempt}/${maxAttempts})...`,
    });

    const userPrompt = [
      existing
        ? `Modify existing Gene:\nManifest: ${JSON.stringify(existing.manifest)}\nCode:\n${existing.code}\n\nOUTPUT FOR THIS EDIT (saves tokens — do NOT re-output the whole file): after the json block, output ONLY the changed parts as one or more blocks in a \`\`\`patch fence:\n<<<<<<< SEARCH\n(exact lines copied from the current code; must match exactly once, include enough context lines)\n=======\n(replacement lines)\n>>>>>>> REPLACE\nChange ONLY what the request needs: keep every other line byte-identical (no reformatting, renaming, reordering or refactoring of untouched code). Use a full \`\`\`tsx block instead only if more than ~40% of the file changes.`
        : `Installed Genes & Emergent Capabilities: ${JSON.stringify(existingGenes.map((g) => ({ id: g.manifest.id, name: g.manifest.name, slot: g.manifest.slots.mount, provides: g.manifest.provides, subscribes: g.manifest.subscribes, emits: g.manifest.emits })))}`,
      (() => {
        const tools = listAllMcpTools();
        return tools.length > 0
          ? `Connected Live MCP Tools: ${JSON.stringify(tools.slice(0, 35).map((t) => ({ serverId: t.serverId, name: t.name, description: t.description?.slice(0, 90) })))}`
          : '';
      })(),
      CACHE_MARK,
      `User Request: ${req.prompt}`,
      req.approvedPlan
        ? `APPROVED MINI-PRD & VISUAL DESIGN (implement this EXACT specification and visual layout!):\nTitle: ${req.approvedPlan.title}\nSummary: ${req.approvedPlan.summary}\nTarget Slot: ${req.approvedPlan.targetSlot}\nBehavior Steps:\n- ${req.approvedPlan.behaviorSteps.join('\n- ')}\nPermissions: ${req.approvedPlan.permissions.join(', ')}\nApproved Visual Mockup HTML (dashed var(--accent) outlines only mark the new parts; do not render those outlines):\n${req.approvedPlan.mockupHtml}`
        : '',
      req.targetSlot ? `Selected UI Slot: ${req.targetSlot}` : '',
      req.activeTabUrl ? `Active Website URL: ${req.activeTabUrl}` : '',
      formatReaBlueprintPrompt(req.reaBlueprint || req.approvedPlan?.reaBlueprint),
      req.pickedElement
        ? `Picked DOM Element:\n${JSON.stringify(req.pickedElement, null, 2)}`
        : '',
      formatRelevantMemories(req.prompt, req.activeTabUrl),
      formatTextAttachments(req.attachments),
      req.contextTabs?.length ? `Open Tabs: ${JSON.stringify(req.contextTabs.slice(0, 15))}` : '',
      lastError
        ? `Previous attempt FAILED validation. Fix this exact error:\n${lastError}${lastBadCode && !existing ? `\nPrevious code:\n${lastBadCode}` : existing ? '\nPatch against the Code above again (SEARCH/REPLACE).' : ''}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      const raw = await callLLMStream(
        META_AGENT_SYSTEM_PROMPT,
        userPrompt,
        (acc) => {
          onProgress({
            stage: 'coding',
            attempt,
            message: `Live streaming from ${cfg.provider}... (${acc.length} chars)`,
            streamPreview: acc.slice(-420),
          });
        },
        { operation: 'evolve', label: req.prompt.slice(0, 60), images: extractImageAttachments(req.attachments), noRoleModel: attempt >= maxAttempts }
      );

      const payload = parseEvolutionResponse(raw);

      if (payload.action === 'shell' && payload.shell) {
        if ('tabBarMode' in payload.shell) {
          return { ok: false, error: '탭 위치는 탭 정리에서 미리 보고 적용하세요.' };
        }
        onProgress({ stage: 'committing', message: 'Applying Tier 2 shell mutation & Git snapshot...' });
        if (payload.shell.reset) {
          resetShellOverride();
          onProgress({ stage: 'done', message: 'Restored default Liquid Glass shell.' });
          return { ok: true, action: 'shell', usedDemo: false };
        }
        const savedShell: ShellOverrideConfig = saveShellOverride({
          themeName: payload.shell.themeName || 'Custom Tier 2 Shell',
          layoutMode: payload.shell.layoutMode || 'default',
          customCss: payload.shell.customCss || '',
          prompt: req.prompt,
          updatedAt: new Date().toISOString(),
        });
        onProgress({ stage: 'done', message: `Tier 2 shell updated: ${savedShell.themeName}` });
        return { ok: true, action: 'shell', shellOverride: savedShell, usedDemo: false };
      }

      if (payload.action === 'delete') {
        const deletedNames: string[] = [];
        for (const id of payload.deleteIds || []) {
          const found = existingGenes.find((g) => g.manifest.id === id);
          if (found) {
            await removeGene(id);
            deletedNames.push(found.manifest.name);
          }
        }
        onProgress({ stage: 'done', message: `Deleted: ${deletedNames.join(', ') || 'none'}` });
        return { ok: true, action: 'delete', deletedNames, usedDemo: false };
      }

      let code = (payload.code || '').trim();
      if (existing) {
        // 패치가 있으면 우선한다: 패치 안의 'export default' 줄을 파서가 전체 코드로 오인할 수 있다
        const patched = applyPatches(raw, existing.code);
        if (patched instanceof Error) {
          lastError = patched.message;
          lastBadCode = '';
          continue;
        }
        if (patched !== null) code = patched.trim();
      }
      lastBadCode = code;
      if (!code) {
        lastError =
          'Missing TSX component code. Output a complete ```tsx code block containing "import React from \'react\'; export default function Gene({ sdk }: { sdk: any }) { ... }" immediately after the ```json block.';
        continue;
      }

      onProgress({ stage: 'verifying', attempt, message: 'Validating SDK contract & compiling with esbuild...' });
      const targetId = existing?.manifest.id || payload.id || `gene-${Date.now().toString(36)}`;
      const compiled = await compileGeneSource(code, targetId);
      if (compiled.error) {
        lastError = compiled.error;
        continue;
      }

      onProgress({ stage: 'committing', message: 'Committing Git Time Machine snapshot & live hot-swapping...' });
      const now = new Date().toISOString();
      const manifest: GeneManifest = {
        id: targetId,
        name: payload.name || targetId,
        version: existing ? bumpPatch(existing.manifest.version) : '1.0.0',
        tier: 1,
        kind: payload.kind || (payload.web ? ['web'] : ['ui']),
        description: payload.description || req.prompt,
        createdFromPrompt: req.prompt,
        enabled: true,
        sandboxMode: 'iframe',
        slots: payload.slots || { mount: req.targetSlot || 'right-rail' },
        web: payload.web,
        permissions: payload.permissions || ['tabs:read'],
        riskLevel: payload.riskLevel ?? (payload.web ? 1 : 0),
        provides: payload.provides,
        subscribes: payload.subscribes,
        emits: payload.emits,
        createdAt: existing?.manifest.createdAt || now,
        updatedAt: now,
      };

      const saved = await saveGene(manifest, code);
      if (!saved.ok) {
        lastError = saved.error || 'Save failed';
        continue;
      }

      saveMemory({
        kind: 'workflow',
        title: manifest.name,
        content: `Slot: ${manifest.slots.mount}. ${manifest.description} (Prompt: ${req.prompt.slice(0, 140)})`,
        domain: (() => {
          try {
            return req.activeTabUrl && /^https?:\/\//i.test(req.activeTabUrl)
              ? new URL(req.activeTabUrl).hostname
              : undefined;
          } catch {
            return undefined;
          }
        })(),
        tags: [manifest.id, manifest.slots.mount, ...manifest.kind],
      });
      onProgress({ stage: 'done', message: `Applied "${manifest.name}"` });
      return { ok: true, action: 'upsert', gene: saved.gene, usedDemo: false };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  onProgress({ stage: 'error', message: `Evolution failed: ${lastError}` });
  return { ok: false, error: lastError };
}

export async function migrateGeneForUpgrade(
  geneId: string,
  onProgress: (p: EvolutionProgress) => void = () => {}
): Promise<EvolutionResult> {
  const all = await loadAllGenes();
  const target = all.find((g) => g.manifest.id === geneId);
  if (!target) {
    return { ok: false, error: `Gene "${geneId}"을 찾을 수 없습니다.` };
  }
  const conflictReason = target.manifest.upgradeConflict || target.error;
  if (!conflictReason) {
    return { ok: true, action: 'upsert', gene: target };
  }

  return evolveGene(
    {
      existingGeneId: geneId,
      targetSlot: target.manifest.slots.mount,
      prompt: [
        '오픈소스 브라우저 버전 업데이트로 인해 발생한 호환성 충돌을 해결해줘.',
        '반드시 기존 사용자가 만든 UI, 기능, 스타일, 의도를 100% 유지하면서 아래 오류/비호환 SDK 호출만 최신 SDK 계약에 맞게 최소한으로 수정해줘.',
        `원래 사용자 의도: ${target.manifest.createdFromPrompt || target.manifest.description}`,
        `충돌 원인: ${conflictReason}`,
      ].join('\n'),
    },
    onProgress
  );
}
