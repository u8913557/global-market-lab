// pages-scores/methods-a — P3 自 pages-scores.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useState } from "react";
import { nextSessionDate } from "../../../server/src/trading-calendar";
import { InfoTip, MethodCallHead, VotesTable, dirLabel, fmtPct, fmtPrice } from "../shared";
import { LatestLockZone, ScoreLine, finalLockStat, lockStats, rateText } from "./foundation";
import type { HubView, IndexQuoteLike, Methods, Weekly } from "./foundation";
import { LockTable, MethodBacktestBlock, MethodLockScores } from "./lock-shared";
import { ParamsLink } from "./params";

// --- 方法3：技術指標投票 ---------------------------------------------------

export function TechScores({
  methods,
  view,
  indexQuote,
}: {
  methods: Methods | undefined;
  view: HubView;
  indexQuote?: IndexQuoteLike | null;
}) {
  const t = methods?.tech ?? null;
  const locks = (methods?.locks ?? []).filter((l) => l.method === "tech");
  const lockStat = finalLockStat(locks);
  const bt = methods?.techBacktest ?? null;
  return (
    <section className="card" id="method-3" aria-label="技術指標投票成績">
      <h2>
        方法3・技術指標投票
        <InfoTip text="八個指標投票：KD、RSI、MACD、均線（MA5／MA20）、布林通道五個技術指標，加上三個國際指標——美股大盤（S&P 500／那斯達克／道瓊平均漲跌）、日經 225、韓國 KOSPI——各自依公開規則給出隔日方向訊號，多數決決定方向；上漲機率＝50%＋淨票數×5 個百分點。技術指標以加權指數收盤序列計算（證交所 FMTQIK）；FMTQIK 只有收盤價，KD 的 RSV 以近 9 日收盤區間近似，如實標示。國際指標用目標日之前最近一個該市場交易日的漲跌：超過 +0.3% 投偏漲、低於 −0.3% 投偏跌、其餘中性；美股為隔夜收盤，日韓開盤雖早於台股，但鎖定時點（21:30／07:30）當日盤尚未收，用前一交易日收盤；資料過時（逾 6 天）或未取得時該票自動中性並在數值欄標示。" />
      </h2>
      <p className="sub">
        八指標投票（五技術＋三國際），多數決決定方向；與深入區共用同一套指標投票渲染與規則。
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
      {t ? (
        <>
          <MethodCallHead direction={t.direction} probability={t.probability} />
          <VotesTable votes={t.votes} />
          <p className="kv" style={{ marginTop: 6 }}>
            投票結果：偏漲 <b>{t.upVotes}</b> 票・偏跌 <b>{t.downVotes}</b> 票・中性{" "}
            <b>{t.flatVotes}</b> 票 → 機率 {t.probability.toFixed(1)}%
          </p>
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          {methods?.ok === false
            ? methods.message
            : "技術指標試算載入中或待更新（—／待更新）。"}
        </p>
      )}
      <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <LatestLockZone locks={locks} indexQuote={indexQuote} />
      <MethodLockScores
        locks={locks}
        indexQuote={indexQuote}
        emptyText="尚無技術指標投票的鎖定紀錄。每日 21:30 初估、07:30 定案自動鎖定後，這裡會逐日列出並以實際收盤驗收。"
      />
      </>
      )}
      {view === "backtest" && (
      <>
      <h3>歷史回測・方向命中率回放（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測以同一套八指標投票規則逐日回放（技術指標只用當日以前的收盤計算；國際票用目標日之前最近一個該市場交易日）。"
      />
      </>
      )}
      <ParamsLink method="tech" />
    </section>
  );
}

// --- 方法4：ARIMAX 統計基準 ------------------------------------------------

