import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  SIM_PARAM_DEFS,
  loadSimAccountParams,
  sanitizeSimParams,
  simAccountsResponse,
  simParamBase,
  simWriteResponse,
  type SimAccountKey,
} from "./simulation-engine";
import {
  ensureSimSeed,
} from "./market-simulation-seed";
import * as schema from "./schema";
import {
  methodParamWriteResponse,
} from "./model-params";
import {
  handleRestartSimAccount,
  restartSimAccountRequest,
  handleRunSimCheckpoint,
  runSimCheckpointRequest,
  handleRecordSimTrade,
  recordSimTradeRequest,
} from "./services/sim-checkpoint-handler";
import {
  handleGetSimAccounts,
  getSimAccountsRequest,
} from "./services/sim-accounts-handler";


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
    request: getSimAccountsRequest,
    response: simAccountsResponse,
    async handler(ctx, args) {
      return handleGetSimAccounts(ctx, args);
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

  restartSimAccount: defineAction({
    description:
      "Manually restarts ONE 模擬交易 paper account from that account's own restart button on the 模擬交易 page (accountKey: the eight strategy-comparison accounts gp_model / ma_cross / dca / buyhold / weekly / hht / bbands / channel = 轉折通道， or mantra = 口訣策略）: the account's current generation is frozen into its archive table at live totals (final positions included; the era's trades and equity curve stay in place under the closed era, never deleted or recomputed), its positions are cleared, and it reopens TODAY with NT$1,000,000 cash and zero shares under the same rules and the same panel parameters (the channel account's new era is allocated to the signal target at the next closing batch). Every account restarts independently — the other accounts, the prediction scores, the backtests and the real holdings are untouched.",
    request: restartSimAccountRequest,
    response: simWriteResponse,
    async handler(ctx, args) {
      return handleRestartSimAccount(ctx, args);
    },
  }),

  runSimCheckpoint: defineAction({
    description:
      "Run one 模擬交易 checkpoint (09:05 / 12:10 / 13:20) for the eight strategy-comparison paper accounts (the channel = 轉折通道 account never trades intraday — it is adjusted at the session close by the closing batch — and is only snapshotted here): refresh quotes, evaluate each account's own strategy with its active panel parameters (gp_model all-in/all-out on 0050 by the technical sub-model probability against its entry/exit thresholds, DMAC per-stock fast/slow crosses to equal-weight targets, DCA its monthly amount into 0050 on the month's first session, buy-and-hold into 0050 at its first checkpoint — whole lots up to its panel opening-investment ratio of the NT$1,000,000 opening cash (50–100%, default 100%), the rest of the cash untouched — then never, weekly all-in/all-out on 0050 by the Friday-locked 方法6 weekly call — the mean of the two windows' expected changes against the account's flat band, hht all-in/all-out on 0050 by today's locked 方法7 HHT call gated by the account's follow thresholds — final lock preferred, preliminary as fallback, data-quality-flagged locks ignored, bbands all-in/all-out on 0050 by the Bollinger mean-reversion rule — its period/multiplier bands on 0050 closes, buy on a cross below the lower band, sell on a cross above the upper band), execute integer-share trades at live prices under the backtest's real-mode costs, and upsert today's equity snapshot for every account including 口訣策略. The mantra account's own trades are NOT made here — they stay with the assistant's mantra checkpoints. No-ops outside a live trading session.",
    request: runSimCheckpointRequest,
    response: simWriteResponse,
    async handler(ctx, args) {
      return handleRunSimCheckpoint(ctx, args);
    },
  }),

  // 觸發方式：代理寫入（模擬帳戶手動更正，刻意無 UI 表單）。UI 未呼叫（P1 盤點，見 docs/action-triggers.md）。
  recordSimTrade: defineAction({
    description:
      "Assistant-only manual correction for the 模擬交易 strategy-comparison paper accounts (deliberately no form on the page): record one buy or sell of integer shares in one account (gp_model / ma_cross / dca / buyhold / weekly / hht / bbands / channel) at a stated price on a stated date, under the sim accounts' real-mode costs (commission 0.1425% x 0.6, min NT$20, folded into the buy cost basis; sell tax 0.3% stocks / 0.1% ETFs; sells cannot exceed shares held before that date's buys), then refresh that date's equity snapshot for the account — positions valued at the trade price for the traded symbol and that date's closes for the rest. The tradable universe is the 21-symbol pool plus the sim-only 00631L （元大台灣50正2, for the channel account). Exists to repair omissions such as a monthly DCA buy missed because the account opened after the month's first session. Freshness gate (2026-12-23): a correction dated today is refused while the quote is stale/missing (same gate as recordPortfolioTrade); backfills dated before today are never blocked. The mantra account is never writable here.",
    request: recordSimTradeRequest,
    response: simWriteResponse,
    async handler(ctx, args) {
      return handleRecordSimTrade(ctx, args);
    },
  }),
} satisfies ActionsModule;
