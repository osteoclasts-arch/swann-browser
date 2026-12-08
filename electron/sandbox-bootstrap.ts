import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';

interface InitPayload {
  geneId: string;
  geneName: string;
  bundle: string;
  tabs: unknown[];
  activeTabId: string;
  cssVars: Record<string, string>;
}

const pendingRpc = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let nextCallId = 1;

const busHandlers = new Map<string, Set<(payload: unknown) => void>>();
const capabilityHandlers = new Map<string, (args: unknown) => unknown | Promise<unknown>>();
const commandHandlers = new Map<string, () => unknown | Promise<unknown>>();

function rpc(method: string, args: unknown[] = []): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const callId = nextCallId++;
    pendingRpc.set(callId, { resolve, reject });
    window.parent.postMessage({ __emergent: true, type: 'rpc', callId, method, args }, '*');
  });
}

function applyCssVars(vars: Record<string, string>) {
  const root = document.documentElement;
  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
  }
}

class SandboxErrorBoundary extends React.Component<
  { geneName: string; children?: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    window.parent.postMessage(
      { __emergent: true, type: 'runtimeError', message: error.message },
      '*'
    );
  }

  render() {
    if (this.state.error) {
      return React.createElement(
        'div',
        {
          style: {
            padding: 12,
            borderRadius: 12,
            background: 'rgba(225, 29, 72, 0.12)',
            border: '1px solid rgba(225, 29, 72, 0.35)',
            color: '#9f1239',
            fontSize: 12,
          },
        },
        React.createElement('strong', null, `샌드박스 격리됨: ${this.props.geneName}`),
        React.createElement('div', { style: { marginTop: 4 } }, this.state.error.message)
      );
    }
    return this.props.children;
  }
}

let setTabsGlobal: ((s: { tabs: unknown[]; activeTabId: string }) => void) | null = null;
let mountedRoot: ReactDOM.Root | null = null;
let activeResizeObserver: ResizeObserver | null = null;

function mountGene(init: InitPayload) {
  if (activeResizeObserver) {
    activeResizeObserver.disconnect();
    activeResizeObserver = null;
  }
  applyCssVars(init.cssVars || {});

  let Component: React.ComponentType<{ sdk: unknown }>;
  try {
    const mod: { exports: Record<string, unknown> | React.ComponentType<{ sdk: unknown }> } = {
      exports: {},
    };
    const customRequire = (id: string) => {
      if (id === 'react') return React;
      throw new Error(`샌드박스에서 지원되지 않는 import: "${id}"`);
    };
    const fn = new Function('require', 'module', 'exports', 'React', init.bundle);
    fn(customRequire, mod, mod.exports, React);
    const exported =
      typeof mod.exports === 'function'
        ? mod.exports
        : (mod.exports as { default?: React.ComponentType<{ sdk: unknown }> }).default;
    if (typeof exported !== 'function') {
      throw new Error('Gene은 default React 컴포넌트를 export해야 합니다.');
    }
    Component = exported;
  } catch (err) {
    window.parent.postMessage(
      {
        __emergent: true,
        type: 'runtimeError',
        message: err instanceof Error ? err.message : String(err),
      },
      '*'
    );
    return;
  }

  const Wrapper: React.FC = () => {
    const [tabState, setTabState] = useState({
      tabs: init.tabs || [],
      activeTabId: init.activeTabId || '',
    });

    useEffect(() => {
      setTabsGlobal = setTabState;
      return () => {
        setTabsGlobal = null;
      };
    }, []);

    const sdk = {
      tabs: {
        list: tabState.tabs,
        activeTabId: tabState.activeTabId,
        create: (url?: string) => rpc('tabs.create', [url]),
        activate: (id: string) => rpc('tabs.activate', [id]),
        close: (id: string) => rpc('tabs.close', [id]),
        navigate: (id: string, url: string) => rpc('tabs.navigate', [id, url]),
      },
      web: {
        inspectActive: () => rpc('web.inspectActive'),
        runAgent: (goal: string, maxSteps?: number) => rpc('web.runAgent', [goal, maxSteps]),
      },
      page: {
        getSelection: () => rpc('page.getSelection'),
        querySelectorText: (selector: string) => rpc('page.querySelectorText', [selector]),
        highlightText: (text: string) => rpc('page.highlightText', [text]),
        scrollTo: (y: number) => rpc('page.scrollTo', [y]),
      },
      memory: {
        search: (query: string, domain?: string, limit?: number) =>
          rpc('memory.search', [query, domain, limit]),
        save: (item: Record<string, unknown>) => rpc('memory.save', [item]),
      },
      mcp: {
        listTools: () => rpc('mcp.listTools'),
        callTool: (serverId: string, toolName: string, args: Record<string, unknown>) =>
          rpc('mcp.callTool', [serverId, toolName, args]),
      },
      system: {
        getMetrics: () => rpc('system.getMetrics'),
      },
      ai: {
        classify: (items: unknown[], instruction?: string) =>
          rpc('ai.classify', [items, instruction]),
        complete: (prompt: string) => rpc('ai.complete', [prompt]),
      },
      storage: {
        get: (key: string) => rpc('storage.get', [key]),
        set: (key: string, value: unknown) => rpc('storage.set', [key, value]),
      },
      bus: {
        emit: (event: string, payload?: unknown) => {
          window.parent.postMessage(
            { __emergent: true, type: 'busEmit', event, payload },
            '*'
          );
        },
        on: (event: string, handler: (payload: unknown) => void) => {
          if (!busHandlers.has(event)) busHandlers.set(event, new Set());
          busHandlers.get(event)!.add(handler);
          return () => {
            busHandlers.get(event)?.delete(handler);
          };
        },
        registerCapability: (name: string, handler: (args: unknown) => unknown | Promise<unknown>) => {
          capabilityHandlers.set(name, handler);
          window.parent.postMessage(
            { __emergent: true, type: 'registerCap', capability: name },
            '*'
          );
        },
        invoke: (capability: string, args?: unknown) =>
          rpc('bus.invoke', [capability, args]),
      },
      ui: {
        showToast: (msg: string) => rpc('ui.showToast', [msg]),
        openEvolution: (existingGeneId?: string) =>
          rpc('ui.openEvolution', [existingGeneId || init.geneId]),
        setRailWidth: (width: number | null) => {
          window.parent.postMessage(
            { __emergent: true, type: 'railResize', width },
            '*'
          );
          return rpc('ui.setRailWidth', [width]);
        },
        setRailCollapsed: (collapsed: boolean, collapsedWidth = 0) => {
          const width = collapsed ? collapsedWidth : null;
          window.parent.postMessage(
            { __emergent: true, type: 'railResize', collapsed, width },
            '*'
          );
          return rpc('ui.setRailWidth', [width]);
        },
        registerCommand: (id: string, label: string, handler: () => unknown | Promise<unknown>) => {
          const fullId = `${init.geneId}:${id}`;
          commandHandlers.set(fullId, handler);
          window.parent.postMessage(
            { __emergent: true, type: 'registerCmd', id: fullId, label },
            '*'
          );
          return () => {
            commandHandlers.delete(fullId);
            window.parent.postMessage(
              { __emergent: true, type: 'unregisterCmd', id: fullId },
              '*'
            );
          };
        },
      },
    };

    return React.createElement(
      SandboxErrorBoundary,
      { geneName: init.geneName },
      React.createElement(Component, { sdk })
    );
  };

  const container = document.getElementById('root')!;
  if (!mountedRoot) {
    mountedRoot = ReactDOM.createRoot(container);
  }
  mountedRoot.render(React.createElement(Wrapper));

  // Auto-report content height (and explicit narrow width on html/body) to parent
  let lastReportedWidth: string | null = null;
  const ro = new ResizeObserver(() => {
    const h = container.scrollHeight || container.getBoundingClientRect().height;
    window.parent.postMessage({ __emergent: true, type: 'resize', height: Math.ceil(h) }, '*');
    const explicitW = document.documentElement.style.width || document.body.style.width;
    if (explicitW !== lastReportedWidth) {
      lastReportedWidth = explicitW;
      const px = explicitW.endsWith('px') ? parseFloat(explicitW) : NaN;
      if (!Number.isNaN(px) && px >= 0 && px < 200) {
        window.parent.postMessage({ __emergent: true, type: 'railResize', collapsed: true, width: px }, '*');
      } else if (explicitW === '' || (!Number.isNaN(px) && px >= 200)) {
        window.parent.postMessage({ __emergent: true, type: 'railResize', collapsed: false, width: null }, '*');
      }
    }
  });
  activeResizeObserver = ro;
  ro.observe(container);
  ro.observe(document.documentElement);
}