export function ArimaScores({
  methods,
  view,
  indexQuote,
}: {
  methods: Methods | undefined;
  view: HubView;
  indexQuote?: IndexQuoteLike | null;
}) {
  const a = methods?.arima ?? null;
  const locks = (methods?.locks ?? []).filter((l) => l.method === "arima");
  const lockStat = finalLockStat(locks);
  const bt = methods?.arimaBacktest ?? null;
  return (
    <section className="card" id="method-4" aria-label="ARIMAX 統計基準成績">
      <h2>
        方法4・ARIMAX 統計基準
        <InfoTip text="在 ARIMA 之外加入外生變數：對加權指數收盤差分序列配適 ARIMAX(p,1,q)（p、q 在 0–2 間以 AIC 選階、迭代條件最小平方法估計），外生變數是目標日開盤前已知、且統計上領先台股的兩個國際訊號——美股大盤（S&P 500／那斯達克／道瓊）平均漲跌與日韓大盤（KOSPI／日經 225）平均漲跌，各取目標日之前最近一個交易日；係數由歷史資料配適估計（美股／日韓每漲 1% 對台股隔日點數的平均影響），不是人工設定。預測隔日收盤；上漲機率＝Φ（預測漲幅／殘差 σ）（常態假設）。定位是統計基準：複雜方法要先贏過它才有意義。國際指數來源暫時無回應時，本次配適退回 ARIMA 單變量並在模型階數欄如實標示。" />
      </h2>
      <p className="sub">
        ARIMA 加美股／日韓外生變數的統計基準；複雜方法要先贏過它才有意義。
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
      {a ? (
        <>
          <MethodCallHead direction={a.direction} probability={a.probability} />
          <table className="mini">
            <tbody>
              <tr>
                <td>模型階數（AIC 選階）</td>
                <td className="num">{a.order}</td>
              </tr>
              <tr>
                <td>預測次日收盤</td>
                <td className="num">
                  {fmtPrice(a.forecastClose)}（{fmtPct(a.forecastChangePct)}）
                </td>
              </tr>
              <tr>
                <td>殘差 σ（單日波動）</td>
                <td className="num">{a.sigmaPct.toFixed(2)}%</td>
              </tr>
              {a.exog ? (
                <>
                  <tr>
                    <td>外生變數・美股大盤平均漲跌</td>
                    <td className="num">
                      {fmtPct(a.exog.usMean)}（係數 {a.exog.usBeta.toFixed(2)}）
                    </td>
                  </tr>
                  <tr>
                    <td>外生變數・日韓大盤平均漲跌</td>
                    <td className="num">
                      {fmtPct(a.exog.asiaMean)}（係數 {a.exog.asiaBeta.toFixed(2)}）
                    </td>
                  </tr>
                </>
              ) : (
                <tr>
                  <td>外生變數（美股／日韓）</td>
                  <td>未取得，本次以 ARIMA 單變量配適</td>
                </tr>
              )}
            </tbody>
          </table>
          <p className="sub" style={{ marginTop: 6 }}>
            係數單位：外生變數每變動 1 個百分點，對預測隔日漲跌點數的影響（由配適估計，可正可負）。
            ARIMAX 對指數這種接近隨機漫步的序列，預測漲幅通常仍小於 σ，機率多落在持平帶——這是它的基準本色，不是故障。
          </p>
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          {methods?.ok === false
            ? methods.message
            : "ARIMAX 試算載入中或待更新（—／待更新）。"}
        </p>
      )}
      <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <LatestLockZone locks={locks} indexQuote={indexQuote} />
      <MethodLockScores
        locks={locks}
        indexQuote={indexQuote}
        emptyText="尚無 ARIMAX 的鎖定紀錄。每日 21:30 初估、07:30 定案自動鎖定後，這裡會逐日列出並以實際收盤驗收。"
      />
      </>
      )}
      {view === "backtest" && (
      <>
      <h3>歷史回測・方向命中率回放（近 60 個交易日）</h3>
      <MethodBacktestBlock
        bt={bt}
        note="回測逐日以當日以前的收盤重新配適 ARIMAX（滾動視窗 160 日；外生變數只用目標日之前已收盤的美股／日韓交易日）再預測次日。"
      />
      </>
      )}
      <ParamsLink method="arima" />
    </section>
  );
}

// --- 方法5：LSTM 深度學習（AI 序列預測） -----------------------------------

