import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { plan, type Asset } from "../../server/src/shared/rebalance";
import { paidBy } from "../../server/src/shared/receipts";
import { taipeiTodayIso } from "../../server/src/shared/taipei-date";
import { usePortfolio } from "./use-portfolio";
import { api } from "./api";
import { qk } from "./query-keys";

export function Rebalance({ rows }: { rows: Asset[] }) {
  const portfolio = usePortfolio();
  const income = useQuery({
    queryKey: qk.dividendRecords(),
    queryFn: () => api.getDividendRecords({}),
  });
  const [budget, setBudget] = useState("0"),
    [only, setOnly] = useState(false);
  // 目標配置存 DB（get/setIncomePrefs，與 Space 同介面）；
  // localStorage 舊值只作首次遷移來源與載入前顯示快取，DB 優先。
  const [target, setTarget] = useState<Record<string, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem("allocation.v1") || "{}") ?? {};
    } catch {
      return {};
    }
  });
  const queryClient = useQueryClient();
  const prefsQ = useQuery({
    queryKey: qk.incomePrefs(),
    queryFn: () => api.getIncomePrefs({}),
  });
  const saveMut = useMutation({
    mutationFn: async (next: Record<string, number>) =>
      await api.setIncomePrefs({ targets: next }),
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: qk.incomePrefs() }),
  });
  const targetTouched = useRef(false);
  const targetSynced = useRef(false);
  useEffect(() => {
    if (!prefsQ.data || targetSynced.current) return;
    targetSynced.current = true;
    if (targetTouched.current) return;
    if (Object.keys(prefsQ.data.targets).length > 0) {
      setTarget(prefsQ.data.targets);
    } else if (Object.keys(target).length > 0) {
      saveMut.mutate(target);
    }
    // 只在偏好首次載入時同步/遷移，不覆蓋使用者輸入。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefsQ.data]);
  const available =
    portfolio.data && income.data
      ? income.data.records
          .filter((r) => paidBy(r, taipeiTodayIso()))
          .reduce((s, r) => s + r.netAmount, 0) -
        portfolio.data.trades.reduce((s, t) => s + t.dividendCents / 100, 0)
      : null;
  const result = plan(rows, target, only ? (available ?? NaN) : Number(budget));
  return (
    <section className="card">
      <h3>目標配置試算</h3>
      <p className="sub">
        只用新增資金按低於目標的差額比例買入，取整股，不賣出、不計費用。試算不會寫入交易。
      </p>
      <label>
        新增金額{" "}
        <input
          type="number"
          min="0"
          disabled={only}
          value={budget}
          onChange={(e) => setBudget(e.target.value)}
        />
      </label>
      <label>
        　
        <input
          type="checkbox"
          checked={only}
          onChange={(e) => setOnly(e.target.checked)}
        />
        只用可用股息（{available?.toFixed(2) ?? "—"} 元）
      </label>
      <div style={{ overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>代號</th>
              <th>目標 %</th>
              <th>現況 %</th>
              <th>試買股數</th>
              <th>金額</th>
              <th>調整後 %</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const o = result?.orders[i];
              return (
                <tr key={r.code}>
                  <td>{r.code}</td>
                  <td>
                    <input
                      aria-label={r.code + "目標百分比"}
                      style={{ width: 86 }}
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      value={target[r.code] ?? ""}
                      onChange={(e) => {
                        const next = {
                          ...target,
                          [r.code]: Number(e.target.value),
                        };
                        if (!e.target.value) delete next[r.code];
                        targetTouched.current = true;
                        setTarget(next);
                        saveMut.mutate(next);
                        try {
                          localStorage.setItem(
                            "allocation.v1",
                            JSON.stringify(next),
                          );
                        } catch {}
                      }}
                    />
                  </td>
                  <td>
                    {(
                      (r.mv * 100) /
                      rows.reduce((a, x) => a + x.mv, 0)
                    ).toFixed(2)}
                  </td>
                  <td>{o?.qty ?? "—"}</td>
                  <td>{o?.amount.toFixed(2) ?? "—"}</td>
                  <td>{o?.after.toFixed(2) ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p role="status">
        {result
          ? "預計投入 " +
            result.spent.toFixed(2) +
            " 元，保留現金 " +
            result.cash.toFixed(2) +
            " 元"
          : "請填妥每檔目標，合計須為 100%，資金須為非負數。"}
      </p>
      {saveMut.isError && <p role="alert">目標配置儲存失敗，請重試</p>}
    </section>
  );
}
