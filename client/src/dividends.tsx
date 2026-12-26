import { publicDemo } from "./public-mode";
import { platform } from "./platform";
import { paidBy } from "../../server/src/shared/receipts";
import { usePortfolio } from "./use-portfolio";
// 股息入帳紀錄 — the user's REAL dividend receipts, one row per
// distribution notice (收益分配通知書) they hand over: holding,
// ex-dividend date, payment date and the net amount actually
// received. Amounts come only from stored records (getDividend
// Records); nothing here is estimated from holdings or from the
// calendar's ex-dividend forecasts. A record whose payment date is
// still ahead is labeled 待入帳 and kept out of the received total.
// The card carries ONE progressive entry form (quick-add and the
// full notice form merged 2026-12-26): common fields by default,
// notice details under 「更多欄位」; adding and editing existing
// records share the same form, state and validation.

import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "./action-fields";
import { api } from "./api";
import type { Actions } from "../../server/src/actions";
import { fmtInt, fmtPrice, InfoTip } from "./shared";
import { BROKER_ACCOUNTS } from "./data";
import { dividendAmount, round2 } from "../../server/src/shared/math";
import { taipeiTodayIso } from "../../server/src/shared/taipei-date";
import { STALE, qk } from "./query-keys";

const FIELDS = actionFields<typeof Actions>();

