import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api, type ApiRequest } from "./api";
import { WATCHLIST } from "./data";
import { fmtInt, fmtPct } from "./shared";
import {
type StrategyKey,
type RangeKey,
STRATEGIES,
SIGNAL_STRATEGY_KEYS,
MULTI_STRATEGY_KEYS,
paramFieldsFor,
DEFAULT_BASKET,
type WeightRow,
DEFAULT_WEIGHTS,
StrategySelect,
BasketPicker,
WeightsEditor,
isoOf,
yearsAgoIso,
rangeNote,
NAVY,
GRID,
DIM,
linePath,
fmtWan,
ratio,
chgText,
RulesToggles,
RealModeControls,
type SettlementRule,
type RewardWeightsState,
DEFAULT_REWARD_WEIGHTS,
rewardArgsOf,
RewardWeightsControls,
pts,
type SortKey,
SORT_OPTIONS,
PARAM_SHORT,
type SpecState,
GRID_DEFAULT_SPECS,
FIELDS
} from "./strategy-shared";

function OosChart({ dates, equity }: { dates: string[]; equity: number[] }) {
  const W = 720;
  const H = 220;
  const PAD = 6;
  const n = dates.length;
  const { min, max } = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    equity.forEach((v) => {
      if (Number.isFinite(v)) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    });
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = 0;
      hi = 1;
    }
    if (hi <= lo) hi = lo + 1;
    const pad = (hi - lo) * 0.07;
    return { min: lo - pad, max: hi + pad };
  }, [equity]);

  if (n === 0) return null;
  const x = (i: number) => PAD + ((W - PAD * 2) / Math.max(1, n - 1)) * i;
  const y = (v: number) => 10 + (1 - (v - min) / (max - min)) * (H - 40);
  const gridVals = [max - (max - min) * 0.05, (min + max) / 2, min + (max - min) * 0.05];
  const endValue = equity[equity.length - 1] ?? 0;

  return (
    <div className="kline-wrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`樣本外權益曲線：各測試期串接，期末 ${fmtInt(endValue)} 元`}
      >
        {gridVals.map((v, i) => (
          <g key={i}>
            <line x1={PAD} x2={W - PAD} y1={y(v)} y2={y(v)} stroke={GRID} strokeWidth="1" strokeDasharray="3 4" />
            <text x={W - PAD} y={y(v) - 3} fontSize="10" fill={DIM} textAnchor="end">
              {fmtWan(v)}
            </text>
          </g>
        ))}
        <path d={linePath(equity, x, y)} fill="none" stroke={NAVY} strokeWidth="1.7" />
        <text x={PAD} y={H - 6} fontSize="10" fill={DIM}>
          {dates[0] ?? ""}
        </text>
        <text x={W - PAD} y={H - 6} fontSize="10" fill={DIM} textAnchor="end">
          {dates[n - 1] ?? ""}
        </text>
      </svg>
      <div className="legend" style={{ marginTop: 2 }}>
        <span>
          <span style={{ color: NAVY }}>——</span> 樣本外權益（各窗口測試期依序串接）
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Walk-Forward tab （滾動驗證） — phase 3: in-sample parameter
// selection per window, out-of-sample test slices, parameter
// stability. Same parameter-grid inputs as the grid search tab.
// ---------------------------------------------------------------------------

type WfArgs = ApiRequest<typeof api, "runWalkForward">;

export function WalkForward({
  lockedStrategy = null,
}: {
  lockedStrategy?: StrategyKey | null;
}) {
  const [wSymbol, setWSymbol] = useState("t00");
  const [wStrategy, setWStrategy] = useState<StrategyKey>("ma_cross");
  // Page-level 範本 filter locks this tool to the selected template.
  useEffect(() => {
    if (lockedStrategy) setWStrategy(lockedStrategy);
  }, [lockedStrategy]);
  const [specs, setSpecs] = useState<Record<string, SpecState>>(GRID_DEFAULT_SPECS);
  const [wSortBy, setWSortBy] = useState<SortKey>("totalReturn");
  const [wRange, setWRange] = useState<RangeKey>("5y");
  const [wFrom, setWFrom] = useState(yearsAgoIso(5));
  const [wTo, setWTo] = useState(isoOf(new Date()));
  const [wTrain, setWTrain] = useState("252");
  const [wTest, setWTest] = useState("63");
  const [wStep, setWStep] = useState("63");
  const [wCash, setWCash] = useState("1000000");
  const [wFee, setWFee] = useState("0");
  const [wStopEnabled, setWStopEnabled] = useState(false);
  const [wAllowOddLot, setWAllowOddLot] = useState(false);
  const [wUseAdjusted, setWUseAdjusted] = useState(true);
  const [wRealMode, setWRealMode] = useState(false);
  const [wFeeDisc, setWFeeDisc] = useState("0.6");
  const [wSlipBps, setWSlipBps] = useState("5");
  const [wVolPct, setWVolPct] = useState("2.5");
  const [wSettlementRule, setWSettlementRule] =
    useState<SettlementRule>("loose");
  const [wDcaFreq, setWDcaFreq] = useState<"monthly" | "weekly">("monthly");
  const [wBasket, setWBasket] = useState<string[]>(DEFAULT_BASKET);
  const [wWeights, setWWeights] = useState<WeightRow[]>(DEFAULT_WEIGHTS);
  const [wRebFreq, setWRebFreq] = useState<"monthly" | "quarterly">("monthly");
  const [wRewardW, setWRewardW] = useState<RewardWeightsState>(
    DEFAULT_REWARD_WEIGHTS,
  );
  const [formError, setFormError] = useState("");

  const wfMut = useMutation({
    mutationFn: async (args: WfArgs) => await api.runWalkForward(args),
  });

  const isMulti = MULTI_STRATEGY_KEYS.has(wStrategy);
  const gridFields = paramFieldsFor(wStrategy, wStopEnabled);

  const setSpec = (key: string, patch: Partial<SpecState>) =>
    setSpecs((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? GRID_DEFAULT_SPECS[key]), ...patch } as SpecState,
    }));

  const estCombos = useMemo(() => {
    let n = 1;
    for (const f of gridFields) {
      const s = specs[f.key];
      if (!s || s.mode !== "sweep") continue;
      const min = Number(s.min);
      const max = Number(s.max);
      const step = Number(s.step);
      if (
        !Number.isFinite(min) ||
        !Number.isFinite(max) ||
        !Number.isFinite(step) ||
        step <= 0 ||
        max < min
      ) {
        return NaN;
      }
      n *= Math.floor((max - min) / step + 1e-9) + 1;
    }
    return n;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wStrategy, specs, wStopEnabled]);

  const buildWfArgs = (): WfArgs | null => {
    if (isMulti) {
      const basketSymbols =
        wStrategy === "rotation"
          ? wBasket
          : wWeights.map((w) => w.symbol);
      if (basketSymbols.length < 2) {
        setFormError("組合策略至少需要 2 檔成分標的。");
        return null;
      }
    }
    const params: Record<string, unknown> = {};
    for (const f of gridFields) {
      const s = specs[f.key];
      if (!s) continue;
      if (s.mode === "fixed") {
        const v = Number(s.value);
        if (!Number.isFinite(v)) {
          setFormError(`參數「${f.label}」的固定值不是有效數字。`);
          return null;
        }
        params[f.key] = { mode: "fixed", value: v };
      } else {
        const min = Number(s.min);
        const max = Number(s.max);
        const step = Number(s.step);
        if (
          !Number.isFinite(min) ||
          !Number.isFinite(max) ||
          !Number.isFinite(step) ||
          step <= 0 ||
          min > max
        ) {
          setFormError(
            `參數「${f.label}」的掃描範圍不正確（需要最小值 ≤ 最大值、步進 > 0）。`,
          );
          return null;
        }
        params[f.key] = { mode: "sweep", min, max, step };
      }
    }
    if (Number.isFinite(estCombos) && estCombos > 1000) {
      setFormError(
        `每個窗口的參數組合共 ${estCombos.toLocaleString("en-US")} 組，超過單次上限 1,000 組，請縮小參數範圍或加大步進。`,
      );
      return null;
    }
    const trainDays = Number(wTrain);
    const testDays = Number(wTest);
    const stepDays = Number(wStep);
    if (
      !Number.isInteger(trainDays) ||
      trainDays < 60 ||
      trainDays > 1500 ||
      !Number.isInteger(testDays) ||
      testDays < 10 ||
      testDays > 500 ||
      !Number.isInteger(stepDays) ||
      stepDays < 10 ||
      stepDays > 500
    ) {
      setFormError(
        "窗口設定不正確：訓練期需 60–1,500 個交易日、測試期 10–500 日、滾動步進 10–500 日。",
      );
      return null;
    }
    const today = isoOf(new Date());
    const from =
      wRange === "custom"
        ? wFrom
        : wRange === "all"
          ? "1999-01-05"
          : wRange === "3y"
            ? yearsAgoIso(3)
            : wRange === "5y"
              ? yearsAgoIso(5)
              : yearsAgoIso(1);
    const to = wRange === "custom" ? wTo : today;
    const cash = Number(wCash);
    const fee = Number(wFee);
    setFormError("");
    return {
      symbol: isMulti ? "t00" : wSymbol,
      strategy: wStrategy,
      params: params as WfArgs["params"],
      stopEnabled: wStopEnabled,
      dcaFreq: wDcaFreq,
      basket: wBasket,
      weights: wWeights.map((w) => ({
        symbol: w.symbol,
        weightPct: Number(w.pct) || 0,
      })),
      rebalanceFreq: wRebFreq,
      allowOddLot: wAllowOddLot,
      useAdjusted: wUseAdjusted,
      realMode: wRealMode,
      feeDiscount: (() => {
        const v = Number(wFeeDisc);
        return Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined;
      })(),
      slippageBps: (() => {
        const v = Number(wSlipBps);
        return Number.isFinite(v) && v >= 0 ? v : undefined;
      })(),
      volumeLimitPct: (() => {
        const v = Number(wVolPct);
        return Number.isFinite(v) && v > 0 ? v : undefined;
      })(),
      settlementRule: wSettlementRule,
      ...rewardArgsOf(wRewardW),
      sortBy: wSortBy,
      trainDays,
      testDays,
      stepDays,
      from,
      to,
      initCash: Number.isFinite(cash) && cash > 0 ? cash : undefined,
      feePct: Number.isFinite(fee) && fee >= 0 ? fee : undefined,
    };
  };

  const rawResult = wfMut.data;
  // Page-level 範本 lock: a result computed for another template
  // before the lock changed is hidden rather than shown under the
  // locked template (same guard as the single / grid tabs).
  const resultStale =
    lockedStrategy != null &&
    rawResult != null &&
    rawResult.strategy !== lockedStrategy;
  const result = resultStale ? undefined : rawResult;
  const stratDef = STRATEGIES.find((s) => s.key === wStrategy);

  return (
    <div>
      <section className="card" aria-label="Walk-Forward 設定">
        <h2>Walk-Forward 滾動驗證</h2>
        <p className="sub">
          把歷史切成連續窗口：每個窗口先在訓練期用參數網格挑最佳參數（依排序指標），
          再用該組參數跑接下來的測試期——參數只在樣本內選、成績只看樣本外，
          避免整段歷史一次跑完只有樣本內成績。窗口上限 60 個、每窗口參數組合上限 1,000 組。
        </p>
        <div className="strat-grid">
          {!isMulti && (
            <label className="strat-field">
              <span>標的</span>
              <select
                className="strat-select"
                value={wSymbol}
                onChange={(e) => setWSymbol(e.target.value)}
                aria-label="Walk-Forward 標的"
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
            <span>策略</span>
            <StrategySelect
              value={wStrategy}
              onChange={setWStrategy}
              label="Walk-Forward 策略"
              disabled={lockedStrategy != null}
            />
          </label>
          <label className="strat-field">
            <span>排序指標（訓練期選參數）</span>
            <select
              className="strat-select"
              value={wSortBy}
              onChange={(e) => setWSortBy(e.target.value as SortKey)}
              aria-label="Walk-Forward 排序指標"
            >
              {SORT_OPTIONS.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="strat-field">
            <span>起始資金（元）</span>
            <input
              {...FIELDS.runWalkForward.initCash}
              className="wide"
              type="number"
              value={wCash}
              onChange={(e) => setWCash(e.target.value)}
              aria-label="Walk-Forward 起始資金"
            />
          </label>
          <label className="strat-field">
            <span>手續費率（%）</span>
            <input
              {...FIELDS.runWalkForward.feePct}
              type="number"
              value={wFee}
              onChange={(e) => setWFee(e.target.value)}
              aria-label="Walk-Forward 手續費率（%）"
            />
          </label>
        </div>
        <div className="strat-grid">
          <label className="strat-field">
            <span>訓練期（交易日）</span>
            <input
              {...FIELDS.runWalkForward.trainDays}
              type="number"
              value={wTrain}
              onChange={(e) => setWTrain(e.target.value)}
              aria-label="訓練期（交易日）"
            />
          </label>
          <label className="strat-field">
            <span>測試期（交易日）</span>
            <input
              {...FIELDS.runWalkForward.testDays}
              type="number"
              value={wTest}
              onChange={(e) => setWTest(e.target.value)}
              aria-label="測試期（交易日）"
            />
          </label>
          <label className="strat-field">
            <span>滾動步進（交易日）</span>
            <input
              {...FIELDS.runWalkForward.stepDays}
              type="number"
              value={wStep}
              onChange={(e) => setWStep(e.target.value)}
              aria-label="滾動步進（交易日）"
            />
          </label>
        </div>
        {wStrategy === "rotation" && (
          <div className="strat-field" style={{ marginTop: 8 }}>
            <span>輪動成分（已選 {wBasket.length} 檔）</span>
            <BasketPicker
              selected={wBasket}
              onToggle={(code) =>
                setWBasket((prev) =>
                  prev.includes(code)
                    ? prev.filter((c) => c !== code)
                    : [...prev, code],
                )
              }
              label="Walk-Forward 輪動成分"
            />
          </div>
        )}
        {wStrategy === "rebalance" && (
          <div style={{ marginTop: 8 }}>
            <div className="strat-field" style={{ marginBottom: 6 }}>
              <span>目標權重（2–5 檔）</span>
            </div>
            <WeightsEditor
              weights={wWeights}
              onChange={setWWeights}
              labelPrefix="Walk-Forward 再平衡"
            />
            <div className="strat-field" style={{ marginTop: 6 }}>
              <span>再平衡頻率</span>
              <div className="seg compact" role="group" aria-label="Walk-Forward 再平衡頻率">
                {(
                  [
                    ["monthly", "每月"],
                    ["quarterly", "每季"],
                  ] as Array<["monthly" | "quarterly", string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={wRebFreq === key ? "on" : ""}
                    aria-pressed={wRebFreq === key}
                    onClick={() => setWRebFreq(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        {SIGNAL_STRATEGY_KEYS.has(wStrategy) && (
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
              checked={wStopEnabled}
              onChange={(e) => setWStopEnabled(e.target.checked)}
              aria-label="Walk-Forward 啟用停損停利"
              style={{ width: 18, height: 18 }}
            />
            加掛停損停利（啟用後，停損／停利幅度也會列入每窗口可選的參數）
          </label>
        )}
        <RulesToggles
          allowOddLot={wAllowOddLot}
          onOddLot={setWAllowOddLot}
          useAdjusted={wUseAdjusted}
          onAdjusted={setWUseAdjusted}
          prefix="Walk-Forward"
        />
        <RealModeControls
          realMode={wRealMode}
          onRealMode={setWRealMode}
          feeDiscount={wFeeDisc}
          onFeeDiscount={setWFeeDisc}
          slippageBps={wSlipBps}
          onSlippageBps={setWSlipBps}
          volumeLimitPct={wVolPct}
          onVolumeLimitPct={setWVolPct}
          settlementRule={wSettlementRule}
          onSettlementRule={setWSettlementRule}
          prefix="Walk-Forward"
          fields={FIELDS.runWalkForward as unknown as Record<string, object>}
        />
        <RewardWeightsControls
          value={wRewardW}
          onChange={setWRewardW}
          prefix="Walk-Forward"
          fields={FIELDS.runWalkForward as unknown as Record<string, object>}
        />
        {wStrategy === "dca" && (
          <div className="strat-field" style={{ marginBottom: 6 }}>
            <span>買進頻率</span>
            <div className="seg compact" role="group" aria-label="Walk-Forward 定期定額頻率">
              {(
                [
                  ["monthly", "每月"],
                  ["weekly", "每週"],
                ] as Array<["monthly" | "weekly", string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={wDcaFreq === key ? "on" : ""}
                  aria-pressed={wDcaFreq === key}
                  onClick={() => setWDcaFreq(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        {gridFields.length > 0 ? (
          <div style={{ marginTop: 6 }}>
            {gridFields.map((f) => {
              const s = specs[f.key] ?? GRID_DEFAULT_SPECS[f.key];
              if (!s) return null;
              return (
                <div className="grid-param-row" key={f.key}>
                  <span className="grid-param-name">{f.label}</span>
                  <div className="seg compact" role="group" aria-label={`${f.label}模式`}>
                    <button
                      type="button"
                      className={s.mode === "sweep" ? "on" : ""}
                      aria-pressed={s.mode === "sweep"}
                      onClick={() => setSpec(f.key, { mode: "sweep" })}
                    >
                      掃描
                    </button>
                    <button
                      type="button"
                      className={s.mode === "fixed" ? "on" : ""}
                      aria-pressed={s.mode === "fixed"}
                      onClick={() => setSpec(f.key, { mode: "fixed" })}
                    >
                      固定
                    </button>
                  </div>
                  {s.mode === "fixed" ? (
                    <label className="strat-field">
                      <span>固定值</span>
                      <input
                        type="number"
                        step={f.step ?? "1"}
                        value={s.value}
                        onChange={(e) => setSpec(f.key, { value: e.target.value })}
                        aria-label={`${f.label}固定值`}
                      />
                    </label>
                  ) : (
                    <>
                      <label className="strat-field">
                        <span>最小值</span>
                        <input
                          type="number"
                          step={f.step ?? "1"}
                          value={s.min}
                          onChange={(e) => setSpec(f.key, { min: e.target.value })}
                          aria-label={`${f.label}最小值`}
                        />
                      </label>
                      <label className="strat-field">
                        <span>最大值</span>
                        <input
                          type="number"
                          step={f.step ?? "1"}
                          value={s.max}
                          onChange={(e) => setSpec(f.key, { max: e.target.value })}
                          aria-label={`${f.label}最大值`}
                        />
                      </label>
                      <label className="strat-field">
                        <span>步進</span>
                        <input
                          type="number"
                          step={f.step ?? "1"}
                          value={s.step}
                          onChange={(e) => setSpec(f.key, { step: e.target.value })}
                          aria-label={`${f.label}步進`}
                        />
                      </label>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="sub" style={{ marginTop: 8 }}>
            {STRATEGIES.find((s) => s.key === wStrategy)?.label}
            沒有參數可選，每個窗口直接以此策略跑測試期。
          </p>
        )}
        <div className="strat-grid">
          <div className="strat-field">
            <span>日期範圍</span>
            <div className="seg segwrap" role="group" aria-label="Walk-Forward 日期範圍">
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
                  className={wRange === key ? "on" : ""}
                  aria-pressed={wRange === key}
                  onClick={() => setWRange(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {wRange === "custom" && (
            <>
              <label className="strat-field">
                <span>起始日期</span>
                <input
                  type="date"
                  value={wFrom}
                  onChange={(e) => setWFrom(e.target.value)}
                  aria-label="Walk-Forward 起始日期"
                />
              </label>
              <label className="strat-field">
                <span>結束日期</span>
                <input
                  type="date"
                  value={wTo}
                  onChange={(e) => setWTo(e.target.value)}
                  aria-label="Walk-Forward 結束日期"
                />
              </label>
            </>
          )}
          <button
            type="button"
            className="refresh-btn"
            style={{ padding: "8px 22px", fontSize: 14 }}
            disabled={wfMut.isPending}
            onClick={() => {
              const args = buildWfArgs();
              if (args) wfMut.mutate(args);
            }}
          >
            {wfMut.isPending ? "計算中…" : "執行 Walk-Forward"}
          </button>
        </div>
        <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
          {stratDef?.desc}。每窗口參數組合：
          {Number.isFinite(estCombos)
            ? `${estCombos.toLocaleString("en-US")} 組（上限 1,000 組）`
            : "參數範圍不正確，無法估算"}
          。{isMulti ? "組合標的資料：上市個股近 7 個月、櫃買債券 ETF 近 66 個交易日，窗口數會受實際資料長度限制（訓練期需縮短到資料長度內）。" : rangeNote(wSymbol)}
          {!isMulti &&
            wSymbol !== "t00" &&
            "個股資料範圍較短，窗口數會受實際資料長度限制，結果會標明實際區間。"}
        </p>
        {formError && (
          <p role="alert" style={{ fontSize: 13.5, color: "var(--up)", margin: "8px 0 0" }}>
            {formError}
          </p>
        )}
      </section>

      {resultStale && rawResult && (
        <section className="card" aria-label="Walk-Forward 結果已依範本鎖定隱藏">
          <h3>先前的 Walk-Forward 結果已隱藏</h3>
          <p style={{ fontSize: 14, marginBottom: 0 }}>
            上一筆結果是「{rawResult.strategyLabel}
            」範本跑出來的；目前頁面鎖定的範本是「
            {STRATEGIES.find((s) => s.key === lockedStrategy)?.label ??
              lockedStrategy}
            」，不屬於它的結果已先隱藏。按上方「執行 Walk-Forward」即可產生這個範本的結果。
          </p>
        </section>
      )}

      {wfMut.isPending && !result && (
        <section className="card" aria-label="Walk-Forward 計算中">
          <p style={{ fontSize: 14 }}>
            Walk-Forward 計算中…（逐窗口在訓練期選參數、測試期驗證，全部即時計算）
          </p>
        </section>
      )}

      {result && !result.ok && (
        <section className="card" aria-label="Walk-Forward 無法執行">
          <h3>尚無法完成 Walk-Forward</h3>
          <p style={{ fontSize: 14 }}>{result.message || "資料待更新。"}</p>
        </section>
      )}

      {result?.ok && result.summary && (
        <>
          <section className="card" aria-label="Walk-Forward 樣本外彙總">
            <h3>
              {result.name}
              {result.isIndex || result.symbol === "basket"
                ? ""
                : `（${result.symbol}）`}
              ・{result.strategyLabel}
              ・樣本外彙總
            </h3>
            <p className="sub">
              共 {result.summary.windowCount} 個窗口（上限 {result.windowLimit} 個）・
              每窗口參數組合 {result.combosPerWindow.toLocaleString("en-US")} 組・
              訓練 {result.trainDays} 日／測試 {result.testDays} 日／步進 {result.stepDays} 日・
              耗時 {(result.elapsedMs / 1000).toFixed(1)} 秒
              <br />
              實際區間 {result.runFrom} 至 {result.runTo}・資料範圍 {result.dataFrom} 至{" "}
              {result.dataTo}・{result.historyNote}
            </p>
            <div className="pf-summary">
              <div className="pf-box">
                <div className="lab">樣本外合計報酬</div>
                <div className={`val num ${chgText(result.summary.oosTotalReturnPct)}`}>
                  {fmtPct(result.summary.oosTotalReturnPct)}
                </div>
                <div className="note">各測試期權益串接後的總報酬</div>
              </div>
              <div className="pf-box">
                <div className="lab">平均每窗口報酬</div>
                <div className={`val num ${chgText(result.summary.avgWindowReturnPct)}`}>
                  {fmtPct(result.summary.avgWindowReturnPct)}
                </div>
                <div className="note">各窗口測試期報酬的平均</div>
              </div>
              <div className="pf-box">
                <div className="lab">平均獎勵分數</div>
                <div
                  className={`val num ${chgText(result.summary.avgRewardScore)}`}
                >
                  {result.summary.avgRewardScore != null
                    ? pts(result.summary.avgRewardScore)
                    : "—"}
                </div>
                <div className="note">
                  各窗口測試期獎勵分數的平均（百分點）
                </div>
              </div>
              <div className="pf-box">
                <div className="lab">獲利窗口比例</div>
                <div className="val num">
                  {result.summary.profitableWindowPct.toFixed(1)}%
                </div>
                <div className="note">測試期報酬為正的窗口占比</div>
              </div>
              <div className="pf-box">
                <div className="lab">參數穩定度（最常勝出）</div>
                <div className="val num" style={{ fontSize: 15, whiteSpace: "normal" }}>
                  {result.summary.stableParams
                    .map((p) => `${PARAM_SHORT[p.key] ?? p.label} ${p.value}`)
                    .join("、")}
                </div>
                <div className="note">
                  在 {result.summary.windowCount} 個窗口中勝出 {result.summary.stableCount} 次
                </div>
              </div>
            </div>
          </section>

          <section className="card" aria-label="樣本外權益曲線">
            <h3>樣本外權益曲線</h3>
            <p className="sub">
              每個窗口的測試期以該窗口訓練期選出的參數獨立起跑，權益依序串接
            </p>
            <OosChart dates={result.oosDates} equity={result.oosEquity} />
          </section>

          <section className="card" aria-label="Walk-Forward 窗口結果">
            <h3>窗口結果</h3>
            <p className="sub">
              訓練報酬為樣本內成績（選參數用），測試報酬為樣本外成績；交易次數只計測試期已平倉交易
            </p>
            <table className="hold">
              <thead>
                <tr>
                  <th>窗口</th>
                  <th>訓練期</th>
                  <th>訓練最佳參數</th>
                  <th className="r hide-m">訓練報酬</th>
                  <th>測試期</th>
                  <th className="r">測試報酬</th>
                  <th className="r hide-m">Sharpe</th>
                  <th className="r">測試最大回撤</th>
                  <th className="r hide-m">交易</th>
                  {result.windows.some((w) => w.costs) && (
                    <th className="r hide-m">測試成本（元）</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {result.windows.map((w) => (
                  <tr key={w.index}>
                    <td className="num">{w.index}</td>
                    <td>
                      {w.trainFrom}
                      <span className="div-note">至 {w.trainTo}</span>
                    </td>
                    <td>
                      {w.bestParams
                        .map((p) => `${PARAM_SHORT[p.key] ?? p.label} ${p.value}`)
                        .join("、")}
                    </td>
                    <td className={`r num hide-m ${chgText(w.trainReturnPct)}`}>
                      {fmtPct(w.trainReturnPct)}
                    </td>
                    <td>
                      {w.testFrom}
                      <span className="div-note">至 {w.testTo}</span>
                    </td>
                    <td className={`r num ${chgText(w.testReturnPct)}`}>
                      {fmtPct(w.testReturnPct)}
                    </td>
                    <td className="r num hide-m">{ratio(w.testSharpe)}</td>
                    <td className="r num">{fmtPct(w.testMaxDrawdownPct)}</td>
                    <td className="r num hide-m">{w.testTrades}</td>
                    {result.windows.some((x) => x.costs) && (
                      <td className="r num hide-m">
                        {w.costs ? fmtInt(w.costs.totalCosts) : "—"}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {result.windows.some((w) => w.costs) && (
              <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
                真實模式：測試報酬為已計成本的淨報酬；測試成本＝該窗口測試期的手續費＋證交稅＋滑價成本。
              </p>
            )}
          </section>

          <div className="disclaimer">
            本頁為紙上模擬研究：Walk-Forward 的樣本外成績仍是歷史資料上的驗證，
            不代表未來績效；參數穩定度只描述歷史窗口中勝出組合的集中程度，不構成任何買賣建議。
          </div>
        </>
      )}
    </div>
  );
}