export function LstmScores({
  methods,
  view,
  indexQuote,
}: {
  methods: Methods | undefined;
  view: HubView;
  indexQuote?: IndexQuoteLike | null;
}) {
  const l = methods?.lstm ?? null;
  const locks = (methods?.locks ?? []).filter((x) => x.method === "lstm");
  const lockStat = finalLockStat(locks);
  return (
    <section className="card" id="method-5" aria-label="LSTM 深度學習成績">
      <h2>
        方法5・LSTM 深度學習（AI 序列預測）
        <InfoTip text="以 AI 做序列學習式判讀：輸入與 LSTM 相同的序列特徵——近 30 個交易日的加權指數收盤、漲跌幅、KD、RSI、MACD、MA5／MA20，加上最新法人（外資＋投信）買賣超、融資餘額變化、台指期夜盤與國際指數（美股三大指數隔夜漲跌、韓國 KOSPI 與日經 225 最新漲跌），由 AI 推估隔日上漲機率。本站執行環境不做本機神經網路權重訓練，預測於每日鎖定時由 AI 產生，方法限制如實標示；也不做歷史回測（AI 無法回放過去），只累積實際鎖定紀錄驗收。" />
      </h2>
      <p className="sub">
        AI 序列預測，於每日鎖定時產生；不做歷史回測，只累積鎖定紀錄驗收。
      </p>
      <ScoreLine>
        <span>
          鎖定（定案）：{lockStat.graded > 0 ? `命中 ${lockStat.right}/${lockStat.graded} 筆` : "尚無已驗收紀錄"}
        </span>
      </ScoreLine>
      {view === "backtest" ? (
        <p style={{ fontSize: 14 }}>
          本方法不做歷史回測（AI 無法回放過去），只累積實際鎖定紀錄驗收——切換到「鎖定」視圖查看。
        </p>
      ) : (
      <>
      <h3>最新一筆預測・最新鎖定</h3>
      {l ? (
        <>
          <p className="kv">
            目標日 {l.targetDate}（{l.kind === "final" ? "定案・07:30 鎖定" : "初估・21:30 鎖定"}）：
          </p>
          <MethodCallHead direction={l.direction} probability={l.probability} />
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          尚無 AI 鎖定預測（—／待更新）。每日 21:30 初估、07:30 定案鎖定時，AI 會讀取最新序列與籌碼資料產生預測並鎖定於此。
        </p>
      )}
      <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際收盤）</h3>
      <MethodLockScores
        locks={locks}
        indexQuote={indexQuote}
        emptyText="尚無 LSTM 的鎖定紀錄。每日鎖定後，這裡會逐日列出並以實際收盤驗收，累積本方法的準確率。"
        showBasis={false}
      />
      </>
      )}
      <ParamsLink method="lstm" />
    </section>
  );
}

// --- 方法6：週期望值預測 ---------------------------------------------------
// The weekly track: the mean weekly change over the trailing 3
// months (≈60 sessions) or 6 months (≈120 sessions) is the expected
// value for next week; the two windows are shown and scored
// separately. Locked every Friday after the close for the following
// week, graded the Friday after. Direction uses the shared ±0.3%
// flat band; there is no probability — the expectation itself is
// the forecast, so no ProbBar here.

