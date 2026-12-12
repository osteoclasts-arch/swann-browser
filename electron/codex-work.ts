import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createInterface } from 'node:readline';
import type { CodexStatus } from '../shared/types';

type Reply = Record<string, any>;
type Listener = (msg: Reply) => void;
const fail = (s: string) => new Error(s);
function findCLI() {
  const bin = [
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
    '/Applications/Codex.app/Contents/Resources/codex',
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
    path.join(os.homedir(), '.local/bin/codex'),
    ...(process.env.PATH || '')
      .split(':')
      .filter((p) => path.isAbsolute(p))
      .map((p) => path.join(p, 'codex')),
  ].find(existsSync);
  if (!bin) throw fail('Codex CLI를 찾지 못했습니다. ChatGPT 데스크톱 앱 또는 Codex CLI를 설치하세요.');
  return bin;
}
export function quota(limits: Reply): CodexStatus['windows'] {
  const q = limits.rateLimitsByLimitId?.codex ?? limits.rateLimits;
  if (!q || q.spendControlReached || q.rateLimitReachedType) return [];
  return [q.primary, q.secondary]
    .filter((w) => w && Number.isFinite(w.usedPercent) && w.usedPercent >= 0)
    .map((w) => ({
      remaining: Math.max(0, 100 - w.usedPercent),
      minutes: w.windowDurationMins ?? null,
      reset: w.resetsAt ?? null,
    }));
}
export class CodexWork {
  private proc?: ChildProcessWithoutNullStreams;
  private ready?: Promise<Reply>;
  private seq = 0;
  private pending = new Map<number, { ok: (r: Reply) => void; bad: (e: Error) => void }>();
  private listeners = new Set<Listener>();
  private loginId = '';
  private loginError = '';
  private expires?: NodeJS.Timeout;
  private cwd: string;
  private catalog: NonNullable<CodexStatus['models']> = [];
  private async listModels() {
    const models = new Map<string, NonNullable<CodexStatus['models']>[number]>();
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await this.rpc('model/list', { includeHidden: false, limit: 100, cursor });
      for (const m of page.data) {
        if (!m.hidden && typeof m.model === 'string' && m.model.trim())
          models.set(m.model, {
            model: m.model,
            name: m.displayName || m.model,
            isDefault: !!m.isDefault,
            images: !Array.isArray(m.inputModalities) || m.inputModalities.includes('image'),
          });
      }
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw fail('모델 목록을 다시 불러오세요.');
      if (cursor) seen.add(cursor);
    } while (cursor);
    return [...models.values()];
  }
  constructor(
    private home: string,
    private executable = findCLI,
  ) {
    this.cwd = path.join(home, 'empty');
  }
  private send(msg: Reply) {
    this.proc?.stdin.write(JSON.stringify(msg) + '\n');
  }
  close() {
    this.catalog = [];
    const child = this.proc;
    this.proc = undefined;
    this.ready = undefined;
    this.loginId = '';
    clearTimeout(this.expires);
    child?.kill();
    for (const p of this.pending.values()) p.bad(fail('Codex 연결이 종료됐습니다.'));
    for (const fn of this.listeners) fn({ method: 'closed' });
  }
  private start() {
    if (this.ready) return this.ready;
    const bin = this.executable();
    mkdirSync(this.cwd, { recursive: true, mode: 0o700 });
    const child = (this.proc = spawn(
      bin,
      [
        'app-server',
        '--listen',
        'stdio://',
        '-c',
        'forced_login_method="chatgpt"',
        '-c',
        'cli_auth_credentials_store="file"',
        '-c',
        'features.shell_tool=false',
        '-c',
        'features.plugins=false',
        '-c',
        'features.multi_agent=false',
        '-c',
        'web_search="disabled"',
      ],
      {
        cwd: this.cwd,
        env: {
          HOME: os.homedir(),
          PATH: process.env.PATH,
          LANG: process.env.LANG,
          TMPDIR: os.tmpdir(),
          CODEX_HOME: this.home,
        },
      },
    ));
    const closed = () => {
      if (child === this.proc) this.close();
    };
    child.on('error', closed);
    child.on('exit', closed);
    child.stdin.on('error', closed);
    child.stderr.resume();
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (child !== this.proc) return;
      let m: Reply;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (!m || typeof m !== 'object') return;
      if (m.id != null) {
        if (m.method) {
          this.send({ id: m.id, error: { code: -32601, message: 'Tools disabled' } });
          return;
        }
        const p = this.pending.get(m.id);
        if (m.error) p?.bad(fail('Codex 요청 실패 · ' + (m.error.code ?? '연결 상태 확인')));
        else p?.ok(m.result ?? {});
        return;
      }
      if (m.method === 'account/login/completed' && m.params?.loginId === this.loginId) {
        this.loginId = '';
        clearTimeout(this.expires);
        this.loginError = m.params.success ? '' : 'ChatGPT 로그인에 실패했습니다. 다시 연결하세요.';
      }
      for (const fn of this.listeners) fn(m);
    });
    this.ready = this.rpc('initialize', {
      clientInfo: { name: 'swann_work', version: '0.5.0', title: 'Swann Work' },
    }).then((r) => {
      if (child !== this.proc) throw fail('연결 종료');
      this.send({ method: 'initialized' });
      return r;
    });
    return this.ready;
  }
  private rpc(method: string, params: Reply = {}): Promise<Reply> {
    if (!this.proc) return Promise.reject(fail('Codex가 연결되지 않았습니다.'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const clean = () => {
        clearTimeout(timer);
        this.pending.delete(id);
      };
      const timer = setTimeout(() => {
        clean();
        reject(fail('Codex 응답 시간이 초과됐습니다.'));
        this.close();
      }, 25000);
      this.pending.set(id, {
        ok: (r) => {
          clean();
          resolve(r);
        },
        bad: (e) => {
          clean();
          reject(e);
        },
      });
      this.send({ id, method, params });
    });
  }
  private async cancel() {
    const loginId = this.loginId;
    this.loginId = '';
    this.loginError = '';
    clearTimeout(this.expires);
    if (loginId) await this.rpc('account/login/cancel', { loginId });
  }
  async control(action: string, open: (url: string) => Promise<void>): Promise<CodexStatus> {
    await this.start();
    if (action === 'logout' || action === 'cancel') {
      await this.cancel();
      if (action === 'logout') {
        await this.rpc('account/logout');
        this.close();
        return { state: 'out', windows: [] };
      }
    }
    if (action === 'login' && !this.loginId) {
      this.loginError = '';
      const r = await this.rpc('account/login/start', { type: 'chatgpt' });
      if (r.type !== 'chatgpt' || !r.loginId || new URL(r.authUrl).origin !== 'https://auth.openai.com')
        throw fail('공식 로그인 주소를 확인하지 못했습니다.');
      this.loginId = r.loginId;
      this.expires = setTimeout(() => void this.cancel().catch(() => this.close()), 300000);
      try {
        await open(r.authUrl);
      } catch {
        await this.cancel();
        throw fail('로그인 창을 열 수 없습니다.');
      }
    }
    if (this.loginId) return { state: 'waiting', windows: [] };
    const { account } = await this.rpc('account/read', { refreshToken: false });
    if (account?.type !== 'chatgpt') return { state: 'out', windows: [], error: this.loginError };
    const [limits, models] = await Promise.all([
      this.rpc('account/rateLimits/read').catch(() => ({})),
      action === 'check' ? undefined : this.listModels().catch(() => []),
    ]);
    if (models) this.catalog = models;
    const windows = quota(limits);
    return {
      state: 'in',
      plan: account.planType,
      models,
      windows,
      error: !windows.length
        ? '한도를 확인할 수 없어 실행을 보류했습니다.'
        : windows.some((w) => w.remaining <= 0)
          ? 'Codex 한도를 모두 사용했습니다.'
          : undefined,
    };
  }
  async generate(system: string, prompt: string, image?: string, aborted = () => false, model = '') {
    const status = await this.control('check', async () => {});
    if (status.state !== 'in' || status.error)
      throw fail(status.error || 'Work에서 ChatGPT 로그인을 완료하세요.');
    if (aborted()) throw fail('작업 중지');
    if (model) {
      if (!this.catalog.length) this.catalog = await this.listModels();
      const selected = this.catalog.find((m) => m.model === model);
      if (!selected) throw fail('선택한 모델을 사용할 수 없습니다. 새로고침 후 다시 선택하세요.');
      if (image && !selected.images)
        throw fail('화면이나 사진을 읽으려면 이미지 입력을 지원하는 모델을 선택하세요.');
    }
    const { thread } = await this.rpc('thread/start', {
      ...(model ? { model } : {}),
      ephemeral: true,
      cwd: this.cwd,
      sandbox: 'read-only',
      approvalPolicy: 'never',
      developerInstructions:
        'Act only as a response generator. Do not invoke any tools or access files. Return the requested data directly.\n' +
        system,
    });
    const threadId = thread.id;
    try {
      if (aborted()) throw fail('작업 중지');
      return await new Promise<string>((resolve, reject) => {
        let answer = '',
          turnId = '',
          finished = false;
        const finish = (error?: string) => {
          if (finished) return;
          finished = true;
          clearInterval(watch);
          clearTimeout(timeout);
          this.listeners.delete(onEvent);
          if (error && turnId) void this.rpc('turn/interrupt', { threadId, turnId }).catch(() => {});
          if (error || !answer) reject(fail(error || 'Codex가 빈 응답을 보냈습니다.'));
          else resolve(answer);
        };
        const onEvent = (m: Reply) => {
          if (m.method === 'closed') return finish('Codex 연결이 종료되었습니다.');
          const p = m.params;
          if (p?.threadId !== threadId) return;
          if (m.method === 'item/completed' && p.item?.type === 'agentMessage') answer = p.item.text;
          if (m.method === 'turn/completed')
            finish(
              p.turn?.status === 'completed'
                ? undefined
                : 'Codex 작업이 중단되었습니다. 로그인과 사용 한도를 확인하세요.',
            );
        };
        this.listeners.add(onEvent);
        const watch = setInterval(() => {
          if (aborted()) finish('작업 중지');
        }, 200);
        const timeout = setTimeout(() => finish('Codex 작업 시간이 초과됐습니다.'), 180000);
        const input: Reply[] = [{ type: 'text', text: prompt, text_elements: [] }];
        if (image) input.push({ type: 'image', url: 'data:image/jpeg;base64,' + image });
        void this.rpc('turn/start', { threadId, input })
          .then((r) => {
            turnId = r.turn.id;
            if (finished && aborted()) void this.rpc('turn/interrupt', { threadId, turnId }).catch(() => {});
          })
          .catch((e) => finish(e.message));
      });
    } finally {
      void this.rpc('thread/unsubscribe', { threadId }).catch(() => {});
    }
  }
}
export const codexWork = new CodexWork(
  path.join(process.env.EMERGENT_HOME || path.join(os.homedir(), '.emergent-browser'), 'codex-work'),
);
