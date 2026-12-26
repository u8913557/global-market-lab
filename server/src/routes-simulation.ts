import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  SIM_ACCOUNT_KEYS,
  SIM_PARAM_DEFS,
  channelModeLabel,
  closePriceOn,
  latestStockDayClose,
  loadChannelSignalLocks,
  loadSimAccountParams,
  loadSimArchives,
  repairInterruptedSimRestarts,
  replaySimPositions,
  restartMantraAccount,
  sanitizeSimParams,
  simAccountOut,
  simAccountsResponse,
  simParamBase,
  simPositionOut,
  simTradeOut,
  simWriteResponse,
  smaOf,
  twDailyCloses,
  type SimAccountKey,
  valueSimPositions,
} from "./simulation-engine";
import { doRefreshQuote } from "./market-quote-refresh";
import { ensureSimSeed } from "./market-simulation-seed";
import { loadChannelSignal } from "./market-channel-inputs";
import { loadPortfolio } from "./market-portfolio-archive";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";
import * as schema from "./schema";
import {
  CHANNEL_KEY,
  CHANNEL_SLIPPAGE_BPS,
  CHANNEL_VOTE_START,
  channelTriggers,
  maxAffordableShares,
  maxDrawdownPctOf,
  maybeLockChannelSignal,
  repairSimLedgerIfTorn,
  simAccountPositions,
  simBuy,
  simSell,
  upsertSimSnapshot,
} from "./shared-simulation-engine";
import {
  ALL_STOCKS,
  STARTING_CASH,
  ensurePortfolioState,
  latestQuoteBySymbol,
  loadQuoteHealth,
  quoteTimestampMs,
  round2,
  taipeiNowParts,
} from "./shared-market-runtime";
import {
  and,
  asc,
  desc,
  eq,
  isNull,
  lte,
  or,
} from "drizzle-orm";
import {
  labels as methodNames,
} from "./strategy-registry";
import {
  SIM_OPEN_DATE,
  SIM_TEMPLATE_ACCOUNTS,
} from "./shared-backtest-model";
import {
  FLAT_BAND,
  parseParamsJson,
  techProbability,
} from "./shared-model-params";
import {
  methodParamWriteResponse,
} from "./model-params";
import {
  SIM_TRADABLE_SYMBOLS,
  quoteTradeGateError,
  simArchiveKey,
} from "./market-runtime";
import {
  isSession,
} from "./trading-calendar";
import {
  fridayOfWeek,
  weeklyWindowLabel,
} from "./shared-prediction-engine";
import {
  bbandsSeries,
} from "./engine";

// Same in-flight guard for runSimCheckpoint: two concurrent calls
// (cron + manual, or overlapping schedules) must not both run the
// accounts' buy/sell evaluation — the second returns immediately
// with a 「檢查點執行中」 message instead of trading twice.
let simCheckpointInFlight = false;

