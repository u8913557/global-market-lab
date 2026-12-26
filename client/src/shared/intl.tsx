// shared/intl — P3 自 shared.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import type { ApiResponse } from "../api";
import { STALE, qk } from "../query-keys";
import { arrow, chgCls, fmtPct, fmtPrice } from "./format";
import { InfoTip } from "./prediction";
import { PageLink } from "./ui";

// ---------------------------------------------------------------------------
// International indices — the live card on the 今日 page
// (getUsMarket data). The 日報 page no longer renders this card: it
// showed the same numbers as 今日， so the report now carries
// only a one-line direction summary of its stored snapshot plus a
// pointer to 今日 (see report.tsx). The `snapshot` prop remains for
// read-only rendering of stored rows when a caller needs it.
// Each group (美股 / 日韓） carries ONE labeled data date:
// the group's rows must share it; when they don't, the header says so
// instead of silently mixing dates.
// ---------------------------------------------------------------------------

export type IntlRow = {
  /** Server index key (spx / ixic / dji / sox / vix / kospi /
   *  nikkei); stored snapshot rows omit it. */
  key?: string;
  name: string;
  group: "us" | "asia";
  date: string;
  close: number;
  changePct: number;
  /** Live rows only: display-only indices (費城半導體 / VIX) are shown
   *  for reference but never counted in a prediction average. */
  displayOnly?: boolean;
  /** Live rows only: session status of the bar, judged server-side
   *  in the exchange's own timezone. Snapshot rows omit it. */
  status?: "prev_close" | "intraday" | "closed_today" | null;
  corr?: number | null;
  sameDirRate?: number | null;
  corrSamples?: number;
};

export const INTL_STATUS_LABEL: Record<
  "prev_close" | "intraday" | "closed_today",
  string
> = {
  prev_close: "上一交易日收盤",
  intraday: "盤中暫值",
  closed_today: "當日收盤",
};

// One status label for a group when its rows agree; null when the
// rows carry no status (stored snapshots) — mixed statuses are
// labeled per row instead.
function groupStatusLabel(rows: IntlRow[]): string | null {
  const statuses = [
    ...new Set(rows.map((r) => r.status).filter((s) => s != null)),
  ];
  if (statuses.length === 0) return null;
  if (statuses.length === 1) {
    const only = statuses[0];
    return only ? INTL_STATUS_LABEL[only] : null;
  }
  return "各指數狀態不同（見各列）";
}

const INTL_GROUPS: Array<{ key: "us" | "asia"; title: string; hint: string }> = [
  {
    key: "us",
    title: "美股隔夜",
    hint: "台灣時間凌晨收盤，直接影響台股開盤氣氛",
  },
  {
    key: "asia",
    title: "日韓早盤",
    hint: "08:00（台北時間）開盤，比台股早一小時，開盤前先行指標",
  },
];

function groupDateLabel(rows: IntlRow[]): string {
  const dates = [...new Set(rows.map((r) => r.date))];
  return dates.length === 1 ? (dates[0] ?? "") : "各指數日期不同（見各列）";
}

/** Signed contribution points, e.g. "+2.5 點" / "−1.8 點" / "0.0 點". */
function fmtSignedPoints(v: number): string {
  return `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)} 點`;
}

