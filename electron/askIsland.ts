import { BrowserWindow, WebContentsView, ipcMain } from 'electron';
import path from 'node:path';
import type { AskIslandState } from '../shared/types';

// A shell DOM overlay would sit behind native tabs, including the second split view.
export function createAskIsland(win: BrowserWindow) {
  let view: WebContentsView | undefined;
  let state: AskIslandState | null = null;
  let ready = false;
  let size = { width: 350, height: 62 };
  const layout = () => {
    if (!state || !view) return;
    const [width, height] = win.getContentSize();
    const w = Math.ceil(size.width) + 36;
    const h = Math.ceil(size.height) + 36;
    view.setBounds({
      x: Math.round((width - w) / 2),
      y: state.bottom ? height - state.offset - h : state.offset,
      width: w,
      height: h,
    });
    if (ready) view.webContents.send('island:limit', Math.floor(height * 0.48));
  };
  const dispose = () => {
    if (!view) return;
    if (!win.isDestroyed()) win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
    view = undefined;
    ready = false;
    size = { width: 350, height: 62 };
    state = null;
  };
  const raise = () => {
    if (view) win.contentView.addChildView(view);
  };
  const update = (event: Electron.IpcMainEvent, next: AskIslandState | null) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
    if (!next) return dispose();
    state = next;
    if (!view) {
      view = new WebContentsView({
        webPreferences: {
          preload: path.join(__dirname, 'ask-preload.cjs'),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      view.setBackgroundColor('#00000000');
      const wc = view.webContents;
      wc.setWindowOpenHandler(() => ({ action: 'deny' }));
      wc.on('will-navigate', (e) => e.preventDefault());
      wc.ipc.on('island:size', (_, width, height) => {
        if (wc !== view?.webContents) return;
        size = { width, height };
        layout();
      });
      wc.ipc.on('island:action', (_, action) => {
        if (wc === view?.webContents) win.webContents.send('ask:action', action);
      });
      wc.once('did-finish-load', () => {
        if (wc !== view?.webContents) return;
        ready = true;
        layout();
        wc.send('island:render', state);
      });
      raise();
      void wc
        .loadURL(
          'data:text/html;charset=utf-8,' +
            encodeURIComponent(
              '<!doctype html><html lang="ko"><meta charset="utf-8"><title>Swann Ask</title><body>',
            ),
        )
        .catch(() => {
          if (view?.webContents === wc) dispose();
        });
    }
    layout();
    if (ready) view.webContents.send('island:render', state);
  };
  ipcMain.on('ask:island', update);
  win.on('resize', layout);
  win.webContents.on('did-start-loading', dispose);
  win.once('closed', () => {
    ipcMain.removeListener('ask:island', update);
    dispose();
  });
  return {
    raise,
    escape() {
      if (!view) return false;
      win.webContents.send('ask:action', 'close');
      return true;
    },
  };
}
