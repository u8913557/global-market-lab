import { quoteCodes } from "./services/universe";
import { type Ctx, z } from "./runtime";
import {
  QUOTE_SOURCE_LABEL,
  describeFetchError,
  fetchTwseQuotes,
  fetchYahooQuotes,
  fetchedAnchor,
  fmtQuoteNum,
  judgeQuoteFreshness,
  latestIndexQuoteRow,
  latestQuoteBySymbol,
  loadQuoteHealth,
  loadQuoteRefreshState,
  makeQuoteHealth,
  preferredQuoteRow,
  prevCloseMismatch,
  pruneQuoteSnapshots,
  quoteAnchor,
  quoteOut,
  quoteRefreshMessage,
  quoteTimestampMs,
  quotesAreFinalAndCurrent,
  round2,
  storedPriorSession,
  summarizeBatchFailures,
  taipeiNowParts,
  type FetchedQuote,
  type QuoteHealth,
} from "./shared-market-runtime";
import { fetchIndexHistory } from "./market-index-history";
import * as schema from "./schema";
import { sql } from "drizzle-orm";

/** Cross-check one adopted index row's prevClose against the prior
 *  session's close, correcting it in place when it disagrees.
 *  Returns a disclosure note for the refresh message, or null when
 *  the baseline already agrees (the common case — no FMTQIK fetch
 *  is made then). */
async function validateIndexPrevClose(
  ctx: Ctx,
  row: FetchedQuote,
): Promise<string | null> {
  if (row.symbol !== "t00" && row.symbol !== "o00") return null;
  const label = row.symbol === "t00" ? "加權指數" : "櫃買指數";
  const stored = await storedPriorSession(ctx, row.symbol, row.tradeDate).catch(
    () => null,
  );
  if (
    row.prevClose != null &&
    stored?.close != null &&
    !prevCloseMismatch(row.prevClose, stored.close)
  ) {
    return null;
  }
  if (row.prevClose == null && stored?.close != null) {
    row.prevClose = stored.close;
    return `${label}昨收基準未回報，已以本地存檔 ${stored.date} 收盤 ${fmtQuoteNum(stored.close)} 補上計算漲跌`;
  }
  // Mismatch against the stored close, or no stored final close to
  // check against: adjudicate the TAIEX baseline with the official
  // FMTQIK prior close. FMTQIK is only trusted when it is not
  // behind the sessions already stored locally (a truncated month
  // table ends weeks back — the 2026-11-30 incident) and the prior
  // session sits within a long-holiday gap of this row's date.
  let baseline: { close: number; label: string } | null = null;
  if (row.symbol === "t00") {
    try {
      const history = await fetchIndexHistory(2);
      const prior = [...history]
        .reverse()
        .find((d) => d.date < row.tradeDate);
      const gapDays = prior
        ? (Date.parse(`${row.tradeDate}T00:00:00Z`) -
            Date.parse(`${prior.date}T00:00:00Z`)) /
          86400000
        : Number.POSITIVE_INFINITY;
      if (
        prior &&
        prior.close > 0 &&
        gapDays <= 12 &&
        (!stored || prior.date >= stored.date)
      ) {
        baseline = {
          close: round2(prior.close),
          label: `證交所 FMTQIK ${prior.date} 官方收盤`,
        };
      }
    } catch {
      // Fall through to the stored baseline below.
    }
  }
  if (!baseline && stored?.close != null) {
    baseline = {
      close: stored.close,
      label: `本地存檔 ${stored.date} 收盤`,
    };
  }
  if (!baseline) {
    return row.prevClose != null && row.source === "yahoo"
      ? `${label}昨收基準（Yahoo Finance ${fmtQuoteNum(row.prevClose)}）無官方對照可校驗（FMTQIK／本地存檔前一交易日收盤皆缺），漲跌請留意`
      : null;
  }
  if (row.prevClose == null) {
    row.prevClose = baseline.close;
    return `${label}昨收基準未回報，已以${baseline.label} ${fmtQuoteNum(baseline.close)} 補上計算漲跌`;
  }
  if (!prevCloseMismatch(row.prevClose, baseline.close)) return null;
  const reported = row.prevClose;
  row.prevClose = baseline.close;
  return `${label}昨收基準校驗：${QUOTE_SOURCE_LABEL[row.source]} 回報 ${fmtQuoteNum(reported)} 與${baseline.label} ${fmtQuoteNum(baseline.close)} 不符，已改以 ${fmtQuoteNum(baseline.close)} 計算漲跌`;
}

