import { taipeiTodayIso } from "./shared/taipei-date";
import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import { BROKER_ACCOUNTS } from "./account-labels";
import {
  dividendCashflowResponse,
  type DivCashflowOut,
} from "./shared-opening-replay";
import {
  loadDividendCashflow,
} from "./dividend-cashflow";
import {
  dividendRecordsResponse,
  loadDividendReceipts,
  type DividendReceiptsOut,
} from "./shared-focus-market";
import {
  dividendWriteResponse,
} from "./focus-market";
import * as schema from "./schema";
import {
  NAME_BY_SYMBOL,
  brokerAccountLabel,
  round2,
} from "./shared-market-runtime";
import {
  and,
  desc,
  eq,
  gt,
  sql,
} from "drizzle-orm";
import {
  loadHoldingsValueHistory,
  type HoldingsValueHistoryOut,
} from "./portfolio-insights";

// 股息紀錄共用欄位（新增／編輯同一表單、同一驗證；與 Space 版
// updateDividendRecord 同名同介面）。日期用 z.iso.date() 擋無效
// 日曆日，發放日不早於除息日由各 action 的 refine 擋下。
const dividendRecordFields = {
  symbol: z.string().trim().min(1).max(10),
  account: z.string().trim().max(20),
  name: z.string().trim().max(40),
  currency: z.string().trim().min(1).max(10),
  exDate: z.iso.date(),
  payDate: z.iso.date(),
  units: z.number().positive().max(1000000000000),
  perUnit: z.number().nonnegative().max(1000000),
  grossAmount: z.number().nonnegative().max(1000000000000),
  taxWithheld: z.number().nonnegative().max(1000000000000),
  nhiPremium: z.number().nonnegative().max(1000000000000),
  unclaimed: z.number().nonnegative().max(1000000000000),
  fee: z.number().nonnegative().max(1000000000000),
  netAmount: z.number().nonnegative().max(1000000000000),
  paymentMethod: z.string().trim().max(20),
  bankAccount: z.string().trim().max(60),
  breakdown: z
    .array(
      z.object({
        code: z.string().trim().max(10),
        label: z.string().trim().max(40),
        amount: z.number().max(1000000000000),
      }),
    )
    .max(20),
  source: z.string().trim().max(120),
  note: z.string().trim().max(300).nullable(),
  // 人工確認狀態：true 已確認實收／false 待確認／null 未記錄
  // （依發放日入帳）；編輯時 undefined 表示不變更。
  confirmed: z.boolean().nullable().optional(),
};

// receipt_status 是 personal-sync 建立的原始表（不在 drizzle
// schema 內）；確認狀態的寫入集中在這裡，新增／編輯／刪除共用。
function writeReceiptStatus(
  db: { run: (query: ReturnType<typeof sql>) => unknown },
  id: number,
  confirmed: boolean | null | undefined,
) {
  if (confirmed === undefined) return;
  if (confirmed === null) {
    db.run(sql`DELETE FROM receipt_status WHERE id = ${id}`);
  } else {
    db.run(
      sql`INSERT OR REPLACE INTO receipt_status (id, confirmed) VALUES (${id}, ${confirmed ? 1 : 0})`,
    );
  }
}

