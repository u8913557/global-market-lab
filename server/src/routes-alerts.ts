import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import * as schema from "./schema";
import {
  and,
  asc,
  desc,
  eq,
  inArray,lte,
  sql,
} from "drizzle-orm";
import {
  ETF_ISSUERS,
} from "./etf-constituents";
import {
  AI_DEFAULT_ALERT_LEVELS,
  aiJudgmentsResponse,
  aiLedgerResponse,
  alertConditionMet,
  checkAlertsResponse,
  checkPriceAlerts,
  generateAiJudgment,
  gradeAiPredictions,
  loadAiJudgments,
  loadAiLedger,
  loadPriceAlerts,
  priceAlertsResponse,
  runEtfConstituentsRefresh,
  saveAiModelState,
} from "./ai-judgments";
import {
  aiSignalsCache,
  aiSignalsResponse,
  loadAiModelState,
} from "./shared-ai-judgments";
import { computeAiSignals } from "./market-ai-analysis";
import {
  NAME_BY_SYMBOL,
  latestQuoteBySymbol,
  round2,
} from "./shared-market-runtime";

// In-flight guard for refreshEtfConstituents (same pattern as
// mantraBacktestInFlight / reportInFlight): the monthly schedule and
// the 持股健檢 card's button must never write the same ETF snapshot
// concurrently.
let etfConstituentsRefreshInFlight = false;

