// services/sim-checkpoint-handler — 胖 handler 下沉（P2）：
// 自架扁平 routes 的 handler 本體逐字搬移至此，route 只留
// description + request schema 引用 + 一行委派（action 名與順序不變）。
import { type Ctx } from "../runtime";
import {
  z,
} from "../runtime";
import {
  closePriceOn,
  latestStockDayClose,
  loadSimAccountParams,
  repairInterruptedSimRestarts,
  replaySimPositions,
  restartMantraAccount,
  simWriteResponse,
  smaOf,
  twDailyCloses,
  valueSimPositions,
} from "../simulation-engine";
import {
  doRefreshQuote,
} from "../market-quote-refresh";
import {
  ensureSimSeed,
} from "../market-simulation-seed";
import {
  loadPortfolio,
} from "../market-portfolio-archive";
import {
  loadSharedMarketSnapshot,
} from "../market-market-snapshot";
import * as schema from "../schema";
import {
  CHANNEL_KEY,
  maxAffordableShares,
  repairSimLedgerIfTorn,
  simAccountPositions,
  simBuy,
  simSell,
  upsertSimSnapshot,
} from "../shared-simulation-engine";
import {
  ALL_STOCKS,
  latestQuoteBySymbol,
  loadQuoteHealth,
  quoteTimestampMs,
  round2,
  taipeiNowParts,
} from "../shared-market-runtime";
import {
  and,
  asc,
  eq,
  isNull,
  lte,
} from "drizzle-orm";
import {
  SIM_TEMPLATE_ACCOUNTS,
} from "../shared-backtest-model";
import {
  FLAT_BAND,
  techProbability,
} from "../shared-model-params";
import {
  SIM_TRADABLE_SYMBOLS,
  quoteTradeGateError,
} from "../market-runtime";
import {
  isSession,
} from "../trading-calendar";
import {
  fridayOfWeek,
  weeklyWindowLabel,
} from "../shared-prediction-engine";
import {
  bbandsSeries,
} from "../engine";

// Same in-flight guard for runSimCheckpoint: two concurrent calls
// must not both run the checkpoint writes (moved with the handler
// in P2; Space keeps this state in services/daily-report).
let simCheckpointInFlight = false;

export const restartSimAccountRequest = z.object({
      accountKey: z.enum([
        "mantra",
        "gp_model",
        "ma_cross",
        "dca",
        "buyhold",
        "weekly",
        "hht",
        "bbands",
        "channel",
      ]),
    });

