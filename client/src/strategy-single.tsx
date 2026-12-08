import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api } from "./api";
import { WATCHLIST } from "./data";
import { fmtInt, fmtPct, fmtPrice } from "./shared";
import {
type RunArgs,
type RobResult,
type RobArgs,
type StrategyKey,
type RangeKey,
STRATEGIES,
SIGNAL_STRATEGY_KEYS,
MULTI_STRATEGY_KEYS,
STOP_FIELDS,
paramFieldsFor,
DEFAULT_PARAMS,
DEFAULT_BASKET,
type WeightRow,
DEFAULT_WEIGHTS,
StrategySelect,
BasketPicker,
WeightsEditor,
isoOf,
yearsAgoIso,
rangeNote,
PriceChart,
OscChart,
EquityChart,
DrawdownChart,
ratio,
rate,
StatsTable,
chgText,
RulesToggles,
RealModeControls,
type SettlementRule,
CostSummaryBoxes,
type RewardWeightsState,
DEFAULT_REWARD_WEIGHTS,
rewardArgsOf,
RewardWeightsControls,
RewardBreakdown,
OrdersTable,
type AppliedParams,
PARAM_SHORT,
GRID_DEFAULT_SPECS,
FIELDS,
type Backtest,
} from "./strategy-shared";

export function SingleBacktest({
  applied,
  lockedStrategy = null,
}: {
  applied: AppliedParams | null;
  lockedStrategy?: StrategyKey | null;
}) {
  const [symbol, setSymbol] = useState("t00");
  const [strategy, setStrategy] = useState<StrategyKey>("ma_cross");
  // Page-level 範本 filter: when a template is locked at the page
  // level, this tab's strategy follows it and its select is frozen.
  useEffect(() => {
    if (lockedStrategy) setStrategy(lockedStrategy);
  }, [lockedStrategy]);
  const [params, setParams] = useState<Record<string, string>>(DEFAULT_PARAMS);
  const [range, setRange] = useState<RangeKey>("1y");
  const [fromDate, setFromDate] = useState(yearsAgoIso(1));
  const [toDate, setToDate] = useState(isoOf(new Date()));
  const [initCash, setInitCash] = useState("1000000");
  const [feePct, setFeePct] = useState("0");
  const [stopEnabled, setStopEnabled] = useState(false);
  const [dcaFreq, setDcaFreq] = useState<"monthly" | "weekly">("monthly");
  const [basket, setBasket] = useState<string[]>(DEFAULT_BASKET);
  const [weights, setWeights] = useState<WeightRow[]>(DEFAULT_WEIGHTS);
  const [rebalanceFreq, setRebalanceFreq] = useState<"monthly" | "quarterly">(
    "monthly",
  );
  const [allowOddLot, setAllowOddLot] = useState(false);
  const [useAdjusted, setUseAdjusted] = useState(true);
  const [realMode, setRealMode] = useState(false);
  const [feeDisc, setFeeDisc] = useState("0.6");
  const [slipBps, setSlipBps] = useState("5");
  const [volPct, setVolPct] = useState("2.5");
  const [settlementRule, setSettlementRule] =
    useState<SettlementRule>("loose");
  const [rewardW, setRewardW] = useState<RewardWeightsState>(
    DEFAULT_REWARD_WEIGHTS,
  );
  const [formError, setFormError] = useState("");

  const runMut = useMutation({
    mutationFn: async (args: RunArgs) => await api.runStrategyBacktest(args),
  });
  const robMut = useMutation({
    mutationFn: async (args: RobArgs) => await api.runRobustnessCheck(args),
  });

  // A fresh backtest invalidates any robustness result computed for
  // the previous parameter set / range.
  const lastResultRef = useRef<Backtest | undefined>(undefined);
  useEffect(() => {
    if (runMut.data !== lastResultRef.current) {
      lastResultRef.current = runMut.data;
      if (runMut.data) robMut.reset();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runMut.data]);

  const buildRobArgs = (): RobArgs => {
    const a = buildArgs();
    const steps: Record<string, number> = {};
    for (const f of paramFieldsFor(strategy, stopEnabled)) {
      const st = Number(GRID_DEFAULT_SPECS[f.key]?.step);
      if (Number.isFinite(st) && st > 0) steps[f.key] = st;
    }
    return { ...a, steps: steps as RobArgs["steps"] };
  };

  const buildArgs = (ov?: {
    symbol: string;
    strategy: StrategyKey;
    params: Record<string, string>;
    stopEnabled?: boolean;
    dcaFreq?: "monthly" | "weekly";
    basket?: string[];
    weights?: WeightRow[];
    rebalanceFreq?: "monthly" | "quarterly";
    allowOddLot?: boolean;
    useAdjusted?: boolean;
    realMode?: boolean;
    feeDiscount?: string;
    slippageBps?: string;
    volumeLimitPct?: string;
    settlementRule?: SettlementRule;
    reward?: RewardWeightsState;
  }): RunArgs => {
    const useSymbol = ov?.symbol ?? symbol;
    const useStrategy = ov?.strategy ?? strategy;
    const useParams = ov?.params ?? params;
    const useStop = ov?.stopEnabled ?? stopEnabled;
    const useFreq = ov?.dcaFreq ?? dcaFreq;
    const useBasket = ov?.basket ?? basket;
    const useWeights = ov?.weights ?? weights;
    const useRebFreq = ov?.rebalanceFreq ?? rebalanceFreq;
    const useOddLot = ov?.allowOddLot ?? allowOddLot;
    const useAdj = ov?.useAdjusted ?? useAdjusted;
    const useReal = ov?.realMode ?? realMode;
    const useSettlement = ov?.settlementRule ?? settlementRule;
    const useReward = ov?.reward ?? rewardW;
    const disc = Number(ov?.feeDiscount ?? feeDisc);
    const slip = Number(ov?.slippageBps ?? slipBps);
    const vol = Number(ov?.volumeLimitPct ?? volPct);
    const today = isoOf(new Date());
    const from =
      range === "custom"
        ? fromDate
        : range === "all"
          ? "1999-01-05"
          : range === "3y"
            ? yearsAgoIso(3)
            : range === "5y"
              ? yearsAgoIso(5)
              : yearsAgoIso(1);
    const to = range === "custom" ? toDate : today;
    const num = (key: string): number | undefined => {
      const raw = (useParams[key] ?? "").trim();
      if (raw === "") return undefined;
      const v = Number(raw);
      return Number.isFinite(v) ? v : undefined;
    };
    const cash = Number(initCash);
    const fee = Number(feePct);
    return {
      symbol: useSymbol,
      strategy: useStrategy,
      fastPeriod: num("fastPeriod"),
      slowPeriod: num("slowPeriod"),
      rsiPeriod: num("rsiPeriod"),
      rsiEntry: num("rsiEntry"),
      rsiExit: num("rsiExit"),
      macdFast: num("macdFast"),
      macdSlow: num("macdSlow"),
      macdSignal: num("macdSignal"),
      bbPeriod: num("bbPeriod"),
      bbMult: num("bbMult"),
      dcaAmount: num("dcaAmount"),
      momentumPeriod: num("momentumPeriod"),
      mrPeriod: num("mrPeriod"),
      mrThreshold: num("mrThreshold"),
      stopLossPct: num("stopLossPct"),
      takeProfitPct: num("takeProfitPct"),
      rotationPeriod: num("rotationPeriod"),
      stopEnabled: useStop,
      dcaFreq: useFreq,
      basket: useBasket,
      weights: useWeights.map((w) => ({
        symbol: w.symbol,
        weightPct: Number(w.pct) || 0,
      })),
      rebalanceFreq: useRebFreq,
      allowOddLot: useOddLot,
      useAdjusted: useAdj,
      realMode: useReal,
      feeDiscount:
        Number.isFinite(disc) && disc >= 0 && disc <= 1 ? disc : undefined,
      slippageBps:
        Number.isFinite(slip) && slip >= 0 ? slip : undefined,
      volumeLimitPct:
        Number.isFinite(vol) && vol > 0 ? vol : undefined,
      settlementRule: useSettlement,
      ...rewardArgsOf(useReward),
      from,
      to,
      initCash: Number.isFinite(cash) && cash > 0 ? cash : undefined,
      feePct: Number.isFinite(fee) && fee >= 0 ? fee : undefined,
    };
  };

  const runBacktest = (ov?: Parameters<typeof buildArgs>[0]) => {
    const useStrategy = ov?.strategy ?? strategy;
    const useBasket = ov?.basket ?? basket;
    const useWeights = ov?.weights ?? weights;
    if (useStrategy === "rotation" && useBasket.length < 2) {
      setFormError("ETF 輪動至少需要勾選 2 檔成分標的。");
      return;
    }
    if (useStrategy === "rebalance") {
      const syms = new Set(useWeights.map((w) => w.symbol));
      const total = useWeights.reduce((s, w) => s + (Number(w.pct) || 0), 0);
      if (useWeights.length < 2 || syms.size !== useWeights.length) {
        setFormError("再平衡需要 2–5 檔不重複的標的與權重。");
        return;
      }
      if (total <= 0) {
        setFormError("再平衡的權重合計需大於 0。");
        return;
      }
    }
    setFormError("");
    runMut.mutate(buildArgs(ov));
  };

  const ranOnce = useRef(false);
  useEffect(() => {
    if (ranOnce.current) return;
    ranOnce.current = true;
    runMut.mutate(buildArgs());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 「套用最佳參數」from the grid tab / a row drill-in from the
  // comparison tab: load that symbol / strategy / parameter set into
  // this tab's controls and run it immediately, so the numbers here
  // are the same engine run as the row.
  const appliedNonce = useRef(0);
  useEffect(() => {
    if (!applied || applied.nonce === appliedNonce.current) return;
    appliedNonce.current = applied.nonce;
    const merged = { ...DEFAULT_PARAMS, ...applied.params };
    setSymbol(applied.symbol);
    setStrategy(applied.strategy);
    setParams(merged);
    if (applied.stopEnabled != null) setStopEnabled(applied.stopEnabled);
    if (applied.dcaFreq) setDcaFreq(applied.dcaFreq);
    if (applied.basket) setBasket(applied.basket);
    if (applied.weights) setWeights(applied.weights);
    if (applied.rebalanceFreq) setRebalanceFreq(applied.rebalanceFreq);
    if (applied.allowOddLot != null) setAllowOddLot(applied.allowOddLot);
    if (applied.useAdjusted != null) setUseAdjusted(applied.useAdjusted);
    if (applied.realMode != null) setRealMode(applied.realMode);
    if (applied.feeDiscount != null) setFeeDisc(applied.feeDiscount);
    if (applied.slippageBps != null) setSlipBps(applied.slippageBps);
    if (applied.volumeLimitPct != null) setVolPct(applied.volumeLimitPct);
    if (applied.settlementRule != null)
      setSettlementRule(applied.settlementRule);
    if (applied.reward) setRewardW(applied.reward);
    runBacktest({
      symbol: applied.symbol,
      strategy: applied.strategy,
      params: merged,
      stopEnabled: applied.stopEnabled,
      dcaFreq: applied.dcaFreq,
      basket: applied.basket,
      weights: applied.weights,
      rebalanceFreq: applied.rebalanceFreq,
      allowOddLot: applied.allowOddLot,
      useAdjusted: applied.useAdjusted,
      realMode: applied.realMode,
      feeDiscount: applied.feeDiscount,
      slippageBps: applied.slippageBps,
      volumeLimitPct: applied.volumeLimitPct,
      settlementRule: applied.settlementRule,
      reward: applied.reward,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applied]);

  const rawResult = runMut.data;
  // Page-level 範本 lock: a result computed for another template
  // before the lock changed is hidden rather than shown under the
  // locked template (same guard as the grid / walk-forward tabs).
  const resultStale =
    lockedStrategy != null &&
    rawResult != null &&
    rawResult.strategy !== lockedStrategy;
  const result = resultStale ? undefined : rawResult;
  const ok = result?.ok && result.stats && result.benchmarkStats;
  const stratDef = STRATEGIES.find((s) => s.key === strategy);
  const fieldSpread = FIELDS.runStrategyBacktest as unknown as Record<
    string,
    object
  >;

  return (
    <div>
      <section className="card" aria-label="策略回測設定">
        <h2>策略回測</h2>
        <p className="sub">
          向量化回測核心引擎（指標工廠＋訊號產生＋組合模擬＋績效指標）：指標整欄一次算完、進出場為布林訊號欄、
          組合自訊號一次模擬。訊號以收盤價計算、於下一個交易日開盤價執行（無前視偏差）；只做多、全進全出；
          股票預設以整張（1 張＝1,000 股）交易、可切換零股，加權指數以分數單位模擬點位。所有數字即時計算，不預置結果。
        </p>
        <div className="strat-grid">
          <label className="strat-field">
            <span>策略（策略庫）</span>
            <StrategySelect
              value={strategy}
              onChange={setStrategy}
              label="回測策略"
              disabled={lockedStrategy != null}
            />
          </label>
          {!MULTI_STRATEGY_KEYS.has(strategy) && (
            <label className="strat-field">
              <span>標的</span>
              <select
                className="strat-select"
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                aria-label="回測標的"
              >
                <option value="t00">加權指數（TAIEX）</option>
                {WATCHLIST.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="strat-field">
            <span>起始資金（元）</span>
            <input
              {...FIELDS.runStrategyBacktest.initCash}
              className="wide"
              type="number"
              value={initCash}
              onChange={(e) => setInitCash(e.target.value)}
              aria-label="起始資金"
            />
          </label>
          <label className="strat-field">
            <span>手續費率（%）</span>
            <input
              {...FIELDS.runStrategyBacktest.feePct}
              type="number"
              value={feePct}
              onChange={(e) => setFeePct(e.target.value)}
              aria-label="手續費率（%）"
            />
          </label>
        </div>
        {strategy === "rotation" && (
          <div className="strat-field" style={{ marginTop: 8 }}>
            <span>
              輪動成分（已選 {basket.length} 檔，每月底評比過去{" "}
              {params.rotationPeriod || "60"} 日報酬率，持有最強一檔）
            </span>
            <BasketPicker
              selected={basket}
              onToggle={(code) =>
                setBasket((prev) =>
                  prev.includes(code)
                    ? prev.filter((c) => c !== code)
                    : [...prev, code],
                )
              }
              label="輪動成分標的"
            />
          </div>
        )}
        {strategy === "rebalance" && (
          <div style={{ marginTop: 8 }}>
            <div className="strat-field" style={{ marginBottom: 6 }}>
              <span>目標權重（2–5 檔）</span>
            </div>
            <WeightsEditor
              weights={weights}
              onChange={setWeights}
              labelPrefix="再平衡"
            />
            <div className="strat-field" style={{ marginTop: 6 }}>
              <span>再平衡頻率</span>
              <div className="seg compact" role="group" aria-label="再平衡頻率">
                {(
                  [
                    ["monthly", "每月"],
                    ["quarterly", "每季"],
                  ] as Array<["monthly" | "quarterly", string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={rebalanceFreq === key ? "on" : ""}
                    aria-pressed={rebalanceFreq === key}
                    onClick={() => setRebalanceFreq(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        {paramFieldsFor(strategy, stopEnabled).length > 0 && (
          <div className="strat-grid">
            {paramFieldsFor(strategy, stopEnabled).map((f) => (
              <label className="strat-field" key={f.key}>
                <span>{f.label}</span>
                <input
                  {...(fieldSpread[f.key] ?? {})}
                  type="number"
                  step={f.step ?? "1"}
                  value={params[f.key] ?? ""}
                  onChange={(e) =>
                    setParams((p) => ({ ...p, [f.key]: e.target.value }))
                  }
                  aria-label={f.label}
                />
              </label>
            ))}
            {strategy === "dca" && (
              <div className="strat-field">
                <span>買進頻率</span>
                <div className="seg compact" role="group" aria-label="定期定額買進頻率">
                  {(
                    [
                      ["monthly", "每月"],
                      ["weekly", "每週"],
                    ] as Array<["monthly" | "weekly", string]>
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={dcaFreq === key ? "on" : ""}
                      aria-pressed={dcaFreq === key}
                      onClick={() => setDcaFreq(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        {SIGNAL_STRATEGY_KEYS.has(strategy) && (
          <div
            style={{
              marginTop: 10,
              borderTop: "1px solid #e6ebf0",
              paddingTop: 10,
            }}
          >
            <label
              style={{
                display: "flex",
                gap: 8,
                alignItems: "center",
                fontSize: 14,
                minHeight: 36,
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={stopEnabled}
                onChange={(e) => setStopEnabled(e.target.checked)}
                aria-label="啟用停損停利"
                style={{ width: 18, height: 18 }}
              />
              加掛停損停利（出場規則：進場後自進場價下跌達停損幅度停損、上漲達停利幅度停利；以當日盤中高低點觸發，於停損／停利價執行）
            </label>
            {stopEnabled && (
              <div className="strat-grid">
                {STOP_FIELDS.map((f) => (
                  <label className="strat-field" key={f.key}>
                    <span>{f.label}</span>
                    <input
                      {...(fieldSpread[f.key] ?? {})}
                      type="number"
                      step={f.step ?? "1"}
                      value={params[f.key] ?? ""}
                      onChange={(e) =>
                        setParams((p) => ({ ...p, [f.key]: e.target.value }))
                      }
                      aria-label={f.label}
                    />
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
        <RulesToggles
          allowOddLot={allowOddLot}
          onOddLot={setAllowOddLot}
          useAdjusted={useAdjusted}
          onAdjusted={setUseAdjusted}
          prefix="回測"
        />
        <RealModeControls
          realMode={realMode}
          onRealMode={setRealMode}
          feeDiscount={feeDisc}
          onFeeDiscount={setFeeDisc}
          slippageBps={slipBps}
          onSlippageBps={setSlipBps}
          volumeLimitPct={volPct}
          onVolumeLimitPct={setVolPct}
          settlementRule={settlementRule}
          onSettlementRule={setSettlementRule}
          prefix="回測"
          fields={FIELDS.runStrategyBacktest as unknown as Record<string, object>}
        />
        <RewardWeightsControls
          value={rewardW}
          onChange={setRewardW}
          prefix="回測"
          fields={FIELDS.runStrategyBacktest as unknown as Record<string, object>}
        />
        <div className="strat-grid">
          <div className="strat-field">
            <span>日期範圍</span>
            <div className="seg segwrap" role="group" aria-label="日期範圍">
              {(
                [
                  ["1y", "近 1 年"],
                  ["3y", "近 3 年"],
                  ["5y", "近 5 年"],
                  ["all", "完整歷史"],
                  ["custom", "自訂"],
                ] as Array<[RangeKey, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={range === key ? "on" : ""}
                  aria-pressed={range === key}
                  onClick={() => setRange(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {range === "custom" && (
            <>
              <label className="strat-field">
                <span>起始日期</span>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                  aria-label="起始日期"
                />
              </label>
              <label className="strat-field">
                <span>結束日期</span>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  aria-label="結束日期"
                />
              </label>
            </>
          )}
          <button
            type="button"
            className="refresh-btn"
            style={{ padding: "8px 22px", fontSize: 14 }}
            disabled={runMut.isPending}
            onClick={() => runBacktest()}
          >
            {runMut.isPending ? "計算中…" : "執行回測"}
          </button>
        </div>
        <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
          {stratDef?.desc}。
          {MULTI_STRATEGY_KEYS.has(strategy)
            ? "組合標的資料：上市個股近 7 個月（證交所 STOCK_DAY）、櫃買債券 ETF 近 66 個交易日，超出範圍的區間會自動收斂到實際資料範圍（結果會標明實際區間）。"
            : rangeNote(symbol)}
          {range === "all" &&
            symbol === "t00" &&
            !MULTI_STRATEGY_KEYS.has(strategy) &&
            "完整歷史首次執行需逐月抓取 1999 年起的月資料，可能需要一至兩分鐘；之後同區間會走快取。"}
          {symbol !== "t00" &&
            !MULTI_STRATEGY_KEYS.has(strategy) &&
            "個股資料範圍較短，超出範圍的區間會自動收斂到實際資料範圍（結果會標明實際區間）。"}
        </p>
        {formError && (
          <p role="alert" style={{ fontSize: 13.5, color: "var(--up)", margin: "8px 0 0" }}>
            {formError}
          </p>
        )}
      </section>

      {resultStale && rawResult && (
        <section className="card" aria-label="回測結果已依範本鎖定隱藏">
          <h3>先前的回測結果已隱藏</h3>
          <p style={{ fontSize: 14, marginBottom: 0 }}>
            上一筆結果是「{rawResult.strategyLabel}
            」範本跑出來的；目前頁面鎖定的範本是「
            {STRATEGIES.find((s) => s.key === lockedStrategy)?.label ??
              lockedStrategy}
            」，不屬於它的結果已先隱藏。按上方「執行回測」即可產生這個範本的結果。
          </p>
        </section>
      )}

      {runMut.isPending && !result && (
        <section className="card" aria-label="計算中">
          <p style={{ fontSize: 14 }}>回測計算中…（抓取歷史資料並整欄計算指標、訊號與績效）</p>
        </section>
      )}

      {result && !result.ok && (
        <section className="card" aria-label="回測無法執行">
          <h3>尚無法執行回測</h3>
          <p style={{ fontSize: 14 }}>{result.message || "資料待更新。"}</p>
          {result.dataFrom && result.dataTo && (
            <p className="sub">
              此標的目前可用的資料範圍：{result.dataFrom} 至 {result.dataTo}。
              {result.historyNote}
            </p>
          )}
        </section>
      )}

      {ok && result.stats && result.benchmarkStats && (
        <>
          <section className="card" aria-label="回測摘要">
            <h3>
              {result.name}
              {result.isIndex || result.symbol === "basket"
                ? ""
                : `（${result.symbol}）`}
              ・{result.strategyLabel}
            </h3>
            <p className="sub">
              實際回測區間 {result.runFrom} 至 {result.runTo}（{result.sessions}{" "}
              個交易日）
              {result.paramsUsed.length > 0 &&
                `・參數：${result.paramsUsed.map((p) => `${p.label} ${p.value}`).join("、")}`}
              <br />
              資料範圍 {result.dataFrom} 至 {result.dataTo}・{result.historyNote}
              {result.isIndex &&
                "・加權指數以分數單位模擬（起始資金 ÷ 指數點位買進單位數），非實際可交易商品"}
              <br />
              交易規則：價格
              {result.symbol === "basket"
                ? result.priceAdjusted
                  ? "已依成分標的公司行動還原"
                  : "使用原始價格（未還原）"
                : result.priceAdjusted
                  ? "已依公司行動還原（分割／除息）"
                  : result.corporateActions.length > 0
                    ? "使用原始價格（未還原）"
                    : "無公司行動需還原"}
              ・{result.oddLotAllowed ? "零股模式" : "整股模式"}
              {result.blockedSignals.length > 0 &&
                `・${result.blockedSignals.length} 筆訊號因漲跌停未成交（見${result.realMode ? "訂單紀錄" : "交易清單"}）`}
            </p>
            <div className="pf-summary">
              <div className="pf-box">
                <div className="lab">策略總報酬率</div>
                <div className={`val num ${chgText(result.stats.totalReturnPct)}`}>
                  {fmtPct(result.stats.totalReturnPct)}
                </div>
                <div className="note">期末價值 {fmtInt(result.stats.endValue)} 元</div>
              </div>
              <div className="pf-box">
                <div className="lab">買進持有基準報酬率</div>
                <div className={`val num ${chgText(result.benchmarkStats.totalReturnPct)}`}>
                  {fmtPct(result.benchmarkStats.totalReturnPct)}
                </div>
                <div className="note">同期同標的、同筆起始資金</div>
              </div>
              <div className="pf-box">
                <div className="lab">最大回撤</div>
                <div className="val num">{fmtPct(result.stats.maxDrawdownPct)}</div>
                <div className="note">最長水下 {result.stats.maxDrawdownDays} 天</div>
              </div>
              <div className="pf-box">
                <div className="lab">
                  {result.strategy === "dca" ? "買進次數" : "交易次數／勝率"}
                </div>
                <div className="val num">
                  {result.strategy === "dca"
                    ? `${result.trades.length} 次`
                    : `${result.stats.totalTrades} 次${
                        result.stats.winRatePct != null
                          ? `／${result.stats.winRatePct.toFixed(1)}%`
                          : ""
                      }`}
                </div>
                <div className="note">
                  {result.strategy === "dca"
                    ? "定期定額只買不賣，沒有平倉交易"
                    : "勝率只計已平倉交易"}
                </div>
              </div>
            </div>
            {result.corporateActions.length > 0 && (
              <div className="note-box">
                本標的公司行動：
                {result.corporateActions
                  .map(
                    (a) => `${a.date} ${a.label}（${a.detail}）`,
                  )
                  .join("；")}
                。
                {result.priceAdjusted
                  ? "本次回測已依上述行動還原行動日之前的價格。"
                  : "本次回測使用原始價格，未做還原。"}
              </div>
            )}
            {result.strategy === "dca" &&
              result.totalInvested != null &&
              result.investedReturnPct != null && (
                <div className="note-box">
                  定期定額累計投入 {fmtInt(result.totalInvested)} 元（共{" "}
                  {result.trades.length} 次買進），未投入的現金留在帳上；
                  只看已投入資金的報酬率為{" "}
                  <b className={chgText(result.investedReturnPct)}>
                    {fmtPct(result.investedReturnPct)}
                  </b>
                  。上方「策略總報酬率」以全部起始資金為分母，與買進持有同口徑對照。
                </div>
              )}
            {result.dividendCoverage && (
              <div className="note-box">
                配息覆蓋：{result.dividendCoverage.note}
              </div>
            )}
          </section>

          {result.realMode && result.costs && (
            <section className="card" aria-label="成本彙總（真實模式）">
              <h3>成本彙總（真實模式）</h3>
              <p className="sub">
                毛報酬＝以開盤參考價計算、未計任何成本的損益；淨報酬＝毛報酬 −
                總成本，與回測摘要的策略總報酬一致。買進持有基準在真實模式下同樣套用成本模型。
              </p>
              <CostSummaryBoxes
                costs={result.costs}
                settlementRule={runMut.variables?.settlementRule ?? "loose"}
              />
            </section>
          )}

          <section className="card" aria-label="獎勵分數">
            <h3>獎勵分數（FinRL 風格・多目標評分）</h3>
            <p className="sub">
              年化報酬 − 回撤／波動／換手懲罰 − 交易成本 ＋ 股息現金流獎勵，
              全部由本次回測的權益曲線、交易清單、真實模式成本與行事曆除息紀錄即時算出；
              這是新增的評分，不改變上方任何績效數字。
              {!result.reward && "本次區間太短，無法年化計算，獎勵分數待更新。"}
            </p>
            {result.reward ? (
              <RewardBreakdown reward={result.reward} />
            ) : (
              <p style={{ fontSize: 14 }}>獎勵分數 —／待更新</p>
            )}
          </section>

          {result.realMode && (
            <section className="card" aria-label="訂單紀錄（真實模式）">
              <h3>訂單紀錄（真實模式）</h3>
              <p className="sub">
                逐筆訂單的生命週期：待成交／已成交／部分成交／未成交（原因：漲停、跌停、成交量不足、可用現金不足；「已交割現金不足（T+2）」只在交割規則選嚴格 T+2 時出現）。
                部分成交的未成交部分於當日收盤後取消、不留倉；滑價成本＝執行價與開盤參考價的差額 × 成交股數。
              </p>
              <OrdersTable orders={result.orders} isIndex={result.isIndex} />
            </section>
          )}

          <section className="card" aria-label="價格走勢與進出場">
            <h3>價格走勢・指標・進出場</h3>
            <p className="sub">
              {result.symbol === "basket"
                ? "線圖為成分標的等權重價格指數（各標的以區間首日收盤為 100 正規化後平均）；標記為輪動持有區間"
                : "標記為實際執行點：訊號於前一交易日收盤產生、標記價為次一交易日開盤價"}
            </p>
            <PriceChart result={result} />
            <OscChart result={result} />
          </section>

          <section className="card" aria-label="權益曲線">
            <h3>權益曲線（對照買進持有）</h3>
            <p className="sub">每日收盤估值，起始資金 {fmtInt(result.stats.startValue)} 元</p>
            <EquityChart result={result} />
          </section>

          {result.drawdownSummary && (
            <section className="card" aria-label="回撤分析">
              <h3>回撤分析</h3>
              <p className="sub">
                最大回撤 {fmtPct(result.drawdownSummary.maxDrawdownPct)}・最長水下期{" "}
                {result.drawdownSummary.longestUnderwaterDays} 天・時間水下比例{" "}
                {result.drawdownSummary.underwaterPct.toFixed(1)}%・共{" "}
                {result.drawdownSummary.eventCount} 段回撤（下表列前 10 大）
              </p>
              <DrawdownChart result={result} />
              {result.drawdownEvents.length > 0 && (
                <table className="hold" style={{ marginTop: 10 }}>
                  <thead>
                    <tr>
                      <th>名次</th>
                      <th>開始（前高）</th>
                      <th>谷底</th>
                      <th className="hide-m">回到前高</th>
                      <th className="r">深度</th>
                      <th className="r hide-m">持續天數</th>
                      <th className="r">水下交易日</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.drawdownEvents.map((e, i) => (
                      <tr key={i}>
                        <td className="num">{i + 1}</td>
                        <td>{e.startDate}</td>
                        <td>{e.troughDate}</td>
                        <td className="hide-m">
                          {e.recoveryDate ?? "尚未回到前高"}
                        </td>
                        <td className="r num down">{fmtPct(e.depthPct)}</td>
                        <td className="r num hide-m">{e.durationDays} 天</td>
                        <td className="r num">{e.underwaterDays} 日</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          <section className="card" aria-label="績效指標">
            <h3>績效指標</h3>
            <p className="sub">
              Sharpe／Sortino 以 sqrt(252) 年化；基準的單筆交易以期末收盤結算計入其交易統計
            </p>
            <StatsTable stats={result.stats} bench={result.benchmarkStats} />
          </section>

          <section className="card" aria-label="交易清單">
            <h3>交易清單</h3>
            <p className="sub">
              {result.strategy === "dca"
                ? "定期定額以零股（整數股數）買進：股數＝買進金額 ÷ 成交價向下取整，買不完的零錢留在現金；只買不賣，每筆買進以期末收盤估值列損益"
                : result.strategy === "dividend"
                  ? "期初買進為整張交易；配息再投入以零股（整數股數）買進（向下取整，餘額留現金），明細見下方配息紀錄"
                  : result.isIndex
                    ? "加權指數以分數單位模擬，單位數＝買進金額 ÷ 指數點位"
                    : result.oddLotAllowed
                      ? "零股模式：以任意股數買進，現金幾乎全數投入"
                      : "整張交易（1 張＝1,000 股），股數不足一張的現金留作現金"}
            </p>
            {result.trades.length === 0 ? (
              <p style={{ fontSize: 14 }}>
                {result.strategy === "rebalance"
                  ? "再平衡的調整紀錄見下方「調整紀錄」。"
                  : "此區間內沒有產生任何進場訊號，未發生交易。"}
              </p>
            ) : (
              <table className="hold">
                <thead>
                  <tr>
                    <th>進場</th>
                    <th className="r hide-m">進場價</th>
                    <th>出場</th>
                    <th className="r hide-m">出場價</th>
                    <th className="r hide-m">{result.isIndex ? "單位" : "股數"}</th>
                    <th className="r">損益（元）</th>
                    <th className="r">報酬率</th>
                  </tr>
                </thead>
                <tbody>
                  {result.trades.map((t, i) => (
                    <tr key={i}>
                      <td>
                        {t.entryDate}
                        <span className="div-note">
                          {t.symbol ? `${t.symbol}・` : ""}開盤執行
                        </span>
                      </td>
                      <td className="r num hide-m">{fmtPrice(t.entryPrice)}</td>
                      <td>
                        {t.open ? (
                          <>
                            未平倉
                            <span className="div-note">以期末收盤估值</span>
                          </>
                        ) : (
                          <>
                            {t.exitDate}
                            <span className="div-note">
                              {t.exitReason ?? "開盤執行"}
                            </span>
                          </>
                        )}
                      </td>
                      <td className="r num hide-m">
                        {t.exitPrice != null ? fmtPrice(t.exitPrice) : "—"}
                      </td>
                      <td className="r num hide-m">
                        {result.isIndex
                          ? t.shares.toLocaleString("en-US", {
                              maximumFractionDigits: 2,
                            })
                          : fmtInt(t.shares)}
                      </td>
                      <td className={`r num ${chgText(t.pnl)}`}>
                        {t.pnl != null ? `${t.pnl > 0 ? "+" : t.pnl < 0 ? "−" : ""}${fmtInt(Math.abs(t.pnl))}` : "—"}
                      </td>
                      <td className={`r num ${chgText(t.returnPct)}`}>
                        {fmtPct(t.returnPct)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {result.blockedSignals.length > 0 && !result.realMode && (
              <div style={{ marginTop: 14 }}>
                <h4 style={{ margin: "0 0 4px", fontSize: 14.5 }}>
                  未成交訊號（漲跌停）
                </h4>
                <p className="sub" style={{ marginBottom: 8 }}>
                  訊號日收盤達漲停／跌停，依市場規則次一交易日無法成交，不列為交易，僅留紀錄。
                </p>
                <table className="hold">
                  <thead>
                    <tr>
                      <th>訊號日</th>
                      <th className="hide-m">原定執行日</th>
                      <th>方向</th>
                      <th>結果</th>
                      <th className="r hide-m">訊號日收盤＝限制價</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.blockedSignals.map((b, i) => (
                      <tr key={i}>
                        <td>{b.signalDate}</td>
                        <td className="hide-m">{b.executeDate}</td>
                        <td>{b.side === "buy" ? "買進" : "賣出"}</td>
                        <td>
                          <span
                            className={`tag ${b.reason === "limit_up" ? "bad" : "good"}`}
                          >
                            {b.reason === "limit_up"
                              ? "漲停未成交"
                              : "跌停未成交"}
                          </span>
                        </td>
                        <td className="r num hide-m">
                          {fmtPrice(b.limitPrice)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {result.portfolioTrades.length > 0 && (
            <section className="card" aria-label="組合調整紀錄">
              <h3>{result.strategy === "rotation" ? "換股紀錄" : "調整紀錄"}</h3>
              <p className="sub">
                {result.strategy === "rotation"
                  ? "每月底評比後，於次一交易日開盤全出全進換股"
                  : "建立部位與每次再平衡的實際買賣（整張交易）"}
              </p>
              <table className="hold">
                <thead>
                  <tr>
                    <th>日期</th>
                    <th>標的</th>
                    <th>買／賣</th>
                    <th className="r hide-m">股數</th>
                    <th className="r hide-m">價格</th>
                    <th className="r">金額（元）</th>
                    <th className="hide-m">原因</th>
                  </tr>
                </thead>
                <tbody>
                  {result.portfolioTrades.map((l, i) => (
                    <tr key={i}>
                      <td>{l.date}</td>
                      <td>
                        {l.name}
                        <span className="div-note">{l.symbol}</span>
                      </td>
                      <td className={l.side === "buy" ? "up" : "down"}>
                        {l.side === "buy" ? "買進" : "賣出"}
                      </td>
                      <td className="r num hide-m">{fmtInt(l.shares)}</td>
                      <td className="r num hide-m">{fmtPrice(l.price)}</td>
                      <td className="r num">{fmtInt(l.amount)}</td>
                      <td className="hide-m">{l.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {result.strategy === "dividend" && (
            <section className="card" aria-label="配息再投入紀錄">
              <h3>配息再投入紀錄</h3>
              <p className="sub">
                配息來源：行事曆除息事件（涵蓋範圍見回測摘要的配息覆蓋說明）；
                配息於除息日入帳、次一交易日開盤以零股再投入
              </p>
              {result.dividendEvents.length === 0 ? (
                <p style={{ fontSize: 14 }}>
                  本次回測區間內沒有配息紀錄，本次結果與買進持有相同。
                </p>
              ) : (
                <table className="hold">
                  <thead>
                    <tr>
                      <th>除息日</th>
                      <th className="r">每股配息</th>
                      <th className="r hide-m">持有股數</th>
                      <th className="r">配息金額（元）</th>
                      <th>再投入</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.dividendEvents.map((e, i) => (
                      <tr key={i}>
                        <td>{e.date}</td>
                        <td className="r num">{fmtPrice(e.amountPerShare)}</td>
                        <td className="r num hide-m">
                          {result.isIndex
                            ? e.sharesHeld.toLocaleString("en-US", {
                                maximumFractionDigits: 2,
                              })
                            : fmtInt(e.sharesHeld)}
                        </td>
                        <td className="r num">{fmtInt(e.cashAmount)}</td>
                        <td>
                          {e.reinvestDate
                            ? `${e.reinvestDate} 以 ${fmtPrice(e.reinvestPrice ?? 0)} 買進 ${
                                result.isIndex
                                  ? e.reinvestShares.toLocaleString("en-US", {
                                      maximumFractionDigits: 2,
                                    })
                                  : fmtInt(e.reinvestShares)
                              } 股`
                            : "區間結束前未再投入，配息留作現金"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          <section className="card" aria-label="鄰近參數穩健性">
            <h3>鄰近參數穩健性</h3>
            <p className="sub">
              以目前這組參數為基準，每個參數取 ±1、±2 步進的鄰近值（步進同網格搜尋的定義），
              全部鄰近組合在同一區間重跑一次，看參數小幅變動時績效變動多大。
            </p>
            {strategy === "buyhold" || strategy === "dividend" ? (
              <p style={{ fontSize: 14 }}>
                {strategy === "buyhold"
                  ? "買進持有沒有參數，無法做鄰近參數檢查。"
                  : "股息再投入沒有可調參數，無法做鄰近參數檢查。"}
              </p>
            ) : MULTI_STRATEGY_KEYS.has(strategy) ? (
              <p style={{ fontSize: 14 }}>
                組合型策略不做鄰近參數檢查；請改用網格搜尋頁籤掃描
                {strategy === "rotation" ? "回看期間" : "其他設定"}，
                觀察績效隨參數變化的幅度。
              </p>
            ) : (
              <button
                type="button"
                className="refresh-btn"
                style={{ padding: "8px 22px", fontSize: 14 }}
                disabled={robMut.isPending}
                onClick={() => robMut.mutate(buildRobArgs())}
              >
                {robMut.isPending ? "計算中…" : "檢查鄰近參數穩健性"}
              </button>
            )}
            {robMut.data && !robMut.data.ok && (
              <p role="alert" style={{ fontSize: 14, marginTop: 10 }}>
                {robMut.data.message || "穩健性檢查暫時無法執行。"}
              </p>
            )}
            {robMut.data?.ok && robMut.data.summary && robMut.data.base && (
              <RobustnessResult rob={robMut.data} />
            )}
          </section>

          <div className="disclaimer">
            本頁為紙上模擬回測：歷史回測結果不代表未來績效，不構成任何買賣建議。手續費預設
            0（與口訣模擬一致），可在上方欄位自行設定後重跑；或開啟真實模式，改以手續費模型
            （0.1425% × 折扣、每筆最低 20 元）、證交稅、滑價、部分成交與交割規則（預設寬鬆，可切換嚴格 T+2）計算淨報酬。
          </div>
        </>
      )}
    </div>
  );
}

function RobustnessResult({ rob }: { rob: RobResult }) {
  const s = rob.summary;
  const b = rob.base;
  if (!s || !b) return null;
  return (
    <div style={{ marginTop: 12 }}>
      <p className="sub">
        基準參數：
        {rob.baseParams
          .map((p) => `${PARAM_SHORT[p.key] ?? p.label} ${p.value}`)
          .join("、")}
        ・區間 {rob.runFrom} 至 {rob.runTo}（{rob.sessions} 個交易日）・鄰近組合共{" "}
        {s.combos} 組・耗時 {(rob.elapsedMs / 1000).toFixed(1)} 秒
      </p>
      <div className="pf-summary">
        <div className="pf-box">
          <div className="lab">基準參數總報酬率</div>
          <div className={`val num ${chgText(b.totalReturnPct)}`}>
            {fmtPct(b.totalReturnPct)}
          </div>
          <div className="note">Sharpe {ratio(b.sharpe)}・最大回撤 {fmtPct(b.maxDrawdownPct)}</div>
        </div>
        <div className="pf-box">
          <div className="lab">鄰近總報酬率範圍</div>
          <div className="val num" style={{ fontSize: 16, whiteSpace: "normal" }}>
            {fmtPct(s.returnWorst)} ～ {fmtPct(s.returnBest)}
          </div>
          <div className="note">中位數 {fmtPct(s.returnMedian)}</div>
        </div>
        <div className="pf-box">
          <div className="lab">鄰近 Sharpe 範圍</div>
          <div className="val num" style={{ fontSize: 16, whiteSpace: "normal" }}>
            {ratio(s.sharpeWorst)} ～ {ratio(s.sharpeBest)}
          </div>
          <div className="note">中位數 {ratio(s.sharpeMedian)}</div>
        </div>
        <div className="pf-box">
          <div className="lab">與基準最大偏離</div>
          <div className="val num">{s.maxDeviationPp.toFixed(2)} pp</div>
          <div className="note">
            {s.profitableSharePct.toFixed(1)}% 的鄰近組合維持正報酬
          </div>
        </div>
      </div>
      <div className="note-box">{rob.conclusion}</div>
      <table className="hold" style={{ marginTop: 12 }}>
        <thead>
          <tr>
            <th>參數組合</th>
            <th className="r">總報酬率</th>
            <th className="r">Sharpe</th>
            <th className="r hide-m">勝率</th>
            <th className="r">最大回撤</th>
            <th className="r hide-m">交易次數</th>
          </tr>
        </thead>
        <tbody>
          {rob.rows.map((row, i) => (
            <tr key={i} className={row.isBase ? "hl" : ""}>
              <td>
                {row.params
                  .map((p) => `${PARAM_SHORT[p.key] ?? p.label} ${p.value}`)
                  .join("、")}
                {row.isBase && (
                  <>
                    {" "}
                    <span className="tag ok">基準</span>
                  </>
                )}
              </td>
              <td className={`r num ${chgText(row.totalReturnPct)}`}>
                {fmtPct(row.totalReturnPct)}
              </td>
              <td className="r num">{ratio(row.sharpe)}</td>
              <td className="r num hide-m">{rate(row.winRatePct)}</td>
              <td className="r num">{fmtPct(row.maxDrawdownPct)}</td>
              <td className="r num hide-m">{row.totalTrades}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
