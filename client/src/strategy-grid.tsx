import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { api } from "./api";
import { WATCHLIST } from "./data";
import { fmtInt, fmtPct } from "./shared";
import {
type StrategyKey,
type RangeKey,
STRATEGIES,
SIGNAL_STRATEGY_KEYS,
MULTI_STRATEGY_KEYS,
paramFieldsFor,
type WeightRow,
DEFAULT_WEIGHTS,
StrategySelect,
WeightsEditor,
isoOf,
yearsAgoIso,
ratio,
rate,
chgText,
RulesToggles,
RealModeControls,
type SettlementRule,
type RewardWeightsState,
DEFAULT_REWARD_WEIGHTS,
rewardArgsOf,
RewardWeightsControls,
type AppliedParams,
type GridRow,
type SortKey,
SORT_OPTIONS,
PARAM_SHORT,
type SpecState,
GRID_DEFAULT_SPECS,
ALL_SYMBOLS,
FIELDS,
type GridArgs,
type GridResult,
} from "./strategy-shared";

function fmtMetric(v: number | null, sortBy: SortKey): string {
  if (v == null) return "—";
  if (sortBy === "totalReturn" || sortBy === "maxDrawdown") return fmtPct(v);
  return v.toFixed(2);
}

function metricOfRow(row: GridRow, sortBy: SortKey): number | null {
  if (sortBy === "reward") return row.rewardScore;
  const s = row.stats;
  return sortBy === "totalReturn"
    ? s.totalReturnPct
    : sortBy === "sharpe"
      ? s.sharpe
      : sortBy === "profitFactor"
        ? s.profitFactor
        : s.maxDrawdownPct;
}

