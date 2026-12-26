import { PAGE_CATEGORIES, type PageKey } from "../data";

// 主分類（P4 資訊架構，與 Space 統一）：今日/資產/市場/研究/
// 策略/設定，定義在 data.ts PAGE_CATEGORIES；本檔為自架相容
// 形狀（key=分類第一頁，供公開展示與既有呼叫端以 PageKey
// 導覽），items 涵蓋全部頁面各一次。
export const sections: { key: PageKey; label: string; items: PageKey[] }[] =
  PAGE_CATEGORIES.map((c) => ({
    key: c.pages[0] as PageKey,
    label: c.label,
    items: [...c.pages] as PageKey[],
  }));
