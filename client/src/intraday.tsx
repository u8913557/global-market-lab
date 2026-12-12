// Focus page intraday (分時走勢) chart and cards — Yahoo 1-minute bars.
//
// The 分時走勢 card shows one session's 1-minute line (Yahoo; TWSE's
// public intraday chart is 5-minute bars only) with the usual
// prev-close reference, latest price and % change, and a 09:00–13:30
// x axis. The line is colored by the session's direction (red up,
// green down, gray flat) and fades to transparent below; the open
// region is only as wide as the session data (empty trading days
// like 2026-11-28 keep their own date label, never a zero). The
// card never pretends an intraday chart is real-time: it labels the
// session date （今日／最近交易日）, the Yahoo source, and the fetch
// time. A 股價走勢 label and a 12:00–13:00 lunch-break gap line
// were deliberately removed (2026-12-11): they added clutter without
// information. (Trade detail 成交明細 and order-book 五檔 cards
// live in this file in the Space; they are ported in a later commit.)
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { arrow, chgCls, fmtPct, fmtPrice } from "./shared";

const INTRADAY_TICKS = [540, 600, 660, 720, 780, 810];
function tickLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function IntradayChart({
  date,
  isToday,
  prevClose,
  points,
}: {
  date: string;
  isToday: boolean;
  prevClose: number | null;
  points: { time: string; minutes: number; price: number }[];
}) {
  const W = 640;
  const H = 200;
  const PAD = { l: 8, r: 52, t: 10, b: 20 };
  const [min, max, base] = useMemo(() => {
    const prices = points.map((p) => p.price);
    if (prices.length === 0) return [0, 1, 0];
    const lo = Math.min(...prices);
    const hi = Math.max(...prices);
    const span = Math.max(hi - lo, Math.max(hi, lo) * 0.002, 0.5);
    const mid = (hi + lo) / 2;
    // When the reference close is outside the data range, center
    // the range on the mid so the line does not hug the edge.
    const ref = prevClose ?? mid;
    const baseVal = Math.min(lo - span * 0.35, ref - span * 0.5);
    return [baseVal, baseVal + span * 1.7, ref];
  }, [points, prevClose]);
  const innerW = W - PAD.l - PAD.r;
  const innerH = H - PAD.t - PAD.b;
  const x = (minutes: number) => PAD.l + ((minutes - 540) / (810 - 540)) * innerW;
  const y = (price: number) => PAD.t + (1 - (price - min) / (max - min)) * innerH;
  const line = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(p.minutes).toFixed(1)},${y(p.price).toFixed(1)}`)
    .join(" ");
  const area =
    points.length > 1
      ? `${line} L${x(points[points.length - 1]!.minutes).toFixed(1)},${(PAD.t + innerH).toFixed(1)} L${x(points[0]!.minutes).toFixed(1)},${(PAD.t + innerH).toFixed(1)} Z`
      : "";
  const last = points[points.length - 1];
  const first = points[0];
  const dir =
    first && last
      ? last.price > first.price
        ? "up"
        : last.price < first.price
          ? "down"
          : "flat"
      : "flat";
  const color = dir === "up" ? "#e03131" : dir === "down" ? "#2f9e44" : "#868e96";
  const baseY = prevClose != null ? y(prevClose) : null;
  const dateLabel = isToday ? "今日" : `最近交易日 ${date}`;
  const ticks = INTRADAY_TICKS.map((t) => ({
    t,
    label: tickLabel(t),
    price: null as number | null,
  }));
  const yTicks = [max, (max + min) / 2, min].map((v) => ({
    v,
    label: fmtPrice(v),
  }));
  return (
    <div className="intradayChartWrap">
      <svg
        className="intradayChart"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`分時走勢 ${dateLabel}`}
      >
        <defs>
          <linearGradient id="intradayFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.25} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        {INTRADAY_TICKS.map((t) => (
          <line
            key={t}
            x1={x(t)}
            y1={PAD.t}
            x2={x(t)}
            y2={PAD.t + innerH}
            stroke="#e9ecef"
            strokeWidth={1}
          />
        ))}
        {baseY != null && baseY >= PAD.t && baseY <= PAD.t + innerH && (
          <line
            x1={PAD.l}
            y1={baseY}
            x2={PAD.l + innerW}
            y2={baseY}
            stroke="#adb5bd"
            strokeWidth={1}
            strokeDasharray="4 3"
          />
        )}
        {area && <path d={area} fill="url(#intradayFill)" />}
        {line && (
          <path
            d={line}
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}
        {last && (
          <circle cx={x(last.minutes)} cy={y(last.price)} r={3.5} fill={color} stroke="#fff" strokeWidth={1.5} />
        )}
        {ticks.map(({ t, label }) => (
          <text
            key={t}
            x={x(t)}
            y={H - 4}
            textAnchor="middle"
            fontSize={11}
            fill="#868e96"
          >
            {label}
          </text>
        ))}
        {yTicks.map(({ v, label }) => (
          <text
            key={v}
            x={W - PAD.r + 6}
            y={y(v) + 4}
            fontSize={11}
            fill="#868e96"
          >
            {label}
          </text>
        ))}
        {base != null && (
          <text x={W - PAD.r + 6} y={(baseY ?? 0) + 4} fontSize={11} fill="#868e96">
            {fmtPrice(base)}
          </text>
        )}
      </svg>
    </div>
  );
}

export function IntradayCard({ symbol }: { symbol: string }) {
  const q = useQuery({
    queryKey: ["focusIntraday", symbol],
    queryFn: () => api.getFocusIntraday({ symbol }),
    refetchInterval: 60 * 1000,
    staleTime: 30 * 1000,
  });
  const d = q.data;
  const last = d?.points?.[d.points.length - 1];
  const open = d?.points?.[0];
  return (
    <section className="card intradayCard">
      <div className="cardHeadRow">
        <h2>分時走勢</h2>
        {d?.ok && d.date && (
          <span className="mutedText">
            {d.isToday ? `今日 ${d.date}` : `最近交易日 ${d.date}`}・{d.sourceLabel}
            {d.fetchedAt ? `・${new Date(d.fetchedAt).toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit" })} 更新` : ""}
          </span>
        )}
      </div>
      {q.isLoading && <p className="mutedText">分時資料載入中…</p>}
      {q.error && <p className="mutedText">分時資料暫時無法取得，請稍後再試。</p>}
      {d && !d.ok && <p className="mutedText">{d.message}</p>}
      {d?.ok && d.points.length > 0 && (
        <>
          <div className="intradayStats">
            <span>
              最新 <b className={chgCls(d.changePct)}>{d.latest != null ? fmtPrice(d.latest) : "—"}</b>
            </span>
            <span>
              {arrow(d.changePct)} <b className={chgCls(d.changePct)}>{fmtPct(d.changePct)}</b>
            </span>
            <span>
              開 <b>{open != null ? fmtPrice(open.price) : "—"}</b>
            </span>
            <span>
              高 <b>{d.high != null ? fmtPrice(d.high) : "—"}</b>
            </span>
            <span>
              低 <b>{d.low != null ? fmtPrice(d.low) : "—"}</b>
            </span>
            <span>
              前收 <b>{d.prevClose != null ? fmtPrice(d.prevClose) : "—"}</b>
            </span>
            <span className="mutedText">
              09:00–13:30・{d.points.length} 分鐘
              {last ? `・最後 ${last.time}` : ""}
            </span>
          </div>
          <IntradayChart
            date={d.date ?? ""}
            isToday={d.isToday}
            prevClose={d.prevClose}
            points={d.points}
          />
          <p className="mutedText intradayNote">
            Yahoo 1 分鐘線為延遲行情，非即時逐筆；盤中每分鐘更新。
          </p>
        </>
      )}
      {d?.ok && d.points.length === 0 && (
        <p className="mutedText">今日尚無分時資料（可能為非交易日）。</p>
      )}
    </section>
  );
}
