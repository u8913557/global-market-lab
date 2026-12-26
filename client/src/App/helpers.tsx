// App/helpers — P3 自 App.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { labels as methodNames } from "../../../server/src/strategy-registry";
import { api } from "../api";
import type { ApiResponse } from "../api";

export type Ledger = ApiResponse<typeof api, "getLedger">;
type CalEvent = ApiResponse<typeof api, "getCalendar">["events"][number];

// "2026-12-01T06:10:05.000Z" -> "12/1 14:10"（Asia/Taipei) — the
// per-section last-updated labels in the Today page dateline.
// 到分鐘；war-room 版到秒（fmtFetchedAtSecond），兩者勿混用。
export function fmtFetchedAtMinute(iso: string | null | undefined): string {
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


export function weekdayLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  const names = ["日", "一", "二", "三", "四", "五", "六"];
  return `星期${names[d.getDay()] ?? ""}`;
}

// Next weekday (Mon–Fri) after an ISO date — the estimated target
// session of a preview computed from that day's close. Exchange
// holidays are not accounted for; the label says 預估.
export function nextSessionLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  do {
    d.setDate(d.getDate() + 1);
  } while (d.getDay() === 0 || d.getDay() === 6);
  const names = ["日", "一", "二", "三", "四", "五", "六"];
  return `${d.getMonth() + 1}/${d.getDate()}（星期${names[d.getDay()] ?? ""}）`;
}

// Display-only cleanup for 法說會 details in the Today's 近期大事
// summary list: the stored detail is "地點：{venue}・{agenda}" where
// the venue carries a full street address in parentheses and the
// agenda is the same MOPS boilerplate sentence on every row. The
// summary keeps the venue (minus the parenthetical address) and the
// hosting broker when the boilerplate names one; the full text
// stays untouched on the 行事曆 page.
export function slimEventDetail(e: CalEvent): string | null {
  const d = e.detail;
  if (!d) return d;
  if (e.kind !== "conference") return d;
  const parts = d.split("・");
  const first = parts[0] ?? "";
  const hasVenue = first.startsWith("地點：");
  const venue = hasVenue
    ? first
        .replace(/^地點：/, "")
        .replace(/[（(][^（）()]*[）)]/g, "")
        .trim()
    : "";
  const rest = (hasVenue ? parts.slice(1) : parts).join("・");
  const host = rest.match(/受邀參加由?(.+?)(?:所)?舉辦/)?.[1]
    ?.replace(/股份有限公司$/, "")
    .trim();
  const out: string[] = [];
  if (venue) out.push(`地點：${venue}`);
  if (host) out.push(`${host}主辦`);
  else if (
    rest &&
    !/受邀參加|舉辦之|營運概況|公司簡介|說明本公司|報告本公司/.test(rest)
  )
    out.push(rest);
  return out.length > 0 ? out.join("・") : d;
}

// Switchable methods for the Today page's 大盤預測 hero. Only tracks
// that issue a next-session direction call under the shared
// >=55% / <=45% rule are listed: gp (方法1, the default), tech
// （方法3）, arima （方法4）, lstm （方法5）, hht （方法7） and
// bbands （方法8）.
// 方法2・口訣 is a same-day scenario record, not a next-session
// forecast, and 方法6・週期望值 is a weekly-frequency call, so
// neither is deliberately offered here.
export const PRED_METHODS = [
  {
    key: "gp",
    label: methodNames.gp,
    note: "方法 1・gp 式大盤預測模型（公開訊號加權）",
  },
  {
    key: "tech",
    label: methodNames.tech,
    note: "方法 3・技術指標投票（KD／RSI／MACD／均線／布林帶五票＋美股／日經／韓股三票，多數決）",
  },
  {
    key: "arima",
    label: methodNames.arima,
    note: "方法 4・ARIMAX 統計基準（指數序列自我迴歸，美股與日韓漲跌為外生變數）",
  },
  {
    key: "lstm",
    label: methodNames.lstm,
    note: "方法 5・LSTM 深度學習（AI 序列預測，於每日鎖定時產生，無即時試算）",
  },
  {
    key: "hht",
    label: methodNames.hht,
    note: "方法 7・HHT 週期預測（EMD 經驗模態分解＋希爾伯特轉換，依主導週期相位推估方向）",
  },
  {
    key: "bbands",
    label: methodNames.bbands,
    note: "方法 8・布林帶均值回歸（與模擬交易布林帶帳戶同規則：指數收盤下穿下軌偏漲、上穿上軌偏跌，未穿越持平）",
  },
] as const;
export type PredMethodKey = (typeof PRED_METHODS)[number]["key"];

// Today page functional groups (2026-12-12): the page's blocks are
// split into five groups behind a sticky button bar so the page no
// longer grows block after block. One group shows at a time
// (default: the first, 大盤）; the 問一問 card and the dateline stay
// above the bar and never switch. Grouping is presentation only —
// every block keeps its content, numbers and data source, and each
// group's queries only run once that group is opened (same actions,
// same query keys / cache as before).
//   大盤：大盤總覽（含道氏判定摘要列，點進道氏組）、大盤走勢
//   預測：大盤預測、國際指數、AI 日報
//   排行：類股強弱、全市場排行・行情
//   事件：近期大事、持股相關公告
//   道氏：道氏理論完整工具（2026-12-16 自獨立主頁併入，理論
//     長文預設收合；與大盤組摘要列共用同一 getDowTheory 快取）
//   來源：資料來源
export const TODAY_GROUPS = [
  { key: "market", label: "大盤" },
  { key: "forecast", label: "預測" },
  { key: "rank", label: "排行" },
  { key: "events", label: "事件" },
  { key: "dow", label: "道氏" },
  { key: "sources", label: "來源" },
] as const;
export type TodayGroupKey = (typeof TODAY_GROUPS)[number]["key"];
