import './studioRibbon.css';
function drawRibbon(canvas: HTMLCanvasElement | null) {
  const ctx = canvas?.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas!.width, canvas!.height);
  for (let i = 0; i < 330; i++) {
    const t = i / 330;
    ctx.beginPath();
    ctx.moveTo(600 + 900 * t, 1250);
    ctx.bezierCurveTo(
      1100 + 520 * t,
      940 - 1750 * t,
      1500 + 160 * t,
      -740 + 2500 * t,
      1970 + 490 * t,
      420 - 810 * t,
    );
    ctx.bezierCurveTo(2100 + 490 * t, 680 - 790 * t, 2480, 200, 2630, 120);
    ctx.strokeStyle = 'hsla(' + (220 + t * 36) + ',95%,' + (54 + 22 * Math.cos(t * 10)) + '%,.58)';
    ctx.lineWidth = 1.8;
    ctx.stroke();
  }
}
export function StudioRibbon({
  korean,
  onCreate,
  label,
}: {
  korean: boolean;
  onCreate: () => void;
  label: string;
}) {
  return (
    <section className="studioRibbon">
      <canvas width="2400" height="1000" ref={drawRibbon} aria-hidden="true" />
      <strong>EVOLUTION STUDIO　 /　 01</strong>
      <h2>
        {korean ? (
          <>
            아이디어가
            <br />
            형태를 얻는 곳
          </>
        ) : (
          <>
            Where ideas
            <br />
            take shape
          </>
        )}
      </h2>
      <p>
        {korean ? (
          <>
            원하는 기능을 말해 보세요.
            <br />내 브라우저에 직접 추가할 수 있어요.
          </>
        ) : (
          <>
            Describe a feature.
            <br />
            Build it into your browser.
          </>
        )}
      </p>
      <button onClick={onCreate}>{label}　↗</button>
    </section>
  );
}
