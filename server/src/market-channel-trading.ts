import { type Ctx } from "./runtime";
import { ensureSimSeed } from "./market-simulation-seed";
import {
  CHANNEL_KEY,
  CHANNEL_OPEN_DATE,
  CHANNEL_SIGNAL_LOCK_START,
  loadChannelStateRow,
  maybeLockChannelSignal,
  monthsCovering,
  rebalanceChannelAccount,
  repairSimLedgerIfTorn,
  saveChannelState,
  simAccountPositions,
  type ChannelSignalLockResult,
  upsertSimSnapshot,
} from "./shared-simulation-engine";
import * as schema from "./schema";
import { and, eq } from "drizzle-orm";
import { fetchStockDayCloses, loadChannelSignal } from "./market-channel-inputs";
import { round2, taipeiNowParts } from "./shared-market-runtime";

/** Daily-close processing for the 轉折通道 account, run by the
 *  closing batch: for every completed session not yet processed
 *  (catching up in order after missed days), adjust at that
 *  session's close toward the previous session's signal target.
 *  Era 1's opening session (2026-12-11) is special: the opening
 *  allocation targets that close's own signal. Idempotent — the
 *  sim_channel_state ledger records processed sessions, and a
 *  session whose STOCK_DAY closes are unavailable stops the run
 *  for a later retry instead of trading on a guessed price. */
