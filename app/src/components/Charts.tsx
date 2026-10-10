// Small hand-drawn SVG charts (no chart library): one series each, so no legend - the
// card title names what's plotted. Marks follow the data-viz rules: 2px lines, a 10%
// wash under the line, an end dot with a surface ring, bars at most 24px wide with a
// 4px rounded top, hairline grid. Hover shows the value (a crosshair snaps to the
// nearest point; each bar is its own hover target), and every chart has a "numbers"
// view so no value depends on hovering.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

function useWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(320); // small first guess; the observer sets the real width
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Round-number ticks covering [lo, hi]. */
function ticks(lo: number, hi: number, count = 4): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(+v.toPrecision(12));
  return out;
}

export function ChartCard(props: { title: string; subtitle?: string; empty?: string; table: ReactNode; children: ReactNode }) {
  const [showTable, setShowTable] = useState(false);
  return (
    <section className="card chart-card">
      <header className="card-head">
        <div>
          <h3>{props.title}</h3>
          {props.subtitle && <p className="muted small">{props.subtitle}</p>}
        </div>
        {!props.empty && (
          <button className="ghost small" onClick={() => setShowTable((v) => !v)} aria-pressed={showTable}>
            {showTable ? "chart" : "numbers"}
          </button>
        )}
      </header>
      {props.empty ? <p className="empty">{props.empty}</p> : showTable ? <div className="table-scroll">{props.table}</div> : props.children}
    </section>
  );
}

export function LineChart(props: {
  points: { x: number; y: number }[];
  formatY: (v: number) => string;
  formatX: (v: number) => string;
  height?: number;
  label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = props.height ?? 180;
  const pad = { l: 64, r: 16, t: 12, b: 26 };
  const pts = props.points;
  const geo = useMemo(() => {
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    let y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (y0 === y1) { y0 = y0 === 0 ? 0 : y0 * 0.9; y1 = y1 === 0 ? 1 : y1 * 1.1; }
    if (y0 > 0 && y0 < (y1 - y0) * 0.5) y0 = 0; // start at zero when it's close anyway
    const yt = ticks(y0, y1);
    const lo = Math.min(y0, yt[0]), hi = Math.max(y1, yt[yt.length - 1]);
    const sx = (x: number) => pad.l + (x1 === x0 ? 0.5 : (x - x0) / (x1 - x0)) * (width - pad.l - pad.r);
    const sy = (y: number) => pad.t + (1 - (y - lo) / (hi - lo || 1)) * (H - pad.t - pad.b);
    return { sx, sy, yt, x0, x1 };
  }, [pts, width, H]);
  if (pts.length === 0) return null;
  const { sx, sy, yt, x0, x1 } = geo;
  const line = pts.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join("");
  const area = `${line}L${sx(pts[pts.length - 1].x).toFixed(1)},${H - pad.b}L${sx(pts[0].x).toFixed(1)},${H - pad.b}Z`;
  const last = pts[pts.length - 1];
  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const r = (e.target as SVGRectElement).getBoundingClientRect();
    const x = e.clientX - r.left + pad.l;
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(sx(p.x) - x) < Math.abs(sx(pts[best].x) - x)) best = i; });
    setHover(best);
  };
  const h = hover !== null ? pts[hover] : null;
  const xt = x1 > x0 ? [x0, (x0 + x1) / 2, x1] : [x0];
  return (
    <div className="chart" ref={ref}>
      <svg width={width} height={H} role="img" aria-label={props.label}>
        {yt.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={sy(t)} y2={sy(t)} className="grid" />
            <text x={pad.l - 8} y={sy(t)} className="tick" textAnchor="end" dominantBaseline="middle">{props.formatY(t)}</text>
          </g>
        ))}
        {xt.map((t, i) => (
          <text key={i} x={sx(t)} y={H - 8} className="tick" textAnchor={i === 0 ? "start" : i === xt.length - 1 ? "end" : "middle"}>
            {props.formatX(t)}
          </text>
        ))}
        <path d={area} className="series-wash" />
        <path d={line} className="series-line" />
        <circle cx={sx(last.x)} cy={sy(last.y)} r={4} className="series-dot" />
        {h && (
          <g pointerEvents="none">
            <line x1={sx(h.x)} x2={sx(h.x)} y1={pad.t} y2={H - pad.b} className="crosshair" />
            <circle cx={sx(h.x)} cy={sy(h.y)} r={4} className="series-dot" />
          </g>
        )}
        <rect x={pad.l} y={pad.t} width={width - pad.l - pad.r} height={H - pad.t - pad.b} fill="transparent"
          onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
      </svg>
      {h && (
        <div className="tooltip" style={{ left: Math.min(sx(h.x) + 10, width - 170), top: 8 }}>
          <strong>{props.formatY(h.y)}</strong>
          <span className="muted">{props.formatX(h.x)}</span>
        </div>
      )}
    </div>
  );
}

