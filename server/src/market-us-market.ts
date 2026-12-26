import { type Ctx } from "./runtime";
import {
  intlCorrelation,
  intlSessionStatus,
  loadIntlSnapshot,
  saveIntlSnapshot,
  type UsMarketOut,
} from "./shared-international";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";

export async function computeUsMarket(ctx?: Ctx): Promise<UsMarketOut> {
  // Same shared snapshot 方法1/開盤前預估/日報 read — the card can
  // no longer show a different intl close than the votes beside it.
  const market = await loadSharedMarketSnapshot();
  const intl = market.intl;
  const history = market.indexHistory;
  const indices: UsMarketOut["indices"] = intl.map((d) => {
    const last = d.days[d.days.length - 1];
    // VIX rises when fear rises — its same-direction share vs the
    // TAIEX would read backwards, so no correlation is reported.
    const corr =
      d.def.key !== "vix" && history.length >= 30
        ? intlCorrelation(d, history)
        : { samples: 0, corr: null, sameDirRate: null };
    return {
      key: d.def.key,
      name: d.def.name,
      group: d.def.group,
      displayOnly: d.def.displayOnly ?? false,
      date: last?.date ?? "",
      close: last?.close ?? 0,
      changePct: last?.changePct ?? 0,
      status: last ? intlSessionStatus(d.def, last) : "prev_close",
      corrSamples: corr.samples,
      corr: corr.corr,
      sameDirRate: corr.sameDirRate,
    };
  });
  if (ctx && indices.length > 0) {
    // Durably record this cache fill (same data, same fill time) so
    // getDataStatus still reports it after a process/VM restart.
    // Write only when the durable record is older than this fill, so
    // cache hits inside the 10-minute TTL don't spam rows — this also
    // covers the warm run, where an earlier step (preview / methods)
    // may have filled the memory cache before step 9 runs. A snapshot
    // failure must never fail the read path.
    try {
      const prev = await loadIntlSnapshot(ctx);
      const snapshotMs = new Date(market.snapshotAt).getTime();
      if (!prev || new Date(prev.fetchedAt).getTime() < snapshotMs) {
        await saveIntlSnapshot(ctx, intl, snapshotMs);
      }
    } catch {
      // Best-effort only; the in-memory cache still serves this call.
    }
  }
  return {
    ok: indices.length > 0,
    message:
      indices.length > 0
        ? "國際指數已更新"
        : "國際指數來源暫時無回應，請稍後再試。",
    indices,
  };
}
