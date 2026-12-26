// services/ctx — ambient store ctx (P2 自 core.ts 拆出；自架版
// 委派 action-context 的 AsyncLocalStorage 實作，Space 版為模組
// 槽——自架隔離層較佳，維持自架實作、介面一致）。
// action handler 包裝把當前 Ctx 放進 ambient 槽，深層 fetch
// helper 經 storeCtx() 取用；只用於公開行情快取讀寫，永不用於
// viewer/owner 檢查或使用者紀錄。
import type { Ctx } from "../runtime";

export { storeCtx, withStore } from "../action-context";

/** Space 版模組槽 setter；自架以 AsyncLocalStorage withStore 包裝
 *  handler（actions.ts），此 setter 為介面相容保留、不寫槽。 */
export function setAmbientStoreCtx(_value: Ctx | null): void {}
