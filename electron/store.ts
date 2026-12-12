import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type * as EsbuildType from 'esbuild';
import { safeStorage } from 'electron';
import type {
  ApiUsageEntry,
  ApiUsageOperation,
  ApiUsageSummary,
  CompiledGene,
  EmergentHabitSuggestion,
  GeneExportBundle,
  GeneManifest,
  LLMConfig,
  RoleModels,
  LLMProvider,
  MemoryItem,
  MemoryKind,
  SaveLLMConfigInput,
  ShellOverrideConfig,
  SlotName,
  TabBarMode,
  TimeMachineEntry,
  UpdateInfo,
  UpgradeReport,
} from '../shared/types';

export const CURRENT_SDK_VERSION = 1;
export const EMERGENT_HOME =
  process.env.EMERGENT_HOME || path.join(os.homedir(), '.emergent-browser');
export const REPO_DIR = path.join(EMERGENT_HOME, 'repo');
export const GENES_DIR = path.join(REPO_DIR, 'genes');
export const SHELL_OVERRIDE_DIR = path.join(REPO_DIR, 'shell-overrides');
const SHELL_OVERRIDE_PATH = path.join(SHELL_OVERRIDE_DIR, 'shell.json');
const CONFIG_PATH = path.join(EMERGENT_HOME, 'config.json');
const VAULT_KEY_PATH = path.join(EMERGENT_HOME, '.vault-key');
const STORAGE_PATH = path.join(EMERGENT_HOME, 'gene-storage.json');
const UPGRADE_STATE_PATH = path.join(EMERGENT_HOME, 'upgrade-state.json');
const API_USAGE_PATH = path.join(EMERGENT_HOME, 'api-usage.json');
const MEMORY_PATH = path.join(EMERGENT_HOME, 'memory.json');
const HABITS_PATH = path.join(EMERGENT_HOME, 'habits.json');

interface PersistedConfig {
  provider: LLMProvider;
  model: string;
  stepModel?: string;
  roleModels?: RoleModels;
  vaultApiKeys?: Partial<Record<LLMProvider, string>>;
  encryptedApiKey?: string;
  plainApiKey?: string;
  ollamaUrl?: string;
  updateRepo?: string;
  blockedDomains?: string[];
  tabBarMode?: TabBarMode;
}

