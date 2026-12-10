import { ipcRenderer, webFrame } from 'electron';

function applyBrowserCompatShim() {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  const ua = navigator.userAgent || '';
  const isFirefoxCompat = ua.includes('Firefox/');
  const match = ua.match(/Chrome\/(\d+)\.(\d+\.\d+\.\d+)/);
  const major = match ? match[1] : '156';
  const fullVer = match ? `${match[1]}.${match[2]}` : '156.0.8078.129';
  const plat = navigator.platform.toLowerCase();
  const chPlatform = plat.includes('win') ? 'Windows' : plat.includes('linux') ? 'Linux' : 'macOS';

  const script = `(function() {
    if (window.__swannCompatApplied) return;
    window.__swannCompatApplied = true;
    var isFf = ${JSON.stringify(isFirefoxCompat)};
    var major = ${JSON.stringify(major)};
    var fullVer = ${JSON.stringify(fullVer)};
    var chPlatform = ${JSON.stringify(chPlatform)};

    if (isFf) {
      try { Object.defineProperty(Navigator.prototype, 'userAgentData', { configurable: true, get: function() { return undefined; } }); } catch (_) {}
      try { Object.defineProperty(window, 'chrome', { configurable: true, get: function() { return undefined; } }); } catch (_) {}
      try { Object.defineProperty(Navigator.prototype, 'vendor', { configurable: true, get: function() { return ''; } }); } catch (_) {}
    } else {
      var brands = [
        { brand: 'Chromium', version: major },
        { brand: 'Not:A-Brand', version: '8' },
        { brand: 'Google Chrome', version: major },
      ];
      var fullVersionList = [
        { brand: 'Chromium', version: fullVer },
        { brand: 'Not:A-Brand', version: '8.0.0.0' },
        { brand: 'Google Chrome', version: fullVer },
      ];
      try {
        var origUAD = navigator.userAgentData;
        var fakeUAD = {
          get brands() { return brands.map(function(b) { return { brand: b.brand, version: b.version }; }); },
          get mobile() { return false; },
          get platform() { return chPlatform; },
          toJSON: function() { return { brands: this.brands, mobile: false, platform: chPlatform }; },
          getHighEntropyValues: async function(hints) {
            var base = origUAD && origUAD.getHighEntropyValues ? await origUAD.getHighEntropyValues(hints) : {};
            var out = Object.assign({}, base, {
              brands: brands.map(function(b) { return { brand: b.brand, version: b.version }; }),
              mobile: false,
              platform: chPlatform,
            });
            if (Array.isArray(hints)) {
              if (hints.indexOf('fullVersionList') !== -1) {
                out.fullVersionList = fullVersionList.map(function(b) { return { brand: b.brand, version: b.version }; });
              }
              if (hints.indexOf('uaFullVersion') !== -1) {
                out.uaFullVersion = fullVer;
              }
            }
            return out;
          },
        };
        if (window.NavigatorUAData) Object.setPrototypeOf(fakeUAD, window.NavigatorUAData.prototype);
        Object.defineProperty(Navigator.prototype, 'userAgentData', {
          configurable: true,
          enumerable: true,
          get: function() { return fakeUAD; },
        });
      } catch (_) {}
      try {
        var c = window.chrome || (window.chrome = {});
        if (!c.loadTimes) {
          c.loadTimes = function loadTimes() {
            var t = performance.timeOrigin / 1000;
            return {
              commitLoadTime: t,
              connectionInfo: 'h2',
              finishDocumentLoadTime: t,
              finishLoadTime: t,
              firstPaintAfterLoadTime: 0,
              firstPaintTime: t,
              navigationType: 'Other',
              npnNegotiatedProtocol: 'h2',
              requestTime: t,
              startLoadTime: t,
              wasAlternateProtocolAvailable: false,
              wasFetchedViaSpdy: true,
              wasNpnNegotiated: true,
            };
          };
        }
        if (!c.csi) {
          c.csi = function csi() {
            return { onloadT: Date.now(), pageT: Math.round(performance.now()), startE: Math.round(performance.timeOrigin), tran: 15 };
          };
        }
        if (!c.app) {
          c.app = {
            isInstalled: false,
            InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
            RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
            getDetails: function() { return null; },
            getIsInstalled: function() { return false; },
            runningState: function() { return 'cannot_run'; },
          };
        }
      } catch (_) {}
    }

    // Prevent WebAuthn / FedCM silent modal hangs in Electron WebContentsView without stripping window.PublicKeyCredential
    try {
      var PKC = window.PublicKeyCredential;
      if (PKC) {
        PKC.isUserVerifyingPlatformAuthenticatorAvailable = function() { return Promise.resolve(false); };
        PKC.isConditionalMediationAvailable = function() { return Promise.resolve(false); };
        if (typeof PKC.getClientCapabilities === 'function') {
          var origCaps = PKC.getClientCapabilities.bind(PKC);
          PKC.getClientCapabilities = async function() {
            try {
              var caps = await origCaps();
              return Object.assign({}, caps, {
                conditionalCreate: false,
                conditionalGet: false,
                immediateGet: false,
                passkeyPlatformAuthenticator: false,
                userVerifyingPlatformAuthenticator: false,
              });
            } catch (_) {
              return { conditionalGet: false, immediateGet: false, userVerifyingPlatformAuthenticator: false };
            }
          };
        }
      }
      if (window.CredentialsContainer && window.CredentialsContainer.prototype && typeof window.CredentialsContainer.prototype.get === 'function') {
        var origGet = window.CredentialsContainer.prototype.get;
        window.CredentialsContainer.prototype.get = function(options) {
          if (options && (options.identity || options.digital || options.publicKey)) {
            return Promise.reject(
              new DOMException(
                'WebAuthn/FedCM modal is unavailable in this web view.',
                options.publicKey ? 'NotAllowedError' : 'NotSupportedError'
              )
            );
          }
          return origGet.call(this, options);
        };
      }
    } catch (_) {}
  })();`;

  webFrame.executeJavaScript(script).catch(() => {});
}

