// pages-scores/methods-b — P3 自 pages-scores.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { nextSessionDate } from "../../../server/src/trading-calendar";
import { InfoTip, MethodCallHead, fmtInt, fmtPrice } from "../shared";
import { SCORE_METHOD_LABELS } from "../snapshots";
import { STALE, qk } from "../query-keys";
import { LatestLockZone, ScoreLine, finalLockStat, lockStats } from "./foundation";
import type { HubView, IndexQuoteLike, Ledger, Methods, Preview, Weekly } from "./foundation";
import { MethodBacktestBlock, MethodLockScores } from "./lock-shared";
import type { MantraBacktestRow } from "./model-mantra";
import { ParamsLink } from "./params";

// --- 八種方法比較（每方法1行摘要） -------------------------------------
// One row per method, with its lock tally and its backtest figure
// side by side; on phones each row becomes a card (compare-table CSS).

// --- 方法7：HHT 週期預測（EMD＋希爾伯特轉換） ------------------------------

export function HhtScores({
  methods,
  view,
  indexQuote,
}: {
  methods: Methods | undefined;
  view: HubView;
  indexQuote?: IndexQuoteLike | null;
}) {
  const h = methods?.hht ?? null;
  const locks = (methods?.locks ?? []).filter((l) => l.method === "hht");
  const lockStat = finalLockStat(locks);
  const bt = methods?.hhtBacktest ?? null;
  return (
    <section className="card" id="method-7" aria-label="HHT 週期預測成績">
      <h2>
        方法7・HHT 週期預測
        <InfoTip text="希爾伯特-黃轉換（Hilbert-Huang Transform）：先以經驗模態分解（EMD）把加權指數收盤序列拆成數個本質模態函數（IMF，每個對應一個時間尺度的波動）與一條長期趨勢殘差，再對每個 IMF 做希爾伯特轉換，取瞬時相位、瞬時頻率與振幅——由瞬時頻率得到各分量的週期（天），由相位速度方向判斷該分量目前往上還是往下。各分量以變異數（能量）占比加權，加上趨勢分量的 10 日斜率，合成 −1～+1 的方向分數，再線性映射為上漲機率。EMD 的篩分用三次樣條包絡、SD<0.25 停止；希爾伯特轉換以 FFT 解析訊號計算。全部是確定性的古典訊號處理，沒有 AI 參與。" />
      </h2>
      <p className="sub">
        把指數拆成不同時間尺度的波動與長期趨勢，看目前站在哪個週期的哪個位置。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
      </ScoreLine>
      {view === "lock" && (
      <>
      <h3>
        最新一筆預測・試算
        {methods?.asOf
          ? `（目標日 ${nextSessionDate(methods.asOf)}・以 ${methods.asOf} 收盤即時計算，尚未鎖定）`
          : ""}
      </h3>
      {h ? (
        <>
          <MethodCallHead direction={h.direction} probability={h.probability} />
          <table className="mini">
            <tbody>
              <tr>
                <td>主導週期（能量最大的 IMF）</td>
                <td className="num">
                  {h.dominantPeriod != null ? `約 ${h.dominantPeriod} 個交易日` : "—"}
                </td>
              </tr>
              <tr>
                <td>方向分數（能量加權，−1～+1）</td>
                <td className="num">
                  {h.score >= 0 ? "+" : ""}
                  {h.score.toFixed(2)}
                </td>
              </tr>
              <tr>
                <td>分解分量</td>
                <td className="num">{h.imfCount} 個 IMF＋長期趨勢</td>
              </tr>
            </tbody>
          </table>
          <table className="mini" style={{ marginTop: 10 }}>
            <thead>
              <tr>
                <th>分量</th>
                <th>週期（交易日）</th>
                <th>能量占比</th>
                <th>方向貢獻</th>
                <th>方向</th>
              </tr>
            </thead>
            <tbody>
              {h.components.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td className="num">
                    {c.periodDays != null ? `約 ${c.periodDays}` : "—"}
                  </td>
                  <td className="num">{c.energyShare.toFixed(1)}%</td>
                  <td className="num">
                    {c.contribution >= 0 ? "+" : ""}
                    {c.contribution.toFixed(2)}
                  </td>
                  <td>
                    <span
                      className={
                        c.signal === "up"
                          ? "up-t"
                          : c.signal === "down"
                            ? "down-t"
                            : "flat-t"
                      }
                    >
                      {c.signal === "up" ? "上行" : c.signal === "down" ? "下行" : "轉折"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="sub" style={{ marginTop: 6 }}>
            方向貢獻是該分量目前的相位速度方向（+1 垂直向上、−1 垂直向下、0
            在波峰／波谷轉折）；能量占比是該分量在分解窗口內的變異數占比，加權合計即方向分數。
          </p>
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          {methods?.ok === false
            ? methods.message
            : "HHT 試算載入中或待更新（—／待更新）。"}
        </p>
      )}
      <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <LatestLockZone locks={locks} indexQuote={indexQuote} />
      <MethodLockScores
        locks={locks}
        indexQuote={indexQuote}
        emptyText="尚無 HHT 的鎖定紀錄。每日 21:30 初估、07:30 定案自動鎖定後，這裡會逐日列出並以實際收盤驗收。"
      />
      </>
      )}
      {view === "backtest" && (
      <>
      <h3>歷史回測・方向命中率回放（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測逐日只用當日以前的收盤做 EMD 分解與希爾伯特轉換（窗口 160 日）再預測次日。"
      />
      </>
      )}
      <ParamsLink method="hht" />
    </section>
  );
}

// --- 方法8：布林帶均值回歸（與模擬交易布林帶帳戶同一套規則） ------------

export function BbandsScores({
  methods,
  view,
  indexQuote,
}: {
  methods: Methods | undefined;
  view: HubView;
  indexQuote?: IndexQuoteLike | null;
}) {
  const b = methods?.bbands ?? null;
  const locks = (methods?.locks ?? []).filter((l) => l.method === "bbands");
  const lockStat = finalLockStat(locks);
  const bt = methods?.bbandsBacktest ?? null;
  return (
    <section className="card" id="method-8" aria-label="布林帶均值回歸成績">
      <h2>
        方法8・布林帶均值回歸
        <InfoTip text="與模擬交易的布林帶帳戶同一套規則：以加權指數收盤計算布林帶（預設 20 日均線 ±2σ，母體標準差）。收盤下穿下軌＝超賣、預期反彈，記偏漲；上穿上軌＝超買、預期拉回，記偏跌；未穿越＝無訊號，記持平（上漲機率 50%）。穿越日的機率依收盤超出軌道的距離（以 σ 為單位）縮放：20 個百分點起跳、每多 1σ 加 10 點、最多 ±30 點。穿越是稀有事件：大多數日子本方法都給持平，二元命中率只計有穿越的日子。" />
      </h2>
      <p className="sub">
        指數衝出布林帶軌道時，押它回到均值：下穿下軌偏漲、上穿上軌偏跌，沒穿越就持平。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
      </ScoreLine>
      {view === "lock" && (
      <>
      <h3>
        最新一筆預測・試算
        {methods?.asOf
          ? `（目標日 ${nextSessionDate(methods.asOf)}・以 ${methods.asOf} 收盤即時計算，尚未鎖定）`
          : ""}
      </h3>
      {b ? (
        <>
          <MethodCallHead direction={b.direction} probability={b.probability} />
          <table className="mini">
            <tbody>
              <tr>
                <td>穿越狀態</td>
                <td className="num">
                  {b.cross === "down"
                    ? "下穿下軌（超賣・預期反彈）"
                    : b.cross === "up"
                      ? "上穿上軌（超買・預期拉回）"
                      : "未穿越（無訊號）"}
                </td>
              </tr>
              <tr>
                <td>收盤／中線（{b.period} 日均線）</td>
                <td className="num">
                  {fmtPrice(b.close)}／{fmtPrice(b.mid)}
                </td>
              </tr>
              <tr>
                <td>上軌／下軌（±{b.mult}σ）</td>
                <td className="num">
                  {fmtPrice(b.upper)}／{fmtPrice(b.lower)}
                </td>
              </tr>
              <tr>
                <td>%B（收盤在帶內的相對位置）</td>
                <td className="num">{b.pctB.toFixed(2)}</td>
              </tr>
            </tbody>
          </table>
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          {methods?.ok === false
            ? methods.message
            : "布林帶試算載入中或待更新（—／待更新）。"}
        </p>
      )}
      <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <LatestLockZone locks={locks} indexQuote={indexQuote} />
      <MethodLockScores
        locks={locks}
        indexQuote={indexQuote}
        emptyText="尚無布林帶的鎖定紀錄。每日 21:30 初估、07:30 定案自動鎖定後，這裡會逐日列出並以實際收盤驗收（與其他方法同一套鎖定排程）。"
      />
      </>
      )}
      {view === "backtest" && (
      <>
      <h3>歷史回測・方向命中率回放（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測逐日只用當日以前的收盤計算布林帶：前一日收盤穿越軌道才是當日的方向訊號，未穿越記持平。穿越日稀少，二元命中率的樣本會比其他方法少。"
      />
      </>
      )}
      <ParamsLink method="bbands" />
    </section>
  );
}

export function CompareSummary({
  ledger,
  preview,
  methods,
  methodsError,
  weekly,
}: {
  ledger: Ledger | undefined;
  preview: Preview | undefined;
  methods: Methods | undefined;
  methodsError: boolean;
  weekly: Weekly | undefined;
}) {
  const bt = preview?.backtest ?? null;
  const days = ledger?.days ?? [];
  const formalStats = (ledger?.mantraStats ?? []).filter(
    (s) => s.mantra !== "05",
  );
  const fr = formalStats.reduce((s, x) => s + x.right, 0);
  const fw = formalStats.reduce((s, x) => s + x.wrong, 0);
  const fu = formalStats.reduce((s, x) => s + x.unclear, 0);
  const m1Lock = finalLockStat(ledger?.predictions ?? []);
  const bestControl =
    bt != null
      ? Math.max(
          bt.controlUpRate ?? 0,
          bt.controlPrevRate ?? 0,
          bt.controlBaseRate ?? 0,
        )
      : null;
  const methodBestControl = (b: Methods["techBacktest"]) =>
    b != null ? Math.max(b.controlUpRate ?? 0, b.controlPrevRate ?? 0) : null;
  const techBt = methods?.techBacktest ?? null;
  const arimaBt = methods?.arimaBacktest ?? null;
  const techLock = finalLockStat(
    (methods?.locks ?? []).filter((l) => l.method === "tech"),
  );
  const arimaLock = finalLockStat(
    (methods?.locks ?? []).filter((l) => l.method === "arima"),
  );
  const lstmLock = finalLockStat(
    (methods?.locks ?? []).filter((l) => l.method === "lstm"),
  );
  const mantraBt = useQuery({
    queryKey: qk.mantraBacktest(),
    queryFn: () => api.getMantraBacktest({}),
    staleTime: STALE.intraday,
  });
  const mantraSnap = mantraBt.data?.snapshot ?? null;
  const mantraJudged = (mantraSnap?.rows ?? []).filter(
    (r) => r.right + r.wrong >= 20 && r.hitRate != null,
  );
  const mantraBest = mantraJudged.reduce<MantraBacktestRow | null>(
    (b, r) => (b == null || (r.hitRate ?? 0) > (b.hitRate ?? 0) ? r : b),
    null,
  );
  const mantraWorst = mantraJudged.reduce<MantraBacktestRow | null>(
    (w, r) => (w == null || (r.hitRate ?? 100) < (w.hitRate ?? 100) ? r : w),
    null,
  );
  const lockText = (s: { graded: number; right: number }) =>
    s.graded > 0 ? `命中 ${s.right}／${s.graded} 筆` : "尚無鎖定紀錄";
  const btText = (
    b: Methods["techBacktest"],
  ) =>
    b
      ? `三向命中率 ${b.threeWayRate ?? "—"}%（對照組較強者 ${methodBestControl(b) ?? "—"}%）`
      : methodsError
        ? "回測載入失敗"
        : "回測載入中";

  const rows: Array<{
    name: string;
    lock: string;
    backtest: string;
    status: string;
  }> = [
    {
      name: SCORE_METHOD_LABELS.gp,
      lock: lockText(m1Lock),
      backtest: bt
        ? `三向命中率 ${bt.threeWayRate ?? "—"}%（對照組較強者 ${bestControl ?? "—"}%）`
        : "回測載入中",
      status: "回測僅含技術子模型",
    },
    {
      name: SCORE_METHOD_LABELS.mantra,
      lock: `每日判定 ${days.length} 日（不含 05 弱訊號）：對 ${fr}・錯 ${fw}・未明確判定 ${fu}`,
      backtest:
        mantraSnap && mantraBest && mantraWorst
          ? `命中率最高 ${mantraBest.mantra} 號 ${mantraBest.hitRate}%・最低 ${mantraWorst.mantra} 號 ${mantraWorst.hitRate}%（${fmtInt(mantraSnap.sessions)} 個交易日）`
          : "回測待更新（見方法2）",
      status: ledger?.portfolio
        ? `口訣策略帳本總值 ${ledger.portfolio.totalAssets != null ? fmtInt(ledger.portfolio.totalAssets) : "不可得（部分缺報價）"}（${ledger.portfolio.openDate} 開局 ${fmtInt(ledger.portfolio.openingTotal)}，帳本在模擬交易頁）`
        : "口訣策略帳本載入中",
    },
    {
      name: SCORE_METHOD_LABELS.tech,
      lock: lockText(techLock),
      backtest: btText(techBt),
      status: "八指標多數決（五技術＋三國際）；回測不代表實際成績",
    },
    {
      name: SCORE_METHOD_LABELS.arima,
      lock: lockText(arimaLock),
      backtest: btText(arimaBt),
      status: "指數自身歷史＋美股／日韓外生變數；基準本色多為持平",
    },
    {
      name: SCORE_METHOD_LABELS.lstm,
      lock: lockText(lstmLock),
      backtest: "無歷史回測",
      status: "AI 序列預測；只累積鎖定紀錄",
    },
    {
      name: SCORE_METHOD_LABELS.weekly,
      lock: (() => {
        const t = (days: number) => {
          // Same weekly scope as WeeklyScores.tally: window + graded
          // only (weekly rows have no kind / dataQuality to filter).
          const { graded, right } = lockStats(
            (weekly?.locks ?? []).filter(
              (l) => l.windowDays === days && l.outcome != null,
            ),
          );
          return graded > 0
            ? `命中 ${right}／${graded} 筆`
            : "尚無鎖定紀錄";
        };
        const wins = weekly?.windows ?? [];
        return wins.length > 0
          ? wins.map((w) => `${w.label} ${t(w.windowDays)}`).join("・")
          : "尚無鎖定紀錄";
      })(),
      backtest: (() => {
        const wins = weekly?.windows ?? [];
        return weekly && wins.length > 0
          ? wins
              .map(
                (w) =>
                  `${w.label} 三向 ${w.backtest?.threeWayRate ?? "—"}%`,
              )
              .join("・")
          : "回測載入中";
      })(),
      status: "週頻：每週五鎖定下週方向",
    },
    {
      name: SCORE_METHOD_LABELS.hht,
      lock: lockText(
        finalLockStat(
          (methods?.locks ?? []).filter((l) => l.method === "hht"),
        ),
      ),
      backtest: btText(methods?.hhtBacktest ?? null),
      status: "EMD＋希爾伯特轉換的週期方向合成",
    },
    {
      name: SCORE_METHOD_LABELS.bbands,
      lock: lockText(
        finalLockStat(
          (methods?.locks ?? []).filter((l) => l.method === "bbands"),
        ),
      ),
      backtest: btText(methods?.bbandsBacktest ?? null),
      status: "與模擬交易布林帶帳戶同規則（20 日、2σ）；穿越日稀少，多數日子持平",
    },
  ];

  return (
    <section className="card" aria-label="八種方法比較">
      <h2>八種方法比較</h2>
      <p className="sub">
        每一方法1行，鎖定成績與回測成績並排；方法6為週頻，與七種日頻方法分開看。
      </p>
      <table className="mini compare-table">
        <thead>
          <tr>
            <th>方法</th>
            <th>鎖定成績（定案）</th>
            <th>回測成績</th>
            <th>狀態</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td className="compare-name">
                <b>{r.name}</b>
              </td>
              <td data-label="鎖定成績（定案）">{r.lock}</td>
              <td data-label="回測成績">{r.backtest}</td>
              <td data-label="狀態">{r.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