function Heatmap({
  hm,
  sortBy,
}: {
  hm: NonNullable<GridResult["heatmap"]>;
  sortBy: SortKey;
}) {
  const flat = hm.cells.flat().filter((v): v is number => v != null);
  const lo = flat.length > 0 ? Math.min(...flat) : 0;
  const hi = flat.length > 0 ? Math.max(...flat) : 1;
  // Best cell = highest metric value (drawdown is stored negative,
  // so the highest value is also the smallest drawdown).
  let bestY = -1;
  let bestX = -1;
  hm.cells.forEach((rowVals, yi) =>
    rowVals.forEach((v, xi) => {
      if (v != null && v === hi) {
        bestY = yi;
        bestX = xi;
      }
    }),
  );
  const yOrder = hm.yValues.map((_, i) => i).reverse();
  return (
    <div className="heatmap-wrap">
      <table className="heatmap" aria-label={`參數熱力圖：縱軸${hm.yLabel}、橫軸${hm.xLabel}`}>
        <thead>
          <tr>
            <th>
              {PARAM_SHORT[hm.yKey] ?? hm.yLabel}＼{PARAM_SHORT[hm.xKey] ?? hm.xLabel}
            </th>
            {hm.xValues.map((xv) => (
              <th key={xv}>{xv}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {yOrder.map((yi) => (
            <tr key={yi}>
              <th>{hm.yValues[yi]}</th>
              {hm.xValues.map((_, xi) => {
                const v = hm.cells[yi]?.[xi] ?? null;
                const t = v == null || hi <= lo ? 0 : (v - lo) / (hi - lo);
                const isBest = yi === bestY && xi === bestX;
                return (
                  <td
                    key={xi}
                    className={isBest ? "best" : ""}
                    style={{
                      background:
                        v == null
                          ? "#f2f5f8"
                          : `rgba(21, 101, 192, ${(0.07 + t * 0.78).toFixed(3)})`,
                      color: v != null && t > 0.55 ? "#fff" : undefined,
                    }}
                    title={
                      v == null
                        ? "無資料"
                        : `${hm.yLabel} ${hm.yValues[yi]}・${hm.xLabel} ${hm.xValues[xi]}：${fmtMetric(v, sortBy)}`
                    }
                  >
                    {v == null ? "—" : fmtMetric(v, sortBy)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="sub" style={{ marginTop: 6, marginBottom: 0 }}>
        顏色越深，{SORT_OPTIONS.find((o) => o.key === sortBy)?.label}越佳；金框為最佳格（
        {PARAM_SHORT[hm.yKey] ?? hm.yLabel} {hm.yValues[bestY] ?? "—"}・
        {PARAM_SHORT[hm.xKey] ?? hm.xLabel} {hm.xValues[bestX] ?? "—"}）。
      </p>
    </div>
  );
}

export function GridSearch({
  onApply,
  lockedStrategy = null,
}: {
  onApply: (a: Omit<AppliedParams, "nonce">) => void;
  lockedStrategy?: StrategyKey | null;
}) {
  const [gSymbols, setGSymbols] = useState<string[]>(["t00"]);
  const [gStrategy, setGStrategy] = useState<StrategyKey>("ma_cross");
  // Page-level 範本 filter locks this tool to the selected template.
  useEffect(() => {
    if (lockedStrategy) setGStrategy(lockedStrategy);
  }, [lockedStrategy]);
  const [specs, setSpecs] = useState<Record<string, SpecState>>(GRID_DEFAULT_SPECS);
  const [gSortBy, setGSortBy] = useState<SortKey>("totalReturn");
  const [gRange, setGRange] = useState<RangeKey>("1y");
  const [gFrom, setGFrom] = useState(yearsAgoIso(1));
  const [gTo, setGTo] = useState(isoOf(new Date()));
  const [gCash, setGCash] = useState("1000000");
  const [gFee, setGFee] = useState("0");
  const [gStopEnabled, setGStopEnabled] = useState(false);
  const [gAllowOddLot, setGAllowOddLot] = useState(false);
  const [gUseAdjusted, setGUseAdjusted] = useState(true);
  const [gRealMode, setGRealMode] = useState(false);
  const [gFeeDisc, setGFeeDisc] = useState("0.6");
  const [gSlipBps, setGSlipBps] = useState("5");
  const [gVolPct, setGVolPct] = useState("2.5");
  const [gSettlementRule, setGSettlementRule] =
    useState<SettlementRule>("loose");
  const [gDcaFreq, setGDcaFreq] = useState<"monthly" | "weekly">("monthly");
  const [gWeights, setGWeights] = useState<WeightRow[]>(DEFAULT_WEIGHTS);
  const [gRebFreq, setGRebFreq] = useState<"monthly" | "quarterly">("monthly");
  const [gRewardW, setGRewardW] = useState<RewardWeightsState>(
    DEFAULT_REWARD_WEIGHTS,
  );
  const [formError, setFormError] = useState("");

  const gridMut = useMutation({
    mutationFn: async (args: GridArgs) => await api.runGridSearch(args),
  });

  const isMulti = MULTI_STRATEGY_KEYS.has(gStrategy);
  const gridFields = paramFieldsFor(gStrategy, gStopEnabled);

  const toggleSymbol = (code: string) =>
    setGSymbols((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );

  const estCombos = useMemo(() => {
    let n = isMulti ? 1 : gSymbols.length;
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
  }, [gSymbols, gStrategy, specs, isMulti, gStopEnabled]);

  const buildGridArgs = (): GridArgs | null => {
    if (gSymbols.length === 0) {
      setFormError("請至少勾選一個標的。");
      return null;
    }
    if (isMulti && gSymbols.length < 2) {
      setFormError("組合策略至少需要勾選 2 檔成分標的。");
      return null;
    }
    if (isMulti && gSymbols.includes("t00")) {
      setFormError("組合策略的成分不可包含加權指數。");
      return null;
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
        `本次組合共 ${estCombos.toLocaleString("en-US")} 組，超過單次上限 1,000 組，請縮小參數範圍、加大步進或減少標的。`,
      );
      return null;
    }
    const today = isoOf(new Date());
    const from =
      gRange === "custom"
        ? gFrom
        : gRange === "all"
          ? "1999-01-05"
          : gRange === "3y"
            ? yearsAgoIso(3)
            : gRange === "5y"
              ? yearsAgoIso(5)
              : yearsAgoIso(1);
    const to = gRange === "custom" ? gTo : today;
    const cash = Number(gCash);
    const fee = Number(gFee);
    setFormError("");
    return {
      symbols: gSymbols,
      strategy: gStrategy,
      params: params as GridArgs["params"],
      stopEnabled: gStopEnabled,
      dcaFreq: gDcaFreq,
      weights: gWeights.map((w) => ({
        symbol: w.symbol,
        weightPct: Number(w.pct) || 0,
      })),
      rebalanceFreq: gRebFreq,
      allowOddLot: gAllowOddLot,
      useAdjusted: gUseAdjusted,
      realMode: gRealMode,
      feeDiscount: (() => {
        const v = Number(gFeeDisc);
        return Number.isFinite(v) && v >= 0 && v <= 1 ? v : undefined;
      })(),
      slippageBps: (() => {
        const v = Number(gSlipBps);
        return Number.isFinite(v) && v >= 0 ? v : undefined;
      })(),
      volumeLimitPct: (() => {
        const v = Number(gVolPct);
        return Number.isFinite(v) && v > 0 ? v : undefined;
      })(),
      settlementRule: gSettlementRule,
      ...rewardArgsOf(gRewardW),
      sortBy: gSortBy,
      from,
      to,
      initCash: Number.isFinite(cash) && cash > 0 ? cash : undefined,
      feePct: Number.isFinite(fee) && fee >= 0 ? fee : undefined,
    };
  };

  const rawResult = gridMut.data;
  // Page-level 範本 lock: a result computed for another template
  // before the lock changed is hidden rather than shown under the
  // locked template — this also keeps 「套用最佳參數」 from applying
  // the old template's parameters under the locked template's key.
  const resultStale =
    lockedStrategy != null &&
    rawResult != null &&
    rawResult.strategy !== lockedStrategy;
  const result = resultStale ? undefined : rawResult;
  const best = result?.ok ? result.rows[0] : undefined;
  const stratDef = STRATEGIES.find((s) => s.key === gStrategy);

  const setSpec = (key: string, patch: Partial<SpecState>) =>
    setSpecs((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? GRID_DEFAULT_SPECS[key]), ...patch } as SpecState,
    }));

  return (
    <div>
      <section className="card" aria-label="網格搜尋設定">
        <h2>參數網格搜尋</h2>
        <p className="sub">
          同一個策略一次跑「標的 × 參數組合」的交叉乘積（多標的廣播），全部組合用同一套核心引擎即時計算，
          依所選指標排名。單次上限 1,000 組；單一標的且恰好掃描兩個參數時，結果另外附熱力圖。
        </p>
        <div className="strat-field" style={{ marginBottom: 10 }}>
          <span>
            {isMulti
              ? `組合成分（已選 ${gSymbols.length} 檔，整組只跑一次，不逐檔廣播）`
              : `標的（已選 ${gSymbols.length} 個）`}
          </span>
          {!isMulti && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
            <button
              type="button"
              className="date-chip"
              onClick={() => setGSymbols(["t00"])}
            >
              僅加權指數
            </button>
            <button
              type="button"
              className="date-chip"
              onClick={() => setGSymbols(ALL_SYMBOLS.map((s) => s.code))}
            >
              全部 32 檔＋加權指數
            </button>
            <button
              type="button"
              className="date-chip"
              onClick={() => setGSymbols(WATCHLIST.map((s) => s.code))}
            >
              僅 32 檔觀察名單
            </button>
            <button
              type="button"
              className="date-chip"
              onClick={() => setGSymbols([])}
            >
              清除
            </button>
          </div>
          )}
          <div className="focus-grid" role="group" aria-label="標的多選">
            {(isMulti ? ALL_SYMBOLS.filter((s) => s.code !== "t00") : ALL_SYMBOLS).map((s) => {
              const on = gSymbols.includes(s.code);
              return (
                <button
                  key={s.code}
                  type="button"
                  className={`focus-chip${on ? " on" : ""}`}
                  aria-pressed={on}
                  onClick={() => toggleSymbol(s.code)}
                >
                  <div className="fc-name">{s.name}</div>
                  <div className="fc-code">{s.code === "t00" ? "TAIEX" : s.code}</div>
                </button>
              );
            })}
          </div>
        </div>
        <div className="strat-grid">
          <label className="strat-field">
            <span>策略</span>
            <StrategySelect
              value={gStrategy}
              onChange={setGStrategy}
              label="網格搜尋策略"
              disabled={lockedStrategy != null}
            />
          </label>
          <label className="strat-field">
            <span>排序指標</span>
            <select
              className="strat-select"
              value={gSortBy}
              onChange={(e) => setGSortBy(e.target.value as SortKey)}
              aria-label="排序指標"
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
              {...FIELDS.runGridSearch.initCash}
              className="wide"
              type="number"
              value={gCash}
              onChange={(e) => setGCash(e.target.value)}
              aria-label="網格搜尋起始資金"
            />
          </label>
          <label className="strat-field">
            <span>手續費率（%）</span>
            <input
              {...FIELDS.runGridSearch.feePct}
              type="number"
              value={gFee}
              onChange={(e) => setGFee(e.target.value)}
              aria-label="網格搜尋手續費率（%）"
            />
          </label>
        </div>
        {SIGNAL_STRATEGY_KEYS.has(gStrategy) && (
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
              checked={gStopEnabled}
              onChange={(e) => setGStopEnabled(e.target.checked)}
              aria-label="網格搜尋啟用停損停利"
              style={{ width: 18, height: 18 }}
            />
            加掛停損停利（啟用後，停損／停利幅度也會列入可掃描參數）
          </label>
        )}
        <RulesToggles
          allowOddLot={gAllowOddLot}
          onOddLot={setGAllowOddLot}
          useAdjusted={gUseAdjusted}
          onAdjusted={setGUseAdjusted}
          prefix="網格搜尋"
        />
        <RealModeControls
          realMode={gRealMode}
          onRealMode={setGRealMode}
          feeDiscount={gFeeDisc}
          onFeeDiscount={setGFeeDisc}
          slippageBps={gSlipBps}
          onSlippageBps={setGSlipBps}
          volumeLimitPct={gVolPct}
          onVolumeLimitPct={setGVolPct}
          settlementRule={gSettlementRule}
          onSettlementRule={setGSettlementRule}
          prefix="網格搜尋"
          fields={FIELDS.runGridSearch as unknown as Record<string, object>}
        />
        <RewardWeightsControls
          value={gRewardW}
          onChange={setGRewardW}
          prefix="網格搜尋"
          fields={FIELDS.runGridSearch as unknown as Record<string, object>}
        />
        {gStrategy === "dca" && (
          <div className="strat-field" style={{ marginBottom: 6 }}>
            <span>買進頻率</span>
            <div className="seg compact" role="group" aria-label="網格搜尋定期定額頻率">
              {(
                [
                  ["monthly", "每月"],
                  ["weekly", "每週"],
                ] as Array<["monthly" | "weekly", string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={gDcaFreq === key ? "on" : ""}
                  aria-pressed={gDcaFreq === key}
                  onClick={() => setGDcaFreq(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
        {gStrategy === "rebalance" && (
          <div style={{ marginBottom: 6 }}>
            <div className="strat-field" style={{ marginBottom: 6 }}>
              <span>目標權重（成分需與上方勾選一致）</span>
            </div>
            <WeightsEditor
              weights={gWeights}
              onChange={setGWeights}
              labelPrefix="網格再平衡"
            />
            <div className="strat-field" style={{ marginTop: 6 }}>
              <span>再平衡頻率</span>
              <div className="seg compact" role="group" aria-label="網格再平衡頻率">
                {(
                  [
                    ["monthly", "每月"],
                    ["quarterly", "每季"],
                  ] as Array<["monthly" | "quarterly", string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={gRebFreq === key ? "on" : ""}
                    aria-pressed={gRebFreq === key}
                    onClick={() => setGRebFreq(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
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
            {STRATEGIES.find((s) => s.key === gStrategy)?.label}
            沒有參數可掃，每個標的只跑一組（買進持有同時也是其他策略的對照基準）。
          </p>
        )}
        <div className="strat-grid">
          <div className="strat-field">
            <span>日期範圍</span>
            <div className="seg segwrap" role="group" aria-label="網格搜尋日期範圍">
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
                  className={gRange === key ? "on" : ""}
                  aria-pressed={gRange === key}
                  onClick={() => setGRange(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {gRange === "custom" && (
            <>
              <label className="strat-field">
                <span>起始日期</span>
                <input
                  type="date"
                  value={gFrom}
                  onChange={(e) => setGFrom(e.target.value)}
                  aria-label="網格搜尋起始日期"
                />
              </label>
              <label className="strat-field">
                <span>結束日期</span>
                <input
                  type="date"
                  value={gTo}
                  onChange={(e) => setGTo(e.target.value)}
                  aria-label="網格搜尋結束日期"
                />
              </label>
            </>
          )}
          <button
            type="button"
            className="refresh-btn"
            style={{ padding: "8px 22px", fontSize: 14 }}
            disabled={gridMut.isPending}
            onClick={() => {
              const args = buildGridArgs();
              if (args) gridMut.mutate(args);
            }}
          >
            {gridMut.isPending ? "計算中…" : "執行網格搜尋"}
          </button>
        </div>
        <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
          {stratDef?.desc}。預計組合數：
          {Number.isFinite(estCombos)
            ? `${estCombos.toLocaleString("en-US")} 組（上限 1,000 組）`
            : "參數範圍不正確，無法估算"}
          {gSymbols.length > 1 &&
            "。多檔標的會逐檔載入歷史資料，上市個股約 7 個月、櫃買約 66 個交易日，超出範圍自動收斂到實際資料範圍。"}
          {gRange === "all" &&
            gSymbols.includes("t00") &&
            "完整歷史首次執行需逐月抓取指數月資料，可能需要一至兩分鐘。"}
        </p>
        {formError && (
          <p role="alert" style={{ fontSize: 13.5, color: "var(--up)", margin: "8px 0 0" }}>
            {formError}
          </p>
        )}
      </section>

      {resultStale && rawResult && (
        <section className="card" aria-label="網格搜尋結果已依範本鎖定隱藏">
          <h3>先前的網格搜尋結果已隱藏</h3>
          <p style={{ fontSize: 14, marginBottom: 0 }}>
            上一筆結果是「{rawResult.strategyLabel}
            」範本跑出來的；目前頁面鎖定的範本是「
            {STRATEGIES.find((s) => s.key === lockedStrategy)?.label ??
              lockedStrategy}
            」，不屬於它的結果已先隱藏。按上方「執行網格搜尋」即可產生這個範本的結果。
          </p>
        </section>
      )}

      {gridMut.isPending && !result && (
        <section className="card" aria-label="網格搜尋計算中">
          <p style={{ fontSize: 14 }}>
            網格搜尋計算中…（逐檔載入歷史資料，全部組合整欄計算指標、訊號與績效）
          </p>
        </section>
      )}

      {result && !result.ok && (
        <section className="card" aria-label="網格搜尋無法執行">
          <h3>尚無法完成網格搜尋</h3>
          <p style={{ fontSize: 14 }}>{result.message || "資料待更新。"}</p>
          {result.skipped.length > 0 && (
            <ul className="plain">
              {result.skipped.map((s) => (
                <li key={s.symbol}>
                  {s.name}（{s.symbol}）：{s.message}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {result?.ok && (
        <>
          <section className="card" aria-label="網格搜尋摘要">
            <h3>
              {result.strategyLabel}・依{result.sortLabel}排名
            </h3>
            <p className="sub">
              實際跑了 {result.combosRun.toLocaleString("en-US")} 組（請求{" "}
              {result.totalCombos.toLocaleString("en-US")} 組，上限{" "}
              {result.limit.toLocaleString("en-US")} 組）・耗時{" "}
              {(result.elapsedMs / 1000).toFixed(1)} 秒
              {result.rows[0] &&
                `・實際區間 ${result.rows[0].runFrom} 至 ${result.rows[0].runTo}`}
            </p>
            {best && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                <p style={{ fontSize: 14, margin: 0 }}>
                  最佳組合：{best.name}
                  {best.isIndex || best.symbol === "basket"
                    ? ""
                    : `（${best.symbol}）`}
                  ・
                  {best.params
                    .map((p) => `${PARAM_SHORT[p.key] ?? p.label} ${p.value}`)
                    .join("、")}
                  ・{result.sortLabel} {fmtMetric(metricOfRow(best, gSortBy), gSortBy)}
                </p>
                <button
                  type="button"
                  className="refresh-btn"
                  onClick={() =>
                    onApply({
                      symbol: isMulti ? "t00" : best.symbol,
                      strategy: gStrategy,
                      params: Object.fromEntries(
                        best.params.map((p) => [p.key, String(p.value)]),
                      ),
                      stopEnabled: gStopEnabled,
                      allowOddLot: gAllowOddLot,
                      useAdjusted: gUseAdjusted,
                      realMode: gRealMode,
                      feeDiscount: gFeeDisc,
                      slippageBps: gSlipBps,
                      volumeLimitPct: gVolPct,
                      settlementRule: gSettlementRule,
                      reward: gRewardW,
                      dcaFreq: gDcaFreq,
                      basket: isMulti ? gSymbols : undefined,
                      weights:
                        gStrategy === "rebalance" ? gWeights : undefined,
                      rebalanceFreq: gRebFreq,
                    })
                  }
                >
                  套用最佳參數到單一回測
                </button>
              </div>
            )}
            {result.skipped.length > 0 && (
              <ul className="plain" style={{ marginTop: 8 }}>
                {result.skipped.map((s) => (
                  <li key={s.symbol}>
                    {s.name}（{s.symbol}）：{s.message}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {result.heatmap && (
            <section className="card" aria-label="參數熱力圖">
              <h3>參數熱力圖（{result.sortLabel}）</h3>
              <p className="sub">
                縱軸：{result.heatmap.yLabel}・橫軸：{result.heatmap.xLabel}
              </p>
              <Heatmap hm={result.heatmap} sortBy={gSortBy} />
            </section>
          )}

          <section className="card" aria-label="網格搜尋排名">
            <h3>排名表（前 20 名）</h3>
            <p className="sub">
              共 {result.combosRun.toLocaleString("en-US")} 組，依{result.sortLabel}由佳至劣排序；
              勝率與交易次數只計已平倉交易
            </p>
            <table className="hold">
              <thead>
                <tr>
                  <th>名次</th>
                  <th>參數組合</th>
                  <th>標的</th>
                  <th className="r">總報酬率</th>
                  <th className="r">Sharpe</th>
                  <th className="r hide-m">勝率</th>
                  <th className="r">最大回撤</th>
                  <th className="r">獎勵分數</th>
                  <th className="r">交易次數</th>
                  {result.rows.some((r) => r.costs) && (
                    <th className="r hide-m">總成本（元）</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {result.rows.slice(0, 20).map((row, i) => (
                  <tr key={`${row.symbol}-${i}`} className={i === 0 ? "hl" : ""}>
                    <td className="num">{i + 1}</td>
                    <td>
                      {row.params.length > 0
                        ? row.params
                            .map((p) => `${PARAM_SHORT[p.key] ?? p.label} ${p.value}`)
                            .join("、")
                        : "—（無參數）"}
                    </td>
                    <td>
                      {row.name}
                      {row.isIndex || row.symbol === "basket"
                        ? ""
                        : `（${row.symbol}）`}
                    </td>
                    <td className={`r num ${chgText(row.stats.totalReturnPct)}`}>
                      {fmtPct(row.stats.totalReturnPct)}
                    </td>
                    <td className="r num">{ratio(row.stats.sharpe)}</td>
                    <td className="r num hide-m">{rate(row.stats.winRatePct)}</td>
                    <td className="r num">{fmtPct(row.stats.maxDrawdownPct)}</td>
                    <td className={`r num ${chgText(row.rewardScore)}`}>
                      {row.rewardScore != null
                        ? row.rewardScore.toFixed(2)
                        : "—"}
                    </td>
                    <td className="r num">{row.stats.totalTrades}</td>
                    {result.rows.some((r) => r.costs) && (
                      <td className="r num hide-m">
                        {row.costs ? fmtInt(row.costs.totalCosts) : "—"}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {result.rows.some((r) => r.costs) && (
              <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
                真實模式：總報酬率為已計成本的淨報酬；總成本＝手續費＋證交稅＋滑價成本，明細在單一回測的成本彙總。
              </p>
            )}
          </section>

          <div className="disclaimer">
            本頁為紙上模擬研究：參數網格搜尋是在歷史資料上挑選表現最好的參數組合，
            歷史最佳參數不代表未來績效，也可能只是對歷史的過度擬合；不構成任何買賣建議。
          </div>
        </>
      )}
    </div>
  );
}