export const routesSimulation = {


  seedSimAccounts: defineAction({
    description:
      "Open the strategy-comparison paper accounts of the 模擬交易 page (gp_model / DMAC / DCA / buy-and-hold opened 2026-12-02; weekly = 方法6・週期望值， hht = 方法7・HHT and bbands = 布林帶均值回歸 opened on the day they are first seeded; channel = 轉折通道 opened at the 2026-12-11 close with its opening allocation — 50% of the NT$1,000,000 into 0050 at that close, target 0.5x, the rest cash), each with NT$1,000,000 cash and zero shares. Idempotent: existing accounts and snapshots are never overwritten.",
    request: z.object({}),
    response: simWriteResponse,
    async handler(ctx): Promise<z.infer<typeof simWriteResponse>> {
      const { created, problems } = await ensureSimSeed(ctx);
      if (created.length > 0) ctx.invalidateQueries();
      return {
        ok: problems.length === 0,
        message:
          created.length > 0
            ? `模擬交易帳本已建立：${created.join("、")}。${problems.join("、")}`
            : problems.length > 0
              ? problems.join("、")
              : "模擬交易帳本已存在，未重複建立。",
        actions: created,
      };
    },
  }),

  getSimAccounts: defineAction({
    description:
      "The 模擬交易 page's accounts: the eight strategy-comparison accounts (gp_model / DMAC / DCA / buy-and-hold — opened 2026-12-02 with NT$1,000,000 cash and zero shares; weekly = 方法6・週期望值 and hht = 方法7・HHT — opened with NT$1,000,000 cash on the day they were first seeded, trading only 0050 by their locked TAIEX calls; bbands = 布林帶均值回歸 — the strategy library's Bollinger template account, opened the same way, trading only 0050; channel = 轉折通道 — opened at the 2026-12-11 close, NT$1,000,000 cash with the opening 50% into 0050 (target 0.5x), afterwards adjusted at each session close by the closing batch toward the channel signal target (1.5x = 50% 0050 + 50% 00631L, 0.5x = 50% 0050 + 50% cash), carrying its signal state — five-k vote count and per-voter channels (k=3 reference bounds/S), trigger prices, switch history, the 5 bps rebalance slippage assumption (per-trade slippage recorded separately from commission) and the daily signal locks accumulated since 2026-12-14; all eight share the same real-mode costs and each carries its parameter panel — definitions, active values and change log, fixed for channel) and the mantra account （口訣策略， from the original portfolio tables). The mantra account's current era 1 opened 2026-12-09 with NT$1,000,000 cash and zero shares and joins the comparison ranking on the same starting line (the original 2026-11-26 era 1 was cleared on 2026-12-10; closed eras from manual restarts are archived, see getLedger's portfolio.archive). Each entry carries live-valued positions, its own trades, its equity curve, return since its own opening, and max drawdown — accounts are never combined. Note: this read has write side effects — if an account has not been created yet it writes seed data, and it may lock the day's channel signal; the closing batch is the primary writer.",
    request: z.object({}),
    response: simAccountsResponse,
    async handler(ctx): Promise<z.infer<typeof simAccountsResponse>> {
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
          returnSinceStartPct: pctOf(pf.totalAssets, STARTING_CASH),
          commonReturnPct: pctOf(pf.totalAssets, STARTING_CASH),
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
    },
  }),

  updateSimAccountParams: defineAction({
    description:
      "Manually sets one 模擬交易 strategy-comparison account's parameters from its panel on the 模擬交易 page: gp_model entry/exit probability thresholds, DMAC fast/slow SMA periods, DCA monthly amount, buy-and-hold's opening investment ratio (50–100%, step 5, default 100 — read only at the era's opening buy, so it takes effect at the next restart and never touches the current generation), the weekly account's flat band, the hht account's follow thresholds, and the Bollinger period/multiplier. Values are validated against the account's declared ranges and snapped to its steps server-side; the change is appended to sim_account_param_log with before/after values. Only future checkpoints (for buy-and-hold: only the next restart's opening buy) use the new values — executed trades, snapshots and history are never recomputed.",
    request: z.object({
      accountKey: z.enum([
        "gp_model",
        "ma_cross",
        "dca",
        "buyhold",
        "weekly",
        "hht",
        "bbands",
        "channel",
      ]),
      params: z.record(z.string(), z.number()),
    }),
    response: methodParamWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof methodParamWriteResponse>> {
      const key = args.accountKey as SimAccountKey;
      const def = SIM_PARAM_DEFS[key];
      if (def.defs.length === 0) {
        return {
          ok: true,
          message: `「${def.label}」沒有可調參數，本次未變更任何參數。`,
        };
      }
      const db = ctx.db<typeof schema>();
      const before = (await loadSimAccountParams(ctx))[key];
      const base = await simParamBase(ctx, key);
      const next = sanitizeSimParams(key, args.params, base);
      const now = new Date();
      await db
        .insert(schema.simAccountParams)
        .values({
          accountKey: key,
          params: JSON.stringify(next),
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: schema.simAccountParams.accountKey,
          set: { params: JSON.stringify(next), updatedAt: now },
        });
      await db.insert(schema.simAccountParamLog).values({
        accountKey: key,
        source: "manual",
        before: JSON.stringify(before),
        after: JSON.stringify(next),
        note: "模擬交易頁手動調整參數",
      });
      ctx.invalidateQueries();
      return {
        ok: true,
        message:
          key === "buyhold"
            ? `${def.label}參數已儲存，下次重新開局時生效（目前這一代不受影響，過去紀錄不重算）。`
            : `${def.label}參數已儲存，自下一個交易檢查點起生效（過去已執行的交易與歷史紀錄不重算）。`,
      };
    },
  }),

  restartMantraAccount: defineAction({
    description: "Archives the original mantra simulation account and starts the comparison account after explicit confirmation. The generation must match the current era; the archive/restart itself is the shared restartMantraAccount implementation (same path as restartSimAccount with accountKey mantra).",
    request: z.object({ generation: z.number().int().positive(), confirmed: z.literal(true) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const state = await ensurePortfolioState(ctx);
      if (state.era !== args.generation) {
        return {
          ok: false,
          message: "重新開局未完成：帳戶世代不符，請重新整理後確認帳戶狀態。",
        };
      }
      const restarted = await restartMantraAccount(ctx, taipeiNowParts().today);
      if (restarted.ok) ctx.invalidateQueries();
      return restarted;
    },
  }),

  getSimAccountArchives: defineAction({
    description: "Lists the archived generations and preserved trades of a simulation account.",
    request: z.object({ accountKey: z.enum(["mantra", "gp_model", "ma_cross", "dca", "buyhold", "weekly", "hht", "bbands", "channel"]) }),
    response: z.array(z.object({
      id: z.number(), generation: z.number(), startDate: z.string(), endDate: z.string(),
      openingTotal: z.number(), finalTotal: z.number(), trades: z.array(simTradeOut),
    })),
    handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.accountKey === "mantra") {
        return db.select().from(schema.mantraArchives).orderBy(desc(schema.mantraArchives.era)).all()
          .map((archive) => ({
            id: archive.id,
            generation: archive.era,
            startDate: archive.startDate,
            endDate: archive.endDate,
            openingTotal: archive.openingTotal,
            finalTotal: archive.finalTotalAssets,
            trades: db.select().from(schema.portfolioTrades)
              .where(eq(schema.portfolioTrades.era, archive.era))
              .orderBy(desc(schema.portfolioTrades.id)).all()
              .map((trade) => ({
                id: trade.id, date: trade.date, checkpoint: "",
                symbol: trade.symbol, name: trade.name, side: trade.side,
                shares: trade.shares, price: trade.price, amount: trade.amount,
                commission: 0, tax: 0, referencePrice: null, slippageBps: 0,
                slippageAmount: 0, cashAfter: trade.cashAfter,
                realizedPnl: trade.realizedPnl, signal: trade.mantra,
                note: trade.note,
              })),
          }));
      }
      const archives = db.select().from(schema.simAccountArchives)
        .where(eq(schema.simAccountArchives.accountKey, args.accountKey))
        .orderBy(desc(schema.simAccountArchives.era)).all();
      return archives.map((archive) => ({
        id: archive.id,
        generation: archive.era,
        startDate: archive.startDate,
        endDate: archive.endDate,
        openingTotal: archive.openingTotal,
        finalTotal: archive.finalTotalAssets,
        // Current storage keeps trades under the account key split
        // by era; legacy self-hosted rows moved them under
        // archive:<id>. Accept both.
        trades: db.select().from(schema.simTrades)
          .where(or(
            and(
              eq(schema.simTrades.accountKey, args.accountKey),
              eq(schema.simTrades.era, archive.era),
            ),
            eq(schema.simTrades.accountKey, simArchiveKey(archive.id)),
          ))
          .orderBy(desc(schema.simTrades.id)).all()
          .map((trade) => ({
            id: trade.id, date: trade.date, checkpoint: trade.checkpoint,
            symbol: trade.symbol, name: trade.name, side: trade.side,
            shares: trade.shares, price: trade.price, amount: trade.amount,
            commission: trade.commission, tax: trade.tax,
            referencePrice: trade.referencePrice,
            slippageBps: trade.slippageBps,
            slippageAmount: trade.slippageAmount,
            cashAfter: trade.cashAfter, realizedPnl: trade.realizedPnl,
            signal: trade.signal, note: trade.note,
          })),
      }));
    },
  }),

  restartSimAccount: defineAction({
    description:
      "Manually restarts ONE 模擬交易 paper account from that account's own restart button on the 模擬交易 page (accountKey: the eight strategy-comparison accounts gp_model / ma_cross / dca / buyhold / weekly / hht / bbands / channel = 轉折通道， or mantra = 口訣策略）: the account's current generation is frozen into its archive table at live totals (final positions included; the era's trades and equity curve stay in place under the closed era, never deleted or recomputed), its positions are cleared, and it reopens TODAY with NT$1,000,000 cash and zero shares under the same rules and the same panel parameters (the channel account's new era is allocated to the signal target at the next closing batch). Every account restarts independently — the other accounts, the prediction scores, the backtests and the real holdings are untouched.",
    request: z.object({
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
    }),
    response: simWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof simWriteResponse>> {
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
    },
  }),

  runSimCheckpoint: defineAction({
    description:
      "Run one 模擬交易 checkpoint (09:05 / 12:10 / 13:20) for the eight strategy-comparison paper accounts (the channel = 轉折通道 account never trades intraday — it is adjusted at the session close by the closing batch — and is only snapshotted here): refresh quotes, evaluate each account's own strategy with its active panel parameters (gp_model all-in/all-out on 0050 by the technical sub-model probability against its entry/exit thresholds, DMAC per-stock fast/slow crosses to equal-weight targets, DCA its monthly amount into 0050 on the month's first session, buy-and-hold into 0050 at its first checkpoint — whole lots up to its panel opening-investment ratio of the NT$1,000,000 opening cash (50–100%, default 100%), the rest of the cash untouched — then never, weekly all-in/all-out on 0050 by the Friday-locked 方法6 weekly call — the mean of the two windows' expected changes against the account's flat band, hht all-in/all-out on 0050 by today's locked 方法7 HHT call gated by the account's follow thresholds — final lock preferred, preliminary as fallback, data-quality-flagged locks ignored, bbands all-in/all-out on 0050 by the Bollinger mean-reversion rule — its period/multiplier bands on 0050 closes, buy on a cross below the lower band, sell on a cross above the upper band), execute integer-share trades at live prices under the backtest's real-mode costs, and upsert today's equity snapshot for every account including 口訣策略. The mantra account's own trades are NOT made here — they stay with the assistant's mantra checkpoints. No-ops outside a live trading session.",
    request: z.object({
      checkpoint: z.enum(["09:05", "12:10", "13:20"]).optional(),
    }),
    response: simWriteResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof simWriteResponse>> {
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
        await upsertSimSnapshot(
          ctx,
          "mantra",
          today,
          pf.cash,
          pf.positionsValue,
          pf.totalAssets,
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
    },
  }),

  recordSimTrade: defineAction({
    description:
      "Assistant-only manual correction for the 模擬交易 strategy-comparison paper accounts (deliberately no form on the page): record one buy or sell of integer shares in one account (gp_model / ma_cross / dca / buyhold / weekly / hht / bbands / channel) at a stated price on a stated date, under the sim accounts' real-mode costs (commission 0.1425% x 0.6, min NT$20, folded into the buy cost basis; sell tax 0.3% stocks / 0.1% ETFs; sells cannot exceed shares held before that date's buys), then refresh that date's equity snapshot for the account — positions valued at the trade price for the traded symbol and that date's closes for the rest. The tradable universe is the 21-symbol pool plus the sim-only 00631L （元大台灣50正2, for the channel account). Exists to repair omissions such as a monthly DCA buy missed because the account opened after the month's first session. Freshness gate (2026-12-23): a correction dated today is refused while the quote is stale/missing (same gate as recordPortfolioTrade); backfills dated before today are never blocked. The mantra account is never writable here.",
    request: z.object({
      accountKey: z.enum(["gp_model", "ma_cross", "dca", "buyhold", "weekly", "hht", "bbands", "channel"]),
      symbol: z.string().min(1).max(10),
      side: z.enum(["buy", "sell"]),
      shares: z.number().int().positive().max(10000000),
      price: z.number().positive().max(1000000),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      checkpoint: z.string().max(10).optional(),
      signal: z.string().max(200).optional(),
      note: z.string().max(500).optional(),
    }),
    response: simWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof simWriteResponse>> {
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
    },
  }),
} satisfies ActionsModule;
