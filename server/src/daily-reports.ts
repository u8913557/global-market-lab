import {
  type Ctx,
  z,
} from "./runtime";
import * as schema from "./schema";
import { computeMethodTrials } from "./market-method-trials";
import { computePredictionPreview } from "./market-prediction-preview";
import { computeSectorRotation } from "./market-sector-rotation";
import { dirText, fetchHoldingsNewsItems, fetchTaifexFutures } from "./market-report-inputs";
import { loadSharedMarketSnapshot } from "./market-market-snapshot";
import {
  round2,
} from "./shared-market-runtime";
import {
  loadMethodParams,
} from "./shared-model-params";
import {
  type HoldingsNewsItem,
} from "./shared-focus-market";
import {
  desc,
  eq,
  isNull,
} from "drizzle-orm";
import {
  nextSessionDate,
} from "./trading-calendar";
import {
  METHOD_KEYS,
  comparison,
  labels as methodNames,
  type MethodKey,
  weeklyReport,
} from "./strategy-registry";
import {
  fmtNum,
  fmtSignedPct,
  fridayOfWeek,
  type MethodTrials,
} from "./shared-prediction-engine";

const reportPredictionOut = z.object({
  method: z.string(),
  label: z.string(),
  probability: z.number().nullable(),
  direction: z.string(),
  // 定案鎖定 / 初估鎖定 / 即時試算 / 最新鎖定 / 無盤前預測 / 待更新
  status: z.string(),
  basis: z.string(),
});
const reportVerifyOut = z.object({
  label: z.string(),
  targetDate: z.string(),
  direction: z.string(),
  probability: z.number().nullable(),
  actualChangePct: z.number().nullable(),
  outcome: z.enum(["right", "wrong", "unclear"]).nullable(),
});
const reportSectorOut = z.object({
  name: z.string(),
  chg1d: z.number().nullable(),
  rs20: z.number().nullable(),
  leaderName: z.string().nullable(),
  leaderPct: z.number().nullable(),
});
const reportNewsItemOut = z.object({
  date: z.string(),
  code: z.string(),
  name: z.string(),
  subject: z.string(),
  sentiment: z.enum(["positive", "neutral", "negative"]).nullable(),
  // -100 (very negative) .. +100 (very positive); null when unscored.
  score: z.number().nullable(),
  reason: z.string(),
});
// AI status of a stored report: whether the latest generation's
// inference call succeeded (ok), whether the displayed headline /
// summary were preserved from an earlier successful generation
// because the latest attempt failed (preserved), when the displayed
// summary was produced (summaryAt), and the most recent failed
// attempt's time + error (lastFailureAt / lastFailureError).
const reportAiStatusOut = z.object({
  ok: z.boolean(),
  preserved: z.boolean(),
  summaryAt: z.string().nullable(),
  lastFailureAt: z.string().nullable(),
  lastFailureError: z.string().nullable(),
});
type ReportAiStatus = z.infer<typeof reportAiStatusOut>;

