// 持股 / 觀察名單 pages — split out of the Today page (2026-12-03)
// because 今日 had grown too long. The real-holdings overview moved
// here verbatim (both broker accounts, same totals, same change
// sorting; rows now also click through to the 專注 page like every
// other watchlist surface). The watchlist page lists the same 21
// 觀察股 with live quotes, the same
// 漲跌幅 sorting, and the same click-through to 專注. Today keeps
// only the overview content （大盤、國際指數、大盤預測、近期大事、
// 公告、板塊強弱、日報摘要）. The 股息入帳紀錄 card sits on the
// 持股 page below the real-holdings overview (moved off Today
// 2026-12-03, with the holdings it belongs to).

import { useMemo, useState } from "react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import { DividendRecordsCard } from "./dividends";
import {
REAL_HOLDINGS,
REAL_HOLDINGS_SECONDARY,
REAL_TOTAL_COST,
REAL_TOTAL_COST_SECONDARY,
SNAPSHOT_HOLDINGS,
US_WATCHLIST,
WATCHLIST,
} from "./data";
import {
HoldingsTable,
INTL_STATUS_LABEL,
InfoTip,
arrow,
chgCls,
fmtInt,
fmtPct,
fmtPrice,
fmtSigned,
isTwMarketOpen,
} from "./shared";

type Ledger = ApiResponse<typeof api, "getLedger">;
type Quote = Ledger["quotes"][number];
type RealTrade = ApiResponse<typeof api, "getRealTrades">["trades"][number];

/** Apply the user's manually entered trades on top of a
 *  opening portfolio position: buys add shares and re-weight the
 *  average cost; sells remove shares at the running average (an
 *  oversell flattens the position). Trades apply in date order. */
function adjustPosition(
  shares0: number,
  avg0: number,
  trades: RealTrade[],
): { shares: number; avgCost: number } {
  let shares = shares0;
  let cost = shares0 * avg0;
  const sorted = trades
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  for (const t of sorted) {
    if (t.side === "buy") {
      cost += t.shares * t.price;
      shares += t.shares;
    } else {
      const avg = shares > 0 ? cost / shares : 0;
      const sold = Math.min(t.shares, shares);
      cost -= sold * avg;
      shares -= sold;
      if (shares <= 0) {
        shares = 0;
        cost = 0;
      }
    }
  }
  return { shares, avgCost: shares > 0 ? cost / shares : 0 };
}
type UsStock = ApiResponse<typeof api, "getUsWatchlist">["stocks"][number];

