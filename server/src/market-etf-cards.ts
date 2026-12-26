import { type Ctx } from "./runtime";
import {
  etfCardsInflight,
  etfClosesForDate,
  etfDividendHistory,
  isoAddDays,
  isoDiffDays,
  mapPool,
  marketTableData,
  type EtfCards,
  type EtfClosesSnap,
  weeklyKd,
} from "./shared-etf-history";
import {
  fetchEtfBasics,
  fetchOtcDay,
  loadBoardSnapshot,
  saveBoardSnapshot,
} from "./shared-market-boards";
import { ensureCorporateActions } from "./shared-backtest-model";
import * as schema from "./schema";
import { eq } from "drizzle-orm";
import { fetchMisEtfNav, type MisEtfNavRow } from "./shared-fundamentals";
import { loadMarket, round2 } from "./shared-market-runtime";
import { ETF_CATEGORIES, classifyEtf, dividendCadence } from "./etf-categories";

async function computeEtfCards(ctx: Ctx): Promise<EtfCards> {
  const [table, otcTable] = await Promise.all([
    marketTableData(ctx, "listed"),
    marketTableData(ctx, "otc"),
  ]);
  const tradeDate = table.tradeDate;
  // OTC universe comes from the dated TPEx daily table for the
  // same session, not the TPEx OpenAPI quote file: that file is
  // ~5 MB / 13k rows and regularly outruns its fetch timeout, and
  // a timed-out OTC leg used to degrade the whole payload to
  // listed-only (257 rows, no OTC) which then got cached for the
  // day. The dated table also keeps no-trade OTC ETFs (close 0
  // sentinel) so they surface as dormant instead of vanishing.
  // The OpenAPI table remains the fallback when the dated table
  // cannot supply the session.
  let otcRows: Array<{
    code: string;
    name: string;
    market: "otc";
    open: number | null;
    high: number | null;
    low: number | null;
    close: number;
    change: number;
    changePct: number;
    volume: number;
    value: number;
  }> = [];
  if (tradeDate) {
    const otcDay = await fetchOtcDay(tradeDate, {
      keepNoCloseEtf: true,
    }).catch(() => null);
    if (otcDay) {
      otcRows = [...otcDay.entries()]
        .filter(([code]) => code.startsWith("00"))
        .map(([code, st]) => ({
          code,
          name: st.name || code,
          market: "otc" as const,
          open: null,
          high: null,
          low: null,
          close: st.close,
          change: st.change ?? 0,
          changePct: st.changePct,
          volume: st.volume,
          value: st.value,
        }));
    }
  }
  if (otcRows.length < 50) {
    const fallback = otcTable.rows
      .filter((r) => r.code.startsWith("00"))
      .map((r) => ({ ...r, market: "otc" as const }));
    if (fallback.length > otcRows.length) otcRows = fallback;
  }
  const otcMissing = otcRows.length === 0;
  const etfRows = [
    ...table.rows
      .filter((r) => r.code.startsWith("00"))
      .map((r) => ({ ...r, market: "listed" as const })),
    ...otcRows,
  ];
  if (!table.ok || !tradeDate || etfRows.length === 0) {
    return {
      ok: false,
      payloadVersion: 3,
      message: table.message || "上市行情表暫時無法取得，請稍後再試。",
      tradeDate,
      basicsDate: "",
      computedAt: new Date().toISOString(),
      total: 0,
      listedCount: 0,
      otcCount: 0,
      premiumCovered: 0,
      premiumDate: "",
      counts: [],
      unclassified: 0,
      rows: [],
    };
  }
  const basics = await fetchEtfBasics().catch(() => null);
  // Known splits (corporate_actions seeds) restate pre-split
  // sampled closes; unknown future splits fall to the seam
  // repair in the row computation below.
  await ensureCorporateActions(ctx).catch(() => undefined);
  const splitRows = await ctx
    .db<typeof schema>()
    .select()
    .from(schema.corporateActions)
    .where(eq(schema.corporateActions.kind, "split"))
    .catch(() => []);
  const splitsByCode = new Map<string, Array<{ date: string; ratio: number }>>();
  for (const s of splitRows) {
    if (s.ratio != null && s.ratio > 0) {
      (splitsByCode.get(s.symbol) ?? splitsByCode.set(s.symbol, []).get(s.symbol))?.push({
        date: s.actionDate,
        ratio: s.ratio,
      });
    }
  }

  // Weekly sampled closes: tradeDate, -7d, ..., -364d (53 points).
  // The newest point is the closing table itself.
  const weekTargets: string[] = [];
  for (let w = 52; w >= 1; w--) weekTargets.push(isoAddDays(tradeDate, -7 * w));
  const [weekSnaps, otcWeekSnaps] = await Promise.all([
    mapPool(weekTargets, 6, (iso) => etfClosesForDate(ctx, iso, "listed")),
    mapPool(weekTargets, 6, (iso) => etfClosesForDate(ctx, iso, "otc")),
  ]);
  const missingWeeks =
    weekSnaps.filter((s) => s == null).length +
    otcWeekSnaps.filter((s) => s == null).length;

  // One extra sampled date at tradeDate−30 so the 近1月 range
  // base lands on the nominal window start instead of the
  // weekly grid's −35d point (30 is not a multiple of 7; the
  // other windows align with the grid). Cached per date like
  // the weekly samples; used only as a range base, never in
  // the sparkline/KD series.
  const [m1Snap, otcM1Snap] = await Promise.all([
    etfClosesForDate(ctx, isoAddDays(tradeDate, -30), "listed"),
    etfClosesForDate(ctx, isoAddDays(tradeDate, -30), "otc"),
  ]);

  // Listing-day closes for funds listed within ~a year (their
  // 年報酬 base), one sampled date per distinct listing date.
  const youngListingDates = new Set<string>();
  for (const r of etfRows) {
    const listing = basics?.details.get(r.code)?.listingDate ?? "";
    if (listing && isoDiffDays(listing, tradeDate) < 364) {
      youngListingDates.add(listing);
    }
  }
  const listingSnaps = new Map<string, EtfClosesSnap | null>();
  await mapPool([...youngListingDates], 6, async (iso) => {
    listingSnaps.set(iso, await etfClosesForDate(ctx, iso));
  });

  const divHistory = await etfDividendHistory(ctx, tradeDate).catch(
    () => null,
  );

  // 預估折溢價：證交所 MIS ETF 淨值揭露 (all_etf.txt) — issuer
  // estimated NAV / premium % / previous NAV / units for listed
  // + OTC ETFs, cached 60 s in fetchMisEtfNav. A failed fetch
  // leaves every premium null and is disclosed in the notes;
  // no premium is ever estimated locally.
  const navMap = await fetchMisEtfNav().catch(
    () => new Map<string, MisEtfNavRow>(),
  );

  // OTC ETFs with no trade this session arrive with close 0
  // (keepNoCloseEtf sentinel); fill their close from the latest
  // weekly sampled OTC close, flagged traded=false via volume 0,
  // exactly like listed dormant funds below. Funds with no
  // sampled close at all are excluded and counted for disclosure.
  let otcDormantExcluded = 0;
  for (let i = etfRows.length - 1; i >= 0; i--) {
    const r = etfRows[i];
    if (!r || r.market !== "otc" || r.close > 0) continue;
    let close: number | null = null;
    for (let w = otcWeekSnaps.length - 1; w >= 0; w--) {
      const c = otcWeekSnaps[w]?.closes[r.code];
      if (c != null && c > 0) {
        close = c;
        break;
      }
    }
    if (close == null) {
      otcDormantExcluded += 1;
      etfRows.splice(i, 1);
    } else {
      r.close = close;
      r.change = 0;
      r.changePct = 0;
      r.volume = 0;
      r.value = 0;
    }
  }

  // Listed ETFs absent from the closing table had no trades that
  // session (illiquid funds); include them from the basics file
  // with their latest sampled close, flagged traded=false, so
  // the list covers every listed ETF instead of only traded ones.
  // Funds whose listing date is still in the future are excluded.
  let dormantExcluded = 0;
  let futureListingExcluded = 0;
  if (basics) {
    const present = new Set(etfRows.map((r) => r.code));
    for (const [code, detail] of basics.details) {
      if (present.has(code)) continue;
      if (detail.listingDate && detail.listingDate > tradeDate) {
        futureListingExcluded += 1;
        continue;
      }
      let close: number | null = null;
      for (let i = weekSnaps.length - 1; i >= 0; i--) {
        const c = weekSnaps[i]?.closes[code];
        if (c != null && c > 0) {
          close = c;
          break;
        }
      }
      if (close == null) {
        dormantExcluded += 1;
        continue;
      }
      etfRows.push({
        code,
        name: detail.name || code,
        market: "listed" as const,
        open: null,
        high: null,
        low: null,
        close,
        change: 0,
        changePct: 0,
        volume: 0,
        value: 0,
      });
    }
  }

  const counts = new Map<string, number>();
  let unclassified = 0;
  let seamRepaired = 0;
  const rows: EtfCards["rows"] = etfRows.map((r) => {
    const detail = basics?.details.get(r.code);
    const listingDate = detail?.listingDate ?? "";
    const listedDays = listingDate
      ? isoDiffDays(listingDate, tradeDate)
      : null;

    // Weekly close series, oldest → newest, ending at the
    // closing table's close. Weeks before listing are absent
    // (the fund simply has no row that week).
    const spark: number[] = [];
    const sparkDates: string[] = [];
    let base52: { date: string; close: number } | null = null;
    (r.market === "listed" ? weekSnaps : otcWeekSnaps).forEach((snap, i) => {
      const close = snap?.closes[r.code];
      if (snap && close != null && close > 0) {
        spark.push(close);
        sparkDates.push(snap.resolvedDate);
        if (i === 0) base52 = { date: snap.resolvedDate, close };
      }
    });
    spark.push(r.close);
    sparkDates.push(tradeDate);
    // Split adjustment: restate pre-split samples (and the
    // year-ago base) onto the post-split scale. Known splits use
    // their announced ratio; a remaining >45% weekly cliff whose
    // implied factor snaps to an integer is repaired with that
    // integer and counted for disclosure (a real ETF crash of
    // that size in one sampled week would be misread, which the
    // footnote states).
    const adjustBefore = (date: string, ratio: number) => {
      for (let i = 0; i < spark.length; i++) {
        if ((sparkDates[i] ?? "") < date) spark[i] = (spark[i] ?? 0) / ratio;
      }
      if (base52 && base52.date < date) {
        base52 = { date: base52.date, close: base52.close / ratio };
      }
    };
    // Every split restatement applied to this row (announced +
    // seam-estimated), so dividend amounts inside a return
    // window can be restated onto the same post-split scale.
    const appliedSplits: Array<{ date: string; ratio: number }> = [];
    for (const s of splitsByCode.get(r.code) ?? []) {
      adjustBefore(s.date, s.ratio);
      appliedSplits.push(s);
    }
    for (let i = 1; i < spark.length; i++) {
      const prev = spark[i - 1] ?? 0;
      const cur = spark[i] ?? 0;
      if (prev > 0 && cur > 0 && cur / prev < 0.55) {
        const factor = Math.round(prev / cur);
        if (factor >= 2 && Math.abs(prev / cur / factor - 1) < 0.2) {
          const seamDate = sparkDates[i] ?? tradeDate;
          adjustBefore(seamDate, factor);
          appliedSplits.push({ date: seamDate, ratio: factor });
          seamRepaired += 1;
        }
      }
    }

    let yearReturnPct: number | null = null;
    let yearReturnDays: number | null = null;
    let yearBaseDate = "";
    let yearBaseKind: EtfCards["rows"][number]["yearBaseKind"] = "none";
    let listingClose =
      listingDate && listedDays != null && listedDays < 364
        ? listingSnaps.get(listingDate)?.closes[r.code]
        : undefined;
    if (listingClose != null && listingDate) {
      for (const s of splitsByCode.get(r.code) ?? []) {
        if (listingDate < s.date) listingClose /= s.ratio;
      }
    }
    if (listedDays != null && listedDays >= 364 && base52) {
      const base: { date: string; close: number } = base52;
      yearReturnPct = round2((r.close / base.close - 1) * 100);
      yearReturnDays = isoDiffDays(base.date, tradeDate);
      yearBaseDate = base.date;
      yearBaseKind = "year";
    } else if (
      listingDate &&
      listedDays != null &&
      listingClose != null &&
      listingClose > 0
    ) {
      yearReturnPct = round2((r.close / listingClose - 1) * 100);
      yearReturnDays = listedDays;
      yearBaseDate = listingDate;
      yearBaseKind = "listing";
    } else if (spark.length >= 2) {
      const first = spark[0] ?? 0;
      if (first > 0) {
        yearReturnPct = round2((r.close / first - 1) * 100);
        yearReturnDays = Math.min(364, (spark.length - 1) * 7);
        yearBaseKind = "sample";
      }
    }

    const kd = weeklyKd(spark);
    // TPEx publishes no historical ex-dividend aggregate (its
    // exright_daily endpoint serves only the latest day), so OTC
    // cards state the gap per-field instead of inventing a yield
    // or a monthly-dividend tag.
    const cadence =
      divHistory && r.market === "listed"
        ? dividendCadence(divHistory.events[r.code] ?? [], tradeDate)
        : null;
    const yieldPct =
      cadence && cadence.count12m > 0 && r.close > 0
        ? round2((cadence.sum12m / r.close) * 100)
        : null;
    const tags = classifyEtf({
      code: r.code,
      name: r.name,
      indexName: detail?.indexName ?? "",
      fundType: detail?.fundType ?? "",
      monthlyDividend: cadence?.monthly ?? false,
    });
    if (tags.length === 0) unclassified += 1;
    for (const t of tags) counts.set(t, (counts.get(t) ?? 0) + 1);

    // 區間含息總報酬 (added 2026-12-21, user request:
    // 區間含息報酬＋獎盃＋折溢價都做）. 口徑：簡單加回 — total =
    // (close + Σ distributions with ex-date in (base, tradeDate])
    // / baseClose − 1, no reinvestment compounding; the page
    // states this. Window starts align on the weekly sampled
    // closes: the base is the latest sampled close on/before
    // tradeDate − windowDays (so every fund in a comparison
    // shares the same nominal window; actual base dates travel
    // with the result). A fund listed inside the window uses its
    // listing-day close (basis listing, actual day count shown,
    // never annualized or padded to the full window); without a
    // listing close the earliest sampled close inside the window
    // is the base (basis sample). 當日 uses the closing table's
    // own change, with a distribution ex-dated that session
    // added back. OTC funds have no TWT49U history (TPEx
    // publishes no aggregate), so their totals are price-only
    // and divKnown=false labels them 未含息 — never a silent 0.
    const divKnown = divHistory != null && r.market === "listed";
    const divEvents = divKnown ? (divHistory.events[r.code] ?? []) : [];
    const divSumBetween = (fromExclusive: string): number => {
      let sum = 0;
      for (const e of divEvents) {
        if (e.date <= fromExclusive || e.date > tradeDate) continue;
        let cash = e.cash;
        for (const s of appliedSplits) {
          if (e.date < s.date) cash /= s.ratio;
        }
        sum += cash;
      }
      return Math.round(sum * 10000) / 10000;
    };
    const traded = r.volume > 0;
    const rangeDefs: Array<{
      key: "day" | "m1" | "m3" | "m6" | "y1";
      days: number;
    }> = [
      { key: "day", days: 0 },
      { key: "m1", days: 30 },
      { key: "m3", days: 91 },
      { key: "m6", days: 182 },
      { key: "y1", days: 364 },
    ];
    const ranges: EtfCards["rows"][number]["ranges"] = rangeDefs.map(
      (def) => {
        const none = {
          key: def.key,
          totalReturnPct: null,
          priceReturnPct: null,
          divSum: 0,
          baseDate: "",
          days: null,
          basis: "none" as const,
        };
        if (r.close <= 0) return none;
        if (def.key === "day") {
          if (!traded) return none;
          const prev = r.close - r.change;
          if (prev <= 0) return none;
          const divSum = divSumBetween(isoAddDays(tradeDate, -1));
          return {
            key: def.key,
            totalReturnPct: round2(((r.close + divSum) / prev - 1) * 100),
            priceReturnPct: round2((r.close / prev - 1) * 100),
            divSum,
            baseDate: "",
            days: 1,
            basis: "full" as const,
          };
        }
        const target = isoAddDays(tradeDate, -def.days);
        // Latest sampled close on/before the window start
        // (spark's last point is tradeDate itself, excluded by
        // the date test). A base more than 21 days before the
        // target means sampled weeks are missing around the
        // window start — still the honest aligned base, with
        // its real date shown.
        let base: { date: string; close: number } | null = null;
        for (let i = 0; i < spark.length; i++) {
          const d = sparkDates[i] ?? "";
          const c = spark[i] ?? 0;
          if (d && d <= target && c > 0 && (!base || d > base.date)) {
            base = { date: d, close: c };
          }
        }
        if (def.key === "m1") {
          const snap = r.market === "listed" ? m1Snap : otcM1Snap;
          const c = snap?.closes[r.code];
          if (snap && c != null && c > 0 && snap.resolvedDate <= target) {
            let close = c;
            for (const s of appliedSplits) {
              if (snap.resolvedDate < s.date) close /= s.ratio;
            }
            if (!base || snap.resolvedDate > base.date) {
              base = { date: snap.resolvedDate, close };
            }
          }
        }
        let basis: "full" | "listing" | "sample" = "full";
        if (!base) {
          if (
            listingDate &&
            listingDate > target &&
            listingClose != null &&
            listingClose > 0
          ) {
            base = { date: listingDate, close: listingClose };
            basis = "listing";
          } else {
            // Earliest sampled close inside the window (fund
            // listed inside it without a listing close, or the
            // sampled history simply starts there).
            for (let i = 0; i < spark.length; i++) {
              const d = sparkDates[i] ?? "";
              const c = spark[i] ?? 0;
              if (d && d > target && d < tradeDate && c > 0) {
                base = { date: d, close: c };
                basis = "sample";
                break;
              }
            }
          }
        }
        if (!base || base.close <= 0) return none;
        const divSum = divSumBetween(base.date);
        return {
          key: def.key,
          totalReturnPct: round2(
            ((r.close + divSum) / base.close - 1) * 100,
          ),
          priceReturnPct: round2((r.close / base.close - 1) * 100),
          divSum,
          baseDate: base.date,
          days: isoDiffDays(base.date, tradeDate),
          basis,
        };
      },
    );

    const nav = navMap.get(r.code);
    // Scale: t187ap47_L units for listed funds; OTC funds (and
    // listed funds missing from the basics file) use the MIS
    // disclosure's units outstanding — same units × close
    // estimate, source stated on the page.
    const units = detail?.units ?? nav?.units ?? null;

    return {
      code: r.code,
      name: r.name,
      market: r.market,
      tags,
      close: r.close,
      change: r.change,
      changePct: r.changePct,
      volumeLots: Math.round(r.volume / 1000),
      valueYi: round2(r.value / 1e8),
      traded: r.volume > 0,
      scaleYi:
        units != null && units > 0
          ? round2((units * r.close) / 1e8)
          : null,
      listingDate,
      listedDays,
      yearReturnPct,
      yearReturnDays,
      yearBaseDate,
      yearBaseKind,
      weeklyK: kd?.k ?? null,
      weeklyD: kd?.d ?? null,
      spark,
      yieldPct,
      yieldBasis:
        yieldPct == null
          ? "none"
          : listedDays != null && listedDays < 365
            ? "partial"
            : "ttm",
      divSum12m: cadence?.sum12m ?? 0,
      divCount12m: cadence?.count12m ?? 0,
      freqLabel:
        cadence?.freqLabel ??
        (r.market === "otc" ? "櫃買無除息彙總" : "配息資料暫缺"),
      ranges,
      divKnown,
      premiumPct: nav?.premiumPct ?? null,
      estNav: nav?.estNav ?? null,
      prevNav: nav?.prevNav ?? null,
      premiumDate: nav?.date ?? "",
      premiumTime: nav?.time ?? "",
    };
  });
  rows.sort((a, b) => b.volumeLots - a.volumeLots);

  const listedCount = rows.filter((r) => r.market === "listed").length;
  const otcCount = rows.length - listedCount;
  const premiumCovered = rows.filter((r) => r.premiumPct != null).length;
  const premiumDateCounts = new Map<string, number>();
  for (const r of rows) {
    if (r.premiumPct != null && r.premiumDate) {
      premiumDateCounts.set(
        r.premiumDate,
        (premiumDateCounts.get(r.premiumDate) ?? 0) + 1,
      );
    }
  }
  const premiumDate =
    [...premiumDateCounts.entries()].sort(
      (a, b) => b[1] - a[1] || b[0].localeCompare(a[0]),
    )[0]?.[0] ?? "";

  const notes: string[] = [];
  if (otcMissing)
    notes.push(
      "上櫃 ETF 行情暫時無法取得（櫃買中心逐日表與 OpenAPI 皆未回應），本次僅列上市 ETF，稍後重新整理會再試",
    );
  if (!basics) notes.push("ETF 基本資料暫時無法取得，分類僅依代號與名稱");
  if (missingWeeks > 0)
    notes.push(`週取樣收盤缺 ${missingWeeks} 週，年報酬與週KD 以可用週計算`);
  if (!divHistory)
    notes.push("除息歷史暫時無法取得，殖利率與月配息標籤暫缺");
  if (dormantExcluded > 0)
    notes.push(
      `${dormantExcluded} 檔上市 ETF 長期無成交、近一年週取樣皆無收盤，未列入`,
    );
  if (futureListingExcluded > 0)
    notes.push(
      `${futureListingExcluded} 檔上市 ETF 上市日在未來、尚未掛牌，不列入`,
    );
  if (otcDormantExcluded > 0)
    notes.push(
      `${otcDormantExcluded} 檔上櫃 ETF 無成交且近一年週取樣皆無收盤，未列入`,
    );
  if (seamRepaired > 0)
    notes.push(
      `${seamRepaired} 檔期間內分割比例以價格斷層推估調整（已知分割用公告比例）`,
    );
  if (navMap.size === 0)
    notes.push(
      "折溢價暫時無法取得（證交所 MIS ETF 淨值揭露未回應），逐欄標示無資料",
    );
  else if (premiumCovered < rows.length)
    notes.push(
      `折溢價涵蓋 ${premiumCovered}/${rows.length} 檔（證交所 MIS 淨值揭露未含其餘 ${rows.length - premiumCovered} 檔，逐欄標示無資料）`,
    );

  return {
    ok: true,
    payloadVersion: 3,
    message:
      notes.length > 0
        ? notes.join("；")
        : `上市櫃 ETF ${rows.length} 檔（上市 ${listedCount}・上櫃 ${otcCount}，${tradeDate} 收盤）`,
    tradeDate,
    basicsDate: basics?.tradeDate ?? "",
    computedAt: new Date().toISOString(),
    total: rows.length,
    listedCount,
    otcCount,
    premiumCovered,
    premiumDate,
    counts: ETF_CATEGORIES.map((category) => ({
      category,
      count: counts.get(category) ?? 0,
    })),
    unclassified,
    rows,
  };
}

