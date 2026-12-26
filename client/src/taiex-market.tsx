import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { arrow, chgCls, fmtInt, fmtPct, fmtPrice } from "./shared";
import { TW_SESSION_CLOSE_MIN, TW_SESSION_OPEN_MIN } from "../../server/src/shared/constants";
import { STALE, qk } from "./query-keys";

// 市場頁「大盤」組 (added 2026-12-21, user request after comparing
// with 存股 App max's 市場 page): 加權分時主圖 + 大盤 W/M 型態回放
// 驗證， behind one functional-group button like every other market
// group, with its own second switch layer inside （分時主圖 /
// W·M 型態 / 回放驗證 — one shown at a time, per the user's
// 功能分類按鈕切換 preference).
//
// 分時主圖： minute closes against the previous close — red above
// the baseline, green below, high/low tags, time axis, blue
// per-minute traded-VALUE bars （成交金額， NT$ 億） underneath.
// Today's session (price + bars) comes from TWSE MIS
// getChartOhlcStatis t00 (user request 2026-12-21 「量柱也接
// MIS」); Yahoo ^TWII 1-minute closes are only the
// non-trading-hours fallback (they lag intraday). The server
// verifies the bars add up to MIS's cumulative value and belong to
// the plotted session, otherwise volumeBars is empty and the card
// states why instead of faking a volume panel; priceSource labels
// which source the line came from.
//
// W/M 型態 is a new judgment: it only gets a live 型態卡 for a
// direction whose historical replay passes the pre-registered gate
// (server: getTaiexWmReplay). A direction that fails shows no live
// pattern call — only the 回放驗證 numbers and the gate verdict.
// 櫃買 has no long historical series wired in, so W/M is 加權 only
// and the page states that.

type Intraday = ApiResponse<typeof api, "getTaiexIntraday">;
type Replay = ApiResponse<typeof api, "getTaiexWmReplay">;
type KindRow = Replay["kinds"][number];
type Current = NonNullable<Replay["current"]>;

const SESSION_START = TW_SESSION_OPEN_MIN;
const SESSION_END = TW_SESSION_CLOSE_MIN;
const X_TICKS = [540, 600, 660, 720, 780, 810];

function tickLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function fetchedLabel(iso: string): string {
  return new Date(iso).toLocaleString("zh-TW", {
    timeZone: "Asia/Taipei",
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/* ---------- 分時主圖 ---------- */

function TaiexIntradayChart({ data }: { data: Intraday }) {
  const W = 720;
  const padL = 86;
  const padR = 14;
  const padT = 30;
  const padB = 32;
  const plotW = W - padL - padR;
  // Blue MIS traded-value bars share the time axis under the price
  // plot; without bars the chart keeps its original height (no
  // empty panel). MIS bars are end-labelled minutes, so with bars
  // the axis extends one minute past 13:30 for a possible 13:31
  // closing-auction bar.
  const volBars = data.volumeBars;
  const hasVol = volBars.length > 0;
  const priceH = hasVol ? 330 : 368;
  const volGap = 28;
  const volH = 92;
  const volTop = padT + priceH + volGap;
  const volBottom = volTop + volH;
  const volMax = hasVol ? Math.max(...volBars.map((b) => b.valueYi)) : 0;
  const H = padT + priceH + (hasVol ? volGap + volH : 0) + padB;
  const plotH = priceH;
  const axisEnd = hasVol ? SESSION_END + 1 : SESSION_END;

  const geom = useMemo(() => {
    const points = data.points;
    if (points.length < 2) return null;
    const x = (minutes: number) =>
      padL + ((minutes - SESSION_START) / (axisEnd - SESSION_START)) * plotW;
    const prices = points.map((p) => p.price);
    const hi = data.high ?? Math.max(...prices);
    const lo = data.low ?? Math.min(...prices);
    const base = data.prevClose;
    // Symmetric domain around the baseline (like the reference
    // app) so red/green areas are visually comparable; without a
    // baseline, frame the session range.
    let yMin: number;
    let yMax: number;
    if (base != null) {
      const span = Math.max(Math.abs(hi - base), Math.abs(lo - base), base * 0.002) * 1.18;
      yMin = base - span;
      yMax = base + span;
    } else {
      const span = Math.max(hi - lo, hi * 0.004);
      yMin = lo - span * 0.12;
      yMax = hi + span * 0.12;
    }
    const y = (v: number) => padT + (1 - (v - yMin) / (yMax - yMin)) * plotH;

    // Split the polyline at baseline crossings so each run can be
    // stroked/filled red (above) or green (below).
    type Pt = { x: number; y: number; above: boolean };
    const runs: Pt[][] = [];
    if (base != null) {
      let run: Pt[] = [];
      const pushPt = (px: number, py: number, above: boolean) => {
        run.push({ x: px, y: py, above });
      };
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (!p) continue;
        const above = p.price >= base;
        const prev = points[i - 1];
        if (prev && (prev.price >= base) !== above && prev.price !== p.price) {
          const t = (base - prev.price) / (p.price - prev.price);
          const crossMin = prev.minutes + t * (p.minutes - prev.minutes);
          pushPt(x(crossMin), y(base), prev.price >= base);
          runs.push(run);
          run = [{ x: x(crossMin), y: y(base), above }];
        }
        pushPt(x(p.minutes), y(p.price), above);
      }
      if (run.length > 0) runs.push(run);
    } else {
      runs.push(
        points.map((p) => ({ x: x(p.minutes), y: y(p.price), above: true })),
      );
    }
    const minuteOf = (hm: string | null, fallback: number) => {
      if (!hm) return fallback;
      const [h = 0, m = 0] = hm.split(":").map(Number);
      return h * 60 + m;
    };
    const firstPt = points[0];
    const highMin = minuteOf(
      data.highTime,
      firstPt
        ? points.reduce((a, p) => (p.price > a.price ? p : a), firstPt).minutes
        : SESSION_START,
    );
    const lowMin = minuteOf(
      data.lowTime,
      firstPt
        ? points.reduce((a, p) => (p.price < a.price ? p : a), firstPt).minutes
        : SESSION_START,
    );
    return { x, y, yMin, yMax, base, runs, hi, lo, highMin, lowMin };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  if (!geom) return null;
  const { x, y, base, runs, hi, lo, highMin, lowMin } = geom;
  const baseY = base != null ? y(base) : padT + plotH;
  const gridVals =
    base != null
      ? [geom.yMax, base + (geom.yMax - base) / 2, base, base - (base - geom.yMin) / 2, geom.yMin]
      : [geom.yMax, (geom.yMax + geom.yMin) / 2, geom.yMin];

  const tag = (
    cx: number,
    cy: number,
    text: string,
    fill: string,
    above: boolean,
  ) => {
    const w = Math.max(74, text.length * 8.4);
    const tx = Math.min(Math.max(cx - w / 2, padL), W - padR - w);
    const ty = above
      ? Math.max(cy - 30, 2)
      : Math.min(cy + 10, padT + priceH - 22);
    return (
      <g>
        <rect x={tx} y={ty} width={w} height={21} rx={5} fill={fill} />
        <text
          x={tx + w / 2}
          y={ty + 15}
          fontSize={12.5}
          fontWeight={800}
          fill="#fff"
          textAnchor="middle"
        >
          {text}
        </text>
      </g>
    );
  };

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block" }}
      role="img"
      aria-label={`加權指數${data.isToday ? "今日" : `最近交易日 ${data.date ?? ""}`}分時走勢圖，最新 ${data.latest != null ? fmtPrice(data.latest) : "—"} 點，漲跌幅 ${fmtPct(data.changePct)}，昨收 ${base != null ? fmtPrice(base) : "—"}，盤中最高 ${fmtPrice(hi)}、最低 ${fmtPrice(lo)}${hasVol ? `，下方藍柱為證交所 MIS 每分鐘成交金額（億元），累計成交金額 ${data.volumeTotalYi != null ? `${fmtInt(data.volumeTotalYi)} 億元` : "未取得"}` : `，${data.volumeMessage}`}`}
    >
      {gridVals.map((v, i) => (
        <g key={i}>
          <line
            x1={padL}
            x2={W - padR}
            y1={y(v)}
            y2={y(v)}
            stroke="var(--line-soft)"
            strokeWidth={1}
          />
          <text
            x={padL - 6}
            y={y(v) + 4}
            fontSize={11}
            fill={
              base != null && v > base
                ? "var(--up)"
                : base != null && v < base
                  ? "var(--down)"
                  : "var(--dim)"
            }
            textAnchor="end"
          >
            {fmtInt(v)}
          </text>
        </g>
      ))}
      {runs.map((run, i) => {
        const above = run[0]?.above ?? true;
        const color = base == null ? "var(--accent)" : above ? "var(--up)" : "var(--down)";
        const line = run
          .map((p, j) => `${j === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
          .join(" ");
        const first = run[0];
        const last = run[run.length - 1];
        if (!first || !last) return null;
        const area = `${line} L${last.x.toFixed(1)},${baseY.toFixed(1)} L${first.x.toFixed(1)},${baseY.toFixed(1)} Z`;
        return (
          <g key={i}>
            <path d={area} fill={color} opacity={0.16} stroke="none" />
            <path d={line} fill="none" stroke={color} strokeWidth={1.9} />
          </g>
        );
      })}
      {base != null && (
        <>
          <line
            x1={padL}
            x2={W - padR}
            y1={baseY}
            y2={baseY}
            stroke="var(--gold)"
            strokeWidth={1.6}
          />
          <rect x={2} y={baseY - 11} width={78} height={22} rx={5} fill="var(--gold)" />
          <text
            x={41}
            y={baseY + 4.5}
            fontSize={12.5}
            fontWeight={900}
            fill="#3a2c05"
            textAnchor="middle"
          >
            {fmtPrice(base)}
          </text>
        </>
      )}
      {tag(x(highMin), y(hi), fmtPrice(hi), "var(--up)", true)}
      {lo !== hi && tag(x(lowMin), y(lo), fmtPrice(lo), "var(--down)", false)}
      {hasVol && (
        <g>
          <text x={padL} y={volTop - 9} fontSize={11.5} fill="var(--dim)">
            成交金額（億元／分鐘）・證交所 MIS
          </text>
          <text
            x={padL - 6}
            y={volTop + 11}
            fontSize={11}
            fill="var(--accent)"
            textAnchor="end"
          >
            {fmtInt(volMax)}億
          </text>
          <line
            x1={padL}
            x2={W - padR}
            y1={volBottom}
            y2={volBottom}
            stroke="var(--line-soft)"
            strokeWidth={1}
          />
          {volBars.map((b) => {
            const h = volMax > 0 ? (b.valueYi / volMax) * volH : 0;
            const w = Math.max(1.2, (plotW / (axisEnd - SESSION_START)) * 0.72);
            return (
              <rect
                key={b.minutes}
                x={x(b.minutes - 0.5) - w / 2}
                y={volBottom - h}
                width={w}
                height={h}
                fill="var(--accent)"
                opacity={b.partial ? 0.38 : 0.78}
              >
                <title>
                  {`${b.time} 成交金額 ${fmtPrice(b.valueYi)} 億元${b.partial ? "（進行中分鐘，未定案）" : ""}`}
                </title>
              </rect>
            );
          })}
        </g>
      )}
      {X_TICKS.map((t) => (
        <text
          key={t}
          x={x(t)}
          y={H - 8}
          fontSize={11.5}
          fill="var(--dim)"
          textAnchor={t === SESSION_END ? "end" : t === SESSION_START ? "start" : "middle"}
        >
          {tickLabel(t)}
        </text>
      ))}
    </svg>
  );
}

function IntradaySection() {
  const q = useQuery({
    queryKey: qk.taiexIntraday(),
    queryFn: () => api.getTaiexIntraday({}),
    refetchInterval: 60 * 1000,
  });
  const d = q.data;
  return (
    <section className="card" aria-label="加權指數分時主圖">
      <h2>加權指數・分時主圖</h2>
      <p className="sub">
        {d && d.ok
          ? `${d.isToday ? "今日" : `最近交易日 ${d.date ?? ""}（非交易時段顯示最後一場）`}・價格線：${d.priceSource}・量柱：證交所 MIS 每分鐘成交金額${d.latestTime ? `・最新 ${d.latestTime}` : ""}・抓取 ${fetchedLabel(d.fetchedAt)}・約每分鐘自動更新`
          : "價格線：證交所 MIS 分時（今日）／Yahoo ^TWII 1 分鐘線（非交易時段備援）・量柱：證交所 MIS 每分鐘成交金額"}
      </p>
      {q.isPending && <p style={{ fontSize: 14 }}>分時資料載入中…</p>}
      {(q.isError || (d && !d.ok)) && (
        <>
          <p style={{ fontSize: 14 }}>
            {d && !d.ok ? d.message : "分時資料載入失敗，請重新載入。"}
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
            <span
              className={`num ${chgCls(d.changePct)}`}
              style={{ fontSize: 27, fontWeight: 900 }}
            >
              {d.latest != null ? fmtPrice(d.latest) : "—"}
            </span>
            <span
              className={`num ${chgCls(d.changePct)}`}
              style={{ fontSize: 16, fontWeight: 700 }}
            >
              {arrow(d.changePct)}
              {d.change != null ? `${d.change > 0 ? "+" : ""}${fmtPrice(d.change)}` : "—"}（
              {fmtPct(d.changePct)}）
            </span>
            <span style={{ fontSize: 12, color: "var(--dim)" }}>
              開 {d.open != null ? fmtPrice(d.open) : "—"}・高{" "}
              {d.high != null ? fmtPrice(d.high) : "—"}
              {d.highTime ? `（${d.highTime}）` : ""}・低{" "}
              {d.low != null ? fmtPrice(d.low) : "—"}
              {d.lowTime ? `（${d.lowTime}）` : ""}・昨收{" "}
              {d.prevClose != null ? fmtPrice(d.prevClose) : "—"}
              {d.volumeTotalYi != null
                ? `・累計成交金額 ${fmtInt(d.volumeTotalYi)} 億元（MIS）`
                : ""}
            </span>
            <button
              type="button"
              className="linklike"
              style={{
                background: "none",
                border: "none",
                padding: 0,
                cursor: "pointer",
                fontSize: 12,
                minHeight: 0,
              }}
              onClick={() => q.refetch()}
              disabled={q.isFetching}
            >
              {q.isFetching ? "更新中…" : "重新整理"}
            </button>
          </div>
          <TaiexIntradayChart data={d} />
          <p style={{ fontSize: 11, color: "var(--dim)", margin: "4px 0 0", lineHeight: 1.7 }}>
            以昨收{d.prevClose != null ? ` ${fmtPrice(d.prevClose)}` : ""}為基準（左側金色標籤
            {d.prevCloseSource ? `，來源：${d.prevCloseSource}` : ""}
            ），上方紅色、下方綠色；紅／綠標籤為盤中最高／最低點。
            {d.volumeBars.length > 0
              ? `下方藍柱為證交所 MIS 每分鐘成交金額（億元，不是成交股數；每根標示該分鐘結束時間，09:01 那根含開盤集合競價所以特別高${d.volumeBars.some((b) => b.partial) ? "；最後一根淡色為進行中分鐘，金額未定案" : ""}）。${d.volumeMessage.includes("快取") ? d.volumeMessage : ""}`
              : d.volumeMessage}
            只畫來源實際回傳的分鐘，不補造價格與量柱。
          </p>
        </>
      )}
    </section>
  );
}

/* ---------- W/M 型態卡（過門檻才顯示） ---------- */

const STATE_LABEL: Record<Current["state"], string> = {
  forming: "雛形形成中・第二極值未確認",
  pending: "雛形出現・待確認",
  confirmed: "已確認（收盤破頸線）",
  invalidated: "已失效（收盤破極值外側）",
};

function WmChart({ data }: { data: Replay }) {
  const W = 720;
  const H = 280;
  const padL = 8;
  const padR = 66;
  const padT = 20;
  const padB = 26;
  const bars = data.chart;
  const model = useMemo(() => {
    if (bars.length < 2) return null;
    const values = bars.map((b) => b.close);
    if (data.current) values.push(data.current.neckline);
    let min = Math.min(...values);
    let max = Math.max(...values);
    const span = max - min || 1;
    min -= span * 0.07;
    max += span * 0.07;
    const x = (i: number) => padL + (i / (bars.length - 1)) * (W - padL - padR);
    const y = (v: number) => padT + (1 - (v - min) / (max - min)) * (H - padT - padB);
    const idxByDate = new Map(bars.map((b, i) => [b.date, i]));
    const pivotPts = data.chartPivots
      .map((p) => {
        const i = idxByDate.get(p.date);
        return i == null ? null : { x: x(i), y: y(p.close), p };
      })
      .filter((v): v is NonNullable<typeof v> => v != null);
    return {
      min,
      max,
      x,
      y,
      line: bars.map((b, i) => `${x(i).toFixed(1)},${y(b.close).toFixed(1)}`).join(" "),
      pivotPts,
      first: bars[0],
      last: bars[bars.length - 1],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  if (!model || !model.first || !model.last) return null;
  const { y } = model;
  const cur = data.current;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block" }}
      role="img"
      aria-label={`加權指數日線收盤圖，${model.first.date} 至 ${model.last.date}，最新 ${fmtPrice(model.last.close)} 點${cur ? `，${cur.kind === "W" ? "W 底" : "M 頭"}頸線 ${fmtPrice(cur.neckline)}` : ""}`}
    >
      {[model.max, (model.max + model.min) / 2, model.min].map((v, i) => (
        <g key={i}>
          <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="var(--line-soft)" strokeWidth={1} />
          <text x={W - padR + 6} y={y(v) + 4} fontSize={11} fill="var(--dim)">
            {fmtInt(v)}
          </text>
        </g>
      ))}
      {cur && (
        <g>
          <line
            x1={padL}
            x2={W - padR}
            y1={y(cur.neckline)}
            y2={y(cur.neckline)}
            stroke="var(--gold)"
            strokeWidth={1.6}
            strokeDasharray="6 4"
          />
          <text x={padL + 2} y={y(cur.neckline) - 5} fontSize={11.5} fontWeight={700} fill="var(--gold-ink)">
            頸線 {fmtPrice(cur.neckline)}（{cur.necklineDate}）
          </text>
        </g>
      )}
      <polyline points={model.line} fill="none" stroke="var(--accent)" strokeWidth={2} />
      {model.pivotPts.length > 1 && (
        <polyline
          points={model.pivotPts.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ")}
          fill="none"
          stroke="var(--navy-2)"
          strokeWidth={1.3}
          opacity={0.5}
        />
      )}
      {model.pivotPts.map((pt, i) => (
        <circle
          key={`${pt.p.date}-${i}`}
          cx={pt.x}
          cy={pt.y}
          r={3.6}
          fill={pt.p.kind === "high" ? "var(--up)" : "var(--down)"}
          stroke="var(--surface)"
          strokeWidth={1.4}
          opacity={pt.p.confirmed ? 1 : 0.55}
        />
      ))}
      <text x={padL} y={H - 6} fontSize={11} fill="var(--dim)">
        {model.first.date}
      </text>
      <text x={W - padR} y={H - 6} fontSize={11} textAnchor="end" fill="var(--dim)">
        {model.last.date}
      </text>
    </svg>
  );
}

function PatternSection({ data }: { data: Replay }) {
  const cur = data.current;
  const passedKinds = data.kinds.filter((k) => k.gatePassed).map((k) => k.kind);
  const curPassed = cur != null && passedKinds.includes(cur.kind);
  return (
    <section className="card" aria-label="大盤型態分析">
      <h2>大盤型態分析：W 底還是 M 頭？</h2>
      <p className="sub">
        加權指數日 K 資料至 {data.toDate ?? "—"}（盤後更新；證交所 MI_5MINS_HIST）・櫃買缺長歷史序列，型態判讀先不做，只做加權
      </p>
      {!cur && (
        <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
          目前沒有進行中的 W 底／M 頭雛形（最近的轉折結構未符合雙極值幾何，或已確認／失效超過
          20 個交易日）。回放驗證通過的方向：
          {passedKinds.length > 0
            ? passedKinds.map((k) => (k === "W" ? "W 底" : "M 頭")).join("、")
            : "無"}
          ；有新雛形出現時這裡才會顯示判讀。
        </p>
      )}
      {cur && !curPassed && (
        <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
          目前轉折結構出現{cur.kind === "W" ? " W 底" : " M 頭"}
          幾何，但該方向歷史回放未過上線門檻（見「回放驗證」），依規則不上型態判讀，只顯示驗證數字。
        </p>
      )}
      {cur && curPassed && (
        <>
          <p
            style={{
              fontSize: 24,
              fontWeight: 900,
              margin: "2px 0 6px",
              color: cur.kind === "W" ? "var(--up)" : "var(--down)",
            }}
          >
            {cur.kind === "W" ? "W 底" : "M 頭"}・{STATE_LABEL[cur.state]}
          </p>
          <p style={{ fontSize: 14.5, lineHeight: 1.85, margin: "0 0 8px" }}>
            加權指數{cur.kind === "W" ? "偏向 W 底（雙重底）" : "偏向 M 頭（雙重頂）"}：兩個
            {cur.kind === "W" ? "低點" : "高點"} {fmtPrice(cur.extreme1)}（{cur.extreme1Date}）與{" "}
            {fmtPrice(cur.extreme2)}（{cur.extreme2Date}）相近（差距 {cur.gapPct}%），頸線{" "}
            {fmtPrice(cur.neckline)}（{cur.necklineDate}）；最新收盤 {fmtPrice(cur.latestClose)}（
            {cur.latestDate}）距頸線 {fmtPct(cur.distToNecklinePct)}、距失效價{" "}
            {fmtPct(cur.distToInvalidationPct)}。
            {cur.state === "forming" &&
              `第二${cur.kind === "W" ? "低點" : "高點"}尚未被反向 3.5% 收盤確認，雛形還不算出現；確認前若再破極值，幾何會重算。`}
            {cur.state === "pending" &&
              `雛形已於 ${cur.signalDate ?? "—"} 出現（第二極值被反向 3.5% 確認）；收盤${cur.kind === "W" ? "突破" : "跌破"}頸線才算確認，收盤${cur.kind === "W" ? "跌破兩低點較低者" : "突破兩高點較高者"}則失效。`}
            {(cur.state === "confirmed" || cur.state === "invalidated") &&
              `已於 ${cur.resolvedDate ?? "—"} ${cur.state === "confirmed" ? "確認" : "失效"}。`}
          </p>
          <WmChart data={data} />
          <p style={{ fontSize: 11, color: "var(--dim)", margin: "4px 0 0", lineHeight: 1.7 }}>
            藍線日收盤、圓點為道氏次級轉折（收盤 zigzag 3.5%，紅高綠低，半透明為進行中），金色虛線為頸線。此判讀已通過歷史回放門檻（見「回放驗證」），但型態是機率不是保證；買賣最終由你決定。
          </p>
        </>
      )}
    </section>
  );
}

/* ---------- 回放驗證 ---------- */

function KindTable({ row }: { row: KindRow }) {
  const name = row.kind === "W" ? "W 底（雙重底）" : "M 頭（雙重頂）";
  return (
    <div style={{ marginBottom: 18 }}>
      <h3>
        {name}{" "}
        <span className={row.gatePassed ? "tag bad" : "tag mid"}>
          {row.gatePassed ? "回放過門檻・可上型態卡" : "回放未過門檻・不上型態卡"}
        </span>
      </h3>
      <p className="kv" style={{ margin: "0 0 6px" }}>
        雛形出現 {row.signals} 次；60 日內確認 {row.confirmed}、失效 {row.invalidated}、未定{" "}
        {row.unresolved}
        {row.medianConfirmSessions != null
          ? `；確認所需中位 ${row.medianConfirmSessions} 個交易日`
          : ""}
        。
      </p>
      <div style={{ overflowX: "auto" }}>
        <table className="mini">
          <thead>
            <tr>
              <th>雛形後前瞻</th>
              <th className="r">樣本</th>
              <th className="r">中位報酬</th>
              <th className="r">方向勝率</th>
              <th className="r">基準中位</th>
            </tr>
          </thead>
          <tbody>
            {row.horizons.map((h) => (
              <tr key={h.sessions}>
                <td>{h.sessions} 日</td>
                <td className="r num">{h.stats.n}</td>
                <td className={`r num ${chgCls(h.stats.medianPct)}`} style={{ fontWeight: 800 }}>
                  {fmtPct(h.stats.medianPct)}
                </td>
                <td className="r num">
                  {h.stats.winRatePct != null ? `${h.stats.winRatePct}%` : "—"}
                </td>
                <td className="r num">{fmtPct(h.baselineMedianPct)}</td>
              </tr>
            ))}
            <tr>
              <td>確認後 60 日</td>
              <td className="r num">{row.afterConfirm60.n}</td>
              <td className={`r num ${chgCls(row.afterConfirm60.medianPct)}`} style={{ fontWeight: 800 }}>
                {fmtPct(row.afterConfirm60.medianPct)}
              </td>
              <td className="r num">
                {row.afterConfirm60.winRatePct != null ? `${row.afterConfirm60.winRatePct}%` : "—"}
              </td>
              <td className="r num">—</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p style={{ fontSize: 12.5, color: "var(--dim)", lineHeight: 1.75, margin: "6px 0 0" }}>
        {row.horizons
          .map(
            (h) =>
              `${h.sessions} 日分布：平均 ${fmtPct(h.stats.meanPct)}、p25 ${fmtPct(h.stats.p25Pct)}、p75 ${fmtPct(h.stats.p75Pct)}、最差 ${fmtPct(h.stats.worstPct)}`,
          )
          .join("；")}
        ；確認後 60 日平均 {fmtPct(row.afterConfirm60.meanPct)}、最差{" "}
        {fmtPct(row.afterConfirm60.worstPct)}。
      </p>
      <ul style={{ fontSize: 13, lineHeight: 1.75, paddingLeft: 18, margin: "8px 0 0" }}>
        {row.gateReasons.map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>
    </div>
  );
}

function ReplaySection({ data }: { data: Replay }) {
  return (
    <>
      <section className="card" aria-label="W M 型態回放驗證">
        <h2>W／M 型態・歷史回放驗證</h2>
        <p className="sub">
          加權指數 {data.fromDate ?? "—"} 至 {data.toDate ?? "—"}，共 {fmtInt(data.sessions)}{" "}
          個交易日（證交所 MI_5MINS_HIST，月份覆蓋 {data.monthsLoaded}/{data.monthsRequested}
          ）・抓取 {fetchedLabel(data.fetchedAt)}
        </p>
        {data.kinds.map((row) => (
          <KindTable key={row.kind} row={row} />
        ))}
        <p style={{ fontSize: 12.5, lineHeight: 1.8, margin: 0 }}>
          讀法：中位報酬與勝率要跟「基準中位」（同期間任意一天買進持有同天數的中位報酬）比——大盤長期向上，W
          底後上漲有一部分只是市場本身的漂移，贏過基準才算型態有增量資訊。確認後 60
          日是等收盤破頸線才進場的口徑，樣本只含已確認者。
        </p>
      </section>

      <section className="card" aria-label="最近訊號">
        <h3>最近 {data.recentSignals.length} 次雛形訊號</h3>
        <div style={{ overflowX: "auto" }}>
          <table className="mini">
            <thead>
              <tr>
                <th>型態</th>
                <th>雛形出現</th>
                <th className="r">雙極值／頸線</th>
                <th>結果</th>
                <th className="r">後 60 日</th>
              </tr>
            </thead>
            <tbody>
              {data.recentSignals.map((s, i) => (
                <tr key={`${s.signalDate}-${i}`}>
                  <td style={{ fontWeight: 800, color: s.kind === "W" ? "var(--up)" : "var(--down)" }}>
                    {s.kind === "W" ? "W 底" : "M 頭"}
                  </td>
                  <td className="num">{s.signalDate}</td>
                  <td className="r num" style={{ fontSize: 12 }}>
                    {fmtPrice(s.extreme1)}／{fmtPrice(s.extreme2)}
                    <br />
                    <span style={{ color: "var(--dim)", fontSize: 11 }}>
                      頸線 {fmtPrice(s.neckline)}
                    </span>
                  </td>
                  <td>
                    {s.outcome === "confirmed"
                      ? `確認 ${s.resolvedDate?.slice(2) ?? ""}`
                      : s.outcome === "invalidated"
                        ? `失效 ${s.resolvedDate?.slice(2) ?? ""}`
                        : "未定"}
                  </td>
                  <td className={`r num ${chgCls(s.fwd60Pct)}`} style={{ fontWeight: 700 }}>
                    {fmtPct(s.fwd60Pct)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card" aria-label="回放口徑與門檻">
        <h3>回放口徑與上線門檻（看數字前先定）</h3>
        <p style={{ fontSize: 13.5, lineHeight: 1.85, margin: 0 }}>
          轉折用道氏 zigzag <b>收盤轉折</b>、次級層 3.5%（與道氏工具同口徑；不用盤中高低，盤中尖峰沒守到收盤不算轉折）。
          型態幾何沿型態掃描 double_bottom：雙低（M 頭鏡像為雙高）相差 ≤3%、間隔 ≥10
          個交易日、中間反彈（回落）≥5%，中間極值即頸線。雛形出現日＝第二極值被反向 3.5%
          收盤確認當日（當下才知道的時點，無未來函數），前瞻報酬自該日收盤起算；同方向訊號間隔
          &lt;20 日去重。確認＝60 日內收盤破頸線，失效＝收盤破雙極值外側，先到者為準，皆未到為未定。
          上線門檻（預先訂定）：每方向 60 日樣本 ≥20、60
          日中位報酬方向正確且優於無條件基準中位、方向勝率 ≥55%；未過的方向不上型態判讀，只顯示本頁數字。
          櫃買指數缺長歷史序列，本驗證只做加權。歷史回放是樣本內統計，過門檻不保證未來有效。
        </p>
      </section>
    </>
  );
}

/* ---------- 大盤組 ---------- */

type TaiexTab = "intraday" | "pattern" | "replay";

export function TaiexMarketContent() {
  const [tab, setTab] = useState<TaiexTab>("intraday");
  const replayQ = useQuery({
    queryKey: qk.taiexWmReplay(),
    queryFn: () => api.getTaiexWmReplay({}),
    staleTime: STALE.static,
  });
  const replay = replayQ.data;
  // The 型態 tab exists only when at least one direction passed the
  // replay gate; until the replay loads (or if it fails) the tab is
  // absent rather than showing an unvalidated pattern call.
  const patternLive =
    replay?.ok === true && replay.kinds.some((k) => k.gatePassed);
  const tabs: Array<{ key: TaiexTab; label: string }> = [
    { key: "intraday", label: "分時主圖" },
    ...(patternLive ? [{ key: "pattern" as const, label: "W／M 型態" }] : []),
    { key: "replay", label: "W／M 回放驗證" },
  ];
  const activeTab: TaiexTab =
    tab === "pattern" && !patternLive ? "replay" : tab;

  return (
    <div>
      <div className="seg" role="group" aria-label="大盤分類" style={{ marginBottom: 12 }}>
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            className={activeTab === t.key ? "on" : ""}
            aria-pressed={activeTab === t.key}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {activeTab === "intraday" && <IntradaySection />}
      {activeTab !== "intraday" && (
        <>
          {replayQ.isPending && (
            <section className="card" aria-label="回放驗證載入中">
              <h2>W／M 型態・歷史回放驗證</h2>
              <p style={{ fontSize: 14 }}>
                正在讀加權指數 1999 年至今日線，跑 W 底／M 頭回放…
              </p>
            </section>
          )}
          {(replayQ.isError || (replay && !replay.ok)) && (
            <section className="card" aria-label="回放驗證">
              <h2>W／M 型態・歷史回放驗證</h2>
              <p style={{ fontSize: 14 }}>
                {replay && !replay.ok
                  ? replay.message
                  : "回放驗證資料載入失敗，請重新載入。"}
              </p>
              <button
                type="button"
                className="refresh-btn"
                disabled={replayQ.isFetching}
                onClick={() => replayQ.refetch()}
              >
                {replayQ.isFetching ? "重新載入中…" : "重新載入回放驗證"}
              </button>
            </section>
          )}
          {replay && replay.ok && activeTab === "pattern" && (
            <PatternSection data={replay} />
          )}
          {replay && replay.ok && activeTab === "replay" && (
            <ReplaySection data={replay} />
          )}
        </>
      )}
    </div>
  );
}
