// 燈號回放 tabs (Phase 1b, added 2026-12-10; Phase 3 Taiwan tab
// added the same day) — historical replay + walk-forward
// validation of the signal-light rules v1 (computeSignalLight,
// thresholds in SIGNAL_LIGHT_THRESHOLDS), served by
// runSignalLightReplay (US pool) and runTwSignalLightReplay
// (Taiwan watchlist pool). Both tabs share this one panel: the
// scoring, walk-forward and four gate criteria are identical —
// only the pool, the feed wording and the gate's target differ
// (Phase 2 美股模擬帳戶 vs 選股帳戶）. These tabs only VALIDATE the
// thresholds: nothing here changes them or opens a sim account.
// Scoring follows the research report §3.4; the walk-forward
// splits each stock's replay days 60/40 by signal date, selects
// among a small pre-declared %b-cap / RSI-cap variant grid on the
// in-sample segment only, and compares the winner against the
// shipped thresholds out-of-sample — the gate verdict at the
// bottom is the evidence base for opening the account.
// 2026-12-13: a freshly computed ok run is archived server-side
// (signal_replay_runs) with its execution time; both tabs and the
// 成績 page's 燈號回放 group read the latest stored conclusion via
// getLatestSignalReplayRuns, so the verdict survives page reloads
// without recomputing. Thresholds and the Phase 2 decision are
// untouched — storing a pass opens no account.
// 2026-12-13 diagnostic rerun: each tab also carries a 近 3 年診斷
// 對照 panel (same engine / thresholds / scoring / 60-40 split,
// signal window lengthened to the last 3 calendar years, archived
// separately as window_years=3). The gate verdict stays with the
// 近 1 年 panel above it; even a 3-year pass opens no account and
// changes no threshold — every diagnostic surface says so.
// 2026-12-13 v2 candidates + expectancy (user: 「修規則 + 計分方式
// 燈號也只是參考 不要太離譜即可」): scoring is now dual-track —
// direction hit rates (unchanged) plus per-signal expectancy
// （買進 20 日平均報酬／避開平均避掉的跌幅／抄底反彈交易平均報酬、
// 整體每筆平均損益與賺賠比）. The %b/RSI variant grid is retired;
// walk-forward selection is over three pre-declared v2 structure
// candidates （避開加跌勢延續確認＋抄底反彈判定放寬，門檻數值不動）,
// selected in-sample by expectancy and judged against the v1
// baseline out-of-sample. Daily adoption is decided per market
// by evaluateSignalLightV2Adoption (same candidate must beat v1
// in both windows); the four Phase 2 criteria and thresholds are
// unchanged, and a candidate pass opens no account.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { chgCls, fmtInt, fmtPct, InfoTip } from "./shared";
import { US_WATCHLIST, WATCHLIST } from "./data";

type Replay = ApiResponse<typeof api, "runSignalLightReplay">;
type Segment = Replay["totals"]["scores"];
/** Structural bucket: buy buckets also carry avgRet. */
type Bucket = {
  scored: number;
  right: number;
  wrong: number;
  flat: number;
  hitRate: number | null;
  avgPnl?: number | null;
  avgRet?: number | null;
};

const LIGHT_LABEL: Record<string, string> = {
  buy: "買進",
  watch: "觀望",
  avoid: "避開",
  bottom_watch: "抄底觀察",
};

function lightTagClass(light: string | null): string {
  if (light === "buy") return "tag good";
  if (light === "avoid") return "tag bad";
  if (light === "watch") return "tag mid";
  return "tag";
}

/** Hit rates are plain percentages (no +/− sign). */
function fmtRate(v: number | null | undefined): string {
  return v == null ? "—" : `${v.toFixed(1)}%`;
}

