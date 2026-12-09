// 模擬交易 page — two zones (2026-12-01 three-layer restructure,
// opening design revised the same day at the user's direction).
//
// Zone 1 策略比較： seven paper accounts. The original four
// (gp_model / DMAC / DCA / buy-and-hold) opened 2026-12-02 with
// NT$1,000,000 cash and zero shares; the two method accounts
// (weekly = 方法六・週期望值， hht = 方法七・HHT, added 2026-12-08)
// opened with the same NT$1,000,000 cash on the day they were
// seeded and trade only 0050, because both methods predict the
// TAIEX itself. A strategy-library template account (bbands =
// 布林帶均值回歸， added the same day) opened the same way and
// also trades only 0050, as the TAIEX proxy. All seven share the
// same three daily checkpoints (09:05 / 12:10 / 13:20) and the
// same real-mode costs as the backtest engine — only the strategy
// differs, so the comparison reflects the strategies themselves.
// The comparison table ranks all seven by return since each
// account's own opening.
//
// Zone 2 實盤對照： the mantra account （口訣策略）, opened
// Uses a sample portfolio and simulated cash.
// so it is displayed separately and never ranked with the four.
//
// Backtest results never land here; these accounts never feed the
// backtest or the prediction tallies on 成績.
//
// Layout (2026-12-02, user suggestion): all accounts are
// expanded by default — each with its equity curve, holdings and
// trades — and a dropdown at the top of the page filters the detail
// sections down to a single account. The comparison summary table
// is unchanged and always shown.
import { Fragment, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
HoldingsTable,
chgCls,
fmtInt,
fmtPct,
fmtPrice,
fmtSigned,
} from "./shared";
import { MantraLedgerDetail } from "./pages-scores";

type Ledger = ApiResponse<typeof api, "getLedger">;
type SimData = ApiResponse<typeof api, "getSimAccounts">;
type SimAccount = SimData["accounts"][number];