export function IntlIndicesCard({
  onGoScores,
  preview,
  snapshot,
}: {
  onGoScores?: () => void;
  preview?: ApiResponse<typeof api, "getPredictionPreview"> | undefined;
  /** Stored snapshot rows (daily report). When given, the card is a
   *  read-only rendering of those rows — no live query, no signals. */
  snapshot?: IntlRow[];
}) {
  const live = useQuery({
    queryKey: qk.usMarket(),
    queryFn: () => api.getUsMarket({}),
    staleTime: STALE.realtime,
    // Keep the previous indices on screen during a refetch; the new
    // payload swaps in when it lands instead of blanking the card.
    placeholderData: keepPreviousData,
    // Shared-snapshot consumer: same 2-minute cadence as the
    // war-room panel / pre-open card (the 更新行情 button also
    // invalidates this query).
    refetchInterval: 120 * 1000,
    enabled: snapshot == null,
  });
  const indices: IntlRow[] =
    snapshot ??
    (live.data?.indices ?? []).map((i) => ({
      key: i.key,
      name: i.name,
      group: i.group,
      date: i.date,
      close: i.close,
      changePct: i.changePct,
      displayOnly: i.displayOnly,
      status: i.status,
      corr: i.corr,
      sameDirRate: i.sameDirRate,
      corrSamples: i.corrSamples,
    }));
  const intlSignals = (preview?.signals ?? []).filter(
    (s) => s.name.includes("美股隔夜") || s.name.includes("日韓早盤"),
  );
  const intlSignalTotal =
    Math.round(
      intlSignals.reduce((sum, s) => sum + s.adjustment, 0) * 10,
    ) / 10;
  const loading = snapshot == null && live.isLoading;
  // Correlation with TAIEX is stated once, in the InfoTip, instead of
  // repeating an r / same-direction line under every index row.
  const corrSummary = indices
    .filter((i) => i.corr != null)
    .map(
      (i) =>
        `${i.name} r=${i.corr?.toFixed(2)}・同向 ${i.sameDirRate ?? "—"}%`,
    )
    .join("；");
  return (
    <section className="card" aria-label="國際指數">
      <h3>
        國際指數
        <InfoTip
          text={`美股大盤與日韓大盤指數（Yahoo Finance 日線）。與台股的連動以近 120 個配對交易日計算（美股配對次一台股交易日、日韓配對同日台股）${corrSummary ? `：${corrSummary}` : ""}。費城半導體與 VIX 恐慌指數僅供參考，不計入預測模型的美股平均（VIX 上升代表恐慌升溫，另用於開盤前預估卡投票；其與台股方向相反，不列連動統計）。卡內美股與日韓各標示單一資料日期與狀態（上一交易日收盤／盤中暫值／當日收盤，依各交易所當地時間判斷）；頁面開啟時每 15 分鐘自動更新，也可用上方「更新行情」立即刷新。`}
        />
      </h3>
      {loading ? (
        <p style={{ fontSize: 14 }}>國際指數載入中…</p>
      ) : indices.length === 0 ? (
        <p style={{ fontSize: 14 }}>
          國際指數暫時無法取得，稍後會自動再試。
        </p>
      ) : (
        INTL_GROUPS.map((g) => {
          const rows = indices.filter((i) => i.group === g.key);
          if (rows.length === 0) return null;
          const statusLabel = groupStatusLabel(rows);
          const mixedStatus = statusLabel === "各指數狀態不同（見各列）";
          return (
            <div key={g.key} style={{ marginBottom: 10 }}>
              <div className="kv" style={{ marginBottom: 2 }}>
                <b>{g.title}</b>
                <span style={{ color: "var(--dim)", fontSize: 12.5 }}>
                  {" "}
                  — {g.hint}・資料日期：{groupDateLabel(rows)}
                  {statusLabel ? `・${statusLabel}` : ""}
                </span>
              </div>
              <table className="mini">
                <tbody>
                  {rows.map((i) => (
                    <tr key={i.name}>
                      <td>
                        <span className="stk-name">{i.name}</span>
                        {mixedStatus && i.status ? (
                          <span className="div-note">
                            {i.date}・{INTL_STATUS_LABEL[i.status]}
                          </span>
                        ) : null}
                        {i.key === "vix" ? (
                          <span className="div-note">
                            上升＝恐慌升溫・僅顯示，不計入預測平均
                          </span>
                        ) : null}
                      </td>
                      <td className="r">
                        <span className="num">{fmtPrice(i.close)}</span>
                        <br />
                        <span className={`num ${chgCls(i.changePct)}`}>
                          {arrow(i.changePct)}
                          {fmtPct(i.changePct)}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })
      )}
      {snapshot == null && intlSignals.length > 0 && (
        <div className="intl-signal" aria-label="國際訊號貢獻">
          <div className="intl-signal-head">
            <span className="intl-signal-title">
              國際訊號貢獻
              <span className="intl-signal-note">大盤預測試算</span>
            </span>
            {intlSignals.length > 1 && (
              <span className="intl-signal-total">
                合計
                <span className={`num ${chgCls(intlSignalTotal)}`}>
                  {arrow(intlSignalTotal)}
                  {fmtSignedPoints(intlSignalTotal)}
                </span>
              </span>
            )}
          </div>
          <div
            className="intl-signal-grid"
            style={
              intlSignals.length === 1
                ? { gridTemplateColumns: "1fr" }
                : undefined
            }
          >
            {intlSignals.map((s) => {
              // A zero adjustment from missing/stale data is not a
              // neutral signal — say 未計入 instead of "0.0 點".
              const missing = s.value.includes("未取得");
              const [label = s.name, detail] = s.name.split("（");
              return (
                <div
                  key={s.name}
                  className={`intl-signal-cell ${missing ? "flat" : chgCls(s.adjustment)}`}
                >
                  <div className="intl-signal-label">{label}</div>
                  {missing ? (
                    <div className="intl-signal-value flat">未計入</div>
                  ) : (
                    <div
                      className={`intl-signal-value num ${chgCls(s.adjustment)}`}
                    >
                      {arrow(s.adjustment)}
                      {fmtSignedPoints(s.adjustment)}
                    </div>
                  )}
                  <div className="intl-signal-bar" aria-hidden="true">
                    <i
                      style={{
                        // Both bars share one scale (the larger cap,
                        // 5 points) so lengths compare honestly.
                        width: `${missing ? 0 : Math.min(Math.abs(s.adjustment) / 5, 1) * 100}%`,
                      }}
                    />
                  </div>
                  {detail && (
                    <div className="intl-signal-detail">
                      {detail.replace(/）$/, "")}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {onGoScores && (
        <p style={{ marginTop: 10 }}>
          <PageLink
            label="這兩組指數已納入大盤預測模型（美股隔夜／日韓早盤訊號）→ 成績頁看鎖定紀錄"
            onClick={onGoScores}
          />
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 今日台股開盤前預估 — the standalone pre-open vote card on the
// 今日 page's 預測 group (getPreOpenEstimate). Five votes: 台指夜盤
// 計 2 票，納斯達克 / 道瓊 / VIX 各計 1 票 (VIX 上升為偏空票）.
// Independent of 方法1–8: it never feeds their signals or locks.
// A missing factor is named and no conclusion is drawn. The card
// refetches every 15 minutes while open (so it is fresh before the
// open) and 更新預估 forces a server refetch past the intl cache.
// ---------------------------------------------------------------------------

type PreOpenEstimate = ApiResponse<typeof api, "getPreOpenEstimate">;
type PreOpenFactor = PreOpenEstimate["factors"][number];

function fmtTaipeiDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "待更新";
  const parts = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

function preOpenFactorText(f: PreOpenFactor): string {
  if (f.vote == null || f.changePct == null) return `${f.label}無訊號`;
  const dir =
    f.key === "vix"
      ? f.changePct > 0
        ? "上升、恐慌升溫"
        : f.changePct < 0
          ? "下降、恐慌降溫"
          : "平盤"
      : f.changePct > 0
        ? "上漲"
        : f.changePct < 0
          ? "下跌"
          : "平盤";
  return `${f.label}${dir} ${fmtPct(f.changePct)}`;
}

export function PreOpenEstimateCard() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: qk.preOpenEstimate(),
    queryFn: () => api.getPreOpenEstimate({}),
    // Same cadence as the war-room panel: both read the one
    // shared market snapshot, so their night legs stay in step.
    staleTime: STALE.realtime,
    placeholderData: keepPreviousData,
    refetchInterval: 120 * 1000,
  });
  const refresh = useMutation({
    mutationFn: () => api.getPreOpenEstimate({ force: true }),
    onSuccess: (data) => {
      queryClient.setQueryData(qk.preOpenEstimate(), data);
      // The forced fetch also refreshed the shared intl cache, so
      // the 國際指數 card (incl. VIX) can pick the same numbers up.
      void queryClient.invalidateQueries({ queryKey: qk.usMarket() });
    },
  });
  const data = query.data;
  const busy = query.isFetching || refresh.isPending;
  const conclusionWord =
    data?.conclusion === "bull"
      ? "偏多"
      : data?.conclusion === "bear"
        ? "偏空"
        : data?.conclusion === "neutral"
          ? "中性"
          : null;
  const conclusionSub =
    data?.conclusion === "bull"
      ? "開盤偏向開高"
      : data?.conclusion === "bear"
        ? "開盤偏向開低"
        : data?.conclusion === "neutral"
          ? "票數相同、開盤方向不明"
          : null;
  return (
    <section className="card" aria-label="今日台股開盤前預估">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "6px 14px",
        }}
      >
        <h3 style={{ margin: 0 }}>今日台股開盤前預估</h3>
        <button
          type="button"
          className="refresh-btn"
          aria-label="更新預估"
          disabled={busy}
          onClick={() => refresh.mutate()}
        >
          {refresh.isPending ? "更新中…" : "↻ 更新預估"}
        </button>
      </div>
      {query.isLoading ? (
        <p style={{ fontSize: 14, marginTop: 8 }}>開盤前預估載入中…</p>
      ) : !data ? (
        <p style={{ fontSize: 14, marginTop: 8 }}>
          開盤前預估暫時無法取得，請按「更新預估」再試。
        </p>
      ) : (
        <>
          {conclusionWord ? (
            <div className="preopen-big" style={{ marginTop: 6 }}>
              <span
                className={
                  data.conclusion === "bull"
                    ? "up"
                    : data.conclusion === "bear"
                      ? "down"
                      : "flat"
                }
              >
                {conclusionWord}
              </span>
              <span className="sub-label">{conclusionSub}</span>
            </div>
          ) : (
            <div className="preopen-big flat" style={{ marginTop: 6 }}>
              資料不足，暫不判斷
            </div>
          )}
          <p className="sub" style={{ margin: "4px 0 0" }}>
            {data.conclusion
              ? `偏多 ${data.bullVotes} 票・偏空 ${data.bearVotes} 票（共 ${data.totalVotes} 票）`
              : `缺因子：${data.missingFactors.join("、")}，不以剩餘因子硬湊結論`}
          </p>
          <div className="preopen-factors">
            {data.factors.map((f) => (
              <div key={f.key}>
                <span
                  className={`preopen-pill ${f.vote ?? "missing"}`}
                >
                  <span>
                    {f.vote != null && f.changePct != null && f.changePct !== 0
                      ? arrow(f.changePct)
                      : ""}
                    {preOpenFactorText(f)}
                  </span>
                  <span className="vote-tag">
                    {f.vote === "bull"
                      ? `偏多票 ×${f.weight}`
                      : f.vote === "bear"
                        ? `偏空票 ×${f.weight}`
                        : f.vote === "flat"
                          ? "平盤不計票"
                          : "無訊號"}
                  </span>
                </span>
                <p className="preopen-meta">
                  {f.vote == null
                    ? (f.missingReason ?? "資料未取得")
                    : `${f.valueLabel} ${f.value != null ? fmtPrice(f.value) : "—"}・${f.detail ?? `資料日期 ${f.date ?? "—"}`}`}
                  ・{f.source}
                </p>
              </div>
            ))}
          </div>
          <p className="sub" style={{ marginTop: 10 }}>
            判斷方式：台指夜盤權重加倍，納斯達克、道瓊、VIX
            變化各計一票。共 5 票：台指夜盤漲跌計 2
            票，納斯達克、道瓊、VIX 各計 1
            票；VIX 上升為偏空票（恐慌升溫）、下降為偏多票。共用市場快照{" "}
            {fmtTaipeiDateTime(data.snapshotAt ?? data.updatedAt)}
            （台北時間，與作戰室／日報／方法1同一份），每個交易日開盤前自動更新。此卡為獨立的輕量開盤指標，不進入八法方法
            1–8 的訊號計算。
          </p>
        </>
      )}
    </section>
  );
}
