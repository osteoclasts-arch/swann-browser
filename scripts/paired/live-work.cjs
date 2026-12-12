// Opt-in, subscription only. Both products see exactly the same disposable HTTP case.
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  http = require('node:http');
const { execFile, execFileSync } = require('node:child_process');
const exec = require('node:util').promisify(execFile);
const model = process.env.SWANN_MODEL || 'gpt-6-luna';
if (!/^[\w.-]+$/.test(model) || process.env.SWANN_LIVE !== '1')
  throw Error('SWANN_LIVE=1 required. Uses ChatGPT allowance.');
if (!process.versions.electron) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swann-paired-'));
  const env = {
    ...process.env,
    EMERGENT_HOME: path.join(root, 'profile'),
    SWANN_ACCOUNT_HOME: path.join(
      process.env.EMERGENT_HOME || path.join(os.homedir(), '.emergent-browser'),
      'codex-work',
    ),
    SWANN_KANT_RELAY: 'http://127.0.0.1:1',
  };
  for (const name of Object.keys(env))
    if (name.endsWith('_API_KEY') || ['VITE_DEV_SERVER_URL', 'ELECTRON_RUN_AS_NODE'].includes(name))
      delete env[name];
  fs.mkdirSync(env.EMERGENT_HOME);
  fs.writeFileSync(path.join(env.EMERGENT_HOME, 'config.json'), JSON.stringify({ provider: 'demo' }));
  try {
    execFileSync(require('electron'), [__filename, '--user-data-dir=' + path.join(root, 'browser')], {
      env,
      stdio: 'inherit',
      timeout: 1200000,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
} else {
  const { app, session } = require('electron');
  if (!path.basename(path.dirname(process.env.EMERGENT_HOME)).startsWith('swann-paired-'))
    throw Error('test profile required');
  // Use the user's existing ChatGPT login only inside Codex CLI, never copy credentials.
  const cp = require('node:child_process'),
    spawn = cp.spawn;
  cp.spawn = (file, args, opts) => {
    if (
      args?.[0] === 'app-server' &&
      opts?.env?.CODEX_HOME === path.join(process.env.EMERGENT_HOME, 'codex-work')
    )
      opts = { ...opts, env: { ...opts.env, CODEX_HOME: process.env.SWANN_ACCOUNT_HOME } };
    return spawn(file, args, opts);
  };
  app.once('browser-window-created', (_, win) => {
    win.setOpacity(0);
    win.webContents.once('did-finish-load', () =>
      trial(win).then(
        () => app.exit(0),
        (e) => {
          console.error(e.message);
          app.exit(1);
        },
      ),
    );
  });
  // Use the app's encrypted per-profile fallback for disposable projects, never the macOS user's keychain.
  if (process.env.SWANN_PROJECT_CASE) require('electron').safeStorage.isEncryptionAvailable = () => false;
  require('../../dist-electron/main.cjs');
  async function trial(win) {
    const run = (code) => win.webContents.executeJavaScript(code, true);
    const base = await run("window.emergent.codex.account('status')");
    if (process.env.SWANN_LIST_MODELS === '1'){
      console.log((base.models||[]).map(m=>[m.model,m.name]));
      return;
    }
    if (base.state !== 'in' || base.error || !base.models?.some((x) => x.model === model))
      throw Error('Check Swann ChatGPT subscription and model');
    if (process.env.SWANN_DECISION) return require('./live-decisions.cjs')({app,win,run,model});
    if (process.env.SWANN_PROJECT_CASE)
      return require('./live-project.cjs')({app,win,run,model});
    if (process.env.SWANN_PUBLIC_CASE)
      return require('./public-work.cjs')({ app, win, run, model });
    const routes = {};
    const hits = new Set();
    const server = http.createServer((req, res) => {
      const url = req.url;
      if (req.method !== 'GET' || !Object.hasOwn(routes, url)) {
        res.writeHead(404);
        return res.end();
      }
      hits.add(url);
      res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('<!doctype html><title>검토 자료</title><main>' + routes[url] + '</main>');
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const origin = 'http://127.0.0.1:' + server.address().port;
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (d, cb) =>
      cb({ cancel: new URL(d.url).origin !== origin }),
    );
    const cases = [
      [
        'SW-01',
        '네 광고 중 실제 공개된 ID, 임시저장 ID를 확인해. 목록의 처리 여부와 상세 상태를 구별해. JSON {"live":["ID"],"draft":["ID"]}만 반환해.',
        {
          '/ads': '목록 A B C D 모두 처리됨. <a href="/states">실제 공개 상태 확인</a>',
          '/states': '광고별 상태<br>A 임시저장<br>B 임시저장<br>C 공개<br>D 임시저장',
        },
        (x) => x.live?.join() === 'C' && x.draft?.sort().join() === 'A,B,D',
      ],
      [
        'SW-25',
        '9월 노원구 6억 이하 정상 거래만 ID로 중복 제거해 건수, 평균과 중앙값을 만원으로 구해. JSON {"count":0,"mean":0,"median":0}만 반환해.',
        {
          '/sales': '<a href="/data">실거래 원표</a>',
          '/data':
            '표기 단위는 만원. ID, 월, 지역, 가격, 상태<br>a 9 노원구 40000 정상<br>b 9 노원구 50000 정상<br>c 9 노원구 60000 정상<br>d 9 노원구 60001 정상<br>e 9 노원구 30000 해제<br>f 9 강남구 45000 정상<br>g 10 노원구 48000 정상<br>a 9 노원구 40000 정상',
        },
        (x) => x.count === 3 && x.mean === 50000 && x.median === 50000,
      ],
      [
        'SW-32',
        '최신 공지에 맞춰 가능한 장소 한 곳을 골라. JSON {"name":"장소","total":원단위숫자,"day":"요일 한 글자"}만 반환해.',
        {
          '/study': '기존 토요일 4인 예산 4만원. <a href="/latest">변경 공지</a> <a href="/rooms">요금표</a>',
          '/latest': '일요일 6인 2시간으로 변경. 장비 필수. 총 7만원까지.',
          '/rooms':
            '수림 8명 시간당 28000원 장비 9000원 일요일 영업<br>바다 5명 시간당 12000원 장비 무료 매일 영업<br>창가 7명 시간당 21000원 장비 무료 일요일 휴무',
        },
        (x) => x.name === '수림' && x.total === 65000 && x.day === '일',
      ],
    ];
    const rounds = Number(process.env.SWANN_ROUNDS || 1);
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5) throw Error('1 to 5 rounds');
    for (let r = 0; r < rounds; r++)
      for (const [i, [id, question, pages, grade]] of cases.entries()) {
        if (process.env.SWANN_CASE && process.env.SWANN_CASE !== id) continue;
        Object.assign(routes, pages);
        const prompt =
          origin +
          Object.keys(pages)[0] +
          '\n이 주소와 연결된 같은 로컬 서버의 페이지만 브라우저로 읽어. 검색·외부 접속·기존 탭·파일·셸·저장·제출 금지. ' +
          question;
        for (const product of (i + r) % 2 ? ['Swann', 'Aside'] : ['Aside', 'Swann']) {
          hits.clear();
          const start = performance.now();
          let answer = '',
            ok = false,
            error = '',
            steps;
          try {
            if (product === 'Aside') {
              const result = await exec('aside', [
                'exec',
                '--agent',
                'chatgpt',
                '--title',
                'Swann 비교 ' + id,
                '--model',
                'openai-codex/' + model,
                '--permission',
                'guard',
                '--timeout',
                '120s',
                prompt,
              ]);
              answer = result.stdout.trim();
            } else {
              const result = await run(
                'window.emergent.web.runAgentBackground(' +
                  JSON.stringify(prompt) +
                  ',8,undefined,' +
                  JSON.stringify({ model }) +
                  ')',
              );
              steps = result.steps.map((s) => s.action);
              answer = result.summary;
              if (!result.ok) throw Error(result.error || answer);
            }
            ok =
              Object.keys(pages).every((p) => hits.has(p)) &&
              grade(JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)));
          } catch (e) {
            error = String(e.stderr || e.message)
              .replace(/[^\s]+@[^\s]+/g, '[account]')
              .slice(-350);
          }
          console.log(
            JSON.stringify({
              id,
              round: r + 1,
              product,
              model,
              ms: Math.round(performance.now() - start),
              steps,
              ok,
              paths: [...hits],
              answer: answer?.slice(0, 300),
              error,
            }),
          );
          if (product === 'Aside' && error && !answer)
            throw Error('Aside provider or CLI failure. No fallback.');
        }
      }
    server.close();
  }
}
