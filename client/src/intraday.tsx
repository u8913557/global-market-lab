import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { arrow, chgCls, fmtInt, fmtPct, fmtPrice } from "./shared";

// 當日分時走勢 (added 2026-12-11): Yahoo Finance 1-minute bars for
// the focused Taiwan stock, fetched through getFocusIntraday and
// refreshed about once a minute while the page is open. Yahoo's
// Taiwan quotes are delayed — not a real-time tick feed — and the
// card says so. Outside trading hours the server returns the most
// recent session and the card labels it 最近交易日 instead of
// pretending it is today. Only minutes Yahoo actually returned are
// plotted; sparse names stay sparse.
//
// 前十筆成交明細 (added 2026-12-12) sits in its own card below
// the chart: live mode reads the same getFocusIntraday query
// (same cache key, no second fetch), history mode fetches a past
// session's minutes (Yahoo keeps ~30 days). Latest 10 minute
// bars, newest first — 成交時間 / 成交價位 / 成交量, expandable
// to the whole session. Per-minute aggregation, not tick-by-tick
// trades, and the card says so. Yahoo reports volume in shares
// (odd lots included, so rarely a whole number of lots; the
// 13:30 closing bar's volume comes back 0); Taiwan names display
// lots (shares ÷ 1000, 10+ lots rounded to whole lots, under 10
// exact decimals, zero/missing volume shown as —), US tickers
// would display shares (the focus watchlist is Taiwan-only
// today; the shares branch is correctness insurance).
//
// 上下五檔委買委賣 (also 2026-12-12) is the OrderBookCard below:
// TWSE MIS five-level book with data timestamp + delay, 即時/歷史
// modes, history from daily closing snapshots. Source policy:
// TWSE-first via the server routing layer; the 1-minute chart /
// 明細 stay Yahoo (TWSE public intraday is 5-minute bars only)
// and every card labels its source.

type Intraday = ApiResponse<typeof api, "getFocusIntraday">;
type Point = Intraday["points"][number];

const W = 640;
const H = 292;
const PAD_L = 10;
const PAD_R = 78;
const PAD_T = 16;
const PRICE_H = 196;
const VOL_TOP = PAD_T + PRICE_H + 10;
const VOL_H = 34;
const PLOT_W = W - PAD_L - PAD_R;
// Taiwan continuous session 09:00–13:30; the domain only widens if
// Yahoo returns points outside it.
const SESSION_START = 9 * 60;
const SESSION_END = 13 * 60 + 30;
const X_TICKS = [540, 600, 660, 720, 780, 810];

function tickLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function IntradayChart({ data }: { data: Intraday }) {
  const geom = useMemo(() => {
    const points = data.points;
    const first = points[0];
    const last = points[points.length - 1];
    if (!first || !last) return null;
    const x0 = Math.min(SESSION_START, first.minutes);
    const x1 = Math.max(SESSION_END, last.minutes);
    const x = (minutes: number) =>
      PAD_L + ((minutes - x0) / (x1 - x0)) * PLOT_W;

    const values = points.map((p) => p.price);
    if (data.prevClose != null) values.push(data.prevClose);
    let yMin = Math.min(...values);
    let yMax = Math.max(...values);
    const span = yMax - yMin;
    const pad = span > 0 ? span * 0.08 : Math.max(yMax * 0.005, 0.01);
    yMin -= pad;
    yMax += pad;
    const y = (price: number) =>
      PAD_T + (1 - (price - yMin) / (yMax - yMin)) * PRICE_H;

    const line = points
      .map((p, i) => `${i === 0 ? "M" : "L"}${x(p.minutes).toFixed(1)},${y(p.price).toFixed(1)}`)
      .join(" ");
    const baseY =
      data.prevClose != null ? y(data.prevClose) : PAD_T + PRICE_H;
    const area =
      `${line} L${x(last.minutes).toFixed(1)},${baseY.toFixed(1)}` +
      ` L${x(first.minutes).toFixed(1)},${baseY.toFixed(1)} Z`;

    const maxVol = Math.max(
      0,
      ...points.map((p) => p.volume ?? 0),
    );
    const barW = Math.max(1, PLOT_W / 290);
    return { points, first, last, x, y, line, area, maxVol, barW };
  }, [data]);

  if (!geom) return null;
  const { points, last, x, y, line, area, maxVol, barW } = geom;
  const dirCls = chgCls(data.changePct);
  const stroke =
    dirCls === "up"
      ? "var(--up)"
      : dirCls === "down"
        ? "var(--down)"
        : "var(--dim)";
  const lastY = Math.min(Math.max(y(last.price), PAD_T + 6), PAD_T + PRICE_H - 6);
  // Keep the latest-price label clear of the high / prev-close / low
  // labels when the last price sits on one of them.
  let lastLabelY = lastY;
  for (const v of [data.high, data.prevClose, data.low]) {
    if (v == null) continue;
    const oy = y(v);
    if (Math.abs(lastLabelY - oy) < 13) {
      lastLabelY = oy < PAD_T + PRICE_H / 2 ? oy + 13 : oy - 13;
    }
  }
  lastLabelY = Math.min(Math.max(lastLabelY, PAD_T + 6), PAD_T + PRICE_H - 2);
  const labelX = PAD_L + PLOT_W + 8;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block" }}
      role="img"
      aria-label={`${data.name} ${data.symbol} ${data.isToday ? "今日" : "最近交易日"}分時走勢圖，現價 ${data.latest != null ? fmtPrice(data.latest) : "—"}，漲跌幅 ${fmtPct(data.changePct)}，前收 ${data.prevClose != null ? fmtPrice(data.prevClose) : "—"}`}
    >
      {/* high / low guide lines */}
      {data.high != null && (
        <line
          x1={PAD_L}
          x2={PAD_L + PLOT_W}
          y1={y(data.high)}
          y2={y(data.high)}
          stroke="var(--border)"
          strokeWidth={1}
        />
      )}
      {data.low != null && data.low !== data.high && (
        <line
          x1={PAD_L}
          x2={PAD_L + PLOT_W}
          y1={y(data.low)}
          y2={y(data.low)}
          stroke="var(--border)"
          strokeWidth={1}
        />
      )}
      {/* area between the line and the previous close */}
      <path d={area} fill={stroke} opacity={0.1} stroke="none" />
      {/* previous-close reference line */}
      {data.prevClose != null && (
        <line
          x1={PAD_L}
          x2={PAD_L + PLOT_W}
          y1={y(data.prevClose)}
          y2={y(data.prevClose)}
          stroke="var(--dim)"
          strokeWidth={1}
          strokeDasharray="5 4"
        />
      )}
      <path d={line} fill="none" stroke={stroke} strokeWidth={1.8} />
      <circle cx={x(last.minutes)} cy={y(last.price)} r={3.2} fill={stroke} />

      {/* right-hand price labels */}
      {data.high != null && (
        <text x={labelX} y={y(data.high) + 3.5} fontSize={10.5} fill="var(--dim)">
          高 {fmtPrice(data.high)}
        </text>
      )}
      {data.prevClose != null && (
        <text
          x={labelX}
          y={y(data.prevClose) + 3.5}
          fontSize={10.5}
          fill="var(--dim)"
        >
          前收 {fmtPrice(data.prevClose)}
        </text>
      )}
      {data.low != null && data.low !== data.high && (
        <text x={labelX} y={y(data.low) + 3.5} fontSize={10.5} fill="var(--dim)">
          低 {fmtPrice(data.low)}
        </text>
      )}
      <text
        x={labelX}
        y={lastLabelY + 4}
        fontSize={12}
        fontWeight={900}
        fill={stroke}
      >
        {fmtPrice(last.price)}
      </text>

      {/* per-minute volume */}
      {maxVol > 0 &&
        points.map((p: Point, i: number) => {
          if (p.volume == null || p.volume <= 0) return null;
          const prev = points[i - 1];
          const up = prev == null || p.price >= prev.price;
          const h = Math.max(1, (p.volume / maxVol) * VOL_H);
          return (
            <rect
              key={p.minutes}
              x={x(p.minutes) - barW / 2}
              y={VOL_TOP + VOL_H - h}
              width={barW}
              height={h}
              fill={up ? "var(--up)" : "var(--down)"}
              opacity={0.45}
            />
          );
        })}

      {/* time axis */}
      {X_TICKS.map((t) => (
        <text
          key={t}
          x={x(t)}
          y={VOL_TOP + VOL_H + 16}
          fontSize={10.5}
          fill="var(--dim)"
          textAnchor={t === SESSION_END ? "end" : t === SESSION_START ? "start" : "middle"}
        >
          {tickLabel(t)}
        </text>
      ))}
    </svg>
  );
}