const dailyReportOut = z.object({
  date: z.string(),
  headline: z.string(),
  summary: z.string(),
  generatedAt: z.string(),
  aiOk: z.boolean(),
  aiStatus: reportAiStatusOut,
  market: z.object({
    asOfDate: z.string(),
    taiexClose: z.number().nullable(),
    taiexChangePct: z.number().nullable(),
    taiexChangePoints: z.number().nullable(),
    tradeValueYi: z.number().nullable(),
    txNight: z
      .object({
        month: z.string(),
        last: z.number().nullable(),
        settle: z.number().nullable(),
        pct: z.number().nullable(),
        // Night-leg provenance; optional so reports stored before
        // 2026-12-22 (report-row only) still parse.
        source: z.string().nullable().optional(),
        label: z.string().nullable().optional(),
        quoteTime: z.string().nullable().optional(),
        // Why the night leg is a fallback or missing (stale /
        // source failure), stated on the tile instead of a bare
        // 無資料. Optional for reports stored before 2026-12-24.
        note: z.string().nullable().optional(),
        // Shared-snapshot stale flag: the value is the previous
        // completed night, shown labelled, never scored.
        stale: z.boolean().optional(),
      })
      .nullable(),
    tsmcFut: z
      .object({
        month: z.string(),
        dayLast: z.number().nullable(),
        daySettle: z.number().nullable(),
        nightLast: z.number().nullable(),
        nightPct: z.number().nullable(),
        nightLabel: z.string().nullable().optional(),
        nightNote: z.string().nullable().optional(),
        nightStale: z.boolean().optional(),
      })
      .nullable(),
    // The shared market snapshot this report's market section was
    // frozen from (same copy 作戰室/方法1 read at generation time).
    snapshotAt: z.string().nullable().optional(),
    // International indices' latest sessions at generation time
    // (US majors overnight + KOSPI / Nikkei 225). Optional: reports
    // stored before this field existed simply omit it.
    intl: z
      .array(
        z.object({
          name: z.string(),
          group: z.enum(["us", "asia"]),
          date: z.string(),
          close: z.number(),
          changePct: z.number(),
        }),
      )
      .nullable()
      .optional(),
    // Text summary of the international markets (US / Asia
    // sections) saved in some older report snapshots that carry
    // no per-index `intl` rows. Optional and read-only: nothing
    // writes it any more, but the output schema must not strip
    // it, or those old reports lose the section entirely. The
    // stored shape is a list of titled sections; the object and
    // plain-string forms are accepted too so a legacy snapshot
    // can never fail validation over this field alone.
    intlSummary: z
      .union([
        z.array(
          z.object({
            title: z.string().optional(),
            label: z.string().optional(),
            group: z.string().optional(),
            summary: z.string().optional(),
            text: z.string().optional(),
            body: z.string().optional(),
          }),
        ),
        z.object({
          us: z.string().optional(),
          asia: z.string().optional(),
        }),
        z.string(),
      ])
      .nullable()
      .optional(),
  }),
  predictions: z.array(reportPredictionOut),
  yesterday: z.array(reportVerifyOut),
  sectors: z
    .object({
      tradeDate: z.string(),
      strong: z.array(reportSectorOut),
      // Optional: reports stored before 2026-12-11 only saved the
      // strong / turningDown lists; the page labels those payloads.
      turningUp: z.array(reportSectorOut).optional(),
      turningDown: z.array(reportSectorOut),
      weak: z.array(reportSectorOut).optional(),
      counts: z.object({
        strong: z.number(),
        turningUp: z.number(),
        turningDown: z.number(),
        weak: z.number(),
      }),
    })
    .nullable(),
  news: z.object({
    positive: z.number(),
    neutral: z.number(),
    negative: z.number(),
    unscored: z.number(),
    avgScore: z.number().nullable(),
    items: z.array(reportNewsItemOut),
  }),
  mantra: z
    .object({
      date: z.string(),
      close: z.number().nullable(),
      changePct: z.number().nullable(),
      matched: z.string(),
      verdict: z.string(),
    })
    .nullable(),
});

type DailyReport = z.infer<typeof dailyReportOut>;
type DailyReportPayload = Omit<DailyReport, "date" | "headline" | "summary" | "generatedAt">;

export const dailyReportsResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  reports: z.array(
    z.object({
      date: z.string(),
      headline: z.string(),
      generatedAt: z.string(),
    }),
  ),
  selected: dailyReportOut.nullable(),
  // Inference-failure log for the selected report's date, newest
  // first (empty when the AI never failed for that date).
  failures: z.array(
    z.object({
      at: z.string(),
      error: z.string(),
    }),
  ),
});

export const generateReportResponse = z.object({
  ok: z.boolean(),
  message: z.string(),
  date: z.string(),
  generatedAt: z.string().nullable(),
});