export function BarChart(props: {
  bars: { key: number; label: string; value: number; note?: string }[];
  formatY: (v: number) => string;
  height?: number;
  label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = props.height ?? 180;
  const pad = { l: 40, r: 12, t: 12, b: 26 };
  const bars = props.bars;
  if (bars.length === 0) return null;
  const max = Math.max(1, ...bars.map((b) => b.value));
  const yt = ticks(0, max, 3).filter((t) => Number.isInteger(t));
  const top = Math.max(max, yt[yt.length - 1] ?? max);
  const slot = (width - pad.l - pad.r) / bars.length;
  const bw = Math.max(2, Math.min(24, slot - 2)); // at most 24px; at least a 2px surface gap
  const sy = (v: number) => pad.t + (1 - v / top) * (H - pad.t - pad.b);
  const base = H - pad.b;
  const barPath = (x: number, y: number, w: number) => {
    const r = Math.min(4, w / 2, base - y);
    if (base - y < 0.5) return "";
    return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z`;
  };
  const labelEvery = Math.ceil(bars.length / 8);
  const h = hover !== null ? bars[hover] : null;
  return (
    <div className="chart" ref={ref}>
      <svg width={width} height={H} role="img" aria-label={props.label}>
        {yt.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={sy(t)} y2={sy(t)} className="grid" />
            <text x={pad.l - 8} y={sy(t)} className="tick" textAnchor="end" dominantBaseline="middle">{props.formatY(t)}</text>
          </g>
        ))}
        <line x1={pad.l} x2={width - pad.r} y1={base} y2={base} className="baseline" />
        {bars.map((b, i) => {
          const x = pad.l + i * slot + (slot - bw) / 2;
          return (
            <g key={b.key} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
              <rect x={pad.l + i * slot} y={pad.t} width={slot} height={base - pad.t} fill="transparent" />
              <path d={barPath(x, sy(b.value), bw)} className={hover === i ? "series-bar hot" : "series-bar"} />
              {i % labelEvery === 0 && (
                <text x={x + bw / 2} y={H - 8} className="tick" textAnchor="middle">{b.label}</text>
              )}
            </g>
          );
        })}
      </svg>
      {h && hover !== null && (
        <div className="tooltip" style={{ left: Math.min(pad.l + hover * slot + slot / 2 + 8, width - 170), top: 8 }}>
          <strong>{props.formatY(h.value)}</strong>
          <span className="muted">{h.note ?? h.label}</span>
        </div>
      )}
    </div>
  );
}

/** Two or more series on one shared axis (same unit), e.g. ZIRAN's dollar price in each pool.
 *  A legend names every series and each line ends in a direct label; the crosshair tooltip
 *  lists every series' value at the hovered time, so identity never rests on color. */
export function MultiLineChart(props: {
  series: { name: string; className: string; points: { x: number; y: number }[] }[];
  formatY: (v: number) => string;
  formatX: (v: number) => string;
  height?: number;
  label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hoverX, setHoverX] = useState<number | null>(null);
  const H = props.height ?? 180;
  const pad = { l: 64, r: 72, t: 12, b: 26 };
  const all = props.series.flatMap((s) => s.points);
  const geo = useMemo(() => {
    const xs = all.map((p) => p.x);
    const ys = all.map((p) => p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    let y0 = Math.min(...ys), y1 = Math.max(...ys);
    if (y0 === y1) { y0 = y0 === 0 ? 0 : y0 * 0.9; y1 = y1 === 0 ? 1 : y1 * 1.1; }
    if (y0 > 0 && y0 < (y1 - y0) * 0.5) y0 = 0;
    const yt = ticks(y0, y1);
    const lo = Math.min(y0, yt[0]), hi = Math.max(y1, yt[yt.length - 1]);
    const sx = (x: number) => pad.l + (x1 === x0 ? 0.5 : (x - x0) / (x1 - x0)) * (width - pad.l - pad.r);
    const sy = (y: number) => pad.t + (1 - (y - lo) / (hi - lo || 1)) * (H - pad.t - pad.b);
    return { sx, sy, yt, x0, x1 };
  }, [all, width, H]);
  if (all.length === 0) return null;
  const { sx, sy, yt, x0, x1 } = geo;
  const nearest = (pts: { x: number; y: number }[], x: number) =>
    pts.reduce((b, p) => (Math.abs(p.x - x) < Math.abs(b.x - x) ? p : b), pts[0]);
  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const r = (e.target as SVGRectElement).getBoundingClientRect();
    const px = e.clientX - r.left + pad.l;
    const frac = (px - pad.l) / Math.max(1, width - pad.l - pad.r);
    setHoverX(x0 + frac * (x1 - x0));
  };
  const xt = x1 > x0 ? [x0, (x0 + x1) / 2, x1] : [x0];
  // End labels, nudged apart (at least 13px) when the lines finish close together.
  const endLabels = props.series.filter((s) => s.points.length)
    .map((s) => { const last = s.points[s.points.length - 1]; return { name: s.name, x: sx(last.x) + 8, y: sy(last.y) }; })
    .sort((p, q) => p.y - q.y);
  for (let i = 1; i < endLabels.length; i++) endLabels[i].y = Math.max(endLabels[i].y, endLabels[i - 1].y + 13);
  const hovered = hoverX === null ? [] : props.series.filter((s) => s.points.length).map((s) => ({ s, p: nearest(s.points, hoverX) }));
  return (
    <div className="chart" ref={ref}>
      <div className="legend" aria-hidden>
        {props.series.map((s) => <span key={s.name}><i className={`key ${s.className}`} />{s.name}</span>)}
      </div>
      <svg width={width} height={H} role="img" aria-label={props.label}>
        {yt.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={sy(t)} y2={sy(t)} className="grid" />
            <text x={pad.l - 8} y={sy(t)} className="tick" textAnchor="end" dominantBaseline="middle">{props.formatY(t)}</text>
          </g>
        ))}
        {xt.map((t, i) => (
          <text key={i} x={sx(t)} y={H - 8} className="tick" textAnchor={i === 0 ? "start" : i === xt.length - 1 ? "end" : "middle"}>
            {props.formatX(t)}
          </text>
        ))}
        {props.series.map((s) => {
          if (s.points.length === 0) return null;
          const line = s.points.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join("");
          const last = s.points[s.points.length - 1];
          return (
            <g key={s.name}>
              <path d={line} className={`series-line ${s.className}`} />
              <circle cx={sx(last.x)} cy={sy(last.y)} r={4} className={`series-dot ${s.className}`} />
            </g>
          );
        })}
        {endLabels.map((l) => (
          <text key={l.name} x={l.x} y={l.y} className="tick end-label" dominantBaseline="middle">{l.name.replace("ZIRAN/", "")}</text>
        ))}
        {hovered.length > 0 && (
          <g pointerEvents="none">
            <line x1={sx(hovered[0].p.x)} x2={sx(hovered[0].p.x)} y1={pad.t} y2={H - pad.b} className="crosshair" />
            {hovered.map(({ s, p }) => <circle key={s.name} cx={sx(p.x)} cy={sy(p.y)} r={4} className={`series-dot ${s.className}`} />)}
          </g>
        )}
        <rect x={pad.l} y={pad.t} width={Math.max(0, width - pad.l - pad.r)} height={H - pad.t - pad.b} fill="transparent"
          onPointerMove={onMove} onPointerLeave={() => setHoverX(null)} />
      </svg>
      {hovered.length > 0 && (
        <div className="tooltip" style={{ left: Math.min(sx(hovered[0].p.x) + 10, width - 190), top: 30 }}>
          {hovered.map(({ s, p }) => <span key={s.name}><i className={`key ${s.className}`} /> {s.name} <strong>{props.formatY(p.y)}</strong></span>)}
          <span className="muted">{props.formatX(hovered[0].p.x)}</span>
        </div>
      )}
    </div>
  );
}