export function IntradayCard({ symbol }: { symbol: string }) {
  const q = useQuery({
    queryKey: ["focus-intraday", symbol],
    queryFn: () => api.getFocusIntraday({ symbol }),
    refetchInterval: 60 * 1000,
  });
  const d = q.data;
  const lastPoint = d?.points[d.points.length - 1];

  return (
    <section className="card" aria-label="分時走勢">
      <h3>分時走勢</h3>
      <p className="sub" style={{ fontSize: 11 }}>
        {d && d.ok
          ? `${d.isToday ? "今日" : `最近交易日 ${d.date ?? ""}`}・來源：${d.sourceLabel} 1 分鐘線（證交所公開分時只有 5 分鐘線；台股報價有延遲，不是即時 tick）${lastPoint ? `・最後一根 ${lastPoint.time}` : ""}・約每分鐘自動更新`
          : "來源：Yahoo Finance 1 分鐘線（證交所公開分時只有 5 分鐘線；台股報價有延遲，不是即時 tick）"}
      </p>

      {q.isPending && <p style={{ fontSize: 14 }}>分時資料載入中…</p>}

      {(q.isError || (d && !d.ok)) && (
        <>
          <p style={{ fontSize: 14 }}>
            {d && !d.ok
              ? d.message
              : "分時資料載入失敗，請重新載入。"}
          </p>
          <button
            type="button"
            className="refresh-btn"
            disabled={q.isFetching}
            onClick={() => q.refetch()}
          >
            {q.isFetching ? "重新載入中…" : "重新載入分時資料"}
          </button>
        </>
      )}

      {d && d.ok && (
        <>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "2px 18px",
              alignItems: "baseline",
              marginBottom: 4,
            }}
          >
            <span style={{ fontSize: 11, color: "var(--dim)" }}>現價</span>
            <span
              className={`num ${chgCls(d.changePct)}`}
              style={{ fontSize: 24, fontWeight: 900 }}
            >
              {d.latest != null ? fmtPrice(d.latest) : "—"}
            </span>
            <span
              className={`num ${chgCls(d.changePct)}`}
              style={{ fontSize: 15, fontWeight: 700 }}
            >
              {arrow(d.changePct)}
              {fmtPct(d.changePct)}
            </span>
            <span style={{ fontSize: 11, color: "var(--dim)" }}>
              前收 {d.prevClose != null ? fmtPrice(d.prevClose) : "—"}
              {d.high != null && d.low != null
                ? `・高 ${fmtPrice(d.high)}／低 ${fmtPrice(d.low)}`
                : ""}
            </span>
          </div>
          <IntradayChart data={d} />
          <p style={{ fontSize: 10.5, color: "var(--dim)", margin: "2px 0 0" }}>
            虛線為前收參考線，線下柱狀為每分鐘成交量；只有 Yahoo
            回傳的分鐘才畫點，成交稀疏的標的線條會較疏，不補造價格。
          </p>
        </>
      )}
    </section>
  );
}

// Taiwan lots from Yahoo's share volume. Yahoo includes odd-lot
// shares, so raw lots are almost never whole numbers (verified
// 2026-12-12: 2330 minutes like 342,003 shares); like broker
// apps, 10+ lots round to whole lots, while under 10 lots the
// exact decimals stay (1 share = 0.001 lot) so a sparse minute
// never rounds down to a fake 0. The card's footnote says so.
function fmtLots(shares: number): string {
  const lots = shares / 1000;
  if (lots >= 10) return fmtInt(lots);
  return lots.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
}

// 即時／歷史 mode toggle shared by the order-book and
// trade-detail cards (user request 2026-12-12: both split into
// 即時 = today's session, 歷史 = past-session review).
function ModeToggle({
  mode,
  onChange,
  label,
}: {
  mode: "live" | "history";
  onChange: (m: "live" | "history") => void;
  label: string;
}) {
  return (
    <div className="seg compact" role="group" aria-label={label} style={{ marginBottom: 0 }}>
      <button
        type="button"
        className={mode === "live" ? "on" : ""}
        aria-pressed={mode === "live"}
        onClick={() => onChange("live")}
      >
        即時
      </button>
      <button
        type="button"
        className={mode === "history" ? "on" : ""}
        aria-pressed={mode === "history"}
        onClick={() => onChange("history")}
      >
        歷史
      </button>
    </div>
  );
}

// Taipei calendar date helpers for the history date picker
// (Yahoo keeps ~30 days of 1-minute bars).
function taipeiDateOffset(daysAgo: number): string {
  const now = new Date(Date.now() + 8 * 60 * 60 * 1000 - daysAgo * 86400000);
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
}

