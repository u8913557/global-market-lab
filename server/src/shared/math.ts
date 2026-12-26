// shared/math — 跨端純函式（server/client、自架同步同名同路徑）。
// P2 收斂 round2 / pctChange / dividendAmount / valuePosition 的
// 重複實作；每個函式保留原呼叫端的算術形式（浮點結果逐位不變），
// 不同形式（ratio 形 vs diff 形）明示分開，不假裝等價。

/** 四捨五入到小數 2 位（金額/百分比顯示口徑，全站一致）。 */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** 漲跌幅 %，ratio 形：(current/base − 1) × 100，未四捨五入。
 *  原 engine 與多數 service 的寫法；base 為 0/非有限時結果為
 *  Infinity/NaN，守門由呼叫端負責（與原 inline 寫法相同）。 */
export function pctChange(current: number, base: number): number {
  return (current / base - 1) * 100;
}

/** 漲跌幅 %，diff 形：((current − base)/base) × 100，未四捨五入。
 *  與 pctChange 數學等價但浮點尾數可能差最後一位；原 diff 形
 *  呼叫端改用本函式，數值逐位不變。 */
export function pctChangeDiff(current: number, base: number): number {
  return ((current - base) / base) * 100;
}

/** 股息金額：每單位配息 × 股數，四捨五入到分。
 *  （dividend-cashflow 原寫法 round2(perUnit × shares)。） */
export function dividendAmount(perUnit: number, shares: number): number {
  return round2(perUnit * shares);
}

/** 單一部位市值：有報價 = round2(price × shares)；
 *  無報價 = null（不可得，非 0/成本 — P1 統一估值語意）。 */
export function valuePosition(
  shares: number,
  price: number | null,
): number | null {
  return price != null ? round2(price * shares) : null;
}
