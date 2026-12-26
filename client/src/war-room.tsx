// 台指期作戰室 page (added 2026-12-16): 即時面板 / 三維多空評分 /
// 綜合方向評分， plus batch 2 the same day: 關鍵價位雷達 /
// 今日操作劇本 / 最終交易策略 — one functional group at a time
// (user's standing UI preference). Every figure comes from
// getWarRoom, which maps only signals the Space already computes
// （八法 M1–M8、道氏、轉折通道、三大法人、AI研判五因子新聞情境
// ＋每日研判） onto a disclosed signed scale; 資料不足 is shown
// as-is. The futures panel's day leg is the TAIFEX daily report's
// 一般 row; the night leg prefers the Yahoo Taiwan 台指期近一
// (WTX&) live quote (user-approved 2026-12-22), then the TAIFEX
// MIS 盤後 quote, with the daily-report 盤後 row as settled
// fallback/comparison, flagged stale when a newer night session
// exists (2026-12-16 data fix — the panel states the night
// session's actual interval, quote timestamp, fallback reasons,
// the report date and the fetch time).
// Batch 2 gives concrete buy/sell direction, prices and contract
// counts (user lifted the no-advice rule 2026-12-16), labelled
// 買賣最終由使用者決定 and 新判斷先回放驗證、未過門檻不上線.
// Summary cards (2026-12-16, user-approved local relaxation of
// 一次只顯示一組 for this page only): entering the page (the
// default 即時面板 tab) shows one compact row of five one-line
// summary cards — 台指期報價 / 三維強度 / 綜合分數＋檔位 /
// 主要策略一句話 / 最近壓力・支撐 — each tapping through to
// its detail tab; the five tab buttons keep their place and
// behaviour, detail stays in the tabs, and the cards reuse the
// panelQuery / getWarRoom data already loaded (no new API, no
// figure recomputed differently).
// 轉折通道即時追蹤 (2026-12-16, user decision 「改成拆開放」): a
// sixth group holding only the channel's live half — 預設建議
// headline + flip triggers, 現在這一段, and a link to the 回測
// page's 「轉折通道分段明細」 (history). It reads getChannelTracking
// (channel-tracking.tsx), labelled as the channel's own stance, not
// the site-wide composite, so it is not confused with 最終交易策略.
// The existing five groups and the summary cards are untouched.

import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChannelLiveTab } from "./channel-tracking";
import { api, type ApiResponse } from "./api";
import { ScrollHint, arrow, chgCls, fmtInt, fmtPct, fmtPrice } from "./shared";
import { STALE, qk } from "./query-keys";

type WarRoom = ApiResponse<typeof api, "getWarRoom">;
type Dimension = WarRoom["dimensions"][number];
type Session = NonNullable<WarRoom["panel"]["day"]>;

type WarTab =
  | "panel"
  | "dimensions"
  | "radar"
  | "script"
  | "strategy"
  | "channel";

const DIR_LABEL: Record<string, string> = {
  up: "偏多",
  down: "偏空",
  flat: "中性",
};

function dirColor(direction: string | null | undefined): string {
  return direction === "up"
    ? "var(--up)"
    : direction === "down"
      ? "var(--down)"
      : "var(--dim)";
}

