// 股息現金流 (2026-12-25, user request 第一批＋第二批一起做；
// 同日後續改定兩帳戶分開計：自有／帳號二／合計切換，預設合計；另加進階資料（第三方）
// 區塊).
// Lives in the 持股 page's 股息 group as four sub-tabs (one group
// at a time, same rule as the rest of the page): 入帳月曆 /
// 占比與配息歷史 / 進階資料（第三方） / 入帳紀錄 (the existing
// DividendRecordsCard, unchanged by the account switch). All
// figures come from getDividendCashflow, which returns the three
// account views computed server-side in one response, so switching
// accounts re-renders instantly with no refetch; announced,
// announced-but-payment-date-pending and history-based estimates
// are always shown and totalled separately in every view.

import { useMemo, useState } from "react";
import { ACCOUNT_1_MAIN_LABEL, ACCOUNT_2_SECOND_LABEL, CARE_ACCOUNT_LABEL, CARE_FUND_LABEL, OWN_ACCOUNT_LABEL, CARE_SHARES_LABEL } from "./account-labels";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { DividendRecordsCard } from "./dividends";
import { WeightPie, groupedSlices, type PieSlice } from "./etf-detail";
import { GroupBar, InfoTip, fmtInt, fmtSigned } from "./shared";
import { STALE, qk } from "./query-keys";

type Cashflow = ApiResponse<typeof api, "getDividendCashflow">;
type CashView = Cashflow["views"]["combined"];
type CashEvent = CashView["months"][number]["events"][number];
type Holding = CashView["holdings"][number];
type AccountKey = CashView["account"];

const ACCOUNTS: Array<{ key: AccountKey; label: string; sub: string }> = [
  { key: "combined", label: "合計", sub: "兩帳戶・預設" },
  { key: "account1", label: "自有", sub: ACCOUNT_1_MAIN_LABEL },
  { key: "account2", label: CARE_FUND_LABEL, sub: ACCOUNT_2_SECOND_LABEL },
];

const SHARES_LABEL: Record<AccountKey, string> = {
  combined: "合計股數",
  account1: "自有股數",
  account2: CARE_SHARES_LABEL,
};

const TABS = [
  { key: "calendar", label: "月曆" },
  { key: "share", label: "占比與歷史" },
  { key: "advanced", label: "進階（第三方）" },
  { key: "records", label: "入帳紀錄" },
] as const;
type TabKey = (typeof TABS)[number]["key"];

function fmtPerUnit(v: number | null): string {
  if (v == null) return "待公告";
  return v.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 4,
  });
}

