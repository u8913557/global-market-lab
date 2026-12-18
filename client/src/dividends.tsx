// 股息入帳紀錄 — the user's REAL dividend receipts, one row per
// distribution notice (收益分配通知書) they hand over: holding,
// ex-dividend date, payment date and the net amount actually
// received. Amounts come only from stored records (getDividend
// Records); nothing here is estimated from holdings or from the
// calendar's ex-dividend forecasts. A record whose payment date is
// still ahead is labeled 待入帳 and kept out of the received total.
// The card carries both entry forms: the quick-entry form at the
// top (moved here from the holdings page's old combined
// ManualInputCard 2026-12-09, following the self-hosted separation)
// and the full notice-faithful form below the records list.

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FIELDS } from "./fields.generated";
import { api } from "./api";
import { fmtInt, fmtPrice, InfoTip } from "./shared";
import { BROKER_ACCOUNTS, REAL_HOLDINGS_1, REAL_HOLDINGS_2 } from "./data";


function todayTaipei(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
}

function fmtDate(d: string): string {
  return d.replaceAll("-", "/");
}

/** 民國115年11月17日 — the notice's own dating. */
function fmtRocDate(d: string): string {
  const [y = 0, m = 0, day = 0] = d.split("-").map(Number);
  return `民國${y - 1911}年${m}月${day}日`;
}

type DraftBreakdown = { code: string; label: string; amount: string };

const EMPTY_FORM = {
  symbol: "",
  account: "",
  name: "",
  exDate: "",
  payDate: "",
  units: "",
  perUnit: "",
  grossAmount: "",
  taxWithheld: "0",
  nhiPremium: "0",
  unclaimed: "0",
  fee: "0",
  netAmount: "",
  paymentMethod: "匯款",
  bankAccount: "",
  source: "",
  note: "",
};

type DividendRecord = Awaited<
  ReturnType<typeof api.getDividendRecords>
>["records"][number];

/** The full per-record detail (account, ROC dates, deduction math,
    income-category breakdown, units-mismatch note, note / source and
    delete) — rendered identically under the desktop table row and
    inside the phone-width stacked card. */