function fmtSignedScore(v: number | null | undefined): string {
  if (v == null) return "資料不足";
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(0)}`;
}

// 到秒；App 版到分鐘（fmtFetchedAtMinute），兩者勿混用。
function fmtFetchedAtSecond(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "待更新";
  const parts = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

function monthLabel(month: string | null): string {
  if (!month || month.length < 6) return month ?? "—";
  return `${month.slice(0, 4)}/${month.slice(4, 6)}`;
}

// Default session by Taipei clock: 15:00–05:00 is the night
// session window, otherwise the day session.
function defaultSession(): "day" | "night" {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Taipei",
      hour: "2-digit",
      hour12: false,
    }).format(new Date()),
  );
  return hour >= 15 || hour < 5 ? "night" : "day";
}

function SessionStats({
  leg,
  session,
}: {
  leg: Session;
  session: "day" | "night";
}) {
  const cells: Array<[string, string]> = [
    ["開盤", leg.open != null ? fmtPrice(leg.open) : "—"],
    ["最高", leg.high != null ? fmtPrice(leg.high) : "—"],
    ["最低", leg.low != null ? fmtPrice(leg.low) : "—"],
    ["最後成交", leg.last != null ? fmtPrice(leg.last) : "—"],
    // 夜盤（盤後）本身無結算價；settle 是漲跌對照的前一交易日
    // 日盤結算價，標籤明示，不留空白格。
    [
      session === "night" ? "對照結算（前一交易日日盤）" : "結算價",
      leg.settle != null ? fmtPrice(leg.settle) : "—",
    ],
    ["成交量（口）", leg.volume != null ? fmtInt(leg.volume) : "—"],
  ];
  return (
    <div className="stat-grid" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
      {cells.map(([label, value]) => (
        <div className="stat" key={label}>
          <div className="v num" style={{ fontSize: 17 }}>
            {value}
          </div>
          <div className="l">{label}</div>
        </div>
      ))}
    </div>
  );
}

function PanelTab({
  panel,
  session,
  setSession,
}: {
  panel: WarRoom["panel"];
  session: "day" | "night";
  setSession: (session: "day" | "night") => void;
}) {
  const leg = session === "day" ? panel.day : panel.night;
  const other = session === "day" ? panel.night : panel.day;

  if (!panel.ok) {
    return (
      <section className="card" aria-label="台指期面板">
        <h2>台指期面板</h2>
        <p className="sub">來源：{panel.source}</p>
        <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
          {panel.error ?? "台指期資料暫時無法取得"}
          。面板不以其他數字冒充台指期價格；請稍後按「重新整理」再試。
        </p>
        {panel.fallbackIndex && (
          <div className="stat-grid" style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
            <div className="stat">
              <div className="v num">{fmtPrice(panel.fallbackIndex.value)}</div>
              <div className="l">
                加權指數參考（{panel.fallbackIndex.date ?? "日期未取得"}）
              </div>
            </div>
            <div className="stat">
              <div className={`v num ${chgCls(panel.fallbackIndex.changePct)}`}>
                {arrow(panel.fallbackIndex.changePct)}
                {fmtPct(panel.fallbackIndex.changePct)}
              </div>
              <div className="l">{panel.fallbackIndex.source}</div>
            </div>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="card" aria-label="台指期面板">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "6px 12px",
        }}
      >
        <h2 style={{ margin: 0 }}>
          台指期 {monthLabel(panel.contractMonth)}
          <span style={{ color: "var(--dim)", fontSize: 13, fontWeight: 400 }}>
            {" "}
            近月・報表日期 {panel.dataDate ?? "—"}（日盤）
          </span>
        </h2>
        <span style={{ marginLeft: "auto" }}>
          <span className="seg compact" role="group" aria-label="日盤夜盤切換" style={{ marginBottom: 0 }}>
            <button
              type="button"
              className={session === "day" ? "on" : ""}
              aria-pressed={session === "day"}
              onClick={() => setSession("day")}
            >
              日盤
            </button>
            <button
              type="button"
              className={session === "night" ? "on" : ""}
              aria-pressed={session === "night"}
              onClick={() => setSession("night")}
            >
              夜盤
            </button>
          </span>
        </span>
      </div>
      <p className="sub" style={{ marginTop: 6 }}>
        來源：{panel.source}・共用市場快照 {fmtFetchedAtSecond(panel.snapshotAt ?? panel.fetchedAt)}（與日報／方法1／開盤前預估同一份）
        （台北時間）。日盤為期交所每日行情彙整；夜盤即時優先
        Yahoo 台灣站台指期近一（WTX&），抓不到改期交所 MIS
        盤後行情，再抓不到才用 DailyMarketReportFut
        已結算盤後列並明示缺因。
      </p>
      {panel.error && (
        <p style={{ fontSize: 13.5, lineHeight: 1.8, color: "var(--dim)" }}>
          {panel.error}
        </p>
      )}
      {panel.dayNote && (
        <p style={{ fontSize: 13.5, lineHeight: 1.8, margin: "2px 0 0", color: "var(--dim)" }}>
          {panel.dayNote}
        </p>
      )}
      {panel.nightSession && (
        <p
          style={{
            fontSize: 13.5,
            lineHeight: 1.8,
            margin: "2px 0 0",
            color: panel.nightSession.stale ? "var(--down)" : "var(--dim)",
            fontWeight: panel.nightSession.stale ? 600 : 400,
          }}
          role={panel.nightSession.stale ? "alert" : undefined}
        >
          {panel.nightSession.stale
            ? `⚠ 最新夜盤尚未公布／過期：${panel.nightSession.freshnessNote}`
            : panel.nightSession.freshnessNote}
          {panel.nightSession.fallbackNote
            ? `；${panel.nightSession.fallbackNote}`
            : ""}
        </p>
      )}

      {leg ? (
        <>
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "baseline",
              gap: "4px 16px",
              margin: "8px 0 4px",
            }}
          >
            <span className="num" style={{ fontSize: 40, lineHeight: 1.1 }}>
              {leg.last != null ? fmtPrice(leg.last) : "—"}
            </span>
            <span className={`num ${chgCls(leg.change)}`} style={{ fontSize: 19 }}>
              {arrow(leg.change)}
              {leg.change != null
                ? `${leg.change > 0 ? "+" : leg.change < 0 ? "−" : ""}${fmtPrice(Math.abs(leg.change))}`
                : "—"}{" "}
              （{fmtPct(leg.changePct)}）
            </span>
            <span style={{ color: "var(--dim)", fontSize: 12.5 }}>
              {session === "day"
                ? `日盤（${panel.dataDate ?? "報表日期未取得"}）`
                : (panel.nightSession?.label ?? "夜盤（盤後）")}
              ・{leg.changeBase}
            </span>
          </div>
          <SessionStats leg={leg} session={session} />
        </>
      ) : (
        <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
          {session === "day" ? "日盤" : "夜盤"}資料未取得（{session === "day" ? "期交所回傳無此時段列" : "即時來源與期交所已結算盤後列皆無此時段資料"}），不以其他時段數字代替。
        </p>
      )}

      <p style={{ fontSize: 13.5, lineHeight: 1.9, marginTop: 12 }}>
        日盤收 {panel.day?.last != null ? fmtPrice(panel.day.last) : "—"}
        （結算 {panel.day?.settle != null ? fmtPrice(panel.day.settle) : "—"}）・
        夜盤高 {panel.night?.high != null ? fmtPrice(panel.night.high) : "—"}／
        低 {panel.night?.low != null ? fmtPrice(panel.night.low) : "—"}・
        夜盤最後成交 {panel.night?.last != null ? fmtPrice(panel.night.last) : "—"}
        {panel.nightSession ? `（${panel.nightSession.label}）` : ""}・
        {session === "day" ? "夜盤" : "日盤"}成交量{" "}
        {other?.volume != null ? `${fmtInt(other.volume)} 口` : "—"}
      </p>
      {panel.nightSettled &&
        panel.nightSession &&
        panel.nightSettled.label !== panel.nightSession.label && (
          <p
            style={{
              fontSize: 13.5,
              lineHeight: 1.9,
              marginTop: 4,
              color: "var(--dim)",
            }}
          >
            已結算對照（{panel.nightSettled.source}）：
            {panel.nightSettled.label}收{" "}
            <span className="num">{fmtPrice(panel.nightSettled.last)}</span>
            （較前一交易日日盤結算{" "}
            <span className={`num ${chgCls(panel.nightSettled.changePct)}`}>
              {fmtPct(panel.nightSettled.changePct)}
            </span>
            ）。與上方即時夜盤為不同節次，勿混讀。
          </p>
        )}
    </section>
  );
}

function DimensionCard({ dim }: { dim: Dimension }) {
  const color = dirColor(dim.direction);
  return (
    <article
      style={{
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        background: "var(--surface)",
        padding: "14px 16px",
      }}
      aria-label={`${dim.label}評分`}
    >
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "baseline",
          gap: "4px 10px",
        }}
      >
        <strong style={{ fontSize: 16 }}>
          {dim.label}
          <span style={{ color: "var(--dim)", fontSize: 12.5, fontWeight: 400 }}>
            {" "}
            （{dim.weightPct}%）
          </span>
        </strong>
        <span style={{ marginLeft: "auto", textAlign: "right" }}>
          {dim.direction ? (
            <>
              <span className="num" style={{ fontSize: 22, color }}>
                {DIR_LABEL[dim.direction]} {dim.strength}
              </span>
              <span style={{ color: "var(--dim)", fontSize: 12.5 }}> /100</span>
            </>
          ) : (
            <span style={{ color: "var(--dim)" }}>資料不足</span>
          )}
        </span>
      </div>
      <div
        aria-hidden="true"
        style={{
          height: 8,
          borderRadius: 4,
          background: "var(--surface-2)",
          border: "1px solid var(--line-soft)",
          overflow: "hidden",
          margin: "8px 0",
        }}
      >
        {dim.strength != null && (
          <span
            style={{
              display: "block",
              height: "100%",
              width: `${Math.max(0, Math.min(100, dim.strength))}%`,
              background: color,
            }}
          />
        )}
      </div>
      <p style={{ fontSize: 12.5, color: "var(--dim)", margin: "0 0 10px" }}>
        有號分數 {fmtSignedScore(dim.score)}（−100～+100，強度＝絕對值）・
        信心度 {dim.confidence != null ? `${dim.confidence}%` : "—"}・
        資料覆蓋 {dim.coveragePct}%
      </p>
      <div style={{ display: "grid", gap: 8 }}>
        {dim.signals.map((s) => (
          <div
            key={s.label}
            style={{
              borderTop: "1px solid var(--line-soft)",
              paddingTop: 8,
              fontSize: 13,
              lineHeight: 1.65,
            }}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "2px 8px",
                alignItems: "baseline",
              }}
            >
              <strong>{s.label}</strong>
              <span style={{ color: "var(--dim)", fontSize: 12 }}>
                權重 {s.weight}%
              </span>
              <span
                className="num"
                style={{
                  marginLeft: "auto",
                  color:
                    s.score == null
                      ? "var(--dim)"
                      : s.score > 0
                        ? "var(--up)"
                        : s.score < 0
                          ? "var(--down)"
                          : "var(--dim)",
                }}
              >
                {fmtSignedScore(s.score)}
              </span>
            </div>
            <div>{s.value}</div>
            <div style={{ color: "var(--dim)", fontSize: 12 }}>
              {s.source}
              {s.date ? `・${s.date}` : ""}
            </div>
          </div>
        ))}
      </div>
    </article>
  );
}

function DimensionsTab({ data }: { data: WarRoom }) {
  return (
    <>
      <section className="card" aria-label="三維多空評分">
        <h2>三維多空評分</h2>
        <p className="sub">
          技術面 40%・籌碼面 35%・消息面 25%。每維先算 −100～+100
          有號分數（Σ 權重×訊號分數 ÷ Σ 有資料訊號權重），方向以 ±10
          為中性帶，顯示強度為分數絕對值（0–100）；信心度＝同向訊號權重占比 ×
          資料覆蓋率。訊號全部沿用 Space 既有計算：上漲機率換算為
          2×機率−100；方向型訊號（道氏、轉折通道）換算 ±60／0；方法1籌碼子訊號以其公開調整上限換算。方法2口訣是盤中情境文字、沒有單一盤前方向（與八法共識同一理由），不納入評分。
        </p>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(270px, 1fr))",
            gap: 14,
          }}
        >
          {data.dimensions.map((dim) => (
            <DimensionCard key={dim.key} dim={dim} />
          ))}
        </div>
      </section>
    </>
  );
}

function CompositeTab({ data }: { data: WarRoom }) {
  const composite = data.composite;
  if (!composite) {
    return (
      <section className="card" aria-label="綜合方向評分">
        <h2>綜合方向評分（加權指數・−100～+100）</h2>
        <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
          三維目前都沒有足夠資料可算綜合方向評分（加權指數・−100～+100），不以估算填補；各訊號的缺因見上方三維評分。
        </p>
      </section>
    );
  }
  const color =
    composite.score >= 20
      ? "var(--up)"
      : composite.score <= -20
        ? "var(--down)"
        : "var(--dim)";
  const markerPct = ((composite.score + 100) / 200) * 100;
  return (
    <section className="card" aria-label="綜合方向評分">
      <h2>綜合方向評分（加權指數・−100～+100）</h2>
      <p className="sub">{composite.formula}</p>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "baseline",
          gap: "4px 16px",
          margin: "6px 0 2px",
        }}
      >
        <span className="num" style={{ fontSize: 44, lineHeight: 1.1, color }}>
          {fmtSignedScore(composite.score)}
        </span>
        <span className="num" style={{ fontSize: 24, color }}>
          {composite.bandLabel}
        </span>
        <span className="tag mid">訊號一致性：{composite.consistencyLabel}</span>
      </div>
      <p style={{ fontSize: 12.5, color: "var(--dim)", margin: "0 0 14px" }}>
        一致性規則：三維方向一致＝高、兩維一致＝中、否則低。五檔門檻：強多
        ≥+60、偏多 +20～+59、震盪 −19～+19、偏空 −59～−20、強空 ≤−60。
        {composite.renormalized &&
          "目前有維度資料不足，綜合分數以其餘維度權重重新正規化計算。"}
      </p>

      <div aria-hidden="true" style={{ position: "relative", margin: "18px 2px 6px" }}>
        <div
          style={{
            height: 12,
            borderRadius: 6,
            background:
              "linear-gradient(to right, var(--down) 0%, var(--down) 20%, var(--surface-2) 40%, var(--surface-2) 60%, var(--up) 80%, var(--up) 100%)",
            border: "1px solid var(--line-soft)",
            opacity: 0.85,
          }}
        />
        <span
          style={{
            position: "absolute",
            left: `calc(${markerPct}% - 1px)`,
            top: -5,
            width: 2,
            height: 22,
            background: "var(--text)",
          }}
        />
      </div>
      <div
        aria-hidden="true"
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontSize: 12,
          color: "var(--dim)",
          marginBottom: 16,
        }}
      >
        <span>強空 −100</span>
        <span>偏空 −60</span>
        <span>震盪 0</span>
        <span>偏多 +60</span>
        <span>強多 +100</span>
      </div>

      <div style={{ display: "grid", gap: 8 }}>
        {data.dimensions.map((dim) => {
          const availWeight = data.dimensions
            .filter((d) => d.score != null)
            .reduce((sum, d) => sum + d.weightPct, 0);
          const effWeight =
            dim.score != null && availWeight > 0
              ? dim.weightPct / availWeight
              : dim.weightPct / 100;
          return (
          <div
            key={dim.key}
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "2px 10px",
              alignItems: "baseline",
              borderTop: "1px solid var(--line-soft)",
              paddingTop: 8,
              fontSize: 14,
            }}
          >
            <strong>
              {dim.label}（{dim.weightPct}%）
            </strong>
            <span style={{ color: dirColor(dim.direction) }}>
              {dim.direction
                ? `${DIR_LABEL[dim.direction]} ${dim.strength}/100`
                : "資料不足"}
            </span>
            <span className="num" style={{ marginLeft: "auto" }}>
              {dim.score != null
                ? `${effWeight.toFixed(2)} × ${fmtSignedScore(dim.score)} = ${fmtSignedScore(
                    Math.round(effWeight * dim.score * 10) / 10,
                  )}`
                : "未計入"}
            </span>
          </div>
          );
        })}
      </div>
      <p style={{ fontSize: 13, color: "var(--dim)", lineHeight: 1.8, marginTop: 14 }}>
        綜合方向評分（加權指數・−100～+100，與 AI研判逐檔個股綜合分數 0–100 不同對象、不同尺度）是既有訊號的加權彙整，用來看三維是否同向、強度多少；它不是新的預測模型，也沒有經過回測驗證，數字口徑與各訊號的原始定義都在「三維評分」逐項列明。
      </p>
    </section>
  );
}

function RadarTab({ data }: { data: WarRoom }) {
  const radar = data.radar;
  if (!radar.ok) {
    return (
      <section className="card" aria-label="關鍵價位雷達">
        <h2>關鍵價位雷達</h2>
        <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
          {radar.error ?? "關鍵價位資料不足"}。請稍後按「重新整理」再試。
        </p>
        <p className="sub">來源：{radar.source}</p>
      </section>
    );
  }
  const ref = radar.referencePrice ?? 0;
  let refInserted = false;
  const rows: Array<
    | { kind: "level"; level: (typeof radar.levels)[number] }
    | { kind: "ref" }
  > = [];
  for (const level of radar.levels) {
    if (!refInserted && level.price < ref) {
      rows.push({ kind: "ref" });
      refInserted = true;
    }
    rows.push({ kind: "level", level });
  }
  if (!refInserted) rows.push({ kind: "ref" });
  return (
    <section className="card" aria-label="關鍵價位雷達">
      <h2>關鍵價位雷達</h2>
      <p className="sub">
        參考價：{radar.referenceLabel}・{fmtPrice(ref)} 點。樞軸 R1–R3／S1–S3
        以 {radar.pivotBasisDate ?? "前一完成交易日"} 官方高低收計算（P＝(高＋低＋收)/3，R1＝2P−低、S1＝2P−高，餘類推）；其餘為
        Space 既有關鍵價（道氏前高前低與 52 週、轉折通道上下緣、均線）。{radar.basisLabel}。抓取時間{" "}
        {fmtFetchedAtSecond(radar.fetchedAt)}（台北時間）。
      </p>
      <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>{radar.summary}</p>
      <div style={{ display: "grid", gap: 0, marginTop: 8 }}>
        {rows.map((row) =>
          row.kind === "ref" ? (
            <div
              key="reference"
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "2px 10px",
                alignItems: "baseline",
                padding: "9px 12px",
                margin: "4px 0",
                borderRadius: "var(--radius-sm)",
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                fontSize: 14,
              }}
            >
              <strong>▶ 現價（參考）</strong>
              <span className="num" style={{ fontSize: 18 }}>
                {fmtPrice(ref)}
              </span>
              <span style={{ color: "var(--dim)", fontSize: 12.5 }}>
                {radar.referenceLabel}
              </span>
            </div>
          ) : (
            <div
              key={row.level.key}
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "2px 10px",
                alignItems: "baseline",
                borderTop: "1px solid var(--line-soft)",
                padding: "8px 2px",
                fontSize: 13.5,
              }}
            >
              <strong style={{ minWidth: 118 }}>{row.level.label}</strong>
              <span className="num" style={{ fontSize: 16 }}>
                {fmtPrice(row.level.price)}
              </span>
              {row.level.txPrice != null && (
                <span className="num" style={{ color: "var(--dim)", fontSize: 12.5 }}>
                  台指期換算 {fmtPrice(row.level.txPrice)}
                </span>
              )}
              <span
                className="num"
                style={{
                  marginLeft: "auto",
                  color:
                    row.level.position === "above"
                      ? "var(--up)"
                      : row.level.position === "below"
                        ? "var(--down)"
                        : "var(--dim)",
                }}
              >
                {row.level.position === "above"
                  ? `現價在下方・壓力 +${fmtPrice(row.level.distancePoints)} 點（+${row.level.distancePct}%）`
                  : row.level.position === "below"
                    ? `現價在上方・支撐 ${fmtPrice(row.level.distancePoints)} 點（${row.level.distancePct}%）`
                    : "現價附近"}
              </span>
              <span
                style={{
                  flexBasis: "100%",
                  color: "var(--dim)",
                  fontSize: 12,
                }}
              >
                {row.level.source}
                {row.level.date ? `・${row.level.date}` : ""}
              </span>
            </div>
          ),
        )}
      </div>
      <p style={{ fontSize: 12.5, color: "var(--dim)", lineHeight: 1.8, marginTop: 12 }}>
        來源：{radar.source}。價位皆為加權指數點位；台指期換算價＝指數價位＋基差，基差會隨盤中走勢變動，下單前請對照即時面板的台指期價。
      </p>
    </section>
  );
}

function BarsTable({
  title,
  bars,
}: {
  title: string;
  bars: WarRoom["intraday"]["bars15"];
}) {
  if (bars.length === 0) return null;
  return (
    <div style={{ overflowX: "auto" }}>
      <h3 style={{ fontSize: 14, margin: "14px 0 6px" }}>{title}</h3>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead>
          <tr style={{ color: "var(--dim)", textAlign: "right" }}>
            <th style={{ textAlign: "left", padding: "4px 6px" }}>時間</th>
            <th style={{ padding: "4px 6px" }}>開</th>
            <th style={{ padding: "4px 6px" }}>高</th>
            <th style={{ padding: "4px 6px" }}>低</th>
            <th style={{ padding: "4px 6px" }}>收</th>
          </tr>
        </thead>
        <tbody>
          {bars.map((b) => (
            <tr
              key={b.time}
              style={{ borderTop: "1px solid var(--line-soft)", textAlign: "right" }}
            >
              <td style={{ textAlign: "left", padding: "4px 6px" }}>{b.time}</td>
              <td className="num" style={{ padding: "4px 6px" }}>{fmtPrice(b.open)}</td>
              <td className="num" style={{ padding: "4px 6px" }}>{fmtPrice(b.high)}</td>
              <td className="num" style={{ padding: "4px 6px" }}>{fmtPrice(b.low)}</td>
              <td
                className="num"
                style={{
                  padding: "4px 6px",
                  color:
                    b.close > b.open
                      ? "var(--up)"
                      : b.close < b.open
                        ? "var(--down)"
                        : "var(--dim)",
                }}
              >
                {fmtPrice(b.close)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ScriptTab({ data }: { data: WarRoom }) {
  const intra = data.intraday;
  const dirOf = (d: string) =>
    d === "up" ? "var(--up)" : d === "down" ? "var(--down)" : "var(--dim)";
  return (
    <section className="card" aria-label="今日操作劇本">
      <h2>今日操作劇本（15 分判斷勢・5 分找訊號）</h2>
      <p className="sub">
        來源：{intra.source}。抓取時間 {fmtFetchedAtSecond(intra.fetchedAt)}
        （台北時間）。Yahoo 1 分鐘線為延遲行情，劇本價位請對照即時面板與你的看盤軟體再下單。
      </p>
      {!intra.ok ? (
        <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
          {intra.error ?? "盤中分鐘線未取得"}。15 分判勢與 5
          分訊號無資料、不估算；下方劇本僅依綜合方向與關鍵價位雷達對照（非盤中判勢），請稍後重新整理取得分鐘線後再對照盤中訊號。
        </p>
      ) : (
        <>
          <div
            className="stat-grid"
            style={{ gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))" }}
          >
            <div className="stat">
              <div className="v num" style={{ fontSize: 17 }}>
                {intra.latest != null ? fmtPrice(intra.latest) : "—"}
              </div>
              <div className="l">
                最新（{intra.date} {intra.latestTime}
                {intra.isToday ? "" : "・非今日"}）
              </div>
            </div>
            <div className="stat">
              <div className="v num" style={{ fontSize: 17 }}>
                {intra.dayHigh != null ? fmtPrice(intra.dayHigh) : "—"}／
                {intra.dayLow != null ? fmtPrice(intra.dayLow) : "—"}
              </div>
              <div className="l">當日高／低</div>
            </div>
            <div className="stat">
              <div className="v num" style={{ fontSize: 17 }}>
                {intra.prevClose != null ? fmtPrice(intra.prevClose) : "—"}
              </div>
              <div className="l">前收</div>
            </div>
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              gap: 14,
              marginTop: 12,
            }}
          >
            {[
              ["15 分鐘判勢", intra.trend15],
              ["5 分鐘訊號", intra.signal5],
            ].map(([title, read]) => {
              const r = read as typeof intra.trend15;
              return (
                <article
                  key={title as string}
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius-sm)",
                    padding: "12px 14px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
                    <strong>{title as string}</strong>
                    <span
                      style={{
                        marginLeft: "auto",
                        fontSize: 20,
                        color: dirOf(r.direction),
                      }}
                    >
                      {r.label}
                    </span>
                  </div>
                  <p style={{ fontSize: 13, lineHeight: 1.75, margin: "6px 0 0" }}>
                    {r.detail}
                  </p>
                </article>
              );
            })}
          </div>
          <BarsTable title="15 分鐘 K（最近 8 根）" bars={intra.bars15.slice(-8)} />
          <BarsTable title="5 分鐘 K（最近 12 根）" bars={intra.bars5.slice(-12)} />
        </>
      )}
        {intra.script.length > 0 ? (
          <div style={{ display: "grid", gap: 10, marginTop: 16 }}>
            {intra.script.map((line) => (
              <article
                key={line.title}
                style={{
                  borderTop: "1px solid var(--line-soft)",
                  paddingTop: 10,
                  fontSize: 14,
                  lineHeight: 1.8,
                }}
              >
                <strong>{line.title}</strong>
                {line.price != null && (
                  <span className="num" style={{ color: "var(--dim)", fontSize: 12.5 }}>
                    {" "}
                    指數 {fmtPrice(line.price)}
                    {line.txPrice != null
                      ? `・台指期換算 ${fmtPrice(line.txPrice)}`
                      : ""}
                  </span>
                )}
                <div style={{ color: "var(--dim)", fontSize: 13 }}>
                  {line.condition}
                </div>
                <div>{line.action}</div>
              </article>
            ))}
          </div>
        ) : (
          <p style={{ fontSize: 14.5, lineHeight: 1.8, marginTop: 14 }}>
            {data.strategy.error ?? "綜合方向或關鍵價位不足，劇本不憑空編價位。"}
          </p>
        )}
      <p style={{ fontSize: 13, color: "var(--dim)", lineHeight: 1.8, marginTop: 14 }}>
        買賣最終由你決定。新判斷先回放驗證、未過門檻不上線：本劇本是綜合方向＋關鍵價位雷達＋15/5
        分鐘規則的彙整，尚未完成回放驗證門檻確認前視為待驗證劇本對照。
      </p>
    </section>
  );
}

function StrategyTab({ data }: { data: WarRoom }) {
  const strategy = data.strategy;
  const biasColor =
    strategy.bias === "long"
      ? "var(--up)"
      : strategy.bias === "short"
        ? "var(--down)"
        : "var(--dim)";
  return (
    <section className="card" aria-label="最終交易策略">
      <h2>最終交易策略</h2>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "baseline",
          gap: "4px 14px",
          margin: "6px 0 2px",
        }}
      >
        <span style={{ fontSize: 30, color: biasColor }}>{strategy.biasLabel}</span>
        {data.composite && (
          <span className="tag mid">
            綜合 {fmtSignedScore(data.composite.score)}・{data.composite.bandLabel}
          </span>
        )}
      </div>
      <p style={{ fontSize: 14, lineHeight: 1.85 }}>{strategy.rationale}</p>
      {!strategy.ok ? (
        <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
          {strategy.error ?? "策略資料不足"}。不憑空編劇本或價位。
        </p>
      ) : (
        <div style={{ display: "grid", gap: 14, marginTop: 10 }}>
          {strategy.plans.map((plan) => (
            <article
              key={plan.key}
              style={{
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-sm)",
                padding: "14px 16px",
              }}
              aria-label={plan.title}
            >
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "baseline",
                  gap: "4px 10px",
                }}
              >
                <strong style={{ fontSize: 16 }}>{plan.title}</strong>
                {plan.contracts != null && (
                  <span
                    className="num"
                    style={{ marginLeft: "auto", fontSize: 18, color: biasColor }}
                  >
                    {plan.contracts} 口
                  </span>
                )}
              </div>
              <p style={{ fontSize: 14, lineHeight: 1.85, margin: "8px 0" }}>
                {plan.scenario}
              </p>
              <div
                className="stat-grid"
                style={{
                  gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
                }}
              >
                <div className="stat">
                  <div className="v num" style={{ fontSize: 16 }}>
                    {plan.triggerPrice != null ? fmtPrice(plan.triggerPrice) : "—"}
                  </div>
                  <div className="l">
                    觸發：{plan.triggerLabel}
                    {plan.triggerTxPrice != null
                      ? `（台指期換算 ${fmtPrice(plan.triggerTxPrice)}）`
                      : ""}
                  </div>
                </div>
                <div className="stat">
                  <div className="v num" style={{ fontSize: 16 }}>
                    {plan.stopPrice != null ? fmtPrice(plan.stopPrice) : "—"}
                  </div>
                  <div className="l">停損（指數點位）</div>
                </div>
                <div className="stat">
                  <div className="v num" style={{ fontSize: 16 }}>
                    {plan.targetPrice != null ? fmtPrice(plan.targetPrice) : "—"}
                  </div>
                  <div className="l">目標（指數點位）</div>
                </div>
              </div>
              <p style={{ fontSize: 14, lineHeight: 1.85, margin: "8px 0 0" }}>
                <strong>動作：</strong>
                {plan.action}
              </p>
              <p
                style={{
                  fontSize: 13,
                  color: "var(--dim)",
                  lineHeight: 1.8,
                  margin: "4px 0 0",
                }}
              >
                失效條件：{plan.invalidation}
              </p>
            </article>
          ))}
        </div>
      )}
      <p style={{ fontSize: 13, lineHeight: 1.85, marginTop: 14 }}>
        {strategy.riskNote}
      </p>
      <p style={{ fontSize: 13, color: "var(--dim)", lineHeight: 1.85 }}>
        {strategy.validationNote}
      </p>
    </section>
  );
}

function SummaryCard({
  label,
  ariaLabel,
  span,
  onClick,
  children,
}: {
  label: string;
  ariaLabel: string;
  span?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      style={{
        display: "flex",
        flexDirection: "column",
        textAlign: "left",
        minWidth: 0,
        minHeight: 68,
        padding: "10px 12px",
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm)",
        background: "var(--surface)",
        color: "inherit",
        fontFamily: "inherit",
        cursor: "pointer",
        gridColumn: span ? "span 2" : undefined,
      }}
    >
      <span
        style={{
          display: "flex",
          alignItems: "baseline",
          gap: 6,
          fontSize: 12,
          color: "var(--dim)",
          letterSpacing: "0.04em",
          whiteSpace: "nowrap",
          overflow: "hidden",
        }}
      >
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {label}
        </span>
        <span aria-hidden="true" style={{ marginLeft: "auto" }}>
          ›
        </span>
      </span>
      <span
        style={{
          marginTop: "auto",
          paddingTop: 6,
          minWidth: 0,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {children}
      </span>
    </button>
  );
}

// One compact row of summary cards on page entry (the default
// 即時面板 tab): one line + one number per card, tap to jump to
// the detail tab. Figures are read straight from the panel /
// getWarRoom payloads the tabs render — nothing recomputed on a
// different basis, and 資料不足 / 過期 states are stated, not
// papered over.
function SummaryCards({
  panel,
  panelPending,
  panelError,
  data,
  dataPending,
  dataError,
  session,
  onJump,
}: {
  panel: WarRoom["panel"] | undefined;
  panelPending: boolean;
  panelError: boolean;
  data: WarRoom | undefined;
  dataPending: boolean;
  dataError: boolean;
  session: "day" | "night";
  onJump: (tab: WarTab) => void;
}) {
  const dataPlaceholder = dataPending
    ? "彙整中…"
    : dataError
      ? "資料暫時無法取得"
      : null;
  const placeholder = (text: string) => (
    <span style={{ fontSize: 14, color: "var(--dim)" }}>{text}</span>
  );

  // 即時報價： same session leg the panel below is showing.
  const leg = panel ? (session === "day" ? panel.day : panel.night) : null;
  const nightStale =
    session === "night" && panel?.nightSession?.stale === true;
  const quoteLabel = `台指期${session === "day" ? "日盤" : "夜盤"}${
    session === "day" && panel?.dataDate
      ? ` ${panel.dataDate.slice(5).replace("-", "/")}`
      : ""
  }${nightStale ? " ⚠過期" : ""}`;
  const quoteValue =
    leg && leg.last != null ? (
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          maxWidth: "100%",
        }}
      >
        <span className="num" style={{ fontSize: 19 }}>
          {fmtPrice(leg.last)}
        </span>
        {leg.change != null ? (
          <span
            className={`num ${chgCls(leg.change)}`}
            style={{
              display: "flex",
              flexDirection: "column",
              fontSize: 11.5,
              lineHeight: 1.3,
            }}
          >
            <span>
              {arrow(leg.change)}
              {leg.change > 0 ? "+" : leg.change < 0 ? "−" : ""}
              {fmtPrice(Math.abs(leg.change))}
            </span>
            <span>{fmtPct(leg.changePct)}</span>
          </span>
        ) : (
          <span style={{ fontSize: 12.5, color: "var(--dim)" }}>
            漲跌未取得
          </span>
        )}
      </span>
    ) : panelPending ? (
      placeholder("載入中…")
    ) : panelError ? (
      placeholder("資料暫時無法取得")
    ) : (
      placeholder("資料未取得")
    );
  const quoteAria =
    leg && leg.last != null
      ? `${quoteLabel}最新價 ${fmtPrice(leg.last)}，漲跌 ${
          leg.change != null
            ? `${leg.change > 0 ? "+" : leg.change < 0 ? "−" : ""}${fmtPrice(Math.abs(leg.change))} 點（${fmtPct(leg.changePct)}）`
            : "未取得"
        }${session === "night" && panel?.nightSession ? `，來源 ${panel.nightSession.source}${panel.nightSession.quoteTime ? `，報價時間 ${panel.nightSession.quoteTime} 台北` : ""}` : ""}${nightStale ? "，最新夜盤尚未公布／過期" : ""}`
      : panelPending
        ? `${quoteLabel}載入中`
        : panelError
          ? `${quoteLabel}資料暫時無法取得`
          : `${quoteLabel}資料未取得`;

  // 三維強度： direction + strength per dimension, one number each.
  const dimensionsValue = data ? (
    <span
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
        gap: 6,
      }}
    >
      {data.dimensions.map((dim) => (
        <span key={dim.key} style={{ minWidth: 0 }}>
          <span
            style={{ display: "block", fontSize: 11, color: "var(--dim)" }}
          >
            {dim.label.replace(/面$/, "")}
          </span>
          {dim.direction && dim.strength != null ? (
            <span
              className="num"
              style={{ fontSize: 15, color: dirColor(dim.direction) }}
            >
              {DIR_LABEL[dim.direction]}
              {dim.strength}
            </span>
          ) : (
            <span style={{ fontSize: 12.5, color: "var(--dim)" }}>
              資料不足
            </span>
          )}
        </span>
      ))}
    </span>
  ) : (
    placeholder(dataPlaceholder ?? "資料不足")
  );
  const dimensionsAria = data
    ? data.dimensions
        .map(
          (dim) =>
            `${dim.label}${
              dim.direction && dim.strength != null
                ? `${DIR_LABEL[dim.direction]}，強度 ${dim.strength} /100`
                : "資料不足"
            }`,
        )
        .join("、")
    : (dataPlaceholder ?? "資料不足");

  // 綜合分數＋檔位.
  const composite = data?.composite ?? null;
  const compositeColor = composite
    ? composite.score >= 20
      ? "var(--up)"
      : composite.score <= -20
        ? "var(--down)"
        : "var(--dim)"
    : "var(--dim)";
  const compositeValue = composite ? (
    <span className="num" style={{ fontSize: 19, color: compositeColor }}>
      {fmtSignedScore(composite.score)}{" "}
      <span style={{ fontSize: 16 }}>{composite.bandLabel}</span>
    </span>
  ) : (
    placeholder(data ? "資料不足" : (dataPlaceholder ?? "資料不足"))
  );
  const compositeAria = composite
    ? `綜合方向評分 ${fmtSignedScore(composite.score)}，${composite.bandLabel}，訊號一致性${composite.consistencyLabel}`
    : data
      ? "綜合方向評分資料不足"
      : `綜合方向評分${dataPlaceholder ?? "資料不足"}`;

  // 主要策略一句話： primary plan title (prefix stripped) + 口數.
  const strategy = data?.strategy;
  const primaryPlan =
    strategy?.plans.find((plan) => plan.key === "primary") ??
    strategy?.plans[0];
  const strategyShort = primaryPlan
    ? primaryPlan.title.replace(/^主要策略・/, "")
    : null;
  const strategyValue =
    strategy && primaryPlan && strategyShort ? (
      <span style={{ fontSize: 15.5, fontWeight: 700 }}>
        {strategyShort}
        {primaryPlan.contracts != null && (
          <span className="num" style={{ fontSize: 14 }}>
            {" "}
            ・{primaryPlan.contracts} 口
          </span>
        )}
      </span>
    ) : data && strategy ? (
      placeholder(
        strategy.bias === "insufficient"
          ? "資料不足"
          : `${strategy.biasLabel}・策略資料不足`,
      )
    ) : (
      placeholder(dataPlaceholder ?? "資料不足")
    );
  const strategyAria =
    strategy && primaryPlan
      ? `${primaryPlan.title}。${primaryPlan.scenario}`
      : `主要策略${data && strategy ? (strategy.error ?? "資料不足") : (dataPlaceholder ?? "資料不足")}`;

  // 最近壓力／支撐： nearest radar level above / below the
  // reference price, same pick the radar summary line makes.
  const radar = data?.radar;
  const nearestAbove = radar?.ok
    ? radar.levels
        .filter((level) => level.position === "above")
        .sort((a, b) => a.price - b.price)[0]
    : undefined;
  const nearestBelow = radar?.ok
    ? radar.levels
        .filter((level) => level.position === "below")
        .sort((a, b) => b.price - a.price)[0]
    : undefined;
  // Visible line rounds to whole points so both levels fit one
  // line on a phone; the aria text and the radar tab keep the
  // exact figures.
  const levelText = (
    level: typeof nearestAbove,
    kind: "壓力" | "支撐",
    exact: boolean,
  ): string =>
    level
      ? `${kind} ${level.label} ${
          exact ? fmtPrice(level.price) : fmtInt(Math.round(level.price))
        }（${level.distancePoints > 0 ? "+" : level.distancePoints < 0 ? "−" : ""}${
          exact
            ? fmtPrice(Math.abs(level.distancePoints))
            : fmtInt(Math.round(Math.abs(level.distancePoints)))
        }）`
      : `${kind} 無`;
  const radarValue =
    radar && radar.ok ? (
      <span style={{ fontSize: 14.5 }}>
        <span className="num" style={{ color: "var(--up)" }}>
          {levelText(nearestAbove, "壓力", false)}
        </span>
        <span style={{ color: "var(--dim)" }}>・</span>
        <span className="num" style={{ color: "var(--down)" }}>
          {levelText(nearestBelow, "支撐", false)}
        </span>
      </span>
    ) : (
      placeholder(data ? "資料不足" : (dataPlaceholder ?? "資料不足"))
    );
  const radarAria =
    radar && radar.ok
      ? `最近${levelText(nearestAbove, "壓力", true)}，最近${levelText(nearestBelow, "支撐", true)}（加權指數點位）`
      : data
        ? "關鍵價位資料不足"
        : `關鍵價位${dataPlaceholder ?? "資料不足"}`;

  return (
    <section
      aria-label="作戰室摘要"
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
        gap: 10,
        marginBottom: 14,
      }}
    >
      <SummaryCard
        label={quoteLabel}
        ariaLabel={`摘要・即時報價：${quoteAria}，前往即時面板`}
        onClick={() => onJump("panel")}
      >
        {quoteValue}
      </SummaryCard>
      <SummaryCard
        label="三維強度"
        ariaLabel={`摘要・三維強度：${dimensionsAria}，前往三維評分`}
        onClick={() => onJump("dimensions")}
      >
        {dimensionsValue}
      </SummaryCard>
      <SummaryCard
        label="綜合方向評分"
        ariaLabel={`摘要・綜合方向評分：${compositeAria}，前往三維評分`}
        onClick={() => onJump("dimensions")}
      >
        {compositeValue}
      </SummaryCard>
      <SummaryCard
        label="主要策略"
        ariaLabel={`摘要・主要策略：${strategyAria}，前往交易策略`}
        onClick={() => onJump("strategy")}
      >
        {strategyValue}
      </SummaryCard>
      <SummaryCard
        label="最近壓力／支撐（加權指數）"
        ariaLabel={`摘要・最近壓力支撐：${radarAria}，前往關鍵價位`}
        span
        onClick={() => onJump("radar")}
      >
        {radarValue}
      </SummaryCard>
    </section>
  );
}

export function WarRoomPage({
  onGoBacktestChannel,
}: {
  /** Jump to 回測頁「轉折通道分段明細」 from the channel live group. */
  onGoBacktestChannel?: () => void;
} = {}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<WarTab>("panel");
  // Day/night session lives here so the summary quote card and
  // the panel below always show the same leg.
  const [session, setSession] = useState<"day" | "night">(defaultSession);
  // Panel is a fast read of its own so it never waits on the
  // three-dimension aggregation (cold AI-signals compute).
  const panelQuery = useQuery({
    queryKey: qk.warRoomPanel(),
    queryFn: () => api.getWarRoomPanel({}),
    staleTime: STALE.realtime,
    refetchInterval: 120 * 1000,
  });
  const query = useQuery({
    queryKey: qk.warRoom(),
    queryFn: () => api.getWarRoom({}),
    staleTime: STALE.realtime,
    refetchInterval: 120 * 1000,
    // Prefetch while the panel is showing: the cold aggregation
    // waits on the AI-signals compute, so start it at page open
    // instead of at the first 三維評分 tap.
  });
  const data = query.data;
  const activeQuery = tab === "panel" ? panelQuery : query;
  const jumpToTab = (next: WarTab) => {
    setTab(next);
    // The quote card's detail is the panel right below the
    // summary row on this same tab; scroll it into view.
    if (next === "panel") {
      requestAnimationFrame(() => {
        document
          .getElementById("war-panel-detail")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  };

  return (
    <div className="wrap">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "6px 12px",
          marginBottom: 14,
        }}
      >
        <ScrollHint label="台指期作戰室分類" className="page-seg-hint">
        <div
          className="seg segwrap"
          role="group"
          aria-label="台指期作戰室分類"
          style={{ marginBottom: 0 }}
        >
          {(
            [
              ["panel", "即時面板"],
              ["dimensions", "三維評分"],
              ["radar", "關鍵價位"],
              ["script", "操作劇本"],
              ["strategy", "交易策略"],
              ["channel", "轉折通道即時追蹤"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={tab === key ? "on" : ""}
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>
        </ScrollHint>
        <button
          type="button"
          className="seg compact"
          style={{
            marginBottom: 0,
            marginLeft: "auto",
            border: "1px solid var(--border)",
            cursor: "pointer",
            background: "var(--surface-2)",
            color: "var(--dim)",
            padding: "5px 14px",
            fontSize: 13,
            minHeight: 44,
            fontFamily: "inherit",
          }}
          disabled={tab !== "channel" && activeQuery.isFetching}
          onClick={() =>
            tab === "channel"
              ? void queryClient.invalidateQueries({
                  queryKey: qk.channelTracking(),
                })
              : activeQuery.refetch()
          }
          aria-label="重新整理台指期作戰室"
        >
          {tab !== "channel" && activeQuery.isFetching
            ? "更新中…"
            : "重新整理"}
        </button>
      </div>

      {tab === "panel" && (
        <SummaryCards
          panel={panelQuery.data}
          panelPending={panelQuery.isPending}
          panelError={panelQuery.isError}
          data={data}
          dataPending={query.isPending}
          dataError={query.isError}
          session={session}
          onJump={jumpToTab}
        />
      )}

      {tab !== "channel" && activeQuery.isPending && (
        <section className="card" aria-label="台指期作戰室載入中">
          <h2>台指期作戰室</h2>
          <p style={{ fontSize: 14 }}>
            正在彙整期交所台指期行情、八法訊號、三大法人與 AI研判消息面…
          </p>
        </section>
      )}
      {tab !== "channel" && activeQuery.isError && (
        <section className="card" aria-label="台指期作戰室錯誤">
          <h2>台指期作戰室</h2>
          <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
            資料暫時無法取得（
            {activeQuery.error instanceof Error
              ? activeQuery.error.message
              : String(activeQuery.error)}
            ），請稍後重新整理。
          </p>
        </section>
      )}
      {panelQuery.data && tab === "panel" && (
        <div id="war-panel-detail">
          <PanelTab
            panel={panelQuery.data}
            session={session}
            setSession={setSession}
          />
        </div>
      )}
      {data && tab === "dimensions" && (
        <>
          <DimensionsTab data={data} />
          <CompositeTab data={data} />
        </>
      )}
      {data && tab === "radar" && <RadarTab data={data} />}
      {data && tab === "script" && <ScriptTab data={data} />}
      {data && tab === "strategy" && <StrategyTab data={data} />}
      {tab === "channel" && (
        <ChannelLiveTab onGoSegments={onGoBacktestChannel} />
      )}

      <p className="disclaimer" style={{ marginTop: 16 }}>
        台指期作戰室把 Space
        既有訊號（八法、道氏、轉折通道、三大法人、AI研判五因子與每日研判）依公開公式加權彙整；行情來自期交所每日行情（最後完成時段，非逐筆即時），盤中劇本用 Yahoo
        1 分鐘線（延遲），數字皆註明日期與來源，查不到就明說，不以估算填補。操作劇本與交易策略直接給買賣方向、價位與口數，但買賣最終由你決定；新判斷先回放驗證、未過門檻不上線，未驗證前視為待驗證劇本對照。
      </p>
    </div>
  );
}
