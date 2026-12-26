import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  buildDailyReport,
  dailyReportsResponse,
  generateReportResponse,
  toDailyReportOut,
} from "./daily-reports";
import * as schema from "./schema";
import {
  asc,
  desc,
  eq,
  sql,
} from "drizzle-orm";
import {
  holdingsTotalsResponse,
  loadHoldingsTotals,
  type HoldingsTotalsOut,
} from "./portfolio-insights";
import {
  ensureCorporateActions,
  getCorporateActions,
} from "./shared-backtest-model";
import {
  TICK_TABLE_ETF,
  TICK_TABLE_STOCK,
  countTradingDays,
  isTradingDay,
  isValidTickPrice,
  nextTradingDay,
  prevTradingDay,
  tickSizeFor,
} from "./engine";
import {
  NAME_BY_SYMBOL,
  latestQuoteBySymbol,
} from "./shared-market-runtime";
import {
  corpActionOut,
} from "./backtest-model";

let reportInFlight = false;

export const routesReports = {

  getDailyReports: defineAction({
    description:
      "Returns the AI 日報 (daily report) history and one full report: the list of stored report dates with their AI headlines (newest first, up to 60), plus the selected report (the requested date, or the latest report when no date is given) and that report date's AI inference-failure log (time + error per failed attempt, newest first). Each report was assembled live at generation time — market overview (TAIEX latest close, TX night session, TSMC futures day/night), the five prediction methods' calls for the report's target date with their lock status, the previous graded session's verification, sector-rotation highlights, AI-scored sentiment for the holdings' MOPS announcements, the latest mantra daily record, and the AI-written headline and market summary. Each report also carries an aiStatus: whether the latest generation's AI call succeeded, whether the displayed headline/summary were preserved from an earlier successful generation after a failed attempt, when the displayed summary was produced, and the most recent failure's time and error. Reports are stored snapshots of their generation moment; an empty list means no report has been generated yet.",
    request: z.object({
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    }),
    response: dailyReportsResponse,
    async handler(ctx, args): Promise<z.infer<typeof dailyReportsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.dailyReports)
        .orderBy(desc(schema.dailyReports.date))
        .limit(60);
      // True total for the message: rows is capped at the latest
      // 60, so rows.length must not be reported as the full count.
      const totalRow = (
        await db
          .select({ n: sql<number>`count(*)` })
          .from(schema.dailyReports)
      )[0];
      const totalReports = totalRow?.n ?? rows.length;
      const list = rows.map((r) => ({
        date: r.date,
        headline: r.headline,
        generatedAt: r.generatedAt.toISOString(),
      }));
      const picked = args.date
        ? (rows.find((r) => r.date === args.date) ??
          (
            await db
              .select()
              .from(schema.dailyReports)
              .where(eq(schema.dailyReports.date, args.date))
              .limit(1)
          )[0])
        : rows[0];
      const failureRows = picked
        ? await db
            .select()
            .from(schema.dailyReportAiFailures)
            .where(eq(schema.dailyReportAiFailures.reportDate, picked.date))
            .orderBy(desc(schema.dailyReportAiFailures.attemptedAt))
            .limit(20)
        : [];
      return {
        ok: true,
        message:
          totalReports > 0
            ? totalReports > rows.length
              ? `共有 ${totalReports} 份日報（顯示最近 ${rows.length} 份）`
              : `共有 ${totalReports} 份日報`
            : "尚無日報",
        reports: list,
        selected: picked ? toDailyReportOut(picked) : null,
        failures: failureRows.map((f) => ({
          at: f.attemptedAt.toISOString(),
          error: f.error,
        })),
      };
    },
  }),

  getHoldingsTotals: defineAction({
    description:
      "Returns holdings totals only — combined 總市值 and 未實現損益 (plus each broker account's subtotal, quoted/holding counts and the newest quote date) — for the 日報 page's 晨間筆記「持股異動」segment, which by the morning-briefing rule reports totals without listing individual holdings, so no per-stock rows are returned. Same口徑 as the 持股 page overview: broker-screenshot base positions （帳號一 2026-11-18, 帳號二 2026-12-01) adjusted by manual real trades, marked with the latest stored quote per symbol; an account's P/L is against its full cost sum when all its holdings are quoted, otherwise against the quoted subset's own cost sum. Read-only; facts only, no trading advice.",
    request: z.object({}),
    response: holdingsTotalsResponse,
    async handler(ctx): Promise<HoldingsTotalsOut> {
      return loadHoldingsTotals(ctx);
    },
  }),

  generateDailyReport: defineAction({
    description:
      "Generates (or regenerates) the AI 日報 for the current target session and stores it in daily_reports, replacing any existing report for the same date. Assembles everything live: TAIEX latest close from the TWSE FMTQIK history, TX night session and TSMC futures (CDF) day/night from the TAIFEX daily futures report, the five prediction methods' locked calls for the target date (final locks preferred — this is why the daily cron runs at 07:45, after the 07:30 final locks — with preliminary locks or live trials labeled as such), the most recent graded verification across the gp and method tracks, sector-rotation highlights, the holdings' latest MOPS announcements with AI sentiment scores, the latest mantra daily record, and an AI-written headline + market summary via ctx.inference. If the AI call fails (or returns an empty summary) the data sections are still stored with aiOk=false, but a same-day row that already holds a successful AI headline/summary keeps that headline, summary and news scores (marked preserved in the payload's aiStatus) instead of being overwritten with empty text, and the failed attempt is appended to the daily_report_ai_failures log with its time and error. Never touches the simulation ledger, prediction locks, daily records or mantra stats.",
    request: z.object({scheduledTargetDate: z.iso.date().optional()}),
    response: generateReportResponse,
    async handler(ctx,args): Promise<z.infer<typeof generateReportResponse>> {
      if (reportInFlight) {
        return {
          ok: false,
          message: "日報正在產生中，請稍候再重新整理。",
          date: "",
          generatedAt: null,
        };
      }
      reportInFlight = true;
      try {
        const result = await buildDailyReport(ctx,args.scheduledTargetDate);
        ctx.invalidateQueries();
        return {
          ok: true,
          message: `日報已產生：${result.date}`,
          date: result.date,
          generatedAt: result.generatedAt.toISOString(),
        };
      } catch (err) {
        return {
          ok: false,
          message: `日報產生失敗：${err instanceof Error ? err.message : String(err)}`,
          date: "",
          generatedAt: null,
        };
      } finally {
        reportInFlight = false;
      }
    },
  }),

  getTradingRules: defineAction({
    description:
      "Returns the Taiwan market-rules layer for the strategy page: the official tick-size tables (TWSE Operating Rules Article 62 for stocks — six bands, NT$1,000+ at NT$5 until the amended NT$1 band takes effect 2027-07-05 — and the TWSE trading-system guide's two bands for ETFs / beneficiary certificates), the ±10% daily price limit, the 1,000-share lot size, a trading-calendar summary built from the index_history table's actual sessions (1999 onward: first / last session, total session count, the previous session and the next session after it, computed with the engine's calendar helpers), a live tick-legality check on 006208's latest cached close, and the requested symbol's corporate-action list (splits + cash dividends from the corporate_actions table, synced from the user-confirmed 00662 1-for-5 split and the calendar's ex-dividend records; the proposed 006208 1-for-7 split is excluded because it is not yet effective). Read-only apart from the idempotent corporate-action sync; paper research only, no trading advice.",
    request: z.object({
      symbol: z.string().min(1).max(10).optional(),
    }),
    response: z.object({
      tickStock: z.array(
        z.object({ label: z.string(), tick: z.number() }),
      ),
      tickEtf: z.array(z.object({ label: z.string(), tick: z.number() })),
      priceLimitPct: z.number(),
      lotSize: z.number(),
      calendar: z
        .object({
          firstDate: z.string(),
          lastDate: z.string(),
          totalSessions: z.number(),
          prevDate: z.string().nullable(),
          nextAfterPrev: z.string().nullable(),
          lastIsTradingDay: z.boolean(),
        })
        .nullable(),
      tickCheck: z
        .object({
          symbol: z.string(),
          name: z.string(),
          price: z.number(),
          tradeDate: z.string(),
          kind: z.string(),
          tick: z.number(),
          valid: z.boolean(),
        })
        .nullable(),
      symbol: z.string(),
      symbolName: z.string(),
      actions: z.array(
        z.object({
          date: z.string(),
          kind: z.string(),
          label: z.string(),
          detail: z.string(),
          source: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await ensureCorporateActions(ctx);
      const symbol = args.symbol ?? "00662";
      const db = ctx.db<typeof schema>();
      const calRows = await db
        .select({ date: schema.indexHistory.date })
        .from(schema.indexHistory)
        .orderBy(asc(schema.indexHistory.date));
      const calendar = calRows.map((r) => r.date);
      const lastDate = calendar[calendar.length - 1] ?? null;
      const prevDate = lastDate ? prevTradingDay(calendar, lastDate) : null;
      const calendarOut =
        lastDate != null
          ? {
              firstDate: calendar[0] ?? lastDate,
              lastDate,
              totalSessions: countTradingDays(
                calendar,
                calendar[0] ?? lastDate,
                lastDate,
              ),
              prevDate,
              nextAfterPrev: prevDate
                ? nextTradingDay(calendar, prevDate)
                : null,
              lastIsTradingDay: isTradingDay(calendar, lastDate),
            }
          : null;
      const quotes = await latestQuoteBySymbol(ctx);
      const q = quotes.get("006208");
      const qLatest = q?.latest ?? null;
      const tickCheck =
        q != null && qLatest != null && qLatest > 0
          ? {
              symbol: "006208",
              name: NAME_BY_SYMBOL.get("006208") ?? "006208",
              price: qLatest,
              tradeDate: q.tradeDate,
              kind: "etf",
              tick: tickSizeFor(qLatest, "etf"),
              valid: isValidTickPrice(qLatest, "etf"),
            }
          : null;
      const actions =
        symbol === "t00" ? [] : await getCorporateActions(ctx, symbol);
      return {
        tickStock: TICK_TABLE_STOCK.map((b) => ({
          label: b.label,
          tick: b.tick,
        })),
        tickEtf: TICK_TABLE_ETF.map((b) => ({ label: b.label, tick: b.tick })),
        priceLimitPct: 10,
        lotSize: 1000,
        calendar: calendarOut,
        tickCheck,
        symbol,
        symbolName:
          symbol === "t00"
            ? "加權指數"
            : (NAME_BY_SYMBOL.get(symbol) ?? symbol),
        actions: actions.map(corpActionOut),
      };
    },
  }),
} satisfies ActionsModule;