window.addEventListener('message', async (ev) => {
  if (ev.source !== window.parent) return;
  const msg = ev.data;
  if (!msg || !msg.__emergent) return;

  if (msg.type === 'init') {
    mountGene(msg as InitPayload);
  } else if (msg.type === 'tabs') {
    setTabsGlobal?.({ tabs: msg.tabs, activeTabId: msg.activeTabId });
  } else if (msg.type === 'cssVars') {
    applyCssVars(msg.cssVars || {});
  } else if (msg.type === 'rpcResult') {
    const p = pendingRpc.get(msg.callId);
    if (p) {
      pendingRpc.delete(msg.callId);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error || 'RPC rejected'));
    }
  } else if (msg.type === 'busEvent') {
    const set = busHandlers.get(msg.event);
    set?.forEach((fn) => {
      try {
        fn(msg.payload);
      } catch (e) {
        console.error('[SandboxBus]', e);
      }
    });
  } else if (msg.type === 'invokeCap') {
    const fn = capabilityHandlers.get(msg.capability);
    if (!fn) {
      window.parent.postMessage(
        { __emergent: true, type: 'capResult', callId: msg.callId, ok: false, error: `Capability not found: ${msg.capability}` },
        '*'
      );
      return;
    }
    try {
      const result = await fn(msg.args);
      window.parent.postMessage(
        { __emergent: true, type: 'capResult', callId: msg.callId, ok: true, result },
        '*'
      );
    } catch (err) {
      window.parent.postMessage(
        {
          __emergent: true,
          type: 'capResult',
          callId: msg.callId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
        '*'
      );
    }
  } else if (msg.type === 'invokeCmd') {
    const fn = commandHandlers.get(msg.id);
    if (!fn) {
      window.parent.postMessage(
        { __emergent: true, type: 'cmdResult', callId: msg.callId, ok: false, error: `Command not found: ${msg.id}` },
        '*'
      );
      return;
    }
    try {
      const result = await fn();
      window.parent.postMessage(
        { __emergent: true, type: 'cmdResult', callId: msg.callId, ok: true, result },
        '*'
      );
    } catch (err) {
      window.parent.postMessage(
        {
          __emergent: true,
          type: 'cmdResult',
          callId: msg.callId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
        '*'
      );
    }
  }
});

// Signal parent host that sandbox runtime is ready to receive Gene bundle
window.parent.postMessage({ __emergent: true, type: 'ready' }, '*');
