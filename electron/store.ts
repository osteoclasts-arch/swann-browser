import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import type * as EsbuildType from 'esbuild';
import { safeStorage } from 'electron';
import type {
  CompiledGene,
  GeneExportBundle,
  GeneManifest,
  LLMConfig,
  LLMProvider,
  SaveLLMConfigInput,
  ShellOverrideConfig,
  TimeMachineEntry,
} from '../shared/types';

export const EMERGENT_HOME =
  process.env.EMERGENT_HOME || path.join(os.homedir(), '.emergent-browser');
export const REPO_DIR = path.join(EMERGENT_HOME, 'repo');
export const GENES_DIR = path.join(REPO_DIR, 'genes');
export const SHELL_OVERRIDE_DIR = path.join(REPO_DIR, 'shell-overrides');
const SHELL_OVERRIDE_PATH = path.join(SHELL_OVERRIDE_DIR, 'shell.json');
const CONFIG_PATH = path.join(EMERGENT_HOME, 'config.json');
const STORAGE_PATH = path.join(EMERGENT_HOME, 'gene-storage.json');

interface PersistedConfig {
  provider: LLMProvider;
  model: string;
  encryptedApiKey?: string;
  plainApiKey?: string;
  ollamaUrl?: string;
}

const DEFAULT_MODELS: Record<LLMProvider, string> = {
  gemini: 'auto',
  anthropic: 'auto',
  openai: 'auto',
  ollama: 'auto',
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
  mcp: new Set(['listTools', 'callTool']),
  system: new Set(['getMetrics']),
  ai: new Set(['classify', 'complete']),
  storage: new Set(['get', 'set']),
  bus: new Set(['emit', 'on', 'registerCapability', 'invoke']),
  ui: new Set(['showToast', 'openEvolution']),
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
  return errors.length ? Array.from(new Set(errors)).join('\n') : null;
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
    const compiled = output ? { bundle: output } : { bundle: '', error: 'Empty bundle output' };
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
  const normalizedManifest: GeneManifest = {
    ...manifest,
    id: safeId,
    updatedAt: new Date().toISOString(),
  };

  const dir = path.join(GENES_DIR, safeId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'gene.json'),
    JSON.stringify(normalizedManifest, null, 2),
    'utf8'
  );
  fs.writeFileSync(path.join(dir, 'index.tsx'), code, 'utf8');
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
  const dir = path.join(GENES_DIR, id);
  const manifestPath = path.join(dir, 'gene.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as GeneManifest;
    manifest.enabled = enabled;
    manifest.updatedAt = new Date().toISOString();
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    commitSnapshot(`${enabled ? 'enable' : 'disable'}(gene): ${manifest.name}`);
  }
  return loadAllGenes();
}

export async function removeGene(id: string): Promise<CompiledGene[]> {
  const dir = path.join(GENES_DIR, id);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
    commitSnapshot(`remove(gene): ${id}`);
  }
  return loadAllGenes();
}

export function exportGeneBundle(id: string): GeneExportBundle | null {
  const dir = path.join(GENES_DIR, id);
  const manifestPath = path.join(dir, 'gene.json');
  const codePath = path.join(dir, 'index.tsx');
  if (!fs.existsSync(manifestPath) || !fs.existsSync(codePath)) return null;
  return {
    format: 'emergent-gene-v1',
    manifest: JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as GeneManifest,
    code: fs.readFileSync(codePath, 'utf8'),
  };
}

// --- Config & API Key (OS Keychain via safeStorage) ---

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
  return { provider: 'demo', model: DEFAULT_MODELS.demo };
}

export function getResolvedApiKey(cfg?: PersistedConfig): string {
  const conf = cfg || readPersistedConfig();
  if (conf.encryptedApiKey && safeStorage.isEncryptionAvailable()) {
    try {
      return safeStorage.decryptString(Buffer.from(conf.encryptedApiKey, 'base64'));
    } catch {
      // ignore
    }
  }
  if (conf.plainApiKey) return conf.plainApiKey;
  if (conf.provider === 'gemini') return process.env.GEMINI_API_KEY || '';
  if (conf.provider === 'anthropic') return process.env.ANTHROPIC_API_KEY || '';
  if (conf.provider === 'openai') return process.env.OPENAI_API_KEY || '';
  return '';
}

export function getLLMConfig(): LLMConfig {
  const conf = readPersistedConfig();
  const key = getResolvedApiKey(conf);
  const keyDecryptFailed = Boolean(conf.encryptedApiKey && !key);
  return {
    provider: conf.provider,
    model: conf.model || DEFAULT_MODELS[conf.provider],
    hasApiKey: conf.provider === 'ollama' || conf.provider === 'demo' ? true : Boolean(key),
    keyDecryptFailed,
    ollamaUrl: conf.ollamaUrl || 'http://localhost:11434',
  };
}

export function saveLLMConfig(input: SaveLLMConfigInput): LLMConfig {
  ensureStorageInitialized();
  const prev = readPersistedConfig();
  const next: PersistedConfig = {
    provider: input.provider,
    model: input.model.trim() || DEFAULT_MODELS[input.provider],
    ollamaUrl: input.ollamaUrl?.trim() || prev.ollamaUrl || 'http://localhost:11434',
    encryptedApiKey: prev.encryptedApiKey,
    plainApiKey: prev.plainApiKey,
  };

  if (input.apiKey !== undefined && input.apiKey.trim() !== '') {
    if (safeStorage.isEncryptionAvailable()) {
      next.encryptedApiKey = safeStorage.encryptString(input.apiKey.trim()).toString('base64');
      delete next.plainApiKey;
    } else {
      next.plainApiKey = input.apiKey.trim();
      delete next.encryptedApiKey;
    }
  }

  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return getLLMConfig();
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
  return readGeneStorage()[geneId]?.[key];
}

export function setGeneStorageValue(geneId: string, key: string, value: unknown): void {
  ensureStorageInitialized();
  const all = readGeneStorage();
  if (!all[geneId]) all[geneId] = {};
  all[geneId][key] = value;
  fs.writeFileSync(STORAGE_PATH, JSON.stringify(all, null, 2), 'utf8');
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
    .replace(/@import\s+[^;]+;?/gi, '/* blocked @import */')
    .replace(/url\s*\(\s*['"]?\s*(?:https?:|data:|javascript:|file:)[^)]*\)/gi, 'none')
    .replace(/expression\s*\([^)]*\)/gi, 'none')
    .replace(/-moz-binding\s*:[^;]+;?/gi, '');
}

export function saveShellOverride(override: ShellOverrideConfig, commitMsg?: string): ShellOverrideConfig {
  ensureStorageInitialized();
  fs.mkdirSync(SHELL_OVERRIDE_DIR, { recursive: true });
  const normalized: ShellOverrideConfig = {
    ...override,
    customCss: sanitizeTier2Css(override.customCss),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(SHELL_OVERRIDE_PATH, JSON.stringify(normalized, null, 2), 'utf8');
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
