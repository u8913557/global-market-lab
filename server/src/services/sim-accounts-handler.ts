// services/sim-accounts-handler — 胖 handler 下沉（P2）：
// 自架扁平 routes 的 handler 本體逐字搬移至此，route 只留
// description + request schema 引用 + 一行委派（action 名與順序不變）。
import { type Ctx } from "../runtime";
import {
  z,
} from "../runtime";
import {
  SIM_ACCOUNT_KEYS,
  SIM_PARAM_DEFS,
  channelModeLabel,
  latestStockDayClose,
  loadChannelSignalLocks,
  loadSimAccountParams,
  loadSimArchives,
  repairInterruptedSimRestarts,
  sanitizeSimParams,
  simAccountOut,
  simAccountsResponse,
  simParamBase,
  simPositionOut,
  type SimAccountKey,
  valueSimPositions,
} from "../simulation-engine";
import {
  ensureSimSeed,
} from "../market-simulation-seed";
import {
  loadChannelSignal,
} from "../market-channel-inputs";
import {
  loadPortfolio,
} from "../market-portfolio-archive";
import * as schema from "../schema";
import {
  CHANNEL_KEY,
  CHANNEL_SLIPPAGE_BPS,
  CHANNEL_VOTE_START,
  channelTriggers,
  maxDrawdownPctOf,
  maybeLockChannelSignal,
  repairSimLedgerIfTorn,
  simAccountPositions,
} from "../shared-simulation-engine";
import {
  ALL_STOCKS,
  STARTING_CASH,
  latestQuoteBySymbol,
  taipeiNowParts,
} from "../shared-market-runtime";
import {
  and,
  asc,
  desc,
  eq,
} from "drizzle-orm";
import {
  labels as methodNames,
} from "../strategy-registry";
import {
  SIM_OPEN_DATE,
  SIM_TEMPLATE_ACCOUNTS,
} from "../shared-backtest-model";
import {
  parseParamsJson,
} from "../shared-model-params";

export const getSimAccountsRequest = z.object({});

