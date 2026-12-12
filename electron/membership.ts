import { BrowserWindow, session } from 'electron';
import type { SwannMember } from '../shared/types';

const origin = 'https://swann.kr';
const store = () => session.fromPartition('persist:swann-member');
let accountWindow: BrowserWindow | null = null;

// The Swann website owns the sign-in form and the HttpOnly session.
export async function currentMember(): Promise<SwannMember | null> {
  const ses = store();
  if (!(await ses.cookies.get({ url: origin, name: 'sw_session' })).length) return null;
  const response = await ses.fetch(origin + '/api/auth', {
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Swann account unavailable');
  const { user } = (await response.json()) as { user?: SwannMember };
  if (!user || typeof user.email !== 'string' || !user.email) return null;
  return { name: String(user.name || user.email).slice(0, 60), email: user.email.slice(0, 254) };
}

export async function openMembership(parent: BrowserWindow, login: boolean): Promise<SwannMember | null> {
  if (accountWindow) {
    accountWindow.focus();
    return currentMember();
  }
  const ses = store();
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  const win = new BrowserWindow({
    parent,
    modal: true,
    width: 860,
    height: 760,
    show: false,
    title: 'Swann · swann.kr',
    webPreferences: { session: ses, sandbox: true, nodeIntegration: false, contextIsolation: true },
  });
  accountWindow = win;
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const onlyHttps = (event: Electron.Event, url: string) => {
    if (!url.startsWith('https://')) event.preventDefault();
  };
  win.webContents.on('will-navigate', onlyHttps);
  win.webContents.on('will-redirect', onlyHttps);
  return new Promise((resolve, reject) => {
    let failed = false;
    let closing = false;
    win.once('close', () => { closing = true; });
    let verified = false;
    const changed = async (_e: Electron.Event, cookie: Electron.Cookie, _cause: string, removed: boolean) => {
      if (!login || removed || cookie.name !== 'sw_session') return;
      try {
        const member = await currentMember();
        if (member && !win.isDestroyed()) {
          verified = true;
          resolve(member);
          win.close();
        }
      } catch {
        /* Recheck with the server when the window closes. */
      }
    };
    ses.cookies.on('changed', changed);
    win.once('closed', () => {
      accountWindow = null;
      ses.cookies.removeListener('changed', changed);
      if (verified) return;
      if (failed) reject(new Error('Swann login unavailable'));
      else resolve(currentMember());
    });
    win.once('ready-to-show', () => win.show());
    win
      .loadURL(origin + '/engine')
      .then(() => {
        if (login && !win.isDestroyed() && new URL(win.webContents.getURL()).origin === origin)
          void win.webContents
            .executeJavaScript("document.getElementById('swAuthBtn')?.click()")
            .catch(() => {});
      })
      .catch(() => {
        if (!closing && !win.isDestroyed()) {
          failed = true;
          win.destroy();
        }
      });
  });
}
export async function logoutMember() {
  const ses = store();
  accountWindow?.destroy();
  await ses.clearStorageData();
  await ses.clearCache();
  await ses.cookies.flushStore();
}
