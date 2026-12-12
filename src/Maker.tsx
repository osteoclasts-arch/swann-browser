import React, { useEffect, useRef, useState } from 'react';
import { checkDraft, MAX_HTML, previewDocument, type Draft, type Project, type SourceTab } from '../shared/maker';
import type { LLMConfig } from '../shared/types';
import { readingList, timer, website } from './makerTemplates';
import './maker.css';

const same = (a: Draft, b?: Draft) => a.html === b?.html && a.name === b.name;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method .*?Error: /, '');

function staticView(html: string) {
  // Parse inertly. Links and meta refresh must not navigate the preview to a real site.
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('meta,base,link,iframe,frame,object,embed,script,template').forEach(node => node.remove());
  template.content.querySelectorAll('[href],[action],[target],a,area').forEach(node => {
    for (const attr of ['href', 'xlink:href', 'action', 'target']) node.removeAttribute(attr);
  });
  return previewDocument(template.innerHTML);
}

export function Maker({ codexModel, config, openSettings, request, onRequest }: {
  codexModel?: string; config: LLMConfig; openSettings: () => void; request: string; onRequest: (value: string) => void;
}) {
  const api = window.emergent.maker;
  const [library, setLibrary] = useState<Project[]>([]);
  const [project, setProject] = useState<Project>();
  const [draft, setDraft] = useState<Draft>(website);
  const [preview, setPreview] = useState<Draft>(website);
  const [panel, setPanel] = useState<'start' | 'code' | 'ai' | 'tabs'>('start');
  const [sources, setSources] = useState<SourceTab[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [prompt, setPrompt] = useState('');
  const [includeCode, setIncludeCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [compact, setCompact] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const previewHtml = React.useMemo(() => staticView(preview.html), [preview.html]);
  const stale = !same(draft, preview);
  const saved = same(draft, project);
  const [dirty, setDirty] = useState(false);
  const [beforeAI, setBeforeAI] = useState<Draft>();
  const [ready, setReady] = useState(false);
  const [previewId, setPreviewId] = useState(0);

  useEffect(() => {
    api.list().then(setLibrary).catch(e => setError(errorText(e)));
  }, [api]);

  useEffect(() => {
    if (request && !busy) {
      setPanel('ai');
      setPrompt(request);
      setIncludeCode(false);
      onRequest('');
    }
  }, [request, busy, onRequest]);

  async function perform(action: () => Promise<void>) {
    setError(''); setNotice(''); setBusy(true);
    try { await action(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  function show(next: Draft) {
    const clean = checkDraft(next);
    setPreview(clean); setDraft(clean);
    setReady(false);
    setPreviewId(n => n + 1);
    setError(''); setNotice('');
  }
  function choose(item: Draft, savedItem?: Project) {
    if (dirty && !saved && !window.confirm('저장하지 않은 변경을 버리고 다른 작업을 열까요?')) return;
    show(item); setProject(savedItem); setDirty(!savedItem && item !== website && item !== timer); setPrompt(''); setIncludeCode(false); setBeforeAI(undefined);
    setPanel('code');
  }
  function edit(value: Partial<Draft>) {
    setDraft({ ...draft, ...value }); setDirty(true); setNotice(''); setError('');
  }
  function save(copy = false) {
    void perform(async () => {
      const next = await api.save(preview, copy ? null : project?.id ?? null, copy ? 0 : project?.revision ?? 0);
      setLibrary(prev => [next, ...prev.filter(x => x.id !== next.id)]);
      setProject(next); setDraft({ name: next.name, html: next.html }); setPreview({ name: next.name, html: next.html }); setDirty(false); setNotice('이 기기에 저장했어요. 내 앱에서 다시 열 수 있습니다.');
    });
  }
  const canUse = !stale && !!draft.name.trim() && ready && !busy;
  const button = (id: typeof panel, label: string) => (
    <button type="button" aria-pressed={panel === id} onClick={() => {
      setPanel(id); setError(''); setNotice('');
      if (id === 'tabs') void perform(async () => { setPicked([]); setSources(await api.sources()); });
    }}>{label}</button>
  );
  return <section className="maker" aria-label="Swann 만들기">
    <header>
      <strong>Swann <i>만들기</i></strong>
      <input aria-label="작품 이름" value={draft.name} disabled={busy} maxLength={80} onChange={e => { edit({ name: e.target.value }); setPreview({ ...preview, name: e.target.value }); }} />
      <span>{stale ? '미리보기 필요' : saved ? '저장됨 · v' + project!.revision : '초안'}</span>
      <button disabled={!canUse} onClick={() => void perform(async () => {
        if (await api.export(preview)) setNotice('HTML을 내보냈어요. 인터넷에는 공개되지 않았습니다.');
      })}>HTML 내보내기</button>
      <button className="primary" disabled={!canUse || saved} onClick={() => save()}>이대로 저장</button>
    </header>
    <fieldset disabled={busy} className="maker-side">
      <nav>{button('start', '내 앱')}{button('tabs', '탭으로')}{button('code', '코드')}{button('ai', 'AI 편집')}</nav>
      {panel === 'start' && <>
        <h2>무엇을 만들까요?</h2>
        <p>예시를 고르고 코드를 직접 바꾸거나 AI에 수정을 요청하세요.</p>
        <button className="sample" onClick={() => choose(website)}>모임 소개 <span>웹사이트</span></button>
        <button className="sample" onClick={() => choose(timer)}>집중 타이머 <span>앱</span></button>
        <button className="sample" onClick={() => fileInput.current?.click()}>HTML 파일 열기 <span>가져오기</span></button>
        <input hidden type="file" ref={fileInput} accept=".html,.htm,text/html" onChange={e => {
          const file = e.target.files?.[0]; e.target.value = '';
          if (file) void perform(async () => {
            if (file.size > 4 * MAX_HTML) throw new Error('파일이 너무 큽니다.');
            choose(checkDraft({ name: file.name.replace(/\.html?$/i, '').slice(0,80), html: await file.text() }));
          });
        }}/>
        <h3>이 기기에 저장한 앱 · {library.length}</h3>
        {library.length === 0 && <p>저장한 작품은 여기에 남습니다. 탭을 닫기 전에 초안을 저장하세요.</p>}
        {library.map(item => <button key={item.id} className="sample" onClick={() => choose(item, item)}>{item.name} <span>v{item.revision}</span></button>)}
      </>}
      {panel === 'code' && <>
        <h2>코드 편집</h2>
        <p>한 파일에 HTML, CSS, JavaScript를 담으세요. 원본 파일은 수정하지 않습니다.</p>
        <textarea className="maker-code" aria-label="HTML 소스" spellCheck={false} value={draft.html} onChange={e => edit({ html: e.target.value })} />
        <div className="maker-actions">
          <button disabled={!stale} onClick={() => { setDraft(preview); setError(''); }}>편집 취소</button>
          <button className="primary" onClick={() => void perform(async () => show(draft))}>미리보기 갱신</button>
        </div>
      </>}
      {panel === 'tabs' && <>
        <h2>읽기 목록 만들기</h2>
        <p>선택한 탭의 제목과 주소를 HTML에 넣습니다. 검색 매개변수와 비공개·제한된 탭은 제외합니다. AI에 자동으로 보내지 않습니다.</p>
        {!sources.length && <p>다른 탭에서 웹페이지를 연 뒤 ‘탭으로’를 다시 눌러 주세요.</p>}
        {sources.map(t => <label key={t.id} className="maker-source">
          <input type="checkbox" checked={picked.includes(t.id)} onChange={e => setPicked(e.target.checked ? [...picked, t.id] : picked.filter(id => id !== t.id))} />
          <span>{t.title}<small>{t.url}</small></span>
        </label>)}
        <button className="primary" disabled={!picked.length} onClick={() => choose(readingList(sources.filter(t => picked.includes(t.id))))}>선택한 {picked.length}개로 새 초안 만들기</button>
      </>}
      {panel === 'ai' && <>
        <h2>AI와 만들기</h2>
        <p>새로 만들거나 현재 코드를 함께 보내서 수정할 수 있습니다.</p>
        <textarea value={prompt} maxLength={4000} onChange={e => setPrompt(e.target.value)} placeholder="예) 수업용 타이머를 만들어 줘. 숫자를 크게 하고 시작과 초기화만 남겨 줘." aria-label="AI 요청" />
        <label className="maker-source"><input type="checkbox" checked={includeCode} onChange={e => setIncludeCode(e.target.checked)} />현재 코드 전체 포함</label>
        {codexModel===undefined && (config.provider === 'demo' || !config.hasApiKey) ? <button onClick={openSettings}>모델 연결 설정 열기</button> : <>
          <p>{codexModel===undefined?config.provider:("작업실 ChatGPT · "+(codexModel||"기본 모델"))}에 {includeCode ? '요청과 코드 전체(탭 정보 포함 가능)를' : '요청만'} 보냅니다. 비밀 키와 개인정보를 확인하세요.</p>
          <button className="primary" disabled={!prompt.trim()} onClick={() => void perform(async () => {
            const html = await api.generate(prompt.trim(), includeCode ? draft.html : '', config.provider, codexModel);
            show({ name: draft.name.trim() || '새 앱', html });
            setBeforeAI(draft); setDirty(true); setIncludeCode(false); setNotice('생성한 초안입니다. 실행 결과를 확인한 뒤 저장하세요.');
          })}>{busy ? '만드는 중…' : includeCode ? '수정안 만들기' : '새 코드 생성'}</button>
        </>}
        {beforeAI && <button onClick={() => { setDraft(beforeAI); setBeforeAI(undefined); setPanel('code'); setDirty(true); }}>생성 전 코드로 돌아가기</button>}
      </>}
      {project && <div className="maker-versions">
        <h3>버전 관리</h3>
        {project.previous && <button onClick={() => {
          if (dirty && !saved && !window.confirm('수정 중인 초안 대신 이전 버전을 볼까요?')) return;
          show(project.previous!); setDirty(true); setPanel('code');
        }}>이전 버전 미리보기 · v{project.revision-1}</button>}
        <button disabled={!canUse} onClick={() => save(true)}>복사본 저장</button>
      </div>}
    </fieldset>
    <div className="maker-preview">
      <div className="maker-actions">
        <b>{stale ? '이전 화면' : '디자인 미리보기'}</b>
        <button aria-pressed={compact} onClick={() => setCompact(!compact)}>{compact ? '넓게 보기' : '모바일 폭'}</button>
        <button className="primary" disabled={!canUse} onClick={() => void perform(async () => {
          await api.test(preview); setNotice('별도 테스트 창에서 동작을 확인하세요. 입력값은 창을 닫으면 사라집니다.');
        })}>실행 테스트</button>
      </div>
      <div className="maker-canvas">
        <iframe title="디자인 미리보기" sandbox="" referrerPolicy="no-referrer" srcDoc={previewHtml}
          key={previewId} onLoad={() => setReady(true)} style={{ maxWidth: compact ? 390 : undefined }} />
      </div>
      <p role={error ? 'alert' : 'status'} className={error ? 'maker-error' : ''}>{error || notice || (stale ? '코드 탭에서 미리보기를 갱신한 뒤 저장하세요.' : '스크립트는 별도 테스트 창에서 실행합니다. 외부 리소스와 네트워크는 지원하지 않습니다.')}</p>
    </div>
  </section>;
}