export function TradeDetailCard({ symbol }: { symbol: string }) {
  const [mode, setMode] = useState<"live" | "history">("live");
  const [histDate, setHistDate] = useState(() => taipeiDateOffset(1));
  const [expanded, setExpanded] = useState(false);
  // Live mode shares IntradayCard's query key: one fetch feeds
  // both cards and the once-a-minute refresh updates them
  // together. The refetchInterval lives only on IntradayCard's
  // observer — setting it here too would give the shared key a
  // second per-observer timer and up to two fetches a minute.
  // History mode fetches that past session's minutes.
  const q = useQuery({
    queryKey:
      mode === "live"
        ? ["focus-intraday", symbol]
        : ["focus-intraday", symbol, histDate],
    queryFn: () =>
      mode === "live"
        ? api.getFocusIntraday({ symbol })
        : api.getFocusIntraday({ symbol, date: histDate }),
  });
  const d = q.data;
  const isUs = /^[A-Za-z]/.test(symbol);
  const unit = isUs ? "股" : "張";
  const allRows = d && d.ok ? [...d.points].reverse() : [];
  const rows = expanded ? allRows : allRows.slice(0, 10);

  return (
    <section className="card" aria-label="前十筆成交明細">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "4px 14px",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <h3 style={{ margin: 0 }}>前十筆成交明細</h3>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <ModeToggle mode={mode} onChange={setMode} label="成交明細即時或歷史" />
          <span style={{ fontSize: 11, color: "var(--dim)" }}>
            單位：{unit}
          </span>
        </div>
      </div>
      <p className="sub" style={{ fontSize: 11 }}>
        {mode === "live"
          ? d && d.ok
            ? `${d.isToday ? "今日盤中" : `最近交易日 ${d.date ?? ""}（非交易時段顯示最後一場）`}・分鐘彙整（每分鐘一筆，不是逐筆 tick）・來源：${d.sourceLabel} 1 分鐘線${isUs ? "" : "（證交所公開分時只有 5 分鐘線；台股報價有延遲）"}・約每分鐘自動更新`
            : "分鐘彙整（每分鐘一筆，不是逐筆 tick）・來源：Yahoo Finance 1 分鐘線"
          : `歷史回看 ${histDate}・分鐘彙整（每分鐘一筆，不是逐筆 tick）・來源：Yahoo Finance 1 分鐘線（保存近約 30 天）`}
      </p>

      {mode === "history" && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
          <label htmlFor="trade-detail-date" style={{ fontSize: 13 }}>
            交易日
          </label>
          <input
            id="trade-detail-date"
            type="date"
            aria-label="選擇歷史交易日"
            value={histDate}
            min={taipeiDateOffset(30)}
            max={taipeiDateOffset(1)}
            onChange={(e) => {
              if (e.target.value) setHistDate(e.target.value);
            }}
          />
          <span style={{ fontSize: 11, color: "var(--dim)" }}>
            可回看近約 30 天；非交易日或超出保存範圍會顯示無資料
          </span>
        </div>
      )}

      {q.isPending && <p style={{ fontSize: 14 }}>成交明細載入中…</p>}

      {(q.isError || (d && !d.ok)) && (
        <>
          <p style={{ fontSize: 14 }}>
            {d && !d.ok ? d.message : "成交明細載入失敗，請重新載入。"}
          </p>
          <button
            type="button"
            className="refresh-btn"
            disabled={q.isFetching}
            onClick={() => q.refetch()}
          >
            {q.isFetching ? "重新載入中…" : "重新載入成交明細"}
          </button>
        </>
      )}

      {d && d.ok && rows.length === 0 && (
        <p style={{ fontSize: 14 }}>
          目前沒有可顯示的分鐘成交資料。
        </p>
      )}

      {d && d.ok && rows.length > 0 && (
        <table className="mini">
          <thead>
            <tr>
              <th>成交時間</th>
              <th className="r">成交價位</th>
              <th className="r">成交量</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.minutes}>
                <td className="num">{p.time}:00</td>
                <td
                  className={`r num ${chgCls(
                    d.prevClose != null ? p.price - d.prevClose : null,
                  )}`}
                  style={{ fontWeight: 700 }}
                >
                  {fmtPrice(p.price)}
                </td>
                <td className="r num">
                  {p.volume != null && p.volume > 0
                    ? `${isUs ? fmtInt(p.volume) : fmtLots(p.volume)} ${unit}`
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {d && d.ok && allRows.length > 10 && (
        <button
          type="button"
          className="refresh-btn"
          style={{ marginTop: 8 }}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded
            ? "收合（只看前十筆）"
            : `展開全部 ${allRows.length} 筆分鐘明細`}
        </button>
      )}
      {d && d.ok && rows.length > 0 && (
        <p style={{ fontSize: 10.5, color: "var(--dim)", margin: "6px 0 0" }}>
          價位為該分鐘收盤價、顏色對前收
          {d.prevClose != null ? ` ${fmtPrice(d.prevClose)}` : ""}
          ；成交量為該分鐘彙整量
          {isUs
            ? "（股）"
            : "（Yahoo 股數換算為張，10 張以上四捨五入至整張、未滿 10 張照實顯示小數）"}
          。Yahoo 未回傳該分鐘量（台股 13:30
          收盤根常為 0）時成交量顯示「—」，價位仍照列；只有 Yahoo
          回傳的分鐘才列出，成交稀疏的標的列數會較少或時間間隔較大。
          {d.fellBack && d.fallbackReason
            ? `本次來源已切換備援：${d.fallbackReason}。`
            : ""}
        </p>
      )}
    </section>
  );
}