export async function runChannelClose(
  ctx: Ctx,
): Promise<{ ok: boolean; message: string; actions: string[] }> {
  await ensureSimSeed(ctx);
  // Never rebalance on a torn ledger (no-op when healthy).
  await repairSimLedgerIfTorn(ctx);
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.simAccounts)
    .where(eq(schema.simAccounts.key, CHANNEL_KEY))
    .limit(1);
  const account = rows[0];
  if (!account) {
    return { ok: false, message: "轉折通道帳本尚未建立", actions: [] };
  }
  const signal = await loadChannelSignal(ctx);
  if (!signal) {
    return {
      ok: false,
      message: "加權指數歷史不足，轉折通道訊號未計算",
      actions: [],
    };
  }
  const state = await loadChannelStateRow(ctx, account.era);
  const lastProcessed = state?.lastProcessedDate ?? null;
  const pending = signal.days.filter(
    (d) =>
      d.date >= account.startDate &&
      (lastProcessed == null || d.date > lastProcessed),
  );
  const actions: string[] = [];
  let processedThrough = lastProcessed;
  let appliedTarget = state?.appliedTarget ?? null;

  if (pending.length > 0) {
    const first = pending[0];
    const last = pending[pending.length - 1];
    if (first && last) {
      const months = monthsCovering(first.date, last.date);
      const [closes0050, closes00631L] = await Promise.all([
        fetchStockDayCloses("0050", months),
        fetchStockDayCloses("00631L", months),
      ]);
      for (const day of pending) {
        const idx = signal.days.findIndex((d) => d.date === day.date);
        const prev = idx > 0 ? signal.days[idx - 1] : undefined;
        const isOpening =
          account.era === 1 && day.date === CHANNEL_OPEN_DATE;
        const desired = isOpening ? day.target : (prev?.target ?? day.target);
        const p0050 = closes0050.get(day.date);
        const p00631L = closes00631L.get(day.date);
        if (p0050 == null || p00631L == null) {
          actions.push(
            `轉折通道：${day.date} 的 0050／00631L 收盤價尚未取得（證交所 STOCK_DAY），本日調整延後至下次收盤批次。`,
          );
          break;
        }
        const prevRuleText =
          prev?.rule === "vote5"
            ? `五 k 投票 ${prev.votes}/5 票`
            : "k=3";
        const signalText = isOpening
          ? `轉折通道開局配置（${day.date} 收盤訊號目標 ${desired} 倍）：50% 資金買進 0050、其餘現金`
          : `轉折通道訊號（${prev?.date ?? day.date} 收盤${prevRuleText}，目標 ${desired} 倍）：${day.date} 收盤調整到位`;
        const lines = await rebalanceChannelAccount(
          ctx,
          account,
          day.date,
          desired,
          { "0050": p0050, "00631L": p00631L },
          signalText,
        );
        actions.push(...lines);
        appliedTarget = desired;
        processedThrough = day.date;
        // Equity snapshot at this session's closes.
        const posRows = await simAccountPositions(ctx, account.key);
        let positionsValue = 0;
        for (const p of posRows) {
          if (p.shares <= 0) continue;
          const px =
            p.symbol === "0050"
              ? p0050
              : p.symbol === "00631L"
                ? p00631L
                : p.avgCost;
          positionsValue += px * p.shares;
        }
        positionsValue = round2(positionsValue);
        await upsertSimSnapshot(
          ctx,
          account.key,
          day.date,
          account.cash,
          positionsValue,
          round2(account.cash + positionsValue),
          account.era,
        );
      }
    }
  }

  await saveChannelState(ctx, account.era, signal, {
    lastProcessedDate: processedThrough ?? undefined,
    appliedTarget: appliedTarget ?? undefined,
  });
  // Daily signal lock: freeze today's signal (same-day only,
  // from go-live; never backfilled). A refused or failed lock
  // is named in the returned message with its reason — a miss
  // is never backfilled, so this message (kept in the batch
  // run history) is the only trace of why that session is
  // absent from the half-year review sample.
  const lockResult: ChannelSignalLockResult = await maybeLockChannelSignal(
    ctx,
    account.era,
    signal,
  ).catch((err: unknown) => ({
    locked: false,
    alreadyLocked: false,
    reason: `今日訊號未鎖定：鎖定寫入失敗（${err instanceof Error ? err.message : String(err)}）`,
  }));
  // Previous-session gap check (alert only, never backfill):
  // the most recent completed session before today should
  // already carry a lock row once go-live has passed; if it
  // does not, that session was missed and stays missing, but
  // say so here so the gap is discovered the next batch
  // instead of at the half-year review.
  const todayTaipei = taipeiNowParts().today;
  const prevSession = [...signal.days]
    .reverse()
    .find((d) => d.date < todayTaipei);
  let prevGapNote = "";
  if (prevSession && prevSession.date >= CHANNEL_SIGNAL_LOCK_START) {
    const prevLockRows = await db
      .select({ id: schema.simChannelSignalLocks.id })
      .from(schema.simChannelSignalLocks)
      .where(
        and(
          eq(schema.simChannelSignalLocks.accountKey, CHANNEL_KEY),
          eq(schema.simChannelSignalLocks.date, prevSession.date),
        ),
      )
      .limit(1)
      .catch(() => null);
    if (prevLockRows != null && prevLockRows.length === 0) {
      prevGapNote = `；警告：前一交易日 ${prevSession.date} 訊號未鎖定（漏鎖，依設計不回補，半年評比樣本將缺此日）`;
    }
  }
  const lockNote = lockResult.locked
    ? lockResult.alreadyLocked
      ? `，${signal.latest.date} 訊號先前已鎖定存檔`
      : `，${signal.latest.date} 訊號已鎖定存檔`
    : `；${lockResult.reason ?? "今日訊號未鎖定：原因不明"}`;
  const s = signal.latest;
  return {
    ok: true,
    message: `轉折通道訊號（${s.date} 收盤 ${Math.round(s.close).toLocaleString("zh-TW")}，${s.rule === "vote5" ? `五 k 投票 ${s.votes}/5 票` : "k=3"}）：k=3 參考通道 ${Math.round(s.lower).toLocaleString("zh-TW")}／S ${Math.round(s.mid).toLocaleString("zh-TW")}／${Math.round(s.upper).toLocaleString("zh-TW")}，目標 ${s.target} 倍${actions.length > 0 ? `，本次調整 ${actions.length} 筆` : "，無需調整"}${lockNote}${prevGapNote}`,
    actions,
  };
}