export async function handleRestartSimAccount(ctx: Ctx, args: z.infer<typeof restartSimAccountRequest>): Promise<z.infer<typeof simWriteResponse>> {
      const today = taipeiNowParts().today;
      if (args.accountKey === "mantra") {
        const r = await restartMantraAccount(ctx, today);
        if (r.ok) ctx.invalidateQueries();
        return { ok: r.ok, message: r.message, actions: [] };
      }
      await ensureSimSeed(ctx);
      // Complete a torn earlier restart and rebuild any torn
      // cash / positions before valuing the archive (no-ops on a
      // healthy account).
      await repairInterruptedSimRestarts(ctx);
      await repairSimLedgerIfTorn(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.simAccounts)
        .where(eq(schema.simAccounts.key, args.accountKey))
        .limit(1);
      const acc = rows[0];
      if (!acc) {
        return {
          ok: false,
          message: `找不到模擬帳本「${args.accountKey}」，未重新開局。`,
          actions: [],
        };
      }
      // Concurrent-duplicate guard, same as restartMantraAccount:
      // an era opened today with no trades and untouched cash has
      // nothing to archive — a second restart reading state after
      // the first flip must not archive the empty era and skip a
      // generation.
      const eraTradeRows = await db
        .select({ id: schema.simTrades.id })
        .from(schema.simTrades)
        .where(
          and(
            eq(schema.simTrades.accountKey, acc.key),
            eq(schema.simTrades.era, acc.era),
          ),
        )
        .limit(1);
      if (
        acc.startDate === today &&
        eraTradeRows.length === 0 &&
        acc.cash === acc.startingCash
      ) {
        return {
          ok: true,
          message: `${acc.label}本代帳本（第 ${acc.era} 代）今日才開局且尚無交易、現金未動，沒有需要封存的內容，未重複重新開局。`,
          actions: [],
        };
      }
      const quotes = await latestQuoteBySymbol(ctx);
      const channelEtfClose =
        acc.key === CHANNEL_KEY
          ? await latestStockDayClose("00631L", today).catch(() => null)
          : null;
      const posRows = (await simAccountPositions(ctx, acc.key)).filter(
        (p) => p.shares > 0,
      );
      // Archive settlement: unquoted positions are excluded from
      // the frozen totals (partial, flagged via staleSymbols in
      // positionsJson and the note), never valued at cost.
      const valuation = valueSimPositions(
        posRows,
        (symbol) =>
          quotes.get(symbol)?.latest ??
          (symbol === "00631L" ? (channelEtfClose?.close ?? null) : null),
      );
      const finalPositions = posRows.map((p) => ({
        symbol: p.symbol,
        name: p.name,
        shares: p.shares,
        avgCost: p.avgCost,
      }));
      const positionsValue = valuation.quotedValue;
      const finalTotal = round2(acc.cash + positionsValue);
      let archiveStaleSymbols = valuation.staleSymbols;
      const snaps = await db
        .select()
        .from(schema.simSnapshots)
        .where(eq(schema.simSnapshots.accountKey, acc.key))
        .orderBy(asc(schema.simSnapshots.date));
      const closedEra = acc.era;
      // If the closing era already has a snapshot dated today, the
      // archive must end today — otherwise the archived curve loses
      // its final day.
      const endDate = snaps.some(
        (s) => s.era === closedEra && s.date === today,
      )
        ? today
        : ([...snaps]
            .reverse()
            .find(
              (s) =>
                s.era === closedEra &&
                s.date >= acc.startDate &&
                s.date < today,
            )?.date ?? acc.startDate);
      const existing = await db
        .select()
        .from(schema.simAccountArchives)
        .where(
          and(
            eq(schema.simAccountArchives.accountKey, acc.key),
            eq(schema.simAccountArchives.era, closedEra),
          ),
        )
        .limit(1);
      let reportedTotal = finalTotal;
      let archivePartialNote = "";
      if (!existing[0]) {
        let archivePositions = finalPositions;
        let archivePositionsValue = positionsValue;
        let archiveTotal = finalTotal;
        let rebuiltNote = "";
        if (archivePositions.length === 0) {
          // Live positions already gone (torn earlier restart):
          // rebuild the final holdings from the closing era's
          // trade history, valued at that era's end-date closes.
          const rebuilt = await replaySimPositions(ctx, acc.key, closedEra);
          if (rebuilt.length > 0) {
            archivePositions = rebuilt;
            const closeBySymbol = new Map<string, number | null>();
            for (const p of rebuilt) {
              closeBySymbol.set(
                p.symbol,
                await closePriceOn(ctx, p.symbol, endDate),
              );
            }
            const rebuiltValuation = valueSimPositions(
              rebuilt,
              (symbol) => closeBySymbol.get(symbol) ?? null,
            );
            archivePositionsValue = rebuiltValuation.quotedValue;
            archiveStaleSymbols = rebuiltValuation.staleSymbols;
            archiveTotal = round2(acc.cash + archivePositionsValue);
            reportedTotal = archiveTotal;
            rebuiltNote =
              "（最終持股表已遺失，本列持股係由交易紀錄重建，非當時快照）";
          }
        }
        if (archiveStaleSymbols.length > 0) {
          archivePartialNote = `部分缺報價：${archiveStaleSymbols.join("、")} 無報價，未計入封存市值，封存總值為部分總值（不以成本計價）。`;
        }
        const archiveInserted = await db
          .insert(schema.simAccountArchives)
          .values({
            accountKey: acc.key,
            era: closedEra,
            startDate: acc.startDate,
            endDate,
            startingCash: acc.startingCash,
            openingTotal: acc.openingTotal,
            finalCash: acc.cash,
            finalPositionsValue: archivePositionsValue,
            finalTotalAssets: archiveTotal,
            positionsJson: JSON.stringify({
              positions: archivePositions,
              staleSymbols: archiveStaleSymbols,
            }),
            note: `使用者於 ${today} 在模擬交易頁手動重新開局：本列為第 ${closedEra} 代的封存結算（以重新開局當下即時行情結算），交易紀錄保留於 sim_trades（era ${closedEra}）、總值曲線保留於 sim_snapshots（${acc.startDate} 至 ${endDate}）。${rebuiltNote}${archivePartialNote}`,
          })
          .onConflictDoNothing()
          .returning({ id: schema.simAccountArchives.id });
        if (archiveInserted.length === 0) {
          // A concurrent restart claimed the (account, era) archive
          // key first: report ITS archived total, not this run's
          // recomputation, so the message matches the stored row.
          const claimed = await db
            .select()
            .from(schema.simAccountArchives)
            .where(
              and(
                eq(schema.simAccountArchives.accountKey, acc.key),
                eq(schema.simAccountArchives.era, closedEra),
              ),
            )
            .limit(1);
          if (claimed[0]) reportedTotal = claimed[0].finalTotalAssets;
        }
      }
      // Step order (no-transaction fallback): archive insert →
      // opening snapshot → era flip → positions delete LAST.
      await upsertSimSnapshot(
        ctx,
        acc.key,
        today,
        acc.startingCash,
        0,
        acc.startingCash,
        closedEra + 1,
      );
      // Era-conditioned flip, same as restartMantraAccount: zero
      // affected rows means a concurrent restart already flipped
      // — report 已重啟 and do not delete positions, which may
      // already belong to the new era.
      const flipped = await db
        .update(schema.simAccounts)
        .set({
          cash: acc.startingCash,
          openingValue: 0,
          openingTotal: acc.startingCash,
          startDate: today,
          era: closedEra + 1,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.simAccounts.id, acc.id),
            eq(schema.simAccounts.era, closedEra),
          ),
        )
        .returning({ id: schema.simAccounts.id });
      if (flipped.length === 0) {
        ctx.invalidateQueries();
        return {
          ok: true,
          message: `${acc.label}已重新開局（第 ${closedEra} 代已由另一個並行請求封存並開啟新帳本），本次未重複封存或跳代。`,
          actions: [],
        };
      }
      // Delete only the closed generations' positions: a position
      // the new era opened concurrently (era closedEra + 1) must
      // survive. This is the last step and the era has already
      // flipped, so a failure here must not report the restart as
      // failed (a retry would hit the empty-new-era guard): retry
      // once, then report success with the cleanup explicitly
      // pending — repairInterruptedSimRestarts removes era <
      // current rows on the next sim read / checkpoint / restart.
      let cleanupNote = "";
      const deleteClosedPositions = () =>
        db
          .delete(schema.simPositions)
          .where(
            and(
              eq(schema.simPositions.accountKey, acc.key),
              lte(schema.simPositions.era, closedEra),
            ),
          );
      try {
        await deleteClosedPositions();
      } catch (firstErr) {
        try {
          await deleteClosedPositions();
        } catch {
          cleanupNote = `舊代持股列清理失敗（${firstErr instanceof Error ? firstErr.message : String(firstErr)}），已排入下次讀取時的自動修復清理，不影響新帳本。`;
        }
      }
      ctx.invalidateQueries();
      let restartNote = cleanupNote;
      if (args.accountKey === "buyhold") {
        const openRatio =
          (await loadSimAccountParams(ctx)).buyhold.openRatio ?? 100;
        restartNote +=
          openRatio >= 100
            ? "新一代將於第一個檢查點把開局資金全數買進 0050（整張為單位）。"
            : `新一代將於第一個檢查點按開局投入比例 ${openRatio}% 買進 0050（整張為單位），其餘現金保留不動。`;
      }
      if (args.accountKey === CHANNEL_KEY) {
        restartNote +=
          "新一代將於下一個收盤批次依轉折通道訊號目標倍數配置（1.5 倍：50% 0050＋50% 00631L；0.5 倍：50% 0050＋50% 現金）。";
      }
      return {
        ok: true,
        message: `${acc.label}已重新開局：舊帳本（第 ${closedEra} 代，${acc.startDate} 開局）已封存，封存總值 NT$${Math.round(reportedTotal).toLocaleString("en-US")}。${archivePartialNote}新帳本自 ${today} 以現金 NT$${Math.round(acc.startingCash).toLocaleString("en-US")}、零持股開始，規則與參數不變，其他帳戶不受影響。${restartNote}`,
        actions: [],
      };
    }

