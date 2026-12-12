export function videoSummary(goal: string, url: string) {
  const request = goal.replace(/^\[검색 모드\].*\n요청:\s*/, '').split('\n\n[')[0];
  if (!/요약|정리|summari[sz]|recap/i.test(request) || /비교|여러|compare|모음/.test(request)) return false;
  if (/영상|유튜브|video|youtube|youtu\.be/i.test(request)) return true;
  return /^https?:\/\/(?:[\w-]+\.)?(?:youtube\.com\/(?:watch\?|shorts\/|live\/)|youtu\.be\/)/i.test(url)
    && /^(?:이거|이걸|현재|여기|내용|핵심|지금|간단히|이 페이지|\s)*(?:요약|정리|summari[sz]|recap)/i.test(request);
}