export async function etfCardsData(ctx: Ctx): Promise<EtfCards> {
  const market = await loadMarket(ctx).catch(() => null);
  if (market?.tradeDate) {
    const snap = await loadBoardSnapshot<EtfCards>(ctx, "etf_cards");
    if (
      snap &&
      snap.tradeDate === market.tradeDate &&
      snap.payload.ok &&
      snap.payload.rows.length > 0 &&
      // Shape guard: snapshots stored before the ranges/premium
      // fields existed must recompute, not fail validation or
      // serve a listed-only payload from before OTC coverage.
      snap.payload.payloadVersion >= 3 &&
      Array.isArray(snap.payload.rows[0]?.ranges) &&
      typeof snap.payload.otcCount === "number" &&
      snap.payload.otcCount > 0
    ) {
      // Premium disclosure updates intraday (~15 s feed, 60 s
      // server cache) while the card snapshot is daily: overlay
      // the freshest all_etf.txt values on the stored rows so
      // 折溢價 and its timestamp stay current. A failed overlay
      // keeps the stored values with their original timestamp.
      const navMap = await fetchMisEtfNav().catch(() => null);
      if (navMap && navMap.size > 0) {
        let covered = 0;
        const dateCounts = new Map<string, number>();
        for (const row of snap.payload.rows) {
          const nav = navMap.get(row.code);
          if (!nav) continue;
          row.premiumPct = nav.premiumPct;
          row.estNav = nav.estNav;
          row.prevNav = nav.prevNav;
          row.premiumDate = nav.date;
          row.premiumTime = nav.time;
          if (nav.premiumPct != null) {
            covered += 1;
            if (nav.date) {
              dateCounts.set(nav.date, (dateCounts.get(nav.date) ?? 0) + 1);
            }
          }
        }
        snap.payload.premiumCovered = covered;
        snap.payload.premiumDate =
          [...dateCounts.entries()].sort(
            (a, b) => b[1] - a[1] || b[0].localeCompare(a[0]),
          )[0]?.[0] ?? snap.payload.premiumDate;
      }
      return snap.payload;
    }
  }
  if (etfCardsInflight.current) return etfCardsInflight.current;
  etfCardsInflight.current = (async () => {
    try {
      const result = await computeEtfCards(ctx);
      // A degraded payload with no OTC leg is served for this
      // request but never stored: caching it would pin the
      // listed-only list for the whole session (the 257-row
      // bug). The next open retries the OTC fetch.
      if (result.ok && result.tradeDate && result.otcCount > 0) {
        await saveBoardSnapshot(ctx, "etf_cards", result.tradeDate, result);
      }
      return result;
    } catch (err) {
      return {
        ok: false,
        payloadVersion: 3,
        message: `ETF 卡片計算失敗：${err instanceof Error ? err.message : String(err)}`,
        tradeDate: "",
        basicsDate: "",
        computedAt: new Date().toISOString(),
        total: 0,
        listedCount: 0,
        otcCount: 0,
        premiumCovered: 0,
        premiumDate: "",
        counts: [],
        unclassified: 0,
        rows: [],
      };
    } finally {
      etfCardsInflight.current = null;
    }
  })();
  return etfCardsInflight.current;
}