export async function doRefreshQuote(
  ctx: Ctx,
  opts: {
    force?: boolean;
    // Diagnostic-only switches (diagnoseQuoteRefresh): simulate a
    // source outage and/or run without writing rows or state.
    simulateTwseFailure?: boolean;
    simulateYahooFailure?: boolean;
    dryRun?: boolean;
  } = {},
): Promise<{
  ok: boolean;
  message: string;
  quote: z.infer<typeof quoteOut> | null;
  quoteHealth: QuoteHealth;
}> {
  const db = ctx.db<typeof schema>();
  const attemptAt = new Date();
  const now = taipeiNowParts();
  // Local reuse: the stored quotes already hold the final close of
  // the latest completed session and judge fresh — refetching
  // would return the identical numbers. A stale verdict falls
  // through to a real fetch (e.g. a weekday holiday evening, where
  // the fetch itself is what proves the holiday).
  if (!opts.force && !opts.dryRun) {
    const stored = await latestIndexQuoteRow(ctx).catch(() => null);
    if (stored && quotesAreFinalAndCurrent(stored, now)) {
      const health = await loadQuoteHealth(ctx);
      if (!health.stale) {
        const bySymbol = await latestQuoteBySymbol(ctx);
        // 昨收基準校驗：never reuse a stored t00 row whose
        // prevClose disagrees with the stored prior-session close
        // (2026-12-23 Yahoo ^TWII baseline) — fall through to a
        // real fetch, which corrects it via MIS preference /
        // validateIndexPrevClose instead of serving the wrong
        // change from cache all evening.
        const storedIndex = bySymbol.get("t00");
        let baselineOk = true;
        if (storedIndex?.prevClose != null) {
          const prior = await storedPriorSession(
            ctx,
            "t00",
            storedIndex.tradeDate,
          ).catch(() => null);
          if (
            prior?.close != null &&
            prevCloseMismatch(storedIndex.prevClose, prior.close)
          ) {
            baselineOk = false;
          }
        }
        if (baselineOk) {
          return {
            ok: true,
            message: `報價已是 ${health.tradeDate ?? stored.tradeDate} ${health.tradeTime ?? stored.tradeTime}（${health.sourceLabel}，${health.sessionLabel}），沿用本地快取，未重新抓取`,
            quote: bySymbol.get("0050") ?? null,
            quoteHealth: health,
          };
        }
      }
    }
  }

  const codes = quoteCodes(ctx);
  const twse = opts.simulateTwseFailure
    ? {
        rows: [] as FetchedQuote[],
        failures: ["（模擬）證交所 MIS 不可用"],
        responded: false,
        skippedNoPrice: 0,
      }
    : await fetchTwseQuotes(codes);
  const twseAnchor = fetchedAnchor(twse.rows);
  const twseFreshness = judgeQuoteFreshness(twseAnchor, now, {
    respondedAfterCloseToday:
      twse.responded && now.minutes >= 13 * 60 + 35 && now.dow >= 1 && now.dow <= 5,
  });
  // Symbols the MIS leg did not deliver (failed batch or no
  // price): even when the anchor is fresh, those symbols fall
  // back to Yahoo individually instead of silently keeping an
  // old stored row. o00 has no Yahoo ticker.
  const expectedSymbols = [
    "t00",
    "o00",
    ...codes,
  ];
  const twseSymbols = new Set(twse.rows.map((r) => r.symbol));
  const missingFromTwse = expectedSymbols.filter(
    (symbol) => !twseSymbols.has(symbol),
  );
  const anchorNeedsYahoo =
    twse.rows.length === 0 || twseAnchor == null || twseFreshness.stale;
  const needYahoo = anchorNeedsYahoo || missingFromTwse.length > 0;
  const yahoo = !needYahoo
    ? { rows: [] as FetchedQuote[], failures: [] as string[], responded: false }
    : opts.simulateYahooFailure
      ? {
          rows: [] as FetchedQuote[],
          failures: ["（模擬）Yahoo Finance 不可用"],
          responded: false,
        }
      : await fetchYahooQuotes(
          anchorNeedsYahoo ? expectedSymbols : missingFromTwse,
        );
  const yahooAnchor = fetchedAnchor(yahoo.rows);
  const yahooFreshness = judgeQuoteFreshness(yahooAnchor, now, {
    respondedAfterCloseToday:
      yahoo.responded && now.minutes >= 13 * 60 + 35 && now.dow >= 1 && now.dow <= 5,
  });

  // Adopt per symbol by preferredQuoteRow: newer tradeDate wins;
  // within one session MIS official beats Yahoo unless Yahoo is
  // materially newer (frozen MIS batch). Pure newer-timestamp-wins
  // let Yahoo's seconds-later stamp import its stale ^TWII
  // prevClose on 2026-12-23 (see 昨收基準校驗 note).
  const adoptedBySymbol = new Map<string, FetchedQuote>();
  for (const row of [...twse.rows, ...yahoo.rows]) {
    const existing = adoptedBySymbol.get(row.symbol);
    adoptedBySymbol.set(
      row.symbol,
      existing ? preferredQuoteRow(existing, row) : row,
    );
  }
  const adoptedRows = [...adoptedBySymbol.values()];
  const anchor = fetchedAnchor(adoptedRows);
  const responded = twse.responded || yahoo.responded;
  const freshness = judgeQuoteFreshness(anchor, now, {
    respondedAfterCloseToday:
      responded && now.minutes >= 13 * 60 + 35 && now.dow >= 1 && now.dow <= 5,
  });
  const success = anchor != null && !freshness.stale;

  const failureParts: string[] = [];
  // 昨收基準校驗：index prevClose must equal the prior session's
  // close; a mismatched baseline is corrected on the adopted row
  // before anything is written, and the correction is disclosed
  // in the refresh message / stored failure reason.
  for (const row of adoptedRows) {
    const note = await validateIndexPrevClose(ctx, row).catch(() => null);
    if (note) failureParts.push(note);
  }
  if (twse.failures.length > 0) {
    failureParts.push(
      `證交所 MIS 失敗（${summarizeBatchFailures(twse.failures)}）`,
    );
  } else if (twseAnchor != null && twseFreshness.stale) {
    failureParts.push(
      `證交所 MIS 報價過期（${twseAnchor.tradeDate} ${twseAnchor.tradeTime}：${twseFreshness.reason ?? "未更新"}）`,
    );
  } else if (twse.rows.length > 0 && twseAnchor == null) {
    failureParts.push("證交所 MIS 未回傳加權指數／0050 錨點報價");
  }
  if (needYahoo) {
    if (yahoo.failures.length > 0 && yahoo.rows.length === 0) {
      failureParts.push(`Yahoo Finance 備援失敗（${yahoo.failures.join("；")}）`);
    } else if (yahooAnchor != null && yahooFreshness.stale) {
      failureParts.push(
        `Yahoo Finance 備援報價亦過期（${yahooAnchor.tradeDate} ${yahooAnchor.tradeTime}：${yahooFreshness.reason ?? "延遲行情未更新"}）`,
      );
    } else if (yahoo.failures.length > 0) {
      failureParts.push(`Yahoo Finance 部分未取得（${yahoo.failures.join("；")}）`);
    }
  }
  if (missingFromTwse.length > 0 && twse.rows.length > 0) {
    const adoptedSymbols = new Set(adoptedRows.map((r) => r.symbol));
    const filled = yahoo.rows.filter((r) =>
      missingFromTwse.includes(r.symbol),
    );
    const stillMissing = missingFromTwse.filter(
      (symbol) => !adoptedSymbols.has(symbol),
    );
    if (filled.length > 0) {
      const newest = filled.reduce((a, b) =>
        (quoteTimestampMs(b.tradeDate, b.tradeTime) ?? 0) >
        (quoteTimestampMs(a.tradeDate, a.tradeTime) ?? 0)
          ? b
          : a,
      );
      const newestMs = quoteTimestampMs(newest.tradeDate, newest.tradeTime);
      const fillLagMinutes =
        newestMs != null ? (now.nowMs - newestMs) / 60000 : null;
      const fillStaleNote =
        freshness.sessionState === "intraday" &&
        fillLagMinutes != null &&
        fillLagMinutes > 5
          ? `，落後約 ${Math.round(fillLagMinutes)} 分鐘，該等標的視為過期、不參與判讀/交易`
          : "";
      failureParts.push(
        `${filled.map((r) => r.symbol).join("、")} 已切 Yahoo Finance 補（報價 ${newest.tradeDate} ${newest.tradeTime}，逐檔標來源${fillStaleNote}）`,
      );
    }
    if (stillMissing.length > 0) {
      failureParts.push(
        `${stillMissing.join("、")} 兩來源皆未更新，保留存檔報價，該等標的不參與判讀/交易`,
      );
    }
  }
  const partialNote =
    success && failureParts.length > 0 ? failureParts.join("；") : null;

  const prevState = await loadQuoteRefreshState(ctx);
  const prevSuccessSource =
    prevState?.lastSuccessSource === "yahoo" ||
    prevState?.lastSuccessSource === "twse_mis"
      ? prevState.lastSuccessSource
      : null;

  if (opts.dryRun) {
    const health = makeQuoteHealth({
      anchor: anchor
        ? {
            source: anchor.source,
            tradeDate: anchor.tradeDate,
            tradeTime: anchor.tradeTime,
            fetchedAt: attemptAt.toISOString(),
          }
        : null,
      freshness,
      consecutiveFailures: success
        ? 0
        : (prevState?.consecutiveFailures ?? 0) + 1,
      lastFailureReason: success
        ? partialNote
        : failureParts.join("；") || freshness.reason,
      lastAttemptAt: attemptAt.toISOString(),
      lastSuccessAt: success
        ? attemptAt.toISOString()
        : (prevState?.lastSuccessAt?.toISOString() ?? null),
      lastSuccessSource: success
        ? (anchor?.source ?? prevSuccessSource)
        : prevSuccessSource,
    });
    const bySymbol = await latestQuoteBySymbol(ctx).catch(
      () => new Map<string, z.infer<typeof quoteOut>>(),
    );
    return {
      ok: success,
      message: quoteRefreshMessage({
        success,
        anchor,
        freshness,
        failureParts,
        needYahoo,
        written: 0,
        skippedNoPrice: twse.skippedNoPrice,
        dryRun: true,
      }),
      quote: bySymbol.get("0050") ?? null,
      quoteHealth: health,
    };
  }

  // Write adopted rows, never letting an older payload shadow a
  // fresher stored row for the same symbol. Same-session exception
  // mirroring preferredQuoteRow: an MIS official row may replace a
  // Yahoo row stamped up to 15 minutes later (2026-12-23 t00:
  // Yahoo 13:33:25 with a stale prevClose blocked MIS 13:33:00),
  // but never a materially fresher Yahoo row.
  const storedBySymbol = await latestQuoteBySymbol(ctx);
  const toWrite = adoptedRows.filter((row) => {
    const stored = storedBySymbol.get(row.symbol);
    if (!stored) return true;
    if (row.tradeDate !== stored.tradeDate)
      return row.tradeDate > stored.tradeDate;
    const rowMs = quoteTimestampMs(row.tradeDate, row.tradeTime) ?? 0;
    const storedMs =
      quoteTimestampMs(stored.tradeDate, stored.tradeTime) ?? 0;
    // Dedup (2026-12-23 入庫）: the identical quote (same source,
    // same exchange timestamp, same values) is already stored —
    // re-refreshing must not append another copy. A same-timestamp
    // correction (different values) still writes, as an upsert on
    // the identity unique index below.
    if (
      rowMs === storedMs &&
      row.source === stored.source &&
      row.open === stored.open &&
      row.high === stored.high &&
      row.low === stored.low &&
      row.latest === stored.latest &&
      row.prevClose === stored.prevClose
    ) {
      return false;
    }
    if (rowMs >= storedMs) return true;
    return (
      row.source === "twse_mis" &&
      stored.source === "yahoo" &&
      storedMs - rowMs <= 15 * 60 * 1000
    );
  });
  if (toWrite.length > 0) {
    await db
      .insert(schema.quoteSnapshots)
      .values(
        toWrite.map((row) => ({
          symbol: row.symbol,
          name: row.name,
          tradeDate: row.tradeDate,
          tradeTime: row.tradeTime,
          open: row.open,
          high: row.high,
          low: row.low,
          latest: row.latest,
          prevClose: row.prevClose,
          source: row.source,
          fetchedAt: attemptAt,
        })),
      )
      .onConflictDoUpdate({
        target: [
          schema.quoteSnapshots.symbol,
          schema.quoteSnapshots.tradeDate,
          schema.quoteSnapshots.tradeTime,
          schema.quoteSnapshots.source,
        ],
        set: {
          name: sql.raw("excluded.name"),
          open: sql.raw("excluded.open"),
          high: sql.raw("excluded.high"),
          low: sql.raw("excluded.low"),
          latest: sql.raw("excluded.latest"),
          prevClose: sql.raw("excluded.prev_close"),
          fetchedAt: sql.raw("excluded.fetched_at"),
        },
      });
    await pruneQuoteSnapshots(ctx);
  }

  const bySymbol = await latestQuoteBySymbol(ctx);
  const storedAnchor = quoteAnchor(bySymbol);
  const consecutiveFailures = success
    ? 0
    : (prevState?.consecutiveFailures ?? 0) + 1;
  const lastFailureReason = success
    ? partialNote
    : failureParts.join("；") || freshness.reason;
  await db
    .insert(schema.quoteRefreshState)
    .values({
      id: 1,
      lastSource: anchor?.source ?? prevState?.lastSource ?? null,
      lastSuccessAt: success ? attemptAt : (prevState?.lastSuccessAt ?? null),
      lastSuccessSource: success
        ? (anchor?.source ?? prevSuccessSource)
        : prevSuccessSource,
      lastAttemptAt: attemptAt,
      lastRespondedAt: responded
        ? attemptAt
        : (prevState?.lastRespondedAt ?? null),
      consecutiveFailures,
      lastFailureReason,
      stale: freshness.stale ? 1 : 0,
      staleReason: freshness.reason,
      quoteTradeDate: storedAnchor?.tradeDate ?? anchor?.tradeDate ?? null,
      quoteTradeTime: storedAnchor?.tradeTime ?? anchor?.tradeTime ?? null,
      updatedAt: attemptAt,
    })
    .onConflictDoUpdate({
      target: schema.quoteRefreshState.id,
      set: {
        lastSource: anchor?.source ?? prevState?.lastSource ?? null,
        lastSuccessAt: success
          ? attemptAt
          : (prevState?.lastSuccessAt ?? null),
        lastSuccessSource: success
          ? (anchor?.source ?? prevSuccessSource)
          : prevSuccessSource,
        lastAttemptAt: attemptAt,
        lastRespondedAt: responded
          ? attemptAt
          : (prevState?.lastRespondedAt ?? null),
        consecutiveFailures,
        lastFailureReason,
        stale: freshness.stale ? 1 : 0,
        staleReason: freshness.reason,
        quoteTradeDate: storedAnchor?.tradeDate ?? anchor?.tradeDate ?? null,
        quoteTradeTime: storedAnchor?.tradeTime ?? anchor?.tradeTime ?? null,
        updatedAt: attemptAt,
      },
    })
    .catch((err: unknown) => {
      console.warn(
        `quote_refresh_state save failed: ${describeFetchError(err)}`,
      );
    });

  const health = await loadQuoteHealth(ctx, bySymbol);
  return {
    ok: success,
    message: quoteRefreshMessage({
      success,
      anchor,
      freshness,
      failureParts,
      needYahoo,
      written: toWrite.length,
      skippedNoPrice: twse.skippedNoPrice,
      dryRun: false,
    }),
    quote: bySymbol.get("0050") ?? null,
    quoteHealth: health,
  };
}