function todayTaipei(): string {
  return taipeiTodayIso();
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
  // "" 未記錄（依發放日入帳）/ "confirmed" 已確認實收 / "pending" 待確認
  confirmed: "",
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
  onEdit,
}: {
  r: DividendRecord;
  confirmingDelete: boolean;
  deleting: boolean;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onEdit: () => void;
}) {
  const client = useQueryClient();
  const mark = useMutation({
    mutationFn: async (confirmed: boolean) => {
      await platform.confirmReceipt?.(r.id, confirmed);
    },
    onSuccess: () => client.invalidateQueries({ queryKey: qk.dividendRecords() }),
  });
  const portfolio = usePortfolio().data;
  const matches = (account: string) => !r.account || account === r.account;
  const known =
    portfolio && !portfolio.bases.some((b) => matches(b.account) && b.code === r.symbol);
  const heldTotal =
    portfolio?.trades
      .filter((tr) => matches(tr.account) && tr.symbol === r.symbol && tr.date < r.exDate)
      .reduce((n, tr) => n + (tr.side === "buy" ? tr.shares : -tr.shares), 0) ?? 0;
  const unitsMismatch = known && heldTotal > 0 && heldTotal !== r.units;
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
          通知書 {fmtInt(r.units)} 單位，與{r.account || "兩帳戶"}除息日前交易推算的 {fmtInt(heldTotal)} 股不同。以通知書為準，持股紀錄未更動。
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
      {platform.confirmReceipt && (
        <p className="kv" style={{ margin: "4px 0 2px" }}>
          確認狀態：
          {r.confirmed == null
            ? "未記錄（依發放日自動認列）"
            : r.confirmed
              ? "已確認實收（計入可再投入股息）"
              : "待確認（不計入可再投入股息）"}{" "}
          {r.payDate <= taipeiTodayIso() && r.confirmed !== true && (
            <button
              type="button"
              className="refresh-btn"
              disabled={mark.isPending}
              onClick={() => mark.mutate(true)}
            >
              確認實收
            </button>
          )}{" "}
          {r.confirmed !== false && (
            <button
              type="button"
              className="refresh-btn"
              disabled={mark.isPending}
              onClick={() => mark.mutate(false)}
            >
              改回待確認
            </button>
          )}
          {mark.isError && " 更新失敗，請重試"}
        </p>
      )}
      <div style={{ marginTop: 8 }}>
        {!publicDemo && (
          <button
            type="button"
            className="refresh-btn"
            onClick={onEdit}
            style={{ marginRight: 8 }}
          >
            編輯這筆紀錄
          </button>
        )}
        {publicDemo ? null : confirmingDelete ? (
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
    queryKey: qk.dividendRecords(),
    queryFn: () => api.getDividendRecords({}),
    staleTime: STALE.intraday,
  });
  const records = q.data?.records ?? [];
  const today = todayTaipei();
  const paid = records.filter((r) => paidBy(r, today));
  const pending = records.filter((r) => !paidBy(r, today));
  const paidNet = paid.reduce((s, r) => s + r.netAmount, 0);
  const paidGross = paid.reduce((s, r) => s + r.grossAmount, 0);
  const pendingNet = pending.reduce((s, r) => s + r.netAmount, 0);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [listOpen, setListOpen] = useState(true);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [breakdown, setBreakdown] = useState<DraftBreakdown[]>([]);
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const formRef = useRef<HTMLFormElement | null>(null);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: qk.dividendRecords() });

  const saveMut = useMutation({
    mutationFn: async (
      args: Parameters<typeof api.addDividendRecord>[0] & {
        id: number | null;
      },
    ) => {
      const { id, ...rest } = args;
      return id != null
        ? await api.updateDividendRecord({ id, ...rest })
        : await api.addDividendRecord(rest);
    },
    onSuccess: (r) => {
      if (!r.ok) {
        // 失敗／重複：保留全部輸入，只顯示錯誤。
        setFormError(r.message);
        setFormMsg("");
        return;
      }
      invalidate();
      setForm(EMPTY_FORM);
      setBreakdown([]);
      setFormError("");
      setFormMsg(r.message);
      setEditingId(null);
      setAdvancedOpen(false);
    },
    onError: (err) => {
      setFormError(
        `儲存失敗：${err instanceof Error ? err.message : "請檢查各欄位內容後再試一次。"}`,
      );
      setFormMsg("");
    },
  });

  const [actionError, setActionError] = useState("");
  const delMut = useMutation({
    mutationFn: async (id: number) => await api.deleteDividendRecord({ id }),
    onSuccess: (r) => {
      if (!r.ok) setActionError(`刪除失敗：${r.message}`);
      else setActionError("");
      invalidate();
      setConfirmDeleteId(null);
    },
    onError: (err) => {
      setActionError(
        `刪除失敗：${err instanceof Error ? err.message : String(err)}`,
      );
      setConfirmDeleteId(null);
    },
  });

  const set = (k: keyof typeof EMPTY_FORM) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const derivedGross =
    form.units.trim() !== "" && form.perUnit.trim() !== ""
      ? dividendAmount(Number(form.perUnit) || 0, Number(form.units) || 0)
      : null;
  const effectiveGross =
    form.grossAmount.trim() !== "" ? Number(form.grossAmount) : derivedGross;
  const derivedNet =
    effectiveGross != null && Number.isFinite(effectiveGross)
      ? round2(
          effectiveGross -
            (Number(form.taxWithheld) || 0) -
            (Number(form.nhiPremium) || 0) +
            (Number(form.unclaimed) || 0) -
            (Number(form.fee) || 0),
        )
      : null;
  const effectiveNet =
    form.netAmount.trim() !== "" ? Number(form.netAmount) : derivedNet;

  function fail(message: string, advanced = false) {
    if (advanced) setAdvancedOpen(true);
    setFormError(message);
    setFormMsg("");
  }

  function submitForm() {
    const num = (v: string) => Number(v);
    const validDate = (v: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
      const d = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
    };
    if (!form.symbol.trim()) { setFormError("請填代號（例如 00878）。"); return; }
    if (!validDate(form.exDate)) return fail("請選擇有效的除息日。");
    if (!validDate(form.payDate)) return fail("請選擇有效的發放日。");
    if (form.payDate < form.exDate) return fail("發放日不得早於除息日。");
    if (form.perUnit.trim() === "" || !(num(form.perUnit) >= 0)) {
      setFormError("「每單位配息」請填 0 以上的數字。");
      return;
    }
    if (form.units.trim() === "" || !(num(form.units) > 0)) {
      setAdvancedOpen(true);
      setFormError("「持有單位」需大於 0（在「更多欄位」內）。");
      return;
    }
    const numericFields: Array<[string, string]> = [
      ["扣補繳稅額", form.taxWithheld],
      ["補充保費", form.nhiPremium],
      ["未領息", form.unclaimed],
      ["郵／匯費", form.fee],
    ];
    for (const [label, v] of numericFields) {
      if (v.trim() === "" || !Number.isFinite(num(v)) || num(v) < 0)
        return fail(`「${label}」請填 0 以上的數字。`, true);
    }
    if (
      form.grossAmount.trim() !== "" &&
      (!Number.isFinite(num(form.grossAmount)) || num(form.grossAmount) < 0)
    )
      return fail("「分配金額」請填 0 以上的數字。", true);
    if (
      form.netAmount.trim() !== "" &&
      (!Number.isFinite(num(form.netAmount)) || num(form.netAmount) < 0)
    )
      return fail("「實收金額」請填 0 以上的數字。", true);
    if (effectiveGross == null || !Number.isFinite(effectiveGross))
      return fail("分配金額無法推算，請在「更多欄位」填分配金額。", true);
    if (effectiveNet == null || !Number.isFinite(effectiveNet))
      return fail("實收金額無法推算，請在「更多欄位」填實收金額。", true);
    if (effectiveNet < 0)
      return fail(
        "扣項（稅／保費／匯費）合計超過分配總額，實收為負，請檢查；通知書實收金額可直接填「實收金額」覆寫推算。",
        true,
      );
    const bd: Array<{ code: string; label: string; amount: number }> = [];
    for (const row of breakdown) {
      if (!row.code.trim() && !row.label.trim() && !row.amount.trim()) continue;
      const amt = Number(row.amount);
      if (!Number.isFinite(amt))
        return fail("所得類別明細的金額請填數字。", true);
      bd.push({ code: row.code.trim(), label: row.label.trim(), amount: amt });
    }
    setFormError("");
    setFormMsg("");
    saveMut.mutate({
      id: editingId,
      symbol: form.symbol.trim(),
      account: form.account,
      name: form.name.trim(),
      currency: "台幣",
      exDate: form.exDate,
      payDate: form.payDate,
      units: num(form.units),
      perUnit: num(form.perUnit),
      grossAmount: effectiveGross,
      taxWithheld: num(form.taxWithheld),
      nhiPremium: num(form.nhiPremium),
      unclaimed: num(form.unclaimed),
      fee: num(form.fee),
      netAmount: effectiveNet,
      paymentMethod: form.paymentMethod.trim(),
      bankAccount: form.bankAccount.trim(),
      breakdown: bd,
      source: form.source.trim(),
      note: form.note.trim() ? form.note.trim() : null,
      confirmed:
        form.confirmed === "confirmed"
          ? true
          : form.confirmed === "pending"
            ? false
            : null,
    });
  }

  function startEdit(r: DividendRecord) {
    setEditingId(r.id);
    setForm({
      symbol: r.symbol,
      account: r.account,
      name: r.name,
      exDate: r.exDate,
      payDate: r.payDate,
      units: String(r.units),
      perUnit: String(r.perUnit),
      grossAmount: String(r.grossAmount),
      taxWithheld: String(r.taxWithheld),
      nhiPremium: String(r.nhiPremium),
      unclaimed: String(r.unclaimed),
      fee: String(r.fee),
      netAmount: String(r.netAmount),
      paymentMethod: r.paymentMethod,
      bankAccount: r.bankAccount,
      source: r.source,
      note: r.note ?? "",
      confirmed:
        r.confirmed === true
          ? "confirmed"
          : r.confirmed === false
            ? "pending"
            : "",
    });
    setBreakdown(
      r.breakdown.map((b) => ({
        code: b.code,
        label: b.label,
        amount: String(b.amount),
      })),
    );
    // 進階欄位有值就自動展開，編輯時看得到全部內容。
    setAdvancedOpen(
      Boolean(
        r.account ||
          r.name ||
          r.bankAccount ||
          r.source ||
          r.note ||
          r.breakdown.length > 0 ||
          r.confirmed != null ||
          r.taxWithheld !== 0 ||
          r.nhiPremium !== 0 ||
          r.unclaimed !== 0 ||
          r.fee !== 0 ||
          (r.paymentMethod && r.paymentMethod !== "匯款"),
      ),
    );
    setFormError("");
    setFormMsg("");
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setBreakdown([]);
    setAdvancedOpen(false);
    setFormError("");
    setFormMsg("");
  }

  return (
    <section className="card" aria-label="股息入帳紀錄">
      <h3>
        股息入帳紀錄{" "}
        <span className="mode-badge real">實際入帳・收益分配通知書</span>
        <InfoTip text={`每一筆都是實際收到的配息，金額照收益分配通知書逐項記錄：持有單位、每單位分配金額、分配金額、扣補繳稅額、補充保費、未領息、郵／匯費與實付金額，並附通知書的所得類別明細。紀錄依券商帳戶分開列（帳號一／帳號二，平均成本也分開記），但合計一律把兩個帳戶加在一起算。與行事曆的除息預告（預估／排定）不同，這裡只記真正入帳的數字；發放日還沒到的會標示「待入帳」，不計入已入帳合計。`} />
      </h3>

      {actionError && (
        <p className="sub" role="alert" style={{ color: "var(--down)" }}>
          {actionError}
        </p>
      )}
      {!publicDemo && (
        <>
      <h3 style={{ marginTop: 16 }}>
        {editingId != null ? "股息入帳・編輯紀錄" : "股息入帳・新增紀錄"}
      </h3>
      <form
        ref={formRef}
        aria-label={editingId != null ? "編輯股息入帳紀錄" : "新增股息入帳紀錄"}
        onSubmit={(e) => {
          e.preventDefault();
          submitForm();
        }}
      >
        <div className="mf-grid">
          <label className="mf-field">
            <span>代號（必填）</span>
            <input
              {...FIELDS.addDividendRecord.symbol}
              value={form.symbol}
              onChange={set("symbol")}
              placeholder="00878"
            />
          </label>
          <label className="mf-field">
            <span>除息日（必填）</span>
            <input
              {...FIELDS.addDividendRecord.exDate}
              type="date"
              value={form.exDate}
              onChange={set("exDate")}
            />
          </label>
          <label className="mf-field">
            <span>發放日（必填）</span>
            <input
              {...FIELDS.addDividendRecord.payDate}
              type="date"
              value={form.payDate}
              onChange={set("payDate")}
            />
          </label>
          <label className="mf-field">
            <span>每單位配息（元，必填）</span>
            <input
              inputMode="decimal"
              {...FIELDS.addDividendRecord.perUnit}
              value={form.perUnit}
              onChange={set("perUnit")}
              placeholder="1.25"
            />
          </label>
        </div>
        <p className="mf-computed">
          分配總額{" "}
          {effectiveGross != null && Number.isFinite(effectiveGross)
            ? `NT$${fmtInt(round2(effectiveGross))}`
            : "—（填持有單位後推算）"}
          ・實收{" "}
          {effectiveNet != null && Number.isFinite(effectiveNet)
            ? `NT$${fmtInt(round2(effectiveNet))}`
            : "—"}
          {form.netAmount.trim() !== ""
            ? "（通知書實收金額優先）"
            : "（未填實收時自動推算）"}
        </p>
        <button
          type="button"
          className="refresh-btn"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((v) => !v)}
        >
          {advancedOpen ? "收合更多欄位" : "更多欄位（帳戶、持有單位、實收金額、確認狀態、通知書明細）"}
        </button>
        {advancedOpen && (
          <>
            <div className="strat-grid" style={{ marginTop: 10 }}>
              <label className="strat-field">
                <span>券商帳戶</span>
                <select
                  className="strat-select"
                  value={form.account}
                  onChange={set("account")}
                  aria-label="券商帳戶"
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
                <span>分配金額（留空自動推算）</span>
                <input
                  inputMode="decimal"
                  {...FIELDS.addDividendRecord.grossAmount}
                  value={form.grossAmount}
                  onChange={set("grossAmount")}
                  placeholder="62500"
                />
              </label>
              <label className="strat-field">
                <span>實收金額（留空自動推算，通知書優先）</span>
                <input
                  inputMode="decimal"
                  {...FIELDS.addDividendRecord.netAmount}
                  value={form.netAmount}
                  onChange={set("netAmount")}
                  placeholder="62490"
                />
              </label>
              <label className="strat-field">
                <span>人工確認狀態</span>
                <select
                  className="strat-select"
                  value={form.confirmed}
                  onChange={set("confirmed")}
                  aria-label="人工確認狀態"
                >
                  <option value="">未記錄（依發放日入帳）</option>
                  <option value="confirmed">已確認實收</option>
                  <option value="pending">待確認</option>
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
                  placeholder="銀行名稱（選填）"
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
                        bd.map((b, j) =>
                          j === i ? { ...b, code: e.target.value } : b,
                        ),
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
                        bd.map((b, j) =>
                          j === i ? { ...b, label: e.target.value } : b,
                        ),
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
                  setBreakdown((bd) => [
                    ...bd,
                    { code: "", label: "", amount: "" },
                  ])
                }
              >
                ＋ 加一列所得類別
              </button>
            </div>
          </>
        )}
        {formError && (
          <p
            className="sub"
            role="alert"
            style={{ color: "var(--down)", marginTop: 10 }}
          >
            {formError}
          </p>
        )}
        {formMsg && <p className="sub" style={{ marginTop: 10 }}>{formMsg}</p>}
        <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="submit"
            className="refresh-btn"
            disabled={saveMut.isPending}
          >
            {saveMut.isPending
              ? "儲存中…"
              : editingId != null
                ? "儲存修改"
                : "新增股息入帳"}
          </button>
          {editingId != null && (
            <button
              type="button"
              className="refresh-btn"
              onClick={cancelEdit}
              disabled={saveMut.isPending}
            >
              取消編輯
            </button>
          )}
        </div>
      </form>
        </>
      )}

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
          minHeight: 44,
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
          尚無入帳紀錄。用上方表單新增，通知書明細在「更多欄位」補齊。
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
                          onEdit={() => startEdit(r)}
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
                        onEdit={() => startEdit(r)}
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

    </section>
  );
}
