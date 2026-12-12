import React, { useEffect, useState, useRef } from 'react';
import type { CodexStatus } from '../shared/types';

export function CodexWork({
  enabled,
  select,
  busy,
  onReady,
}: {
  enabled: boolean;
  select: (v: boolean) => void;
  busy: boolean;
  onReady: (ready: boolean) => void;
}) {
  const [status, setStatus] = useState<CodexStatus>();
  const [loading, setLoading] = useState(false);
  const [details, setDetails] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    onReady(enabled && status?.state === 'in' && !status.error && !loading);
    return () => onReady(false);
  }, [enabled, status, loading, onReady]);
  async function update(action: Parameters<typeof window.emergent.codex.account>[0]) {
    const seq = ++generation.current;
    setLoading(true);
    try {
      const next = await window.emergent.codex.account(action);
      if (seq === generation.current) setStatus(next);
    } catch {
      if (seq === generation.current)
        setStatus({ state: 'out', windows: [], error: '연결을 확인하지 못했습니다.' });
    } finally {
      if (seq === generation.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (enabled && !busy) void update('status');
    return () => {
      generation.current++;
      setLoading(false);
    };
  }, [enabled, busy]);
  useEffect(() => {
    if (!enabled || status?.state !== 'waiting' || loading) return;
    const timer = setTimeout(() => void update('status'), 1600);
    return () => clearTimeout(timer);
  }, [enabled, status, loading]);
  return (
    <section className="work-account" aria-label="Work 모델">
      <div>
        <span>Work 모델</span>
        <button
          disabled={busy || loading || status?.state === 'waiting'}
          aria-pressed={!enabled}
          onClick={() => select(false)}
        >
          기본 설정
        </button>
        <button disabled={busy || loading} aria-pressed={enabled} onClick={() => select(true)}>
          ChatGPT
        </button>
      </div>
      {enabled && (
        <>
          <div aria-live="polite">
            <strong>Codex{status?.plan ? ' · ' + status.plan : ''}</strong>
            {status?.state === 'in' ? (
              <>
                <button onClick={() => setDetails(!details)} aria-expanded={details}>
                  한도와 계정
                </button>
                <button disabled={busy || loading} onClick={() => void update('status')}>
                  새로고침
                </button>
              </>
            ) : status?.state === 'waiting' ? (
              <>
                <span>브라우저 로그인 대기 중</span>
                <button disabled={loading} onClick={() => void update('cancel')}>
                  취소
                </button>
              </>
            ) : (
              <button disabled={busy || loading} onClick={() => void update('login')}>
                {loading ? '연결 확인 중' : 'ChatGPT 로그인'}
              </button>
            )}
          </div>
          {status?.error && <p role="alert">{status.error}</p>}
          {status?.state === 'in' &&
            status.windows.map((w, i) => (
              <p key={i}>
                {w.minutes === 10080
                  ? '주간'
                  : w.minutes && w.minutes % 60 === 0
                    ? w.minutes / 60 + '시간'
                    : '한도 ' + (i + 1)}{' '}
                · {w.remaining}% 남음
                {w.reset
                  ? ' · ' +
                    new Date(w.reset * 1000).toLocaleString('ko-KR', {
                      month: 'numeric',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    }) +
                    ' 초기화'
                  : ''}
              </p>
            ))}
          {(details || status?.state !== 'in') && (
            <p>
              Work에서만 ChatGPT의 Codex 한도를 사용합니다. 페이지 내용과 선택한 자료가 Codex로 전송됩니다.
              API로 자동 전환하지 않습니다. 추가 크레딧 사용과 자동 충전은 계정 설정을 확인하세요.
            </p>
          )}
          {details && status?.state === 'in' && (
            <div>
              <span>Swann 전용 연결</span>
              <button disabled={busy || loading} onClick={() => void update('logout')}>
                로그아웃
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
