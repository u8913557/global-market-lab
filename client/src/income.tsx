import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { paidBy } from "../../server/src/shared/receipts";
import { performance as measure } from "../../server/src/shared/performance";
import { taipeiTodayIso } from "../../server/src/shared/taipei-date";
import { api } from "./api";
import { qk } from "./query-keys";
import { usePortfolio } from "./use-portfolio";

const money = (n: number) =>
  n.toLocaleString("zh-TW", { maximumFractionDigits: 2 });
const percent = (n: number | null) =>
  n == null ? "—" : (100 * n).toFixed(2) + "%";
export function Income({
  value,
  cost,
  points,
  benchmark,
}: {
  value: number | null;
  cost: number;
  points: { date: string; total: number }[];
  benchmark: Map<string, number>;
}) {
  const q = usePortfolio();
  const receipts = useQuery({
    queryKey: qk.dividendRecords(),
    queryFn: () => api.getDividendRecords({}),
  });
  // 年度目標存 DB（get/setIncomePrefs，與 Space 同介面）；
  // localStorage 舊值只作首次遷移來源與載入前顯示快取，DB 優先。
  const [goal, setGoal] = useState(() => {
    try {
      return localStorage.getItem("annual.target") || "";
    } catch {
      return "";
    }
  });
  const queryClient = useQueryClient();
  const prefsQ = useQuery({
    queryKey: qk.incomePrefs(),
    queryFn: () => api.getIncomePrefs({}),
  });
  const goalMut = useMutation({
    mutationFn: async (annualGoal: number) =>
      await api.setIncomePrefs({ annualGoal }),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: qk.incomePrefs() }),
  });
  const goalTouched = useRef(false);
  const goalSynced = useRef(false);
  useEffect(() => {
    if (!prefsQ.data || goalSynced.current) return;
    goalSynced.current = true;
    if (goalTouched.current) return;
    if (prefsQ.data.annualGoal > 0) {
      setGoal(String(prefsQ.data.annualGoal));
    } else if (Number(goal) > 0) {
      goalMut.mutate(Number(goal));
    }
    // 只在偏好首次載入時同步/遷移，不覆蓋使用者輸入。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefsQ.data]);
  if (q.isError || receipts.isError) return <p>無法讀取績效資料</p>;
  if (!receipts.data || !q.data) return <p>正在載入現金流…</p>;
  const today = taipeiTodayIso(),
    year = Number(today.slice(0, 4)),
    month = Number(today.slice(5, 7));
  const paid = receipts.data.records.filter((r) => paidBy(r, today));
  const total = (prefix: string) =>
    paid.reduce(
      (s, r) => s + (r.payDate.startsWith(prefix) ? r.netAmount : 0),
      0,
    );
  const earned = total(""),
    annual = total(String(year));
  const { trades, bases } = q.data;
  const funded = trades.filter((t) => t.dividendCents > 0);
  const used = funded.reduce((s, t) => s + t.dividendCents / 100, 0);
  const realized = trades.reduce((s, t) => s + (t.realizedPnl ?? 0), 0);
  const cash = trades.map((t) => ({
    date: t.date,
    amount: (t.side === "buy" ? -t.amount : t.amount) - t.feeCents / 100,
  }));
  const principal =
    bases.reduce((s, b) => s + b.shares * b.averageCost, 0) -
    cash.reduce((s, t) => s + t.amount, 0) -
    used;
  const since = new Date(Date.UTC(year, month - 12, 1))
    .toISOString()
    .slice(0, 10);
  const trailing = paid.reduce(
    (s, r) => s + (r.payDate >= since ? r.netAmount : 0),
    0,
  );
  const first = points[0],
    last = points.at(-1);
  const start = first && benchmark.get(first.date),
    end = last && benchmark.get(last.date);
  const complete =
    !bases.length &&
    trades.every((t) => t.realizedPnl != null || t.side === "buy");
  const perf = complete
    ? measure(points, [
        ...cash,
        ...paid.map((r) => ({ date: r.payDate, amount: r.netAmount })),
      ])
    : null;
  return (
    <section className="card">
      <h2>股息與再投入</h2>
      <p>
        累計實收 {money(earned)} 元　已投入 {money(used)} 元（
        {percent(earned ? used / earned : null)}）　可用 {money(earned - used)}{" "}
        元
      </p>
      <p>
        近 12 個月（含本月） {money(trailing)} 元　今年 {money(annual)} 元
      </p>
      <label>
        年度目標（元）{" "}
        <input
          type="number"
          min="0"
          value={goal}
          aria-label="年度股息目標"
          onChange={(e) => {
            goalTouched.current = true;
            setGoal(e.target.value);
            try {
              localStorage.setItem("annual.target", e.target.value);
            } catch {}
          }}
          onBlur={() => {
            const v = Number(goal) || 0;
            if (v !== (prefsQ.data?.annualGoal ?? 0)) goalMut.mutate(v);
          }}
        />
      </label>
      {goalMut.isError && <span role="alert">　目標儲存失敗，請重試</span>}
      {Number(goal) > 0 && (
        <>
          {" "}
          <progress max={Number(goal)} value={annual} />{" "}
          {percent(annual / Number(goal))}　還差{" "}
          {money(Math.max(0, Number(goal) - annual))} 元
        </>
      )}
      <details>
        <summary>每月實收與去年同期</summary>
        {Array.from({ length: month }, (_, i) => {
          const suffix = "-" + String(i + 1).padStart(2, "0");
          const current = total(year + suffix),
            prior = total(year - 1 + suffix);
          return (
            <p key={i}>
              {i + 1} 月　{money(current)} 元　去年 {money(prior)} 元　
              {percent(prior ? current / prior - 1 : null)}
            </p>
          );
        })}
      </details>
      <details>
        <summary>再投入紀錄（{funded.length} 筆）</summary>
        {funded.map((t) => (
          <p key={t.id}>
            {t.date}　{t.account}　{t.symbol}　買進 {t.shares} 股　股息出資{" "}
            {money(t.dividendCents / 100)} 元　自有{" "}
            {money(t.amount + (t.feeCents - t.dividendCents) / 100)} 元
          </p>
        ))}
      </details>
      <h3>含息績效</h3>
      <p>
        目前成本 {money(cost)} 元　交易已實現 {money(realized)} 元　未實現{" "}
        {value == null ? "—" : money(value - cost)} 元
      </p>
      {complete ? (
        <p>
          自有淨投入（買入減賣出及股息再投入） {money(principal)} 元　含息總損益{" "}
          {value == null ? "—" : money(value - cost + realized + earned)} 元
        </p>
      ) : (
        <p>
          含同步結存或不完整交易，無法推回實際投入日及歷史本金，暫不列全期報酬。
        </p>
      )}
      {perf ? (
        <>
          <p>
            {first?.date} 至 {last?.date}　區間含息損益 {money(perf.profit)} 元
          </p>
          <p>
            年化 XIRR {percent(perf.xirr)}　時間加權報酬 {percent(perf.twr)}
            　最大回撤 {percent(perf.drawdown)}　0050 同期價格報酬（未含息）{" "}
            {percent(start && end ? end / start - 1 : null)}
          </p>
          <p className="sub">
            按完整報價日估算，交易與配息視為日末現金流。區間從首筆可估值收盤開始。
          </p>
        </>
      ) : (
        <p>缺少可核對的完整區間，暫不列 XIRR、時間加權報酬及基準比較。</p>
      )}
    </section>
  );
}
