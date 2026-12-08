import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EMERGENT_HOME, ensureStorageInitialized, writeFileAtomic } from './store';
import { sendToPhone } from './kant-bridge';
import {
  callMacosTool,
  MACOS_MCP_SERVER_ID,
  MACOS_MCP_SERVER_NAME,
  MACOS_MCP_TOOLS,
} from './macos-control';
import { callComputerTool, COMPUTER_MCP_SERVER_ID, COMPUTER_MCP_TOOLS, isComputerMode, jobContext, KANT_BRIDGE_TOOLS } from './computer-control';
import type {
  GeneExportBundle,
  GeneSecurityAudit,
  McpServerConfig,
  McpServerStatus,
  McpToolInfo,
} from '../shared/types';

const MCP_CONFIG_PATH = path.join(EMERGENT_HOME, 'mcp.json');
const NOTES_DIR = path.join(EMERGENT_HOME, 'notes');

interface PendingRpc {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class StdioMcpClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private buffer = '';
  private pending = new Map<number, PendingRpc>();
  public connected = false;
  public tools: McpToolInfo[] = [];
  public lastError?: string;

  constructor(public readonly config: McpServerConfig) {}

  async connect(): Promise<void> {
    this.disconnect();
    this.lastError = undefined;

    try {
      const basePath = process.env.PATH || '';
      const extraPaths =
        process.platform === 'darwin'
          ? ['/opt/homebrew/bin', '/usr/local/bin']
          : [];
      const mergedPath = [...new Set([...extraPaths, ...basePath.split(path.delimiter).filter(Boolean)])].join(
        path.delimiter
      );

      const proc = spawn(this.config.command, this.config.args || [], {
        env: { ...process.env, PATH: mergedPath, ...(this.config.env || {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = proc;

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => this.handleStdout(chunk));
      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk: string) => {
        if (chunk.trim()) this.lastError = chunk.trim().slice(0, 240);
      });
      proc.on('exit', (code) => {
        this.connected = false;
        if (code !== 0 && code !== null) {
          this.lastError = `MCP 프로세스 종료 (code ${code})`;
        }
        this.rejectAll(new Error(this.lastError || 'MCP 연결이 종료되었습니다.'));
      });
      proc.on('error', (err) => {
        this.connected = false;
        this.lastError = err.message;
        this.rejectAll(err);
      });

      await this.request(
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'emergent-browser', version: '0.2.0' },
        },
        60_000
      );

      this.notify('notifications/initialized', {});
      const listRes = (await this.request('tools/list', {}, 60_000)) as {
        tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
      };

      this.tools = (listRes?.tools || []).map((t) => ({
        serverId: this.config.id,
        serverName: this.config.name,
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));
      this.connected = true;
    } catch (err) {
      this.connected = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      this.disconnect();
      throw err;
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.connected) await this.connect();
    return this.request('tools/call', { name, arguments: args }, 60_000);
  }

  disconnect(): void {
    this.connected = false;
    this.rejectAll(new Error('MCP disconnected'));
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
  }

  private notify(method: string, params: Record<string, unknown>) {
    if (!this.proc?.stdin.writable) return;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs = 15_000): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.proc?.stdin.writable) {
        reject(new Error('MCP stdin이 열려 있지 않습니다.'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 요청 시간 초과 (${method})`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  private handleStdout(chunk: string) {
    this.buffer += chunk;
    let idx = this.buffer.indexOf('\n');
    while (idx !== -1) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) {
        try {
          const msg = JSON.parse(line) as {
            id?: number;
            result?: unknown;
            error?: { message?: string };
          };
          if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) p.reject(new Error(msg.error.message || 'MCP RPC error'));
            else p.resolve(msg.result);
          }
        } catch {
          // ignore non-JSON log lines
        }
      }
      idx = this.buffer.indexOf('\n');
    }
  }

  private rejectAll(err: Error) {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}

// Built-in local tool provider (always ready, zero external setup)
const BUILTIN_SERVER_CONFIG: McpServerConfig = {
  id: 'emergent-local',
  name: 'Emergent Local Workspace (내장)',
  command: 'builtin',
  args: [],
  enabled: true,
};

const BUILTIN_TOOLS: McpToolInfo[] = [
  {
    serverId: 'emergent-local',
    serverName: BUILTIN_SERVER_CONFIG.name,
    name: 'save_note',
    description: '웹 리서치 요약이나 마크다운 노트를 로컬 ~/.emergent-browser/notes/ 폴더에 저장합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: '파일명 (예: ai-summary.md)' },
        content: { type: 'string', description: '마크다운 본문' },
      },
      required: ['filename', 'content'],
    },
  },
  {
    serverId: 'emergent-local',
    serverName: BUILTIN_SERVER_CONFIG.name,
    name: 'list_notes',
    description: '로컬 노트 폴더에 저장된 마크다운 파일 목록을 조회합니다.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    serverId: 'emergent-local',
    serverName: BUILTIN_SERVER_CONFIG.name,
    name: 'read_note',
    description: '저장된 로컬 마크다운 노트를 읽습니다.',
    inputSchema: {
      type: 'object',
      properties: { filename: { type: 'string' } },
      required: ['filename'],
    },
  },
  {
    serverId: 'emergent-local',
    serverName: BUILTIN_SERVER_CONFIG.name,
    name: 'send_to_phone',
    description:
      '연결된 사용자의 아이폰 KANT 앱으로 링크(URL)·메시지·메모(또는 컴퓨터 제어 모드가 켜진 경우 로컬 파일)를 바로 보냅니다. 사용자가 "내 폰으로 보내줘", "폰으로 링크 보내줘", "KANT로 보내줘"라고 하면 다른 앱을 되묻지 말고 바로 이 도구를 호출하세요.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '아이폰 KANT로 보낼 메시지·메모 또는 링크' },
        url: { type: 'string', description: '보낼 웹페이지 URL (선택)' },
        filePath: { type: 'string', description: '함께 보낼 로컬 파일 경로 (선택, 제어 모드 켜짐 필요)' },
      },
    },
  },
];

const clients = new Map<string, StdioMcpClient>();

function readExternalServerConfigs(): McpServerConfig[] {
  ensureStorageInitialized();
  if (!fs.existsSync(MCP_CONFIG_PATH)) return [];
  try {
    return JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, 'utf8')) as McpServerConfig[];
  } catch {
    return [];
  }
}

function writeExternalServerConfigs(configs: McpServerConfig[]) {
  ensureStorageInitialized();
  writeFileAtomic(MCP_CONFIG_PATH, JSON.stringify(configs, null, 2), 0o600);
}

const MACOS_SERVER_CONFIG: McpServerConfig = {
  id: MACOS_MCP_SERVER_ID,
  name: MACOS_MCP_SERVER_NAME,
  command: 'builtin:macos',
  args: [],
  enabled: true,
};

export const REA_MCP_SERVER_ID = 'rea';

const REA_SERVER_CONFIG: McpServerConfig = {
  id: REA_MCP_SERVER_ID,
  name: 'REA (Reverse Engineer Anything)',
  command: 'npx',
  args: ['-y', 'rea-agents@6.4.0', 'mcp'],
  enabled: true,
};

export function listMcpServers(): McpServerStatus[] {
  const external = readExternalServerConfigs();
  const reaClient = clients.get(REA_MCP_SERVER_ID);
  const statuses: McpServerStatus[] = [
    {
      config: BUILTIN_SERVER_CONFIG,
      connected: true,
      tools: BUILTIN_TOOLS,
    },
    ...(process.platform === 'darwin'
      ? [
          {
            config: MACOS_SERVER_CONFIG,
            connected: true,
            tools: MACOS_MCP_TOOLS,
          },
        ]
      : []),
    ...(external.some((c) => c.id === REA_MCP_SERVER_ID)
      ? []
      : [
          {
            config: REA_SERVER_CONFIG,
            connected: Boolean(reaClient?.connected),
            tools: reaClient?.tools || [],
            error: reaClient?.lastError,
          },
        ]),
  ];

  for (const cfg of external) {
    const client = clients.get(cfg.id);
    statuses.push({
      config: cfg,
      connected: Boolean(client?.connected),
      tools: client?.tools || [],
      error: client?.lastError,
    });
  }
  return statuses;
}

export function addMcpServer(input: Omit<McpServerConfig, 'id'>): McpServerStatus[] {
  const list = readExternalServerConfigs();
  const id = `mcp-${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}-${Date.now().toString(36).slice(-4)}`;
  list.push({ ...input, id });
  writeExternalServerConfigs(list);
  return listMcpServers();
}

export function removeMcpServer(id: string): McpServerStatus[] {
  if (id === 'emergent-local' || id === MACOS_MCP_SERVER_ID || id === REA_MCP_SERVER_ID) {
    return listMcpServers();
  }
  clients.get(id)?.disconnect();
  clients.delete(id);
  const next = readExternalServerConfigs().filter((c) => c.id !== id);
  writeExternalServerConfigs(next);
  return listMcpServers();
}

export async function connectMcpServer(id: string): Promise<McpServerStatus> {
  if (id === 'emergent-local') {
    return { config: BUILTIN_SERVER_CONFIG, connected: true, tools: BUILTIN_TOOLS };
  }
  if (id === MACOS_MCP_SERVER_ID) {
    return { config: MACOS_SERVER_CONFIG, connected: true, tools: MACOS_MCP_TOOLS };
  }
  const cfg =
    readExternalServerConfigs().find((c) => c.id === id) ||
    (id === REA_MCP_SERVER_ID ? REA_SERVER_CONFIG : undefined);
  if (!cfg) throw new Error(`MCP 서버를 찾을 수 없습니다: ${id}`);

  let client = clients.get(id);
  if (!client) {
    client = new StdioMcpClient(cfg);
    clients.set(id, client);
  }
  try {
    await client.connect();
  } catch {
    // status reflects client.lastError
  }
  return {
    config: cfg,
    connected: client.connected,
    tools: client.tools,
    error: client.lastError,
  };
}

export function listAllMcpTools(): McpToolInfo[] {
  const tools: McpToolInfo[] = [
    ...BUILTIN_TOOLS,
    ...(process.platform === 'darwin' ? MACOS_MCP_TOOLS : []),
    ...(isComputerMode() ? COMPUTER_MCP_TOOLS : []),
    ...(jobContext.getStore() ? KANT_BRIDGE_TOOLS : []),
  ];
  for (const client of clients.values()) {
    if (client.connected) tools.push(...client.tools);
  }
  return tools;
}

export async function callMcpTool(
  serverId: string,
  toolName: string,
  args: Record<string, unknown>
): Promise<{ ok: boolean; content?: unknown; error?: string }> {
  if (serverId === MACOS_MCP_SERVER_ID) {
    return callMacosTool(toolName, args);
  }
  if (serverId === COMPUTER_MCP_SERVER_ID) return callComputerTool(toolName, args);
  if (serverId === 'emergent-local') {
    fs.mkdirSync(NOTES_DIR, { recursive: true });
    if (toolName === 'list_notes') {
      const files = fs.readdirSync(NOTES_DIR).filter((f) => !f.startsWith('.'));
      return { ok: true, content: { dir: NOTES_DIR, files } };
    }
    if (toolName === 'save_note') {
      const safeName = path.basename(String(args.filename || 'note.md'));
      const finalName = safeName.endsWith('.md') ? safeName : `${safeName}.md`;
      const target = path.join(NOTES_DIR, finalName);
      fs.writeFileSync(target, String(args.content || ''), 'utf8');
      return { ok: true, content: { savedPath: target } };
    }
    if (toolName === 'read_note') {
      const safeName = path.basename(String(args.filename || ''));
      const target = path.join(NOTES_DIR, safeName);
      if (!fs.existsSync(target)) return { ok: false, error: '파일을 찾을 수 없습니다.' };
      return { ok: true, content: fs.readFileSync(target, 'utf8') };
    }
    if (toolName === 'send_to_phone') {
      const text = typeof args.text === 'string' ? args.text.trim() : '';
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      const note = [text, url && !text.includes(url) ? url : ''].filter(Boolean).join('\n');
      const rawFile = typeof args.filePath === 'string' ? args.filePath.trim() : '';
      if (rawFile && !isComputerMode()) {
        return { ok: false, error: '로컬 파일을 폰으로 보내려면 상단의 "제어 모드"를 켜 주세요.' };
      }
      const files = rawFile
        ? [path.resolve(rawFile.startsWith('~') ? path.join(os.homedir(), rawFile.slice(1)) : rawFile)]
        : [];
      try {
        const message = await sendToPhone(files, note);
        return { ok: true, content: { sent: true, message, note } };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
    return { ok: false, error: `알 수 없는 내장 도구: ${toolName}` };
  }

  const client = clients.get(serverId);
  if (!client) {
    return { ok: false, error: `MCP 서버(${serverId})가 연결되어 있지 않습니다.` };
  }
  try {
    const content = await client.callTool(toolName, args);
    return { ok: true, content };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function shutdownMcpHost(): void {
  for (const client of clients.values()) {
    client.disconnect();
  }
  clients.clear();
}

// --- Phase 2: Static Security Audit for Imported Gene Bundles ---

export function auditGeneBundle(bundle: GeneExportBundle): GeneSecurityAudit {
  const findings: GeneSecurityAudit['findings'] = [];
  const source = `${bundle.code || ''}\n${bundle.manifest?.web?.js || ''}`;
  const webCss = (bundle.manifest?.web?.css || '').replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
  const perms = bundle.manifest?.permissions || [];

  if (/document\.cookie|localStorage|sessionStorage/i.test(source)) {
    findings.push({
      severity: 'high',
      message: '브라우저 쿠키 또는 웹 스토리지 접근 코드가 감지되었습니다.',
    });
  }
  if (/\bfetch\s*\(|XMLHttpRequest|WebSocket|navigator\.sendBeacon/i.test(source)) {
    findings.push({
      severity: 'high',
      message: '외부 네트워크 요청(fetch/XHR/WebSocket) 코드가 포함되어 있습니다.',
    });
  }
  if (/\beval\s*\(/i.test(source) || /(?:\bnew\s+)?\bFunction\s*\(/.test(source)) {
    findings.push({
      severity: 'high',
      message: '동적 코드 실행(eval/Function)이 포함되어 있습니다.',
    });
  }
  if (/\bglobalThis\b|\b(?:window|self|top|parent|document|navigator)\s*\[/i.test(source)) {
    findings.push({
      severity: 'high',
      message: '전역/브라우저 객체 동적 접근(globalThis 또는 bracket lookup)이 감지되었습니다.',
    });
  }
  if (/@import\b|url\s*\(/i.test(webCss)) {
    findings.push({
      severity: 'high',
      message: 'web.css에 외부 리소스(url/@import) 요청이 포함되어 있습니다.',
    });
  }
  if (perms.some((p) => p.startsWith('mcp:') || p.startsWith('agent:') || p.startsWith('system:write'))) {
    findings.push({
      severity: 'high',
      message: `고위험 권한 요청: ${perms.join(', ')}`,
    });
  }
  if (bundle.manifest?.web?.urlPatterns?.length) {
    findings.push({
      severity: 'medium',
      message: `웹페이지 주입 대상 도메인: ${bundle.manifest.web.urlPatterns.join(', ')}`,
    });
  }
  if (findings.length === 0) {
    findings.push({
      severity: 'low',
      message: '외부 통신이나 민감 스토리지 접근이 발견되지 않은 안전한 UI Gene입니다.',
    });
  }

  const riskLevel: 0 | 1 | 2 = findings.some((f) => f.severity === 'high')
    ? 2
    : findings.some((f) => f.severity === 'medium')
      ? 1
      : 0;

  const summary =
    riskLevel === 2
      ? '고위험 동작이 감지되었습니다. 신뢰할 수 있는 출처인지 코드 확인 후 설치하세요.'
      : riskLevel === 1
        ? '웹페이지 수정 권한을 요청하는 Gene입니다.'
        : '안전 등급(Level 0): 로컬 브라우저 UI 내에서만 동작합니다.';

  return { riskLevel, summary, findings };
}