type OrderBook = ApiResponse<typeof api, "getFocusOrderBook">;

const ORDER_BOOK_STATUS_LABEL: Record<OrderBook["status"], string> = {
  live: "盤中即時",
  preopen: "盤前",
  closed_today: "今日收盤資料",
  prev_close: "最近交易日收盤資料",
  history: "歷史收盤快照",
  unavailable: "資料未取得",
};

// 上下五檔委買委賣 (added 2026-12-12): TWSE MIS five-level book
// (source labeled, data timestamp + delay shown; post-close the
// final book is labeled 收盤資料）, with 即時/歷史 modes — history
// reads the daily closing snapshots accumulated server-side
// (TWSE publishes no historical book). Taiwan only; the focus
// watchlist is Taiwan-only, so no US branch is needed here.
export function OrderBookCard({ symbol }: { symbol: string }) {
  const [mode, setMode] = useState<"live" | "history">("live");
  const [histDate, setHistDate] = useState<string>("");
  const q = useQuery({
    queryKey: ["focus-order-book", symbol, mode, histDate],
    queryFn: () =>
      api.getFocusOrderBook({
        symbol,
        mode,
        ...(mode === "history" && histDate ? { date: histDate } : {}),
      }),
    refetchInterval: mode === "live" ? 15 * 1000 : false,
  });
  const d = q.data;
  const maxLots = Math.max(
    0,
    ...(d?.bids ?? []).map((l) => l.lots ?? 0),
    ...(d?.asks ?? []).map((l) => l.lots ?? 0),
  );

  const levelRow = (
    label: string,
    bid: OrderBook["bids"][number] | undefined,
    ask: OrderBook["asks"][number] | undefined,
  ) => {
    const bar = (lots: number | null | undefined, side: "bid" | "ask") =>
      lots != null && maxLots > 0 ? (
        <span
          aria-hidden="true"
          className="ob-bar"
          style={{
            width: `${Math.max(2, Math.round((lots / maxLots) * 26))}px`,
            margin: side === "bid" ? "0 0 0 5px" : "0 5px 0 0",
            background: side === "bid" ? "var(--up)" : "var(--down)",
          }}
        />
      ) : null;
    const priceCls = (price: number | null | undefined) =>
      chgCls(
        price != null && d?.prevClose != null ? price - d.prevClose : null,
      );
    return (
      <tr key={label}>
        <td style={{ color: "var(--dim)", fontSize: 12 }}>{label}</td>
        <td className="r num">
          {bid?.lots != null ? fmtInt(bid.lots) : "—"}
          {bar(bid?.lots, "bid")}
        </td>
        <td className={`r num ${priceCls(bid?.price)}`} style={{ fontWeight: 700 }}>
          {bid?.price != null ? fmtPrice(bid.price) : "—"}
        </td>
        <td className={`num ${priceCls(ask?.price)}`} style={{ fontWeight: 700 }}>
          {ask?.price != null ? fmtPrice(ask.price) : "—"}
        </td>
        <td className="num">
          {bar(ask?.lots, "ask")}
          {ask?.lots != null ? fmtInt(ask.lots) : "—"}
        </td>
      </tr>
    );
  };

  return (
    <section className="card" aria-label="上下五檔委買委賣">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "4px 14px",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <h3 style={{ margin: 0 }}>上下五檔委買委賣</h3>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <ModeToggle mode={mode} onChange={setMode} label="五檔即時或歷史" />
          <span style={{ fontSize: 11, color: "var(--dim)" }}>單位：張</span>
        </div>
      </div>
      <p className="sub" style={{ fontSize: 11 }}>
        {d && d.ok
          ? `${ORDER_BOOK_STATUS_LABEL[d.status]}・來源：${d.sourceLabel} MIS・資料時間 ${d.date ?? ""} ${d.dataTime ?? ""}${
              d.delaySec != null ? `・延遲約 ${d.delaySec} 秒` : ""
            }${mode === "live" ? "・約每 15 秒自動更新" : ""}${
              d.capturedAt
                ? `・快照擷取於 ${new Date(d.capturedAt).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false })}`
                : ""
            }`
          : "來源：證交所 MIS（Yahoo 無五檔資料）"}
      </p>

      {mode === "history" && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
          <label htmlFor="order-book-date" style={{ fontSize: 13 }}>
            交易日
          </label>
          {d && d.snapshotDates.length > 0 ? (
            <select
              id="order-book-date"
              aria-label="選擇歷史五檔交易日"
              value={histDate || d.date || d.snapshotDates[0] || ""}
              onChange={(e) => setHistDate(e.target.value)}
            >
              {d.snapshotDates.map((date) => (
                <option key={date} value={date}>
                  {date}
                </option>
              ))}
            </select>
          ) : (
            <span style={{ fontSize: 12.5, color: "var(--dim)" }}>
              尚無快照日期可選
            </span>
          )}
          <span style={{ fontSize: 11, color: "var(--dim)" }}>
            證交所無公開歷史五檔，本站自 2026-12-12 起每日收盤後累積快照
          </span>
        </div>
      )}

      {q.isPending && <p style={{ fontSize: 14 }}>五檔資料載入中…</p>}

      {(q.isError || (d && !d.ok)) && (
        <>
          <p style={{ fontSize: 14 }}>
            {d && !d.ok ? d.message : "五檔資料載入失敗，請重新載入。"}
          </p>
          <button
            type="button"
            className="refresh-btn"
            disabled={q.isFetching}
            onClick={() => q.refetch()}
          >
            {q.isFetching ? "重新載入中…" : "重新載入五檔資料"}
          </button>
        </>
      )}

      {d && d.ok && (
        <>
          <table className="mini order-book">
            <thead>
              <tr>
                <th>檔位</th>
                <th className="r" style={{ color: "var(--up)" }}>買量</th>
                <th className="r" style={{ color: "var(--up)" }}>委買價</th>
                <th style={{ color: "var(--down)" }}>委賣價</th>
                <th style={{ color: "var(--down)" }}>賣量</th>
              </tr>
            </thead>
            <tbody>
              {[0, 1, 2, 3, 4].map((i) =>
                levelRow(`買${i + 1}／賣${i + 1}`, d.bids[i], d.asks[i]),
              )}
            </tbody>
          </table>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "2px 22px",
              marginTop: 8,
              fontSize: 13.5,
            }}
          >
            <span className="up num" style={{ fontWeight: 700, whiteSpace: "nowrap" }}>
              委買總量：{d.bidTotalLots != null ? `${fmtInt(d.bidTotalLots)} 張` : "—"}
            </span>
            <span className="down num" style={{ fontWeight: 700, whiteSpace: "nowrap" }}>
              委賣總量：{d.askTotalLots != null ? `${fmtInt(d.askTotalLots)} 張` : "—"}
            </span>
            {d.lastPrice != null && (
              <span style={{ color: "var(--dim)", fontSize: 12 }}>
                最新成交 {fmtPrice(d.lastPrice)}
                {d.prevClose != null ? `・前收 ${fmtPrice(d.prevClose)}` : ""}
              </span>
            )}
          </div>
          <p style={{ fontSize: 10.5, color: "var(--dim)", margin: "6px 0 0" }}>
            價位顏色對前收；量柱長度對五檔中最大量。證交所 MIS
            為約 5 秒一筆的快照（非逐筆），資料時間與延遲如上標示
            {d.status === "closed_today" || d.status === "prev_close"
              ? "；目前顯示的是收盤後最後一筆五檔"
              : ""}
            。
            {d.fellBack && d.fallbackReason
              ? `本次來源已切換備援：${d.fallbackReason}。`
              : ""}
          </p>
        </>
      )}
    </section>
  );
}