applyBrowserCompatShim();

type SwipeDirection = 'back' | 'forward';

const SWIPE_THRESHOLD_PX = 90;
const AXIS_LOCK_PX = 10;
const GESTURE_IDLE_MS = 140;
const SWIPE_COOLDOWN_MS = 480;
const isMac = navigator.platform.toLowerCase().includes('mac');

function isEditableTarget(target: EventTarget | null): boolean {
  let cur: Node | null = target instanceof Node ? target : null;
  while (cur) {
    if (cur instanceof HTMLElement) {
      const tag = cur.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || cur.isContentEditable) {
        return true;
      }
    }
    const root = cur.getRootNode?.();
    cur = cur.parentNode || (root instanceof ShadowRoot ? root.host : null);
  }
  return false;
}

function isHorizontalScrollBlocked(target: EventTarget | null, deltaX: number): boolean {
  const vv = window.visualViewport;
  if (vv && vv.scale > 1.02) {
    if (deltaX < 0 && vv.offsetLeft > 1) return true;
    if (deltaX > 0 && vv.offsetLeft + vv.width < window.innerWidth - 1) return true;
  }

  let cur: Element | null =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;

  const scrollingEl = document.scrollingElement;
  while (cur) {
    const style = window.getComputedStyle(cur);
    const obx = style.overscrollBehaviorX;
    if (
      (obx === 'contain' || obx === 'none') &&
      (cur === document.documentElement ||
        cur === document.body ||
        cur === scrollingEl ||
        cur.scrollWidth > cur.clientWidth + 1)
    ) {
      return true;
    }

    const ox = style.overflowX;
    const canOverflow = ox === 'auto' || ox === 'scroll' || ox === 'overlay' || cur === scrollingEl;
    if (canOverflow && cur.scrollWidth > cur.clientWidth + 1) {
      if (deltaX < 0 && cur.scrollLeft > 1) return true;
      if (deltaX > 0 && cur.scrollLeft + cur.clientWidth < cur.scrollWidth - 1) return true;
    }

    if (cur.parentElement) {
      cur = cur.parentElement;
    } else {
      const root = cur.getRootNode?.();
      cur = root instanceof ShadowRoot ? root.host : null;
    }
  }
  return false;
}

// Top-frame Liquid Glass swipe indicator (Shadow DOM so page CSS/JS cannot interfere)
let pillEl: HTMLDivElement | null = null;
let arrowEl: SVGPathElement | null = null;
let hideOverlayTimer: ReturnType<typeof setTimeout> | null = null;

