import type { WebContents } from 'electron';

export type ResearchTab = { id: string; url: string };
type Source = { url: string; text: string };

export async function readResearchTab(wc: WebContents, url: string): Promise<Source | null> {
  for (let i = 0; i < 40 && !wc.isDestroyed() && wc.isLoadingMainFrame(); i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (wc.isDestroyed() || wc.getURL() !== url || wc.isLoadingMainFrame()) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const text = await Promise.race([
      wc.executeJavaScriptInIsolatedWorld(322, [{
        code: "(document.querySelector('article, main, [role=main]') || document.body).innerText.trim().slice(0, 5000)"
      }]),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 2500); })
    ]);
    const { origin, pathname } = new URL(url);
    return text && !wc.isDestroyed() && wc.getURL() === url ? { url: origin + pathname, text } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function checkedReport(answer: string, sources: Source[]) {
  const data = JSON.parse(answer.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi, ''));
  if (typeof data.summary !== 'string' || !data.summary.trim()) throw new Error('조사 결과가 비어 있습니다.');
  const notes = sources.map(({url,text}, index) => {
    const quote = data.quotes?.[index];
    const matched = typeof quote === 'string' && quote.trim() && quote.length <= 240 && text.includes(quote);
    return `[${index+1}] ${url}\n${matched ? '“'+quote+'”' : '일치하는 인용 없음'}`;
  });
  return data.summary + '\n\n원문 대조\n' + notes.join('\n');
}