const reportInferenceSchema = z.object({
  headline: z.string().max(120),
  summary: z.string().max(3000),
  news: z
    .array(
      z.object({
        index: z.number().int().min(0).max(50),
        sentiment: z.enum(["positive", "neutral", "negative"]),
        score: z.number().min(-100).max(100),
        reason: z.string().max(200),
      }),
    )
    .max(20),
});

function monthLabel(month: string): string {
  // Yahoo WTX& carries no contract month — 近一， never blank.
  return month.length === 6
    ? `${month.slice(0, 4)}/${month.slice(4)}`
    : month || "近一";
}

export async function buildDailyReport(
  ctx: Ctx, expected?: string,
): Promise<{ date: string; generatedAt: Date }> {
  const db = ctx.db<typeof schema>();
  // One shared market snapshot for the whole report market
  // section （指數/期貨/國際）; 方法1 preview below reads the same
  // stored copy, so the report can never freeze a different night
  // than the panel showed at generation time.
  const marketSnapshot = await loadSharedMarketSnapshot();
  const history = marketSnapshot.indexHistory;
  const last = history[history.length - 1];
  if (!last || history.length < 30) {
    throw new Error("大盤歷史資料不足，日報未產生。");
  }
  const prev = history[history.length - 2];
  const changePoints =
    prev != null ? round2(last.close - prev.close) : null;

  const reportGpParams = (await loadMethodParams(ctx)).gp;
  const [preview, futures, rotation, newsRaw, gpRows, methodRows, dayRows] =
    await Promise.all([
      computePredictionPreview(reportGpParams).catch(() => null),
      fetchTaifexFutures().catch(() => ({ tx: null, tsmc: null })),
      computeSectorRotation(ctx).catch(() => null),
      fetchHoldingsNewsItems(ctx).catch(() => [] as HoldingsNewsItem[]),
      db
        .select()
        .from(schema.marketPredictions)
        .orderBy(desc(schema.marketPredictions.date)),
      db
        .select()
        .from(schema.methodPredictions).where(isNull(schema.methodPredictions.dataQuality))
        .orderBy(desc(schema.methodPredictions.date)),
      db.select().from(schema.days).orderBy(desc(schema.days.date)),
    ]);
  const intlData = marketSnapshot.intl;

  const reportDate = nextSessionDate(last.date);
  if (expected && reportDate !== expected) throw new Error("Report session mismatch");

  const gpFor = (kind: "final" | "preliminary") =>
    gpRows.find((r) => r.date === reportDate && r.kind === kind);
  const methodFor = (
    method: typeof comparison[number]["key"],
    kind: "final" | "preliminary",
  ) => methodRows.find((r) => r.date === reportDate && r.method === method && r.kind === kind);

  const predictions: DailyReport["predictions"] = [];
  const gpFinal = gpFor("final");
  const gpPrelim = gpFor("preliminary");
  if (gpFinal) {
    predictions.push({
      method: "gp",
      label: methodNames.gp,
      probability: gpFinal.probability,
      direction: gpFinal.direction,
      status: "定案鎖定",
      basis: gpFinal.basis,
    });
  } else if (gpPrelim) {
    predictions.push({
      method: "gp",
      label: methodNames.gp,
      probability: gpPrelim.probability,
      direction: gpPrelim.direction,
      status: "初估鎖定（定案待 07:30 鎖定）",
      basis: gpPrelim.basis,
    });
  } else if (preview?.ok && preview.probability != null && preview.direction != null) {
    predictions.push({
      method: "gp",
      label: methodNames.gp,
      probability: preview.probability,
      direction: preview.direction,
      status: "即時試算（尚未鎖定）",
      basis: preview.signals
        .map((s) => `${s.name} ${s.value}`)
        .join("；"),
    });
  } else {
    predictions.push({
      method: "gp",
      label: methodNames.gp,
      probability: null,
      direction: "",
      status: "待更新",
      basis: "",
    });
  }

  const latestDay = dayRows[0];
  predictions.push({
    method: "mantra",
    label: methodNames.mantra,
    probability: null,
    direction: "",
    status: "無盤前預測",
    basis: latestDay
      ? `口訣為盤中判斷、收盤驗收，最新判斷為 ${latestDay.date} 的收盤驗收（見下方口訣觀察摘要）。`
      : "尚無每日紀錄。",
  });

  let trials: MethodTrials | null = null;
  for (const {key:method} of comparison) {
    const label = methodNames[method];
    const fin = methodFor(method, "final");
    const pre = methodFor(method, "preliminary");
    const lockedRow = fin ?? pre;
    if (lockedRow) {
      const row = lockedRow;
      predictions.push({
        method,
        label,
        probability: row.probability,
        direction: row.direction,
        status: fin ? "定案鎖定" : "初估鎖定（定案待 07:30 鎖定）",
        basis: row.basis,
      });
      continue;
    }
    if (method === "lstm") {
      predictions.push({method,label,probability:null,direction:"",status:"待更新",basis:""});
      continue;
    }
    if (!trials) {
      const reportParams = await loadMethodParams(ctx);
      trials = await computeMethodTrials(
        reportParams.tech,
        reportParams.arima,
        reportParams.hht,
        reportParams.bbands,
      ).catch(() => null);
    }
    if (trials && trials.asOf !== last.date) trials = null;
    if (method === "hht" && trials?.hht) {
      predictions.push({method,label,probability:trials.hht.probability,direction:trials.hht.direction,status:"即時試算（尚未鎖定）",basis:"HHT 週期分解"});
    } else if (method === "bbands" && trials?.bbands) {
      const b = trials.bbands;
      predictions.push({
        method,
        label,
        probability: b.probability,
        direction: b.direction,
        status: "即時試算（尚未鎖定）",
        basis: `布林帶（${b.period} 日、${b.mult}σ）試算：收盤 ${fmtNum(b.close, 2)}、上軌 ${fmtNum(b.upper, 2)}、中線 ${fmtNum(b.mid, 2)}、下軌 ${fmtNum(b.lower, 2)}，${b.cross === "down" ? "下穿下軌（超賣，預期反彈）" : b.cross === "up" ? "上穿上軌（超買，預期拉回）" : "未穿越軌道（無訊號）"}`,
      });
    } else if (method === "tech" && trials?.tech) {
      const t = trials.tech;
      predictions.push({
        method,
        label,
        probability: t.probability,
        direction: t.direction,
        status: "即時試算（尚未鎖定）",
        basis: `八指標投票（五技術＋三國際）：偏漲 ${t.upVotes} 票、偏跌 ${t.downVotes} 票、中性 ${t.flatVotes} 票（試算）`,
      });
    } else if (method === "arima" && trials?.arima) {
      const a = trials.arima;
      predictions.push({
        method,
        label,
        probability: a.probability,
        direction: a.direction,
        status: "即時試算（尚未鎖定）",
        basis: `${a.order} 試算預測次日收盤 ${fmtNum(a.forecastClose, 2)}（${a.forecastChangePct >= 0 ? "+" : ""}${a.forecastChangePct.toFixed(2)}%）${a.exog ? `；外生變數美股平均 ${fmtSignedPct(a.exog.usMean)}、日韓平均 ${fmtSignedPct(a.exog.asiaMean)}` : ""}`,
      });
    } else {
      predictions.push({
        method,
        label,
        probability: null,
        direction: "",
        status: "待更新",
        basis: "",
      });
    }
  }

  const week = await db.select().from(schema.weeklyPredictions).where(eq(schema.weeklyPredictions.targetWeekEnd, fridayOfWeek(reportDate)));
  predictions.push(weeklyReport(week));
  predictions.sort((a,b) => METHOD_KEYS.indexOf(a.method as MethodKey) - METHOD_KEYS.indexOf(b.method as MethodKey));

  // ---- Yesterday's verification: the most recent graded date -----
  const gradedGp = gpRows.filter((r) => r.outcome != null);
  const gradedMethods = methodRows.filter((r) => r.outcome != null);
  const gradedDates = [...gradedGp, ...gradedMethods]
    .map((r) => r.date)
    .sort();
  const verifyDate = gradedDates.at(-1);
  const yesterday: DailyReport["yesterday"] = [];
  if (verifyDate) {
    for (const r of gradedGp.filter((x) => x.date === verifyDate)) {
      yesterday.push({
        label: `方法1・大盤預測模型（${r.kind === "final" ? "定案" : "初估"}）`,
        targetDate: r.date,
        direction: r.direction,
        probability: r.probability,
        actualChangePct: r.actualChangePct,
        outcome: r.outcome,
      });
    }
    const mLabel: Record<string,string> = methodNames;
    for (const r of gradedMethods.filter((x) => x.date === verifyDate)) {
      yesterday.push({
        label: `${mLabel[r.method] ?? r.method}（${r.kind === "final" ? "定案" : "初估"}）`,
        targetDate: r.date,
        direction: r.direction,
        probability: r.probability,
        actualChangePct: r.actualChangePct,
        outcome: r.outcome,
      });
    }
  }

  // ---- Sector highlights ------------------------------------------
  const sectorList = (category: string) =>
    (rotation?.sectors ?? [])
      .filter((s) => s.category === category)
      .slice(0, 5)
      .map((s) => ({
        name: s.name,
        chg1d: s.chg1d,
        rs20: s.rs20,
        leaderName: s.leader?.name ?? null,
        leaderPct: s.leader?.changePct ?? null,
      }));
  const sectors: DailyReport["sectors"] =
    rotation && rotation.ok
      ? {
          tradeDate: rotation.tradeDate,
          strong: sectorList("strong"),
          turningUp: sectorList("turningUp"),
          turningDown: sectorList("turningDown"),
          weak: sectorList("weak"),
          counts: rotation.counts,
        }
      : null;

  const newsItems = newsRaw.slice(0, 12);
  const mantra: DailyReport["mantra"] = latestDay
    ? {
        date: latestDay.date,
        close: latestDay.close,
        changePct: latestDay.changePct,
        matched: latestDay.matched,
        verdict: latestDay.verdict,
      }
    : null;

  const market: DailyReport["market"] = {
    asOfDate: last.date,
    taiexClose: last.close,
    taiexChangePct: last.changePct,
    taiexChangePoints: changePoints,
    tradeValueYi: preview?.marketStats?.tradeValueYi ?? last.valueYi,
    txNight: futures.tx
      ? {
          month: futures.tx.month,
          last: futures.tx.nightLast,
          settle: futures.tx.daySettle,
          pct: futures.tx.nightPct,
          source: futures.tx.nightSource,
          label: futures.tx.nightLabel,
          quoteTime: futures.tx.nightQuoteTime,
          note: futures.tx.nightNote,
          stale: futures.tx.nightStale,
        }
      : null,
    tsmcFut: futures.tsmc
      ? {
          month: futures.tsmc.month,
          dayLast: futures.tsmc.dayLast,
          daySettle: futures.tsmc.daySettle,
          nightLast: futures.tsmc.nightLast,
          nightPct: futures.tsmc.nightPct,
          nightLabel: futures.tsmc.nightLabel,
          nightNote: futures.tsmc.nightNote,
          nightStale: futures.tsmc.nightStale,
        }
      : null,
    snapshotAt: marketSnapshot.snapshotAt,
    // Display-only indices (費城半導體) are not stored in the
    // report snapshot: the user asked for card display only, and
    // the report's one-line group summary counts its rows.
    intl:
      intlData.length > 0
        ? intlData
            .filter((d) => !d.def.displayOnly)
            .map((d) => {
              const day = d.days[d.days.length - 1];
              return day
                ? {
                    name: d.def.name,
                    group: d.def.group,
                    date: day.date,
                    close: day.close,
                    changePct: day.changePct,
                  }
                : null;
            })
            .filter((x): x is NonNullable<typeof x> => x != null)
        : null,
  };

  // ---- Existing same-day row (read BEFORE the AI call) -----------
  // A failed regeneration must not erase a same-day report that
  // already holds a successful AI headline/summary: when the AI does
  // not respond, the prior headline, summary and news scores are
  // preserved below and the failure is logged instead.
  const existingRows = await db
    .select()
    .from(schema.dailyReports)
    .where(eq(schema.dailyReports.date, reportDate))
    .limit(1);
  const existingRow = existingRows[0] ?? null;
  let existingPayload: (DailyReportPayload & { aiStatus?: ReportAiStatus }) | null =
    null;
  if (existingRow) {
    try {
      existingPayload = JSON.parse(existingRow.payload) as
        | (DailyReportPayload & { aiStatus?: ReportAiStatus })
        | null;
    } catch {
      existingPayload = null;
    }
  }
  const existingHasSummary =
    existingRow != null && existingRow.summary.trim() !== "";

  // ---- AI: news sentiment + headline + market summary -------------
  let aiOk = false;
  let aiError: string | null = null;
  let headline = "";
  let summary = "";
  const scored = new Map<
    number,
    { sentiment: "positive" | "neutral" | "negative"; score: number; reason: string }
  >();
  try {
    const predLines = predictions
      .map(
        (p) =>
          `- ${p.label}：${p.probability != null ? `上漲機率 ${p.probability.toFixed(1)}%・${dirText(p.direction)}` : p.status}（${p.status}）`,
      )
      .join("\n");
    const verifyLines =
      yesterday.length > 0
        ? yesterday
            .map(
              (v) =>
                `- ${v.label}（目標日 ${v.targetDate}）：預測${dirText(v.direction)}，實際 ${v.actualChangePct != null ? `${v.actualChangePct >= 0 ? "+" : ""}${v.actualChangePct.toFixed(2)}%` : "—"}，驗收${v.outcome === "right" ? "方向對" : v.outcome === "wrong" ? "方向錯" : "未明確判定"}`,
            )
            .join("\n")
        : "（尚無已驗收的鎖定紀錄）";
    const sectorText = sectors
      ? `強勢類股：${sectors.strong.map((s) => s.name).join("、") || "無"}；轉弱類股：${sectors.turningDown.map((s) => s.name).join("、") || "無"}（強勢 ${sectors.counts.strong}、轉強 ${sectors.counts.turningUp}、轉弱 ${sectors.counts.turningDown}、弱勢 ${sectors.counts.weak}）`
      : "板塊輪動資料未取得";
    const newsText =
      newsItems.length > 0
        ? newsItems
            .map((n, i) => `${i}. [${n.code} ${n.name}] ${n.subject}（${n.date}）`)
            .join("\n")
        : "（最近一期重大訊息中無持股相關公告）";
    const prompt = `你是台股市場日報的編輯。請根據下列 ${reportDate} 日報的全部數據，完成三件事，全程使用繁體中文：
1. headline：一句不超過 40 字的今日標題，點出盤勢與預測共識。
2. summary：300 到 600 字的市場總結，只寫解讀，不重述數字：依序談夜盤／台積電期貨指向、美股隔夜與日韓指數指向、各方法對今日的看法與共識或分歧、昨日驗收結果、板塊輪動亮點、持股新聞情緒、今日開盤前的觀察重點。收盤點數、漲跌幅、機率、情緒分數等具體數字已在日報下方各節完整列出，總結裡不要再抄寫這些數字，只引用方向與結論（例如「夜盤偏多」「各法共識偏漲」「昨日全數命中」）。上述每個主題各成一段，段與段之間以換行分隔，不要把所有主題擠在同一段。只能使用下列數據，不得編造任何數字或事件，不得給買賣建議。
3. news：逐條評斷持股相關公告的情緒（positive／neutral／negative）、分數（-100 最負面到 +100 最正面）與一句理由；index 對應下方新聞編號。沒有新聞時回傳空陣列。

市場總覽：加權指數 ${market.asOfDate} 收盤 ${last.close.toLocaleString("en-US")}（${last.changePct >= 0 ? "+" : ""}${last.changePct.toFixed(2)}%）；台指期夜盤 ${market.txNight?.last != null ? `${monthLabel(market.txNight.month)} 收 ${market.txNight.last}，較前一交易日日盤結算 ${market.txNight.pct != null ? `${market.txNight.pct >= 0 ? "+" : ""}${market.txNight.pct.toFixed(2)}%` : "—"}${market.txNight.label ? `（${market.txNight.label}）` : ""}${market.txNight.stale ? "（上一完成節夜盤，最新一節未取得，不計入判讀）" : ""}` : `未取得${market.txNight?.note ? `（${market.txNight.note}）` : ""}`}；台積電期貨 ${market.tsmcFut ? `${monthLabel(market.tsmcFut.month)} 日盤收 ${market.tsmcFut.dayLast ?? "—"}、夜盤 ${market.tsmcFut.nightLast ?? "—"}（${market.tsmcFut.nightPct != null ? `${market.tsmcFut.nightPct >= 0 ? "+" : ""}${market.tsmcFut.nightPct.toFixed(2)}%` : "—"}）` : "未取得"}；國際指數 ${market.intl && market.intl.length > 0 ? market.intl.map((i) => `${i.name} ${i.changePct >= 0 ? "+" : ""}${i.changePct.toFixed(2)}%（${i.date}）`).join("、") : "未取得"}。
今日各方法預測（目標日 ${reportDate}）：
${predLines}
昨日驗收：
${verifyLines}
板塊輪動（${sectors?.tradeDate ?? ""}）：${sectorText}
口訣觀察：${mantra ? `${mantra.date} 收盤 ${mantra.changePct != null ? `${mantra.changePct >= 0 ? "+" : ""}${mantra.changePct.toFixed(2)}%` : "—"}；情境判斷：${mantra.matched}；收盤驗收：${mantra.verdict}` : "尚無每日紀錄"}
持股相關公告（公開資訊觀測站重大訊息，目前持股）：
${newsText}`;
    const result = await ctx.inference.complete(prompt, {
      schema: reportInferenceSchema,
    });
    headline = result.headline.trim();
    summary = result.summary.trim();
    for (const n of result.news) {
      if (n.index >= 0 && n.index < newsItems.length) {
        scored.set(n.index, {
          sentiment: n.sentiment,
          score: Math.round(n.score),
          reason: n.reason.trim(),
        });
      }
    }
    aiOk = true;
  } catch (err) {
    // AI unavailable this run: the report still stores every data
    // section; the error is captured so the failed attempt is logged
    // (daily_report_ai_failures) and shown on the page — and when a
    // prior successful summary exists for this date it is preserved
    // below instead of being overwritten with empty text.
    aiOk = false;
    aiError = (err instanceof Error ? err.message : String(err)).slice(
      0,
      500,
    );
  }
  if (aiOk && summary.trim() === "") {
    // The AI responded but produced no usable summary: treat it as
    // a failed attempt (logged, prior summary preserved) rather
    // than storing an empty summary as if it were a success.
    aiOk = false;
    aiError = "AI 回傳的標題／總結為空白";
  }

  const items: DailyReport["news"]["items"] = newsItems.map((n, i) => {
    const s = scored.get(i);
    return {
      date: n.date,
      code: n.code,
      name: n.name,
      subject: n.subject,
      sentiment: s?.sentiment ?? null,
      score: s?.score ?? null,
      reason: s?.reason ?? "",
    };
  });
  const scoredItems = items.filter((i) => i.score != null);
  let newsSection: DailyReport["news"] = {
    positive: items.filter((i) => i.sentiment === "positive").length,
    neutral: items.filter((i) => i.sentiment === "neutral").length,
    negative: items.filter((i) => i.sentiment === "negative").length,
    unscored: items.filter((i) => i.sentiment == null).length,
    avgScore:
      scoredItems.length > 0
        ? Math.round(
            (scoredItems.reduce((s, i) => s + (i.score ?? 0), 0) /
              scoredItems.length) *
              10,
          ) / 10
        : null,
    items,
  };

  // ---- Failure handling: log the attempt, preserve prior AI text --
  const now = new Date();
  let finalHeadline = headline;
  let finalSummary = summary;
  let preserved = false;
  let summaryAt: string | null = aiOk ? now.toISOString() : null;
  if (!aiOk) {
    try {
      await db.insert(schema.dailyReportAiFailures).values({
        reportDate,
        attemptedAt: now,
        error: aiError ?? "AI 推論失敗（無錯誤訊息）",
      });
    } catch {
      // The failure log must never break report generation itself.
    }
    if (existingRow && existingHasSummary) {
      // Preserve the last successful AI output for this date: the
      // headline/summary columns keep the prior text and the prior
      // AI news scores stay as they were; only the data sections
      // refresh. Nothing here is hand-written — the preserved text
      // is the earlier AI generation, labeled as such on the page.
      preserved = true;
      finalHeadline = existingRow.headline;
      finalSummary = existingRow.summary;
      summaryAt =
        existingPayload?.aiStatus?.summaryAt ??
        existingRow.generatedAt.toISOString();
      if (existingPayload?.news) newsSection = existingPayload.news;
    }
  }
  const aiStatus: ReportAiStatus = {
    ok: aiOk,
    preserved,
    summaryAt,
    lastFailureAt: aiOk
      ? (existingPayload?.aiStatus?.lastFailureAt ?? null)
      : now.toISOString(),
    lastFailureError: aiOk
      ? (existingPayload?.aiStatus?.lastFailureError ?? null)
      : (aiError ?? "AI 推論失敗（無錯誤訊息）"),
  };

  const payload: DailyReportPayload = {
    aiOk,
    aiStatus,
    market,
    predictions,
    yesterday,
    sectors,
    news: newsSection,
    mantra,
  };

  if (existingRow) {
    await db
      .update(schema.dailyReports)
      .set({
        headline: finalHeadline,
        summary: finalSummary,
        payload: JSON.stringify(payload),
        generatedAt: now,
      })
      .where(eq(schema.dailyReports.date, reportDate));
  } else {
    await db.insert(schema.dailyReports).values({
      date: reportDate,
      headline: finalHeadline,
      summary: finalSummary,
      payload: JSON.stringify(payload),
      generatedAt: now,
    });
  }
  return { date: reportDate, generatedAt: now };
}

export function toDailyReportOut(
  row: typeof schema.dailyReports.$inferSelect,
): DailyReport | null {
  try {
    const payload = JSON.parse(row.payload) as DailyReportPayload & {
      aiStatus?: ReportAiStatus;
    };
    // Payloads stored before aiStatus existed are backfilled from
    // what the row itself proves: aiOk as stored, and the row's own
    // generatedAt as the summary's production time when a summary
    // is present. No failure history is invented for old rows.
    const aiStatus: ReportAiStatus = payload.aiStatus ?? {
      ok: payload.aiOk ?? false,
      preserved: false,
      summaryAt: row.summary.trim()
        ? row.generatedAt.toISOString()
        : null,
      lastFailureAt: null,
      lastFailureError: null,
    };
    return {
      date: row.date,
      headline: row.headline,
      summary: row.summary,
      generatedAt: row.generatedAt.toISOString(),
      ...payload,
      aiStatus,
    };
  } catch {
    return null;
  }
}
