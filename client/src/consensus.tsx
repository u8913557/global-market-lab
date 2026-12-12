// 八法共識分析 (成績 page, added 2026-12-12): consensus statistics over the
// stored final locks of the six daily structured tracks （方法1/3/4/5/7/8),
// a per-day consensus timeline, and per-regime hit rates. 方法2 （口訣） is
// intraday scenario text with no single pre-open locked direction and
// 方法6 is weekly — both are inventoried on the card with the exclusion
// reason, never merged into the daily vote. All figures come from
// getConsensusAnalysis (stored locks/grades only, no backtest rerun);
// scoring reuses the shared ±0.3% flat band. Facts only, no trading advice.
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { OutcomeTag, chgCls, fmtPct } from "./shared";

type Consensus = ApiResponse<typeof api, "getConsensusAnalysis">;
type Vote = Consensus["timeline"][number]["votes"][number];

const DIR_TEXT: Record<string, string> = {
  up: "漲",
  down: "跌",
  flat: "盤整",
};
const DIR_CLS: Record<string, string> = {
  up: "up",
  down: "down",
  flat: "flat",
};
const REGIME_TEXT: Record<string, string> = {
  bull: "多頭",
  bear: "空頭",
  range: "盤整",
};
const SHORT_LABEL: Record<string, string> = {
  gp: "法1",
  tech: "法3",
  arima: "法4",
  lstm: "法5",
  hht: "法7",
  bbands: "法8",
};

function VoteChips({ votes, showProb }: { votes: Vote[]; showProb?: boolean }) {
  return (
    <span className="cons-votes">
      {votes.map((v) => (
        <span
          key={v.method}
          className={`cons-vote ${v.direction ? DIR_CLS[v.direction] : "none"}`}
          title={`${v.label}${v.direction ? `：${DIR_TEXT[v.direction]}` : "：當日尚無鎖定"}`}
        >
          {SHORT_LABEL[v.method] ?? v.method}{" "}
          {v.direction ? DIR_TEXT[v.direction] : "—"}
          {showProb && v.probability != null
            ? ` ${v.probability.toFixed(0)}%`
            : ""}
        </span>
      ))}
    </span>
  );
}

function consensusText(
  direction: string | null,
  count: number,
  voters: number,
  pct: number,
  tied: boolean,
): string {
  if (voters === 0) return "尚無投票";
  if (tied || !direction) return `並列（最高 ${count}／${voters} 票）`;
  return `${count}／${voters} 票${DIR_TEXT[direction]}（${pct.toFixed(1)}%）`;
}

