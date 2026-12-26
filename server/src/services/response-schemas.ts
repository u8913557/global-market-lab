// services/response-schemas — 跨 route 共用的回應 schema（P2 收斂
// inline response schema：原本 ai-alerts/focus 八處重複
// z.object({ ok, message })）。
import { z } from "../runtime";

export const okMessageResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
});
