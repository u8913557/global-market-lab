// 模擬交易 page — strategy-comparison paper accounts ranked by
// return since each account's own opening, plus the mantra account
// （方法 2・口訣策略） on the same starting line. All accounts share
// the three daily checkpoints (09:05 / 12:10 / 13:20); the eight
// template accounts share the backtest real-mode costs, the mantra
// account is zero-fee. Backtest results never land here; these
// accounts never feed the backtest or the prediction tallies.
//
// 2026-12-11 收斂（排版與文字六步）: the page-head long text folds
// into one 細則 collapse and expired sentences are gone; the per-account parameter panels converge into one 參數區 that follows
// the 顯示帳本 selection (each account card keeps a one-line link,
// mirroring 成績頁）; duplicated numbers are shown once (compare
// table owns total / return / max drawdown, detail grids own the
// breakdown); equity curves get axes and one shared scale across
// accounts; account labels unify as「方法 N・名稱」for method
// accounts; anchor chips, phone card table, trade cost/signal on a
// second row, and last/next checkpoint beside the run button.
//
// 2026-12-12 功能分類按鈕切換 (same pattern as 今日／持股／觀察名單／
// 板塊／行事曆／成績／日報／回測）: the blocks below the page head
// group into three functional groups — 策略比較 (the nine-account
// compare table), 範本帳本 (the eight template account details,
// archives staying inside each account) and 口訣帳本 (the mantra
// account + its ledger detail). 2026-12-16 整併： the former
// 參數區 group folds into each template account's detail card
// （帳戶參數 collapse; mantra and channel have no panel). The sticky toolbar under the
// page head holds the group buttons and the resident 顯示帳本
// selector; the page head itself (run button with last/next
// checkpoint, 細則 fold) stays in place above it and scrolls away.
// One group shows at a time (default 策略比較）; a group mounts on
// first visit only and stays mounted hidden afterwards, so drafts,
// confirm states and the query cache survive switching — grouping
// changes presentation only, never numbers or content. The anchor
// chips are replaced by the group buttons.
import { Fragment, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
GroupBar,
HoldingsTable,
chgCls,
fmtInt,
fmtMd,
fmtPct,
fmtPrice,
fmtSigned,
paramDiffLines,
useGroupScroll,
} from "./shared";
import { MantraLedgerDetail } from "./pages-scores";

type Ledger = ApiResponse<typeof api, "getLedger">;
type SimData = ApiResponse<typeof api, "getSimAccounts">;
type SimAccount = SimData["accounts"][number];
type SimTrade = SimAccount["trades"][number];

/** Shared y-domain across every account curve on the page, so the
 *  curves are visually comparable; always includes the NT$1,000,000
 *  opening line. */
function sharedDomain(accounts: SimAccount[]): { min: number; max: number } {
  let min = 1_000_000;
  let max = 1_000_000;
  for (const a of accounts) {
    for (const c of a.curve) {
      if (c.total < min) min = c.total;
      if (c.total > max) max = c.total;
    }
  }
  const pad = Math.max((max - min) * 0.08, 5_000);
  return { min: min - pad, max: max + pad };
}

function EquityCurve({
  label,
  curve,
  domain,
}: {
  label: string;
  curve: SimAccount["curve"];
  domain?: { min: number; max: number };
}) {
  if (curve.length < 2) {
    return (
      <p className="sub" style={{ margin: 0 }}>
        總值曲線自開局日起逐日累積（目前 {curve.length} 個紀錄點），交易日由檢查點排程更新。
      </p>
    );
  }
  const totals = curve.map((c) => c.total);
  const own = {
    min: Math.min(1_000_000, ...totals),
    max: Math.max(1_000_000, ...totals),
  };
  const padOwn = Math.max((own.max - own.min) * 0.08, 5_000);
  const min = domain?.min ?? own.min - padOwn;
  const max = domain?.max ?? own.max + padOwn;
  const span = max - min || 1;
  const w = 340;
  const h = 112;
  const left = 76;
  const right = 8;
  const top = 8;
  const bottom = 20;
  const x = (i: number) =>
    left + (i / (curve.length - 1)) * (w - left - right);
  const y = (v: number) => top + (1 - (v - min) / span) * (h - top - bottom);
  const pts = curve
    .map((c, i) => `${x(i).toFixed(1)},${y(c.total).toFixed(1)}`)
    .join(" ");
  const first = curve[0];
  const last = curve[curve.length - 1];
  const baseY = y(1_000_000);
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      style={{ width: "100%", height: "auto", display: "block" }}
      role="img"
      aria-label={`${label}總值曲線：${first?.date ?? ""} ${fmtInt(first?.total ?? 0)} 至 ${last?.date ?? ""} ${fmtInt(last?.total ?? 0)}`}
    >
      {[max, min].map((v) => (
        <g key={v}>
          <line
            x1={left}
            x2={w - right}
            y1={y(v)}
            y2={y(v)}
            stroke="var(--border)"
            strokeWidth="1"
          />
          <text
            x={left - 6}
            y={y(v) + 3}
            textAnchor="end"
            fontSize="9.5"
            fill="var(--dim)"
          >
            {fmtInt(v)}
          </text>
        </g>
      ))}
      {baseY >= top && baseY <= h - bottom && (
        <g>
          <line
            x1={left}
            x2={w - right}
            y1={baseY}
            y2={baseY}
            stroke="var(--dim)"
            strokeWidth="1"
            strokeDasharray="4 3"
          />
          <text
            x={left - 6}
            y={baseY + 3}
            textAnchor="end"
            fontSize="9.5"
            fill="var(--dim)"
          >
            開局 1,000,000
          </text>
        </g>
      )}
      <polyline
        points={pts}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <text x={left} y={h - 6} fontSize="9.5" fill="var(--dim)">
        {first?.date}
      </text>
      <text
        x={w - right}
        y={h - 6}
        textAnchor="end"
        fontSize="9.5"
        fill="var(--dim)"
      >
        {last?.date}
      </text>
    </svg>
  );
}

/** Trade list: main row carries date / checkpoint / symbol / side /
 *  shares / price; cost and signal basis sit on a second row so
 *  phones never lose them to a hidden column. */