export async function handleGetSimAccounts(ctx: Ctx, _args: z.infer<typeof getSimAccountsRequest>): Promise<z.infer<typeof simAccountsResponse>> {
      const db = ctx.db<typeof schema>();
      // Seed any missing template account on read (the 轉折通道
      // account, added after the others, opens this way if the
      // post-submit seed has not run yet; existing accounts are
      // never overwritten). A seed failure must not blank the page.
      try {
        await ensureSimSeed(ctx);
      } catch {
        // The accounts that exist still render below.
      }
      // Complete any sim-account restart torn mid-flight, then
      // rebuild any cash / positions torn from their trade history,
      // before reading (both no-ops on healthy accounts).
      await repairInterruptedSimRestarts(ctx);
      await repairSimLedgerIfTorn(ctx);
      const quotes = await latestQuoteBySymbol(ctx);
      const pctOf = (v: number, base: number): number | null =>
        base > 0 ? Math.round(((v - base) / base) * 10000) / 100 : null;
      const accounts: z.infer<typeof simAccountOut>[] = [];

      const pf = await loadPortfolio(ctx);
      const mantraSnaps = await db
        .select()
        .from(schema.simSnapshots)
        .where(
          and(
            eq(schema.simSnapshots.accountKey, "mantra"),
            eq(schema.simSnapshots.era, pf.era),
          ),
        )
        .orderBy(asc(schema.simSnapshots.date));
      const mantraTradesOut = pf.trades.map((t) => ({
        id: t.id,
        date: t.date,
        checkpoint: (t.note ?? "").includes("開局") ? "開局" : "",
        symbol: t.symbol,
        name: t.name,
        side: t.side,
        shares: t.shares,
        price: t.price,
        amount: t.amount,
        commission: 0,
        tax: 0,
        referencePrice: null,
        slippageBps: 0,
        slippageAmount: 0,
        cashAfter: t.cashAfter,
        realizedPnl: t.realizedPnl,
        signal: t.mantra
          ? `口訣 ${t.mantra}`
          : (t.note ?? "").includes("開局")
            ? "開局起始持有"
            : "",
        note: t.note,
      }));
      {
        // Every era of the mantra account opens with NT$1,000,000
        // cash and zero shares (the current era 1 on 2026-12-09;
        // later eras whenever the account's own restart button is
        // used) — ranked with the seven comparison accounts.
        const mantraCurve = mantraSnaps
          .filter((s) => s.date >= pf.openDate)
          .map((s) => ({ date: s.date, total: s.totalAssets }));
        accounts.push({
          key: "mantra",
          label: methodNames.mantra,
          ruleNote: `八條口訣的盤中情境判斷：每日 09:05／12:10／13:20 三個時點，依口訣觀察決定買賣並記錄到這一本帳。本帳自 ${pf.openDate} 以現金 NT$1,000,000、零持股開局（era ${pf.era}），與其他八本帳同一起跑點加入策略比較。規則維持：整張買賣、不買零股、當日買進當日不可賣、費用 0；自選股池子為觀察名單（16 檔核心以外任選最多 10 檔，ETF 在內；池子隨觀察名單增減自動變動）、換股須先全賣空出名額；16 檔核心建立部位後每檔至少保留 1 張。`,
          startDate: pf.openDate,
          startingCash: STARTING_CASH,
          openingTotal: pf.openingTotal,
          commonBase: pf.openingTotal,
          era: pf.era,
          archives: [],
          cash: pf.cash,
          positionsValue: pf.positionsValue,
          totalAssets: pf.totalAssets,
          quotedCount: pf.quotedCount,
          staleSymbols: pf.staleSymbols,
          returnSinceStartPct:
            pf.totalAssets != null ? pctOf(pf.totalAssets, STARTING_CASH) : null,
          commonReturnPct:
            pf.totalAssets != null ? pctOf(pf.totalAssets, STARTING_CASH) : null,
          maxDrawdownPct: maxDrawdownPctOf(mantraCurve.map((c) => c.total)),
          tradeCount: pf.trades.filter((t) => t.mantra !== "").length,
          positions: pf.positions,
          trades: mantraTradesOut,
          curve: mantraCurve,
          inComparison: true,
          restartDate: null,
          paramDefs: [],
          params: {},
          paramNote: "",
          paramLog: [],
          channel: null,
        });
      }

      const accountRows = await db.select().from(schema.simAccounts);
      const simParams = await loadSimAccountParams(ctx);
      const simParamLogRows = await db
        .select()
        .from(schema.simAccountParamLog)
        .orderBy(desc(schema.simAccountParamLog.id))
        .limit(80);
      const simParamBases = {} as Record<
        SimAccountKey,
        Record<string, number>
      >;
      for (const key of SIM_ACCOUNT_KEYS) {
        simParamBases[key] = await simParamBase(ctx, key);
      }
      const watchOrder = new Map(
        ALL_STOCKS.map((s, i) => [s.symbol as string, i]),
      );
      // 00631L is sim-only (no MIS watchlist quote): value it at
      // its latest TWSE STOCK_DAY close.
      const channelEtfClose = await latestStockDayClose(
        "00631L",
        taipeiNowParts().today,
      ).catch(() => null);
      // The 轉折通道 signal state for its account card, computed
      // from the index history (cached in-process; a failure leaves
      // the card without the signal block rather than blanking).
      const channelSignal = await loadChannelSignal(ctx).catch(() => null);
      // Signal lock: a post-close page read on the session day
      // also freezes today's signal (same-day only, insert-if-
      // missing; the closing batch is the primary writer). A
      // lock failure never blanks the page.
      const channelAccRow = accountRows.find((r) => r.key === CHANNEL_KEY);
      if (channelSignal && channelAccRow) {
        await maybeLockChannelSignal(
          ctx,
          channelAccRow.era,
          channelSignal,
        ).catch(() => false);
      }
      const channelSignalLocks =
        channelSignal && channelAccRow
          ? await loadChannelSignalLocks(ctx, channelAccRow.era).catch(
              () => ({
                count: 0,
                firstDate: null,
                latestDate: null,
                recent: [],
              }),
            )
          : { count: 0, firstDate: null, latestDate: null, recent: [] };
      for (const tpl of SIM_TEMPLATE_ACCOUNTS) {
        const acc = accountRows.find((r) => r.key === tpl.key);
        if (!acc) continue;
        const posRows = (await simAccountPositions(ctx, acc.key))
          .filter((p) => p.shares > 0)
          .sort(
            (a, b) =>
              (watchOrder.get(a.symbol) ?? 99) -
              (watchOrder.get(b.symbol) ?? 99),
          );
        // Freshness: a quote whose tradeDate is older than the
        // freshest quote in the map is not a latest price (the
        // symbol did not trade in the newest session the feed
        // knows — halted or missing), so it does not value the
        // position. On non-session days every quote shares the
        // last session's date and all stay usable. 00631L has no
        // MIS quote; its latest TWSE close is its price by design.
        const freshestTradeDate = [...quotes.values()].reduce(
          (max, q) => (q.tradeDate > max ? q.tradeDate : max),
          "",
        );
        const valuation = valueSimPositions(posRows, (symbol) => {
          if (symbol === "00631L") return channelEtfClose?.close ?? null;
          const q = quotes.get(symbol);
          return q && q.tradeDate === freshestTradeDate ? q.latest : null;
        });
        const positions: z.infer<typeof simPositionOut>[] =
          valuation.valued.map((p) => ({
            symbol: p.symbol,
            name: p.name,
            shares: p.shares,
            avgCost: p.avgCost,
            latestPrice: p.latestPrice,
            marketValue: p.marketValue,
            unrealizedPnl: p.unrealizedPnl,
            unrealizedPct: p.unrealizedPct,
          }));
        const positionsValue = valuation.positionsValue;
        const totalAssets = valuation.totalAssets(acc.cash);
        const tradeRows = await db
          .select()
          .from(schema.simTrades)
          .where(
            and(
              eq(schema.simTrades.accountKey, acc.key),
              eq(schema.simTrades.era, acc.era),
            ),
          )
          .orderBy(desc(schema.simTrades.id));
        const snaps = await db
          .select()
          .from(schema.simSnapshots)
          .where(
            and(
              eq(schema.simSnapshots.accountKey, acc.key),
              eq(schema.simSnapshots.era, acc.era),
            ),
          )
          .orderBy(asc(schema.simSnapshots.date));
        const curve = snaps
          .filter((s) => s.date >= acc.startDate)
          .map((s) => ({
            date: s.date,
            total: s.totalAssets,
          }));
        // Display text (label / ruleNote) is code-owned: the
        // template constant (this loop's tpl) wins over the stored
        // row, so a wording change (e.g. the 2026-12-09 Arabic
        // method numbering) reaches already-seeded accounts
        // without rewriting their state rows. Account state
        // itself stays as stored.
        accounts.push({
          key: acc.key,
          label: tpl.label,
          ruleNote: tpl.ruleNote,
          startDate: acc.startDate,
          startingCash: acc.startingCash,
          openingTotal: acc.openingTotal,
          era: acc.era,
          archives: await loadSimArchives(ctx, acc.key),
          commonBase: acc.openingTotal,
          cash: acc.cash,
          positionsValue,
          totalAssets,
          quotedCount: valuation.quotedCount,
          staleSymbols: valuation.staleSymbols,
          returnSinceStartPct:
            totalAssets != null ? pctOf(totalAssets, acc.openingTotal) : null,
          commonReturnPct:
            totalAssets != null ? pctOf(totalAssets, acc.openingTotal) : null,
          maxDrawdownPct: maxDrawdownPctOf(curve.map((c) => c.total)),
          tradeCount: tradeRows.length,
          positions,
          trades: tradeRows.map((t) => ({
            id: t.id,
            date: t.date,
            checkpoint: t.checkpoint,
            symbol: t.symbol,
            name: t.name,
            side: t.side,
            shares: t.shares,
            price: t.price,
            amount: t.amount,
            commission: t.commission,
            tax: t.tax,
            referencePrice: t.referencePrice,
            slippageBps: t.slippageBps,
            slippageAmount: t.slippageAmount,
            cashAfter: t.cashAfter,
            realizedPnl: t.realizedPnl,
            signal: t.signal,
            note: t.note,
          })),
          curve,
          inComparison: true,
          restartDate: null,
          paramDefs:
            SIM_PARAM_DEFS[acc.key as SimAccountKey]?.defs ?? [],
          params: simParams[acc.key as SimAccountKey] ?? {},
          paramNote:
            SIM_PARAM_DEFS[acc.key as SimAccountKey]?.note ?? "",
          paramLog: simParamLogRows
            .filter((l) => l.accountKey === acc.key)
            .slice(0, 8)
            .map((l) => ({
              id: l.id,
              source: l.source,
              note: l.note,
              before: sanitizeSimParams(
                acc.key as SimAccountKey,
                parseParamsJson(l.before),
                simParamBases[acc.key as SimAccountKey] ?? {},
              ),
              after: sanitizeSimParams(
                acc.key as SimAccountKey,
                parseParamsJson(l.after),
                simParamBases[acc.key as SimAccountKey] ?? {},
              ),
              createdAt: l.createdAt.toISOString(),
            })),
          channel:
            acc.key === CHANNEL_KEY && channelSignal
              ? {
                  signalDate: channelSignal.latest.date,
                  indexClose: channelSignal.latest.close,
                  atr: channelSignal.latest.atr,
                  lower: channelSignal.latest.lower,
                  mid: channelSignal.latest.mid,
                  upper: channelSignal.latest.upper,
                  mode: channelSignal.latest.mode,
                  modeLabel: channelModeLabel(channelSignal.latest),
                  rule: channelSignal.latest.rule,
                  votes: channelSignal.latest.votes,
                  voteTarget: channelSignal.latest.voteTarget,
                  voteStartDate: CHANNEL_VOTE_START,
                  voters: channelSignal.latest.voters,
                  targetMultiple: channelSignal.latest.target,
                  actualMultiple:
                    totalAssets != null && totalAssets > 0
                      ? Math.round(
                          ((positions.find((p) => p.symbol === "0050")
                            ?.marketValue ?? 0) +
                            2 *
                              (positions.find((p) => p.symbol === "00631L")
                                ?.marketValue ?? 0)) /
                            totalAssets *
                            1000,
                        ) / 1000
                      : null,
                  tracking: channelSignal.latest.tracking,
                  candidate: channelSignal.latest.candidate,
                  candidateDate: channelSignal.latest.candidateDate,
                  triggers: channelTriggers(channelSignal.latest),
                  lastSwitchDate:
                    channelSignal.switches[
                      channelSignal.switches.length - 1
                    ]?.date ?? null,
                  switches: channelSignal.switches.slice(-8),
                  slippageBps: CHANNEL_SLIPPAGE_BPS,
                  signalLocks: channelSignalLocks,
                }
              : null,
        });
      }
      return {
        accounts,
        seeded: accountRows.length > 0,
        commonStart: SIM_OPEN_DATE,
      };
    }
