// persist — 本機持久化共用 helper（P3 收斂）。
// 原本三套各自手寫 localStorage try/catch + JSON：導覽狀態
// （App，sessionStorage + localStorage 雙寫）、收藏（shared）、
// ETF 比較籃（etf-cards）。儲存 key 與 JSON 格式逐一不變，
// 既有裝置上存的資料照常讀得回來；各呼叫端的驗證邏輯
// （nav 欄位檢查、籃子上限、收藏 Set）留在原地，只共用
// 讀寫與失敗吞錯（storage 不可用時功能照常、只是不持久化）。

export const NAV_STATE_KEY = "taigu-nav-state-v1";
export const FAVORITES_KEY = "taigu-favorites";
export const BASKET_KEY = "etf-compare-basket-v1";

/** 讀原始字串；sessionFirst 時先看 sessionStorage 再看
 *  localStorage（導覽狀態的原語意）。缺值或 storage 不可用
 *  回 null。 */
export function readPersistedRaw(
  key: string,
  opts?: { sessionFirst?: boolean },
): string | null {
  try {
    if (opts?.sessionFirst) {
      return (
        window.sessionStorage.getItem(key) ??
        window.localStorage.getItem(key)
      );
    }
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** 讀並 JSON.parse；缺值、解析失敗或 storage 不可用回 null，
 *  呼叫端以 null 走各自的預設值（與收斂前 catch 後的預設相同）。 */
export function readPersistedJson(
  key: string,
  opts?: { sessionFirst?: boolean },
): unknown {
  const raw = readPersistedRaw(key, opts);
  if (raw == null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/** JSON.stringify 後寫入；alsoSession 時 sessionStorage 與
 *  localStorage 雙寫同一份字串（導覽狀態的原語意）。失敗吞錯。 */
export function writePersistedJson(
  key: string,
  value: unknown,
  opts?: { alsoSession?: boolean },
): void {
  try {
    const raw = JSON.stringify(value);
    if (opts?.alsoSession) window.sessionStorage.setItem(key, raw);
    window.localStorage.setItem(key, raw);
  } catch {
    // Storage unavailable; the feature just won't persist.
  }
}

/** 移除儲存值；失敗吞錯（記憶體狀態已由呼叫端清掉）。 */
export function removePersisted(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore: in-memory state is already cleared.
  }
}
