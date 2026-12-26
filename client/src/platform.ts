// platform — 平台專屬能力介面（與 Space 版同名同路徑）。
// 共用頁面透過此介面取得平台能力，不直接綁 Space/自架實作；
// 未提供的能力為 undefined，共用頁面須能降級顯示。
import type { ComponentType } from "react";
import { api } from "./api";

export const platform: {
  /** 系統設定與維護頁（自架版 operations.tsx 註冊）。 */
  Maintenance?: ComponentType;
  /** 股息人工確認實收 / 改回待確認。 */
  confirmReceipt?: (id: number, confirmed: boolean) => Promise<void>;
  /** 持股/交易/股息匯出下載。 */
  exportPortfolio?: (format: "csv" | "excel") => Promise<void>;
} = {
  confirmReceipt: async (id, confirmed) => {
    const r = await api.confirmDividendRecord({ id, confirmed });
    if (!r.ok) throw new Error(r.message);
  },
  exportPortfolio: async (format) => {
    const r = await api.exportPortfolioData({ format });
    const blob = new Blob([r.content], { type: r.mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = r.filename;
    a.click();
    URL.revokeObjectURL(url);
  },
};