export const runSimCheckpointRequest = z.object({
      checkpoint: z.enum(["09:05", "12:10", "13:20"]).optional(),
    });

export async function handleRunSimCheckpoint(ctx: Ctx, args: z.infer<typeof runSimCheckpointRequest>): Promise<z.infer<typeof simWriteResponse>> {
      if (!isSession(taipeiNowParts().today)) return {ok:false,message:"非交易日",actions:[]};
      if (simCheckpointInFlight) {
        return {
          ok: false,
          message: "模擬交易檢查點正在執行中，本次呼叫未執行任何交易，請稍候再試。",
          actions: [],
        };
      }
      simCheckpointInFlight = true;
      try {
        await ensureSimSeed(ctx);
        await repairInterruptedSimRestarts(ctx);
        // Never trade on a torn ledger: rebuild cash / positions
        // from the trade history first (no-op when healthy).
        await repairSimLedgerIfTorn(ctx);
        try {
          await doRefreshQuote(ctx);
        } catch {
          // stale quotes are handled by the trade-date guard below
        }
        const db = ctx.db<typeof schema>();
        const quotes = await latestQuoteBySymbol(ctx);
        const today = taipeiNowParts().today;
        // Freshness gate: the checkpoint judges and trades only on
        // a fresh anchor quote. A stale quote (previous session's
        // close intraday, or lagging over 5 minutes after a failed
        // refresh) refuses the whole checkpoint with the reason —
        // repeated failures never re-fire judgments on old prices.
        const health = await loadQuoteHealth(ctx, quotes);
        if (
          health.stale ||
          health.tradeDate !== today ||
          health.sessionState === "pre_open" ||
          health.sessionState === "non_trading_day"
        ) {
          return {
            ok: false,
            message: `報價過期／未更新，本次檢查點未產生判讀、未執行任何交易：${health.staleReason ?? `行情日期為 ${health.tradeDate ?? "—"}，非今日 ${today}（${health.sessionLabel}）`}（來源 ${health.sourceLabel}，報價 ${health.tradeDate ?? "—"} ${health.tradeTime ?? ""}；連續刷新失敗 ${health.consecutiveFailures} 次${health.lastFailureReason ? `，原因：${health.lastFailureReason}` : ""}）。`,
            actions: [],
          };
        }
        const nowMinutes = taipeiNowParts().minutes;
        const checkpoint =
          args.checkpoint ??
          (nowMinutes < 11 * 60
            ? "09:05"
            : nowMinutes < 12 * 60 + 45
              ? "12:10"
              : "13:20");
        const actions: string[] = [];
        const accountRows = await db.select().from(schema.simAccounts);
        // Each account's active panel parameters, read once per
        // checkpoint: a saved change steers this and later checkpoints
        // only — past trades are never recomputed.
        const simParams = await loadSimAccountParams(ctx);
        // Per-symbol freshness: a quote only counts as an execution
        // price when it is dated TODAY and its stored row was
        // refreshed within 15 minutes (a symbol whose MIS batch
        // died while others landed keeps an old fetchedAt and is
        // skipped, even though its trade date is today; an
        // illiquid symbol's last-trade time may lag, but its row
        // is rewritten by every successful batch). Skipped symbols
        // are never traded at a stale price and the skip is
        // reported once per symbol in the run's action lines.
        const checkpointNowMs = taipeiNowParts().nowMs;
        const priceOf = (symbol: string): number | null => {
          const q = quotes.get(symbol);
          if (!q || q.tradeDate !== today || q.latest == null) return null;
          if (
            health.sessionState === "intraday" &&
            (checkpointNowMs - Date.parse(q.fetchedAt)) / 60000 > 15
          ) {
            return null;
          }
          // Yahoo-filled rows are freshly fetched but quote-time
          // delayed (~20 minutes); they never price a checkpoint
          // trade intraday. MIS rows keep the fetchedAt test only.
          if (health.sessionState === "intraday" && q.source === "yahoo") {
            const tradeMs = quoteTimestampMs(q.tradeDate, q.tradeTime);
            if (tradeMs != null && (checkpointNowMs - tradeMs) / 60000 > 5) {
              return null;
            }
          }
          return q.latest;
        };
        const staleNoted = new Set<string>();
        const noteStale = (symbol: string) => {
          if (staleNoted.has(symbol)) return;
          staleNoted.add(symbol);
          const q = quotes.get(symbol);
          actions.push(
            `${symbol}：今日無新價（最新 ${q?.tradeDate || "無報價"}），本次跳過`,
          );
        };
        const staleSymbolsOf = (symbols: string[]): string[] =>
          symbols.filter((s) => priceOf(s) == null);

        for (const tpl of SIM_TEMPLATE_ACCOUNTS) {
          const acc = accountRows.find((r) => r.key === tpl.key);
          if (!acc) continue;
          try {
            if (tpl.key === "buyhold") {
              // Opening move only: the first checkpoint on/after the
              // start date invests the opening ratio of the NT$1,000,000
              // opening cash into 0050 in whole lots (the panel's
              // openRatio, default 100%); the rest of the cash stays
              // put and the account never trades again. Only the
              // CURRENT era's trades count — after a manual restart
              // the new era makes its own opening buy at the ratio
              // then in force.
              const own = await db
                .select()
                .from(schema.simTrades)
                .where(
                  and(
                    eq(schema.simTrades.accountKey, acc.key),
                    eq(schema.simTrades.era, acc.era),
                  ),
                )
                .limit(1);
              if (own.length > 0) continue;
              const price = priceOf("0050");
              if (price == null) {
                noteStale("0050");
                continue;
              }
              const openRatio = simParams.buyhold.openRatio ?? 100;
              const budget = (acc.startingCash * openRatio) / 100;
              const shares =
                Math.floor(maxAffordableShares(budget, price) / 1000) * 1000;
              const line = await simBuy(ctx, acc, {
                date: today,
                checkpoint,
                symbol: "0050",
                price,
                shares,
                signal:
                  openRatio >= 100
                    ? "買進持有開局：開局資金全數買進 0050（整張為單位），之後不再交易"
                    : `買進持有開局：投入開局資金 ${openRatio}%（NT$${Math.round(budget).toLocaleString("en-US")}）買進 0050（整張為單位），其餘現金保留不動，之後不再交易`,
              });
              if (line) actions.push(line);
            } else if (tpl.key === "dca") {
              if (checkpoint !== "09:05") continue;
              const ym = today.slice(0, 7);
              const monthTrades = await db
                .select()
                .from(schema.simTrades)
                .where(
                  and(
                    eq(schema.simTrades.accountKey, acc.key),
                    eq(schema.simTrades.era, acc.era),
                  ),
                );
              if (
                monthTrades.some(
                  (t) => t.side === "buy" && t.date.startsWith(ym),
                )
              ) {
                continue;
              }
              const hist = (await loadSharedMarketSnapshot()).indexHistory;
              const lastSession = hist[hist.length - 1]?.date ?? null;
              const isFirstSession =
                lastSession == null || lastSession.slice(0, 7) !== ym;
              if (!isFirstSession) continue;
              const price = priceOf("0050");
              if (price == null) {
                noteStale("0050");
                continue;
              }
              const dcaAmount = simParams.dca.dcaAmount ?? 10000;
              const line = await simBuy(ctx, acc, {
                date: today,
                checkpoint,
                symbol: "0050",
                price,
                shares: Math.floor(dcaAmount / price),
                signal: `DCA 月投：每月第一個交易日固定 NT$${dcaAmount.toLocaleString("zh-TW")} 買進 0050`,
              });
              if (line) actions.push(line);
            } else if (tpl.key === "ma_cross") {
              // Equal-weight target across the 21-symbol pool, valued
              // once per checkpoint from live quotes.
              const dmacFast = simParams.ma_cross.fastPeriod ?? 10;
              const dmacSlow = simParams.ma_cross.slowPeriod ?? 50;
              const positions = await simAccountPositions(ctx, acc.key);
              // Equity from quoted positions only: an unquoted
              // holding contributes nothing (never its cost) and
              // is reported stale like any other missing quote.
              const dmacValuation = valueSimPositions(positions, priceOf);
              for (const symbol of dmacValuation.staleSymbols) {
                noteStale(symbol);
              }
              const equity = acc.cash + dmacValuation.quotedValue;
              const targetValue = equity / ALL_STOCKS.length;
              for (const s of ALL_STOCKS) {
                const price = priceOf(s.symbol);
                if (price == null) {
                  noteStale(s.symbol);
                  continue;
                }
                const rows = (await twDailyCloses(s.symbol)).filter(
                  (r) => r.date < today,
                );
                const closes = rows.map((r) => r.close);
                if (closes.length < dmacSlow + 1) continue;
                const fastPrev = smaOf(closes, dmacFast);
                const slowPrev = smaOf(closes, dmacSlow);
                const withNow = [...closes, price];
                const fastNow = smaOf(withNow, dmacFast);
                const slowNow = smaOf(withNow, dmacSlow);
                if (
                  fastPrev == null ||
                  slowPrev == null ||
                  fastNow == null ||
                  slowNow == null
                ) {
                  continue;
                }
                if (fastPrev <= slowPrev && fastNow > slowNow) {
                  const held =
                    positions.find((p) => p.symbol === s.symbol)?.shares ?? 0;
                  const want = Math.floor(
                    (targetValue - held * price) / price,
                  );
                  if (want <= 0) continue;
                  const line = await simBuy(ctx, acc, {
                    date: today,
                    checkpoint,
                    symbol: s.symbol,
                    price,
                    shares: want,
                    signal: `DMAC 黃金交叉（SMA${dmacFast} ${fastNow.toFixed(2)} 上穿 SMA${dmacSlow} ${slowNow.toFixed(2)}）：買進至等權重目標`,
                  });
                  if (line) actions.push(line);
                } else if (fastPrev >= slowPrev && fastNow < slowNow) {
                  const line = await simSell(ctx, acc, {
                    date: today,
                    checkpoint,
                    symbol: s.symbol,
                    price,
                    shares: null,
                    signal: `DMAC 死亡交叉（SMA${dmacFast} ${fastNow.toFixed(2)} 下穿 SMA${dmacSlow} ${slowNow.toFixed(2)}）：全數賣出`,
                  });
                  if (line) actions.push(line);
                }
              }
            } else if (tpl.key === "gp_model") {
              const hist = (await loadSharedMarketSnapshot()).indexHistory;
              if (hist.length < 30) continue;
              const prob = techProbability(hist, hist.length - 1);
              const probTxt = `技術子模型上漲機率 ${prob.toFixed(1)}%`;
              const price = priceOf("0050");
              if (price == null) {
                noteStale("0050");
                continue;
              }
              const gpEntry = simParams.gp_model.gpEntry ?? 55;
              const gpExit = simParams.gp_model.gpExit ?? 45;
              if (prob >= gpEntry) {
                const line = await simBuy(ctx, acc, {
                  date: today,
                  checkpoint,
                  symbol: "0050",
                  price,
                  shares: maxAffordableShares(acc.cash, price),
                  signal: `${probTxt} ≥ ${gpEntry}%：現金全數買進 0050`,
                });
                if (line) actions.push(line);
              } else if (prob <= gpExit) {
                const line = await simSell(ctx, acc, {
                  date: today,
                  checkpoint,
                  symbol: "0050",
                  price,
                  shares: null,
                  signal: `${probTxt} ≤ ${gpExit}%：0050 全數賣出轉現金`,
                });
                if (line) actions.push(line);
              }
            } else if (tpl.key === "weekly") {
              // 方法6・週期望值： this week's position follows the
              // weekly lock made last Friday for the week ending this
              // Friday (targetWeekEnd = this week's Friday). The
              // account's direction is the MEAN of the two windows'
              // expected weekly changes (3-month and 6-month),
              // classified with the account's flat band (panel
              // parameter, defaulting to 方法6's ±0.3% band):
              // mean up → hold 0050, mean down → cash, flat or a
              // missing window keeps the current position. The two
              // windows themselves are still computed and scored
              // separately for 方法6's own prediction record; only
              // this account averages them. Evaluated at every
              // checkpoint — after the first trade of the week the
              // account is already in the target state, so later
              // checkpoints no-op until next Friday's lock takes
              // effect.
              const weekEnd = fridayOfWeek(today);
              const lockRows = await db
                .select()
                .from(schema.weeklyPredictions)
                .where(eq(schema.weeklyPredictions.targetWeekEnd, weekEnd));
              if (lockRows.length > 0) {
                // The account's own flat band (panel parameter; until
                // the account stores one, loadSimAccountParams falls
                // back to 方法6's active flat band).
                const band = simParams.weekly.flatBand ?? FLAT_BAND;
                const meanExpected =
                  lockRows.reduce((s, r) => s + r.expectedPct, 0) /
                  lockRows.length;
                const dir =
                  meanExpected > band
                    ? "up"
                    : meanExpected < -band
                      ? "down"
                      : "flat";
                if (dir !== "flat") {
                  const price = priceOf("0050");
                  if (price == null) noteStale("0050");
                  if (price != null) {
                    const detail = lockRows
                      .slice()
                      .sort((a, b) => a.windowDays - b.windowDays)
                      .map(
                        (r) =>
                          `${weeklyWindowLabel(r.windowDays)}期望 ${r.expectedPct >= 0 ? "+" : ""}${r.expectedPct.toFixed(2)}%`,
                      )
                      .join("；");
                    const avgTxt = `兩窗口平均 ${meanExpected >= 0 ? "+" : ""}${meanExpected.toFixed(2)}%（±${band}% 持平帶判${dir === "up" ? "偏漲" : "偏跌"}）`;
                    if (dir === "up") {
                      const line = await simBuy(ctx, acc, {
                        date: today,
                        checkpoint,
                        symbol: "0050",
                        price,
                        shares: maxAffordableShares(acc.cash, price),
                        signal: `方法6週鎖定（目標週五 ${weekEnd}）：${detail}；${avgTxt} → 現金全數買進 0050`,
                      });
                      if (line) actions.push(line);
                    } else {
                      const line = await simSell(ctx, acc, {
                        date: today,
                        checkpoint,
                        symbol: "0050",
                        price,
                        shares: null,
                        signal: `方法6週鎖定（目標週五 ${weekEnd}）：${detail}；${avgTxt} → 0050 全數賣出轉現金`,
                      });
                      if (line) actions.push(line);
                    }
                  }
                }
              }
            } else if (tpl.key === "hht") {
              // 方法7・HHT: today's position follows today's locked
              // HHT call — the 07:30 final lock when present, else
              // last night's 21:30 preliminary. Data-quality-flagged
              // locks are never traded on; no lock for today → no
              // trade. Flat keeps the current position. The account's
              // own follow thresholds (panel parameters) gate the
              // trade on top of the lock: an up lock whose probability
              // is below the buy threshold, or a down lock above the
              // sell threshold, leaves the position unchanged (a lock
              // without a recorded probability follows direction only).
              const lockRows = await db
                .select()
                .from(schema.methodPredictions)
                .where(
                  and(
                    eq(schema.methodPredictions.method, "hht"),
                    eq(schema.methodPredictions.date, today),
                    isNull(schema.methodPredictions.dataQuality),
                  ),
                );
              const lock =
                lockRows.find((r) => r.kind === "final") ??
                lockRows.find((r) => r.kind === "preliminary") ??
                null;
              const hhtBuyTh = simParams.hht.buyThreshold ?? 55;
              const hhtSellTh = simParams.hht.sellThreshold ?? 45;
              const gatedOut =
                lock != null &&
                lock.probability != null &&
                ((lock.direction === "up" && lock.probability < hhtBuyTh) ||
                  (lock.direction === "down" &&
                    lock.probability > hhtSellTh));
              if (lock && lock.direction !== "flat" && !gatedOut) {
                const price = priceOf("0050");
                if (price == null) noteStale("0050");
                if (price != null) {
                  const probTxt =
                    lock.probability != null
                      ? `上漲機率 ${lock.probability.toFixed(1)}%`
                      : "機率未記錄";
                  const kindTxt =
                    lock.kind === "final" ? "定案" : "初估";
                  if (lock.direction === "up") {
                    const line = await simBuy(ctx, acc, {
                      date: today,
                      checkpoint,
                      symbol: "0050",
                      price,
                      shares: maxAffordableShares(acc.cash, price),
                      signal: `方法7 HHT ${today} ${kindTxt}偏漲（${probTxt}，跟進門檻 ≥${hhtBuyTh}%）：現金全數買進 0050`,
                    });
                    if (line) actions.push(line);
                  } else if (lock.direction === "down") {
                    const line = await simSell(ctx, acc, {
                      date: today,
                      checkpoint,
                      symbol: "0050",
                      price,
                      shares: null,
                      signal: `方法7 HHT ${today} ${kindTxt}偏跌（${probTxt}，跟進門檻 ≤${hhtSellTh}%）：0050 全數賣出轉現金`,
                    });
                    if (line) actions.push(line);
                  }
                }
              }
            } else if (tpl.key === "bbands") {
              // 策略庫「布林帶均值回歸」範本 (bbandsSeries, population
              // sd — the same columns the backtest template trades):
              // entries = close crossed BELOW the lower band, exits =
              // close crossed ABOVE the upper band. Bands come from
              // 0050's own daily closes; the cross is judged with the
              // checkpoint's live price as the current bar, the same
              // prev/now pattern as DMAC above. All-in / all-out like
              // the other single-symbol accounts.
              const rows = (await twDailyCloses("0050")).filter(
                (r) => r.date < today,
              );
              const closes = rows.map((r) => r.close);
              const price = priceOf("0050");
              const bbPeriod = simParams.bbands.bbPeriod ?? 20;
              const bbMult = simParams.bbands.bbMult ?? 2;
              if (price == null) noteStale("0050");
              if (price != null && closes.length >= bbPeriod + 1) {
                const prevBb = bbandsSeries(closes, bbPeriod, bbMult);
                const nowBb = bbandsSeries(
                  [...closes, price],
                  bbPeriod,
                  bbMult,
                );
                const lastClose = closes[closes.length - 1] ?? NaN;
                const prevLower =
                  prevBb.lower[prevBb.lower.length - 1] ?? NaN;
                const prevUpper =
                  prevBb.upper[prevBb.upper.length - 1] ?? NaN;
                const nowLower = nowBb.lower[nowBb.lower.length - 1] ?? NaN;
                const nowUpper = nowBb.upper[nowBb.upper.length - 1] ?? NaN;
                const nowMid = nowBb.mid[nowBb.mid.length - 1] ?? NaN;
                if (
                  [prevLower, prevUpper, nowLower, nowUpper, nowMid].every(
                    Number.isFinite,
                  )
                ) {
                  const bandTxt = `${bbPeriod} 日・${bbMult}σ（上軌 ${nowUpper.toFixed(2)}／中軌 ${nowMid.toFixed(2)}／下軌 ${nowLower.toFixed(2)}）`;
                  if (lastClose >= prevLower && price < nowLower) {
                    const line = await simBuy(ctx, acc, {
                      date: today,
                      checkpoint,
                      symbol: "0050",
                      price,
                      shares: maxAffordableShares(acc.cash, price),
                      signal: `布林帶均值回歸：價格 ${price} 下穿下軌（${bandTxt}）→ 現金全數買進 0050`,
                    });
                    if (line) actions.push(line);
                  } else if (lastClose <= prevUpper && price > nowUpper) {
                    const line = await simSell(ctx, acc, {
                      date: today,
                      checkpoint,
                      symbol: "0050",
                      price,
                      shares: null,
                      signal: `布林帶均值回歸：價格 ${price} 上穿上軌（${bandTxt}）→ 0050 全數賣出轉現金`,
                    });
                    if (line) actions.push(line);
                  }
                }
              }
            } else if (tpl.key === CHANNEL_KEY) {
              // 轉折通道 trades only at the daily close: the signal
              // is computed after the close and the closing batch
              // (refreshDataBatch batch="closing") adjusts the
              // account at that session's close. Intraday checkpoints
              // only snapshot its equity (below).
              continue;
            }
          } catch (e) {
            actions.push(
              `${tpl.label}：本檢查點評估失敗（${e instanceof Error ? e.message : String(e)}），未交易。`,
            );
          }
        }

        // Daily equity snapshots for every account (upserted per day;
        // the 13:20 run leaves the day's near-close values). A
        // snapshot valued with any stale (not-today) or missing quote
        // is flagged stale with the offending symbols listed, instead
        // of silently presenting old prices as today's totals.
        const pf = await loadPortfolio(ctx);
        const mantraStale = staleSymbolsOf(pf.positions.map((p) => p.symbol));
        // Persisted snapshot stores the quoted partial sum when a
        // position is unquoted (totals are null then), flagged
        // stale below — same rule as the sim accounts.
        await upsertSimSnapshot(
          ctx,
          "mantra",
          today,
          pf.cash,
          pf.quotedPositionsValue,
          pf.totalAssets ?? pf.cash + pf.quotedPositionsValue,
          pf.era,
          mantraStale.length > 0,
          mantraStale,
        );
        const freshRows = await db.select().from(schema.simAccounts);
        // 00631L has no MIS watchlist quote (sim-only symbol): the
        // channel account's snapshot values it at its latest TWSE
        // STOCK_DAY close, and it only counts as stale when that
        // close is not today's.
        const channelEtfClose = await latestStockDayClose(
          "00631L",
          today,
        ).catch(() => null);
        for (const acc of freshRows) {
          const posRows = await simAccountPositions(ctx, acc.key);
          const heldSymbols = posRows
            .filter((p) => p.shares > 0)
            .map((p) => p.symbol);
          // Quoted positions only; unquoted ones are excluded
          // (never cost-valued) and flagged stale below.
          const snapValuation = valueSimPositions(
            posRows,
            (symbol) =>
              priceOf(symbol) ??
              (symbol === "00631L"
                ? (channelEtfClose?.close ?? null)
                : null),
          );
          const positionsValue = snapValuation.quotedValue;
          const accStale = staleSymbolsOf(heldSymbols).filter(
            (s) =>
              !(
                s === "00631L" &&
                channelEtfClose != null &&
                channelEtfClose.date === today
              ),
          );
          await upsertSimSnapshot(
            ctx,
            acc.key,
            today,
            acc.cash,
            positionsValue,
            round2(acc.cash + positionsValue),
            acc.era,
            accStale.length > 0,
            accStale,
          );
        }
        if (actions.length > 0) ctx.invalidateQueries();
        return {
          ok: true,
          message:
            actions.length > 0
              ? `${today} ${checkpoint} 檢查點完成：${actions.length} 筆交易。`
              : `${today} ${checkpoint} 檢查點完成：各帳本訊號未觸發交易，已更新總值快照。`,
          actions,
        };
      } finally {
        simCheckpointInFlight = false;
      }
    }