export const routesAlerts = {

  // -----------------------------------------------------------------
  // 持股健檢 — ETF 成分股 (added 2026-12-12). The card computes
  // concentration / category / overlap on the client from the same
  // combined-account market values as the holdings overview; these
  // two actions only serve and refresh the stored constituent
  // snapshots (etf_constituents), fetched from each issuer's
  // official site monthly by schedule or by the card's button —
  // never on page open.
  // -----------------------------------------------------------------

  getEtfConstituents: defineAction({
    description:
      "Returns the newest stored constituent snapshot for each of the 14 held ETFs (issuer, actual source — the issuer's official site, or CMoney 持股明細 for 00878/00687B/00918 when the official site was unreachable — data date, fetch time, and constituent code/name/weight % rows from etf_constituents) for the 持股健檢 overlap analysis; ETFs with no stored snapshot return an empty list and a null data date.",
    request: z.object({asOf:z.iso.date().optional()}),
    response: z.object({
      industries:z.record(z.string(),z.string()),
      etfs: z.array(
        z.object({
          etfCode: z.string(),
          issuer: z.string(),
          source: z.string(),
          dataDate: z.string().nullable(),
          fetchedAt: z.string().nullable(),
          constituents: z.array(
            z.object({
              code: z.string(),
              name: z.string(),
              weight: z.number(),
            }),
          ),
        }),
      ),
    }),
    async handler(ctx,args) {
      const db = ctx.db<typeof schema>();
      // Only each ETF's newest snapshot is returned, so resolve
      // the latest dataDate per ETF in SQL (MAX grouped by ETF)
      // and fetch just those snapshots instead of pulling the
      // whole table (snapshots accumulate monthly and old ones
      // are never deleted).
      const latestRows = await db
        .select({
          etfCode: schema.etfConstituents.etfCode,
          dataDate: sql<string>`max(${schema.etfConstituents.dataDate})`,
        })
        .from(schema.etfConstituents)
        .where(
          and(args.asOf?lte(schema.etfConstituents.dataDate,args.asOf):undefined,inArray(
            schema.etfConstituents.etfCode,
            ETF_ISSUERS.map(({ etfCode }) => etfCode),
          )),
        )
        .groupBy(schema.etfConstituents.etfCode);
      const latestDate = new Map<string, string>();
      for (const r of latestRows) {
        if (r.dataDate) latestDate.set(r.etfCode, r.dataDate);
      }
      const rows = (
        await Promise.all(
          ETF_ISSUERS.map(async ({ etfCode }) => {
            const dataDate = latestDate.get(etfCode);
            if (!dataDate) return [];
            return db
              .select()
              .from(schema.etfConstituents)
              .where(
                and(
                  eq(schema.etfConstituents.etfCode, etfCode),
                  eq(schema.etfConstituents.dataDate, dataDate),
                ),
              )
              .orderBy(
                desc(schema.etfConstituents.dataDate),
                asc(schema.etfConstituents.id),
              );
          }),
        )
      ).flat();
      const rev=schema.twseRevenueMonthly;
      const industryRows=await db.select({code:rev.code,industry:rev.industry,latest:sql<string>`max(${rev.yearMonth})`})
        .from(rev).where(args.asOf?lte(rev.yearMonth,args.asOf.slice(0,7)):undefined).groupBy(rev.code);
      return {
        industries:Object.fromEntries(industryRows.map(r=>[r.code,r.industry])),
        etfs: ETF_ISSUERS.map(({ etfCode, issuer }) => {
          const dataDate = latestDate.get(etfCode) ?? null;
          const mine =
            dataDate == null
              ? []
              : rows.filter(
                  (r) => r.etfCode === etfCode && r.dataDate === dataDate,
                );
          const fetchedAt =
            mine.length > 0
              ? new Date(
                  Math.max(...mine.map((r) => r.fetchedAt.getTime())),
                ).toISOString()
              : null;
          return {
            etfCode,
            issuer: mine[0]?.issuer || issuer,
            // Rows stored before migration 0037 have no source;
            // they all came from the issuer's official site.
            source: mine[0]?.source || `${issuer}官網`,
            dataDate,
            fetchedAt,
            constituents: mine
              .map((r) => ({
                code: r.constituentCode,
                name: r.constituentName,
                weight: r.weight,
              }))
              .sort((a, b) => b.weight - a.weight),
          };
        }),
      };
    },
  }),

  refreshEtfConstituents: defineAction({
    description:
      "Incrementally refreshes ETF constituent lists (2026-12-23 入庫）: an ETF whose stored snapshot was fetched within 25 days is skipped without any download (result skipped:true); only missing/stale ETFs fetch, and force:true refetches every issuer. Fetches the current constituent list of each due held ETF from its issuer's official site （元大／富邦／國泰／群益／大華銀／中國信託投信） — for 00878, 00687B and 00918 only, falling back to CMoney's ETF 持股明細 when the official site is unreachable, with the actual source recorded per snapshot — validates the published weights, and stores the snapshot in etf_constituents keyed by the source's data date via upsert on (etf_code, data_date, constituent_code) — replacing any same-date snapshot without ever deleting it first, keeping older dates, and dropping same-date constituents the new list no longer names only after the new rows are stored; runs monthly on schedule and from the 持股健檢 card's button, refusing a concurrent second run while one is in flight, and returns a per-ETF ok/failure result so a blocked source stays visibly missing instead of being silently skipped.",
    request: z.object({ force: z.boolean().optional() }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      results: z.array(
        z.object({
          etfCode: z.string(),
          issuer: z.string(),
          source: z.string().nullable(),
          ok: z.boolean(),
          skipped: z.boolean(),
          dataDate: z.string().nullable(),
          count: z.number(),
          error: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      if (etfConstituentsRefreshInFlight) {
        return {
          ok: false,
          message: "ETF 成分股更新已在進行中，請稍候再重新整理。",
          results: [],
        };
      }
      etfConstituentsRefreshInFlight = true;
      try {
        return await runEtfConstituentsRefresh(ctx, args.force ?? false);
      } finally {
        etfConstituentsRefreshInFlight = false;
      }
    },
  }),

  getAiSignals: defineAction({
    description:
      "AI 買賣點跡象：five disclosed factor scores per watchlist stock （趨勢動能 / 估值基本面 / 市場狀態 / 波動風險 / 新聞情境） from TWSE STOCK_DAY bars, BWIBBU valuation, monthly-revenue filings, MOPS announcement sentiment, the TAIEX regime, overnight US/SOX and TX night futures — composite, direction label （偏多／偏空／中性跡象）, confidence cut by missing-factor weight, swing support/resistance, stop reference, expected range and invalidation condition per stock. A factor with no real input is null （資料不足） and never estimated. Observation only, 非投資建議. Read-only.",
    request: z.object({ force: z.boolean().optional() }),
    response: aiSignalsResponse,
    async handler(ctx, args) {
      return computeAiSignals(ctx, { force: args.force ?? false });
    },
  }),

  getPriceAlerts: defineAction({
    description:
      "Lists 到價提醒 levels for holdings and watchlist stocks with computed target prices (cost-relative defaults track the current adjusted average cost, fees already included per the standing design), current MIS prices, distance to each level, armed/triggered state, and the recent trigger-event log. First read seeds the default four cost levels (-10% 警戒 / -20% 風險 / 漲回成本 / +15% 獲利檢視） for every real holding. Read-only apart from that one-time seed.",
    request: z.object({}),
    response: priceAlertsResponse,
    async handler(ctx) {
      return loadPriceAlerts(ctx);
    },
  }),

  addPriceAlert: defineAction({
    description:
      "Adds a custom absolute-price 到價提醒 (below 跌到 / above 漲到） for a watchlist symbol. If the current price already meets the condition the alert starts latched as triggered without notifying, so only a fresh crossing after a recovery fires.",
    request: z.object({
      symbol: z.string().min(1).max(12),
      direction: z.enum(["below", "above"]),
      targetPrice: z.number().positive().max(1000000),
      label: z.string().max(60).optional(),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        return { ok: false, message: `${args.symbol} 不在觀察名單，無法設定提醒` };
      }
      const db = ctx.db<typeof schema>();
      const quotes = await latestQuoteBySymbol(ctx);
      const price = quotes.get(args.symbol)?.latest ?? null;
      const already =
        price != null &&
        alertConditionMet(args.direction, price, args.targetPrice);
      await db.insert(schema.priceAlerts).values({
        symbol: args.symbol,
        name: NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol,
        kind: "custom",
        direction: args.direction,
        targetPrice: args.targetPrice,
        label:
          args.label?.trim() ||
          (args.direction === "below" ? "跌到提醒" : "漲到提醒"),
        state: already ? "triggered" : "armed",
        lastPrice: price,
      });
      ctx.invalidateQueries();
      return {
        ok: true,
        message: already
          ? "提醒已建立；現價已達提醒價，先標記為已觸發，價格回到區間內後再穿越才會通知"
          : "提醒已建立，盤中每 15 分鐘檢查，觸發時主動通知",
      };
    },
  }),

  addReferenceAlerts: defineAction({
    description:
      "Creates the default four alert levels (-10% / -20% / 回到基準 / +15%) for a watchlist stock without a holding cost, using the latest MIS quote as the fixed reference price. Existing reference levels for the symbol are not duplicated.",
    request: z.object({ symbol: z.string().min(1).max(12) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      if (!NAME_BY_SYMBOL.has(args.symbol)) {
        return { ok: false, message: `${args.symbol} 不在觀察名單` };
      }
      const quotes = await latestQuoteBySymbol(ctx);
      const quote = quotes.get(args.symbol);
      const reference = quote?.latest ?? null;
      if (reference == null) {
        return {
          ok: false,
          message: `${args.symbol} 查不到最新報價，無法以現價為基準建立提醒`,
        };
      }
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.priceAlerts)
        .where(eq(schema.priceAlerts.symbol, args.symbol));
      const have = new Set(
        existing
          .filter((a) => a.kind === "reference_pct")
          .map((a) => a.pct),
      );
      let created = 0;
      for (const level of AI_DEFAULT_ALERT_LEVELS) {
        if (have.has(level.pct)) continue;
        const target = round2(reference * (1 + level.pct / 100));
        const already = alertConditionMet(level.direction, reference, target);
        await db.insert(schema.priceAlerts).values({
          symbol: args.symbol,
          name: NAME_BY_SYMBOL.get(args.symbol) ?? args.symbol,
          kind: "reference_pct",
          direction: level.direction,
          pct: level.pct,
          referencePrice: reference,
          label: level.label.replace("成本", "基準價"),
          state: already ? "triggered" : "armed",
          lastPrice: reference,
        });
        created += 1;
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        message:
          created > 0
            ? `已以基準價 ${reference}（${quote?.tradeDate ?? ""} ${quote?.sourceLabel ?? "證交所 MIS"}）建立 ${created} 段提醒`
            : "此檔已有基準價四段提醒，未重複建立",
      };
    },
  }),

  updatePriceAlert: defineAction({
    description:
      "Enables/disables a price alert, renames it, or changes a custom alert's absolute target price. Cost-relative and reference-relative levels keep their percentage rule.",
    request: z.object({
      id: z.number().int().positive(),
      enabled: z.boolean().optional(),
      label: z.string().max(60).optional(),
      targetPrice: z.number().positive().max(1000000).optional(),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.priceAlerts)
        .where(eq(schema.priceAlerts.id, args.id))
        .limit(1);
      const alert = rows[0];
      if (!alert) return { ok: false, message: "找不到這則提醒" };
      await db
        .update(schema.priceAlerts)
        .set({
          ...(args.enabled != null
            ? { enabled: args.enabled ? 1 : 0 }
            : {}),
          ...(args.label != null ? { label: args.label } : {}),
          ...(args.targetPrice != null && alert.kind === "custom"
            ? { targetPrice: args.targetPrice }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(schema.priceAlerts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, message: "提醒已更新" };
    },
  }),

  deletePriceAlert: defineAction({
    description:
      "Deletes one price alert level. Its past trigger events stay in the log.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.priceAlerts)
        .where(eq(schema.priceAlerts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, message: "提醒已刪除（觸發紀錄保留）" };
    },
  }),

  rearmPriceAlert: defineAction({
    description:
      "Manually re-arms a triggered price alert so the next check can fire it again even without the automatic 0.5% recovery.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.priceAlerts)
        .set({ state: "armed", updatedAt: new Date() })
        .where(eq(schema.priceAlerts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, message: "提醒已重新啟用，下次檢查若仍達價會再次通知" };
    },
  }),

  checkPriceAlerts: defineAction({
    description:
      "Intraday 到價提醒 monitor: refreshes quotes (TWSE MIS first, Yahoo Finance fallback, same freshness gate as refreshQuote) and checks every enabled alert level, firing each fresh crossing once (armed/triggered latch with 0.5% recovery re-arm, so the same trigger never notifies twice) and proactively dispatching the notification to the user's agent. Intraday a stale anchor quote refuses the check with the reason — no alert fires or re-arms on old prices. Scheduled every 15 minutes; outside weekday 09:00-13:35 Taipei it returns without checking unless force is set (manual check may judge the latest stored close and reports its quote date).",
    request: z.object({
      force: z.boolean().optional(),
      notify: z.boolean().optional(),
    }),
    response: checkAlertsResponse,
    async handler(ctx, args) {
      return checkPriceAlerts(ctx, {
        force: args.force ?? false,
        notify: args.notify ?? true,
      });
    },
  }),

  getAiJudgments: defineAction({
    description:
      "Reads stored 每日 AI 綜合研判 reports （盤前 / 盤後復盤 / 週五準確率週報）: the history list plus the selected report with market tiles （加權 / 櫃買 / 美股 / 費半 / 美元兌台幣 / 台指期夜盤， each dated and sourced), MOPS news, per-stock 跡象 and 今日觀察價位， prediction-ledger summary and today's alert triggers. Read-only.",
    request: z.object({
      phase: z.enum(["pre", "post", "weekly"]).optional(),
      date: z.string().max(10).optional(),
    }),
    response: aiJudgmentsResponse,
    async handler(ctx, args) {
      return loadAiJudgments(ctx, args.phase, args.date);
    },
  }),

  generateAiJudgment: defineAction({
    description:
      "Generates one 每日 AI 綜合研判 (phase pre = 盤前研判 with the immutable prediction-ledger write before the open; post = 盤後復盤 with prediction grading; weekly = 週五準確率週報） from TWSE/TPEx official data, TAIFEX night futures, Yahoo international indices and USD/TWD, MOPS announcements and the five-factor signals; the AI summary is number-checked against deterministic facts and falls back to the fact draft on failure. Scheduled runs pass notify=true to proactively relay the judgment to the user. 非投資建議.",
    request: z.object({
      phase: z.enum(["pre", "post", "weekly"]),
      notify: z.boolean().optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      date: z.string(),
    }),
    async handler(ctx, args) {
      return generateAiJudgment(ctx, args.phase, {
        notify: args.notify ?? false,
      });
    },
  }),

  getAiLedger: defineAction({
    description:
      "自我檢討機制 read: the immutable pre-market prediction ledger with grades (direction outcome requiring >0.3% amplitude, range hit, T+1/T+5 follow-through), rolling 20/60-session hit rates, confidence calibration buckets, per-direction hit rates, pending systematic-bias adjustment proposals, and the active model parameters/version. Read-only.",
    request: z.object({}),
    response: aiLedgerResponse,
    async handler(ctx) {
      return loadAiLedger(ctx);
    },
  }),

  gradeAiPredictions: defineAction({
    description:
      "Grades prediction-ledger rows whose target session has a final close (stored MIS closes filled by TWSE daily bars): direction hit requires |move| > 0.3%, plus expected-range hit and T+1/T+5 follow-through as those closes arrive. Prediction rows themselves are never modified. Also raises systematic-bias adjustment proposals when the disclosed thresholds are met; proposals apply only after user approval.",
    request: z.object({}),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      graded: z.number(),
      updated: z.number(),
    }),
    async handler(ctx) {
      const r = await gradeAiPredictions(ctx);
      ctx.invalidateQueries();
      return { ok: true, message: r.note, graded: r.graded, updated: r.updated };
    },
  }),

  decideAiProposal: defineAction({
    description:
      "Approves or rejects one systematic-bias adjustment proposal. Approval is the only path that changes the five-factor model parameters (weights/thresholds/range width/confidence cap) and bumps the model version; past ledger rows keep the version they were written under.",
    request: z.object({
      id: z.number().int().positive(),
      approve: z.boolean(),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.aiAdjustmentProposals)
        .where(eq(schema.aiAdjustmentProposals.id, args.id))
        .limit(1);
      const proposal = rows[0];
      if (!proposal) return { ok: false, message: "找不到這項提案" };
      if (proposal.status !== "pending") {
        return { ok: false, message: "這項提案已處理過" };
      }
      if (args.approve) {
        let patch: Record<string, unknown> = {};
        try {
          patch = JSON.parse(proposal.payloadJson) as Record<
            string,
            unknown
          >;
        } catch {
          patch = {};
        }
        const state = await loadAiModelState(ctx);
        const num = (v: unknown) =>
          typeof v === "number" && Number.isFinite(v) ? v : undefined;
        await saveAiModelState(ctx, {
          version: state.version + 1,
          upThreshold: num(patch.upThreshold),
          downThreshold: num(patch.downThreshold),
          rangeK: num(patch.rangeK),
          confidenceCap: num(patch.confidenceCap),
        });
        aiSignalsCache.current = null;
      }
      await db
        .update(schema.aiAdjustmentProposals)
        .set({
          status: args.approve ? "approved" : "rejected",
          decidedAt: new Date(),
        })
        .where(eq(schema.aiAdjustmentProposals.id, args.id));
      ctx.invalidateQueries();
      return {
        ok: true,
        message: args.approve
          ? "提案已核准並套用，模型版本已更新（舊預測帳本不回溯修改）"
          : "提案已否決，模型參數不變",
      };
    },
  }),

  setAiJudgmentNotify: defineAction({
    description:
      "Turns proactive relay of scheduled 盤前 / 盤後 / 週報 judgments to the user on or off. Price-alert trigger notifications are separate and always dispatched.",
    request: z.object({ enabled: z.boolean() }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await saveAiModelState(ctx, { judgmentNotify: args.enabled });
      ctx.invalidateQueries();
      return {
        ok: true,
        message: args.enabled
          ? "研判主動通知已開啟（盤前／盤後／週五週報）"
          : "研判主動通知已關閉（研判仍會產生並存在 AI研判頁；到價提醒通知不受影響）",
      };
    },
  }),
} satisfies ActionsModule;
