import type { Draft, SourceTab } from '../shared/maker';

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function page(name: string, content: string): Draft {
  return { name, html: `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(name)}</title>
<style>
* { box-sizing:border-box }
body { margin:0; padding:clamp(20px,7vw,76px); background:#faf9f4; color:#183834; font:16px/1.65 system-ui,sans-serif; word-break:keep-all; overflow-wrap:anywhere }
main { max-width:780px; margin:auto }
small { color:#446e61; font:600 12px system-ui; letter-spacing:.12em }
h1 { margin:20px 0; font-size:clamp(30px,6vw,58px); line-height:1.15; letter-spacing:-.055em }
p { color:#46625d; max-width:46ch }
button,input,a { font:inherit; accent-color:#126756 }
button,a { display:inline-block; background:#17584e; color:white; padding:10px 20px; border:0; border-radius:22px; cursor:pointer; text-decoration:none }
article { padding:18px 0; border-top:1px solid #c8d7ce }
label { display:block; cursor:pointer }
input:checked + span { text-decoration:line-through; color:#7e8986 }
code { font-size:12px; color:#617a73 }
</style>
</head>
<body><main>
${content}
</main></body>
</html>` };
}

export function readingList(tabs: SourceTab[]): Draft {
  return page('읽기 목록', `<small>READING LIST &nbsp; / &nbsp; ${tabs.length}</small>
<h1>다음에 읽을 글</h1>
<p>다 읽은 항목은 체크하세요. 체크 상태는 이 창에서만 유지됩니다.</p>
${tabs.map(tab => `<article>
<label><input type="checkbox"> <span>${escapeHtml(tab.title)}</span></label>
<code>${escapeHtml(tab.url)}</code>
</article>`).join('\n')}`);
}

export const website = page('모임 소개', `<small>WEEKEND CLUB &nbsp; / &nbsp; 01</small>
<h1>토요일 아침,<br>함께 걷는 시간</h1>
<p>물가를 따라 한 시간 걷고, 마음에 남은 풍경을 나눕니다.</p>
<svg viewBox="0 0 600 200" style="width:100%;border-radius:18px" role="img" aria-label="햇살이 비치는 산과 호수">
  <rect width="600" height="200" fill="#e2ebde"/>
  <circle cx="410" cy="76" r="46" fill="#fffcda"/>
  <path fill="#9dbfad" d="M0 45 Q140 32 270 120 T600 60 V200H0Z"/>
  <path fill="#63978a" d="M0 72 Q240 180 375 120 T600 102 V200H0Z"/>
  <path fill="#23564e" d="M0 110 Q160 170 340 152 T600 145 V200H0Z"/>
  <path stroke="#fef6c7" stroke-width="3" d="M375 156h64m-84 9h108m-90 11h42"/>
</svg>
<h2>매주 토요일 오전 9시</h2>
<details><summary>참여 방법</summary><p>편한 운동화와 마실 물을 준비해 주세요.</p></details>`);

export const timer = page('집중 타이머', `<small>FOCUS &nbsp; / &nbsp; 25 MIN</small>
<h1>한 가지에 집중하기</h1>
<output id="clock" style="display:block;font:12vw monospace;margin:30px 0">25:00</output>
<button id="toggle">시작</button> <button id="reset">초기화</button>
<script>
const clock = document.querySelector('#clock');
const toggle = document.querySelector('#toggle');
let left = 1500000, until = 0;
function draw() {
  if (until) left = Math.max(0, until - Date.now());
  if (!left) until = 0;
  const seconds = Math.ceil(left / 1000);
  clock.textContent = [Math.floor(seconds/60),seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
  toggle.textContent = until ? '멈춤' : '시작';
}
toggle.onclick = () => { draw(); if (!left) left = 1500000; until = until ? 0 : Date.now()+left; draw() };
document.querySelector('#reset').onclick = () => { until = 0; left = 1500000; draw() };
setInterval(draw, 200);
</script>`);
