// 美國 PCE／GDP 公布對照卡（今日頁「事件」組，2026-12-21 新增）。
// 前值由使用者提供並寫死在此：核心 PCE 年增 3.3%、GDP 年化 4.3%。
// 實際值待 2026-12-23 21:30（台北時間）公布後由使用者填入，經
// setMacroReleaseActual 存進 macro_release_actuals，重新整理不消失；
// 清空輸入存檔即回到「待公布」。12/25 台股休市，公布後第一個
// 台股反應日是 12/24。

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "./action-fields";
import { api } from "./api";
import type { Actions } from "../../server/src/actions";
import { qk } from "./query-keys";

const FIELDS = actionFields<typeof Actions>();

type MacroKey = "core-pce-yoy" | "gdp-annualized";

const INDICATORS: {
  key: MacroKey;
  label: string;
  prior: number;
  priorNote: string;
}[] = [
  {
    key: "core-pce-yoy",
    label: "美國 11 月核心 PCE（年增）",
    prior: 3.3,
    priorNote: "前值 3.3%",
  },
  {
    key: "gdp-annualized",
    label: "美國 Q3 GDP 三估（年化季增）",
    prior: 4.3,
    priorNote: "前值 4.3%",
  },
];

function fmtMacroPct(v: number): string {
  return `${v.toFixed(1)}%`;
}

function fmtDiff(actual: number, prior: number): string {
  const d = Math.round((actual - prior) * 10) / 10;
  if (d === 0) return "與前值相同";
  return `較前值${d > 0 ? "高" : "低"} ${Math.abs(d).toFixed(1)} 個百分點`;
}

function IndicatorRow({
  indicator,
  actual,
  updatedAt,
}: {
  indicator: (typeof INDICATORS)[number];
  actual: number | null;
  updatedAt: string | null;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: (actualValue: number | null) =>
      api.setMacroReleaseActual({ key: indicator.key, actualValue }),
    onSuccess: () => {
      setDraft(null);
      setError(null);
      queryClient.invalidateQueries({ queryKey: qk.macroRelease() });
    },
    onError: (e) => {
      setError(e instanceof Error ? e.message : "儲存失敗，請再試一次");
    },
  });

  const inputValue = draft ?? (actual != null ? String(actual) : "");

  const submit = () => {
    const trimmed = inputValue.trim();
    if (trimmed === "") {
      save.mutate(null);
      return;
    }
    const value = Number(trimmed);
    if (!Number.isFinite(value)) {
      setError("請輸入數字，例如 3.2");
      return;
    }
    save.mutate(value);
  };

  return (
    <div
      style={{
        border: "1px solid var(--border)",
        borderRadius: "var(--radius-sm, 10px)",
        padding: "12px 14px",
        background: "var(--soft, transparent)",
        minWidth: 0,
      }}
    >
      <div style={{ fontSize: 13, fontWeight: 600 }}>{indicator.label}</div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "4px 18px",
          marginTop: 6,
          fontSize: 14,
        }}
      >
        <span>
          前值{" "}
          <strong className="num" style={{ fontSize: 18 }}>
            {fmtMacroPct(indicator.prior)}
          </strong>
        </span>
        <span>
          實際值{" "}
          {actual != null ? (
            <strong className="num" style={{ fontSize: 18 }}>
              {fmtMacroPct(actual)}
            </strong>
          ) : (
            <span style={{ color: "var(--dim)" }}>待公布</span>
          )}
        </span>
        {actual != null && (
          <span style={{ color: "var(--dim)" }}>
            {fmtDiff(actual, indicator.prior)}
          </span>
        )}
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginTop: 10,
          flexWrap: "wrap",
        }}
      >
        <label
          htmlFor={`macro-actual-${indicator.key}`}
          style={{ fontSize: 13, color: "var(--dim)" }}
        >
          填入實際值（%）
        </label>
        <input
          id={`macro-actual-${indicator.key}`}
          {...FIELDS.setMacroReleaseActual.actualValue}
          type="number"
          inputMode="decimal"
          value={inputValue}
          placeholder="待 12/23 21:30 公布"
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
          style={{ width: 150, maxWidth: "55vw" }}
        />
        <button
          type="button"
          onClick={submit}
          disabled={save.isPending}
          aria-label={`儲存${indicator.label}實際值`}
        >
          {save.isPending ? "儲存中…" : "儲存"}
        </button>
        {actual != null && updatedAt && (
          <span style={{ fontSize: 12, color: "var(--dim)" }}>
            已填入・{updatedAt}
          </span>
        )}
      </div>
      {error && (
        <p role="alert" style={{ fontSize: 13, marginTop: 6 }}>
          {error}
        </p>
      )}
    </div>
  );
}

export function MacroReleaseCard() {
  const query = useQuery({
    queryKey: qk.macroRelease(),
    queryFn: () => api.getMacroReleaseActuals({}),
  });

  const byKey = new Map(
    (query.data?.rows ?? []).map((r) => [r.key, r] as const),
  );

  return (
    <section className="card" aria-label="美國 PCE 與 GDP 公布對照">
      <h3>美國 PCE／GDP 公布對照</h3>
      <p className="sub">
        12/23（三）21:30 台北時間公布・12/25 台股休市，公布後第一個台股反應日是
        12/24
      </p>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(260px, 100%), 1fr))",
          gap: 12,
          marginTop: 10,
        }}
      >
        {INDICATORS.map((indicator) => {
          const row = byKey.get(indicator.key);
          return (
            <IndicatorRow
              key={indicator.key}
              indicator={indicator}
              actual={row?.actualValue ?? null}
              updatedAt={
                row?.updatedAt
                  ? new Date(row.updatedAt).toLocaleString("zh-TW", {
                      month: "numeric",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    })
                  : null
              }
            />
          );
        })}
      </div>
      {query.isError && (
        <p role="alert" style={{ fontSize: 13, marginTop: 8 }}>
          已填入的實際值載入失敗；前值照常顯示，重新整理後再試。
        </p>
      )}
      <p style={{ fontSize: 12.5, color: "var(--dim)", marginTop: 10 }}>
        前值：核心 PCE 年增 3.3%、GDP 年化 4.3%。實際值公布後填入並儲存，
        會自動算與前值的差距；清空欄位再儲存即回到「待公布」。
      </p>
    </section>
  );
}