export function writeFileAtomic(filePath: string, data: string | Buffer, mode?: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  try {
    if (typeof data === 'string') {
      fs.writeFileSync(tmpPath, data, mode !== undefined ? { encoding: 'utf8', mode } : { encoding: 'utf8' });
    } else {
      fs.writeFileSync(tmpPath, data, mode !== undefined ? { mode } : undefined);
    }
    if (mode !== undefined) {
      fs.chmodSync(tmpPath, mode);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

const FORBIDDEN_IDENTIFIERS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeIdentifier(val: string): boolean {
  if (typeof val !== 'string' || !val || val === '.' || val === '..') return false;
  if (FORBIDDEN_IDENTIFIERS.has(val)) return false;
  if (/[\\/\0]/.test(val)) return false;
  return true;
}

function resolveSafeGeneDir(id: string): string | null {
  if (!isSafeIdentifier(id)) return null;
  const base = path.resolve(GENES_DIR);
  const resolved = path.resolve(base, id);
  if (!resolved.startsWith(base + path.sep)) return null;
  return resolved;
}

const DEFAULT_MODELS: Record<LLMProvider, string> = {
  gemini: 'auto',
  anthropic: 'auto',
  openai: 'auto',
  swann: 'deepseek-flash',
  deepseek: 'auto',
  ollama: 'auto',
  antigravity: 'auto',
  demo: 'built-in-demo',
};

function git(args: string[]): string {
  return execFileSync('git', args, {
    cwd: REPO_DIR,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function ensureStorageInitialized(): void {
  fs.mkdirSync(GENES_DIR, { recursive: true });

  if (!fs.existsSync(path.join(REPO_DIR, '.git'))) {
    git(['init']);
    git(['config', 'user.name', 'Emergent Browser']);
    git(['config', 'user.email', 'emergent@local']);
    fs.writeFileSync(path.join(GENES_DIR, '.gitkeep'), '', 'utf8');
    git(['add', '-A']);
    git(['commit', '-m', 'chore: initialize emergent browser state']);
  }
}

export function commitSnapshot(message: string): void {
  ensureStorageInitialized();
  try {
    git(['add', '-A']);
    const status = git(['status', '--porcelain']);
    if (!status) return;
    git(['commit', '-m', message]);
  } catch (err) {
    console.error('[TimeMachine] commit failed:', err);
  }
}

export function getTimeMachineHistory(limit = 30): TimeMachineEntry[] {
  ensureStorageInitialized();
  try {
    const raw = git([
      'log',
      `-n`,
      String(limit),
      '--pretty=format:%H%x1f%h%x1f%s%x1f%cI',
    ]);
    if (!raw) return [];
    return raw.split('\n').map((line) => {
      const [hash, shortHash, message, date] = line.split('\x1f');
      return { hash, shortHash, message, date };
    });
  } catch {
    return [];
  }
}

export function rollbackToSnapshot(hash?: string): { ok: boolean; error?: string } {
  ensureStorageInitialized();
  try {
    const history = getTimeMachineHistory(10);
    if (history.length < 2 && !hash) {
      return { ok: false, error: '되돌릴 이전 스냅샷이 없습니다.' };
    }
    const target = hash || history[1]?.hash;
    if (!target) return { ok: false, error: '유효한 스냅샷 해시가 없습니다.' };
    git(['reset', '--hard', target]);
    git(['clean', '-fd']);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const compileCache = new Map<string, { bundle: string; error?: string }>();

// Inside packaged Electron app.asar, esbuild's native binary lives in app.asar.unpacked.
// Point ESBUILD_BINARY_PATH there so child_process.spawn never hits ENOTDIR on app.asar!
function ensureUnpackedEsbuildBinary(): void {
  if (process.env.ESBUILD_BINARY_PATH && fs.existsSync(process.env.ESBUILD_BINARY_PATH)) return;
  try {
    const pkg = `@esbuild/${process.platform}-${process.arch}`;
    const bin = process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild';
    let resolved = require.resolve(`${pkg}/${bin}`);
    if (resolved.includes(`app.asar${path.sep}`) && !resolved.includes('app.asar.unpacked')) {
      resolved = resolved.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    }
    if (fs.existsSync(resolved)) {
      process.env.ESBUILD_BINARY_PATH = resolved;
      return;
    }
  } catch {
    // fallback: check Electron resourcesPath directly
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const candidate = path.join(
      resourcesPath,
      'app.asar.unpacked',
      'node_modules',
      `@esbuild`,
      `${process.platform}-${process.arch}`,
      process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild'
    );
    if (fs.existsSync(candidate)) {
      process.env.ESBUILD_BINARY_PATH = candidate;
    }
  }
}

let cachedEsbuild: typeof EsbuildType | null = null;
function getEsbuild(): typeof EsbuildType {
  if (!cachedEsbuild) {
    ensureUnpackedEsbuildBinary();
    cachedEsbuild = require('esbuild') as typeof EsbuildType;
  }
  return cachedEsbuild;
}

// Official @emergent/sdk contract — catches hallucinated SDK methods BEFORE runtime!
const VALID_SDK_MEMBERS: Record<string, Set<string>> = {
  tabs: new Set(['list', 'activeTabId', 'create', 'activate', 'close', 'navigate']),
  web: new Set(['inspectActive', 'runAgent']),
  page: new Set(['getSelection', 'querySelectorText', 'highlightText', 'scrollTo']),
  memory: new Set(['search', 'save']),
  mcp: new Set(['listTools', 'callTool']),
  system: new Set(['getMetrics']),
  ai: new Set(['classify', 'complete']),
  storage: new Set(['get', 'set']),
  bus: new Set(['emit', 'on', 'registerCapability', 'invoke']),
  ui: new Set(['showToast', 'openEvolution', 'setRailWidth', 'setRailCollapsed', 'registerCommand']),
};

export function validateGeneSdkContract(code: string): string | null {
  const sdkCallRe = /\bsdk\.([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)/g;
  const errors: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = sdkCallRe.exec(code)) !== null) {
    const [, ns, member] = m;
    const allowed = VALID_SDK_MEMBERS[ns];
    if (!allowed) {
      errors.push(`Invalid SDK namespace "sdk.${ns}" (allowed: ${Object.keys(VALID_SDK_MEMBERS).join(', ')})`);
    } else if (!allowed.has(member)) {
      errors.push(`Invalid SDK member "sdk.${ns}.${member}" (allowed on sdk.${ns}: ${Array.from(allowed).join(', ')})`);
    }
  }
  if (/\b(?:window\.)?(?:confirm|alert|prompt)\s*\(/.test(code)) {
    errors.push(
      'window.confirm/alert/prompt are blocked inside sandbox="allow-scripts" iframes. Render inline React confirmation buttons instead.'
    );
  }
  return errors.length ? Array.from(new Set(errors)).join('\n') : null;
}

function buildSmokeMockSdk(populated: boolean) {
  return {
    tabs: {
      list: populated
        ? [
            {
              id: 'smoke-tab-1',
              title: 'React Docs',
              url: 'https://react.dev',
              loading: false,
              canGoBack: false,
              canGoForward: false,
              memoryMB: 128,
            },
            {
              id: 'smoke-tab-2',
              title: 'GitHub',
              url: 'https://github.com',
              loading: false,
              canGoBack: false,
              canGoForward: false,
              memoryMB: 96,
            },
          ]
        : [],
      activeTabId: populated ? 'smoke-tab-1' : '',
      create: async () => ({ id: 'smoke-new', title: 'New', url: 'emergent://newtab', loading: false }),
      activate: async () => {},
      close: async () => {},
      navigate: async () => {},
    },
    web: {
      inspectActive: async () => null,
      runAgent: async () => ({ ok: true, summary: '', steps: [] }),
    },
    page: {
      getSelection: async () => null,
      querySelectorText: async () => [],
      highlightText: async () => 0,
      scrollTo: async () => {},
    },
    memory: {
      search: async () => [],
      save: async () => null,
    },
    mcp: {
      listTools: async () => [],
      callTool: async () => ({ ok: true, content: {} }),
    },
    system: {
      getMetrics: async () => ({
        appMemoryMB: 210,
        processCount: 4,
        cpuPercent: 1.5,
        systemTotalGB: 16,
        systemUsedGB: 8.5,
        systemUsedPercent: 53,
        breakdown: [{ type: 'Tab', memoryMB: 120, count: 2 }],
      }),
    },
    ai: {
      classify: async () => ({ 'smoke-tab-1': 'Dev', 'smoke-tab-2': 'Dev' }),
      complete: async () => 'ok',
    },
    storage: {
      get: async () => null,
      set: async () => {},
    },
    bus: {
      emit: () => {},
      on: () => () => {},
      registerCapability: () => {},
      invoke: async () => null,
    },
    ui: {
      showToast: () => {},
      openEvolution: () => {},
      setRailWidth: async () => {},
      setRailCollapsed: async () => {},
      registerCommand: () => () => {},
    },
  };
}

export function smokeVerifyGeneBundle(bundle: string): string | null {
  if (!bundle.trim()) return 'Empty bundle output';
  try {
    const mod: { exports: Record<string, unknown> | React.ComponentType<{ sdk: unknown }> } = {
      exports: {},
    };
    const customRequire = (id: string) => {
      if (id === 'react') return React;
      throw new Error(`Disallowed import "${id}" — Tier 1 Genes may only import from "react".`);
    };
    const noopTimer = () => 1;
    const noopClear = () => {};
    const wrapped = `(function(require, module, exports, React) {\n${bundle}\n})`;
    const fn = vm.runInNewContext(
      wrapped,
      {
        console: { log() {}, warn() {}, error() {} },
        setTimeout: noopTimer,
        clearTimeout: noopClear,
        setInterval: noopTimer,
        clearInterval: noopClear,
      },
      { timeout: 250 }
    );
    fn(customRequire, mod, mod.exports, React);
    const exported =
      typeof mod.exports === 'function'
        ? mod.exports
        : (mod.exports as { default?: React.ComponentType<{ sdk: unknown }> }).default;
    if (typeof exported !== 'function') {
      return 'Gene must export a default React component function (export default function ...).';
    }

    // Real React render smoke test across BOTH populated and empty-tab edge cases!
    for (const populated of [true, false]) {
      renderToStaticMarkup(
        React.createElement(exported, { sdk: buildSmokeMockSdk(populated) })
      );
    }
    return null;
  } catch (err) {
    return `Sandbox Smoke Test Failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export async function compileGeneSource(
  code: string,
  geneId: string
): Promise<{ bundle: string; error?: string }> {
  const cacheKey = `${geneId}::${code}`;
  const cached = compileCache.get(cacheKey);
  if (cached) return cached;

  const contractErr = validateGeneSdkContract(code);
  if (contractErr) {
    return { bundle: '', error: `SDK Type Contract Error:\n${contractErr}` };
  }

  try {
    const result = await getEsbuild().build({
      stdin: {
        contents: code,
        loader: 'tsx',
        sourcefile: `${geneId}.tsx`,
      },
      bundle: true,
      format: 'cjs',
      jsx: 'transform',
      jsxFactory: 'React.createElement',
      jsxFragment: 'React.Fragment',
      external: ['react'],
      target: 'es2022',
      write: false,
      logLevel: 'silent',
    });

    const output = result.outputFiles?.[0]?.text || '';
    const smokeErr = smokeVerifyGeneBundle(output);
    const compiled = smokeErr ? { bundle: '', error: smokeErr } : { bundle: output };
    if (compileCache.size > 100) compileCache.clear();
    compileCache.set(cacheKey, compiled);
    return compiled;
  } catch (err: unknown) {
    const message =
      err && typeof err === 'object' && 'errors' in err && Array.isArray((err as { errors: unknown[] }).errors)
        ? (err as { errors: Array<{ text: string; location?: { line: number; column: number } }> }).errors
            .map((e) =>
              e.location
                ? `Line ${e.location.line}:${e.location.column} — ${e.text}`
                : e.text
            )
            .join('\n')
        : err instanceof Error
          ? err.message
          : String(err);
    return { bundle: '', error: message };
  }
}

export async function loadAllGenes(): Promise<CompiledGene[]> {
  ensureStorageInitialized();
  const entries = fs.readdirSync(GENES_DIR, { withFileTypes: true });
  const results: CompiledGene[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(GENES_DIR, entry.name);
    const manifestPath = path.join(dir, 'gene.json');
    const codePath = path.join(dir, 'index.tsx');
    if (!fs.existsSync(manifestPath) || !fs.existsSync(codePath)) continue;

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as GeneManifest;
      const code = fs.readFileSync(codePath, 'utf8');
      const compiled = await compileGeneSource(code, manifest.id);
      results.push({
        manifest,
        code,
        bundle: compiled.bundle,
        error: compiled.error,
      });
    } catch (err) {
      console.error(`[GeneStore] failed loading ${entry.name}:`, err);
    }
  }

  return results.sort((a, b) =>
    b.manifest.updatedAt.localeCompare(a.manifest.updatedAt)
  );
}

export async function saveGene(
  manifest: GeneManifest,
  code: string,
  commitMsg?: string
): Promise<{ ok: boolean; gene?: CompiledGene; error?: string }> {
  ensureStorageInitialized();
  const compiled = await compileGeneSource(code, manifest.id);
  if (compiled.error) {
    return { ok: false, error: compiled.error };
  }

  const safeId = manifest.id.replace(/[^a-z0-9-_]/gi, '-').toLowerCase();
  if (!isSafeIdentifier(safeId)) {
    return { ok: false, error: 'Invalid gene ID' };
  }
  const normalizedManifest: GeneManifest = {
    ...manifest,
    id: safeId,
    sdkVersion: CURRENT_SDK_VERSION,
    origin: manifest.origin || 'user',
    upgradeConflict: undefined,
    updatedAt: new Date().toISOString(),
  };

  const dir = resolveSafeGeneDir(safeId);
  if (!dir) {
    return { ok: false, error: 'Invalid gene ID' };
  }
  fs.mkdirSync(dir, { recursive: true });
  writeFileAtomic(path.join(dir, 'gene.json'), JSON.stringify(normalizedManifest, null, 2));
  writeFileAtomic(path.join(dir, 'index.tsx'), code);
  commitSnapshot(commitMsg || `feat(gene): ${normalizedManifest.name}`);

  return {
    ok: true,
    gene: {
      manifest: normalizedManifest,
      code,
      bundle: compiled.bundle,
    },
  };
}

export async function toggleGene(id: string, enabled: boolean): Promise<CompiledGene[]> {
  const dir = resolveSafeGeneDir(id);
  if (!dir) throw new Error('Invalid gene ID');
  const manifestPath = path.join(dir, 'gene.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as GeneManifest;
    manifest.enabled = enabled;
    manifest.updatedAt = new Date().toISOString();
    writeFileAtomic(manifestPath, JSON.stringify(manifest, null, 2));
    commitSnapshot(`${enabled ? 'enable' : 'disable'}(gene): ${manifest.name}`);
  }
  return loadAllGenes();
}

export async function removeGene(id: string): Promise<CompiledGene[]> {
  const dir = resolveSafeGeneDir(id);
  if (!dir) throw new Error('Invalid gene ID');
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
    commitSnapshot(`remove(gene): ${id}`);
  }
  return loadAllGenes();
}

export function exportGeneBundle(id: string): GeneExportBundle | null {
  const dir = resolveSafeGeneDir(id);
  if (!dir) return null;
  const manifestPath = path.join(dir, 'gene.json');
  const codePath = path.join(dir, 'index.tsx');
  if (!fs.existsSync(manifestPath) || !fs.existsSync(codePath)) return null;
  return {
    format: 'emergent-gene-v1',
    manifest: JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as GeneManifest,
    code: fs.readFileSync(codePath, 'utf8'),
  };
}

// --- Config & API Key (OS Keychain via safeStorage when available, 0600 AES-256-GCM fallback) ---

function getOrCreateVaultKey(): Buffer {
  fs.mkdirSync(EMERGENT_HOME, { recursive: true });
  if (fs.existsSync(VAULT_KEY_PATH)) {
    const raw = fs.readFileSync(VAULT_KEY_PATH);
    if (raw.length === 32) return raw;
    const msg = `Corrupt vault key file at ${VAULT_KEY_PATH} (expected 32 bytes, got ${raw.length})`;
    console.error(`[Vault] ${msg}`);
    throw new Error(msg);
  }
  const key = crypto.randomBytes(32);
  writeFileAtomic(VAULT_KEY_PATH, key, 0o600);
  return key;
}

export function encryptVaultSecret(plain: string): string {
  if (safeStorage.isEncryptionAvailable()) {
    return `safe:${safeStorage.encryptString(plain).toString('base64')}`;
  }
  const key = getOrCreateVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

export function decryptVaultSecret(encoded: string): string {
  try {
    if (encoded.startsWith('safe:')) {
      if (!safeStorage.isEncryptionAvailable()) return '';
      return safeStorage.decryptString(Buffer.from(encoded.slice(5), 'base64'));
    }
    const raw = encoded.startsWith('vault:') ? encoded.slice(6) : encoded;
    const buf = Buffer.from(raw, 'base64');
    if (buf.length < 29) return '';
    const key = getOrCreateVaultKey();
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const data = buf.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch (err) {
    console.error('[Vault] failed to decrypt secret:', err);
    return '';
  }
}

function readPersistedConfig(): PersistedConfig {
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as PersistedConfig;
    } catch {
      // fall through
    }
  }
  if (process.env.GEMINI_API_KEY) {
    return { provider: 'gemini', model: DEFAULT_MODELS.gemini };
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return { provider: 'anthropic', model: DEFAULT_MODELS.anthropic };
  }
  if (process.env.OPENAI_API_KEY) {
    return { provider: 'openai', model: DEFAULT_MODELS.openai };
  }
  if (process.env.DEEPSEEK_API_KEY) {
    return { provider: 'deepseek', model: DEFAULT_MODELS.deepseek };
  }
  return { provider: 'demo', model: DEFAULT_MODELS.demo };
}

export function getResolvedApiKey(cfg?: PersistedConfig, providerOverride?: LLMProvider): string {
  const conf = cfg || readPersistedConfig();
  const targetProvider = providerOverride || conf.provider;
  const vaultEntry = conf.vaultApiKeys?.[targetProvider];
  if (vaultEntry) {
    const decrypted = decryptVaultSecret(vaultEntry);
    if (decrypted) return decrypted;
  }
  if (targetProvider === conf.provider) {
    if (conf.encryptedApiKey && safeStorage.isEncryptionAvailable()) {
      try {
        return safeStorage.decryptString(Buffer.from(conf.encryptedApiKey, 'base64'));
      } catch {
        // ignore (ad-hoc signed macOS rebuilds change CDHash)
      }
    }
    if (conf.plainApiKey) return conf.plainApiKey;
  }
  if (targetProvider === 'gemini') return process.env.GEMINI_API_KEY || '';
  if (targetProvider === 'anthropic') return process.env.ANTHROPIC_API_KEY || '';
  if (targetProvider === 'openai') return process.env.OPENAI_API_KEY || '';
  if (targetProvider === 'deepseek') return process.env.DEEPSEEK_API_KEY || '';
  return '';
}

export function getLLMConfig(): LLMConfig {
  const conf = readPersistedConfig();
  const key = getResolvedApiKey(conf);
  const hasStoredKey = Boolean(conf.vaultApiKeys?.[conf.provider] || conf.encryptedApiKey);
  const keyDecryptFailed = Boolean(hasStoredKey && !key);
  return {
    provider: conf.provider,
    model: conf.model || DEFAULT_MODELS[conf.provider],
    hasApiKey: conf.provider === 'ollama' || conf.provider === 'antigravity' || conf.provider === 'demo' ? true : Boolean(key),
    keyDecryptFailed,
    ollamaUrl: conf.ollamaUrl || 'http://localhost:11434',
    stepModel: conf.stepModel || undefined,
    roleModels: conf.roleModels,
  };
}

export function saveLLMConfig(input: SaveLLMConfigInput): LLMConfig {
  ensureStorageInitialized();
  const prev = readPersistedConfig();
  const sameProvider = prev.provider === input.provider;
  const next: PersistedConfig = {
    provider: input.provider,
    model: input.model.trim() || DEFAULT_MODELS[input.provider],
    ollamaUrl: input.ollamaUrl?.trim() || prev.ollamaUrl || 'http://localhost:11434',
    stepModel: input.stepModel === undefined ? prev.stepModel : input.stepModel.trim(),
    roleModels: input.roleModels === undefined ? prev.roleModels : input.roleModels,
    updateRepo: prev.updateRepo,
    blockedDomains: prev.blockedDomains,
    tabBarMode: prev.tabBarMode,
    vaultApiKeys: { ...(prev.vaultApiKeys || {}) },
    ...(sameProvider && prev.encryptedApiKey ? { encryptedApiKey: prev.encryptedApiKey } : {}),
    ...(sameProvider && prev.plainApiKey ? { plainApiKey: prev.plainApiKey } : {}),
  };

  if (input.apiKey !== undefined && input.apiKey.trim() !== '') {
    next.vaultApiKeys![input.provider] = encryptVaultSecret(input.apiKey.trim());
    delete next.encryptedApiKey;
    delete next.plainApiKey;
  }

  writeFileAtomic(CONFIG_PATH, JSON.stringify(next, null, 2), 0o600);
  return getLLMConfig();
}

export function getBlockedDomains(): string[] {
  const conf = readPersistedConfig();
  return Array.isArray(conf.blockedDomains) ? conf.blockedDomains : [];
}

export function setBlockedDomains(domains: string[]): string[] {
  ensureStorageInitialized();
  const normalized = Array.from(
    new Set(
      (domains || [])
        .map((d) =>
          d
            .trim()
            .toLowerCase()
            .replace(/^https?:\/\//, '')
            .replace(/\/.*$/, '')
            .replace(/^\*\./, '')
        )
        .filter((d) => d.length >= 3 && /^[a-z0-9.-]+$/.test(d))
    )
  );
  const prev = readPersistedConfig();
  const next: PersistedConfig = { ...prev, blockedDomains: normalized };
  writeFileAtomic(CONFIG_PATH, JSON.stringify(next, null, 2), 0o600);
  return normalized;
}

export function evaluateWatchdogCrash(
  previousTimestamps: number[],
  now: number,
  lastGeneMutationAt: number
): { nextTimestamps: number[]; shouldRollback: boolean; enterSafeMode: boolean } {
  const recent = previousTimestamps.filter((ts) => now - ts < 60_000);
  recent.push(now);
  const recentlyMutated = lastGeneMutationAt > 0 && now - lastGeneMutationAt < 15_000;
  const enterSafeMode = recent.length >= 3;
  const shouldRollback = recentlyMutated || recent.length >= 2;
  return { nextTimestamps: recent, shouldRollback, enterSafeMode };
}

// --- Per-Gene Key-Value Storage ---

function readGeneStorage(): Record<string, Record<string, unknown>> {
  if (!fs.existsSync(STORAGE_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(STORAGE_PATH, 'utf8'));
  } catch {
    return {};
  }
}

export function getGeneStorageValue(geneId: string, key: string): unknown {
  if (!isSafeIdentifier(geneId) || !isSafeIdentifier(key)) return undefined;
  const all = readGeneStorage();
  if (!Object.hasOwn(all, geneId)) return undefined;
  const geneObj = all[geneId];
  if (!geneObj || typeof geneObj !== 'object' || !Object.hasOwn(geneObj, key)) return undefined;
  return geneObj[key];
}

export function setGeneStorageValue(geneId: string, key: string, value: unknown): void {
  if (!isSafeIdentifier(geneId) || !isSafeIdentifier(key)) {
    throw new Error('Invalid gene storage identifier');
  }
  ensureStorageInitialized();
  const all = readGeneStorage();
  if (!Object.hasOwn(all, geneId) || !all[geneId] || typeof all[geneId] !== 'object') {
    all[geneId] = {};
  }
  all[geneId][key] = value;
  writeFileAtomic(STORAGE_PATH, JSON.stringify(all, null, 2));
}

// --- Phase 3: Tier 2 Core Shell & Theme Overrides (Git Time Machine tracked!) ---

export function loadShellOverride(): ShellOverrideConfig | null {
  ensureStorageInitialized();
  if (!fs.existsSync(SHELL_OVERRIDE_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(SHELL_OVERRIDE_PATH, 'utf8')) as ShellOverrideConfig;
  } catch {
    return null;
  }
}

// Sanitize Tier 2 CSS to block @import and external url(...) exfiltration vectors
export function sanitizeTier2Css(css: string): string {
  return (css || '')
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
    .replace(/@import\b[^;\n]*;?/gi, '/* blocked @import */')
    .replace(/url\s*\([^)]*\)/gi, 'none')
    .replace(/expression\s*\([^)]*\)/gi, 'none')
    .replace(/-moz-binding\s*:[^;]*;?/gi, '')
    .replace(/behavior\s*:[^;]*;?/gi, '');
}

export function saveShellOverride(override: ShellOverrideConfig, commitMsg?: string): ShellOverrideConfig {
  ensureStorageInitialized();
  fs.mkdirSync(SHELL_OVERRIDE_DIR, { recursive: true });
  const normalized: ShellOverrideConfig = {
    ...override,
    customCss: sanitizeTier2Css(override.customCss),
    updatedAt: new Date().toISOString(),
  };
  writeFileAtomic(SHELL_OVERRIDE_PATH, JSON.stringify(normalized, null, 2));
  commitSnapshot(commitMsg || `feat(tier2-shell): ${normalized.themeName}`);
  return normalized;
}

export function resetShellOverride(): void {
  ensureStorageInitialized();
  if (fs.existsSync(SHELL_OVERRIDE_PATH)) {
    fs.rmSync(SHELL_OVERRIDE_PATH, { force: true });
    commitSnapshot('reset(tier2-shell): restore default Super Liquid Glass shell');
  }
}

export function loadTabBarMode(): TabBarMode {
  const conf = readPersistedConfig();
  return conf.tabBarMode === 'vertical' ? 'vertical' : 'top';
}

export function saveTabBarMode(mode: TabBarMode): TabBarMode {
  ensureStorageInitialized();
  const nextMode: TabBarMode = mode === 'vertical' ? 'vertical' : 'top';
  const conf = readPersistedConfig();
  const next: PersistedConfig = { ...conf, tabBarMode: nextMode };
  writeFileAtomic(CONFIG_PATH, JSON.stringify(next, null, 2), 0o600);
  return nextMode;
}

// --- Open-Source Upgrade Guard & Conflict Prevention ---

const VALID_SLOTS = new Set<SlotName>([
  'top-bar',
  'tab-strip',
  'left-rail',
  'right-rail',
  'bottom-bar',
  'overlay',
  'new-tab',
]);

const DEPRECATED_SLOT_MAP: Record<string, SlotName> = {
  sidebar: 'left-rail',
  'left-sidebar': 'left-rail',
  'right-sidebar': 'right-rail',
  footer: 'bottom-bar',
  status: 'bottom-bar',
  header: 'top-bar',
};

interface UpgradeState {
  appVersion: string;
  sdkVersion: number;
  upgradedAt: string;
}

/**
 * Prevents external/gallery imports or open-source updates from overwriting a user's existing Gene.
 */
export function resolveNonCollidingImportId(requestedId: string): string {
  ensureStorageInitialized();
  const base = requestedId.replace(/[^a-z0-9-_]/gi, '-').toLowerCase() || 'imported-gene';
  if (!fs.existsSync(path.join(GENES_DIR, base))) return base;

  let candidate = `${base}-imported`;
  let counter = 2;
  while (fs.existsSync(path.join(GENES_DIR, candidate))) {
    candidate = `${base}-imported-${counter++}`;
  }
  return candidate;
}

/**
 * Runs on app startup (and on demand from Studio) to protect user-coded Genes and Tier 2 shell
 * customizations across open-source app updates:
 * 1. Creates a pre-upgrade Git Time Machine snapshot before touching anything.
 * 2. Non-destructively normalizes older manifests and deprecated slot names.
 * 3. Compiles every user Gene against the new SDK contract; isolates ONLY conflicting Genes
 *    with `upgradeConflict` while preserving all user source code intact.
 */
export async function runUpgradeGuard(
  currentAppVersion: string,
  forceCheck = false
): Promise<UpgradeReport> {
  ensureStorageInitialized();

  let prevState: UpgradeState | null = null;
  if (fs.existsSync(UPGRADE_STATE_PATH)) {
    try {
      prevState = JSON.parse(fs.readFileSync(UPGRADE_STATE_PATH, 'utf8')) as UpgradeState;
    } catch {
      prevState = null;
    }
  }

  const entries = fs.readdirSync(GENES_DIR, { withFileTypes: true }).filter((e) => e.isDirectory());
  const previousVersion = prevState?.appVersion || (entries.length > 0 ? '0.0.0' : currentAppVersion);
  const versionChanged =
    previousVersion !== currentAppVersion || (prevState?.sdkVersion ?? 0) !== CURRENT_SDK_VERSION;

  const report: UpgradeReport = {
    previousVersion,
    currentVersion: currentAppVersion,
    upgraded: versionChanged,
    preservedCount: 0,
    migratedIds: [],
    conflictGenes: [],
    autoHealedIds: [],
    snapshotCreated: false,
  };

  if (!versionChanged && !forceCheck) {
    if (!prevState) {
      writeFileAtomic(
        UPGRADE_STATE_PATH,
        JSON.stringify(
          { appVersion: currentAppVersion, sdkVersion: CURRENT_SDK_VERSION, upgradedAt: new Date().toISOString() },
          null,
          2
        )
      );
    }
    report.preservedCount = entries.length;
    return report;
  }

  // 1. Pre-upgrade Git backup before any compatibility adjustment
  if (entries.length > 0 || fs.existsSync(SHELL_OVERRIDE_PATH)) {
    commitSnapshot(`chore(upgrade): pre-upgrade backup (${previousVersion} -> ${currentAppVersion})`);
    report.snapshotCreated = true;
  }

  // 2. Check & migrate each user Gene without touching user code when compatible
  let anyManifestChanged = false;
  for (const entry of entries) {
    const dir = path.join(GENES_DIR, entry.name);
    const manifestPath = path.join(dir, 'gene.json');
    const codePath = path.join(dir, 'index.tsx');
    if (!fs.existsSync(manifestPath) || !fs.existsSync(codePath)) continue;

    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as GeneManifest;
      const code = fs.readFileSync(codePath, 'utf8');
      let changed = false;

      // Normalize missing metadata fields non-destructively
      if (!manifest.origin) {
        manifest.origin = 'user';
        changed = true;
      }
      if (!Array.isArray(manifest.kind) || manifest.kind.length === 0) {
        manifest.kind = ['ui'];
        changed = true;
      }
      if (!Array.isArray(manifest.permissions)) {
        manifest.permissions = [];
        changed = true;
      }
      if (!manifest.slots || !VALID_SLOTS.has(manifest.slots.mount)) {
        const mapped =
          manifest.slots?.mount && DEPRECATED_SLOT_MAP[String(manifest.slots.mount)]
            ? DEPRECATED_SLOT_MAP[String(manifest.slots.mount)]
            : 'left-rail';
        manifest.slots = { ...(manifest.slots || {}), mount: mapped };
        changed = true;
      }

      // Verify compatibility with current SDK contract & esbuild
      const compiled = await compileGeneSource(code, manifest.id);
      if (compiled.error) {
        manifest.upgradeConflict = compiled.error;
        if (manifest.enabled) {
          manifest.enabled = false;
        }
        changed = true;
        report.conflictGenes.push({
          id: manifest.id,
          name: manifest.name || manifest.id,
          reason: compiled.error,
        });
      } else {
        if (manifest.upgradeConflict) {
          delete manifest.upgradeConflict;
          changed = true;
        }
        if (manifest.sdkVersion !== CURRENT_SDK_VERSION) {
          manifest.sdkVersion = CURRENT_SDK_VERSION;
          changed = true;
          report.migratedIds.push(manifest.id);
        }
        report.preservedCount++;
      }

      if (changed) {
        manifest.updatedAt = new Date().toISOString();
        writeFileAtomic(manifestPath, JSON.stringify(manifest, null, 2));
        anyManifestChanged = true;
      }
    } catch (err) {
      report.conflictGenes.push({
        id: entry.name,
        name: entry.name,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 3. Preserve & re-sanitize Tier 2 Shell overrides
  const shell = loadShellOverride();
  if (shell) {
    const cleanCss = sanitizeTier2Css(shell.customCss);
    const validLayouts = new Set(['default', 'bottom-nav', 'zen-compact']);
    const nextLayout = validLayouts.has(shell.layoutMode) ? shell.layoutMode : 'default';
    if (cleanCss !== shell.customCss || nextLayout !== shell.layoutMode) {
      saveShellOverride(
        { ...shell, customCss: cleanCss, layoutMode: nextLayout },
        `chore(upgrade): preserve tier2 shell for v${currentAppVersion}`
      );
    }
  }

  if (anyManifestChanged) {
    commitSnapshot(
      `chore(upgrade): compatibility check v${currentAppVersion} (${report.preservedCount} preserved, ${report.conflictGenes.length} conflicts)`
    );
  }

  writeFileAtomic(
    UPGRADE_STATE_PATH,
    JSON.stringify(
      {
        appVersion: currentAppVersion,
        sdkVersion: CURRENT_SDK_VERSION,
        upgradedAt: new Date().toISOString(),
      },
      null,
      2
    )
  );

  return report;
}

// --- Open-Source Release Update Checker (GitHub Releases) ---

function normalizeRepoSlug(raw: string): string {
  const trimmed = raw.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  return /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(trimmed) ? trimmed : '';
}

export function getUpdateRepo(): string {
  const conf = readPersistedConfig();
  if (conf.updateRepo) return conf.updateRepo;
  if (process.env.SWANN_UPDATE_REPO) {
    const slug = normalizeRepoSlug(process.env.SWANN_UPDATE_REPO);
    if (slug) return slug;
  }
  try {
    const pkgPath = path.join(__dirname, '../package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const repoField = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || '';
      const slug = normalizeRepoSlug(repoField);
      if (slug) return slug;
    }
  } catch {
    // ignore
  }
  return '';
}

export function setUpdateRepo(raw: string): string {
  ensureStorageInitialized();
  const slug = normalizeRepoSlug(raw);
  const prev = readPersistedConfig();
  const next: PersistedConfig = { ...prev, updateRepo: slug };
  writeFileAtomic(CONFIG_PATH, JSON.stringify(next, null, 2), 0o600);
  return slug;
}

export function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export async function checkForOpenSourceUpdate(
  currentVersion: string,
  repoOverride?: string
): Promise<UpdateInfo> {
  const repo = repoOverride ? normalizeRepoSlug(repoOverride) : getUpdateRepo();
  if (!repo) {
    return {
      available: false,
      currentVersion,
      latestVersion: currentVersion,
      repo: '',
      error: 'GitHub 업데이트 저장소(owner/repo)가 아직 설정되지 않았습니다.',
    };
  }

  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Swann-Browser',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return {
        available: false,
        currentVersion,
        latestVersion: currentVersion,
        repo,
        error: `GitHub 릴리스 확인 실패 (HTTP ${res.status})`,
      };
    }

    const data = (await res.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      html_url?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };
    const latestVersion = (data.tag_name || '').replace(/^v/i, '') || currentVersion;
    const dmgAsset = (data.assets || []).find((a) => /\.dmg$/i.test(a.name || ''));
    const available = compareSemver(latestVersion, currentVersion) > 0;

    return {
      available,
      currentVersion,
      latestVersion,
      repo,
      releaseName: data.name || `v${latestVersion}`,
      releaseNotes: (data.body || '').trim().slice(0, 260),
      releaseUrl: data.html_url || `https://github.com/${repo}/releases/latest`,
      downloadUrl: dmgAsset?.browser_download_url || data.html_url,
    };
  } catch (err) {
    return {
      available: false,
      currentVersion,
      latestVersion: currentVersion,
      repo,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// --- Coding & Agent API Usage Aggregation ---

function getModelRatesPerMillion(provider: LLMProvider, model: string): { input: number; output: number } {
  if (provider === 'swann' || provider === 'ollama' || provider === 'antigravity' || provider === 'demo') return { input: 0, output: 0 };
  const m = model.toLowerCase();
  if (provider === 'anthropic') {
    if (m.includes('opus')) return { input: 15, output: 75 };
    if (m.includes('haiku')) return { input: 0.8, output: 4 };
    return { input: 3, output: 15 };
  }
  if (provider === 'gemini') {
    if (m.includes('pro')) return { input: 1.25, output: 10 };
    return { input: 0.3, output: 2.5 };
  }
  if (provider === 'deepseek') return m.includes('pro') ? { input: 1.32, output: 3.96 } : { input: 0.3, output: 1.2 };
  if (provider === 'openai') {
    if (m.includes('mini') || m.includes('nano')) return { input: 0.4, output: 1.6 };
    return { input: 2.5, output: 10 };
  }
  return { input: 1, output: 4 };
}

export function estimateApiCostUsd(
  provider: LLMProvider,
  model: string,
  inputTokens: number,
  outputTokens: number
): number {
  const rates = getModelRatesPerMillion(provider, model);
  const cost = (inputTokens / 1_000_000) * rates.input + (outputTokens / 1_000_000) * rates.output;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

function readUsageEntries(): ApiUsageEntry[] {
  if (!fs.existsSync(API_USAGE_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(API_USAGE_PATH, 'utf8'));
    return Array.isArray(parsed) ? (parsed as ApiUsageEntry[]) : [];
  } catch {
    return [];
  }
}

export function recordApiUsage(input: {
  provider: LLMProvider;
  model: string;
  operation: ApiUsageOperation;
  inputTokens: number;
  outputTokens: number;
  estimated?: boolean;
  label?: string;
}): ApiUsageEntry {
  ensureStorageInitialized();
  const inTok = Math.max(0, Math.round(input.inputTokens || 0));
  const outTok = Math.max(0, Math.round(input.outputTokens || 0));
  const entry: ApiUsageEntry = {
    id: `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    provider: input.provider,
    model: input.model,
    operation: input.operation,
    inputTokens: inTok,
    outputTokens: outTok,
    estimatedCostUsd: estimateApiCostUsd(input.provider, input.model, inTok, outTok),
    estimated: input.estimated,
    label: input.label?.slice(0, 80),
  };

  const entries = readUsageEntries();
  entries.unshift(entry);
  if (entries.length > 500) entries.length = 500;
  writeFileAtomic(API_USAGE_PATH, JSON.stringify(entries, null, 2));
  return entry;
}

export function getApiUsageSummary(): ApiUsageSummary {
  const entries = readUsageEntries();
  const todayPrefix = new Date().toISOString().slice(0, 10);

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let todayCalls = 0;
  let todayInputTokens = 0;
  let todayOutputTokens = 0;
  let todayCostUsd = 0;
  const byProvider: ApiUsageSummary['byProvider'] = {};

  for (const e of entries) {
    totalInputTokens += e.inputTokens;
    totalOutputTokens += e.outputTokens;
    totalCostUsd += e.estimatedCostUsd;

    if (e.timestamp.startsWith(todayPrefix)) {
      todayCalls += 1;
      todayInputTokens += e.inputTokens;
      todayOutputTokens += e.outputTokens;
      todayCostUsd += e.estimatedCostUsd;
    }

    if (!byProvider[e.provider]) {
      byProvider[e.provider] = { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    }
    byProvider[e.provider].calls += 1;
    byProvider[e.provider].inputTokens += e.inputTokens;
    byProvider[e.provider].outputTokens += e.outputTokens;
    byProvider[e.provider].costUsd += e.estimatedCostUsd;
  }

  return {
    totalCalls: entries.length,
    totalInputTokens,
    totalOutputTokens,
    totalCostUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
    todayCalls,
    todayInputTokens,
    todayOutputTokens,
    todayCostUsd: Math.round(todayCostUsd * 1_000_000) / 1_000_000,
    byProvider,
    recent: entries.slice(0, 40),
  };
}

export function resetApiUsage(): ApiUsageSummary {
  ensureStorageInitialized();
  if (fs.existsSync(API_USAGE_PATH)) {
    fs.rmSync(API_USAGE_PATH, { force: true });
  }
  return getApiUsageSummary();
}

// --- Persistent Local Long-Term Memory (~/.emergent-browser/memory.json) ---

function readMemories(): MemoryItem[] {
  if (!fs.existsSync(MEMORY_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf8'));
    return Array.isArray(parsed) ? (parsed as MemoryItem[]) : [];
  } catch {
    return [];
  }
}

function writeMemories(items: MemoryItem[]): void {
  ensureStorageInitialized();
  writeFileAtomic(MEMORY_PATH, JSON.stringify(items.slice(0, 300), null, 2));
}

export function listMemory(): MemoryItem[] {
  return readMemories().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function saveMemory(input: {
  kind: MemoryKind;
  title: string;
  content: string;
  domain?: string;
  tags?: string[];
}): MemoryItem {
  const items = readMemories();
  const now = new Date().toISOString();
  const cleanTitle = input.title.trim().slice(0, 120);
  const cleanContent = input.content.trim().slice(0, 2000);
  const cleanDomain = input.domain?.trim().toLowerCase() || undefined;
  const cleanTags = Array.from(
    new Set((input.tags || []).map((t) => t.trim().toLowerCase()).filter(Boolean))
  ).slice(0, 10);

  // Deduplicate by (kind + title + domain) so repeated workflows reinforce instead of spamming
  const existingIdx = items.findIndex(
    (m) =>
      m.kind === input.kind &&
      m.title.toLowerCase() === cleanTitle.toLowerCase() &&
      (m.domain || '') === (cleanDomain || '')
  );

  if (existingIdx >= 0) {
    const updated: MemoryItem = {
      ...items[existingIdx],
      content: cleanContent,
      tags: Array.from(new Set([...items[existingIdx].tags, ...cleanTags])).slice(0, 10),
      useCount: (items[existingIdx].useCount || 1) + 1,
      updatedAt: now,
    };
    items[existingIdx] = updated;
    writeMemories(items);
    return updated;
  }

  const created: MemoryItem = {
    id: `mem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    kind: input.kind,
    title: cleanTitle,
    content: cleanContent,
    domain: cleanDomain,
    tags: cleanTags,
    useCount: 1,
    createdAt: now,
    updatedAt: now,
  };
  items.unshift(created);
  writeMemories(items);
  return created;
}

export function removeMemory(id: string): MemoryItem[] {
  const next = readMemories().filter((m) => m.id !== id);
  writeMemories(next);
  return next;
}

const KO_PARTICLE_RE = /(?:에게서|한테서|이라고|에서는|으로는|에게|한테|에서|으로|까지|부터|이랑|라고|처럼|보다|하고|께|은|는|이|가|을|를|도|의|와|과|로|에|랑|님)$/;

function expandKoreanSearchTokens(query: string): string[] {
  const raw = query
    .normalize('NFC')
    .toLowerCase()
    .split(/[^a-z0-9가-힣._-]+/i)
    .filter((t) => t.length >= 2);
  const out = new Set<string>();
  for (const tok of raw) {
    out.add(tok);
    const stem = tok.replace(KO_PARTICLE_RE, '');
    if (stem.length >= 2 && stem !== tok) {
      out.add(stem);
      const stem2 = stem.replace(KO_PARTICLE_RE, '');
      if (stem2.length >= 2 && stem2 !== stem) out.add(stem2);
    }
  }
  return Array.from(out);
}

export function searchMemory(query: string, domain?: string, limit = 6): MemoryItem[] {
  const items = readMemories();
  if (items.length === 0) return [];

  const tokens = expandKoreanSearchTokens(query);
  const targetDomain = domain?.toLowerCase().replace(/^www\./, '') || '';

  const scored = items.map((m) => {
    let score = 0;
    const hay = `${m.title} ${m.content} ${m.domain || ''} ${m.tags.join(' ')}`.normalize('NFC').toLowerCase();
    for (const tok of tokens) {
      if (hay.includes(tok)) score += 3;
    }
    if (targetDomain && m.domain && m.domain.includes(targetDomain)) score += 6;
    if (m.kind === 'preference') score += 2;
    score += Math.min(3, (m.useCount || 1) * 0.4);
    return { item: m, score };
  });

  return scored
    .filter((s) => s.score > 0 || tokens.length === 0)
    .sort((a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt))
    .slice(0, limit)
    .map((s) => s.item);
}

// --- Emergent Habit Synthesizer (local sequence pattern detector) ---

interface HabitState {
  recentDomains: Array<{ domain: string; ts: number }>;
  pairCounts: Record<string, number>;
  dismissed: string[];
}

function readHabits(): HabitState {
  if (!fs.existsSync(HABITS_PATH)) {
    return { recentDomains: [], pairCounts: {}, dismissed: [] };
  }
  try {
    const p = JSON.parse(fs.readFileSync(HABITS_PATH, 'utf8')) as Partial<HabitState>;
    return {
      recentDomains: Array.isArray(p.recentDomains) ? p.recentDomains : [],
      pairCounts: p.pairCounts && typeof p.pairCounts === 'object' ? p.pairCounts : {},
      dismissed: Array.isArray(p.dismissed) ? p.dismissed : [],
    };
  } catch {
    return { recentDomains: [], pairCounts: {}, dismissed: [] };
  }
}

function writeHabits(state: HabitState): void {
  ensureStorageInitialized();
  writeFileAtomic(HABITS_PATH, JSON.stringify(state, null, 2));
}

export function recordHabitVisit(domain: string): EmergentHabitSuggestion | null {
  const clean = domain.trim().toLowerCase().replace(/^www\./, '');
  if (!clean || clean === 'localhost' || !isSafeIdentifier(clean)) return null;

  const state = readHabits();
  const now = Date.now();
  const prev = state.recentDomains[state.recentDomains.length - 1];

  // Ignore duplicate consecutive visits within 30s
  if (prev && prev.domain === clean && now - prev.ts < 30_000) {
    return null;
  }

  // Track A -> B transitions within a 15-minute window
  if (prev && prev.domain !== clean && isSafeIdentifier(prev.domain) && now - prev.ts <= 15 * 60_000) {
    const key = `${prev.domain}->${clean}`;
    state.pairCounts[key] = (Object.hasOwn(state.pairCounts, key) ? state.pairCounts[key] : 0) + 1;
    const keys = Object.keys(state.pairCounts);
    if (keys.length > 500) {
      keys.sort((a, b) => (state.pairCounts[b] || 0) - (state.pairCounts[a] || 0));
      const trimmed: Record<string, number> = {};
      for (const k of keys.slice(0, 500)) trimmed[k] = state.pairCounts[k];
      if (!Object.hasOwn(trimmed, key)) trimmed[key] = state.pairCounts[key];
      state.pairCounts = trimmed;
    }
  }

  state.recentDomains.push({ domain: clean, ts: now });
  if (state.recentDomains.length > 60) {
    state.recentDomains = state.recentDomains.slice(-60);
  }
  writeHabits(state);

  const suggestions = detectEmergentHabits();
  return suggestions.find((s) => s.domains.includes(clean)) || null;
}

export function detectEmergentHabits(): EmergentHabitSuggestion[] {
  const state = readHabits();
  const dismissed = new Set(state.dismissed);
  const out: EmergentHabitSuggestion[] = [];

  for (const [key, count] of Object.entries(state.pairCounts)) {
    if (count < 3 || dismissed.has(key)) continue;
    const [a, b] = key.split('->');
    if (!a || !b) continue;
    out.push({
      id: `habit-${key}`,
      patternKey: key,
      title: `반복 루틴 감지: ${a} → ${b} (${count}회)`,
      description: `${a}에서 ${b}로 이동하는 흐름을 ${count}회 반복했습니다. 두 사이트를 연결하는 자동화·사이드바 Gene으로 합성할 수 있습니다.`,
      domains: [a, b],
      occurrences: count,
      suggestedPrompt: `${a}에서 ${b}로 이어지는 내 반복 작업을 한 곳에서 처리할 수 있는 창발 워크플로우 Gene을 만들어줘 (현재 설치된 Gene 및 로컬 메모리와 연동).`,
    });
  }

  return out.sort((a, b) => b.occurrences - a.occurrences).slice(0, 5);
}

export function dismissHabitSuggestion(patternKey: string): void {
  const state = readHabits();
  if (!state.dismissed.includes(patternKey)) {
    state.dismissed.push(patternKey);
    writeHabits(state);
  }
}

// --- Secrets vault (passwords & API keys): local only, secrets never leave main process except via copy/fill ---
export interface VaultEntry { id: string; kind: 'password' | 'apikey'; label: string; site?: string; username?: string }
type VaultRow = VaultEntry & { secret: string };
const SECRETS_PATH = path.join(EMERGENT_HOME, 'secrets.json');

function readSecrets(): VaultRow[] {
  try { return JSON.parse(fs.readFileSync(SECRETS_PATH, 'utf8')) as VaultRow[]; } catch { return []; }
}
function writeSecrets(rows: VaultRow[]) {
  writeFileAtomic(SECRETS_PATH, JSON.stringify(rows), 0o600);
}
export function listSecrets(): VaultEntry[] {
  return readSecrets().map(({ secret: _s, ...pub }) => pub);
}
export function saveSecret(e: Omit<VaultEntry, 'id'> & { secret: string }): void {
  if (!e.label.trim() || !e.secret) return;
  const row: VaultRow = {
    id: crypto.randomUUID(), kind: e.kind === 'apikey' ? 'apikey' : 'password',
    label: e.label.trim(), site: e.site?.trim() || undefined, username: e.username?.trim() || undefined,
    secret: encryptVaultSecret(e.secret),
  };
  writeSecrets([...readSecrets(), row]);
}
export function removeSecret(id: string): void {
  writeSecrets(readSecrets().filter((r) => r.id !== id));
}
export function revealSecret(id: string, field: 'secret' | 'username' = 'secret'): string {
  const r = readSecrets().find((x) => x.id === id);
  if (!r) return '';
  return field === 'username' ? r.username || '' : decryptVaultSecret(r.secret);
}