function ensureOverlay(): { pill: HTMLDivElement; arrow: SVGPathElement } | null {
  if (window !== window.top || !document.documentElement) return null;
  if (pillEl && arrowEl && pillEl.isConnected) {
    return { pill: pillEl, arrow: arrowEl };
  }

  const host = document.createElement('div');
  host.setAttribute('data-swann-swipe-host', '');
  host.style.cssText =
    'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';

  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    .pill {
      position: fixed;
      top: 50%;
      width: 44px;
      height: 44px;
      border-radius: 9999px;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 0;
      pointer-events: none;
      backdrop-filter: blur(18px) saturate(180%);
      -webkit-backdrop-filter: blur(18px) saturate(180%);
      background: rgba(255, 255, 255, 0.84);
      border: 1px solid rgba(15, 23, 42, 0.12);
      color: #0f172a;
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(15, 23, 42, 0.08);
      transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
      will-change: transform, opacity;
    }
    @media (prefers-color-scheme: dark) {
      .pill {
        background: rgba(32, 34, 40, 0.86);
        border-color: rgba(255, 255, 255, 0.16);
        color: #f8fafc;
        box-shadow: 0 12px 30px rgba(0, 0, 0, 0.42);
      }
    }
    .pill.ready {
      background: rgba(10, 132, 255, 0.94);
      border-color: rgba(255, 255, 255, 0.35);
      color: #ffffff;
    }
    .pill.animating {
      transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease, background-color 120ms ease;
    }
    svg { width: 20px; height: 20px; stroke: currentColor; fill: none; stroke-width: 2.25; stroke-linecap: round; stroke-linejoin: round; }
  `;

  const pill = document.createElement('div');
  pill.className = 'pill';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.appendChild(arrow);
  pill.appendChild(svg);
  shadow.append(style, pill);
  document.documentElement.appendChild(host);

  pillEl = pill;
  arrowEl = arrow;
  return { pill, arrow };
}

function renderOverlayUpdate(direction: SwipeDirection, progress: number) {
  const ui = ensureOverlay();
  if (!ui) return;
  if (hideOverlayTimer) {
    clearTimeout(hideOverlayTimer);
    hideOverlayTimer = null;
  }
  const { pill, arrow } = ui;
  const clamped = Math.max(0, Math.min(1.25, progress));
  const ready = clamped >= 1;
  pill.classList.remove('animating');
  pill.classList.toggle('ready', ready);

  if (direction === 'back') {
    pill.style.left = '0px';
    pill.style.right = 'auto';
    arrow.setAttribute('d', 'M15 18l-6-6 6-6');
    const tx = -48 + Math.min(1, clamped) * 68;
    const scale = ready ? 1.08 : 0.88 + Math.min(1, clamped) * 0.12;
    pill.style.transform = `translate3d(${tx.toFixed(1)}px, -50%, 0) scale(${scale.toFixed(3)})`;
  } else {
    pill.style.right = '0px';
    pill.style.left = 'auto';
    arrow.setAttribute('d', 'M9 18l6-6-6-6');
    const tx = 48 - Math.min(1, clamped) * 68;
    const scale = ready ? 1.08 : 0.88 + Math.min(1, clamped) * 0.12;
    pill.style.transform = `translate3d(${tx.toFixed(1)}px, -50%, 0) scale(${scale.toFixed(3)})`;
  }
  pill.style.opacity = String(Math.min(1, clamped * 1.4));
}

function renderOverlayEnd(direction: SwipeDirection, committed: boolean) {
  if (!pillEl || !pillEl.isConnected) return;
  const pill = pillEl;
  pill.classList.add('animating');
  if (committed) {
    pill.classList.add('ready');
    const tx = direction === 'back' ? 24 : -24;
    pill.style.transform = `translate3d(${tx}px, -50%, 0) scale(1.18)`;
    pill.style.opacity = '0';
  } else {
    const tx = direction === 'back' ? -52 : 52;
    pill.style.transform = `translate3d(${tx}px, -50%, 0) scale(0.85)`;
    pill.style.opacity = '0';
  }
  if (hideOverlayTimer) clearTimeout(hideOverlayTimer);
  hideOverlayTimer = setTimeout(() => {
    if (pillEl) pillEl.classList.remove('ready', 'animating');
  }, 200);
}

if (window === window.top) {
  ipcRenderer.on(
    'web:swipeOverlay',
    (_e, payload: { phase: 'update' | 'end'; direction: SwipeDirection; progress?: number; committed?: boolean }) => {
      if (payload.phase === 'update') {
        renderOverlayUpdate(payload.direction, payload.progress ?? 0);
      } else {
        renderOverlayEnd(payload.direction, Boolean(payload.committed));
      }
    }
  );
}

// 2-finger trackpad horizontal swipe gesture tracker
let accX = 0;
let accY = 0;
let axis: 'none' | 'x' | 'y' | 'blocked' = 'none';
let canNav = { canGoBack: false, canGoForward: false };
let waitingForPause = false;
let cooldownUntil = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function syncCanNav() {
  void ipcRenderer
    .invoke('web:canNavigate')
    .then((res: { canGoBack?: boolean; canGoForward?: boolean } | null) => {
      if (res) {
        canNav = {
          canGoBack: Boolean(res.canGoBack),
          canGoForward: Boolean(res.canGoForward),
        };
      }
    })
    .catch(() => {});
}

syncCanNav();
ipcRenderer.on('web:navState', (_e, state: { canGoBack?: boolean; canGoForward?: boolean } | null) => {
  if (state) {
    canNav = {
      canGoBack: Boolean(state.canGoBack),
      canGoForward: Boolean(state.canGoForward),
    };
  }
});

function notifyOverlay(payload: { phase: 'update' | 'end'; direction: SwipeDirection; progress?: number; committed?: boolean }) {
  if (window === window.top) {
    if (payload.phase === 'update') renderOverlayUpdate(payload.direction, payload.progress ?? 0);
    else renderOverlayEnd(payload.direction, Boolean(payload.committed));
  } else {
    ipcRenderer.send('web:swipeOverlay', payload);
  }
}

function finishGesture() {
  if (axis === 'x') {
    const direction: SwipeDirection = accX < 0 ? 'back' : 'forward';
    const allowed = direction === 'back' ? canNav.canGoBack : canNav.canGoForward;
    const committed = allowed && Math.abs(accX) >= SWIPE_THRESHOLD_PX;
    if (committed) {
      cooldownUntil = Date.now() + SWIPE_COOLDOWN_MS;
      waitingForPause = true;
      ipcRenderer.send('web:navAction', direction, 'swipe');
    }
    if (allowed) {
      notifyOverlay({ phase: 'end', direction, committed });
    }
  }
  accX = 0;
  accY = 0;
  axis = 'none';
}

ipcRenderer.on('web:gestureEnd', () => {
  if (axis === 'x') {
    finishGesture();
  }
});

window.addEventListener(
  'wheel',
  (e: WheelEvent) => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      waitingForPause = false;
      finishGesture();
    }, GESTURE_IDLE_MS);

    if (waitingForPause || Date.now() < cooldownUntil) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.deltaMode !== 0) return;

    if (e.defaultPrevented) {
      if (axis === 'x') {
        const direction: SwipeDirection = accX < 0 ? 'back' : 'forward';
        notifyOverlay({ phase: 'end', direction, committed: false });
      }
      axis = 'blocked';
      return;
    }

    if (axis === 'y' || axis === 'blocked') return;

    accX += e.deltaX;
    accY += e.deltaY;

    if (axis === 'none') {
      if (Math.hypot(accX, accY) < AXIS_LOCK_PX) return;
      if (Math.abs(accY) >= Math.abs(accX) * 0.85) {
        axis = 'y';
        return;
      }
      if (isHorizontalScrollBlocked(e.target, accX)) {
        axis = 'blocked';
        return;
      }
      axis = 'x';
      syncCanNav();
    }

    if (axis === 'x') {
      const direction: SwipeDirection = accX < 0 ? 'back' : 'forward';
      const allowed = direction === 'back' ? canNav.canGoBack : canNav.canGoForward;
      if (allowed) {
        notifyOverlay({
          phase: 'update',
          direction,
          progress: Math.abs(accX) / SWIPE_THRESHOLD_PX,
        });
      }
    }
  },
  { passive: true, capture: false }
);

// Mouse side hardware buttons (Button 3 = Back, Button 4 = Forward)
window.addEventListener(
  'mouseup',
  (e: MouseEvent) => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      e.stopPropagation();
      ipcRenderer.send('web:navAction', e.button === 3 ? 'back' : 'forward', 'button');
    }
  },
  true
);

// Standard keyboard navigation (Cmd+Left/Right on macOS, Alt+Left/Right elsewhere) & Esc to stop loading
window.addEventListener(
  'keydown',
  (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      ipcRenderer.send('web:stopIfLoading');
      return;
    }
    if (isEditableTarget(e.target)) return;
    const isBackForwardCombo = isMac
      ? e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
      : e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    if (!isBackForwardCombo) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      ipcRenderer.send('web:navAction', 'back', 'key');
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      ipcRenderer.send('web:navAction', 'forward', 'key');
    }
  },
  false
);