function SimTradesTable({ trades }: { trades: SimTrade[] }) {
  return (
    <div className="tbl-scroll">
      <table className="mini">
        <thead>
          <tr>
            <th>日期</th>
            <th>時點</th>
            <th>代號</th>
            <th>方向</th>
            <th className="r">股數</th>
            <th className="r">價格</th>
          </tr>
        </thead>
        <tbody>
          {trades.map((t) => (
            <Fragment key={t.id}>
              <tr>
                <td>{t.date}</td>
                <td>{t.checkpoint}</td>
                <td className="num">{t.symbol}</td>
                <td>{t.side === "buy" ? "買進" : "賣出"}</td>
                <td className="r num">{fmtInt(t.shares)}</td>
                <td className="r num">{fmtPrice(t.price)}</td>
              </tr>
              <tr className="sim-trade-sub">
                <td colSpan={6}>
                  手續費＋稅 {fmtInt(t.commission + t.tax)}
                  {t.slippageBps > 0
                    ? `・滑價 ${t.slippageBps} bps（收盤價 ${
                        t.referencePrice != null
                          ? fmtPrice(t.referencePrice)
                          : "—"
                      } → 成交價 ${Number(t.price.toFixed(4))}，滑價成本 NT$${fmtInt(t.slippageAmount)}，與手續費分開記錄）`
                    : ""}
                  {t.signal ? `・訊號：${t.signal}` : ""}
                  {t.note ? `・${t.note}` : ""}
                </td>
              </tr>
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const SIM_PARAM_SOURCE_LABELS: Record<string, string> = {
  manual: "手動調整",
};

/** One account's parameter panel, rendered inside that account's
 *  detail card fold. New values steer future checkpoints only. */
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
          | "bbands"
          | "channel",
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
      <h3>{account.label}・帳戶參數</h3>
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
            {account.key === "buyhold"
              ? "存檔後於下次重新開局時生效，目前這一代不受影響；過去已執行的交易與歷史紀錄不重算。"
              : "存檔後自下一個交易檢查點起生效；過去已執行的交易、快照與歷史紀錄不重算。"}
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
                const diffs = paramDiffLines(account.paramDefs, l.before, l.after);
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

type RestartKey =
  | "mantra"
  | "gp_model"
  | "ma_cross"
  | "dca"
  | "buyhold"
  | "weekly"
  | "hht"
  | "bbands"
  | "channel";

/** Per-account restart button （重新開局）: two-step confirm, then
 *  restartSimAccount freezes the current generation into its
 *  archive and reopens today with NT$1,000,000 cash. */
function RestartAccountButton({
  accountKey,
  label,
  era,
  startDate,
}: {
  accountKey: RestartKey;
  label: string;
  era: number;
  startDate: string;
}) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const [msg, setMsg] = useState("");
  const mut = useMutation({
    // Self-hosted server: restart requires the current generation
    // (era === generation) plus explicit confirmation, and the
    // mantra account restarts through its own action.
    mutationFn: async () =>
      accountKey === "mantra"
        ? await api.restartMantraAccount({ generation: era, confirmed: true })
        : await api.restartSimAccount({ accountKey, generation: era, confirmed: true }),
    onSuccess: (r) => {
      setMsg(r.message);
      setConfirming(false);
      void queryClient.invalidateQueries({ queryKey: ["sim-accounts"] });
      void queryClient.invalidateQueries({ queryKey: ["ledger"] });
    },
    onError: (error) =>
      setMsg(error instanceof Error ? error.message : "重新開局失敗，請稍後再試。"),
  });
  return (
    <div style={{ marginTop: 10 }}>
      {!confirming ? (
        <div className="params-btnrow">
          <button
            type="button"
            className="refresh-btn"
            disabled={mut.isPending}
            onClick={() => setConfirming(true)}
          >
            重新開局（封存第 {era} 代）
          </button>
          <span className="sub" style={{ margin: 0 }}>
            只影響「{label}」這一本帳，其他帳戶不受影響。
          </span>
        </div>
      ) : (
        <div
          style={{
            border: "1px solid var(--border)",
            borderRadius: "var(--radius)",
            padding: "10px 12px",
          }}
        >
          <p style={{ fontSize: 14, margin: "0 0 8px" }}>
            確定要讓「{label}」重新開局嗎？目前第 {era} 代（{startDate}{" "}
            開局）會以按下當下的總值<b>封存</b>（最終持股、全部交易與總值曲線保留在下方封存紀錄，不刪除、不重算），持股清空、現金重置為
            NT$1,000,000，<b>今天</b>以第 {era + 1}{" "}
            代重新開局；參數設定保留沿用。其他帳戶、成績頁分數與真實持股都不受影響。
          </p>
          <div className="params-btnrow">
            <button
              type="button"
              className="refresh-btn"
              disabled={mut.isPending}
              onClick={() => mut.mutate()}
            >
              {mut.isPending ? "重新開局中…" : "確認重新開局"}
            </button>
            <button
              type="button"
              className="refresh-btn"
              disabled={mut.isPending}
              onClick={() => setConfirming(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}
      {msg && (
        <p className="sub" style={{ marginTop: 6 }} role="status">
          {msg}
        </p>
      )}
    </div>
  );
}

type SimArchive = SimAccount["archives"][number];

/** One closed generation, rendered from the frozen archive row. */
function SimArchiveSection({
  label,
  archive,
}: {
  label: string;
  archive: SimArchive;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ marginTop: 12 }}>
      <button
        type="button"
        className="params-logtoggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        封存紀錄・第 {archive.era} 代（{archive.startDate} – {archive.endDate}）{" "}
        {open ? "▾" : "▸"}
      </button>
      {open && (
        <div style={{ marginTop: 8 }}>
          <p className="kv" style={{ margin: "4px 0" }}>
            開局總值 NT${fmtInt(archive.openingTotal)} → 封存總值 NT$
            {fmtInt(archive.finalTotalAssets)}（
            <b className={chgCls(archive.returnPct)}>
              {archive.returnPct != null ? fmtPct(archive.returnPct) : "—"}
            </b>
            ）；封存時現金 NT${fmtInt(archive.finalCash)}、持股市值 NT$
            {fmtInt(archive.finalPositionsValue)}、交易 {archive.trades.length}{" "}
            筆。
            {archive.staleSymbols.length > 0 &&
              `部分缺報價：${archive.staleSymbols.join("、")} 封存時無報價，未計入持股市值，封存總值為部分總值（不以成本計價）。`}
          </p>
          <EquityCurve
            label={`${label}第 ${archive.era} 代封存`}
            curve={archive.curve}
          />
          <h4 className="sim-h">封存時持股</h4>
          {archive.positions.length > 0 ? (
            <div className="tbl-scroll">
              <table className="mini">
                <thead>
                  <tr>
                    <th>代號</th>
                    <th>名稱</th>
                    <th className="r">股數</th>
                    <th className="r">均價</th>
                  </tr>
                </thead>
                <tbody>
                  {archive.positions.map((p) => (
                    <tr key={p.symbol}>
                      <td className="num">{p.symbol}</td>
                      <td>{p.name}</td>
                      <td className="r num">{fmtInt(p.shares)}</td>
                      <td className="r num">{fmtPrice(p.avgCost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="kv" style={{ margin: "4px 0" }}>
              封存時無持股（全現金）。
            </p>
          )}
          <h4 className="sim-h">這一代的交易紀錄</h4>
          {archive.trades.length > 0 ? (
            <SimTradesTable trades={archive.trades} />
          ) : (
            <p className="kv" style={{ margin: "4px 0" }}>
              這一代沒有交易。
            </p>
          )}
        </div>
      )}
    </div>
  );
}

type SimChannel = NonNullable<SimAccount["channel"]>;

/** 轉折通道 signal state: target / actual multiple, channel bounds
 *  with S, trigger prices, last switch and switch history. The
 *  signal is computed after each close; adjustments land at the
 *  next session's close (closing batch), rebalancing only when the
 *  actual multiple deviates from target by more than 0.1. */
function ChannelPanel({ channel }: { channel: SimChannel }) {
  const fmtIdx = (v: number) => fmtInt(Math.round(v));
  return (
    <div>
      <div className="sim-grid">
        <div className="pf-box">
          <div className="lab">目前目標倍數</div>
          <div className="val num">{channel.targetMultiple.toFixed(1)} 倍</div>
        </div>
        <div className="pf-box">
          <div className="lab">實際倍數</div>
          <div className="val num">
            {channel.actualMultiple != null
              ? `${channel.actualMultiple.toFixed(2)} 倍`
              : "—"}
          </div>
        </div>
        <div className="pf-box">
          <div className="lab">加權指數收盤（{channel.signalDate}）</div>
          <div className="val num">{fmtIdx(channel.indexClose)}</div>
        </div>
        <div className="pf-box">
          <div className="lab">ATR（14 天・對數）</div>
          <div className="val num">{(channel.atr * 100).toFixed(2)}%／日</div>
        </div>
        <div className="pf-box">
          <div className="lab">五 k 投票（偏多票數）</div>
          <div className="val num">{channel.votes}／5 票</div>
        </div>
      </div>
      <p className="kv" style={{ margin: "4px 0" }}>
        k=3 參考通道下緣 <b className="num">{fmtIdx(channel.lower)}</b>／S{" "}
        <b className="num">{fmtIdx(channel.mid)}</b>／上緣{" "}
        <b className="num">{fmtIdx(channel.upper)}</b>・{channel.modeLabel}；
        {channel.tracking === "down"
          ? `k=3 目前追蹤低點 ${fmtIdx(channel.candidate)}（${channel.candidateDate}）`
          : `k=3 目前追蹤高點 ${fmtIdx(channel.candidate)}（${channel.candidateDate}）`}
        。
      </p>
      {channel.voters.length > 0 && (
        <div className="tbl-scroll">
          <table className="mini">
            <thead>
              <tr>
                <th>五 k 投票</th>
                <th>方向</th>
                <th className="r">下緣／S／上緣</th>
                <th>追蹤候選</th>
              </tr>
            </thead>
            <tbody>
              {channel.voters.map((v) => (
                <tr key={v.k}>
                  <td className="num">k={v.k}</td>
                  <td>{v.target >= 1 ? "偏多 1.5 倍" : "偏空 0.5 倍"}</td>
                  <td className="r num">
                    {fmtIdx(v.lower)}／{fmtIdx(v.mid)}／{fmtIdx(v.upper)}
                  </td>
                  <td>
                    {v.tracking === "down" ? "低點" : "高點"}{" "}
                    {fmtIdx(v.candidate)}（{v.candidateDate}）
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h4 className="sim-h">觸發價（五 k 投票，收盤判定）</h4>
      <ul className="params-log" style={{ marginTop: 0 }}>
        {channel.triggers.map((t) => (
          <li key={`${t.condition}-${t.price}`}>
            {t.condition}（<span className="num">{fmtIdx(t.price)}</span>）→{" "}
            {t.result}
          </li>
        ))}
      </ul>
      <p className="kv" style={{ margin: "4px 0" }}>
        上次切換：
        {channel.lastSwitchDate
          ? `${channel.lastSwitchDate}（訊號日，次一交易日收盤調整）`
          : "尚無"}
        。訊號每日收盤後計算，實際倍數偏離目標超過 0.1 才再平衡。
        觸發價以最新訊號日的 ATR 與各 k 通道推估，下一交易日 ATR
        變動會微調。
      </p>
      <h4 className="sim-h">滑價假設（{channel.slippageBps} bps）</h4>
      <p className="kv" style={{ margin: "4px 0" }}>
        再平衡成交價計滑價 {channel.slippageBps} bps：買入以收盤價×
        {(1 + channel.slippageBps / 10000).toFixed(4)}、賣出以收盤價×
        {(1 - channel.slippageBps / 10000).toFixed(4)}
        ，滑價成本與手續費分開記錄於下方交易明細（每筆列收盤價、成交價與滑價成本）。
      </p>
      <div className="tbl-scroll">
        <table className="mini">
          <thead>
            <tr>
              <th>回測滑價對照（柊豪報告・先行版）</th>
              <th className="r">0 bps</th>
              <th className="r">5 bps</th>
              <th className="r">10 bps</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>2006–2015 年化</td>
              <td className="r num">7.76%</td>
              <td className="r num">7.67%</td>
              <td className="r num">7.57%</td>
            </tr>
            <tr>
              <td>2016–2026 年化</td>
              <td className="r num">28.30%</td>
              <td className="r num">28.22%</td>
              <td className="r num">28.14%</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="kv" style={{ margin: "4px 0" }}>
        三種滑價下回撤幾乎不動。備註：固定基點未計暴跌日價差擴大，暴跌日實際滑價可能高於{" "}
        {channel.slippageBps} bps。
      </p>
      <h4 className="sim-h">
        壓力測試正式版（第 9 節，已更正先行版前視錯誤）
      </h4>
      <p className="kv" style={{ margin: "4px 0" }}>
        <b>ATR 連動滑價</b>：改用執行前一日收盤已知的 ATR，修正先行版輕微前視——先行版滑價用了執行日當天收盤的
        ATR，執行前不可得，該組數字已作廢（上方先行版固定 0／5／10 bps
        對照保留）。公式 slip = c × ATR，c 校準到平均約 5／10／20
        bps。同平均滑價下，ATR 連動 c10 對固定 10
        bps，年化只差 +0.012pp／+0.009pp（2006–2015／2016–2026，下同）；切換日
        ATR 平均約 1.33%／1.19%，低於全樣本
        1.375%。即使平均滑價拉到 20
        bps，年化也只比基準少 0.26pp／0.23pp。結論：固定 5
        bps 假設站得住。
      </p>
      <p className="kv" style={{ margin: "4px 0" }}>
        <b>T+2 執行（延後一天）</b>：年化 +0.20pp（2006–2015）／+0.06pp（2016–2026），期末價值多
        0.4–1.1%，回撤方向不一致（2006–2015 帳戶口徑惡化
        1.69pp、時間加權改善 1.78pp）。年度拆解 20 年中 11 年為正、8
        年為負，最大正向 2009 年 +5.93pp、最大負向 2011 年
        −4.61pp。只能說延遲一天沒有系統性傷害，不能解讀為延遲有幫助。T+2＋ATR
        連動的 lag 效應與固定滑價下幾乎相同，兩者相加、不交互放大。
      </p>
      <div className="tbl-scroll">
        <table className="mini">
          <thead>
            <tr>
              <th>全部壓力情境年化範圍</th>
              <th className="r">2006–2015</th>
              <th className="r">2016–2026</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>策略</td>
              <td className="r num">7.41–7.96%</td>
              <td className="r num">27.99–28.36%</td>
            </tr>
            <tr>
              <td>定期定額</td>
              <td className="r num">5.11–5.15%</td>
              <td className="r num">20.02–20.05%</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="kv" style={{ margin: "4px 0" }}>
        全部壓力情境下舊結論不變。本帳執行模型不變：滑價維持固定 5
        bps、成交維持 T+1 收盤，當時門檻（k=3、ATR
        14）不變；2026-12-21 起改五 k 投票（見下方改版說明）。來源：柊豪
        REPORT.md 第 9 節，momodiablo/taiex-channel-backtest，commit
        b663c8e、0be648a、24cbc39。
      </p>
      <h4 className="sim-h">Walk-forward 驗證依據（柊豪報告）</h4>
      <p className="kv" style={{ margin: "4px 0" }}>
        訓練 5 年、測試 2 年、8 個不重疊窗口（2011–2026），k 與 ATR
        天數只在訓練段挑，測試段為樣本外。
      </p>
      <div className="tbl-scroll">
        <table className="mini">
          <thead>
            <tr>
              <th>樣本外平均年化</th>
              <th className="r">年化</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>固定參數 k=3／ATR 14（改版前本帳採用）</td>
              <td className="r num">17.22%</td>
            </tr>
            <tr>
              <td>逐段挑參（訓練段挑 k 與 ATR 天數）</td>
              <td className="r num">15.42%</td>
            </tr>
            <tr>
              <td>定期定額（對照）</td>
              <td className="r num">12.15%</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="kv" style={{ margin: "4px 0" }}>
        挑參只在 2/8 窗口贏固定參數，最常被挑中的仍是 k=3、ATR
        14（3/8）。當時結論：維持固定參數、不逐段調參。限制：只有
        8 個窗口，超額報酬集中在幾個大多頭窗口，樣本外平均年化不代表未來績效。
      </p>
      <h4 className="sim-h">對照驗證：變動投入版與融資版（柊豪新跑）</h4>
      <p className="kv" style={{ margin: "4px 0" }}>
        本帳的說法改稱「<b>訊號調整曝險的定期定額</b>」：訊號翻轉時，舊部位也要跟著調整到目標曝險（偏多
        50% 0050＋50% 正2、偏空 50% 0050＋50%
        現金），不只是新資金怎麼分配。下面這組對照數字是柊豪那邊跑的（他的
        repo），不是本 Space 自己的回測。
      </p>
      <div className="tbl-scroll">
        <table className="mini">
          <thead>
            <tr>
              <th>對照版本（年化）</th>
              <th className="r">2006–2015</th>
              <th className="r">2016–2026</th>
              <th>結論</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>k=3 版（改版前本帳：50% 0050＋50% 正2／現金）</td>
              <td className="r num">7.67%</td>
              <td className="r num">28.22%</td>
              <td>2026-12-21 前採用</td>
            </tr>
            <tr>
              <td>變動投入版（只調新錢、舊部位不賣）</td>
              <td className="r num">4.81%</td>
              <td className="r num">19.59%</td>
              <td>不採用</td>
            </tr>
            <tr>
              <td>固定每月投 1 萬的定期定額（對照）</td>
              <td className="r num">5.14%</td>
              <td className="r num">20.04%</td>
              <td>對照</td>
            </tr>
            <tr>
              <td>融資買 1.5 倍 0050 假設版（融資利率 6.40%）</td>
              <td className="r num">5.45%</td>
              <td className="r num">25.96%</td>
              <td>不採用</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="kv" style={{ margin: "4px 0" }}>
        <b>變動投入版</b>：同訊號、滑價 5
        bps、每月投入口徑，偏多月投 15,000、偏空月投
        5,000、全買 0050、舊部位不賣。年化只有現行版的約
        63%（2006–2015）／69%（2016–2026），甚至略輸固定每月投 1
        萬的定期定額，結論不採用。
      </p>
      <p className="kv" style={{ margin: "4px 0" }}>
        <b>融資版</b>：融資買 1.5 倍
        0050，融資利率 6.40%
        時年化如上表，回撤與現行版幾乎一樣，結論不採用。成本拆解：6.40%
        作用在借來的 0.5 倍上，約等於每年 3.2%
        的拖累；正2 費用約 0.58%，再加上融資的追繳風險。
      </p>
      <p className="kv" style={{ margin: "4px 0" }}>
        解讀：訊號的價值在調整<b>整個帳戶</b>的曝險。只調新錢投入金額，效果會被舊部位稀釋；而且訊號本身落後，只調新錢等於漲高了多買、跌便宜了少買。這也是本帳翻轉時連舊部位一起調整的原因。
      </p>
      <p className="kv" style={{ margin: "4px 0" }}>
        待確認（未定）：平均月投校準版還沒跑——變動投入版的平均月投未必等於
        1
        萬，金額效應與時機效應還沒分開；偏空少投的 5,000
        元去向還沒定——放在帳戶外不計息、還是之後補投，帳戶邊界待註明。這兩點定案前，變動投入版的數字先作方向性對照。
      </p>
      <h4 className="sim-h">五 k 投票改版（2026-12-21 起）</h4>
      <p className="kv" style={{ margin: "4px 0" }}>
        2026-12-21 使用者決定跟進柊豪，轉折通道改五 k
        投票版為正式版：同一條 ATR 14 天跑 k=1.5／2／2.5／3／4
        五套獨立狀態機，≥3 票偏多 1.5 倍、≤2 票偏空 0.5
        倍，自 2026-12-21 收盤訊號起生效（當日 3/5
        票偏多，次一交易日收盤調整）；2026-12-18 以前的訊號、切換與帳本紀錄維持單一
        k=3、不重算。驗證依據（柊豪 2026-12-13 跑的五 k
        投票變體，經轉達）：2006 年起切換 85 次（k=3 版 55
        次、較頻繁）；年化 2006–2015 為 9.34%（回撤
        −44.33%）、2016–2026 為 29.00%（回撤
        −32.13%，較 k=3 版差）；滾動十年中位數 14.72%，walk-forward
        中位數 10.92% 低於 k=3 的 13.19%、對 k=3 只贏 3/8
        窗口。也就是投票版沒有全面勝過
        k=3，改版是使用者與柊豪的決策（降低單一 k
        事後挑選的疑慮），不是回測證明投票全面勝出；風險縮放版同日整理結論為不建議加入，未採用。
      </p>
      <h4 className="sim-h">訊號鎖定紀錄</h4>
      <p className="kv" style={{ margin: "4px 0" }}>
        每個交易日收盤後把當日訊號鎖定存檔（方向、目標倍數、規則版本與票數、k=3
        參考通道下緣／S／上緣、觸發價），逐日累積，半年後再評。2026-12-21
        當日鎖定在改版決定前已依 k=3 寫入（偏空 0.5
        倍），不重寫、標明 k=3 版；2026-12-22
        起的鎖定改記五 k 投票版與票數。本站鎖定紀錄自上線（2026-12-14）起算，不匯入柊豪那邊
        5,347 筆回填紀錄（2005-02-02 至 2026-12-11）。
        {channel.signalLocks.count > 0
          ? `目前已累積 ${channel.signalLocks.count} 筆（${channel.signalLocks.firstDate ?? ""} 至 ${channel.signalLocks.latestDate ?? ""}）。`
          : "目前尚無鎖定紀錄，2026-12-14 收盤後鎖定第一筆。"}
      </p>
      {channel.signalLocks.recent.length > 0 && (
        <div className="tbl-scroll">
          <table className="mini">
            <thead>
              <tr>
                <th>鎖定日期</th>
                <th>規則</th>
                <th>方向</th>
                <th className="r">目標</th>
                <th className="r">下緣／S／上緣（k=3 參考）</th>
                <th>觸發價</th>
              </tr>
            </thead>
            <tbody>
              {channel.signalLocks.recent.map((l) => (
                <tr key={l.date}>
                  <td>{l.date}</td>
                  <td>
                    {l.rule === "vote5"
                      ? `五 k 投票 ${l.votes ?? "—"}/5 票`
                      : "k=3 版"}
                  </td>
                  <td>{l.direction}</td>
                  <td className="r num">{l.targetMultiple.toFixed(1)} 倍</td>
                  <td className="r num">
                    {fmtIdx(l.lower)}／{fmtIdx(l.mid)}／{fmtIdx(l.upper)}
                  </td>
                  <td>
                    {l.triggers
                      .map((t) => `${t.condition} ${fmtIdx(t.price)}`)
                      .join("；")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="kv" style={{ margin: "4px 0" }}>
        20 天診斷命中率 55.0%（柊豪回填）只當對帳診斷顯示，不當成敗判決；0.5
        倍仍是做多半倉（50% 0050＋50% 現金），不是做空。
      </p>
      {channel.switches.length > 0 && (
        <>
          <h4 className="sim-h">切換歷史（訊號）</h4>
          <div className="tbl-scroll">
            <table className="mini">
              <thead>
                <tr>
                  <th>訊號日期</th>
                  <th>規則</th>
                  <th className="r">切換至</th>
                  <th className="r">當日加權收盤</th>
                </tr>
              </thead>
              <tbody>
                {[...channel.switches].reverse().map((s) => (
                  <tr key={`${s.date}-${s.to}`}>
                    <td>{s.date}</td>
                    <td>
                      {s.rule === "vote5" ? `五 k 投票 ${s.votes}/5 票` : "k=3 版"}
                    </td>
                    <td className="r num">{s.to.toFixed(1)} 倍</td>
                    <td className="r num">{fmtIdx(s.close)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function TemplateAccountDetail({
  account,
  domain,
}: {
  account: SimAccount;
  domain: { min: number; max: number };
}) {
  const trades = account.trades;
  const realized = trades.reduce((s, t) => s + (t.realizedPnl ?? 0), 0);
  const totalFees = trades.reduce((s, t) => s + t.commission + t.tax, 0);
  const totalSlippage = trades.reduce((s, t) => s + t.slippageAmount, 0);
  const unrealized = account.positions.some((p) => p.unrealizedPnl == null)
    ? null
    : account.positions.reduce((s, p) => s + (p.unrealizedPnl ?? 0), 0);
  const empty = account.positions.length === 0 && trades.length === 0;
  const paramSummary = account.paramDefs
    .map(
      (d) =>
        `${d.label} ${(account.params[d.key] ?? d.def).toFixed(d.decimals)}`,
    )
    .join("・");
  const body = (
    <>
      <p className="sub">{account.ruleNote}</p>
      {account.channel && <ChannelPanel channel={account.channel} />}
      <EquityCurve label={account.label} curve={account.curve} domain={domain} />
      <div className="sim-grid">
        <div className="pf-box">
          <div className="lab">帳本總值</div>
          <div className="val num">
            {account.totalAssets != null
              ? fmtInt(account.totalAssets)
              : "部分缺報價"}
          </div>
        </div>
        <div className="pf-box">
          <div className="lab">現金</div>
          <div className="val num">{fmtInt(account.cash)}</div>
        </div>
        <div className="pf-box">
          <div className="lab">持股市值</div>
          <div className="val num">
            {account.positionsValue != null
              ? fmtInt(account.positionsValue)
              : "部分缺報價"}
          </div>
        </div>
        <div className="pf-box">
          <div className="lab">未實現損益</div>
          <div className={`val num ${chgCls(unrealized)}`}>
            {unrealized != null ? fmtSigned(unrealized) : "部分缺報價"}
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
        {account.channel && (
          <div className="pf-box">
            <div className="lab">
              累計滑價成本（{account.channel.slippageBps} bps，與手續費分開）
            </div>
            <div className="val num">{fmtInt(totalSlippage)}</div>
          </div>
        )}
      </div>
      {account.staleSymbols.length > 0 && (
        <p className="kv" style={{ margin: "4px 0" }}>
          {account.key === "mantra" ? (
            <>
              部分報價過期：{account.staleSymbols.join("、")}
              無最新報價（無報價者以平均成本、舊價者以最後報價計入市值與總值，未實現損益可能失真）；已取得最新報價{" "}
              {account.quotedCount} 檔。
            </>
          ) : (
            <>
              部分缺報價：{account.staleSymbols.join("、")}
              無可用報價（無報價或報價日期舊於最新交易日），未計入市值與總值，不以成本計價；已計價{" "}
              {account.quotedCount} 檔。
            </>
          )}
        </p>
      )}
      <p className="kv" style={{ margin: "4px 0" }}>
        第 {account.era} 代開局（{account.startDate}）：現金 NT$
        {fmtInt(account.startingCash)}、持股 0。
      </p>

      {/* 參數區併入明細卡（2026-12-16 整併）：參數面板收在卡內
          摺疊區，展開才顯示；轉折通道參數固定、無可調面板，
          只留說明。參數只影響之後的檢查點。 */}
      <details className="bt-fold">
        <summary>
          帳戶參數{paramSummary ? `：${paramSummary}` : ""}
          <span className="bt-fold-note">展開調整（只影響之後的檢查點）</span>
        </summary>
        <div className="bt-fold-body">
          {account.paramDefs.length > 0 ? (
            <SimParamsPanel account={account} />
          ) : (
            <p style={{ fontSize: 14, margin: 0 }}>
              {account.paramNote ||
                "本帳參數照策略報告固定，沒有可調面板。"}
            </p>
          )}
        </div>
      </details>

      <RestartAccountButton
        accountKey={account.key as RestartKey}
        label={account.label}
        era={account.era}
        startDate={account.startDate}
      />

      <h4 className="sim-h">持股</h4>
      {account.positions.length > 0 ? (
        <div className="tbl-scroll">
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
        </div>
      ) : (
        <p className="kv" style={{ margin: "4px 0" }}>
          目前無持股（全現金）。
        </p>
      )}

      <h4 className="sim-h">交易紀錄</h4>
      {trades.length > 0 ? (
        <SimTradesTable trades={trades} />
      ) : (
        <p className="kv" style={{ margin: "4px 0" }}>
          尚無交易。訊號未觸發就不交易。
        </p>
      )}

      {account.archives.map((a) => (
        <SimArchiveSection key={a.era} label={account.label} archive={a} />
      ))}
    </>
  );
  return (
    <section
      className="card report-anchor"
      id={`sim-acc-${account.key}`}
      aria-label={`${account.label}帳本明細`}
    >
      <h2 style={{ fontSize: 19 }}>
        {account.label}・完整帳本{" "}
        <span className="mode-badge sim">模擬交易・紙上帳本</span>
      </h2>
      {empty ? (
        <details className="bt-fold">
          <summary>
            尚無持股與交易
            <span className="bt-fold-note">展開看規則、曲線與重新開局</span>
          </summary>
          <div className="bt-fold-body">{body}</div>
        </details>
      ) : (
        body
      )}
    </section>
  );
}

const CHECKPOINTS = ["09:05", "12:10", "13:20"];

/** Next weekday checkpoint in Asia/Taipei (holidays: the run itself
 *  no-ops outside a live session, so the label says 交易日）. */
function nextCheckpointLabel(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const today = `${get("year")}-${get("month")}-${get("day")}`;
  const hm = `${get("hour")}:${get("minute")}`;
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
    get("weekday"),
  );
  const label = (iso: string, d: number, time: string) =>
    `${fmtMd(iso)}（週${"日一二三四五六"[d]}）${time}`;
  if (dow >= 1 && dow <= 5) {
    const next = CHECKPOINTS.find((c) => c > hm);
    if (next) return label(today, dow, next);
  }
  let add = 1;
  let d = (dow + 1) % 7;
  while (d === 0 || d === 6) {
    add += 1;
    d = (d + 1) % 7;
  }
  const base = new Date(`${today}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + add);
  return label(base.toISOString().slice(0, 10), d, CHECKPOINTS[0] ?? "09:05");
}

type SimGroup = "compare" | "templates" | "mantra";

const SIM_GROUPS: Array<{ key: SimGroup; label: string }> = [
  { key: "compare", label: "策略比較" },
  { key: "templates", label: "範本帳本" },
  { key: "mantra", label: "口訣帳本" },
];

export function SimTradingPage({ ledger }: { ledger: Ledger | undefined }) {
  const queryClient = useQueryClient();
  const sim = useQuery({
    queryKey: ["sim-accounts"],
    queryFn: () => api.getSimAccounts({}),
    staleTime: 60 * 1000,
  });
  const [view, setView] = useState<string>("all");
  const [notice, setNotice] = useState<string>("");
  // Selected functional group (see SIM_GROUPS); a group mounts on
  // first visit only, then stays mounted hidden, so switching back
  // neither refetches nor loses drafts / confirm / archive states.
  const [group, setGroup] = useState<SimGroup>("compare");
  const [visited, setVisited] = useState<ReadonlySet<SimGroup>>(
    () => new Set<SimGroup>(["compare"]),
  );
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const alignToBar = useGroupScroll(toolbarRef);
  const selectGroup = (g: SimGroup) => {
    setGroup(g);
    setVisited((v) => (v.has(g) ? v : new Set(v).add(g)));
    alignToBar();
  };
  const seedMut = useMutation({
    mutationFn: async () => await api.seedSimAccounts({}),
    onSuccess: (r) => {
      setNotice(r.message);
      void queryClient.invalidateQueries({ queryKey: ["sim-accounts"] });
    },
    onError: (e) =>
      setNotice(
        `建立帳本失敗：${e instanceof Error ? e.message : "請稍後再試。"}`,
      ),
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
    onError: (e) =>
      setNotice(
        `執行檢查失敗：${e instanceof Error ? e.message : "請稍後再試。"}`,
      ),
  });
  const accounts = sim.data?.accounts ?? [];
  const compare = accounts.filter((a) => a.inComparison);
  const ranked = [...compare].sort(
    (a, b) =>
      (b.returnSinceStartPct ?? -Infinity) -
      (a.returnSinceStartPct ?? -Infinity),
  );
  // Majority (plurality) opening date among the ranked accounts:
  // an account restarted into a new era has a shorter return
  // window than the rest, so its returnSinceStartPct is not
  // directly comparable — the ranking table flags it and the page
  // head drops the 同一起跑點 claim. Ties go to the earliest date,
  // so the later-opening group is the one flagged as new.
  const startDateCounts = new Map<string, number>();
  for (const a of compare)
    startDateCounts.set(a.startDate, (startDateCounts.get(a.startDate) ?? 0) + 1);
  const majorityStartDate =
    [...startDateCounts.entries()].sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    )[0]?.[0] ?? null;
  const startsDiffer = startDateCounts.size > 1;
  const mantra = accounts.find((a) => a.key === "mantra") ?? null;
  const mantraLabel = mantra?.label ?? "方法 2・口訣策略";
  const archive = ledger?.portfolio.archive ?? null;
  const showAccount = (key: string): boolean =>
    view === "all" || view === key;
  const domain = sharedDomain(compare);
  const lastSnapshot =
    compare
      .flatMap((a) => a.curve.map((c) => c.date))
      .sort()
      .at(-1) ?? null;
  // Compare-table row: show that account's detail group.
  const openAccount = (key: string) => {
    setView(key);
    selectGroup(key === "mantra" ? "mantra" : "templates");
  };
  // 顯示帳本 selector: from a detail group, picking an account of the other
  // kind follows it to its own group instead of showing an empty one.
  const pickView = (key: string) => {
    setView(key);
    if (key === "mantra" && group === "templates") selectGroup("mantra");
    else if (key !== "all" && key !== "mantra" && group === "mantra")
      selectGroup("templates");
  };
  const visibleAccounts = compare.filter(
    (a) => a.key !== "mantra" && showAccount(a.key),
  );

  return (
    <div className="wrap">
      <section className="card" aria-label="模擬交易說明">
        <h2>模擬交易・事後實盤演練</h2>
        <p className="sub">
          策略先在「回測」頁用歷史驗過，再在這裡用未來的真實走勢繼續跑。
          {sim.isLoading
            ? "帳本載入中。"
            : !sim.data
              ? "帳本尚未載入。"
              : !sim.data.seeded
                ? "尚未建立帳本；建立後各帳以現金 NT$1,000,000、持股 0 開局，同三個檢查點。"
                : startsDiffer
                  ? `${accounts.length} 本帳各以現金 NT$1,000,000、持股 0 開局，同三個檢查點，但開局日不一致（開局較晚者累積窗口較短，排名表已標註），報酬率不直接比較；`
                  : `${accounts.length} 本帳同一起跑點（現金 NT$1,000,000 開局・持股 0、同三個檢查點），只比策略本身；`}
          與回測結果、成績頁命中率分開計算、永不混算。
        </p>
        <div
          style={{
            display: "flex",
            gap: 8,
            flexWrap: "wrap",
            alignItems: "center",
          }}
        >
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
          <span className="sub" style={{ margin: 0 }}>
            {lastSnapshot ? `上次快照 ${lastSnapshot}・` : ""}下一個檢查點{" "}
            {nextCheckpointLabel(new Date())}（交易日 09:05／12:10／13:20）
          </span>
        </div>
        {notice && (
          <p className="sub" style={{ marginTop: 8 }} role="status">
            {notice}
          </p>
        )}
        <details className="bt-fold">
          <summary>
            細則
            <span className="bt-fold-note">
              起跑與檢查點・成本・交易標的・重新開局・排名判讀
            </span>
          </summary>
          <div className="bt-fold-body">
            <p className="sub">
              <b>起跑與檢查點</b>：各帳以現金 NT$1,000,000、持股 0
              開局（開局日見各帳本明細，重新開局後以新一代為準），同三個交易時點（09:05／12:10／13:20）、整數股數、不可當沖。
            </p>
            <p className="sub">
              <b>成本</b>：八本範本帳照回測真實模式（手續費 0.1425%×6
              折、最低 NT$20；賣出稅股票 0.3%／ETF
              0.1%）；轉折通道再平衡另計滑價 5
              bps（買入收盤價×1.0005、賣出×0.9995，滑價成本與手續費分開記錄於交易明細）；口訣策略費用為
              0（其規則本就如此）。
            </p>
            <p className="sub">
              <b>交易標的</b>：雙均線交叉（DMAC）用 21
              檔標的池，口訣策略交易觀察名單，轉折通道交易 0050 與
              00631L（台灣50正2，行情走證交所
              STOCK_DAY），其餘帳戶交易 0050；方法 6／7
              預測對象是加權指數、方法 8 以 0050
              為指數代理，故都只交易 0050。轉折通道不在盤中檢查點交易，訊號每日收盤後計算（2026-12-21
              起五 k 投票）、下一個交易日收盤由收盤批次調整。
            </p>
            <p className="sub">
              <b>參數與重新開局</b>：範本帳的關鍵參數在各帳明細卡內的「帳戶參數」摺疊區調整（轉折通道參數照策略報告固定、無可調面板；口訣帳無參數面板），存檔後只影響之後的檢查點。每一本帳都有自己的重新開局按鈕：該帳目前這一代以當下總值封存（紀錄保留在該帳封存紀錄）、今天以現金
              NT$1,000,000 重新開局，其他帳戶完全不受影響。
            </p>
            <p className="sub" style={{ marginBottom: 0 }}>
              <b>排名判讀</b>：報酬率為各帳自其開局日起算，開局較晚的帳累積期間較短，排名僅供對照。最大回撤與總值曲線依每日快照計算，快照自開局日起累積；總值以即時行情重算，與快照曲線可能略有差異。各帳曲線共用同一縱軸尺度，虛線為開局
              NT$1,000,000。
            </p>
          </div>
        </details>
      </section>

      <div className="sim-toolbar" ref={toolbarRef}>
        {/* Functional group switcher: sticky under the top bar so
            it stays reachable while scrolling; horizontally
            scrollable on phones. The 顯示帳本 selector stays
            resident under it. */}
        <GroupBar
          groups={SIM_GROUPS}
          value={group}
          onSelect={selectGroup}
          ariaLabel="模擬交易頁分類"
          className="sim-groupbar"
        />
        <div className="sim-controls">
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              fontSize: 13.5,
              fontWeight: 700,
            }}
          >
            顯示帳本
            <select
              className="strat-select"
              aria-label="選擇要顯示的帳本"
              value={view}
              onChange={(e) => pickView(e.target.value)}
            >
              <option value="all">全部帳本（{accounts.length} 本）</option>
              {accounts.map((a) => (
                <option key={a.key} value={a.key}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {visited.has("compare") && (
        <div style={{ display: group === "compare" ? undefined : "none" }}>
      <section
        className="card report-anchor"
        id="sim-compare"
        aria-label="策略比較總表"
      >
        <h2>策略比較</h2>
        <p className="sub">
          依各帳自開局報酬率排名，點任一列看該帳本明細。規則細節見頁首「細則」。
        </p>
        {sim.isLoading ? (
          <p className="sub">帳本載入中…</p>
        ) : compare.length === 0 ? (
          <p className="sub">策略比較帳本尚未建立。</p>
        ) : (
          <table className="mini compare-table sim-compare-table">
            <thead>
              <tr>
                <th>名次</th>
                <th>策略帳本</th>
                <th>開局日／era</th>
                <th className="r">總值</th>
                <th className="r">報酬率</th>
                <th className="r">最大回撤</th>
                <th className="r">交易</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map((a, i) => (
                <tr
                  key={a.key}
                  onClick={() => openAccount(a.key)}
                  style={{
                    cursor: "pointer",
                    background:
                      view === a.key
                        ? "var(--surface-2, rgba(127,127,127,0.12))"
                        : undefined,
                  }}
                >
                  <td className="num compare-rank" data-label="名次">
                    {i + 1}
                  </td>
                  <td className="compare-name">
                    <b>{a.label}</b>
                    {/* 手機卡片版把開局日／era 縮在策略名下小字顯示，
                        桌機版仍看右邊的開局日欄（此 span 桌機隱藏）。 */}
                    <span className="compare-start-m num">
                      {a.startDate}・第 {a.era} 代
                      {majorityStartDate != null &&
                        a.startDate !== majorityStartDate &&
                        "・新開局，窗口不同不直接比較"}
                    </span>
                  </td>
                  <td className="compare-start" data-label="開局日／era">
                    <span className="num">{a.startDate}</span>・第 {a.era} 代
                    {majorityStartDate != null &&
                      a.startDate !== majorityStartDate && (
                        <span
                          style={{
                            display: "block",
                            fontSize: 12,
                            color: "var(--dim)",
                          }}
                        >
                          新開局，窗口不同不直接比較
                        </span>
                      )}
                  </td>
                  <td className="r num compare-total" data-label="總值">
                    {a.totalAssets != null ? fmtInt(a.totalAssets) : "部分缺報價"}
                  </td>
                  <td
                    className={`r num compare-ret ${chgCls(a.returnSinceStartPct)}`}
                    data-label="報酬率"
                  >
                    {fmtPct(a.returnSinceStartPct)}
                  </td>
                  <td className="r num compare-dd" data-label="最大回撤">
                    {a.maxDrawdownPct != null
                      ? fmtPct(a.maxDrawdownPct)
                      : "—"}
                  </td>
                  <td className="r num compare-trades" data-label="交易">
                    {a.tradeCount}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
        </div>
      )}


      {visited.has("templates") && (
        <div style={{ display: group === "templates" ? undefined : "none" }}>
          {visibleAccounts.length > 0 ? (
            visibleAccounts.map((a) => (
              <TemplateAccountDetail
                key={a.key}
                account={a}
                domain={domain}
              />
            ))
          ) : (
            <section className="card" aria-label="範本帳本">
              <h2>範本帳本</h2>
              <p style={{ fontSize: 14 }}>
                目前「顯示帳本」選的是{mantraLabel}，它的明細在「口訣帳本」分類；在上方改選一本範本帳或「全部帳本」，這裡就顯示範本帳明細。
              </p>
              <button
                type="button"
                className="btn"
                onClick={() => selectGroup("mantra")}
              >
                前往口訣帳本
              </button>
            </section>
          )}
        </div>
      )}

      {visited.has("mantra") && (
        <div style={{ display: group === "mantra" ? undefined : "none" }}>
      {showAccount("mantra") ? (
        <>
          <section
            className="card report-anchor"
            id="sim-mantra"
            aria-label={`${mantraLabel}說明`}
          >
            <h2>{mantraLabel}</h2>
            <p className="sub">
              {mantra ? (
                <>
                  自 <b>{mantra.startDate}</b> 以現金 NT$1,000,000、零持股開局（第{" "}
                  {mantra.era} 代），
                  {startsDiffer
                    ? "列入「策略比較」分類排名（各帳開局日不一致，窗口不同不直接比較）。"
                    : "與其他帳同一起跑點，列入「策略比較」分類排名。"}
                </>
              ) : (
                "列入「策略比較」分類排名。"
              )}
              交易規則：整張買賣、不買零股、當日買進當日不可賣、費用
              0、任選最多 10 檔（自選池為觀察名單，16
              檔核心以外）、換股須全賣；16
              檔核心建立部位後每檔至少保留 1 張。
            </p>
            {mantra && (
              <EquityCurve
                label={mantraLabel}
                curve={mantra.curve}
                domain={domain}
              />
            )}
            {mantra && (
              <RestartAccountButton
                accountKey="mantra"
                label={mantraLabel}
                era={mantra.era}
                startDate={mantra.startDate}
              />
            )}
          </section>
          <MantraLedgerDetail
            ledger={ledger}
            archiveCurve={
              archive ? (
                <EquityCurve
                  label="封存・舊口訣帳戶"
                  curve={archive.curve}
                />
              ) : undefined
            }
          />
        </>
      ) : (
        <section className="card" aria-label="口訣帳本">
          <h2>{mantraLabel}</h2>
          <p style={{ fontSize: 14 }}>
            目前「顯示帳本」選的是範本帳，它的明細在「範本帳本」分類；在上方改選
            {mantraLabel}或「全部帳本」，這裡就顯示口訣帳本明細。
          </p>
          <button
            type="button"
            className="btn"
            onClick={() => selectGroup("templates")}
          >
            前往範本帳本
          </button>
        </section>
      )}
        </div>
      )}
    </div>
  );
}