function fmtDateTime(iso: string): string {
  if (!iso) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso.replaceAll("-", "/");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function fmtMonth(month: string): string {
  return `${month.slice(0, 4)}/${month.slice(5, 7)}`;
}

const STATUS_LABEL: Record<CashEvent["status"], string> = {
  announced: "已公告",
  announced_pending_pay: "已公告金額・發放日待公告",
  pending_amount: "待公告金額",
  estimated: "依歷史推估",
};

function DeltaLine({
  label,
  current,
  previous,
}: {
  label: string;
  current: number;
  previous: number | null;
}) {
  if (previous == null) {
    return <div className="divcash-delta">{label}：首月，無上月可比</div>;
  }
  const diff = current - previous;
  if (previous === 0) {
    return (
      <div className="divcash-delta">
        {label}：{diff === 0 ? "與上月相同（皆為 0）" : `較上月 ${fmtSigned(diff)}（上月為 0）`}
      </div>
    );
  }
  const pct = (diff / previous) * 100;
  return (
    <div className="divcash-delta">
      {label}：較上月 {fmtSigned(diff)}（{diff >= 0 ? "+" : "−"}
      {Math.abs(pct).toFixed(1)}%）
    </div>
  );
}

function EventRow({ e }: { e: CashEvent }) {
  return (
    <div className="divcash-event">
      <div className="divcash-event-head">
        <span className="divcash-event-name">
          <span className="num">{e.symbol}</span>　{e.name}
        </span>
        <span className={`divcash-badge st-${e.status}`}>
          {STATUS_LABEL[e.status]}
        </span>
        <span className="num divcash-event-amount">
          {e.amount != null ? `NT$${fmtInt(e.amount)}` : "金額缺漏"}
        </span>
      </div>
      <div className="divcash-event-meta">
        {e.exDate
          ? `除息日 ${e.exDate.replaceAll("-", "/")}`
          : `推估除息月 ${fmtMonth(e.exMonthEst)}`}
        {"・"}
        {e.payDate
          ? `發放日 ${e.payDate.replaceAll("-", "/")}`
          : `推估入帳月 ${fmtMonth(e.payMonth)}（發放日待公告）`}
        {"・"}每單位 {fmtPerUnit(e.perUnit)} 元
        {e.perUnitEstimated ? "（推估）" : ""} × {fmtInt(e.shares)} 股
      </div>
      <div className="divcash-event-meta">
        來源：{e.source}・更新 {fmtDateTime(e.updatedAt)}
      </div>
      <div className="divcash-event-meta">{e.basis}</div>
    </div>
  );
}

function CalendarTab({ view }: { view: CashView }) {
  const [selected, setSelected] = useState(0);
  const month = view.months[selected] ?? view.months[0];
  const prev = selected > 0 ? view.months[selected - 1] : undefined;
  const maxTotal = Math.max(
    1,
    ...view.months.map((m) => m.announced + m.pendingPay + m.estimated),
  );
  if (!month) return <p className="sub">月曆資料缺漏。</p>;
  return (
    <>
      <div
        className="divcash-months"
        role="group"
        aria-label="未來 12 個月月份選擇"
      >
        {view.months.map((m, i) => (
          <button
            key={m.month}
            type="button"
            aria-pressed={selected === i}
            aria-label={`${m.label}，已公告 NT$${fmtInt(m.announced)}，已公告金額發放日待公告 NT$${fmtInt(m.pendingPay)}，依歷史推估 NT$${fmtInt(m.estimated)}`}
            className={`divcash-month-btn${selected === i ? " on" : ""}`}
            onClick={() => setSelected(i)}
          >
            <span className="divcash-month-label">
              {Number(m.month.slice(5, 7))} 月
            </span>
            {m.announced > 0 && (
              <span className="divcash-month-sub num">
                已公告 {fmtInt(m.announced)}
              </span>
            )}
            {m.pendingPay > 0 && (
              <span className="divcash-month-sub num">
                待發放日 {fmtInt(m.pendingPay)}
              </span>
            )}
            {m.estimated > 0 && (
              <span className="divcash-month-sub num">
                推估 {fmtInt(m.estimated)}
              </span>
            )}
            {m.announced === 0 && m.pendingPay === 0 && m.estimated === 0 && (
              <span className="divcash-month-sub num">—</span>
            )}
          </button>
        ))}
      </div>

      <h4 className="divcash-month-title">
        {month.label}入帳（依發放月份歸月，稅前毛額）
      </h4>
      <div className="divcash-boxes">
        <div className="divcash-box announced">
          <div className="lab">已公告入帳（發放日已定）</div>
          <div className="val num">NT${fmtInt(month.announced)}</div>
          <DeltaLine
            label="已公告"
            current={month.announced}
            previous={prev ? prev.announced : null}
          />
        </div>
        <div className="divcash-box pending">
          <div className="lab">已公告金額・發放日待公告（月份推估）</div>
          <div className="val num">NT${fmtInt(month.pendingPay)}</div>
          <DeltaLine
            label="此類"
            current={month.pendingPay}
            previous={prev ? prev.pendingPay : null}
          />
        </div>
        <div className="divcash-box estimated">
          <div className="lab">依歷史推估（未公告，不併入已公告）</div>
          <div className="val num">NT${fmtInt(month.estimated)}</div>
          <DeltaLine
            label="推估"
            current={month.estimated}
            previous={prev ? prev.estimated : null}
          />
        </div>
      </div>

      <div className="divcash-chart" role="group" aria-label="未來 12 個月股息入帳長條圖">
        {view.months.map((m, i) => {
          const seg = (v: number) => `${(v / maxTotal) * 100}%`;
          return (
            <button
              key={m.month}
              type="button"
              aria-pressed={selected === i}
              aria-label={`長條圖 ${m.label}，已公告 NT$${fmtInt(m.announced)}，已公告金額發放日待公告 NT$${fmtInt(m.pendingPay)}，依歷史推估 NT$${fmtInt(m.estimated)}`}
              className={`divcash-bar-col${selected === i ? " on" : ""}`}
              onClick={() => setSelected(i)}
            >
              <span className="divcash-bar-track">
                <span
                  className="divcash-bar-seg estimated"
                  style={{ height: seg(m.estimated) }}
                />
                <span
                  className="divcash-bar-seg pending"
                  style={{ height: seg(m.pendingPay) }}
                />
                <span
                  className="divcash-bar-seg announced"
                  style={{ height: seg(m.announced) }}
                />
              </span>
              <span className="divcash-bar-label">
                {Number(m.month.slice(5, 7))}月
              </span>
            </button>
          );
        })}
      </div>
      <div className="divcash-legend">
        <span>
          <i className="divcash-dot announced" aria-hidden="true" />
          已公告
        </span>
        <span>
          <i className="divcash-dot pending" aria-hidden="true" />
          已公告金額・發放日待公告
        </span>
        <span>
          <i className="divcash-dot estimated" aria-hidden="true" />
          依歷史推估
        </span>
        <span className="divcash-legend-note">
          長條為三類堆疊顯示，金額分開計、不加總成確定數字。
        </span>
      </div>

      <h4 className="divcash-subtitle">{month.label}明細（{month.events.length} 筆）</h4>
      {month.events.length === 0 ? (
        <p className="sub">
          本月尚無已公告或推估入帳（依目前除息節奏推估亦無），不代表之後不會公告。
        </p>
      ) : (
        <div className="divcash-events">
          {month.events.map((e, i) => (
            <EventRow key={`${e.symbol}-${e.exDate ?? e.exMonthEst}-${i}`} e={e} />
          ))}
        </div>
      )}

      <h4 className="divcash-subtitle">除息／入帳倒數清單（已公告與待公告）</h4>
      {view.countdown.length === 0 ? (
        <p className="sub">目前沒有已公告或待公告的除息／入帳事件。</p>
      ) : (
        <div className="divcash-events">
          {view.countdown.map((e, i) => (
            <div key={`${e.symbol}-${e.exDate ?? ""}-${i}`}>
              <div className="divcash-countdown-line">
                {e.daysToEx != null && e.daysToEx >= 0 && (
                  <span>
                    除息{e.daysToEx === 0 ? "就是今天" : `還有 ${e.daysToEx} 天`}
                  </span>
                )}
                {e.daysToPay != null && e.daysToPay >= 0 && (
                  <span>
                    入帳{e.daysToPay === 0 ? "就是今天" : `還有 ${e.daysToPay} 天`}
                  </span>
                )}
                {e.status === "announced_pending_pay" && (
                  <span>發放日待公告，推估入帳月 {fmtMonth(e.payMonth)}</span>
                )}
              </div>
              <EventRow e={e} />
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function HoldingCard({ h, account }: { h: Holding; account: AccountKey }) {
  return (
    <div className="divcash-holding">
      <div className="divcash-event-head">
        <span className="divcash-event-name">
          <span className="num">{h.symbol}</span>　{h.name}
        </span>
        <span className="tag">{h.freqLabel}</span>
      </div>
      <div className="divcash-stats">
        <div>
          <span className="lab">{SHARES_LABEL[account]}</span>
          <span className="num">{fmtInt(h.shares)}</span>
          {h.sharesAccount1 > 0 && h.sharesAccount2 > 0 && (
            <span className="divcash-year-note">
              自有 {fmtInt(h.sharesAccount1)} 股・{CARE_FUND_LABEL}{" "}
              {fmtInt(h.sharesAccount2)} 股
            </span>
          )}
        </div>
        <div>
          <span className="lab">最新價{h.priceDate ? `（${h.priceDate.slice(5).replace("-", "/")}）` : ""}</span>
          <span className="num">{h.price != null ? fmtPerUnit(h.price) : "缺漏"}</span>
        </div>
        <div>
          <span className="lab">市值／占比</span>
          <span className="num">
            {h.marketValue != null ? fmtInt(h.marketValue) : "缺漏"}
            {h.mvSharePct != null ? `・${h.mvSharePct.toFixed(2)}%` : ""}
          </span>
        </div>
        <div>
          <span className="lab">近12月實際配息（每單位・{h.count12m} 次）</span>
          <span className="num">{fmtPerUnit(h.perUnit12m)} 元</span>
        </div>
        <div>
          <span className="lab">近12月配息換算／貢獻占比</span>
          <span className="num">
            NT${fmtInt(h.amount12m)}
            {h.contribSharePct != null
              ? `・${h.contribSharePct.toFixed(2)}%`
              : ""}
          </span>
        </div>
        <div>
          <span className="lab">近12月配息率（每單位合計÷最新價）</span>
          <span className="num">
            {h.rate12mPct != null ? `${h.rate12mPct.toFixed(2)}%` : "—"}
          </span>
        </div>
      </div>
      <div className="divcash-years">
        {h.years.map((y) => (
          <div key={y.year} className="divcash-year">
            <span className="lab">
              {y.year} 年合計（每單位・{SHARES_LABEL[account]}換算）
            </span>
            <span className="num">
              {y.totalPerUnit != null
                ? `${fmtPerUnit(y.totalPerUnit)} 元・${y.count} 次`
                : "—"}
            </span>
            {y.amount != null && (
              <span className="num">換算 NT${fmtInt(y.amount)}</span>
            )}
            {y.note && <span className="divcash-year-note">{y.note}</span>}
          </div>
        ))}
      </div>
      <div className="divcash-event-meta">
        近 3 年單次配息（每單位，{h.singleCount} 次）：最大{" "}
        {fmtPerUnit(h.singleMax)}・最小 {fmtPerUnit(h.singleMin)}・中位數{" "}
        {fmtPerUnit(h.singleMedian)} 元
      </div>
      <div className="divcash-event-meta">
        歷史來源：{h.historySource}
        {h.listingDate ? `・上市 ${h.listingDate.replaceAll("-", "/")}` : ""}
      </div>
      {h.historyNote && (
        <div className="divcash-event-meta">{h.historyNote}</div>
      )}
    </div>
  );
}

function ShareTab({ view }: { view: CashView }) {
  const [mode, setMode] = useState<"mv" | "div">("mv");
  const slices: PieSlice[] = useMemo(() => {
    const rows = view.holdings
      .map((h) => ({
        label: h.name,
        sub: h.symbol,
        weight: (mode === "mv" ? h.mvSharePct : h.contribSharePct) ?? 0,
      }))
      .filter((r) => r.weight > 0);
    return groupedSlices(rows, 10, mode === "mv" ? "其他持股" : "其他持股");
  }, [view.holdings, mode]);
  const sorted = useMemo(
    () =>
      [...view.holdings].sort(
        (a, b) => (b.marketValue ?? 0) - (a.marketValue ?? 0),
      ),
    [view.holdings],
  );
  return (
    <>
      <div className="divcash-toggle" role="group" aria-label="圓餅圖切換">
        <button
          type="button"
          aria-pressed={mode === "mv"}
          className={mode === "mv" ? "on" : ""}
          onClick={() => setMode("mv")}
        >
          市值占比
        </button>
        <button
          type="button"
          aria-pressed={mode === "div"}
          className={mode === "div" ? "on" : ""}
          onClick={() => setMode("div")}
        >
          近12月股息貢獻占比
        </button>
      </div>
      {slices.length === 0 ? (
        <p className="sub">
          {mode === "mv"
            ? "共用市場快照尚無報價，市值占比缺漏。"
            : "近 12 個月無實際配息可計算貢獻占比。"}
        </p>
      ) : (
        <WeightPie
          slices={slices}
          centerLabel={mode === "mv" ? "總市值" : "近12月配息換算"}
          centerValue={
            mode === "mv"
              ? view.totalMarketValue != null
                ? fmtInt(view.totalMarketValue)
                : "—"
              : fmtInt(view.totalAmount12m)
          }
          ariaLabel={mode === "mv" ? "持股市值占比圓餅圖" : "近12個月股息貢獻占比圓餅圖"}
        />
      )}
      <p className="sub" style={{ marginTop: 8 }}>
        近12月配息換算＝近 12 個月實際每單位配息合計 ×
        目前所選帳戶股數（稅前毛額），不是過去實際領到的金額；股數有變動時與通知書實收不同。
      </p>
      <div className="divcash-holdings">
        {sorted.map((h) => (
          <HoldingCard key={h.symbol} h={h} account={view.account} />
        ))}
      </div>
    </>
  );
}

function AdvancedTab({
  data,
  view,
}: {
  data: Cashflow;
  view: CashView;
}) {
  const { moneydj, goodinfo } = data.advanced;
  // Third-party figures are per symbol, not per account; the rows
  // shown follow the selected account's holdings.
  const heldSymbols = new Set(view.holdings.map((h) => h.symbol));
  const moneydjRows = moneydj.rows.filter((r) => heldSymbols.has(r.symbol));
  const goodinfoRows = goodinfo.rows.filter((r) =>
    heldSymbols.has(r.symbol),
  );
  const moneydjOk = moneydjRows.filter(
    (r) => r.beta1y != null || r.beta3y != null,
  ).length;
  const goodinfoOk = goodinfoRows.filter(
    (r) => r.fillRatePct != null || r.fillDays != null,
  ).length;
  return (
    <>
      <div className="divcash-warn" role="note">
        進階資料（第三方）：以下數字來自 MoneyDJ／Goodinfo
        等第三方網站，定義不透明、僅供參考；核心數字仍以證交所／投信官方公告為準，第三方資料不會覆蓋官方已公告金額。抓不到的欄位顯示缺漏，不編造。
      </div>
      <h4 className="divcash-subtitle">
        MoneyDJ Beta（第三方）
      </h4>
      <p className="sub">
        {view.account === "combined"
          ? moneydj.status
          : `依所選帳戶（${view.label}）持股顯示 ${moneydjRows.length} 檔，其中已取得 ${moneydjOk} 檔 Beta`}
        ・抓取日期 {fmtDateTime(moneydj.fetchedAt)}
        。Beta 為 MoneyDJ 報酬分析頁的一年／三年值，計算期間與基準定義以
        MoneyDJ 為準，本站不另行定義。
      </p>
      <div className="divcash-events">
        {moneydjRows.map((r) => (
          <div className="divcash-event" key={r.symbol}>
            <div className="divcash-event-head">
              <span className="divcash-event-name">
                <span className="num">{r.symbol}</span>　{r.name}
              </span>
              <span className="num divcash-event-amount">
                Beta 一年 {r.beta1y != null ? r.beta1y.toFixed(4) : "缺漏"}
                {"・"}三年 {r.beta3y != null ? r.beta3y.toFixed(4) : "缺漏"}
              </span>
            </div>
            {r.note && <div className="divcash-event-meta">{r.note}</div>}
            <div className="divcash-event-meta">
              來源：MoneyDJ 理財網 ETF 報酬分析（第三方）・抓取日期{" "}
              {fmtDateTime(moneydj.fetchedAt)}
            </div>
          </div>
        ))}
      </div>
      <h4 className="divcash-subtitle">Goodinfo 填息（第三方）</h4>
      <p className="sub">
        {view.account === "combined"
          ? goodinfo.status
          : `依所選帳戶（${view.label}）持股顯示 ${goodinfoRows.length} 檔，其中已取得 ${goodinfoOk} 檔填息資料`}
        ・抓取日期 {fmtDateTime(goodinfo.fetchedAt)}
        。填息率／填息天數定義以 Goodinfo 為準，本站不另行定義。
      </p>
      <div className="divcash-events">
        {goodinfoRows.map((r) => (
          <div className="divcash-event" key={r.symbol}>
            <div className="divcash-event-head">
              <span className="divcash-event-name">
                <span className="num">{r.symbol}</span>　{r.name}
              </span>
              <span className="num divcash-event-amount">
                填息率 {r.fillRatePct != null ? `${r.fillRatePct}%` : "缺漏"}
                {"・"}填息天數 {r.fillDays != null ? r.fillDays : "缺漏"}
              </span>
            </div>
            {r.note && <div className="divcash-event-meta">{r.note}</div>}
            <div className="divcash-event-meta">
              來源：Goodinfo! 台灣股市資訊網（第三方）・抓取日期{" "}
              {fmtDateTime(goodinfo.fetchedAt)}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

export function DividendGroupSection() {
  const [tab, setTab] = useState<TabKey>("calendar");
  // Default 合計 (the previous direct-combined view); 自有／帳號二
  // split the same figures by account.
  const [account, setAccount] = useState<AccountKey>("combined");
  const q = useQuery({
    queryKey: qk.dividendCashflow(),
    queryFn: () => api.getDividendCashflow({}),
    staleTime: STALE.intraday,
    enabled: tab !== "records",
  });
  const data = q.data;
  const view = data?.views[account];
  const accountDef = ACCOUNTS.find((a) => a.key === account) ?? ACCOUNTS[0];
  return (
    <>
      <GroupBar
        groups={TABS}
        value={tab}
        onSelect={setTab}
        ariaLabel="股息功能分類"
      />
      {tab === "records" ? (
        <DividendRecordsCard />
      ) : (
        <section className="card" aria-label="股息現金流">
          <h3>
            股息現金流{" "}
            <span className="mode-badge real">
              {accountDef
                ? `${accountDef.label}（${accountDef.sub.replace("・預設", "")}）`
                : "合計（兩帳戶）"}
              ・稅前毛額
            </span>
            <InfoTip text={`帳戶切換：合計（兩帳戶，預設）／${OWN_ACCOUNT_LABEL}／${CARE_ACCOUNT_LABEL}；月曆大字金額、明細、長條圖、倒數清單、占比圓餅、近 12 個月與近 3 年配息皆依所選帳戶股數計算。未來 12 個月依入帳（發放）月份歸月：已公告（發放日已定）、已公告金額但發放日待公告（月份依歷史間隔推估）、依歷史推估三者分開顯示與加總，未公告不併入已公告的確定數字。金額為每單位配息乘目前所選帳戶股數的稅前毛額，未扣稅、補充保費與匯費；通知書有註明帳戶者以通知書金額計入該帳戶，未註明者合計以通知書金額、拆分檢視依每單位乘該帳戶目前股數換算並在明細標明。官方來源優先：證交所 e添富配息清單、除權除息預告表、TWT49U 配息歷史、櫃買預告表、公開資訊觀測站投信公告與本站通知書紀錄；Yahoo 只作明示的備援（上櫃債券 ETF 與玉山金現金配息歷史）。入帳紀錄分頁維持原樣，不受帳戶切換影響。`} />
          </h3>
          <div
            className="divcash-toggle divcash-account-toggle"
            role="group"
            aria-label="股息現金流帳戶切換"
          >
            {ACCOUNTS.map((a) => (
              <button
                key={a.key}
                type="button"
                aria-pressed={account === a.key}
                aria-label={`帳戶：${a.label}（${a.sub}）`}
                className={account === a.key ? "on" : ""}
                onClick={() => setAccount(a.key)}
              >
                <span>{a.label}</span>
                <span className="divcash-account-sub">{a.sub}</span>
              </button>
            ))}
          </div>
          {q.isPending ? (
            <p className="sub">
              股息現金流載入中…（首次需抓證交所配息清單與歷史，可能需要十幾秒）
            </p>
          ) : q.isError || !data || !view ? (
            <p className="sub">
              股息現金流暫時載入失敗。{" "}
              <button
                type="button"
                className="refresh-btn"
                onClick={() => q.refetch()}
              >
                重新載入
              </button>
            </p>
          ) : (
            <>
              <p className="sub">
                未來 12 個月：{fmtMonth(data.windowStartMonth)}–
                {fmtMonth(data.windowEndMonth)}・資料產生{" "}
                {fmtDateTime(data.generatedAt)}（台北時間）・
                <button
                  type="button"
                  className="refresh-btn"
                  onClick={() => q.refetch()}
                  disabled={q.isFetching}
                >
                  {q.isFetching ? "更新中…" : "重新整理"}
                </button>
              </p>
              {tab === "calendar" && <CalendarTab view={view} />}
              {tab === "share" && <ShareTab view={view} />}
              {tab === "advanced" && (
                <AdvancedTab data={data} view={view} />
              )}
              <div className="divcash-notes">
                {view.notes.map((n, i) => (
                  <p key={i}>{n}</p>
                ))}
                <p>
                  來源狀態：
                  {data.sourceStatuses
                    .map(
                      (s) =>
                        `${s.label} ${s.status}${s.updatedAt ? `（更新 ${fmtDateTime(s.updatedAt)}）` : ""}`,
                    )
                    .join("；")}
                </p>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