export function WeeklyScores({
  weekly,
  view,
}: {
  weekly: Weekly | undefined;
  view: HubView;
}) {
  const [winSel, setWinSel] = useState<number | null>(null);
  const windows = weekly?.windows ?? [];
  const sel = winSel ?? windows[0]?.windowDays ?? 60;
  const win = windows.find((w) => w.windowDays === sel) ?? null;
  const locks = (weekly?.locks ?? []).filter(
    (l) => l.windowDays === sel,
  );
  // Weekly scope stays exactly as before: window + graded only.
  // Weekly rows carry no kind / dataQuality field (verified against
  // getWeeklyExpectation), so lockStats' data-quality exclusion is a
  // no-op here and no final-only filter is applied — the weekly hit
  // rate cannot change from sharing the loop.
  const tally = (days: number) => {
    const { graded, right } = lockStats(
      (weekly?.locks ?? []).filter(
        (l) => l.windowDays === days && l.outcome != null,
      ),
    );
    return { graded, right };
  };
  const selTally = tally(sel);
  const band = weekly?.flatBand ?? 0.3;
  const lockText = (t: { graded: number; right: number }) =>
    t.graded > 0 ? `命中 ${t.right}/${t.graded} 筆` : "尚無已驗收紀錄";
  return (
    <section className="card" id="method-6" aria-label="週期望值預測成績">
      <h2>
        方法6・週期望值預測
        <InfoTip text="唯一週頻方法：用過去一段時間的平均週漲幅當下週的期望值。窗口長度與持平帶寬是本方法的參數，可在頁尾參數區調整（預設過去 3 個月約 60 個交易日、過去 6 個月約 120 個交易日）：期望值高於持平帶偏漲、低於負持平帶偏跌、其餘持平。每週五收盤後鎖定下週方向，次週五收盤後以該週實際漲幅（週末收盤 vs 前一週末收盤）驗收。資料為證交所 FMTQIK 加權指數日線；本方法沒有機率，期望週漲幅本身就是預測。" />
      </h2>
      <p className="sub">
        兩個窗口（預設過去 3 個月／6 個月）的平均週漲幅當期望值，專猜下週加權指數漲跌。
      </p>
      <ScoreLine>
        <span>
          鎖定：
          {windows.length > 0
            ? windows
                .map((w) => `${w.label} ${lockText(tally(w.windowDays))}`)
                .join("・")
            : "載入中"}
        </span>
      </ScoreLine>
      <div className="seg" role="group" aria-label="期望值窗口">
        {windows.map((w) => (
          <button
            key={w.windowDays}
            type="button"
            className={sel === w.windowDays ? "on" : ""}
            aria-pressed={sel === w.windowDays}
            onClick={() => setWinSel(w.windowDays)}
          >
            {w.label}（{w.windowDays} 日）
          </button>
        ))}
      </div>
      {view === "lock" && (
        <>
          <h3>
            最新一筆預測・試算
            {weekly?.asOf && weekly?.targetWeekEnd
              ? `（目標週五 ${weekly.targetWeekEnd}・以 ${weekly.asOf} 收盤計算，尚未鎖定；結果存快照，最新交易日與參數沒變不重算；每週五收盤後鎖定）`
              : ""}
          </h3>
          {win && win.expectedPct != null && win.direction != null ? (
            <>
              <div
                className={`pred-dir ${win.direction === "up" ? "up" : win.direction === "down" ? "down" : ""}`}
              >
                {dirLabel(win.direction)}・期望週漲幅 {fmtPct(win.expectedPct)}
              </div>
              <table className="mini">
                <tbody>
                  <tr>
                    <td>窗口</td>
                    <td className="num">
                      {win.label}（近 {win.windowDays} 個交易日）
                    </td>
                  </tr>
                  <tr>
                    <td>平均週漲幅（期望值）</td>
                    <td className="num">
                      {fmtPct(win.expectedPct)}（{win.weeksUsed} 週平均）
                    </td>
                  </tr>
                  <tr>
                    <td>下週方向（±{band}% 持平帶）</td>
                    <td>{dirLabel(win.direction)}</td>
                  </tr>
                </tbody>
              </table>
            </>
          ) : (
            <p style={{ fontSize: 14 }}>
              {weekly?.ok === false
                ? weekly.message
                : "週期望值試算載入中或待更新（—／待更新）。"}
            </p>
          )}
          <h3 style={{ marginTop: 20 }}>實際鎖定紀錄（鎖定預測 vs 實際週漲幅）</h3>
          {locks.length === 0 ? (
            <p style={{ fontSize: 14 }}>
              尚無週期望值預測的鎖定紀錄。每週五收盤後自動鎖定下週方向（兩窗口各一筆），次週五收盤後於下一次鎖定時驗收。
            </p>
          ) : (
            <>
              <div className="stat-grid">
                <div className="stat">
                  <div className="v num">{locks.length}</div>
                  <div className="l">鎖定筆數（本窗口）</div>
                </div>
                <div className="stat">
                  <div className="v num">
                    {rateText(selTally.right, selTally.graded)}
                  </div>
                  <div className="l">
                    三向命中率（已驗收 {selTally.graded} 筆）
                  </div>
                </div>
              </div>
              <LockTable locks={locks} columns="weekly" />
              <p className="sub" style={{ marginTop: 6 }}>
                鎖定當下另存依據：{locks[0]?.basis || "—"}
              </p>
            </>
          )}
        </>
      )}
      {view === "backtest" && (
        <>
          <h3>歷史回測・方向命中率回放（週頻・{win?.label ?? ""}窗口）</h3>
          <MethodBacktestBlock
            bt={win?.backtest ?? null}
            recentLabel="最近 20 週回測（由新到舊）"
            note={`回測以同一規則逐週回放：每週五收盤後以當時可得的過去 ${sel} 個交易日算平均週漲幅、猜次週方向，再與次週實際週漲幅對照（±${band}% 內記持平）；對照組為固定猜漲與沿用前一週方向。統計格的筆數單位是「週」。`}
          />
        </>
      )}
      <ParamsLink method="weekly" />
    </section>
  );
}