export function ConsensusSection() {
  const q = useQuery({
    queryKey: ["consensus-analysis"],
    queryFn: () => api.getConsensusAnalysis({}),
    staleTime: 5 * 60 * 1000,
  });
  const data = q.data;

  const groups = data?.stats.groups ?? [];
  const ranked = groups.filter((g) => g.hitRate != null);
  const strongest = ranked.reduce<(typeof ranked)[number] | null>(
    (b, g) => (b == null || (g.hitRate ?? 0) > (b.hitRate ?? 0) ? g : b),
    null,
  );
  const weakest = ranked.reduce<(typeof ranked)[number] | null>(
    (w, g) => (w == null || (g.hitRate ?? 100) < (w.hitRate ?? 100) ? g : w),
    null,
  );

  return (
    <section className="card" id="consensus" aria-label="八法共識分析">
      <h2>八法共識</h2>
      {q.isPending ? (
        <p className="sub">共識統計載入中…</p>
      ) : q.isError || !data ? (
        <div className="note-box" style={{ marginTop: 0 }}>
          共識統計載入失敗。
          <button
            type="button"
            className="refresh-btn"
            style={{ marginLeft: 8 }}
            onClick={() => void q.refetch()}
          >
            重新載入
          </button>
        </div>
      ) : (
        <>
          <p className="sub">
            日共識由六種日頻方法投票（方法1／3／4／5／7／8 的定案鎖定）；方法2
            口訣是盤中情境文字、沒有單一盤前鎖定方向，方法6
            是週頻，兩者不併入日共識（盤點見下方）。計分沿用既有規則：實際漲跌
            ±0.3% 內記盤整，任一邊盤整記未明確判定。
          </p>
          {data.stats.totalDays > 0 && strongest && weakest && (
            <div className="note-box" style={{ marginTop: 0 }}>
              目前已驗證共識日共 <b>{data.stats.totalDays} 日</b>（
              {data.stats.firstDate}～{data.stats.lastDate}，六法齊全{" "}
              {data.stats.intersectionDays} 日）。命中率最高的是「
              {strongest.voters} 法・{strongest.label}」
              {strongest.hitRate?.toFixed(1)}%（{strongest.samples}{" "}
              日），最低的是「{weakest.voters} 法・{weakest.label}」
              {weakest.hitRate?.toFixed(1)}%（{weakest.samples} 日）
              {groups.every((g) => g.insufficient)
                ? "；每一組都還在樣本不足（<20 日）階段，數字只能當累積觀察，不能下結論。"
                : "。"}
            </div>
          )}

          {data.latest && (
            <>
              <h3>
                最新鎖定共識（目標日 {data.latest.date}・
                {data.latest.kind === "final"
                  ? "定案 07:30 版"
                  : "初估 21:30 版"}
                ）
              </h3>
              <p className="score-line">
                <span>
                  共識：
                  <b>
                    {consensusText(
                      data.latest.consensusDirection,
                      data.latest.consensusCount,
                      data.latest.voterCount,
                      data.latest.consensusPct,
                      data.latest.tied,
                    )}
                  </b>
                </span>
              </p>
              <VoteChips votes={data.latest.votes} showProb />
              <p className="sub" style={{ marginTop: 6 }}>
                票面數字為各法鎖定的上漲機率；尚未驗收，收盤後計分。
              </p>
            </>
          )}

          {data.weeklyLatest && (
            <p className="sub" style={{ marginTop: 10 }}>
              方法6・週期望值（週頻，另列）：目標週至{" "}
              {data.weeklyLatest.targetWeekEnd}，
              {data.weeklyLatest.rows
                .map(
                  (r) =>
                    `${r.windowDays} 日窗${DIR_TEXT[r.direction] ?? r.direction}（期望 ${fmtPct(r.expectedPct)}）`,
                )
                .join("、")}
              。其他方法沒有週方向紀錄，不湊週共識。
            </p>
          )}

          <h3>共識統計（已驗證定案日）</h3>
          {groups.length === 0 ? (
            <p className="sub">尚無已驗證的定案鎖定日，統計待累積。</p>
          ) : (
            <div className="tbl-scroll">
              <table className="mini">
                <thead>
                  <tr>
                    <th>投票法數・共識強度</th>
                    <th className="r">樣本（日）</th>
                    <th className="r">對／錯／未判</th>
                    <th className="r">命中率</th>
                    <th className="r">實際平均漲跌</th>
                    <th className="r">平均絕對漲跌</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((g) => (
                    <tr key={`${g.voters}-${g.bucket}`}>
                      <td>
                        {g.voters} 法・{g.label}
                        {g.insufficient && (
                          <span className="tag mid" style={{ marginLeft: 6 }}>
                            樣本不足
                          </span>
                        )}
                      </td>
                      <td className="r">{g.samples}</td>
                      <td className="r">
                        {g.right}／{g.wrong}／{g.unclear}
                      </td>
                      <td className="r">
                        {g.hitRate != null ? `${g.hitRate.toFixed(1)}%` : "—"}
                      </td>
                      <td className={`r ${chgCls(g.avgChangePct)}`}>
                        {fmtPct(g.avgChangePct)}
                      </td>
                      <td className="r">{fmtPct(g.avgAbsChangePct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="sub">
            命中率＝共識方向對÷全部樣本日（三向口徑，未判不剔除）；方法7／8
            較晚加入，早期日期投票法數較少，故按法數分開分組。總樣本{" "}
            {data.stats.totalDays} 日＝各法已驗證定案日的聯集，其中六法齊全（交集）
            {data.stats.intersectionDays} 日。
          </p>

          <h3>每日共識時間軸（最近 {data.timeline.length} 個鎖定日）</h3>
          <div className="cons-timeline">
            {data.timeline.map((day) => (
              <div className="cons-day" key={`${day.date}-${day.kind}`}>
                <div className="cons-day-head">
                  <b>{day.date}</b>
                  <span className="cons-day-meta">
                    {day.kind === "final" ? "定案" : "初估"}
                    {day.regime ? `・${REGIME_TEXT[day.regime]}市況` : ""}
                  </span>
                  <span className="cons-day-cons">
                    {consensusText(
                      day.consensusDirection,
                      day.consensusCount,
                      day.voterCount,
                      day.consensusPct,
                      day.tied,
                    )}
                  </span>
                  {day.outcome ? (
                    <>
                      <span className={chgCls(day.actualChangePct)}>
                        實際 {fmtPct(day.actualChangePct)}
                      </span>
                      <OutcomeTag outcome={day.outcome} />
                    </>
                  ) : (
                    <span className="tag">未判</span>
                  )}
                </div>
                <VoteChips votes={day.votes} />
              </div>
            ))}
          </div>
          <p className="sub">
            「—」表示該法當日尚無鎖定（方法7 自 2026-12-09、方法8 自
            2026-12-10 起才有紀錄）；鎖定紀錄自 2026-11-30
            起累積，未滿 30 日就列實際有的日數。
          </p>

          <h3>市況適配（各法命中率）</h3>
          <p className="sub">
            市況定義（只用目標日前一交易日收盤時已知的資料）：前一交易日收盤對其
            20 日均線的乖離 &gt; +1% 記多頭、&lt; −1%
            記空頭、其餘記盤整。命中率為三向口徑（對÷全部樣本），樣本 &lt; 20
            標示樣本不足。
            {data.regimeUnknownDays > 0
              ? `另有 ${data.regimeUnknownDays} 日因指數歷史不足未分組。`
              : ""}
          </p>
          <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>市況</th>
                  {(data.regimes[0]?.methods ?? []).map((m) => (
                    <th key={m.method} className="r">
                      {SHORT_LABEL[m.method] ?? m.method}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.regimes.map((r) => (
                  <tr key={r.regime}>
                    <td>
                      <b>{r.label}</b>（{r.days} 日）
                      {r.insufficient && (
                        <span className="tag mid" style={{ marginLeft: 6 }}>
                          樣本不足
                        </span>
                      )}
                    </td>
                    {r.methods.map((m) => (
                      <td key={m.method} className="r">
                        {m.samples === 0 ? (
                          "—"
                        ) : (
                          <>
                            {m.hitRate != null
                              ? `${m.hitRate.toFixed(1)}%`
                              : "—"}
                            <span className="cons-cell-sub">
                              {m.right}／{m.samples}
                              {m.insufficient ? "・樣本不足" : ""}
                            </span>
                          </>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="sub">
            欄位為方法1／3／4／5／7／8；格內小字為對／樣本日數。方法7／8
            在多頭與盤整市況尚無樣本，顯示「—」。
          </p>

          <h3>資料盤點（八法鎖定與計分紀錄）</h3>
          <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>方法</th>
                  <th>紀錄表</th>
                  <th>紀錄期間</th>
                  <th className="r">鎖定列數</th>
                  <th className="r">已驗證</th>
                  <th>是否投票</th>
                </tr>
              </thead>
              <tbody>
                {data.inventory.map((row) => (
                  <tr key={row.method}>
                    <td>
                      <b>{row.label}</b>
                    </td>
                    <td>{row.table}</td>
                    <td>
                      {row.firstDate && row.lastDate
                        ? `${row.firstDate}～${row.lastDate}`
                        : "—"}
                    </td>
                    <td className="r">{row.lockRows}</td>
                    <td className="r">{row.gradedFinalDays}</td>
                    <td>
                      {row.included ? (
                        <span className="tag ok">納入</span>
                      ) : (
                        <span className="tag mid">排除</span>
                      )}
                      <span className="cons-cell-sub">{row.reason}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="sub">
            鎖定列數含初估與定案；「已驗證」對日頻方法為已計分的定案日數，方法2
            為已有收盤 verdict 的日數，方法6 為已計分的週列數。
          </p>
        </>
      )}
    </section>
  );
}