function DividendDetail({
  r,
  confirmingDelete,
  deleting,
  onAskDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  r: DividendRecord;
  confirmingDelete: boolean;
  deleting: boolean;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const heldMain = REAL_HOLDINGS_1[r.symbol];
  const heldKgi = REAL_HOLDINGS_2[r.symbol];
  const heldTotal = (heldMain?.shares ?? 0) + (heldKgi?.shares ?? 0);
  const unitsMismatch = heldTotal > 0 && heldTotal !== r.units;
  const deduction = r.taxWithheld + r.nhiPremium + r.fee - r.unclaimed;
  return (
    <>
      <p className="kv" style={{ margin: "2px 0 6px" }}>
        券商帳戶：
        {r.account || "未註明（通知書未載券商帳戶）"}・ 除息日{" "}
        {fmtRocDate(r.exDate)}（{fmtDate(r.exDate)}）・ 發放日{" "}
        {fmtRocDate(r.payDate)}（{fmtDate(r.payDate)}）
        {r.paymentMethod && <>・給付方式：{r.paymentMethod}</>}
        {r.bankAccount && <>・入帳：{r.bankAccount}</>}
      </p>
      <p className="kv" style={{ margin: "2px 0 6px" }}>
        分配金額 {fmtInt(r.grossAmount)} 元 − 扣補繳稅額{" "}
        {fmtInt(r.taxWithheld)} − 補充保費 {fmtInt(r.nhiPremium)} + 未領息{" "}
        {fmtInt(r.unclaimed)} − 郵／匯費 {fmtInt(r.fee)} ＝ 實付{" "}
        {fmtInt(r.netAmount)} 元
        {deduction === 0 && "（本筆無扣項）"}
      </p>
      {r.breakdown.length > 0 && (
        <>
          <p className="kv" style={{ margin: "6px 0 4px" }}>
            <b>所得類別明細</b>（{r.currency}）
          </p>
          <table className="mini" style={{ maxWidth: 460 }}>
            <thead>
              <tr>
                <th>格式代號</th>
                <th>所得類別</th>
                <th className="r">給付總額</th>
              </tr>
            </thead>
            <tbody>
              {r.breakdown.map((b, i) => (
                <tr key={i}>
                  <td className="num">{b.code}</td>
                  <td>{b.label}</td>
                  <td className="r num">{fmtInt(b.amount)}</td>
                </tr>
              ))}
              <tr>
                <td colSpan={2}>
                  <b>小計</b>
                </td>
                <td className="r num">
                  <b>
                    {fmtInt(r.breakdown.reduce((s, b) => s + b.amount, 0))}
                  </b>
                </td>
              </tr>
            </tbody>
          </table>
        </>
      )}
      {unitsMismatch && (
        <p className="kv" style={{ margin: "6px 0 2px" }}>
          注意：通知書上的持有單位為 {fmtInt(r.units)} 單位，與兩帳戶持股合計{" "}
          {fmtInt(heldTotal)} 股（
          {heldMain ? `帳號一 ${fmtInt(heldMain.shares)} 股` : ""}
          {heldMain && heldKgi ? "＋" : ""}
          {heldKgi ? `帳號二 ${fmtInt(heldKgi.shares)} 股` : ""}
          ）不同；本紀錄以通知書數字為準，持股紀錄未更動。
        </p>
      )}
      {r.note && (
        <p className="kv" style={{ margin: "4px 0 2px" }}>
          備註：{r.note}
        </p>
      )}
      {r.source && (
        <p className="kv" style={{ margin: "4px 0 2px" }}>
          來源：{r.source}
        </p>
      )}
      <div style={{ marginTop: 8 }}>
        {confirmingDelete ? (
          <>
            <span style={{ fontSize: 13, marginRight: 8 }}>
              確定刪除這筆紀錄？
            </span>
            <button
              type="button"
              className="refresh-btn"
              disabled={deleting}
              onClick={onConfirmDelete}
            >
              確認刪除
            </button>{" "}
            <button
              type="button"
              className="refresh-btn"
              onClick={onCancelDelete}
            >
              取消
            </button>
          </>
        ) : (
          <button
            type="button"
            className="refresh-btn"
            onClick={onAskDelete}
          >
            刪除這筆紀錄
          </button>
        )}
      </div>
    </>
  );
}

export function DividendRecordsCard() {
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: ["dividend-records"],
    queryFn: () => api.getDividendRecords({}),
    staleTime: 5 * 60 * 1000,
  });
  const records = q.data?.records ?? [];
  const today = todayTaipei();
  const paid = records.filter((r) => r.payDate <= today);
  const pending = records.filter((r) => r.payDate > today);
  const paidNet = paid.reduce((s, r) => s + r.netAmount, 0);
  const paidGross = paid.reduce((s, r) => s + r.grossAmount, 0);
  const pendingNet = pending.reduce((s, r) => s + r.netAmount, 0);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [listOpen, setListOpen] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [breakdown, setBreakdown] = useState<DraftBreakdown[]>([]);
  const [formError, setFormError] = useState("");
  // Gross/net auto-compute when left blank: gross = units x
  // per-unit; net = gross - tax - NHI - unclaimed - fee. A typed
  // value always wins (notice-faithful entry).
  const round2f = (value: number) => Math.round(value * 100) / 100;
  const computedGross = round2f(Number(form.units) * Number(form.perUnit));
  const gross =
    form.grossAmount.trim() === "" ? computedGross : Number(form.grossAmount);
  const computedNet = round2f(
    gross -
      Number(form.taxWithheld) -
      Number(form.nhiPremium) -
      Number(form.unclaimed) -
      Number(form.fee),
  );
  const net =
    form.netAmount.trim() === "" ? computedNet : Number(form.netAmount);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["dividend-records"] });

  const addMut = useMutation({
    mutationFn: async (args: Parameters<typeof api.addDividendRecord>[0]) =>
      await api.addDividendRecord(args),
    onSuccess: (result) => {
      if (!result.ok) {
        setFormError(result.message);
        return;
      }
      invalidate();
      setForm(EMPTY_FORM);
      setBreakdown([]);
      setFormError("");
      setFormOpen(false);
    },
    onError: () => {
      setFormError("新增失敗，請檢查各欄位內容後再試一次。");
    },
  });

  const delMut = useMutation({
    mutationFn: async (id: number) => await api.deleteDividendRecord({ id }),
    onSuccess: () => {
      invalidate();
      setConfirmDeleteId(null);
    },
    onError: () => {
      setConfirmDeleteId(null);
    },
  });

  const set = (k: keyof typeof EMPTY_FORM) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  function submitForm() {
    const num = (v: string) => Number(v);
    if (!form.symbol.trim()) return setFormError("請填代號（例如 00878）。");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.exDate))
      return setFormError("請選擇除息日。");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.payDate))
      return setFormError("請選擇發放日。");
    const numericFields: Array<[string, string]> = [
      ["持有單位", form.units],
      ["每單位分配金額", form.perUnit],
      ["扣補繳稅額", form.taxWithheld],
      ["補充保費", form.nhiPremium],
      ["未領息", form.unclaimed],
      ["郵／匯費", form.fee],
    ];
    for (const [label, v] of numericFields) {
      if (v.trim() === "" || !Number.isFinite(num(v)) || num(v) < 0)
        return setFormError(`「${label}」請填 0 以上的數字。`);
    }
    if (num(form.units) <= 0) return setFormError("「持有單位」需大於 0。");
    if (!Number.isFinite(gross) || gross < 0 || !Number.isFinite(net) || net < 0)
      return setFormError("請檢查分配金額、扣項及實付金額，分配和實付都須為 0 以上。");
    const bd: Array<{ code: string; label: string; amount: number }> = [];
    for (const row of breakdown) {
      if (!row.code.trim() && !row.label.trim() && !row.amount.trim()) continue;
      const amt = Number(row.amount);
      if (!Number.isFinite(amt))
        return setFormError("所得類別明細的金額請填數字。");
      bd.push({ code: row.code.trim(), label: row.label.trim(), amount: amt });
    }
    setFormError("");
    addMut.mutate({
      symbol: form.symbol.trim(),
      account: form.account,
      name: form.name.trim(),
      currency: "台幣",
      exDate: form.exDate,
      payDate: form.payDate,
      units: num(form.units),
      perUnit: num(form.perUnit),
      grossAmount: gross,
      taxWithheld: num(form.taxWithheld),
      nhiPremium: num(form.nhiPremium),
      unclaimed: num(form.unclaimed),
      fee: num(form.fee),
      netAmount: net,
      paymentMethod: form.paymentMethod.trim(),
      bankAccount: form.bankAccount.trim(),
      breakdown: bd,
      source: form.source.trim(),
      note: form.note.trim() ? form.note.trim() : null,
    });
  }

  // Quick-entry form: symbol / account / per-unit / units /
  // ex-date / pay-date, with the gross and net amounts computed
  // live from the optional deduction lines. Writes through the
  // same addDividendRecord action as the full form below.
  const round2 = (v: number) => Math.round(v * 100) / 100;
  const [dSymbol, setDSymbol] = useState("");
  const [dAccount, setDAccount] = useState<string>(BROKER_ACCOUNTS[0]);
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
  const quickMut = useMutation({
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
      invalidate();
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
  function submitQuick() {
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
    quickMut.mutate();
  }

  return (
    <section className="card" aria-label="股息入帳紀錄">
      <h3>
        股息入帳紀錄{" "}
        <span className="mode-badge real">實際入帳・收益分配通知書</span>
        <InfoTip text="每一筆都是實際收到的配息，金額照收益分配通知書逐項記錄：持有單位、每單位分配金額、分配金額、扣補繳稅額、補充保費、未領息、郵／匯費與實付金額，並附通知書的所得類別明細。紀錄依券商帳戶分開列（帳號一／帳號二，平均成本也分開記），但合計一律把兩個帳戶加在一起算。與行事曆的除息預告（預估／排定）不同，這裡只記真正入帳的數字；發放日還沒到的會標示「待入帳」，不計入已入帳合計。" />
      </h3>

      <h3 style={{ marginTop: 16 }}>股息入帳・快速新增</h3>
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
        <label className="mf-field">
          <span>帳戶（股息）</span>
          <select
            value={dAccount}
            onChange={(e) => setDAccount(e.target.value)}
            aria-label="帳戶（股息）"
          >
            {BROKER_ACCOUNTS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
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
        onClick={submitQuick}
        disabled={quickMut.isPending}
      >
        {quickMut.isPending ? "新增中…" : "新增股息入帳"}
      </button>
      <p className="sub" style={{ marginTop: 8 }}>
        通知書上的完整明細（所得類別等）請用下方「新增一筆入帳紀錄」的完整表單。
      </p>

      <button
        type="button"
        aria-expanded={listOpen}
        aria-label={`入帳紀錄清單（${records.length} 筆），${listOpen ? "收合" : "展開"}`}
        onClick={() => setListOpen((v) => !v)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          width: "100%",
          background: "none",
          border: "none",
          cursor: "pointer",
          padding: "4px 0",
          marginTop: 12,
          fontFamily: "var(--serif)",
          fontSize: 16.5,
          fontWeight: 700,
          color: "var(--text)",
          textAlign: "left",
          minHeight: 36,
        }}
      >
        <span>
          入帳紀錄清單
          <span style={{ fontFamily: "var(--sans)", fontSize: 13, fontWeight: 400, color: "var(--dim)", marginLeft: 8 }}>
            {records.length} 筆
          </span>
        </span>
        <span aria-hidden="true" style={{ marginLeft: "auto", fontSize: 13, color: "var(--dim)", fontFamily: "var(--sans)", fontWeight: 400 }}>
          {listOpen ? "▴ 收合" : "▾ 展開"}
        </span>
      </button>

      {q.isPending ? (
        <p className="sub">股息入帳紀錄載入中…</p>
      ) : q.isError ? (
        <p className="sub">
          股息入帳紀錄暫時載入失敗。{" "}
          <button
            type="button"
            className="refresh-btn"
            onClick={() => q.refetch()}
          >
            重新載入
          </button>
        </p>
      ) : records.length === 0 ? (
        <p className="sub">
          尚無入帳紀錄。用上方快速新增，或用下方「新增一筆入帳紀錄」照通知書內容新增。
        </p>
      ) : (
        <>
          <div className="sim-grid" style={{ marginBottom: 6 }}>
            <div className="pf-box">
              <div className="lab">已入帳實收合計・兩帳戶合併（元）</div>
              <div className="val num">{fmtInt(paidNet)}</div>
            </div>
            <div className="pf-box">
              <div className="lab">已入帳分配金額合計・全部帳戶合併（元）</div>
              <div className="val num">{fmtInt(paidGross)}</div>
            </div>
            <div className="pf-box">
              <div className="lab">入帳筆數</div>
              <div className="val num">{paid.length} 筆</div>
              {pending.length > 0 && (
                <div className="note">另有待入帳 {pending.length} 筆</div>
              )}
            </div>
            {pending.length > 0 && (
              <div className="pf-box">
                <div className="lab">待入帳實付合計・兩帳戶合併（元）</div>
                <div className="val num">{fmtInt(pendingNet)}</div>
              </div>
            )}
          </div>
          {listOpen && (
          <>
          {/* Desktop / tablet: the full table. At phone width the
              .mkt-scroll wrapper hides (theme.css) and the stacked
              cards below take over — same pattern as the watchlist
              page's market table. */}
          <div className="mkt-scroll">
          <table className="hold">
            <thead className="band-real">
              <tr>
                <th>持股</th>
                <th>除息日</th>
                <th>發放日</th>
                <th className="r hide-m">持有單位</th>
                <th className="r hide-m">每單位（元）</th>
                <th className="r hide-m">分配金額</th>
                <th className="r">實收金額</th>
                <th aria-label="操作" />
              </tr>
            </thead>
            <tbody>
              {records.map((r) => {
                const isPending = r.payDate > today;
                const expanded = expandedId === r.id;
                return [
                  <tr key={`row-${r.id}`}>
                    <td>
                      <span className="num">{r.symbol}</span>　{r.name}
                      <span className="lead-note">
                        {r.account ? `${r.account}・` : ""}
                        每單位 {fmtPrice(r.perUnit)} 元・{fmtInt(r.units)} 單位
                      </span>
                    </td>
                    <td className="num">{fmtDate(r.exDate)}</td>
                    <td className="num">
                      {fmtDate(r.payDate)}
                      {isPending && (
                        <span className="lead-note">待入帳</span>
                      )}
                    </td>
                    <td className="r num hide-m">{fmtInt(r.units)}</td>
                    <td className="r num hide-m">{fmtPrice(r.perUnit)}</td>
                    <td className="r num hide-m">{fmtInt(r.grossAmount)}</td>
                    <td className="r num">
                      <b>{fmtInt(r.netAmount)}</b>
                    </td>
                    <td className="r">
                      <button
                        type="button"
                        className="refresh-btn"
                        aria-expanded={expanded}
                        onClick={() => setExpandedId(expanded ? null : r.id)}
                      >
                        {expanded ? "收合" : "明細"}
                      </button>
                    </td>
                  </tr>,
                  expanded ? (
                    <tr key={`detail-${r.id}`}>
                      <td colSpan={8} style={{ background: "var(--soft)" }}>
                        <DividendDetail
                          r={r}
                          confirmingDelete={confirmDeleteId === r.id}
                          deleting={delMut.isPending}
                          onAskDelete={() => setConfirmDeleteId(r.id)}
                          onCancelDelete={() => setConfirmDeleteId(null)}
                          onConfirmDelete={() => delMut.mutate(r.id)}
                        />
                      </td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={6}>已入帳合計・兩帳戶合併（{paid.length} 筆）</td>
                <td className="r num">{fmtInt(paidNet)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
          </div>
          {/* Phone width: one stacked card per record — code + name
              with the net amount on the first line, account / per-unit
              / units on the second, ex-date / pay-date on the third;
              明細 expands the same full detail as the table row. */}
          <div className="mkt-cards">
            {records.map((r) => {
              const isPending = r.payDate > today;
              const expanded = expandedId === r.id;
              return (
                <div className="mkt-card" key={r.id}>
                  <div className="mkt-card-head">
                    <span style={{ fontSize: 15, flex: 1, minWidth: 0 }}>
                      <span className="num">{r.symbol}</span>　{r.name}
                    </span>
                    <span
                      className="num"
                      style={{
                        fontWeight: 700,
                        fontSize: 16.5,
                        whiteSpace: "nowrap",
                      }}
                    >
                      {fmtInt(r.netAmount)}
                    </span>
                    <button
                      type="button"
                      className="refresh-btn"
                      aria-expanded={expanded}
                      aria-label={`${r.symbol} ${r.name} ${expanded ? "收合明細" : "明細"}`}
                      onClick={() => setExpandedId(expanded ? null : r.id)}
                    >
                      {expanded ? "收合" : "明細"}
                    </button>
                  </div>
                  <div
                    style={{ fontSize: 13, color: "var(--dim)", marginTop: 5 }}
                  >
                    {r.account ? `${r.account}・` : ""}
                    每單位 {fmtPrice(r.perUnit)} 元 × {fmtInt(r.units)} 單位
                  </div>
                  <div className="num" style={{ fontSize: 13, marginTop: 3 }}>
                    除息日 {fmtDate(r.exDate)}・發放日 {fmtDate(r.payDate)}
                    {isPending && (
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 700,
                          color: "var(--accent)",
                          marginLeft: 6,
                        }}
                      >
                        待入帳
                      </span>
                    )}
                  </div>
                  {expanded && (
                    <div
                      style={{
                        marginTop: 9,
                        paddingTop: 9,
                        borderTop: "1px solid var(--line-soft)",
                      }}
                    >
                      <DividendDetail
                        r={r}
                        confirmingDelete={confirmDeleteId === r.id}
                        deleting={delMut.isPending}
                        onAskDelete={() => setConfirmDeleteId(r.id)}
                        onCancelDelete={() => setConfirmDeleteId(null)}
                        onConfirmDelete={() => delMut.mutate(r.id)}
                      />
                    </div>
                  )}
                </div>
              );
            })}
            <div className="div-cards-foot">
              <span>已入帳合計・兩帳戶合併（{paid.length} 筆）</span>
              <span className="num">{fmtInt(paidNet)}</span>
            </div>
          </div>
          </>
          )}
        </>
      )}

      <div style={{ marginTop: 12 }}>
        <button
          type="button"
          className="refresh-btn"
          aria-expanded={formOpen}
          onClick={() => setFormOpen((v) => !v)}
        >
          {formOpen ? "收合新增表單" : "＋ 新增一筆入帳紀錄"}
        </button>
      </div>

      {formOpen && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitForm();
          }}
        >
          <div className="strat-grid">
            <label className="strat-field">
              <span>代號（必填）</span>
              <input
                type="text"
                {...FIELDS.addDividendRecord.symbol}
                value={form.symbol}
                onChange={set("symbol")}
                placeholder="00878"
              />
            </label>
            <label className="strat-field">
              <span>券商帳戶</span>
              <select
                className="strat-select"
                value={form.account}
                onChange={set("account")}
              >
                <option value="">未註明</option>
                {BROKER_ACCOUNTS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </label>
            <label className="strat-field">
              <span>名稱</span>
              <input
                type="text"
                {...FIELDS.addDividendRecord.name}
                value={form.name}
                onChange={set("name")}
                placeholder="永續高股息"
              />
            </label>
            <label className="strat-field">
              <span>除息日（必填）</span>
              <input
                {...FIELDS.addDividendRecord.exDate}
                type="date"
                value={form.exDate}
                onChange={set("exDate")}
              />
            </label>
            <label className="strat-field">
              <span>發放日（必填）</span>
              <input
                {...FIELDS.addDividendRecord.payDate}
                type="date"
                value={form.payDate}
                onChange={set("payDate")}
              />
            </label>
            <label className="strat-field">
              <span>持有單位（必填）</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.units}
                value={form.units}
                onChange={set("units")}
                placeholder="50000"
              />
            </label>
            <label className="strat-field">
              <span>每單位分配金額（必填）</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.perUnit}
                value={form.perUnit}
                onChange={set("perUnit")}
                placeholder="1.25"
              />
            </label>
            <label className="strat-field">
              <span>分配金額（留空自動計算）</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.grossAmount}
                value={form.grossAmount}
                onChange={set("grossAmount")}
                placeholder={Number.isFinite(computedGross) ? String(computedGross) : ""} required={false}
              />
            </label>
            <label className="strat-field">
              <span>扣補繳稅額</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.taxWithheld}
                value={form.taxWithheld}
                onChange={set("taxWithheld")}
              />
            </label>
            <label className="strat-field">
              <span>補充保費</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.nhiPremium}
                value={form.nhiPremium}
                onChange={set("nhiPremium")}
              />
            </label>
            <label className="strat-field">
              <span>未領息</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.unclaimed}
                value={form.unclaimed}
                onChange={set("unclaimed")}
              />
            </label>
            <label className="strat-field">
              <span>郵／匯費</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.fee}
                value={form.fee}
                onChange={set("fee")}
              />
            </label>
            <label className="strat-field">
              <span>實付金額（留空自動計算）</span>
              <input
                inputMode="decimal"
                {...FIELDS.addDividendRecord.netAmount}
                value={form.netAmount}
                onChange={set("netAmount")}
                placeholder={Number.isFinite(computedNet) ? String(computedNet) : ""} required={false}
              />
            </label>
            <label className="strat-field">
              <span>給付方式</span>
              <input
                type="text"
                {...FIELDS.addDividendRecord.paymentMethod}
                value={form.paymentMethod}
                onChange={set("paymentMethod")}
                placeholder="匯款"
              />
            </label>
            <label className="strat-field">
              <span>入帳銀行－帳號</span>
              <input
                type="text"
                className="wide"
                {...FIELDS.addDividendRecord.bankAccount}
                value={form.bankAccount}
                onChange={set("bankAccount")}
                placeholder="連線商業銀行 113000****61"
              />
            </label>
            <label className="strat-field">
              <span>來源</span>
              <input
                type="text"
                className="wide"
                {...FIELDS.addDividendRecord.source}
                value={form.source}
                onChange={set("source")}
                placeholder="收益分配通知書"
              />
            </label>
            <label className="strat-field">
              <span>備註</span>
              <input
                type="text"
                className="wide"
                {...FIELDS.addDividendRecord.note}
                value={form.note}
                onChange={set("note")}
              />
            </label>
          </div>

          <p className="kv" style={{ margin: "12px 0 4px" }}>
            <b>所得類別明細</b>（通知書有列才填，可留空）
          </p>
          {breakdown.map((row, i) => (
            <div
              key={i}
              className="strat-grid"
              style={{ marginTop: 6, alignItems: "flex-end" }}
            >
              <label className="strat-field">
                <span>格式代號</span>
                <input
                  type="text"
                  value={row.code}
                  onChange={(e) =>
                    setBreakdown((bd) =>
                      bd.map((b, j) => (j === i ? { ...b, code: e.target.value } : b)),
                    )
                  }
                  placeholder="54C"
                />
              </label>
              <label className="strat-field">
                <span>所得類別</span>
                <input
                  type="text"
                  value={row.label}
                  onChange={(e) =>
                    setBreakdown((bd) =>
                      bd.map((b, j) => (j === i ? { ...b, label: e.target.value } : b)),
                    )
                  }
                  placeholder="境內股利所得"
                />
              </label>
              <label className="strat-field">
                <span>給付總額</span>
                <input
                  type="number"
                  inputMode="decimal"
                  value={row.amount}
                  onChange={(e) =>
                    setBreakdown((bd) =>
                      bd.map((b, j) =>
                        j === i ? { ...b, amount: e.target.value } : b,
                      ),
                    )
                  }
                  placeholder="4863"
                />
              </label>
              <button
                type="button"
                className="refresh-btn"
                aria-label={`移除第 ${i + 1} 列所得類別`}
                onClick={() =>
                  setBreakdown((bd) => bd.filter((_, j) => j !== i))
                }
              >
                移除
              </button>
            </div>
          ))}
          <div style={{ marginTop: 8 }}>
            <button
              type="button"
              className="refresh-btn"
              onClick={() =>
                setBreakdown((bd) => [...bd, { code: "", label: "", amount: "" }])
              }
            >
              ＋ 加一列所得類別
            </button>
          </div>

          {formError && (
            <p style={{ color: "var(--up)", fontSize: 13, margin: "10px 0 0" }} role="alert">
              {formError}
            </p>
          )}
          <div style={{ marginTop: 12 }}>
            <button
              type="submit"
              className="refresh-btn"
              disabled={addMut.isPending}
            >
              {addMut.isPending ? "新增中…" : "新增入帳紀錄"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