function EquityCurve({ account }: { account: SimAccount }) {
  const curve = account.curve;
  if (curve.length < 2) {
    return (
      <p className="sub" style={{ margin: 0 }}>
        總值曲線自開局日起逐日累積（目前 {curve.length} 個紀錄點），交易日由檢查點排程更新。
      </p>
    );
  }
  const w = 320;
  const h = 84;
  const pad = 6;
  const totals = curve.map((c) => c.total);
  const min = Math.min(...totals);
  const max = Math.max(...totals);
  const span = max - min || 1;
  const pts = curve
    .map((c, i) => {
      const x = pad + (i / (curve.length - 1)) * (w - pad * 2);
      const y = h - pad - ((c.total - min) / span) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const first = curve[0];
  const last = curve[curve.length - 1];
  return (
    <div>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        style={{ width: "100%", height: "auto", display: "block" }}
        role="img"
        aria-label={`${account.label}總值曲線：${first?.date ?? ""} ${fmtInt(first?.total ?? 0)} 至 ${last?.date ?? ""} ${fmtInt(last?.total ?? 0)}`}
      >
        <polyline
          points={pts}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      </svg>
      <p className="sub" style={{ margin: "4px 0 0" }}>
        {first?.date} 總值 {fmtInt(first?.total ?? 0)} → {last?.date} 總值{" "}
        {fmtInt(last?.total ?? 0)}・區間高 {fmtInt(max)}・低 {fmtInt(min)}・最大回撤{" "}
        {account.maxDrawdownPct != null
          ? fmtPct(account.maxDrawdownPct)
          : "—"}
      </p>
    </div>
  );
}

const SIM_PARAM_SOURCE_LABELS: Record<string, string> = {
  manual: "手動調整",
};

function simParamDiffLines(
  account: SimAccount,
  from: Record<string, number>,
  to: Record<string, number>,
): string[] {
  return account.paramDefs
    .filter((d) => (from[d.key] ?? d.def) !== (to[d.key] ?? d.def))
    .map(
      (d) =>
        `${d.label}：${(from[d.key] ?? d.def).toFixed(d.decimals)} → ${(to[d.key] ?? d.def).toFixed(d.decimals)}`,
    );
}

/** Per-account parameter panel （帳戶參數）: manual edits of the
 *  account's key parameters, saved through updateSimAccountParams.
 *  New values steer future checkpoints only; the change log below
 *  lists every saved adjustment with before/after values. */
function SimParamsPanel({ account }: { account: SimAccount }) {
  const queryClient = useQueryClient();
  const [draftText, setDraftText] = useState<Record<string, string> | null>(
    null,
  );
  const [msg, setMsg] = useState("");
  const [showLog, setShowLog] = useState(false);

  const save = useMutation({
    mutationFn: async (params: Record<string, number>) =>
      await api.updateSimAccountParams({
        accountKey: account.key as
          | "gp_model"
          | "ma_cross"
          | "dca"
          | "buyhold"
          | "weekly"
          | "hht"
          | "bbands",
        params,
      }),
    onSuccess: (result) => {
      setMsg(result.message);
      setDraftText(null);
      void queryClient.invalidateQueries({ queryKey: ["sim-accounts"] });
    },
    onError: (error) =>
      setMsg(error instanceof Error ? error.message : "儲存失敗，請稍後再試。"),
  });

  const onSave = () => {
    const params: Record<string, number> = {};
    for (const d of account.paramDefs) {
      const text = draftText?.[d.key] ?? String(account.params[d.key] ?? d.def);
      const v = Number(text);
      if (text.trim() === "" || !Number.isFinite(v)) {
        setMsg(`「${d.label}」不是有效數字，請修正後再儲存。`);
        return;
      }
      params[d.key] = v;
    }
    save.mutate(params);
  };
  const onReset = () => {
    const params: Record<string, number> = {};
    for (const d of account.paramDefs) params[d.key] = d.def;
    save.mutate(params);
  };

  return (
    <div className="params-panel">
      <h3>帳戶參數</h3>
      <p className="sub">{account.paramNote}</p>
      {account.paramDefs.length > 0 && (
        <>
          <div className="strat-grid">
            {account.paramDefs.map((d) => (
              <label className="strat-field" key={d.key}>
                <span>{d.label}</span>
                <input
                  type="number"
                  min={d.min}
                  max={d.max}
                  step={d.step}
                  value={
                    draftText?.[d.key] ??
                    String(account.params[d.key] ?? d.def)
                  }
                  aria-label={d.label}
                  onChange={(e) =>
                    setDraftText((prev) => ({
                      ...(prev ?? {}),
                      [d.key]: e.target.value,
                    }))
                  }
                />
                <span className="param-hint">
                  預設 {d.def}・範圍 {d.min}–{d.max}
                </span>
              </label>
            ))}
          </div>
          <div className="params-btnrow">
            <button
              type="button"
              className="refresh-btn"
              disabled={save.isPending}
              onClick={onSave}
            >
              {save.isPending ? "儲存中…" : "儲存參數"}
            </button>
            <button
              type="button"
              className="refresh-btn"
              disabled={save.isPending}
              onClick={onReset}
            >
              恢復預設
            </button>
            {msg && (
              <span style={{ fontSize: 13 }} role="status">
                {msg}
              </span>
            )}
          </div>
          <p className="sub" style={{ marginTop: 6 }}>
            存檔後自下一個交易檢查點起生效；過去已執行的交易、快照與歷史紀錄不重算。
          </p>
        </>
      )}
      {account.paramLog.length > 0 && (
        <>
          <button
            type="button"
            className="params-logtoggle"
            aria-expanded={showLog}
            onClick={() => setShowLog((v) => !v)}
          >
            參數調整紀錄（{account.paramLog.length} 筆）{showLog ? "▾" : "▸"}
          </button>
          {showLog && (
            <ul className="params-log">
              {account.paramLog.map((l) => {
                const diffs = simParamDiffLines(account, l.before, l.after);
                return (
                  <li key={l.id}>
                    <b>
                      {l.createdAt.slice(0, 16).replace("T", " ")}・
                      {SIM_PARAM_SOURCE_LABELS[l.source] ?? l.source}
                    </b>
                    {diffs.length > 0 ? (
                      diffs.map((line) => (
                        <span className="log-note" key={line}>
                          {line}
                        </span>
                      ))
                    ) : (
                      <span className="log-note">（參數值未變動）</span>
                    )}
                    {l.note && <span className="log-note">{l.note}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function TemplateAccountDetail({ account }: { account: SimAccount }) {
  const trades = account.trades;
  const realized = trades.reduce((s, t) => s + (t.realizedPnl ?? 0), 0);
  const totalFees = trades.reduce((s, t) => s + t.commission + t.tax, 0);
  const unrealized = account.positions.reduce(
    (s, p) => s + p.unrealizedPnl,
    0,
  );
  return (
    <section className="card" aria-label={`${account.label}帳本明細`}>
      <h2 style={{ fontSize: 19 }}>
        {account.label}・完整帳本{" "}
        <span className="mode-badge sim">模擬交易・紙上帳本</span>
      </h2>
      <p className="sub">{account.ruleNote}</p>
      <div className="sim-grid">
        <div className="pf-box">
          <div className="lab">帳本總值</div>
          <div className="val num">{fmtInt(account.totalAssets)}</div>
        </div>
        <div className="pf-box">
          <div className="lab">現金</div>
          <div className="val num">{fmtInt(account.cash)}</div>
        </div>
        <div className="pf-box">
          <div className="lab">持股市值</div>
          <div className="val num">{fmtInt(account.positionsValue)}</div>
        </div>
        <div className="pf-box">
          <div className="lab">未實現損益</div>
          <div className={`val num ${chgCls(unrealized)}`}>
            {fmtSigned(unrealized)}
          </div>
        </div>
        <div className="pf-box">
          <div className="lab">已實現損益</div>
          <div className="val num">{fmtSigned(realized)}</div>
        </div>
        <div className="pf-box">
          <div className="lab">累計手續費＋稅</div>
          <div className="val num">{fmtInt(totalFees)}</div>
        </div>
      </div>
      <p className="kv" style={{ margin: "4px 0" }}>
        開局（{account.startDate}）：現金 NT$
        {fmtInt(account.startingCash)}、持股 0。目前較開局{" "}
        <b className={chgCls(account.totalAssets - account.openingTotal)}>
          {fmtSigned(account.totalAssets - account.openingTotal)}（
          {fmtPct(account.returnSinceStartPct)}）
        </b>
        ，交易 {trades.length} 筆。
      </p>

      <SimParamsPanel account={account} />

      <h4 className="sim-h">持股</h4>
      {account.positions.length > 0 ? (
        <HoldingsTable
          mode="sim"
          priceLabel="最新價"
          rows={account.positions.map((p) => ({
            code: p.symbol,
            name: p.name,
            shares: p.shares,
            avgCost: p.avgCost,
            price: p.latestPrice,
            mv: p.marketValue,
            pnl: p.unrealizedPnl,
            pnlPct: p.unrealizedPct,
          }))}
        />
      ) : (
        <p className="kv" style={{ margin: "4px 0" }}>
          目前無持股（全現金）。
        </p>
      )}

      <h4 className="sim-h">交易紀錄</h4>
      {trades.length > 0 ? (
        <table className="mini">
          <thead>
            <tr>
              <th>日期</th>
              <th>時點</th>
              <th>代號</th>
              <th>方向</th>
              <th className="r">股數</th>
              <th className="r">價格</th>
              <th className="r hide-m">手續費＋稅</th>
              <th className="hide-m">訊號依據</th>
            </tr>
          </thead>
          <tbody>
            {trades.map((t) => (
              <tr key={t.id}>
                <td>{t.date}</td>
                <td>{t.checkpoint}</td>
                <td className="num">{t.symbol}</td>
                <td>{t.side === "buy" ? "買進" : "賣出"}</td>
                <td className="r num">{fmtInt(t.shares)}</td>
                <td className="r num">{fmtPrice(t.price)}</td>
                <td className="r num hide-m">
                  {fmtInt(t.commission + t.tax)}
                </td>
                <td className="hide-m">
                  {t.signal}
                  {t.note && <div className="sub">{t.note}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="kv" style={{ margin: "4px 0" }}>
          尚無交易。訊號未觸發就不交易。
        </p>
      )}
    </section>
  );
}

export function SimTradingPage({ ledger }: { ledger: Ledger | undefined }) {
  const queryClient = useQueryClient();
  const sim = useQuery({
    queryKey: ["sim-accounts"],
    queryFn: () => api.getSimAccounts({}),
    staleTime: 60 * 1000,
  });
  const [view, setView] = useState<string>("all");
  const [notice, setNotice] = useState<string>("");
  const seedMut = useMutation({
    mutationFn: async () => await api.seedSimAccounts({}),
    onSuccess: (r) => {
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["sim-accounts"] });
    },
  });
  const runMut = useMutation({
    mutationFn: async () => await api.runSimCheckpoint({}),
    onSuccess: (r) => {
      setNotice(
        r.actions.length > 0
          ? `${r.message} ${r.actions.join("；")}`
          : r.message,
      );
      void queryClient.invalidateQueries({ queryKey: ["sim-accounts"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger"] });
    },
  });
  const accounts = sim.data?.accounts ?? [];
  const compare = accounts.filter((a) => a.key !== "mantra");
  const ranked = [...compare].sort(
    (a, b) =>
      (b.returnSinceStartPct ?? -Infinity) -
      (a.returnSinceStartPct ?? -Infinity),
  );
  const mantra = accounts.find((a) => a.key === "mantra") ?? null;
  const showAccount = (key: string): boolean =>
    view === "all" || view === key;

  return (
    <div className="wrap">
      <section className="card" aria-label="模擬交易說明">
        <h2>模擬交易・事後實盤演練</h2>
        <p className="sub">
          策略先在「回測」頁用歷史驗過，再在這裡用未來的真實走勢繼續跑。本頁分兩區，題目不同、不互相排名：<b>策略比較</b>用同一套規則（現金 NT$1,000,000 開局、同三個檢查點、同一套真實成本），只比策略本身；七本策略帳的關鍵參數可在各自帳本明細的參數面板調整，存檔後只影響之後的檢查點。<b>實盤對照</b>是用口訣操作範例部位的帳本。這裡的數字與「回測」頁的回測結果、「成績」頁的命中率分開計算、永不混算。
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {sim.data && !sim.data.seeded && (
            <button
              type="button"
              className="btn"
              disabled={seedMut.isPending}
              onClick={() => seedMut.mutate()}
            >
              {seedMut.isPending ? "建立中…" : "建立策略比較帳本（現金 NT$1,000,000 開局）"}
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={runMut.isPending}
            onClick={() => runMut.mutate()}
          >
            {runMut.isPending ? "執行中…" : "執行目前時點檢查"}
          </button>
        </div>
        {notice && (
          <p className="sub" style={{ marginTop: 8 }} role="status">
            {notice}
          </p>
        )}
        <div className="strat-grid">
          <label className="strat-field">
            <span>顯示帳本</span>
            <select
              className="strat-select"
              aria-label="選擇要顯示的帳本"
              value={view}
              onChange={(e) => setView(e.target.value)}
            >
              <option value="all">全部帳本（{accounts.length} 本全展開）</option>
              {accounts.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <section className="card" aria-label="策略比較總表">
        <h2>策略比較</h2>
        <p className="sub">
          七本帳<b>同一套規則</b>：現金 NT$1,000,000
          開局・持股 0（gp_model／DMAC／DCA／買進持有於
          2026-12-02 開局；週期望值／HHT／布林帶均值回歸於加入時開局，日期見各帳本明細）、同三個交易時點（09:05／12:10／13:20）、成本照回測真實模式（手續費
          0.1425%×6 折、最低 NT$20；賣出稅股票 0.3%／ETF
          0.1%）、整數股數、不可當沖——<b>只差策略</b>，所以報酬差異只反映策略本身。DMAC
          用 21 檔標的池，其餘帳戶交易
          0050；週期望值（方法六）與 HHT（方法七）預測的對象是加權指數、布林帶均值回歸以
          0050 為指數代理，故都只交易
          0050。下表依各帳自開局報酬率排名，點任一列看該帳本明細。
        </p>
        {sim.isLoading ? (
          <p className="sub">帳本載入中…</p>
        ) : compare.length === 0 ? (
          <p className="sub">策略比較帳本尚未建立。</p>
        ) : (
          <table className="mini">
            <thead>
              <tr>
                <th>名次</th>
                <th>策略帳本</th>
                <th className="r">總值</th>
                <th className="r">報酬率</th>
                <th className="r hide-m">最大回撤</th>
                <th className="r hide-m">交易</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map((a, i) => (
                <tr
                  key={a.key}
                  onClick={() => setView(a.key)}
                  style={{
                    cursor: "pointer",
                    background:
                      view === a.key
                        ? "var(--surface-2, rgba(127,127,127,0.12))"
                        : undefined,
                  }}
                >
                  <td className="num">{i + 1}</td>
                  <td>
                    <b>{a.label}</b>
                  </td>
                  <td className="r num">{fmtInt(a.totalAssets)}</td>
                  <td className={`r num ${chgCls(a.returnSinceStartPct)}`}>
                    {fmtPct(a.returnSinceStartPct)}
                  </td>
                  <td className="r num hide-m">
                    {a.maxDrawdownPct != null
                      ? fmtPct(a.maxDrawdownPct)
                      : "—"}
                  </td>
                  <td className="r num hide-m">{a.tradeCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="sub" style={{ marginTop: 8 }}>
          報酬率為各帳自其開局日起算（原四帳同為 2026-12-02
          起點；週期望值、HHT 與布林帶均值回歸開局較晚，累積期間較短，排名僅供對照）。最大回撤與總值曲線依每日快照計算，快照自開局日起累積；總值以即時行情重算，與快照曲線可能略有差異。
        </p>
      </section>

      {compare
        .filter((a) => showAccount(a.key))
        .map((a) => (
          <Fragment key={a.key}>
            <section className="card" aria-label={`${a.label}總值曲線`}>
              <h2 style={{ fontSize: 19 }}>{a.label}・總值曲線</h2>
              <EquityCurve account={a} />
            </section>
            <TemplateAccountDetail account={a} />
          </Fragment>
        ))}

      {showAccount("mantra") && (
        <>
      <section className="card" aria-label="實盤對照說明">
        <h2>實盤對照・口訣策略</h2>
        <p className="sub" style={{ marginBottom: 0 }}>
          這本帳的題目不同：<b>「照口訣操作我的持有會怎樣」</b>。它照持有的形狀開局（2026-11-26：16
          檔各 1 張＋現金 NT$1,000,000、開局總值
          已移除）、費用為 0、核心各至少保留 1
          張，開局與規則都和策略比較區不同，所以<b>獨立展示、不參與策略比較排名</b>。
          {mantra && (
            <>
              目前總值 NT${fmtInt(mantra.totalAssets)}，自開局{" "}
              <b className={chgCls(mantra.returnSinceStartPct)}>
                {fmtPct(mantra.returnSinceStartPct)}
              </b>
              {mantra.commonReturnPct != null && (
                <>
                  ；以 2026-12-01 收盤為共同基準則為{" "}
                  {fmtPct(mantra.commonReturnPct)}（僅供對照，不列入排名）
                </>
              )}
              。
            </>
          )}
        </p>
      </section>

      {mantra && (
        <section className="card" aria-label="口訣策略總值曲線">
          <h2 style={{ fontSize: 19 }}>口訣策略・總值曲線</h2>
          <EquityCurve account={mantra} />
        </section>
      )}
      <MantraLedgerDetail ledger={ledger} />
        </>
      )}
    </div>
  );
}
