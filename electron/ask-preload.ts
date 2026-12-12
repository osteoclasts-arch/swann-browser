import { ipcRenderer } from 'electron';
import type { AskIslandState } from '../shared/types';
// @ts-expect-error esbuild bundles this stylesheet as text for the sandboxed preload.
import css from './askIsland.css';

window.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);
  document.body.innerHTML = `
    <aside class="off">
      <div class="row">
        <div class="orb"></div>
        <button id="status" aria-live="polite"></button>
        <div class="wave"><i></i><i></i><i></i><i></i><i></i></div>
        <button class="round" id="fold">⌄</button>
        <button class="round" id="dismiss" aria-label="닫기">×</button>
      </div>
      <section class="answer" inert>
        <div id="scroll">
          <div id="body"></div>
          <details><summary></summary><ul></ul><p></p></details>
          <button id="connect">API 키 연결하기</button>
        </div>
      </section>
    </aside>`;
  const panel = document.querySelector('aside')!;
  const status = document.getElementById('status')!;
  const fold = document.getElementById('fold')!;
  const answer = document.querySelector('section')!;
  const details = document.querySelector('details')!;
  const action = (type: 'connect' | 'close') => ipcRenderer.send('island:action', type);
  document.getElementById('connect')!.onclick = () => action('connect');
  document.getElementById('dismiss')!.onclick = () => action('close');
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') action('close');
  });
  function expand(open: boolean) {
    panel.classList.toggle('open', open);
    answer.inert = !open;
    fold.ariaLabel = open ? '답변 접기' : '답변 펼치기';
    fold.setAttribute('aria-expanded', String(open));
  }
  fold.onclick = status.onclick = () => {
    if (!fold.hidden) expand(answer.inert);
  };
  new ResizeObserver(() => {
    ipcRenderer.send('island:size', panel.offsetWidth, panel.offsetHeight);
  }).observe(panel);
  ipcRenderer.on('island:limit', (_, height) => panel.style.setProperty('--limit', height + 'px'));
  let done = false;
  ipcRenderer.on('island:render', (_, data: AskIslandState) => {
    const complete = !!(data.body || data.error);
    status.textContent = status.title = data.message;
    fold.hidden = !complete && !data.reasons.length;
    panel.classList.toggle('done', complete);
    document.getElementById('body')!.textContent = data.error || data.body;
    document.getElementById('connect')!.hidden = !data.error.includes('AI 연결');
    details.hidden = !data.reasons.length && !data.premises.length;
    details.querySelector('summary')!.textContent =
      '탐색 근거 보기 (' + data.reasons.length + '개 기준 검토)';
    details.querySelector('ul')!.replaceChildren(
      ...data.reasons.map((text) => {
        const item = document.createElement('li');
        item.textContent = text;
        return item;
      }),
    );
    details.querySelector('p')!.textContent = data.premises.length
      ? '검토한 핵심 조건: ' + data.premises.join(' / ')
      : '';
    if (done !== complete || fold.hidden) {
      expand(complete);
      details.open = false;
      document.getElementById('scroll')!.scrollTop = 0;
    }
    done = complete;
    if (panel.classList.contains('off'))
      requestAnimationFrame(() => requestAnimationFrame(() => panel.classList.remove('off')));
  });
});