export const routesPortfolio = {


  getDividendCashflow: defineAction({
    description:
      "Returns the 股息現金流 view over the user's real holdings in three account views computed in one response — combined （合計， the default), account1 （帳號一） and account2 （帳號二） — with every figure in a view (calendar month totals and detail rows, bar-chart totals, countdown list, market-value and dividend-contribution pie shares, trailing-12-month and last-3-years conversions) computed from that account's shares only: next-12-months dividend payment calendar grouped by payment month with announced amounts, announced-amount-but-payment-date-pending amounts, and history-based estimates kept in separate totals (never summed into a definite figure; unannounced slots labelled 待公告/推估), ex-dividend/payment countdown list, per-holding market-value share and trailing-12-month dividend contribution share, trailing-12-month actual per-unit distributions and payout rate, distribution frequency, last-3-calendar-years history (annual totals, single max/min/median, pre-listing years shown as 未成立 never 0), plus an advanced third-party block (MoneyDJ ETF Beta, Goodinfo fill-dividend attempt) that never overwrites official announced amounts. Official sources first (TWSE e添富配息清單/TWT48U/TWT49U, TPEx forecast, MOPS distribution announcements, user's notice records), Yahoo Finance only as labelled fallback for OTC bond ETFs and 2884 cash history; amounts are gross pre-tax. Read-only apart from public-data download caches.",
    request: z.object({}),
    response: dividendCashflowResponse,
    async handler(ctx): Promise<DivCashflowOut> {
      return loadDividendCashflow(ctx);
    },
  }),

  getDividendRecords: defineAction({
    description:
      "Returns the user's real dividend receipt records (股息入帳紀錄): every distribution transcribed from a 收益分配通知書 the user supplied — symbol, broker account (帳號一 / 帳號二; blank when the notice does not name one), ex-dividend date, payment date, units held, per-unit amount, gross, deductions, and the net amount actually received — newest payment date first, plus net/gross totals COMBINED across both broker accounts and per-account subtotals. Read-only; never estimates amounts from holdings or calendar forecasts.",
    request: z.object({}),
    response: dividendRecordsResponse,
    async handler(ctx): Promise<DividendReceiptsOut> {
      return loadDividendReceipts(ctx);
    },
  }),

  addDividendRecord: defineAction({
    description:
      "Adds one real dividend receipt record from a distribution notice the user transcribes on the Today page: symbol, ex-dividend and payment dates, units held, per-unit amount, gross amount, the notice's deduction lines (withholding tax, NHI supplementary premium, unclaimed add-back, remittance fee), the net amount actually paid, payment method, receiving bank account (as printed, masked), and the income-category breakdown. Amounts are stored exactly as entered — the server does not recompute them from holdings.",
    request: z.object(dividendRecordFields)
      .refine((r) => r.payDate >= r.exDate, "發放日不能早於除息日"),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      // One record per (symbol, ex-date, pay-date, account): the
      // unique index + onConflictDoNothing turns a duplicate entry
      // into a no-op, and the empty RETURNING lets us say so
      // instead of pretending the row was added.
      const inserted = await db
        .insert(schema.dividendRecords)
        .values({
          symbol: args.symbol,
          account: args.account,
          name: args.name || (NAME_BY_SYMBOL.get(args.symbol) ?? ""),
          currency: args.currency,
          exDate: args.exDate,
          payDate: args.payDate,
          units: args.units,
          perUnit: args.perUnit,
          grossAmount: args.grossAmount,
          taxWithheld: args.taxWithheld,
          nhiPremium: args.nhiPremium,
          unclaimed: args.unclaimed,
          fee: args.fee,
          netAmount: args.netAmount,
          paymentMethod: args.paymentMethod,
          bankAccount: args.bankAccount,
          breakdown: JSON.stringify(args.breakdown),
          source: args.source,
          note: args.note && args.note.length > 0 ? args.note : null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: schema.dividendRecords.id });
      if (inserted.length === 0) {
        return {
          ok: false,
          message: `相同股息入帳紀錄已存在（${args.symbol}，除息日 ${args.exDate}、發放日 ${args.payDate}${args.account ? `、帳戶 ${args.account}` : ""}），未重複新增。`,
        };
      }
      const newId = inserted[0]?.id;
      if (newId != null) writeReceiptStatus(db, newId, args.confirmed ?? undefined);
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `股息入帳紀錄已新增：${args.symbol} 實收 NT$${args.netAmount}`,
      };
    },
  }),

  updateDividendRecord: defineAction({
    description:
      "Edits one existing dividend receipt record by id through the same progressive form as adding (symbol, account, ex/payment dates, units, per-unit, gross, deductions, net actually received, payment method, bank account, income breakdown, source, note, and manual confirmed/pending receipt status). Rejects invalid dates, payment before ex-date, duplicates of another record, and edits that would make the reinvestable dividend balance negative; amounts are stored exactly as entered (notice net amount takes precedence, never recomputed).",
    request: z.object({
      id: z.number().int().positive(),
      ...dividendRecordFields,
    }).refine((r) => r.payDate >= r.exDate, "發放日不能早於除息日"),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.dividendRecords)
        .where(eq(schema.dividendRecords.id, args.id))
        .limit(1);
      if (existing.length === 0) {
        return { ok: false, message: "找不到這筆股息入帳紀錄，未儲存。" };
      }
      const all = await db.select().from(schema.dividendRecords);
      const duplicate = all.some(
        (r) =>
          r.id !== args.id &&
          r.symbol === args.symbol &&
          r.exDate === args.exDate &&
          r.payDate === args.payDate &&
          r.account === args.account,
      );
      if (duplicate) {
        return {
          ok: false,
          message: `相同股息入帳紀錄已存在（${args.symbol}，除息日 ${args.exDate}、發放日 ${args.payDate}${args.account ? `、帳戶 ${args.account}` : ""}），未儲存。`,
        };
      }
      const now = new Date();
      // Update + confirmation status + reinvestment guard in one
      // transaction: available() reads the same sqlite connection,
      // so it sees the edited row; a negative reinvestable balance
      // rolls the whole edit back instead of half-applying it.
      const reinvestmentConflict = Symbol("reinvestment-conflict");
      try {
        db.transaction((tx) => {
          tx.update(schema.dividendRecords)
            .set({
              symbol: args.symbol,
              account: args.account,
              name: args.name || (NAME_BY_SYMBOL.get(args.symbol) ?? ""),
              currency: args.currency,
              exDate: args.exDate,
              payDate: args.payDate,
              units: args.units,
              perUnit: args.perUnit,
              grossAmount: args.grossAmount,
              taxWithheld: args.taxWithheld,
              nhiPremium: args.nhiPremium,
              unclaimed: args.unclaimed,
              fee: args.fee,
              netAmount: args.netAmount,
              paymentMethod: args.paymentMethod,
              bankAccount: args.bankAccount,
              breakdown: JSON.stringify(args.breakdown),
              source: args.source,
              note: args.note && args.note.length > 0 ? args.note : null,
              updatedAt: now,
            })
            .where(eq(schema.dividendRecords.id, args.id))
            .run();
          writeReceiptStatus(tx, args.id, args.confirmed);
          if ((ctx.personal.available?.("", taipeiTodayIso()) ?? 0) < 0) {
            throw reinvestmentConflict;
          }
        }, { behavior: "immediate" });
      } catch (error) {
        if (error === reinvestmentConflict) {
          return {
            ok: false,
            message:
              "這筆股息已被再投入使用，此修改（金額／發放日／確認狀態）會使股息餘額為負，未儲存。先刪除或調整使用它的買進交易。",
          };
        }
        throw error;
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `股息入帳紀錄已更新：${args.symbol} 實收 NT$${args.netAmount}`,
      };
    },
  }),

  deleteDividendRecord: defineAction({
    description:
      "Deletes one dividend receipt record by id (used when a record was entered by mistake). Returns ok=false when no such record exists.",
    request: z.object({ id: z.number().int().positive() }),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.dividendRecords)
        .where(eq(schema.dividendRecords.id, args.id))
        .limit(1);
      if((ctx.personal.available?.("",taipeiTodayIso(),args.id)??0)<0)return {ok:false,message:"股息已用於再投入，請先處理關聯買進。"};
      if (existing.length === 0) {
        return { ok: false, message: "找不到這筆股息入帳紀錄，未刪除。" };
      }
      writeReceiptStatus(db, args.id, null);
      await db
        .delete(schema.dividendRecords)
        .where(eq(schema.dividendRecords.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, message: "股息入帳紀錄已刪除。" };
    },
  }),

  getRealTrades: defineAction({
    description:
      "Returns the user's manually entered real buy/sell trades (newest first) from the 持股 page form, plus the current personal positions snapshot (synced checkpoints with manual trades applied, per account). The holdings overview applies the trades on top of the synced-checkpoint positions per account.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      bases: z.array(z.object({ account: z.string(), code: z.string(), shares: z.number(), averageCost: z.number(), through: z.number(), buyFeeCents: z.number() })),
      positions: z.array(z.object({
        account: z.string(), code: z.string(), name: z.string(), shares: z.number(),
        averageCost: z.number(), buyFeeCents: z.number(), revision: z.string(), checkpoint: z.boolean(),
      })),
      trades: z.array(
        z.object({
          id: z.number(),
          date: z.string(),
          account: z.string(),
          symbol: z.string(),
          name: z.string(),
          side: z.enum(["buy", "sell"]),
          shares: z.number(),
          price: z.number(),
          amount: z.number(),
          feeCents: z.number(),
          dividendCents:z.number(),
          realizedPnl: z.number().nullable(),
          note: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          id: schema.realTrades.id,
          date: schema.realTrades.date,
          account: schema.realTrades.account,
          symbol: schema.realTrades.symbol,
          name: schema.realTrades.name,
          side: schema.realTrades.side,
          shares: schema.realTrades.shares,
          price: schema.realTrades.price,
          amount: schema.realTrades.amount,
          feeCents: schema.realTrades.feeCents,
          realizedPnl: schema.realTrades.realizedPnl,
          note: schema.realTrades.note,
        })
        .from(schema.realTrades)
        .orderBy(desc(schema.realTrades.date), desc(schema.realTrades.id));
      const funding=ctx.personal.funding?.();
      return {
        ok: true,
        bases: ctx.personal.checkpointRows(),
        positions: ctx.personal.positionSnapshot(),
        trades: rows.map((r) => ({
          ...r,dividendCents:funding?.get(r.id)??0,
          account: brokerAccountLabel(r.account),
        })),
      };
    },
  }),

  getHoldingsValueHistory: defineAction({
    description:
      "Returns the daily closing-price history behind the 持股 page's 總市值走勢 chart: for each trade date present in the stored TWSE MIS quote snapshots, the LAST snapshot price of that date for every requested symbol (the day's final recorded quote — the closest stored record to that day's close; for the current date it is the latest quote so far). Dates BEFORE a symbol's first snapshot date are filled with that symbol's historical daily closes (fetchTwYearBars: TWSE STOCK_DAY official closes for listed names, Yahoo Finance for TPEx names), so the series reaches back as far as the historical closes go; snapshot-window dates are never filled — a symbol with no snapshot on an in-window date stays absent from that date's closes, and nothing is interpolated or carried forward, so the client totals a day's market value only when every held symbol has a real recorded price that day.",
    request: z.object({
      symbols: z.array(z.string().regex(/^[0-9][0-9A-Z]{3,9}$/)).min(1).max(40),
    }),
    response: z.object({
      ok: z.boolean(),
      days: z.array(
        z.object({
          date: z.string(),
          closes: z.record(z.string(), z.number()),
        }),
      ),
    }),
    async handler(
      ctx,
      args,
    ): Promise<HoldingsValueHistoryOut> {
      return loadHoldingsValueHistory(ctx, args.symbols);
    },
  }),

  addRealTrade: defineAction({
    description:
      "Records one real buy/sell trade the user enters on the 持股 page (account, symbol, side, shares, price, date). The holdings overview applies it on top of the synced-checkpoint position for that account: buys add shares and re-weight the average cost, sells remove shares at the running average. A sell larger than the current personal position, or a trade dated before an existing later trade for the same account/symbol, is refused. This is the user's real money record — separate from the mantra paper ledger and the sim accounts.",
    request: z.object({
      date: z.iso.date().refine(day => day <= taipeiTodayIso(), "交易日不能晚於今天"),
      account: z.string().trim().refine((value) => [...BROKER_ACCOUNTS, "主要帳戶", "第二帳戶"].includes(value)),
      symbol: z.string().trim().toUpperCase().regex(/^[0-9][0-9A-Z]{3,9}$/),
      name: z.string().trim().max(40),
      side: z.enum(["buy", "sell"]),
      shares: z.number().int().positive().max(100000000),
      price: z.number().positive().max(1000000),
      dividendCents:z.number().int().nonnegative().safe().optional(),
      // Trade fee in cents; omitted = 0 (older callers).
      feeCents: z.number().int().min(0).max(100000000).optional(),
      note: z.string().trim().max(300).nullable(),
    }),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const account = brokerAccountLabel(args.account);
      const amount = round2(args.shares * args.price);
      const feeCents = args.feeCents ?? 0;
      let realizedPnl: number | null = null;
      const error = db.transaction((tx) => {
        const later = tx.select().from(schema.realTrades)
          .where(and(eq(schema.realTrades.symbol, args.symbol), gt(schema.realTrades.date, args.date)))
          .all().some((row) => brokerAccountLabel(row.account) === account);
        if (later) return "這檔持股已有較晚的交易，請依成交日期順序記錄。";
        const holding = ctx.personal.positionSnapshot()
          .find((row) => row.account === account && row.code === args.symbol);
        if (args.side === "sell" && (!holding || args.shares > holding.shares)) return "賣出股數超過目前持有股數。";
        if (args.side === "sell" && feeCents > Math.round(amount * 100)) return "賣出手續費超過成交金額。";
        // averageCost already includes buy fees (Space basis); only
        // the sell fee is deducted from proceeds, nothing released.
        realizedPnl = args.side === "sell" && holding
          ? round2(amount - feeCents / 100 - args.shares * holding.averageCost) : null;
        const fromDividend=args.dividendCents??0;
        if(fromDividend && (args.side!=="buy" || fromDividend>Math.round(amount*100)+feeCents ||
          !ctx.personal.allocate || fromDividend>(ctx.personal.available?.(args.date,taipeiTodayIso())??0)))
          return "股息金額超過買進成本或交易日可用餘額。";
        const inserted=tx.insert(schema.realTrades).values({
          date: args.date,
          account,
          symbol: args.symbol,
          name: args.name || (NAME_BY_SYMBOL.get(args.symbol) ?? ""),
          side: args.side,
          shares: args.shares,
          price: args.price,
          amount,
          feeCents,
          realizedPnl,
          note: args.note && args.note.length > 0 ? args.note : null,
        }).returning({ id: schema.realTrades.id }).get();
        if(fromDividend)ctx.personal.allocate!(inserted.id,fromDividend);
        return null;
      }, { behavior: "immediate" });
      if (error) return { ok: false, message: error };
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `交易已記錄：${account} ${args.side === "buy" ? "買進" : "賣出"} ${args.symbol} ${args.shares} 股 @ ${args.price}${feeCents > 0 ? `，手續費 NT$${feeCents / 100}` : ""}${realizedPnl != null ? `，已實現損益 NT$${realizedPnl}` : ""}`,
      };
    },
  }),

  deleteRealTrade: defineAction({
    description:
      "Deletes one manually entered real trade by id (used when a trade was entered by mistake). Refuses when the trade is already folded into a synced holdings checkpoint or a later trade for the same account/symbol exists. Returns ok=false when no such record exists.",
    request: z.object({ id: z.number().int().positive() }),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.realTrades)
        .where(eq(schema.realTrades.id, args.id))
        .limit(1);
      const trade = existing[0];
      if (!trade) {
        return { ok: false, message: "找不到這筆交易紀錄，未刪除。" };
      }
      const account = brokerAccountLabel(trade.account);
      const later = db.select().from(schema.realTrades)
        .where(and(eq(schema.realTrades.symbol, trade.symbol), gt(schema.realTrades.id, trade.id)))
        .all().some((row) => brokerAccountLabel(row.account) === account);
      if (trade.id <= ctx.personal.checkpointThrough(account, trade.symbol) || later) {
        return { ok: false, message: "這筆交易已計入持股結存，或已有後續交易。請先移除後續交易。" };
      }
      await db
        .delete(schema.realTrades)
        .where(eq(schema.realTrades.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, message: "交易紀錄已刪除。" };
    },
  }),

  // 以下五支與 Space 版同名同介面（request/response/訊息一致），
  // 儲存層適配自架：receipt_status/reinvestments/portfolio_prefs
  // 為 personal-sync 建立的原始表（不在 drizzle schema 內）。

  confirmDividendRecord: defineAction({
    description:
      "Marks one dividend receipt as manually confirmed received （已確認實收） or back to pending （待確認）. Pending receipts do not count toward the reinvestable dividend balance; marking a receipt pending is rejected when its amount is already used by dividend-funded buys.",
    request: z.object({
      id: z.number().int().positive(),
      confirmed: z.boolean(),
    }),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.dividendRecords)
        .where(eq(schema.dividendRecords.id, args.id))
        .limit(1);
      if (existing.length === 0) {
        return { ok: false, message: "找不到這筆股息入帳紀錄，未變更。" };
      }
      if (
        !args.confirmed &&
        (ctx.personal.available?.("", taipeiTodayIso(), args.id) ?? 0) < 0
      ) {
        return {
          ok: false,
          message: "這筆股息已被再投入使用，改回待確認會使股息餘額為負，未變更。",
        };
      }
      writeReceiptStatus(db, args.id, args.confirmed);
      ctx.invalidateQueries();
      return {
        ok: true,
        message: args.confirmed
          ? "已標記為確認實收，計入可再投入股息。"
          : "已改回待確認，不計入可再投入股息。",
      };
    },
  }),

  getIncomePrefs: defineAction({
    description:
      "Returns long-term income preferences: annual dividend goal (NT$, 0 = unset) and target allocation percentages by symbol for the rebalance trial.",
    request: z.object({}),
    response: z.object({
      annualGoal: z.number(),
      targets: z.record(z.string(), z.number()),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = db
        .all<{ key: string; value: string }>(
          sql`SELECT key, value FROM portfolio_prefs`,
        );
      const byKey = new Map(rows.map((r) => [r.key, r.value]));
      let targets: Record<string, number> = {};
      try {
        const parsed: unknown = JSON.parse(byKey.get("allocation_targets") ?? "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === "number" && Number.isFinite(v)) targets[k] = v;
          }
        }
      } catch {
        targets = {};
      }
      const goal = Number(byKey.get("annual_dividend_goal") ?? 0);
      return {
        annualGoal: Number.isFinite(goal) && goal > 0 ? goal : 0,
        targets,
      };
    },
  }),

  setIncomePrefs: defineAction({
    description:
      "Saves long-term income preferences (annual dividend goal and/or target allocation percentages). Only the fields provided are updated.",
    request: z.object({
      annualGoal: z.number().min(0).max(100000000000).optional(),
      targets: z.record(z.string().max(10), z.number().min(0).max(100)).optional(),
    }),
    response: dividendWriteResponse,
    async handler(ctx, args): Promise<z.infer<typeof dividendWriteResponse>> {
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      if (args.annualGoal != null) {
        db.run(
          sql`INSERT INTO portfolio_prefs (key, value, updated_at) VALUES ('annual_dividend_goal', ${String(args.annualGoal)}, ${now})
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        );
      }
      if (args.targets != null) {
        db.run(
          sql`INSERT INTO portfolio_prefs (key, value, updated_at) VALUES ('allocation_targets', ${JSON.stringify(args.targets)}, ${now})
              ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        );
      }
      ctx.invalidateQueries();
      return { ok: true, message: "偏好已儲存。" };
    },
  }),

  exportPortfolioData: defineAction({
    description:
      "Exports real holdings base positions, manual trades (with funding source) and dividend receipts as CSV or Excel XML for download. Read-only; amounts exactly as stored.",
    request: z.object({ format: z.enum(["csv", "excel"]) }),
    response: z.object({
      filename: z.string(),
      mimeType: z.string(),
      content: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [trades, receipts] = await Promise.all([
        db.select().from(schema.realTrades).orderBy(schema.realTrades.date, schema.realTrades.id),
        db.select().from(schema.dividendRecords).orderBy(schema.dividendRecords.payDate, schema.dividendRecords.id),
      ]);
      const confirmedById = ctx.personal.receiptStatus?.() ?? new Map<number, boolean>();
      const fundingByTrade = ctx.personal.funding?.() ?? new Map<number, number>();
      // 持股基準 = 同步結存（checkpointRows），等效 Space 的
      // REAL_HOLDINGS 基準部位；手動交易另列、不重複套用。
      const holdingRows: Array<Array<string | number>> = [
        ["帳戶", "代號", "股數", "平均成本（含手續費口徑）"],
        ...ctx.personal.checkpointRows().map((r) => [
          r.account, r.code, r.shares, r.averageCost,
        ]),
      ];
      const tradeRows: Array<Array<string | number>> = [
        ["日期", "帳戶", "代號", "名稱", "買賣", "股數", "價格", "金額", "手續費（元）", "已實現損益", "資金來源", "股息出資（元）", "備註"],
        ...trades.map((r) => {
          const dividendCents = fundingByTrade.get(r.id) ?? 0;
          // 自架只存股息出資分數，資金來源由金額推導：
          // 全額股息出資 = dividend、部分 = mixed、無列 = 未記錄。
          const fundingSource =
            dividendCents <= 0
              ? ""
              : dividendCents >= Math.round(r.amount * 100) + r.feeCents
                ? "dividend"
                : "mixed";
          return [
            r.date, brokerAccountLabel(r.account), r.symbol, r.name,
            r.side === "buy" ? "買進" : "賣出",
            r.shares, r.price, r.amount, r.feeCents / 100, r.realizedPnl ?? "",
            fundingSource, dividendCents / 100, r.note ?? "",
          ];
        }),
      ];
      const receiptRows: Array<Array<string | number>> = [
        ["代號", "帳戶", "名稱", "除息日", "發放日", "持有單位", "每單位", "總額", "實收", "確認狀態", "來源"],
        ...receipts.map((r) => [
          r.symbol, r.account, r.name, r.exDate, r.payDate, r.units, r.perUnit,
          r.grossAmount, r.netAmount,
          confirmedById.has(r.id) ? (confirmedById.get(r.id) ? "已確認實收" : "待確認") : "未記錄",
          r.source,
        ]),
      ];
      const stamp = taipeiTodayIso();
      if (args.format === "csv") {
        const esc = (v: string | number) => {
          const raw = String(v);
          // 公式注入防護：字串欄以 = + @ - 開頭時加前綴引號，
          // 與自架原 client 匯出同一規則。
          const s =
            typeof v === "string" && /^\s*[=+@-]/.test(raw) ? `'${raw}` : raw;
          return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
        };
        const section = (title: string, rows: Array<Array<string | number>>) =>
          [`# ${title}`, ...rows.map((row) => row.map(esc).join(","))].join("\n");
        return {
          filename: `我的台股-持股交易股息-${stamp}.csv`,
          mimeType: "text/csv;charset=utf-8",
          content: "\uFEFF" + [
            section("持股（券商部位基準，手動交易另列）", holdingRows),
            section("交易", tradeRows),
            section("股息入帳", receiptRows),
          ].join("\n\n"),
        };
      }
      const xesc = (v: string | number) =>
        String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const sheet = (name: string, rows: Array<Array<string | number>>) =>
        `<Worksheet ss:Name="${xesc(name)}"><Table>${rows
          .map(
            (row) =>
              `<Row>${row
                .map(
                  (v) =>
                    `<Cell><Data ss:Type="${typeof v === "number" ? "Number" : "String"}">${xesc(v)}</Data></Cell>`,
                )
                .join("")}</Row>`,
          )
          .join("")}</Table></Worksheet>`;
      return {
        filename: `我的台股-持股交易股息-${stamp}.xls`,
        mimeType: "application/vnd.ms-excel;charset=utf-8",
        content:
          `<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n` +
          `<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">` +
          sheet("持股", holdingRows) + sheet("交易", tradeRows) + sheet("股息", receiptRows) +
          `</Workbook>`,
      };
    },
  }),

  getMaintenanceStatus: defineAction({
    description:
      "Returns system maintenance status for the settings page: account labels, quote refresh state (last success/failure, consecutive failures, stale verdict), record counts, and applied migration count/latest. Never returns any API key or secret; the AI provider name is derived from deployment configuration only.",
    request: z.object({}),
    response: z.object({
      accounts: z.array(z.string()),
      quote: z.object({
        lastSource: z.string().nullable(),
        lastSuccessAt: z.string().nullable(),
        lastAttemptAt: z.string().nullable(),
        consecutiveFailures: z.number(),
        lastFailureReason: z.string().nullable(),
        stale: z.boolean(),
        staleReason: z.string().nullable(),
        quoteTradeDate: z.string().nullable(),
        quoteTradeTime: z.string().nullable(),
      }),
      counts: z.object({
        trades: z.number(),
        dividendRecords: z.number(),
        reinvestments: z.number(),
        etfConstituentRows: z.number(),
      }),
      migrations: z.object({
        applied: z.number().nullable(),
        latest: z.string().nullable(),
      }),
      ai: z.object({ provider: z.string(), keyDisplayed: z.boolean() }),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [stateRows, trades, receipts, constituents] =
        await Promise.all([
          db.select().from(schema.quoteRefreshState).limit(1),
          db.select({ n: sql<number>`count(*)` }).from(schema.realTrades),
          db.select({ n: sql<number>`count(*)` }).from(schema.dividendRecords),
          db.select({ n: sql<number>`count(*)` }).from(schema.etfConstituents),
        ]);
      const state = stateRows[0];
      let reinvestmentCount = 0;
      try {
        const rows = db.all<{ n: number }>(
          sql`SELECT count(*) AS n FROM reinvestments`,
        );
        reinvestmentCount = rows[0]?.n ?? 0;
      } catch {
        reinvestmentCount = 0;
      }
      let applied: number | null = null;
      let latest: string | null = null;
      try {
        const mig = db.all<{ n: number; latest: string | null }>(
          sql`SELECT count(*) AS n, max(created_at) AS latest FROM __drizzle_migrations`,
        );
        applied = mig[0]?.n ?? null;
        latest = mig[0]?.latest != null ? String(mig[0].latest) : null;
      } catch {
        applied = null;
        latest = null;
      }
      // 與 operations.ts /ops/status 同一推導：只回 provider 名稱，
      // 永不回金鑰或其存在與否以外的設定值。
      const env = process.env;
      const provider =
        env.AI_PROVIDER ||
        (!env.AI_MODEL ? "off" : env.AI_BASE_URL ? "local" : "openai");
      return {
        accounts: [...BROKER_ACCOUNTS],
        quote: {
          lastSource: state?.lastSuccessSource ?? state?.lastSource ?? null,
          lastSuccessAt: state?.lastSuccessAt?.toISOString() ?? null,
          lastAttemptAt: state?.lastAttemptAt?.toISOString() ?? null,
          consecutiveFailures: state?.consecutiveFailures ?? 0,
          lastFailureReason: state?.lastFailureReason ?? null,
          stale: (state?.stale ?? 0) !== 0,
          staleReason: state?.staleReason ?? null,
          quoteTradeDate: state?.quoteTradeDate ?? null,
          quoteTradeTime: state?.quoteTradeTime ?? null,
        },
        counts: {
          trades: trades[0]?.n ?? 0,
          dividendRecords: receipts[0]?.n ?? 0,
          reinvestments: reinvestmentCount,
          etfConstituentRows: constituents[0]?.n ?? 0,
        },
        migrations: { applied, latest },
        ai: { provider, keyDisplayed: false },
      };
    },
  }),
} satisfies ActionsModule;