/** Per-signal P&L / expectancy percentages carry a sign. */
function fmtPnl(v: number | null | undefined): string {
  return v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function combined20Rate(segment: Segment): number | null {
  const right = segment.buy20.right + segment.avoid20.right;
  const decided = right + segment.buy20.wrong + segment.avoid20.wrong;
  return decided > 0 ? Math.round((right / decided) * 1000) / 10 : null;
}

/** One-line expectancy summary of a segment: pooled per-signal
 *  mean P&L, payoff ratio and the three legs. Renders the honest
 *  "old archive" note when the stored run predates expectancy. */
function ExpectancyLine({
  segment,
  label,
}: {
  segment: Segment;
  label: string;
}) {
  const e = segment.expectancy;
  if (!e || e.signalCount === 0) {
    return (
      <p className="sub">
        {label}期望值：此存檔尚無期望值計分（舊版存檔），重新執行回放即會產生方向＋期望值雙軌結果。
      </p>
    );
  }
  return (
    <p className="sub">
      {label}期望值：每筆燈號平均損益{" "}
      <b className={chgCls(e.overallAvgPnl)}>{fmtPnl(e.overallAvgPnl)}</b>
      （買進 20 日平均報酬 {fmtPnl(e.buy20AvgPnl)}、避開平均避掉{" "}
      {fmtPnl(e.avoid20AvgPnl)}、抄底反彈交易平均 {fmtPnl(e.bottomAvgPnl)}
      ）；賺賠比 {e.payoffRatio == null ? "—" : e.payoffRatio.toFixed(2)}
      （平均獲利 {fmtPnl(e.avgWin)}／平均虧損{" "}
      {e.avgLoss == null ? "—" : `−${e.avgLoss.toFixed(2)}%`}，獲利{" "}
      {e.winCount} 筆／虧損 {e.lossCount} 筆，共 {e.signalCount}{" "}
      筆計分燈號）。損益以每筆燈號日等權計、未扣成本、訊號重疊不構成組合績效；避開損益為負代表避開後平均反而上漲（機會成本）。
    </p>
  );
}

/** Execution instant of a stored replay run, Taipei wall clock. */
export function fmtExecutedAt(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function rateCell(b: Bucket): string {
  if (b.hitRate == null) return "—";
  return `${fmtRate(b.hitRate)}（${b.right}/${b.scored}）`;
}

function SegmentRows({
  inSample,
  outSample,
}: {
  inSample: Segment;
  outSample: Segment;
}) {
  const rows: Array<{
    label: string;
    pick: (s: Segment) => Bucket;
  }> = [
    { label: "買進・5 日", pick: (s) => s.buy5 },
    { label: "買進・20 日", pick: (s) => s.buy20 },
    { label: "避開・5 日", pick: (s) => s.avoid5 },
    { label: "避開・20 日", pick: (s) => s.avoid20 },
    { label: "抄底觀察・反彈", pick: (s) => s.bottom10 },
  ];
  return (
    <div className="tbl-scroll">
    <table className="mini">
      <thead>
        <tr>
          <th>計分項目</th>
          <th className="r">選參段命中率（對/計分）</th>
          <th className="r">驗證段命中率（對/計分）</th>
          <th className="r hide-m">差距（百分點）</th>
          <th className="r hide-m">平均每筆損益（選參／驗證）</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const a = r.pick(inSample);
          const b = r.pick(outSample);
          const gap =
            a.hitRate != null && b.hitRate != null
              ? Math.round((b.hitRate - a.hitRate) * 10) / 10
              : null;
          return (
            <tr key={r.label}>
              <td>
                <b>{r.label}</b>
              </td>
              <td className="r">{rateCell(a)}</td>
              <td className="r">{rateCell(b)}</td>
              <td className="r hide-m">
                {gap == null
                  ? "—"
                  : `${gap > 0 ? "+" : ""}${gap.toFixed(1)}`}
              </td>
              <td className="r hide-m">
                <span className={chgCls(a.avgPnl)}>{fmtPnl(a.avgPnl)}</span>
                {" ／ "}
                <span className={chgCls(b.avgPnl)}>{fmtPnl(b.avgPnl)}</span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
    </div>
  );
}

/** v2 structure candidates vs the v1 baseline (added 2026-12-13):
 *  selected on the in-sample segment by overall expectancy, judged
 *  out-of-sample against v1 (expectancy strictly higher AND
 *  combined direction not lower). bottom_watch hit rates use each
 *  candidate's relaxed rebound rule, so they are not directly
 *  comparable with v1's — the bottom leg is judged by expectancy. */
function StructureCandidateTable({ d }: { d: Replay }) {
  const wf = d.walkForward;
  const candidates = wf.structureCandidates ?? [];
  if (candidates.length === 0) {
    return (
      <p className="sub">
        此存檔尚無 v2 結構候選評估（舊版存檔），重新執行回放即會以三個預先宣告的候選結構（避開加跌勢延續確認＋抄底反彈判定放寬，%b／RSI
        門檻不動）做選參／驗證對照。
      </p>
    );
  }
  const v1Row = {
    label: "現行 v1（基準）",
    inExp: wf.inSample.expectancy.overallAvgPnl,
    outExp: wf.outSample.expectancy.overallAvgPnl,
    outComb: combined20Rate(wf.outSample),
    outAvoidHit: wf.outSample.avoid20.hitRate,
    outAvoidPnl: wf.outSample.avoid20.avgPnl,
    outBottomHit: wf.outSample.bottom10.hitRate,
    outBottomPnl: wf.outSample.bottom10.avgPnl,
    totalsExp: d.totals.scores.expectancy.overallAvgPnl,
    criteriaPass: wf.criteria.filter((c) => c.pass).length,
    tag: <span className="tag mid">v1 基準</span>,
  };
  const rows = [
    v1Row,
    ...candidates.map((c) => ({
      label: c.label,
      inExp: c.inSample.expectancy.overallAvgPnl,
      outExp: c.outSample.expectancy.overallAvgPnl,
      outComb: combined20Rate(c.outSample),
      outAvoidHit: c.outSample.avoid20.hitRate,
      outAvoidPnl: c.outSample.avoid20.avgPnl,
      outBottomHit: c.outSample.bottom10.hitRate,
      outBottomPnl: c.outSample.bottom10.avgPnl,
      totalsExp: c.totals.expectancy.overallAvgPnl,
      criteriaPass: c.criteriaPassCount,
      tag: (
        <>
          {c.isSelected && <span className="tag mid">選參選出</span>}{" "}
          {c.beatsV1Out ? (
            <span className="tag good">驗證段贏 v1</span>
          ) : (
            <span className="tag bad">驗證段未贏 v1</span>
          )}
        </>
      ),
    })),
  ];
  return (
    <>
      <ul className="params-log" style={{ marginTop: 6 }}>
        {candidates.map((c) => (
          <li key={c.key}>
            <b>{c.label}</b>：{c.avoidRule}
            {c.bottomRule}燈號分布：買進 {fmtInt(c.distBuy)}／觀望{" "}
            {fmtInt(c.distWatch)}／避開 {fmtInt(c.distAvoid)}／抄底觀察{" "}
            {fmtInt(c.distBottom)}（v1 避開 {fmtInt(d.totals.distAvoid)} 日）。
          </li>
        ))}
      </ul>
      <div className="tbl-scroll">
        <table className="mini">
          <thead>
            <tr>
              <th>結構</th>
              <th className="r">選參段期望值</th>
              <th className="r">驗證段期望值</th>
              <th className="r">驗證合計方向（買＋避 20 日）</th>
              <th className="r hide-m">驗證避開命中／平均避掉</th>
              <th className="r hide-m">驗證抄底命中／平均損益</th>
              <th className="r hide-m">全窗口期望值</th>
              <th className="r">四準則通過</th>
              <th>標記</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <td>
                  <b>{r.label}</b>
                </td>
                <td className={`r ${chgCls(r.inExp)}`}>{fmtPnl(r.inExp)}</td>
                <td className={`r ${chgCls(r.outExp)}`}>{fmtPnl(r.outExp)}</td>
                <td className="r">{fmtRate(r.outComb)}</td>
                <td className="r hide-m">
                  {fmtRate(r.outAvoidHit)}／{fmtPnl(r.outAvoidPnl)}
                </td>
                <td className="r hide-m">
                  {fmtRate(r.outBottomHit)}／{fmtPnl(r.outBottomPnl)}
                </td>
                <td className={`r hide-m ${chgCls(r.totalsExp)}`}>
                  {fmtPnl(r.totalsExp)}
                </td>
                <td className="r num">{r.criteriaPass}／4</td>
                <td>{r.tag}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="sub" style={{ marginTop: 8 }}>
        選參口徑：選參段（前 60%）以整體期望值（每筆燈號平均損益）挑選；「驗證段贏
        v1」＝驗證段（後 40%）期望值嚴格高於 v1 且合計方向命中率不低於
        v1、每條腿驗證樣本至少 10 筆。抄底命中率用各候選放寬後的反彈判定，與
        v1 的 10 日／−5% 口徑不同、不可直接比高低，抄底腿以反彈交易期望值判斷。日常燈號是否切
        v2 由兩市場 1 年＋3 年四次回放的採用判定決定（同一候選須在該市場兩個窗口驗證段都贏
        v1），單次回放不直接切換；四準則通過數以不變的 Phase 2
        門檻判定，候選全過也不自動開帳。
      </p>
    </>
  );
}

export function SignalLightReplay() {
  return (
    <>
      <SignalReplayPanel variant="us" windowYears={1} />
      <SignalReplayPanel variant="us" windowYears={3} />
    </>
  );
}

export function TwSignalLightReplay() {
  return (
    <>
      <SignalReplayPanel variant="tw" windowYears={1} />
      <SignalReplayPanel variant="tw" windowYears={3} />
    </>
  );
}

function SignalReplayPanel({
  variant,
  windowYears,
}: {
  variant: "us" | "tw";
  windowYears: 1 | 3;
}) {
  const tw = variant === "tw";
  const diagnostic = windowYears === 3;
  const queryClient = useQueryClient();
  // Latest archived conclusion (2026-12-13): shown on open so the
  // verdict does not vanish with the page; running again archives
  // a fresh run and replaces it.
  const latestQ = useQuery({
    queryKey: ["signalReplayLatest"],
    queryFn: () => api.getLatestSignalReplayRuns({}),
    staleTime: 5 * 60 * 1000,
  });
  const stored: Replay | null =
    (tw
      ? diagnostic
        ? latestQ.data?.tw3y
        : latestQ.data?.tw
      : diagnostic
        ? latestQ.data?.us3y
        : latestQ.data?.us) ?? null;
  const run = useMutation({
    mutationFn: async () =>
      tw
        ? await api.runTwSignalLightReplay({ windowYears })
        : await api.runSignalLightReplay({ windowYears }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["signalReplayLatest"],
      });
    },
  });
  const d: Replay | undefined = run.data ?? stored ?? undefined;
  const showingStored = !run.data && stored != null;
  const wf = d?.walkForward;
  const gateClass =
    wf?.gate === "pass"
      ? "tag good"
      : wf?.gate === "fail"
        ? "tag bad"
        : "tag";
  const poolCount = tw ? WATCHLIST.length : US_WATCHLIST.length;
  const ruleState = tw
    ? latestQ.data?.twRuleState
    : latestQ.data?.usRuleState;
  const gateTarget = tw ? "選股帳戶" : "Phase 2";
  const gateAccount = tw ? "選股帳戶" : "美股模擬帳戶";

  return (
    <>
      <section
        className="card"
        aria-label={diagnostic ? "燈號回放近 3 年診斷對照說明" : "燈號回放說明"}
      >
        <h2>
          {diagnostic
            ? tw
              ? "台股燈號回放・近 3 年診斷對照"
              : "美股燈號回放・近 3 年診斷對照"
            : tw
              ? "台股燈號回放・Phase 3 驗證（近 1 年・判定版）"
              : "美股燈號回放・Phase 1b 驗證（近 1 年・判定版）"}
          <InfoTip
            text={
              diagnostic
                ? `診斷性重跑，不是改門檻：把上方近 1 年版回放的窗口拉長到近 3 年（燈號日取最近 3 個曆年，窗口前另抓約 120 天暖機日只供指標計算、不計入燈號日），引擎、門檻、計分方式與 walk-forward 60/40 切法全部不變，資料來源也不變（${tw ? "上市標的證交所 STOCK_DAY 官方日線、上櫃標的 Yahoo Finance .TWO" : "Yahoo Finance 日線"}），逐日只用當日以前的資料重算、不看未來。3 年版結果另外存檔，不覆蓋近 1 年版存檔結論；進 ${gateTarget} 的判定繼續以近 1 年版為準，本診斷只作對照——即使四條準則全過，也不自動開${gateAccount}、不進 ${gateTarget}、不改任何門檻。遞迴指標（RSI／MACD／KD）以抓取起點為種子，兩版重疊期間的數值可能微差；上市未滿 3 年的標的燈號日較少，每檔明細即其實際窗口。`
                : tw
                ? `對觀察名單頁台股區塊的燈號引擎 v1（computeSignalLight，與美股同一套）做歷史回放：選股池就是觀察名單 ${poolCount} 檔（不含名單以外的股票），用近 1 年日線（上市標的證交所 STOCK_DAY 官方日線，上櫃標的 Yahoo Finance .TWO），逐日只用當日以前的資料重算燈號，再照研究報告 3.4 節計分——買進看往後 5／20 個交易日收盤漲跌、避開看往後是否下跌、抄底觀察看 10 個交易日內是否先反彈 +5%（中途未先破 −5%）、觀望不計分。Walk-forward 把每檔的燈號日按日期切成選參段（前 60%）與驗證段（後 40%）：計分採方向＋期望值雙軌（命中率之外另算每筆燈號平均損益與賺賠比）。Walk-forward 把每檔的燈號日按日期切成選參段（前 60%）與驗證段（後 40%）：三個預先宣告的 v2 結構候選（避開加跌勢延續確認＋抄底反彈判定放寬）在選參段以整體期望值挑選，驗證段原封不動地與 v1 基準比較——期望值嚴格較高且合計方向未退步才算贏。SIGNAL_LIGHT_THRESHOLDS 的 %b／RSI 門檻數值不更動；日常燈號是否切 v2 由兩市場 1 年＋3 年四次回放的採用判定決定，單次回放不直接切換；本階段不建選股模擬帳戶，回放通過才會另行評估。`
                : "對觀察名單頁的燈號引擎 v1（computeSignalLight）做歷史回放：美股 14 檔用 Yahoo Finance 近 1 年日線，逐日只用當日以前的資料重算燈號，再照研究報告 3.4 節計分——買進看往後 5／20 個交易日收盤漲跌、避開看往後是否下跌、抄底觀察看 10 個交易日內是否先反彈 +5%（中途未先破 −5%）、觀望不計分。Walk-forward 把每檔的燈號日按日期切成選參段（前 60%）與驗證段（後 40%）：計分採方向＋期望值雙軌（命中率之外另算每筆燈號平均損益與賺賠比）。Walk-forward 把每檔的燈號日按日期切成選參段（前 60%）與驗證段（後 40%）：三個預先宣告的 v2 結構候選（避開加跌勢延續確認＋抄底反彈判定放寬）在選參段以整體期望值挑選，驗證段原封不動地與 v1 基準比較——期望值嚴格較高且合計方向未退步才算贏。SIGNAL_LIGHT_THRESHOLDS 的 %b／RSI 門檻數值不更動；日常燈號是否切 v2 由兩市場 1 年＋3 年四次回放的採用判定決定，單次回放不直接切換。"
            }
          />
        </h2>
        <p className="sub">
          {diagnostic && (
            <>
              <b>診斷對照，不作判定</b>：本區是把窗口拉長到近 3
              年的重跑，判定仍以上方近 1 年版存檔結論為準；即使本區四條全過，也不自動開
              {gateAccount}、不改門檻。{" "}
            </>
          )}
          驗證對象是燈號規則 v1 基準（買進 %b{" "}
          {d ? `${d.thresholds.pctbBuyMin}–${d.thresholds.pctbBuyMax}` : "0.5–1.05"}
          、RSI{" "}
          {d ? `${d.thresholds.rsiBuyMin}–${d.thresholds.rsiBuyMax}` : "50–75"}
          等門檻，全數照附錄 10.2 的預設值，<b>不調整任何門檻數值</b>）＋三個
          v2 結構候選（避開加跌勢延續確認、抄底反彈判定放寬），計分採方向＋期望值雙軌。
          {ruleState
            ? ruleState.decided
              ? ruleState.ruleVersion === "v2"
                ? ruleState.pending
                  ? `日常燈號已判定採用 v2，自 ${ruleState.effectiveFrom} 起生效（目前仍為 v1，歷史列逐筆標版本、v1／v2 不混算）。`
                  : `日常燈號目前為${ruleState.activeLabel}（歷史列逐筆標版本、v1／v2 不混算；回放總計仍以 v1 為基準對照）。`
                : "日常燈號維持規則 v1（v2 候選未在兩個窗口驗證段都贏過 v1，不硬改）。"
              : "日常燈號目前為規則 v1（v2 採用判定尚未記錄）。"
            : ""}
          {tw
            ? `資料守門沿用 Phase 1 的紀律：只用已完成的台股交易日，來源過舊（最新完成交易日距今逾 14 天，已含春節長假的尺度）或抓不到的股票顯示「資料不足」並排除在所有統計之外，絕不用舊資料算燈號。選股池只限觀察名單 ${poolCount} 檔。`
            : "資料守門沿用 Phase 1：只用已完成的美股交易日，來源過舊或抓不到的股票顯示「資料不足」並排除在所有統計之外，絕不用舊資料算燈號。"}
        </p>
        <div className="params-btnrow">
          <button
            type="button"
            className="refresh-btn"
            disabled={run.isPending}
            onClick={() => run.mutate()}
          >
            {run.isPending
              ? "回放計算中…"
              : diagnostic
                ? d
                  ? "重新執行近 3 年診斷對照"
                  : "執行近 3 年診斷對照"
                : d
                  ? "重新執行回放"
                  : "執行回放＋Walk-Forward"}
          </button>
          {run.isError && (
            <span style={{ fontSize: 13 }} role="status">
              回放執行失敗，請稍後再試。
            </span>
          )}
          {d && (
            <span className="sub" role="status">
              {showingStored
                ? `顯示最近一次存檔${diagnostic ? "診斷" : ""}結論（執行時間 ${fmtExecutedAt(d.executedAt)}・台北，基準日 ${d.asOf ?? "—"}${diagnostic && d.windowFrom ? `，燈號日 ${d.windowFrom} – ${d.windowTo ?? d.asOf ?? "—"}` : ""}）；重新執行會以最新日線重算並存一筆新的${diagnostic ? "診斷存檔（不覆蓋近 1 年版判定結論）" : ""}。`
                : `${d.message}${d.executedAt ? ` 本次結果已存檔（執行時間 ${fmtExecutedAt(d.executedAt)}・台北）。` : ""}`}
            </span>
          )}
        </div>
        {!d && !run.isPending && (
          <p className="sub" style={{ marginBottom: 0 }}>
            {latestQ.isLoading
              ? "讀取存檔結論中…"
              : diagnostic
                ? "尚無近 3 年診斷存檔。"
                : "尚無存檔結論。"}
            {diagnostic ? (
              <>
                診斷對照會即時抓取 {poolCount} 檔近 3
                年日線（另含窗口前暖機日）並逐日重算燈號
                {tw ? "（台股首次執行逐月抓證交所 STOCK_DAY 約需數分鐘，之後已存月份不重抓、重跑較快）" : "（約需數秒至數十秒）"}
                ，計分與四條準則與近 1
                年版完全相同，結果另外存檔作診斷對照——不覆蓋近 1
                年版判定結論，即使四條全過也不自動開{gateAccount}、不改門檻。
              </>
            ) : (
              <>
                回放會即時抓取 {poolCount}{" "}
                檔近 1 年日線並逐日重算燈號（約需數秒），結果含每檔與總計的命中率、燈號分布、翻燈頻率與
                walk-forward 結論——也就是能不能進{gateTarget}（{gateAccount}）的判斷依據；執行後結果與門檻判定會存檔，成績頁與本頁下次開啟直接顯示最近一次結論與執行時間。
              </>
            )}
          </p>
        )}
        {run.isPending && (
          <p className="sub" style={{ marginBottom: 0 }}>
            計算中…逐日重算 {poolCount} 檔燈號並計分，含 walk-forward 選參／驗證。
            {diagnostic && tw
              ? "台股近 3 年版逐月抓取證交所 STOCK_DAY 月報（已存月份不重抓），首次執行約需數分鐘，請勿關閉頁面。"
              : ""}
          </p>
        )}
      </section>

      {d?.ok && (
        <>
          <section
            className="card"
            aria-label={diagnostic ? "燈號回放近 3 年診斷總計" : "燈號回放總計"}
          >
            <h2>
              {diagnostic ? "診斷對照總計（近 3 年）" : "回放總計"}（{d.stocksOk}／{d.stocksTotal} 檔合計
              {d.stocksOk < d.stocksTotal ? "，資料不足者已排除" : ""}）
            </h2>
            <p className="sub">
              共 {fmtInt(d.totals.days)} 個燈號日・分布：買進{" "}
              {fmtInt(d.totals.distBuy)}（
              {d.totals.days > 0
                ? ((d.totals.distBuy / d.totals.days) * 100).toFixed(1)
                : "0.0"}
              %）／觀望 {fmtInt(d.totals.distWatch)}／避開{" "}
              {fmtInt(d.totals.distAvoid)}／抄底觀察{" "}
              {fmtInt(d.totals.distBottom)}。翻燈共 {fmtInt(d.totals.flips)}{" "}
              次，其中買進↔觀望 {fmtInt(d.totals.buyWatchFlips)} 次；
              <b>%b 刀鋒</b>：{fmtInt(d.totals.pctbEdgeDays)}{" "}
              個觀望日的買進條件只差 %b 超過{" "}
              {d.thresholds.pctbBuyMax} 一條未過，其中{" "}
              {fmtInt(d.totals.pctbEdgeFlips)} 次直接造成買進↔觀望翻燈。
              買進燈號共 {fmtInt(d.totals.distBuy)} 日、分成{" "}
              {fmtInt(d.totals.buyRuns)} 段，平均每段持續{" "}
              {d.totals.avgBuyRunDays == null
                ? "—"
                : d.totals.avgBuyRunDays.toFixed(2)}{" "}
              個交易日。
            </p>
            <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>計分項目</th>
                  <th className="r">命中率</th>
                  <th className="r">對</th>
                  <th className="r">錯</th>
                  <th className="r hide-m">計分樣本</th>
                  <th className="r hide-m">平均每筆損益（期望值）</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <b>買進・5 日</b>
                  </td>
                  <td className="r">{fmtRate(d.totals.scores.buy5.hitRate)}</td>
                  <td className="r num">{d.totals.scores.buy5.right}</td>
                  <td className="r num">{d.totals.scores.buy5.wrong}</td>
                  <td className="r num hide-m">{d.totals.scores.buy5.scored}</td>
                  <td className={`r hide-m ${chgCls(d.totals.scores.buy5.avgRet)}`}>
                    {fmtPct(d.totals.scores.buy5.avgRet)}
                  </td>
                </tr>
                <tr>
                  <td>
                    <b>買進・20 日</b>
                  </td>
                  <td className="r">{fmtRate(d.totals.scores.buy20.hitRate)}</td>
                  <td className="r num">{d.totals.scores.buy20.right}</td>
                  <td className="r num">{d.totals.scores.buy20.wrong}</td>
                  <td className="r num hide-m">{d.totals.scores.buy20.scored}</td>
                  <td className={`r hide-m ${chgCls(d.totals.scores.buy20.avgRet)}`}>
                    {fmtPct(d.totals.scores.buy20.avgRet)}
                  </td>
                </tr>
                <tr>
                  <td>
                    <b>避開・5 日</b>
                  </td>
                  <td className="r">{fmtRate(d.totals.scores.avoid5.hitRate)}</td>
                  <td className="r num">{d.totals.scores.avoid5.right}</td>
                  <td className="r num">{d.totals.scores.avoid5.wrong}</td>
                  <td className="r num hide-m">{d.totals.scores.avoid5.scored}</td>
                  <td className={`r hide-m ${chgCls(d.totals.scores.avoid5.avgPnl)}`}>
                    {fmtPnl(d.totals.scores.avoid5.avgPnl)}
                  </td>
                </tr>
                <tr>
                  <td>
                    <b>避開・20 日</b>
                  </td>
                  <td className="r">{fmtRate(d.totals.scores.avoid20.hitRate)}</td>
                  <td className="r num">{d.totals.scores.avoid20.right}</td>
                  <td className="r num">{d.totals.scores.avoid20.wrong}</td>
                  <td className="r num hide-m">{d.totals.scores.avoid20.scored}</td>
                  <td className={`r hide-m ${chgCls(d.totals.scores.avoid20.avgPnl)}`}>
                    {fmtPnl(d.totals.scores.avoid20.avgPnl)}
                  </td>
                </tr>
                <tr>
                  <td>
                    <b>抄底觀察・10 日反彈</b>
                  </td>
                  <td className="r">{fmtRate(d.totals.scores.bottom10.hitRate)}</td>
                  <td className="r num">{d.totals.scores.bottom10.right}</td>
                  <td className="r num">{d.totals.scores.bottom10.wrong}</td>
                  <td className="r num hide-m">{d.totals.scores.bottom10.scored}</td>
                  <td className={`r hide-m ${chgCls(d.totals.scores.bottom10.avgPnl)}`}>
                    {fmtPnl(d.totals.scores.bottom10.avgPnl)}
                  </td>
                </tr>
              </tbody>
            </table>
            </div>
            <ExpectancyLine
              segment={d.totals.scores}
              label={`v1 基準全窗口（近 ${windowYears} 年）`}
            />
            <p className="sub" style={{ marginTop: 8 }}>
              計分樣本小於燈號日數，是因為回放末段的燈號還沒有足夠的後續交易日可計分（未計分、不猜測）。命中率的分母只含已判定對／錯的樣本；後續收盤恰好持平（0%）的樣本另計、不入分母。平均每筆損益：買進＝後續報酬、避開＝避掉的跌幅（後續上漲則為負、是機會成本）、抄底＝反彈交易出場報酬（先達 +5% 或先破 −5% 的收盤出場，未觸發則窗口末收盤）。抄底觀察是觀察旗標、不是買進訊號，它的命中率只用來描述「亮燈後 10 日內是否出現像樣的反彈」。
            </p>
          </section>

          <section
            className="card"
            aria-label={diagnostic ? "每檔燈號回放近 3 年診斷明細" : "每檔燈號回放明細"}
          >
            <h2>{diagnostic ? "每檔明細（近 3 年診斷）" : "每檔明細"}</h2>
            <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>股票</th>
                  <th>最新燈號</th>
                  <th className="r hide-m">燈號日</th>
                  <th className="r hide-m">分布 買／望／避／抄</th>
                  <th className="r">翻燈</th>
                  <th className="r hide-m">%b 刀鋒日／翻燈</th>
                  <th className="r">買進 5 日</th>
                  <th className="r">買進 20 日</th>
                  <th className="r hide-m">避開 20 日</th>
                  <th className="r hide-m">抄底 10 日</th>
                  <th className="r hide-m">買進平均報酬 20 日</th>
                </tr>
              </thead>
              <tbody>
                {d.stocks.map((s) => (
                  <tr key={s.symbol}>
                    <td>
                      <b>{s.symbol}</b>{" "}
                      <span className="sub">{s.name}</span>
                    </td>
                    {s.ok ? (
                      <>
                        <td>
                          <span className={lightTagClass(s.latestLight)}>
                            {s.latestLight ? LIGHT_LABEL[s.latestLight] : "—"}
                          </span>{" "}
                          <span className="sub">{s.lastDate ?? ""}</span>
                        </td>
                        <td className="r num hide-m">{s.days}</td>
                        <td className="r num hide-m">
                          {s.distBuy}／{s.distWatch}／{s.distAvoid}／{s.distBottom}
                        </td>
                        <td className="r num">{s.flips}</td>
                        <td className="r num hide-m">
                          {s.pctbEdgeDays}／{s.pctbEdgeFlips}
                        </td>
                        <td className="r">{rateCell(s.scores.buy5)}</td>
                        <td className="r">{rateCell(s.scores.buy20)}</td>
                        <td className="r hide-m">{rateCell(s.scores.avoid20)}</td>
                        <td className="r hide-m">{rateCell(s.scores.bottom10)}</td>
                        <td className={`r hide-m ${chgCls(s.scores.buy20.avgRet)}`}>
                          {fmtPct(s.scores.buy20.avgRet)}
                        </td>
                      </>
                    ) : (
                      <td colSpan={10}>
                        <span className="tag">資料不足</span>{" "}
                        <span className="sub">{s.message}</span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
            <p className="sub" style={{ marginTop: 8 }}>
              {diagnostic
                ? "「最新燈號」是回放最後一日（最新完成交易日）的燈號；燈號日數即每檔在近 3 年窗口內的實際天數，上市未滿 3 年者較少。遞迴指標（RSI／MACD／KD）以抓取起點為種子，最新燈號與近 1 年版／即時燈號可能因種子不同而微差。"
                : tw
                  ? "「最新燈號」是回放最後一日（最新完成交易日）的燈號，與觀察名單頁台股區塊的即時燈號同一套計算，應完全一致。"
                  : "「最新燈號」是回放最後一日（最新完成交易日）的燈號，與觀察名單頁的即時燈號同一套計算，應完全一致（驗證錨點：BIIB 2026-12-08 買進、FTNT 2026-12-08 觀望——FTNT 當日 %b 1.10 只差 %b 上限一條）。"}
            </p>
          </section>

          {wf && (
            <section
              className="card"
              aria-label={diagnostic ? "燈號 Walk-Forward 近 3 年診斷" : "燈號 Walk-Forward 驗證"}
            >
              <h2>
                Walk-Forward：選參段 vs 驗證段
                {diagnostic ? "（近 3 年診斷）" : ""}
              </h2>
              <p className="sub">
                每檔燈號日按日期切分：選參段（前 {wf.splitPct}%）
                {wf.inFrom ?? "—"} ～ {wf.inTo ?? "—"}（{fmtInt(wf.inSample.days)}{" "}
                個燈號日）；驗證段（後 {100 - wf.splitPct}%）
                {wf.outFrom ?? "—"} ～ {wf.outTo ?? "—"}（
                {fmtInt(wf.outSample.days)} 個燈號日）。下表兩段都用<b>v1 基準規則</b>計分（方向＋期望值雙軌）；差距為驗證段減選參段，負值代表規則在沒看過的資料上變差。
              </p>
              <SegmentRows inSample={wf.inSample} outSample={wf.outSample} />
              <ExpectancyLine segment={wf.inSample} label="v1 選參段" />
              <ExpectancyLine segment={wf.outSample} label="v1 驗證段" />
              <h3 style={{ marginTop: 16 }}>
                v2 結構候選（避開加跌勢延續確認＋抄底反彈判定放寬，門檻數值不動）
              </h3>
              <p className="sub">
                三個預先宣告的候選結構在同一 60/40
                切分上計分：選參段以整體期望值挑選，驗證段原封不動與 v1
                基準比較。舊的 %b／RSI
                門檻網格已退場——選參段調門檻在驗證段從未贏過現行值，這次改結構、不手調參數。
              </p>
              <StructureCandidateTable d={d} />
              <h3 style={{ marginTop: 16 }}>
                {diagnostic
                  ? "診斷對照判定（不作為進場判定）"
                  : tw
                    ? "選股帳戶門檻判定"
                    : "Phase 2 門檻判定"}
                ：<span className={gateClass}>{wf.gateTitle}</span>
              </h3>
              <p className="sub">
                {diagnostic ? (
                  <>
                    四條準則與近 1 年版完全相同（2026-12-10
                    確認），逐條列明如下；但本區只是把窗口拉長的診斷對照，
                    <b>
                      不作為進{gateTarget}的判定——判定仍以近 1
                      年版存檔結論為準，即使本區四條全過也不自動開{gateAccount}、不改任何門檻
                    </b>
                    。
                  </>
                ) : (
                  <>
                    通過標準共四條（2026-12-10 確認），<b>四條全過才算通過、才能進{gateTarget}</b>；任一條未過就不進{gateTarget}，未過的條目逐條列明如下。
                  </>
                )}
              </p>
              <div className="tbl-scroll">
              <table className="mini">
                <thead>
                  <tr>
                    <th>準則</th>
                    <th>實際數字</th>
                    <th>結果</th>
                  </tr>
                </thead>
                <tbody>
                  {wf.criteria.map((c) => (
                    <tr key={c.key}>
                      <td>
                        <b>{c.title}</b>
                      </td>
                      <td>{c.detail}</td>
                      <td>
                        {c.pass ? (
                          <span className="tag good">✓ 通過</span>
                        ) : (
                          <span className="tag bad">✗ 未過</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <ul className="params-log" style={{ marginTop: 6 }}>
                {wf.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              {wf.proposals.length > 0 && (
                <>
                  <h3 style={{ marginTop: 12 }}>門檻提案（僅提案，未自動修改）</h3>
                  <ul className="params-log" style={{ marginTop: 6 }}>
                    {wf.proposals.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </>
              )}
              <p className="sub" style={{ marginTop: 8 }}>
                四條準則的口徑（Phase 2 門檻本次不動）：一、樣本以計分樣本計（買進／避開用 20 日、抄底觀察用反彈窗口）。二、合計命中率＝買進與避開的對／錯筆數合併計算（亂猜基準 50%）。三、walk-forward 用合計 20 日命中率比較前後段。四、買進平均持續＝買進燈號總日數 ÷ 連續買進段數（{poolCount} 檔合計）。上表判定的是 v1 基準；v2 候選以同一組準則判定的通過數見上方候選表，候選全過也不自動開帳、由你看完 v2 數字再決定。
              </p>
            </section>
          )}
        </>
      )}

      {d && !d.ok && (
        <section
          className="card"
          aria-label={diagnostic ? "燈號回放近 3 年診斷無資料" : "燈號回放無資料"}
        >
          <p className="sub" style={{ margin: 0 }}>
            {d.message}來源暫時無回應或資料過舊時不硬算——請稍後再執行一次。
          </p>
        </section>
      )}
    </>
  );
}

/** 成績 page 燈號回放 group (added 2026-12-13): the latest archived
 *  replay conclusion per market — gate verdict, the four criteria
 *  pass/fail, headline hit rates and the execution time — read
 *  from signal_replay_runs via getLatestSignalReplayRuns, no
 *  recomputation. Running a replay lives on the 回測 page's 燈號回放
 *  tabs; this section only reports the stored verdict. The 近 1 年
 *  run is the gate verdict; the 近 3 年 diagnostic (added
 *  2026-12-13) is listed separately under it as a comparison only
 *  and never replaces the verdict. */
function CriteriaTable({ run }: { run: Replay }) {
  return (
    <div className="tbl-scroll">
      <table className="mini">
        <thead>
          <tr>
            <th>準則</th>
            <th>實際數字</th>
            <th>結果</th>
          </tr>
        </thead>
        <tbody>
          {run.walkForward.criteria.map((c) => (
            <tr key={c.key}>
              <td>
                <b>{c.title}</b>
              </td>
              <td>{c.detail}</td>
              <td>
                {c.pass ? (
                  <span className="tag good">✓ 通過</span>
                ) : (
                  <span className="tag bad">✗ 未過</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function gateTagClass(run: Replay | null): string {
  return run?.walkForward.gate === "pass"
    ? "tag good"
    : run?.walkForward.gate === "fail"
      ? "tag bad"
      : "tag";
}

/** Selected v2 candidate + out-of-sample verdict of one stored run. */
function CandidateLine({ run, label }: { run: Replay; label: string }) {
  const wf = run.walkForward;
  const selected = (wf.structureCandidates ?? []).find((c) => c.isSelected);
  if (!selected) {
    return (
      <p className="sub">
        {label}v2 候選：此存檔尚無候選評估（舊版存檔），重新執行回放即會產生。
      </p>
    );
  }
  return (
    <p className="sub">
      {label}v2 候選：選參段選出<b>{selected.label}</b>，驗證段期望值{" "}
      {fmtPnl(selected.outSample.expectancy.overallAvgPnl)} vs v1{" "}
      {fmtPnl(wf.outSample.expectancy.overallAvgPnl)}、合計方向{" "}
      {fmtRate(combined20Rate(selected.outSample))} vs v1{" "}
      {fmtRate(combined20Rate(wf.outSample))}——
      {selected.beatsV1Out ? (
        <span className="tag good">驗證段贏 v1</span>
      ) : (
        <span className="tag bad">驗證段未贏 v1</span>
      )}
      ；候選四準則通過 {selected.criteriaPassCount}／4（門檻不變，全過也不自動開帳）。
    </p>
  );
}

export function SignalReplayLatestSection() {
  const latestQ = useQuery({
    queryKey: ["signalReplayLatest"],
    queryFn: () => api.getLatestSignalReplayRuns({}),
    staleTime: 5 * 60 * 1000,
  });
  const blocks: Array<{
    key: "us" | "tw";
    title: string;
    gateNote: string;
    run: Replay | null;
    diag: Replay | null;
    ruleState:
      | ApiResponse<typeof api, "getLatestSignalReplayRuns">["usRuleState"]
      | undefined;
  }> = [
    {
      key: "us",
      title: "美股燈號回放・Phase 1b 最近結論（近 1 年・判定版）",
      gateNote: "Phase 2 美股模擬帳戶維持不進；存檔通過也不自動開帳，門檻不更動。",
      run: latestQ.data?.us ?? null,
      diag: latestQ.data?.us3y ?? null,
      ruleState: latestQ.data?.usRuleState,
    },
    {
      key: "tw",
      title: "台股燈號回放・Phase 3 最近結論（近 1 年・判定版）",
      gateNote: "選股帳戶未建立；存檔通過也不自動開帳，門檻不更動。",
      run: latestQ.data?.tw ?? null,
      diag: latestQ.data?.tw3y ?? null,
      ruleState: latestQ.data?.twRuleState,
    },
  ];
  return (
    <>
      {blocks.map(({ key, title, gateNote, run: d, diag, ruleState }) => {
        const wf = d?.walkForward;
        return (
          <section className="card" key={key} aria-label={title}>
            <h2>{title}</h2>
            {ruleState && (
              <p className="sub">
                日常燈號規則：
                {ruleState.decided
                  ? ruleState.ruleVersion === "v2"
                    ? ruleState.pending
                      ? `已判定採用 v2，自 ${ruleState.effectiveFrom} 起生效（目前仍為 v1；歷史列逐筆標版本、v1／v2 不混算）`
                      : `${ruleState.activeLabel}（歷史列逐筆標版本、v1／v2 不混算；下方回放總計仍以 v1 為基準對照）`
                    : "維持規則 v1（v2 候選未在 1 年＋3 年驗證段都贏過 v1，不硬改）"
                  : "規則 v1（v2 採用判定尚未記錄）"}
                。
              </p>
            )}
            {latestQ.isLoading ? (
              <p className="sub" style={{ marginBottom: 0 }}>
                讀取存檔結論中…
              </p>
            ) : !d || !wf ? (
              <p className="sub" style={{ marginBottom: 0 }}>
                尚無存檔結論。請到「回測」頁的燈號回放分頁執行一次回放＋
                Walk-Forward，結果與門檻判定會存檔，之後這裡直接顯示最近一次結論與執行時間，不需重算。
              </p>
            ) : (
              <>
                <p className="sub">
                  門檻判定：
                  <span className={gateTagClass(d)}>{wf.gateTitle}</span>
                  ・執行時間 {fmtExecutedAt(d.executedAt)}（台北）・基準日{" "}
                  {d.asOf ?? "—"}・{d.stocksOk}／{d.stocksTotal} 檔・共{" "}
                  {fmtInt(d.totals.days)} 個燈號日、翻燈{" "}
                  {fmtInt(d.totals.flips)} 次。{gateNote}
                </p>
                <p className="sub">
                  命中率：買進 5 日 {fmtRate(d.totals.scores.buy5.hitRate)}／
                  20 日 {fmtRate(d.totals.scores.buy20.hitRate)}；避開 5 日{" "}
                  {fmtRate(d.totals.scores.avoid5.hitRate)}／20 日{" "}
                  {fmtRate(d.totals.scores.avoid20.hitRate)}；抄底觀察 10
                  日反彈 {fmtRate(d.totals.scores.bottom10.hitRate)}
                  （觀察旗標，不是買進訊號）。
                </p>
                <ExpectancyLine segment={d.totals.scores} label="近 1 年 v1 基準" />
                <CandidateLine run={d} label="近 1 年" />
                <CriteriaTable run={d} />
                {wf.reasons.length > 0 && (
                  <ul className="params-log" style={{ marginTop: 6 }}>
                    {wf.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {!latestQ.isLoading && (
              <>
                <h3 style={{ marginTop: 16 }}>
                  近 3 年診斷對照（不作為判定）
                </h3>
                {!diag ? (
                  <p className="sub" style={{ marginBottom: 0 }}>
                    尚無近 3 年診斷存檔。請到「回測」頁的燈號回放分頁執行「近
                    3
                    年診斷對照」——引擎、門檻、計分與四條準則與上方近
                    1 年版相同，只是窗口拉長；結果另外存檔，不覆蓋上方判定結論。
                  </p>
                ) : (
                  <>
                    <p className="sub">
                      診斷判定：
                      <span className={gateTagClass(diag)}>
                        {diag.walkForward.gateTitle}
                      </span>
                      ・執行時間 {fmtExecutedAt(diag.executedAt)}
                      （台北）・燈號日 {diag.windowFrom ?? "—"} –{" "}
                      {diag.windowTo ?? diag.asOf ?? "—"}・{diag.stocksOk}／
                      {diag.stocksTotal} 檔・共 {fmtInt(diag.totals.days)}{" "}
                      個燈號日、翻燈 {fmtInt(diag.totals.flips)}{" "}
                      次。本診斷不作為判定，判定仍以上方近 1
                      年版結論為準；即使四條全過也不自動開帳、不改門檻。
                    </p>
                    <p className="sub">
                      命中率（近 3 年）：買進 5 日{" "}
                      {fmtRate(diag.totals.scores.buy5.hitRate)}／20 日{" "}
                      {fmtRate(diag.totals.scores.buy20.hitRate)}；避開 5 日{" "}
                      {fmtRate(diag.totals.scores.avoid5.hitRate)}／20 日{" "}
                      {fmtRate(diag.totals.scores.avoid20.hitRate)}
                      ；抄底觀察 10 日反彈{" "}
                      {fmtRate(diag.totals.scores.bottom10.hitRate)}
                      （觀察旗標，不是買進訊號）。
                    </p>
                    <ExpectancyLine
                      segment={diag.totals.scores}
                      label="近 3 年 v1 基準"
                    />
                    <CandidateLine run={diag} label="近 3 年" />
                    <CriteriaTable run={diag} />
                  </>
                )}
                <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
                  每檔明細、walk-forward
                  選參／驗證對照與 v2 結構候選表在「回測」頁的燈號回放分頁（近
                  1 年判定版與近 3
                  年診斷版各一區，開啟即顯示同一筆存檔）；重新執行會以最新日線重算並存一筆新的。
                </p>
              </>
            )}
          </section>
        );
      })}
    </>
  );
}

/** 成績頁燈號回放摘要卡 (2026-12-16 整併）: one line per market —
 *  近 1 年買進／避開 20 日命中率＋每筆期望值 from the same stored
 *  runs (getLatestSignalReplayRuns, same query key as the full
 *  section) — plus a jump to the 回測 page's 燈號回放 group, where
 *  execution, 3-year diagnostics and the gate verdict live. */
export function SignalReplaySummaryCard({
  onGoFull,
}: {
  onGoFull: () => void;
}) {
  const latestQ = useQuery({
    queryKey: ["signalReplayLatest"],
    queryFn: () => api.getLatestSignalReplayRuns({}),
    staleTime: 5 * 60 * 1000,
  });
  const rows: Array<{ label: string; run: Replay | null }> = [
    { label: "台股", run: latestQ.data?.tw ?? null },
    { label: "美股", run: latestQ.data?.us ?? null },
  ];
  return (
    <section className="card" aria-label="燈號回放摘要">
      <h2 style={{ fontSize: 19 }}>燈號回放・近 1 年摘要</h2>
      {latestQ.isLoading ? (
        <p className="sub" style={{ marginBottom: 0 }}>
          讀取存檔結論中…
        </p>
      ) : (
        rows.map(({ label, run }) => (
          <p className="sub" key={label} style={{ marginBottom: 4 }}>
            {label}：
            {run ? (
              <>
                買進 20 日命中率 {fmtRate(run.totals.scores.buy20.hitRate)}
                ・避開 20 日命中率 {fmtRate(run.totals.scores.avoid20.hitRate)}
                ・每筆期望值{" "}
                <b className={chgCls(run.totals.scores.expectancy?.overallAvgPnl)}>
                  {fmtPnl(run.totals.scores.expectancy?.overallAvgPnl)}
                </b>
                （基準日 {run.asOf ?? "—"}・執行 {fmtExecutedAt(run.executedAt)}）
              </>
            ) : (
              "尚無存檔結論，請到回測頁燈號回放組執行一次。"
            )}
          </p>
        ))
      )}
      <button
        type="button"
        className="params-link-btn"
        onClick={onGoFull}
        style={{ marginTop: 6 }}
      >
        看完整回放 → 回測頁燈號回放組
      </button>
    </section>
  );
}
