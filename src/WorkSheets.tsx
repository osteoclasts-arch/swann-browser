import React, { useEffect, useState } from 'react';
import type { SheetAction, WorkRow, WorkSheet } from '../shared/types';

const labels: Record<WorkRow['status'], string> = {
  pending: '미시작',
  running: '진행 중',
  found: '본문 일치',
  absent: '본문 0건',
  blocked: '조회 보류',
  review: '확인 필요',
  answered: '응답 도착',
  verified: '직접 확인',
};
function counts(rows: WorkRow[]) {
  return (Object.keys(labels) as WorkRow['status'][])
    .flatMap((k) => {
      const n = rows.filter((row) => row.status === k).length;
      return n ? [labels[k] + ' ' + n] : [];
    })
    .join(' · ');
}
export function WorkSheets({ model, urls,seed,Md }: {Md:React.FC<{text:string}>;seed?:string; model?: string; urls: string[] }) {
  const [items, setItems] = useState<WorkSheet[]>([]);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [instruction, setInstruction] = useState(seed?.slice(0,2000)||'');
  const [targets, setTargets] = useState((seed?.match(/https:\/\/[^\s"'<>\])]+/gi)||[]).join('\n'));
  const [mode,setMode]=useState<WorkSheet['mode']>(seed===undefined?'scan':'project');
  const [roles,setRoles]=useState<Record<string,string>>({});
  const work=mode!=='scan',project=mode==='project';
  const [calls, setCalls] = useState(15);
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState('');
  const [expanded, setExpanded] = useState(seed!==undefined);
  const active = items.some((item) => item.running);
  useEffect(() => { if (active) setExpanded(true); }, [active]);
  useEffect(() => {
    if (busy) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const sheets = await window.emergent.web.sheet({ op: 'list' });
        if (live) {
          setItems(sheets);
          if (sheets.some((s) => s.running)) timer = setTimeout(poll, 1200);
        }
      } catch (e) {
        if (live) setError(String(e));
      }
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, busy]);
  async function send(action: SheetAction) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const sheets = await window.emergent.web.sheet(action);
      setItems(sheets);
      if (action.op === 'prepare') {
        select(sheets[0].id);
        setName('');
        setTargets('');setRoles({});
        setInstruction('');
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const list = targets
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return (
    <details className="work-sheets" open={expanded} onToggle={e=>{if(e.target===e.currentTarget)setExpanded(e.currentTarget.open);}}>
      <summary>
        프로젝트 · 묶음 작업　{items.length || ''}
        {active ? ' · 실행 중' : ''}
      </summary>
      <p>목록과 결과는 이 기기에 암호화해 보관합니다.</p>
      {error && <p role="alert">{error}</p>}
      {items.map((item) => (
        <details
          key={item.id}
          open={item.id === selected}
          onToggle={(e) => {
            if (e.target!==e.currentTarget)return;
            if (e.currentTarget.open) select(item.id);
            else if (selected === item.id) select('');
          }}
        >
          <summary>
            {item.name} · {item.rows.length}건<br />
            {counts(item.rows)}
          </summary>
          <p>
            {item.mode === 'scan'
              ? '공개 본문 찾기'
              : 'ChatGPT · ' + (item.model || '기본 모델') + ' · ' + item.used + '/' + item.calls + '회'}
            <br />
            {!item.report&&item.instruction}
          </p>
          {item.report&&<details><summary>요청 다시 보기</summary><p>{item.instruction}</p></details>}
          <p aria-live="polite">{item.reason}</p>
          {item.running ? (
            <button type="button" disabled={busy} onClick={() => send({ op: 'pause', id: item.id })}>
              중지
            </button>
          ) : (
            <>
              {item.mode !== 'scan' &&
                item.used >= item.calls &&
                (item.mode==='project'?!item.report:item.rows.some((r) => r.status === 'pending')) && (
                  <button type="button" disabled={busy} onClick={() => send({ op: 'extend', id: item.id })}>
                    호출 한도 15회 추가
                  </button>
                )}
              {item.mode !== 'scan' && item.model !== model && (
                <p>작업실에서 이 묶음과 같은 ChatGPT 모델을 선택하세요.</p>
              )}
              {(item.mode==='project'?!item.report:item.rows.some((r) => r.status === 'pending')) && (
                <button
                  type="button"
                  disabled={
                    busy ||
                    active ||
                    (item.mode !== 'scan' && (item.used >= item.calls || item.model !== model))
                  }
                  onClick={() => send({ op: 'start', id: item.id })}
                >
                  {item.mode==='project'?item.draft?'검수 이어서 진행':item.used?'미완료 단계 이어서 진행':'계획 승인 후 실행':'미시작 항목 실행'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setName(item.name);
                  setInstruction(item.instruction);
                  setMode(item.mode);setRoles(Object.fromEntries(item.rows.map(r=>[r.url,r.role||''])));
                  setCalls(Math.min(200, item.calls));
                  setTargets(
                    item.rows
                      .filter((r) => item.mode !== 'work' || r.status === 'pending')
                      .map((r) => r.url)
                      .join('\n'),
                  );
                }}
              >
                새 묶음에 복사
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (window.confirm('이 묶음의 로컬 기록을 지울까요? 개별 세션은 유지됩니다.'))
                    void send({ op: 'remove', id: item.id });
                }}
              >
                기록 삭제
              </button>
            </>
          )}
          {item.mode==='project'&&!item.report&&<p>01　자료별 조사　 /　02　편집　 /　03　검수</p>}
          {item.report&&<section className="project-report">
            <button onClick={()=>send({op:'export',id:item.id,format:'md'})} disabled={busy} type="button">보고서 저장</button>
            <button onClick={()=>send({op:'export',id:item.id,format:'csv'})} disabled={busy} type="button">CSV 저장</button>
            {item.checks&&<details><summary>검수한 조건 {item.checks.length}개</summary>
              {item.checks.map((c,i)=><p key={i}><strong>{c.item}</strong><br/>{c.proof}</p>)}</details>}
            <Md text={item.report.body} />
            <div tabIndex={0}><table><thead><tr>{item.report.table[0].map((c,i)=><th key={i}>{c}</th>)}</tr></thead>
            <tbody>{item.report.table.slice(1).map((line,i)=><tr key={i}>{line.map((c,j)=><td key={j}>{c}</td>)}</tr>)}</tbody></table></div>
          </section>}
          <ol>
            {item.rows.map((row, index) => (
              <li key={row.url}>
                <strong>{row.role&&item.mode==='project'?row.role+' · ':''}{labels[row.status]}</strong>　{row.source||row.url}
                {row.updated&&item.mode==='project'&&<small> {new Date(row.updated).toLocaleString()}{row.excerpt?' · 발췌':''}</small>}
                {row.quotes?.map((q,i)=><blockquote key={i}>{q}</blockquote>)}
                {row.note && <p>{row.note}</p>}
                {!item.running && item.mode!=='project' && ['review', 'answered', 'blocked'].includes(row.status) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => send({ op: 'verify', id: item.id, index })}
                  >
                    직접 확인함
                  </button>
                )}
              </li>
            ))}
          </ol>
        </details>
      ))}
      <input
        aria-label="묶음 이름"
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
        placeholder="새 묶음 이름"
      />
      <select
        aria-label="실행 방식"
        value={mode}
        onChange={(e) => setMode(e.target.value as WorkSheet['mode'])}
      >
        <option value="project">프로젝트 · 역할 분담과 결과 검수</option>
        <option value="scan">공개 본문 찾기 · 모델 사용 없음</option>
        <option value="work">Work · 주소마다 별도 세션</option>
      </select>
      {work ? (
        <p>
          {model === undefined
            ? '먼저 작업실에서 ChatGPT를 선택하세요.'
            : 'ChatGPT · ' + (model || '기본 모델') + (project?' · 공개 문서만 읽습니다. 담당자 두 명이 동시에 조사하고 편집과 검수를 거칩니다.':' · 승인과 질문은 개별 세션에서 확인하세요.')}
          <label>
            {' '}
            전체 모델 호출 상한{' '}
            <input
              type="number"
              min="1"
              max="200"
              value={calls}
              onChange={(e) => setCalls(Number(e.target.value))}
            />
          </label>
        </p>
      ) : (
        <p>로그인 없이 로드된 본문에서 정확한 문구를 찾습니다. 펼치기나 추가 스크롤은 하지 않습니다.</p>
      )}
      <textarea
        rows={2}
        aria-label="할 일"
        placeholder={project?'결론, 비교 기준, 필요한 표와 산출물을 적어 주세요.':work ? '각 페이지에서 할 일' : '찾을 문구'}
        value={instruction}
        maxLength={work ? 2000 : 160}
        onChange={(e) => setInstruction(e.target.value)}
      />
      <textarea
        rows={4}
        aria-label="웹 주소 목록"
        placeholder={project?'한 줄에 공개 HTTPS 주소 하나씩 · 2~8개':'한 줄에 주소 하나씩 · 최대 600개'}
        value={targets}
        onChange={(e) => setTargets(e.target.value)}
      />
      {project&&list.slice(0,8).map((url,i)=><label key={i}>자료 {i+1}　{url}
        <input aria-label={'자료 '+(i+1)+' 담당'} value={roles[url]??'자료 '+(i+1)+' 담당'} maxLength={180} onChange={e=>setRoles({...roles,[url]:e.target.value})}/>
      </label>)}
      {project&&<p>자료별로 담당할 질문을 정하세요. 조사 메모와 원문 일부가 선택한 모델에 전달됩니다. 기본적으로 자료 수에 편집·검수 2회를 더한 만큼 호출합니다. 보완 시 추가 호출됩니다.</p>}
      <button type="button" onClick={() => setTargets([...new Set([...list, ...urls])].join('\n'))}>
        열린 탭 추가
      </button>
      <button
        type="button"
        disabled={
          busy || !name.trim() || !instruction.trim() || !list.length || (work && model === undefined)
        }
        onClick={() =>
          send({
            op: 'prepare',
            input: {
              name,
              mode,roles:project?list.map((url,i)=>roles[url]??'자료 '+(i+1)+' 담당'):undefined,
              instruction,
              urls: list,
              calls,
              model: work ? model : undefined,
            },
          })
        }
      >
        {project?'프로젝트 미리보기':'목록 미리보기'}
      </button>
    </details>
  );
}