// "2026-12-03T02:42:35.423Z" -> "12/3 10:42"（Asia/Taipei).
function fmtQuoteFetchedAt(iso: string | null): string {
  if (!iso) return "待更新";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "待更新";
  const parts = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

function quoteAgeLabel(iso: string | null, nowMs: number): string {
  if (!iso) return "尚無更新紀錄";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "尚無更新紀錄";
  const mins = Math.max(0, Math.floor((nowMs - t) / 60_000));
  if (mins < 1) return "剛剛更新";
  if (mins < 60) return `${mins} 分鐘前更新`;
  return `${Math.floor(mins / 60)} 小時前更新`;
}

// The quote toolbar atop the 持股 / 觀察名單 pages: when the
// displayed prices were last fetched (absolute + relative), the
// in-session auto-refresh note, and the page's own 更新行情
// button. Refresh failures are NOT repeated here — App shows the
// failure as an alert bar under the header; this bar's timestamp
// staying old is the visible proof the numbers did not move.
function QuoteBar({
  quoteFetchedAt,
  nowMs,
  refreshing,
  onRefresh,
}: {
  quoteFetchedAt: string | null;
  nowMs: number;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const marketOpen = isTwMarketOpen(new Date(nowMs));
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        flexWrap: "wrap",
        marginBottom: 12,
      }}
    >
      <p className="sub" style={{ margin: 0 }}>
        上次更新 {fmtQuoteFetchedAt(quoteFetchedAt)}・
        {quoteAgeLabel(quoteFetchedAt, nowMs)}
        {marketOpen ? "・盤中每 60 秒自動更新" : ""}
      </p>
      <button
        type="button"
        className="refresh-btn"
        disabled={refreshing}
        onClick={onRefresh}
        aria-label="更新行情"
      >
        {refreshing ? "更新中…" : "更新行情"}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 持股 page — the user's real brokerage holdings （主要帳戶 + 第二帳戶）
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 手動輸入 — the user's own quick-entry forms (added 2026-12-08):
// (a) a dividend receipt quick form (symbol / per-unit / units /
// ex-date / pay-date, with the gross and net amounts computed live
// from optional deduction lines) written through addDividendRecord,
// and (b) a real buy/sell trade form written through addRealTrade,
// whose records adjust the holdings overview above and are listed
// here with delete. The full notice-faithful dividend form stays in
// the 股息入帳紀錄 card below.
// ---------------------------------------------------------------------------

function ManualInputCard({ trades }: { trades: RealTrade[] }) {
  const queryClient = useQueryClient();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
  }).format(new Date());
  const round2 = (v: number) => Math.round(v * 100) / 100;

  // (a) Dividend quick form.
  const [dSymbol, setDSymbol] = useState("");
  const [dAccount, setDAccount] = useState("主要帳戶");
  const [dPerUnit, setDPerUnit] = useState("");
  const [dUnits, setDUnits] = useState("");
  const [dExDate, setDExDate] = useState("");
  const [dPayDate, setDPayDate] = useState("");
  const [dTax, setDTax] = useState("0");
  const [dNhi, setDNhi] = useState("0");
  const [dFee, setDFee] = useState("0");
  const [dError, setDError] = useState("");
  const [dMsg, setDMsg] = useState("");
  const dGross = (Number(dUnits) || 0) * (Number(dPerUnit) || 0);
  const dNet =
    dGross - (Number(dTax) || 0) - (Number(dNhi) || 0) - (Number(dFee) || 0);
  const divMut = useMutation({
    mutationFn: async () =>
      await api.addDividendRecord({
        symbol: dSymbol.trim(),
        account: dAccount,
        name: "",
        currency: "台幣",
        exDate: dExDate,
        payDate: dPayDate,
        units: Number(dUnits),
        perUnit: Number(dPerUnit),
        grossAmount: round2(dGross),
        taxWithheld: Number(dTax) || 0,
        nhiPremium: Number(dNhi) || 0,
        unclaimed: 0,
        fee: Number(dFee) || 0,
        netAmount: round2(dNet),
        paymentMethod: "",
        bankAccount: "",
        breakdown: [],
        source: "持股頁手動輸入（快速）",
        note: null,
      }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["dividend-records"] });
      setDMsg(r.message);
      setDError("");
      setDSymbol("");
      setDPerUnit("");
      setDUnits("");
      setDExDate("");
      setDPayDate("");
      setDTax("0");
      setDNhi("0");
      setDFee("0");
    },
    onError: () => setDError("新增失敗，請檢查各欄位內容後再試一次。"),
  });
  function submitDividend() {
    if (!dSymbol.trim()) return setDError("請填代號（例如 00878）。");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dExDate)) return setDError("請選擇除息日。");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dPayDate))
      return setDError("請選擇發放日。");
    if (!(Number(dUnits) > 0)) return setDError("「股數」需大於 0。");
    if (!(Number(dPerUnit) >= 0) || dPerUnit.trim() === "")
      return setDError("「每單位配息」請填 0 以上的數字。");
    if (dNet < 0)
      return setDError("扣項（稅／保費／匯費）合計超過分配總額，實收為負，請檢查。");
    setDError("");
    setDMsg("");
    divMut.mutate();
  }

  // (b) Buy/sell trade form.
  const [tAccount, setTAccount] = useState("主要帳戶");
  const [tSymbol, setTSymbol] = useState("");
  const [tName, setTName] = useState("");
  const [tSide, setTSide] = useState<"buy" | "sell">("buy");
  const [tShares, setTShares] = useState("");
  const [tPrice, setTPrice] = useState("");
  const [tDate, setTDate] = useState(today);
  const [tNote, setTNote] = useState("");
  const [tError, setTError] = useState("");
  const [tMsg, setTMsg] = useState("");
  const [confirmDelId, setConfirmDelId] = useState<number | null>(null);
  const tradeMut = useMutation({
    mutationFn: async () =>
      await api.addRealTrade({
        date: tDate,
        account: tAccount,
        symbol: tSymbol.trim(),
        name: tName.trim(),
        side: tSide,
        shares: Number(tShares),
        price: Number(tPrice),
        note: tNote.trim() ? tNote.trim() : null,
      }),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ["real-trades"] });
      setTMsg(r.message);
      setTError("");
      setTSymbol("");
      setTName("");
      setTShares("");
      setTPrice("");
      setTNote("");
    },
    onError: () => setTError("新增失敗，請檢查各欄位內容後再試一次。"),
  });
  const delMut = useMutation({
    mutationFn: async (id: number) => await api.deleteRealTrade({ id }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["real-trades"] });
      setConfirmDelId(null);
    },
    onError: () => setConfirmDelId(null),
  });
  function submitTrade() {
    if (!tSymbol.trim()) return setTError("請填代號（例如 0050）。");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tDate)) return setTError("請選擇交易日期。");
    if (!(Number(tShares) > 0) || !Number.isInteger(Number(tShares)))
      return setTError("「股數」請填正整數。");
    if (!(Number(tPrice) > 0)) return setTError("「價格」需大於 0。");
    setTError("");
    setTMsg("");
    tradeMut.mutate();
  }

  const accountSelect = (
    value: string,
    onChange: (v: string) => void,
    label: string,
  ) => (
    <label className="mf-field">
      <span>{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
      >
        <option value="主要帳戶">主要帳戶</option>
        <option value="第二帳戶">第二帳戶</option>
      </select>
    </label>
  );

  return (
    <section className="card" aria-label="手動輸入">
      <h2>
        手動輸入{" "}
        <span className="mode-badge real">持有・自行記錄</span>
        <InfoTip text="各帳戶的持股與交易分開記錄，行情隨報價更新。" />
      </h2>
      <div className="manual-grid">
        <div>
          <h3>股息入帳・快速新增</h3>
          <div className="mf-grid">
            <label className="mf-field">
              <span>代號</span>
              <input
                {...FIELDS.addDividendRecord.symbol}
                value={dSymbol}
                onChange={(e) => setDSymbol(e.target.value)}
                placeholder="00878"
              />
            </label>
            {accountSelect(dAccount, setDAccount, "帳戶（股息）")}
            <label className="mf-field">
              <span>每單位配息（元）</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.perUnit}
                value={dPerUnit}
                onChange={(e) => setDPerUnit(e.target.value)}
              />
            </label>
            <label className="mf-field">
              <span>股數（持有單位）</span>
              <input
                inputMode="numeric"
                {...FIELDS.addDividendRecord.units}
                value={dUnits}
                onChange={(e) => setDUnits(e.target.value)}
              />
            </label>
            <label className="mf-field">
              <span>除息日</span>
              <input
                {...FIELDS.addDividendRecord.exDate}
                type="date"
                value={dExDate}
                onChange={(e) => setDExDate(e.target.value)}
              />
            </label>
            <label className="mf-field">
              <span>發放日</span>
              <input
                {...FIELDS.addDividendRecord.payDate}
                type="date"
                value={dPayDate}
                onChange={(e) => setDPayDate(e.target.value)}
              />
            </label>
            <label className="mf-field">
              <span>扣繳稅額（可 0）</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.taxWithheld}
                value={dTax}
                onChange={(e) => setDTax(e.target.value)}
              />
            </label>
            <label className="mf-field">
              <span>二代健保補充保費（可 0）</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.nhiPremium}
                value={dNhi}
                onChange={(e) => setDNhi(e.target.value)}
              />
            </label>
            <label className="mf-field">
              <span>匯費（可 0）</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.fee}
                value={dFee}
                onChange={(e) => setDFee(e.target.value)}
              />
            </label>
          </div>
          <p className="mf-computed">
            分配總額 NT${fmtInt(round2(dGross))}・實收 NT$
            {fmtInt(round2(dNet))}
          </p>
          {dError && (
            <p className="sub" style={{ color: "var(--down)" }}>
              {dError}
            </p>
          )}
          {dMsg && <p className="sub">{dMsg}</p>}
          <button
            type="button"
            className="refresh-btn"
            onClick={submitDividend}
            disabled={divMut.isPending}
          >
            {divMut.isPending ? "新增中…" : "新增股息入帳"}
          </button>
        </div>
        <div>
          <h3>買進／賣出交易</h3>
          <div className="seg segwrap compact" role="group" aria-label="買賣別">
            <button
              type="button"
              className={tSide === "buy" ? "on" : ""}
              aria-pressed={tSide === "buy"}
              onClick={() => setTSide("buy")}
            >
              買進
            </button>
            <button
              type="button"
              className={tSide === "sell" ? "on" : ""}
              aria-pressed={tSide === "sell"}
              onClick={() => setTSide("sell")}
            >
              賣出
            </button>
          </div>
          <div className="mf-grid" style={{ marginTop: 10 }}>
            {accountSelect(tAccount, setTAccount, "帳戶（交易）")}
            <label className="mf-field">
              <span>代號</span>
              <input
                {...FIELDS.addRealTrade.symbol}
                value={tSymbol}
                onChange={(e) => setTSymbol(e.target.value)}
                placeholder="0050"
              />
            </label>
            <label className="mf-field">
              <span>名稱（可空）</span>
              <input
                {...FIELDS.addRealTrade.name}
                value={tName}
                onChange={(e) => setTName(e.target.value)}
              />
            </label>
            <label className="mf-field">
              <span>股數</span>
              <input
                inputMode="numeric"
                {...FIELDS.addRealTrade.shares}
                value={tShares}
                onChange={(e) => setTShares(e.target.value)}
              />
            </label>
            <label className="mf-field">
              <span>價格（元）</span>
              <input
                inputMode="decimal"
                {...FIELDS.addRealTrade.price}
                value={tPrice}
                onChange={(e) => setTPrice(e.target.value)}
              />
            </label>
            <label className="mf-field">
              <span>日期</span>
              <input
                {...FIELDS.addRealTrade.date}
                type="date"
                value={tDate}
                onChange={(e) => setTDate(e.target.value)}
              />
            </label>
            <label className="mf-field">
              <span>備註（可空）</span>
              <input
                {...FIELDS.addRealTrade.note}
                value={tNote}
                onChange={(e) => setTNote(e.target.value)}
              />
            </label>
          </div>
          <p className="mf-computed">
            交易金額 NT$
            {fmtInt(round2((Number(tShares) || 0) * (Number(tPrice) || 0)))}
            （手續費未計）
          </p>
          {tError && (
            <p className="sub" style={{ color: "var(--down)" }}>
              {tError}
            </p>
          )}
          {tMsg && <p className="sub">{tMsg}</p>}
          <button
            type="button"
            className="refresh-btn"
            onClick={submitTrade}
            disabled={tradeMut.isPending}
          >
            {tradeMut.isPending ? "記錄中…" : "記錄這筆交易"}
          </button>
        </div>
      </div>
      <h3 style={{ marginTop: 20 }}>我的交易紀錄</h3>
      {trades.length === 0 ? (
        <p className="sub">
          尚無自行記錄的交易。用上方表單記錄買進／賣出後，會列在這裡並調整持股總覽。
        </p>
      ) : (
        <table className="mini">
          <thead>
            <tr>
              <th>日期</th>
              <th>帳戶</th>
              <th>代號</th>
              <th>買賣</th>
              <th>股數</th>
              <th>價格</th>
              <th>金額</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {trades.map((t) => (
              <tr key={t.id}>
                <td>{t.date}</td>
                <td>{t.account}</td>
                <td>
                  {t.symbol}
                  {t.name ? ` ${t.name}` : ""}
                </td>
                <td>
                  <span className={t.side === "buy" ? "up-t" : "down-t"}>
                    {t.side === "buy" ? "買進" : "賣出"}
                  </span>
                </td>
                <td className="num">{fmtInt(t.shares)}</td>
                <td className="num">{fmtPrice(t.price)}</td>
                <td className="num">{fmtInt(t.amount)}</td>
                <td>
                  {confirmDelId === t.id ? (
                    <>
                      <button
                        type="button"
                        className="refresh-btn"
                        onClick={() => delMut.mutate(t.id)}
                        disabled={delMut.isPending}
                      >
                        確認刪除
                      </button>{" "}
                      <button
                        type="button"
                        className="refresh-btn"
                        onClick={() => setConfirmDelId(null)}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="refresh-btn"
                      onClick={() => setConfirmDelId(t.id)}
                      aria-label={`刪除 ${t.date} ${t.symbol} 交易紀錄`}
                    >
                      刪除
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function HoldingsPage({
  ledger,
  refreshing,
  quoteFetchedAt,
  nowMs,
  onRefresh,
  onGoFocus,
}: {
  ledger: Ledger | undefined;
  /** True while a manual quote refresh is in flight: values stay on
   *  screen under a dim, exactly as the section behaved on Today. */
  refreshing: boolean;
  /** When the quote snapshots were last fetched (data-status). */
  quoteFetchedAt: string | null;
  /** Ticking clock from App, for the 上次更新 relative label. */
  nowMs: number;
  onRefresh: () => void;
  onGoFocus: (code: string) => void;
}) {
  const quotesBySymbol = useMemo(() => {
    const map = new Map<string, Quote>();
    for (const q of ledger?.quotes ?? []) map.set(q.symbol, q);
    return map;
  }, [ledger]);

  // The user's manually entered real trades （手動輸入 card below):
  // applied on top of the screenshot positions, per account.
  const tradesQ = useQuery({
    queryKey: ["real-trades"],
    queryFn: () => api.getRealTrades({}),
    staleTime: 60 * 1000,
  });
  const realTrades = tradesQ.data?.trades ?? [];
  const tradesFor = (account: string, symbol: string) =>
    realTrades.filter((t) => t.account === account && t.symbol === symbol);

  const idx = ledger?.indexQuote ?? null;
  const live = idx != null;
  const index = {
    tradeDate: idx?.tradeDate ?? "",
    tradeTime: idx?.tradeTime ?? "",
  };

  // Real holdings: the user's own brokerage positions (shares +
  // average cost from configured opening positions). Market
  // value and per-stock unrealized P/L are computed from the live
  // quote on every render, so they move with the live prices. This
  // is separate from the mantra simulation ledger on the 成績 page.
  const holdingsBase = SNAPSHOT_HOLDINGS.map((h) => {
    const q = quotesBySymbol.get(h.code);
    const real = REAL_HOLDINGS[h.code];
    const adj = adjustPosition(
      real?.shares ?? 0,
      real?.avgCost ?? 0,
      tradesFor("主要帳戶", h.code),
    );
    const shares = adj.shares;
    const avgCost = adj.avgCost;
    const cost = shares * avgCost;
    const mv = q?.latest != null ? shares * q.latest : null;
    const pnl = mv != null ? mv - cost : null;
    const pnlPct = pnl != null && cost > 0 ? (pnl / cost) * 100 : null;
    return {
      ...h,
      close: q?.latest ?? null,
      chg: q?.changePct ?? null,
      // The price's own data timestamp, shown on the row when the
      // quote is from an earlier session than the index quote (the
      // server now returns the newest non-null price, so a missing
      // live price surfaces as the last real price + its time,
      // never as a blank).
      quoteDate: q?.tradeDate ?? "",
      quoteTime: q?.tradeTime ?? "",
      shares,
      avgCost,
      cost,
      mv,
      pnl,
      pnlPct,
    };
  });
  // Symbols that exist only through manual trades (not in the
  // screenshot list) join the table as their own rows.
  const extraTwSymbols = [
    ...new Set(
      realTrades
        .filter((t) => t.account === "主要帳戶")
        .map((t) => t.symbol),
    ),
  ].filter((sym) => !SNAPSHOT_HOLDINGS.some((h) => h.code === sym));
  const extraTwRows = extraTwSymbols.map((sym) => {
    const q = quotesBySymbol.get(sym);
    const adj = adjustPosition(0, 0, tradesFor("主要帳戶", sym));
    const cost = adj.shares * adj.avgCost;
    const mv = q?.latest != null ? adj.shares * q.latest : null;
    const pnl = mv != null ? mv - cost : null;
    return {
      code: sym,
      name:
        realTrades.find((t) => t.symbol === sym && t.name)?.name ?? sym,
      cat: "手動新增",
      close: q?.latest ?? null,
      chg: q?.changePct ?? null,
      quoteDate: q?.tradeDate ?? "",
      quoteTime: q?.tradeTime ?? "",
      shares: adj.shares,
      avgCost: adj.avgCost,
      cost,
      mv,
      pnl,
      pnlPct: pnl != null && cost > 0 ? (pnl / cost) * 100 : null,
    };
  });
  const holdings = [...holdingsBase, ...extraTwRows];
  // When manual trades exist for this account, the position costs
  // are the trades-adjusted sums; otherwise the opening portfolio's
  // authoritative total cost stands.
  const twHasTrades = realTrades.some((t) => t.account === "主要帳戶");
  const twFullCost = twHasTrades
    ? holdings.reduce((s, h) => s + h.cost, 0)
    : REAL_TOTAL_COST;
  const quotedCount = holdings.filter((h) => h.mv != null).length;
  const missingCount = holdings.length - quotedCount;
  const allQuoted = missingCount === 0;
  // Partial totals: sum the stocks that DO have a price and say so.
  // The old all-or-nothing gate blanked the whole block whenever a
  // single quote flickered out. P/L for a partial set is computed
  // against those same stocks' own cost sum — never against the
  // full REAL_TOTAL_COST, which would silently mix missing stocks'
  // cost into the figure.
  const totalMV =
    quotedCount > 0
      ? holdings.reduce((s, h) => s + (h.mv ?? 0), 0)
      : null;
  const quotedCost = holdings.reduce(
    (s, h) => s + (h.mv != null ? h.cost : 0),
    0,
  );
  // Headline unrealized P/L uses the opening portfolio's
  // authoritative total cost (see REAL_TOTAL_COST in data.ts) when
  // all 16 are quoted; a partial set uses its own cost sum.
  const totalPnl =
    totalMV != null
      ? totalMV - (allQuoted ? twFullCost : quotedCost)
      : null;
  const totalPnlPct =
    totalPnl != null
      ? (totalPnl / (allQuoted ? twFullCost : quotedCost)) * 100
      : null;
  const totalShares = holdings.reduce((s, h) => s + h.shares, 0);

  // Value secondary account positions separately.
  // main account — live quote × its OWN shares and average cost —
  // but kept as a fully separate block: its rows, subtotal and P/L
  // never enter the 主要帳戶 totals above, and the two accounts'
  // average costs for the same code (0056 / 00687B / 00878 /
  // 00919 are held in both) are never blended.
  const secondaryBase = Object.entries(REAL_HOLDINGS_SECONDARY).map(
    ([code, real]) => {
      const snap = SNAPSHOT_HOLDINGS.find((h) => h.code === code);
      const q = quotesBySymbol.get(code);
      const adj = adjustPosition(
        real.shares,
        real.avgCost,
        tradesFor("第二帳戶", code),
      );
      const cost = adj.shares * adj.avgCost;
      const mv = q?.latest != null ? adj.shares * q.latest : null;
      const pnl = mv != null ? mv - cost : null;
      const pnlPct = pnl != null && cost > 0 ? (pnl / cost) * 100 : null;
      return {
        code,
        name: snap?.name ?? code,
        cat: snap?.cat ?? "",
        shares: adj.shares,
        avgCost: adj.avgCost,
        cost,
        close: q?.latest ?? null,
        chg: q?.changePct ?? null,
        quoteDate: q?.tradeDate ?? "",
        quoteTime: q?.tradeTime ?? "",
        mv,
        pnl,
        pnlPct,
      };
    },
  );
  const extraSecondarySymbols = [
    ...new Set(
      realTrades
        .filter((t) => t.account === "第二帳戶")
        .map((t) => t.symbol),
    ),
  ].filter((sym) => !(sym in REAL_HOLDINGS_SECONDARY));
  const secondaryHoldings = [
    ...secondaryBase,
    ...extraSecondarySymbols.map((sym) => {
      const snap = SNAPSHOT_HOLDINGS.find((h) => h.code === sym);
      const q = quotesBySymbol.get(sym);
      const adj = adjustPosition(0, 0, tradesFor("第二帳戶", sym));
      const cost = adj.shares * adj.avgCost;
      const mv = q?.latest != null ? adj.shares * q.latest : null;
      const pnl = mv != null ? mv - cost : null;
      return {
        code: sym,
        name:
          snap?.name ??
          realTrades.find((t) => t.symbol === sym && t.name)?.name ??
          sym,
        cat: snap?.cat ?? "手動新增",
        shares: adj.shares,
        avgCost: adj.avgCost,
        cost,
        close: q?.latest ?? null,
        chg: q?.changePct ?? null,
        quoteDate: q?.tradeDate ?? "",
        quoteTime: q?.tradeTime ?? "",
        mv,
        pnl,
        pnlPct: pnl != null && cost > 0 ? (pnl / cost) * 100 : null,
      };
    }),
  ];
  const secondaryHasTrades = realTrades.some((t) => t.account === "第二帳戶");
  const secondaryFullCost = secondaryHasTrades
    ? secondaryHoldings.reduce((s, h) => s + h.cost, 0)
    : REAL_TOTAL_COST_SECONDARY;
  const secondaryQuotedCount = secondaryHoldings.filter((h) => h.mv != null).length;
  const secondaryMissingCount = secondaryHoldings.length - secondaryQuotedCount;
  const secondaryAllQuoted = secondaryMissingCount === 0;
  const secondaryTotalMV =
    secondaryQuotedCount > 0
      ? secondaryHoldings.reduce((s, h) => s + (h.mv ?? 0), 0)
      : null;
  const secondaryQuotedCost = secondaryHoldings.reduce(
    (s, h) => s + (h.mv != null ? h.cost : 0),
    0,
  );
  const secondaryTotalPnl =
    secondaryTotalMV != null
      ? secondaryTotalMV - (secondaryAllQuoted ? secondaryFullCost : secondaryQuotedCost)
      : null;
  const secondaryTotalPnlPct =
    secondaryTotalPnl != null
      ? (secondaryTotalPnl / (secondaryAllQuoted ? secondaryFullCost : secondaryQuotedCost)) * 100
      : null;
  const secondaryTotalShares = secondaryHoldings.reduce((s, h) => s + h.shares, 0);

  const heldChgs = holdings
    .map((h) => h.chg)
    .filter((c): c is number => c != null);
  const heldUp = heldChgs.filter((c) => c > 0).length;
  const heldDown = heldChgs.filter((c) => c < 0).length;
  const heldAvg =
    heldChgs.length > 0
      ? heldChgs.reduce((s, c) => s + c, 0) / heldChgs.length
      : null;
  const heldBest = holdings.reduce<(typeof holdings)[number] | null>(
    (best, h) =>
      h.chg != null && (best == null || (best.chg ?? -Infinity) < h.chg)
        ? h
        : best,
    null,
  );

  // The holdings table itself sorts by daily change (the old
  // 漲幅／跌幅 Top 10 cards were just this table re-sorted twice).
  const [holdSort, setHoldSort] = useState<"default" | "desc" | "asc">(
    "default",
  );
  const visibleHoldings =
    holdSort === "default"
      ? holdings
      : holdings
          .slice()
          .sort((a, b) =>
            holdSort === "desc"
              ? (b.chg ?? -Infinity) - (a.chg ?? -Infinity)
              : (a.chg ?? Infinity) - (b.chg ?? Infinity),
          );
  // The 第二帳戶 block follows the same sort choice as the main table.
  const visibleSecondaryHoldings =
    holdSort === "default"
      ? secondaryHoldings
      : secondaryHoldings
          .slice()
          .sort((a, b) =>
            holdSort === "desc"
              ? (b.chg ?? -Infinity) - (a.chg ?? -Infinity)
              : (a.chg ?? Infinity) - (b.chg ?? Infinity),
          );

  return (
    <div className="wrap">
      <div
        aria-busy={refreshing}
        style={
          refreshing
            ? { opacity: 0.72, transition: "opacity .2s" }
            : { transition: "opacity .2s" }
        }
      >
      <QuoteBar
        quoteFetchedAt={quoteFetchedAt}
        nowMs={nowMs}
        refreshing={refreshing}
        onRefresh={onRefresh}
      />
      {/* Holdings overview by account. */}
      <section className="card" id="holdings" aria-label="我的持有總覽">
        <h2>
          我的持有總覽{" "}
          <span className="mode-badge real">持有・券商部位</span>
          <InfoTip text="各帳戶的持股與交易分開記錄，行情隨報價更新。" />
        </h2>
        <h3 style={{ marginTop: 12 }}>
          主要帳戶（主帳戶）・{holdings.length} 檔
        </h3>
        <div className="hero" style={{ margin: "10px 0 14px" }}>
          <div className="hero-grid">
            <div>
              <div className="lab">主要帳戶總市值（元）</div>
              <div className="big">
                {totalMV != null ? fmtInt(totalMV) : "—"}
              </div>
              <div className="note">
                {allQuoted
                  ? `${holdings.length} 檔股數 × ${live ? "即時價" : "最新價"}加總`
                  : totalMV != null
                    ? `已取得 ${quotedCount}/${holdings.length} 檔加總・缺 ${missingCount} 檔未計入`
                    : `行情待更新（已取得 ${quotedCount}/${holdings.length} 檔）`}
              </div>
            </div>
            <div>
              <div className="lab">主要帳戶未實現損益（元）</div>
              <div className="big">
                <span className={chgCls(totalPnl)}>
                  {totalPnl != null ? fmtSigned(totalPnl) : "—"}
                </span>
              </div>
              <div className="note">
                {allQuoted
                  ? `總市值 − 總成本 NT$${fmtInt(twFullCost)}・${fmtPct(totalPnlPct)}`
                  : totalPnl != null
                    ? `已取得 ${quotedCount} 檔市值 − 其成本 NT$${fmtInt(quotedCost)}・${fmtPct(totalPnlPct)}（缺 ${missingCount} 檔未計入）`
                    : `總市值 − 總成本 NT$${fmtInt(twFullCost)}・${fmtPct(totalPnlPct)}`}
              </div>
            </div>
            <div>
              <div className="lab">今日最強持股（主要帳戶）</div>
              <div className="big" style={{ fontSize: 20 }}>
                {heldBest ? `${heldBest.name} ${fmtPct(heldBest.chg)}` : "—"}
              </div>
              <div className="note">
                今日上漲 {heldChgs.length ? heldUp : "—"} 檔・下跌{" "}
                {heldChgs.length ? heldDown : "—"} 檔・16 檔平均{" "}
                {fmtPct(heldAvg)}
              </div>
            </div>
          </div>
        </div>
        <div className="seg segwrap compact" role="group" aria-label="持股排序">
          <button
            type="button"
            className={holdSort === "desc" ? "on" : ""}
            aria-pressed={holdSort === "desc"}
            onClick={() => setHoldSort("desc")}
          >
            漲跌幅 高→低
          </button>
          <button
            type="button"
            className={holdSort === "asc" ? "on" : ""}
            aria-pressed={holdSort === "asc"}
            onClick={() => setHoldSort("asc")}
          >
            漲跌幅 低→高
          </button>
        </div>
        <HoldingsTable
          mode="real"
          onPick={onGoFocus}
          priceLabel={live ? "最新價" : "收盤價"}
          rows={visibleHoldings.map((h) => ({
            code: h.code,
            name: h.name,
            cat: h.cat,
            shares: h.shares,
            avgCost: h.avgCost,
            price: h.close,
            // When this row's price is from an earlier session
            // than the index quote, label it with its own data
            // time instead of letting it pass as a live price.
            priceNote:
              h.close != null &&
              h.quoteDate !== "" &&
              index.tradeDate !== "" &&
              h.quoteDate < index.tradeDate
                ? `${h.quoteDate.slice(5).replace("-", "/")} ${h.quoteTime.slice(0, 5)}・上一筆`
                : null,
            chg: h.chg,
            mv: h.mv,
            pnl: h.pnl,
            pnlPct: h.pnlPct,
          }))}
          footer={
            <tfoot>
              <tr>
                <td>
                  {allQuoted
                    ? "合計・主要帳戶（" + holdings.length + " 檔）"
                    : `合計・主要帳戶（已取得 ${quotedCount}/${holdings.length} 檔）`}
                </td>
                <td className="hide-m">—</td>
                <td className="r num">{fmtInt(totalShares)}</td>
                <td className="r hide-m">—</td>
                <td className="r">—</td>
                <td className="r hide-m">—</td>
                <td className="r num">
                  {totalMV != null ? fmtInt(totalMV) : "—"}
                </td>
                <td className={`r num ${chgCls(totalPnl)}`}>
                  {totalPnl != null ? fmtSigned(totalPnl) : "—"}
                </td>
              </tr>
            </tfoot>
          }
        />

        {/* Secondary account overview. */}
        <div
          style={{
            marginTop: 26,
            paddingTop: 18,
            borderTop: "2px solid var(--border)",
          }}
        >
          <h3>
            第二帳戶・{secondaryHoldings.length} 檔{" "}
            <span className="mode-badge real">持有・第二帳戶</span>
            <InfoTip text="各帳戶的持股與交易分開記錄，行情隨報價更新。" />
          </h3>
          <p className="sub">
            股數與平均成本為第二帳戶自己的數字，與主要帳戶分開記；下方合計只計這 {secondaryHoldings.length} 檔。
          </p>
          <div className="sim-grid" style={{ margin: "10px 0 14px" }}>
            <div className="pf-box">
              <div className="lab">第二帳戶總市值（元）</div>
              <div className="val num">
                {secondaryTotalMV != null ? fmtInt(secondaryTotalMV) : "—"}
              </div>
              <div className="note">
                {secondaryAllQuoted
                  ? `${secondaryHoldings.length} 檔股數 × ${live ? "即時價" : "最新價"}加總`
                  : secondaryTotalMV != null
                    ? `已取得 ${secondaryQuotedCount}/${secondaryHoldings.length} 檔加總・缺 ${secondaryMissingCount} 檔未計入`
                    : `行情待更新（已取得 ${secondaryQuotedCount}/${secondaryHoldings.length} 檔）`}
              </div>
            </div>
            <div className="pf-box">
              <div className="lab">第二帳戶未實現損益（元）</div>
              <div className={`val num ${chgCls(secondaryTotalPnl)}`}>
                {secondaryTotalPnl != null ? fmtSigned(secondaryTotalPnl) : "—"}
              </div>
              <div className="note">
                {secondaryAllQuoted
                  ? `總市值 − 總成本 NT$${fmtInt(secondaryFullCost)}・${fmtPct(secondaryTotalPnlPct)}`
                  : secondaryTotalPnl != null
                    ? `已取得 ${secondaryQuotedCount} 檔市值 − 其成本 NT$${fmtInt(secondaryQuotedCost)}・${fmtPct(secondaryTotalPnlPct)}（缺 ${secondaryMissingCount} 檔未計入）`
                    : `總市值 − 總成本 NT$${fmtInt(secondaryFullCost)}・${fmtPct(secondaryTotalPnlPct)}`}
              </div>
            </div>
            <div className="pf-box">
              <div className="lab">第二帳戶總成本（元）</div>
              <div className="val num">{fmtInt(secondaryFullCost)}</div>
              <div className="note">
                {secondaryHoldings.length} 檔合計 {fmtInt(secondaryTotalShares)} 股・股數 × 各自平均成本
              </div>
            </div>
          </div>
          <HoldingsTable
            mode="real"
            onPick={onGoFocus}
            priceLabel={live ? "最新價" : "收盤價"}
            rows={visibleSecondaryHoldings.map((h) => ({
              code: h.code,
              name: h.name,
              cat: h.cat,
              shares: h.shares,
              avgCost: h.avgCost,
              price: h.close,
              priceNote:
                h.close != null &&
                h.quoteDate !== "" &&
                index.tradeDate !== "" &&
                h.quoteDate < index.tradeDate
                  ? `${h.quoteDate.slice(5).replace("-", "/")} ${h.quoteTime.slice(0, 5)}・上一筆`
                  : null,
              chg: h.chg,
              mv: h.mv,
              pnl: h.pnl,
              pnlPct: h.pnlPct,
            }))}
            footer={
              <tfoot>
                <tr>
                  <td>
                    {secondaryAllQuoted
                      ? "合計・第二帳戶（" + secondaryHoldings.length + " 檔）"
                      : `合計・第二帳戶（已取得 ${secondaryQuotedCount}/${secondaryHoldings.length} 檔）`}
                  </td>
                  <td className="hide-m">—</td>
                  <td className="r num">{fmtInt(secondaryTotalShares)}</td>
                  <td className="r hide-m">—</td>
                  <td className="r">—</td>
                  <td className="r hide-m">—</td>
                  <td className="r num">
                    {secondaryTotalMV != null ? fmtInt(secondaryTotalMV) : "—"}
                  </td>
                  <td className={`r num ${chgCls(secondaryTotalPnl)}`}>
                    {secondaryTotalPnl != null ? fmtSigned(secondaryTotalPnl) : "—"}
                  </td>
                </tr>
              </tfoot>
            }
          />
          <p className="sub" style={{ marginTop: 8 }}>
            此合計為第二帳戶小計，未併入上方主要帳戶的總市值與未實現損益。
          </p>
        </div>
      </section>

      {/* Manual entry — the user's own quick forms (dividend
          quick-add + real buy/sell trades) and the trade list. */}
      <ManualInputCard trades={realTrades} />

      {/* Real dividend receipts — the user's own distribution
          notices, recorded verbatim (see dividends.tsx). Lives on
          the 持股 page below the real-holdings overview it belongs
          to (moved off the Today page 2026-12-03); the calendar's
          ex-dividend forecasts stay on the 行事曆 page and are
          never mixed into these totals. */}
      <DividendRecordsCard />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 觀察名單 page — the 32-stock watchlist
// ---------------------------------------------------------------------------

export function WatchlistPage({
  ledger,
  refreshing,
  quoteFetchedAt,
  nowMs,
  onRefresh,
  onGoFocus,
}: {
  ledger: Ledger | undefined;
  refreshing: boolean;
  /** When the quote snapshots were last fetched (data-status). */
  quoteFetchedAt: string | null;
  /** Ticking clock from App, for the 上次更新 relative label. */
  nowMs: number;
  onRefresh: () => void;
  onGoFocus: (code: string) => void;
}) {
  const quotesBySymbol = useMemo(() => {
    const map = new Map<string, Quote>();
    for (const q of ledger?.quotes ?? []) map.set(q.symbol, q);
    return map;
  }, [ledger]);

  // US watchlist quotes (display only): Yahoo Finance daily bars via
  // getUsWatchlist, USD. Kept on its own query — never merged into
  // the Taiwan quotes above. Refetches every 15 minutes while the
  // page is open, like the international-indices card.
  const usQuery = useQuery({
    queryKey: ["usWatchlist"],
    queryFn: () => api.getUsWatchlist({}),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
    refetchInterval: 15 * 60 * 1000,
  });
  const usBySymbol = useMemo(() => {
    const map = new Map<string, UsStock>();
    for (const s of usQuery.data?.stocks ?? []) map.set(s.symbol, s);
    return map;
  }, [usQuery.data]);

  const idx = ledger?.indexQuote ?? null;
  const live = idx != null;
  const indexTradeDate = idx?.tradeDate ?? "";

  // One row per watchlist stock (32 since 2026-12-03): live price /
  // change from the same MIS quotes the rest of the site uses; a
  // missing quote shows — with the row kept (never a frozen snapshot
  // value). isHeld marks the sample research symbols; the other 16 are 觀察 only, exactly as the 專注 page
  // labels them.
  const rows = WATCHLIST.map((w) => {
    const q = quotesBySymbol.get(w.code);
    const snap = SNAPSHOT_HOLDINGS.find((h) => h.code === w.code);
    return {
      code: w.code,
      name: w.name,
      cat: snap?.cat ?? w.cat ?? "個股",
      price: q?.latest ?? null,
      chg: q?.changePct ?? null,
      priceNote:
        q?.latest != null &&
        q.tradeDate !== "" &&
        indexTradeDate !== "" &&
        q.tradeDate < indexTradeDate
          ? `${q.tradeDate.slice(5).replace("-", "/")} ${q.tradeTime.slice(0, 5)}・上一筆`
          : null,
      isHeld:
        REAL_HOLDINGS[w.code] != null || REAL_HOLDINGS_SECONDARY[w.code] != null,
    };
  });

  // Same sorting control as the 持股 tables: default watchlist
  // order, or by daily change high→low / low→high.
  const [sort, setSort] = useState<"default" | "desc" | "asc">("default");
  const visible =
    sort === "default"
      ? rows
      : rows
          .slice()
          .sort((a, b) =>
            sort === "desc"
              ? (b.chg ?? -Infinity) - (a.chg ?? -Infinity)
              : (a.chg ?? Infinity) - (b.chg ?? Infinity),
          );

  // US rows: the 11 names always render (a missing quote shows —
  // with the row kept, same rule as the Taiwan table); the page's
  // 漲跌幅 sort applies to this block too.
  const usRows = US_WATCHLIST.map((w) => {
    const q = usBySymbol.get(w.code);
    return {
      code: w.code,
      name: w.name,
      cat: w.cat,
      price: q?.close ?? null,
      chg: q?.changePct ?? null,
      date: q?.date ?? "",
      statusLabel: q ? INTL_STATUS_LABEL[q.status] : null,
    };
  });
  const usVisible =
    sort === "default"
      ? usRows
      : usRows
          .slice()
          .sort((a, b) =>
            sort === "desc"
              ? (b.chg ?? -Infinity) - (a.chg ?? -Infinity)
              : (a.chg ?? Infinity) - (b.chg ?? Infinity),
          );
  const usLoading = usQuery.isLoading && usQuery.data == null;
  const usMissing = !usLoading && (usQuery.data?.stocks.length ?? 0) === 0;

  return (
    <div className="wrap">
      <div
        aria-busy={refreshing}
        style={
          refreshing
            ? { opacity: 0.72, transition: "opacity .2s" }
            : { transition: "opacity .2s" }
        }
      >
        <QuoteBar
          quoteFetchedAt={quoteFetchedAt}
          nowMs={nowMs}
          refreshing={refreshing}
          onRefresh={onRefresh}
        />
        <section className="card" aria-label="觀察名單">
          <h2>
            觀察名單{" "}
            <span className="mode-badge real">32 檔觀察股</span>
            <InfoTip text="各帳戶的持股與交易分開記錄，行情隨報價更新。" />
          </h2>
          <p className="sub">
            研究清單・最新價與漲跌幅隨即時行情更新・點股票前往專注頁
          </p>
          <div
            className="seg segwrap compact"
            role="group"
            aria-label="觀察名單排序"
          >
            <button
              type="button"
              className={sort === "desc" ? "on" : ""}
              aria-pressed={sort === "desc"}
              onClick={() => setSort("desc")}
            >
              漲跌幅 高→低
            </button>
            <button
              type="button"
              className={sort === "asc" ? "on" : ""}
              aria-pressed={sort === "asc"}
              onClick={() => setSort("asc")}
            >
              漲跌幅 低→高
            </button>
          </div>
          <table className="hold">
            <thead className="band-real">
              <tr>
                <th>代號／名稱</th>
                <th className="hide-m">類別</th>
                <th className="r">{live ? "最新價" : "收盤價"}</th>
                <th className="r">漲跌幅</th>
                <th className="r">狀態</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.code}>
                  <td>
                    <button
                      type="button"
                      className="stock-link"
                      aria-label={`${r.code} ${r.name}・在專注頁開啟`}
                      onClick={() => onGoFocus(r.code)}
                    >
                      <span className="num">{r.code}</span>　{r.name}
                    </button>
                  </td>
                  <td className="hide-m">{r.cat}</td>
                  <td className="r num">
                    {r.price != null ? fmtPrice(r.price) : "—"}
                    {r.priceNote ? (
                      <span
                        style={{
                          display: "block",
                          fontSize: 11.5,
                          fontWeight: 400,
                        }}
                      >
                        {r.priceNote}
                      </span>
                    ) : null}
                  </td>
                  <td className={`r num ${chgCls(r.chg)}`}>
                    {arrow(r.chg)}
                    {fmtPct(r.chg ?? null)}
                  </td>
                  <td className="r">
                    {r.isHeld ? (
                      <span className="tag ok">持有</span>
                    ) : (
                      <span className="tag mid">觀察</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {/* US watchlist (added 2026-12-08): 11 US-listed names,
            quote display only — Yahoo Finance daily bars in USD,
            the same source as the international indices. Not part
            of the Taiwan watchlist: no focus click-through, no
            mantra / sim / strategy scope. */}
        <section className="card" aria-label="美股觀察名單">
          <h2>
            美股觀察{" "}
            <span className="mode-badge real">11 檔・美元計價</span>
            <InfoTip text="11 檔美股觀察股（2026-12-08 加入）：NVIDIA 輝達、Alphabet（Google）、高通 Qualcomm、微軟 Microsoft、蘋果 Apple、亞馬遜 Amazon、Meta、特斯拉 Tesla、超微 AMD、博通 Broadcom、台積電 ADR。報價來源 Yahoo Finance 日線（與國際指數同一來源），價格為美元；狀態依美東時間判斷（上一交易日收盤／盤中暫值／當日收盤）。僅供觀察報價，不進模擬交易、口訣組合與專注頁；台股 32 檔觀察名單與 21 檔可交易範圍不變。頁面開啟時每 15 分鐘自動更新。" />
          </h2>
          <p className="sub">
            美股 11 檔・最新價為美元・資料日期與狀態依美東時間標示
          </p>
          {usLoading ? (
            <p style={{ fontSize: 14 }}>美股報價載入中…</p>
          ) : (
            <table className="hold">
              <thead className="band-real">
                <tr>
                  <th>代號／名稱</th>
                  <th className="hide-m">類別</th>
                  <th className="r">最新價（US$）</th>
                  <th className="r">漲跌幅</th>
                  <th className="r">狀態</th>
                </tr>
              </thead>
              <tbody>
                {usVisible.map((r) => (
                  <tr key={r.code}>
                    <td>
                      <span className="num">{r.code}</span>　{r.name}
                    </td>
                    <td className="hide-m">{r.cat}</td>
                    <td className="r num">
                      {r.price != null ? fmtPrice(r.price) : "—"}
                    </td>
                    <td className={`r num ${chgCls(r.chg)}`}>
                      {arrow(r.chg)}
                      {fmtPct(r.chg ?? null)}
                    </td>
                    <td className="r">
                      {r.statusLabel ? (
                        <span className="tag mid">{r.statusLabel}</span>
                      ) : (
                        "—"
                      )}
                      {r.date ? (
                        <span
                          style={{
                            display: "block",
                            fontSize: 11.5,
                            fontWeight: 400,
                          }}
                        >
                          {r.date.slice(5).replace("-", "/")}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {usMissing ? (
            <p className="sub" style={{ marginTop: 8 }}>
              美股報價暫時無法取得（Yahoo Finance 無回應），稍後會自動再試。
            </p>
          ) : null}
        </section>
      </div>
    </div>
  );
}
