// Self-hosted port: the US tab (Phase 1b) and the Taiwan tab (Phase 3).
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
import { useMutation } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { chgCls, fmtInt, fmtPct, InfoTip } from "./shared";

type Replay = ApiResponse<typeof api, "runSignalLightReplay">;
type Segment = Replay["totals"]["scores"];
/** Structural bucket: buy buckets also carry avgRet, the rest do not. */
type Bucket = {
  scored: number;
  right: number;
  wrong: number;
  flat: number;
  hitRate: number | null;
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
    ret?: boolean;
  }> = [
    { label: "買進・5 日", pick: (s) => s.buy5, ret: true },
    { label: "買進・20 日", pick: (s) => s.buy20, ret: true },
    { label: "避開・5 日", pick: (s) => s.avoid5 },
    { label: "避開・20 日", pick: (s) => s.avoid20 },
    { label: "抄底觀察・10 日反彈", pick: (s) => s.bottom10 },
  ];
  return (
    <table className="mini">
      <thead>
        <tr>
          <th>計分項目</th>
          <th className="r">選參段命中率（對/計分）</th>
          <th className="r">驗證段命中率（對/計分）</th>
          <th className="r hide-m">差距（百分點）</th>
          {rows.some((r) => r.ret) && <th className="r hide-m">買進平均後續報酬（選參／驗證）</th>}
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
              {rows.some((x) => x.ret) && (
                <td className="r hide-m">
                  {r.ret ? (
                    <>
                      <span className={chgCls(a.avgRet)}>{fmtPct(a.avgRet)}</span>
                      {" ／ "}
                      <span className={chgCls(b.avgRet)}>{fmtPct(b.avgRet)}</span>
                    </>
                  ) : (
                    "—"
                  )}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function SignalLightReplay() {
  return <SignalReplayPanel variant="us" />;
}

export function TwSignalLightReplay() {
  return <SignalReplayPanel variant="tw" />;
}

function SignalReplayPanel({ variant }: { variant: "us" | "tw" }) {
  const tw = variant === "tw";
  const run = useMutation({
    mutationFn: async () =>
      tw
        ? await api.runTwSignalLightReplay({})
        : await api.runSignalLightReplay({}),
  });
  const d: Replay | undefined = run.data;
  const wf = d?.walkForward;
  const gateClass =
    wf?.gate === "pass"
      ? "tag good"
      : wf?.gate === "fail"
        ? "tag bad"
        : "tag";
  const poolCount = tw ? 32 : 13;
  const gateTarget = tw ? "選股帳戶" : "Phase 2";
  const gateAccount = tw ? "選股帳戶" : "美股模擬帳戶";

  return (
    <>
      <section className="card" aria-label="燈號回放說明">
        <h2>
          {tw ? "台股燈號回放・Phase 3 驗證" : "美股燈號回放・Phase 1b 驗證"}
          <InfoTip
            text={
              tw
                ? "對觀察名單頁台股區塊的燈號引擎 v1（computeSignalLight，與美股同一套）做歷史回放：選股池就是觀察名單 32 檔（不含名單以外的股票），用 Yahoo Finance 近 1 年日線（.TW／.TWO），逐日只用當日以前的資料重算燈號，再照研究報告 3.4 節計分——買進看往後 5／20 個交易日收盤漲跌、避開看往後是否下跌、抄底觀察看 10 個交易日內是否先反彈 +5%（中途未先破 −5%）、觀望不計分。Walk-forward 把每檔的燈號日按日期切成選參段（前 60%）與驗證段（後 40%）：選參段只用來在一組預先宣告的 %b 上限／RSI 上限候選組合中選參，驗證段原封不動地檢驗——用來判斷門檻有沒有過擬合。本頁只驗證：SIGNAL_LIGHT_THRESHOLDS 不更動，勝出的候選組合只列為提案、不自動採用；本階段不建選股模擬帳戶，回放通過才會另行評估。"
                : "對觀察名單頁的燈號引擎 v1（computeSignalLight）做歷史回放：美股 13 檔用 Yahoo Finance 近 1 年日線，逐日只用當日以前的資料重算燈號，再照研究報告 3.4 節計分——買進看往後 5／20 個交易日收盤漲跌、避開看往後是否下跌、抄底觀察看 10 個交易日內是否先反彈 +5%（中途未先破 −5%）、觀望不計分。Walk-forward 把每檔的燈號日按日期切成選參段（前 60%）與驗證段（後 40%）：選參段只用來在一組預先宣告的 %b 上限／RSI 上限候選組合中選參，驗證段原封不動地檢驗——用來判斷門檻有沒有過擬合。本頁只驗證：SIGNAL_LIGHT_THRESHOLDS 不更動，勝出的候選組合只列為提案、不自動採用。"
            }
          />
        </h2>
        <p className="sub">
          驗證對象是現行燈號規則 v1（買進 %b{" "}
          {d ? `${d.thresholds.pctbBuyMin}–${d.thresholds.pctbBuyMax}` : "0.5–1.05"}
          、RSI{" "}
          {d ? `${d.thresholds.rsiBuyMin}–${d.thresholds.rsiBuyMax}` : "50–75"}
          等門檻，全數照附錄 10.2 的預設值，<b>本次不調整任何門檻</b>）。
          {tw
            ? "資料守門沿用 Phase 1 的紀律：只用已完成的台股交易日，來源過舊（最新完成交易日距今逾 14 天，已含春節長假的尺度）或抓不到的股票顯示「資料不足」並排除在所有統計之外，絕不用舊資料算燈號。選股池只限觀察名單 32 檔。"
            : "資料守門沿用 Phase 1：只用已完成的美股交易日，來源過舊或抓不到的股票顯示「資料不足」並排除在所有統計之外，絕不用舊資料算燈號。"}
        </p>
        <div className="params-btnrow">
          <button
            type="button"
            className="refresh-btn"
            disabled={run.isPending}
            onClick={() => run.mutate()}
          >
            {run.isPending ? "回放計算中…" : d ? "重新執行回放" : "執行回放＋Walk-Forward"}
          </button>
          {run.isError && (
            <span style={{ fontSize: 13 }} role="status">
              回放執行失敗，請稍後再試。
            </span>
          )}
          {d && (
            <span className="sub" role="status">
              {d.message}
            </span>
          )}
        </div>
        {!d && !run.isPending && (
          <p className="sub" style={{ marginBottom: 0 }}>
            尚未執行。回放會即時抓取 {poolCount}{" "}
            檔近 1 年日線並逐日重算燈號（約需數秒），結果含每檔與總計的命中率、燈號分布、翻燈頻率與
            walk-forward 結論——也就是能不能進{gateTarget}（{gateAccount}）的判斷依據。
          </p>
        )}
        {run.isPending && (
          <p className="sub" style={{ marginBottom: 0 }}>
            計算中…逐日重算 {poolCount} 檔燈號並計分，含 walk-forward 選參／驗證。
          </p>
        )}
      </section>

      {d?.ok && (
        <>
          <section className="card" aria-label="燈號回放總計">
            <h2>
              回放總計（{d.stocksOk}／{d.stocksTotal} 檔合計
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
            <table className="mini">
              <thead>
                <tr>
                  <th>計分項目</th>
                  <th className="r">命中率</th>
                  <th className="r">對</th>
                  <th className="r">錯</th>
                  <th className="r hide-m">計分樣本</th>
                  <th className="r hide-m">買進平均後續報酬</th>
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
                  <td className="r hide-m">—</td>
                </tr>
                <tr>
                  <td>
                    <b>避開・20 日</b>
                  </td>
                  <td className="r">{fmtRate(d.totals.scores.avoid20.hitRate)}</td>
                  <td className="r num">{d.totals.scores.avoid20.right}</td>
                  <td className="r num">{d.totals.scores.avoid20.wrong}</td>
                  <td className="r num hide-m">{d.totals.scores.avoid20.scored}</td>
                  <td className="r hide-m">—</td>
                </tr>
                <tr>
                  <td>
                    <b>抄底觀察・10 日反彈</b>
                  </td>
                  <td className="r">{fmtRate(d.totals.scores.bottom10.hitRate)}</td>
                  <td className="r num">{d.totals.scores.bottom10.right}</td>
                  <td className="r num">{d.totals.scores.bottom10.wrong}</td>
                  <td className="r num hide-m">{d.totals.scores.bottom10.scored}</td>
                  <td className="r hide-m">—</td>
                </tr>
              </tbody>
            </table>
            <p className="sub" style={{ marginTop: 8 }}>
              計分樣本小於燈號日數，是因為回放末段的燈號還沒有足夠的後續交易日可計分（未計分、不猜測）。命中率的分母只含已判定對／錯的樣本；後續收盤恰好持平（0%）的樣本另計、不入分母。抄底觀察是觀察旗標、不是買進訊號，它的命中率只用來描述「亮燈後 10 日內是否出現像樣的反彈」。
            </p>
          </section>

          <section className="card" aria-label="每檔燈號回放明細">
            <h2>每檔明細</h2>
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
            <p className="sub" style={{ marginTop: 8 }}>
              {tw
                ? "「最新燈號」是回放最後一日（最新完成交易日）的燈號，與觀察名單頁台股區塊的即時燈號同一套計算，應完全一致。"
                : "「最新燈號」是回放最後一日（最新完成交易日）的燈號，與觀察名單頁的即時燈號同一套計算，應完全一致（驗證錨點：BIIB 2026-12-08 買進、FTNT 2026-12-08 觀望——FTNT 當日 %b 1.10 只差 %b 上限一條）。"}
            </p>
          </section>

          {wf && (
            <section className="card" aria-label="燈號 Walk-Forward 驗證">
              <h2>Walk-Forward：選參段 vs 驗證段</h2>
              <p className="sub">
                每檔燈號日按日期切分：選參段（前 {wf.splitPct}%）
                {wf.inFrom ?? "—"} ～ {wf.inTo ?? "—"}（{fmtInt(wf.inSample.days)}{" "}
                個燈號日）；驗證段（後 {100 - wf.splitPct}%）
                {wf.outFrom ?? "—"} ～ {wf.outTo ?? "—"}（
                {fmtInt(wf.outSample.days)} 個燈號日）。下表兩段都用<b>現行 v1 門檻</b>計分；差距為驗證段減選參段，負值代表門檻在沒看過的資料上變差。
              </p>
              <SegmentRows inSample={wf.inSample} outSample={wf.outSample} />
              <h3 style={{ marginTop: 16 }}>候選門檻組合（只動 %b 上限／RSI 上限）</h3>
              <p className="sub">
                12 組候選在選參段以買進綜合命中率（5 日＋20 日）選出最佳一組，再原封不動放進驗證段與現行門檻比較。候選只影響買進與觀望的邊界（抄底觀察／避開不含這兩個門檻，結果不變）。
              </p>
              <table className="mini">
                <thead>
                  <tr>
                    <th>%b 上限</th>
                    <th>RSI 上限</th>
                    <th className="r">選參段買進命中率（計分）</th>
                    <th className="r">驗證段買進命中率（計分）</th>
                    <th>標記</th>
                  </tr>
                </thead>
                <tbody>
                  {wf.variants.map((v) => (
                    <tr key={`${v.pctbMax}-${v.rsiMax}`}>
                      <td className="num">{v.pctbMax.toFixed(2)}</td>
                      <td className="num">{v.rsiMax}</td>
                      <td className="r">
                        {v.inHitRate == null
                          ? "—"
                          : `${fmtRate(v.inHitRate)}（${v.inScored}）`}
                      </td>
                      <td className="r">
                        {v.outHitRate == null
                          ? "—"
                          : `${fmtRate(v.outHitRate)}（${v.outScored}）`}
                      </td>
                      <td>
                        {v.isCurrent && <span className="tag good">現行 v1</span>}{" "}
                        {v.isSelected && <span className="tag mid">選參最佳</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <h3 style={{ marginTop: 16 }}>
                {tw ? "選股帳戶門檻判定" : "Phase 2 門檻判定"}：
                <span className={gateClass}>{wf.gateTitle}</span>
              </h3>
              <p className="sub">
                通過標準共四條（2026-12-10 確認），<b>四條全過才算通過、才能進{gateTarget}</b>；任一條未過就不進{gateTarget}，未過的條目逐條列明如下。
              </p>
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
                四條準則的口徑：一、樣本以計分樣本計（買進／避開用 20 日、抄底觀察用 10 日反彈窗口）。二、合計命中率＝買進與避開的對／錯筆數合併計算（亂猜基準 50%）。三、walk-forward 用合計 20 日命中率比較前後段。四、買進平均持續＝買進燈號總日數 ÷ 連續買進段數（{poolCount} 檔合計）。門檻調整只列提案、不自動修改；選參最佳組合在驗證段的表現見上方候選表與理由列。
              </p>
            </section>
          )}
        </>
      )}

      {d && !d.ok && (
        <section className="card" aria-label="燈號回放無資料">
          <p className="sub" style={{ margin: 0 }}>
            {d.message}來源暫時無回應或資料過舊時不硬算——請稍後再執行一次。
          </p>
        </section>
      )}
    </>
  );
}