export const recordSimTradeRequest = z.object({
      accountKey: z.enum(["gp_model", "ma_cross", "dca", "buyhold", "weekly", "hht", "bbands", "channel"]),
      symbol: z.string().min(1).max(10),
      side: z.enum(["buy", "sell"]),
      shares: z.number().int().positive().max(10000000),
      price: z.number().positive().max(1000000),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      checkpoint: z.string().max(10).optional(),
      signal: z.string().max(200).optional(),
      note: z.string().max(500).optional(),
    });

export async function handleRecordSimTrade(ctx: Ctx, args: z.infer<typeof recordSimTradeRequest>): Promise<z.infer<typeof simWriteResponse>> {
      await ensureSimSeed(ctx);
      // Correct from the trade-history state, not a torn one
      // (no-op when healthy).
      await repairSimLedgerIfTorn(ctx);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.simAccounts)
        .where(eq(schema.simAccounts.key, args.accountKey))
        .limit(1);
      const account = rows[0];
      if (!account) {
        return {
          ok: false,
          message: `找不到模擬帳本「${args.accountKey}」，未記錄。`,
          actions: [],
        };
      }
      // Era derivation for the backfill date: only the account's
      // LIVE era accepts corrections. A date before the current
      // era's opening day belongs to a closed, archived generation
      // (or to no derivable era at all) — refuse rather than write
      // the trade under the wrong generation.
      if (args.date < account.startDate) {
        return {
          ok: false,
          message: `補登日期 ${args.date} 早於本帳本目前世代（era ${account.era}）的開局日 ${account.startDate}，舊世代已封存，未記錄。`,
          actions: [],
        };
      }
      if (!SIM_TRADABLE_SYMBOLS.has(args.symbol)) {
        return {
          ok: false,
          message: `標的 ${args.symbol} 不在模擬交易可用標的內（21 檔標的池＋00631L），未記錄。`,
          actions: [],
        };
      }
      // Freshness gate, same as recordPortfolioTrade: corrections
      // dated today need a fresh quote; backfills dated before
      // today (this action's main purpose) are never blocked.
      const gateError = await quoteTradeGateError(ctx, {
        date: args.date,
        symbol: args.symbol,
      });
      if (gateError) {
        return { ok: false, message: gateError, actions: [] };
      }
      const checkpoint = args.checkpoint ?? "補登";
      const signal = args.signal ?? "手動補登";
      const note = args.note ?? null;
      const line =
        args.side === "buy"
          ? await simBuy(ctx, account, {
              date: args.date,
              checkpoint,
              symbol: args.symbol,
              price: args.price,
              shares: args.shares,
              signal,
              note,
            })
          : await simSell(ctx, account, {
              date: args.date,
              checkpoint,
              symbol: args.symbol,
              price: args.price,
              shares: args.shares,
              signal,
              note,
            });
      if (!line) {
        return {
          ok: false,
          message:
            args.side === "buy"
              ? "買進未執行：現金不足，或同日同時點同檔已有買進紀錄。"
              : "賣出未執行：無可賣持股（當日買進的股數不可當沖），或同日同時點同檔已有賣出紀錄。",
          actions: [],
        };
      }
      // Refresh the trade date's equity snapshot so the account's
      // curve reflects the correction: the traded symbol at the
      // trade price, other positions at that date's closes. A
      // position with no close for the date is excluded (never
      // cost-valued) and the snapshot is flagged stale with the
      // offending symbols, same as the checkpoint snapshots.
      const positions = await simAccountPositions(ctx, account.key);
      const closeBySymbol = new Map<string, number | null>();
      for (const p of positions) {
        if (p.shares <= 0 || p.symbol === args.symbol) continue;
        closeBySymbol.set(
          p.symbol,
          await closePriceOn(ctx, p.symbol, args.date),
        );
      }
      const snapValuation = valueSimPositions(positions, (symbol) =>
        symbol === args.symbol
          ? args.price
          : (closeBySymbol.get(symbol) ?? null),
      );
      const positionsValue = snapValuation.quotedValue;
      await upsertSimSnapshot(
        ctx,
        account.key,
        args.date,
        account.cash,
        positionsValue,
        round2(account.cash + positionsValue),
        account.era,
        snapValuation.staleSymbols.length > 0,
        snapValuation.staleSymbols,
      );
      ctx.invalidateQueries();
      return { ok: true, message: `補登完成：${line}`, actions: [line] };
    }
