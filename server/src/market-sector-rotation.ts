import { type Ctx } from "./runtime";
import {
  COMPOSITE_SECTORS,
  fetchIndustryMap,
  pctBack,
  sectorCache,
  sectorInflight,
  sectorsOf,
  type SectorRotation,
  type SectorRow,
} from "./shared-focus-market";
import { loadMarket, round2 } from "./shared-market-runtime";
import {
  buildHistory,
  loadBoardSnapshot,
  saveBoardSnapshot,
  type InstDay,
} from "./shared-market-boards";
import { focusInstDays } from "./market-focus-detail";

export async function computeSectorRotation(ctx: Ctx): Promise<SectorRotation> {
  const empty: SectorRotation = {
    ok: false,
    message: "",
    tradeDate: "",
    taiex: { chg1d: null, chg5d: null, chg20d: null },
    counts: { strong: 0, turningUp: 0, turningDown: 0, weak: 0 },
    sectors: [],
    sessionsUsed: 0,
    instDaysUsed: 0,
    flow: {
      latestDate: "",
      foreignYi: null,
      trustYi: null,
      dealerYi: null,
      totalYi: null,
      foreign5dYi: null,
      trust5dYi: null,
      dealer5dYi: null,
      total5dYi: null,
    },
  };
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ...empty,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
    };
  }
  if (
    sectorCache.current &&
    sectorCache.current.key === market.tradeDate &&
    // An empty-sectors result is never a valid cache hit: it means
    // the computation ran against a snapshot whose sector list was
    // missing, and serving it blanks the 類股強弱 card for 30 min.
    sectorCache.current.data.sectors.length > 0 &&
    Date.now() - sectorCache.current.at < 30 * 60 * 1000
  ) {
    return sectorCache.current.data;
  }
  if (sectorInflight.current) return sectorInflight.current;
  sectorInflight.current = (async (): Promise<SectorRotation> => {
    try {
      const sessions = await buildHistory(market.tradeDate, ctx);
      if (sessions.length < 6) {
        return {
          ...empty,
          tradeDate: market.tradeDate,
          message: "全市場歷史資料不足，板塊輪動暫時無法計算。",
          sessionsUsed: sessions.length,
        };
      }
      const [industry, listedInstDays, otcInstDays] = await Promise.all([
        fetchIndustryMap(),
        focusInstDays("listed", market.tradeDate),
        focusInstDays("otc", market.tradeDate),
      ]);
      const n = sessions.length;
      const lastSession = sessions[n - 1];

      // TAIEX reference returns from the official closes.
      const taiexSeries = sessions.map((s) =>
        s.taiexClose > 0 ? s.taiexClose : null,
      );
      const taiex = {
        chg1d: pctBack(taiexSeries, 1),
        chg5d: pctBack(taiexSeries, 5),
        chg20d: pctBack(taiexSeries, 20),
      };

      // Sector names: the snapshot's 37 類股 (canonical list), in the
      // snapshot's own order as a fallback ordering. When the
      // snapshot's sector list is empty (its MI_INDEX fetch failed
      // while the stock tables succeeded), fall back to the sector
      // names the history sessions themselves carry — the same 37
      // names, since every return below is computed from those
      // closes anyway (2026-12-13: an empty list produced an
      // ok:true payload with zero sectors).
      const names =
        market.sectors.length > 0
          ? market.sectors.map((s) => s.name)
          : [...(lastSession?.sectorCloses.keys() ?? [])];
      if (names.length === 0) {
        return {
          ...empty,
          tradeDate: market.tradeDate,
          message: "類股指數資料尚待更新，板塊輪動暫時無法計算。",
          sessionsUsed: n,
        };
      }

      // Per-sector constituent volume by session index + latest
      // session leader / laggard candidates.
      const volBySector = new Map<string, number[]>();
      const latestPool = new Map<
        string,
        Array<{ code: string; name: string; changePct: number; value: number }>
      >();
      sessions.forEach((s, i) => {
        for (const mkt of ["listed", "otc"] as const) {
          for (const [code, st] of s[mkt]) {
            const targets = sectorsOf(industry.get(`${mkt}:${code}`));
            if (targets.length === 0) continue;
            for (const sec of targets) {
              let arr = volBySector.get(sec);
              if (!arr) {
                arr = new Array<number>(n).fill(0);
                volBySector.set(sec, arr);
              }
              arr[i] = (arr[i] ?? 0) + st.volume;
              if (i === n - 1) {
                let pool = latestPool.get(sec);
                if (!pool) {
                  pool = [];
                  latestPool.set(sec, pool);
                }
                pool.push({
                  code,
                  name: st.name,
                  changePct: st.changePct,
                  value: st.value,
                });
              }
            }
          }
        }
      });

      // Per-sector institutional nets (shares), keyed by session
      // date — the listed and OTC day lists are fetched separately
      // and could misalign by index if one source drops a day.
      const instBySector = new Map<string, Map<string, number>>();
      const addInst = (days: InstDay[], mkt: "listed" | "otc") => {
        for (const day of days) {
          for (const [code, info] of day.nets) {
            const targets = sectorsOf(industry.get(`${mkt}:${code}`));
            for (const sec of targets) {
              let byDate = instBySector.get(sec);
              if (!byDate) {
                byDate = new Map<string, number>();
                instBySector.set(sec, byDate);
              }
              byDate.set(day.date, (byDate.get(day.date) ?? 0) + info.net);
            }
          }
        }
      };
      addInst(listedInstDays, "listed");
      addInst(otcInstDays, "otc");
      const instDates = [
        ...new Set([
          ...listedInstDays.map((d) => d.date),
          ...otcInstDays.map((d) => d.date),
        ]),
      ].sort((a, b) => b.localeCompare(a));
      const instDaysUsed = instDates.length;

      // --- 資金流向分布： three-party money flow -------------------
      // Amounts are estimated per stock as net shares × that
      // session's close from the full-market history, in NT$ 億.
      // Sector amounts aggregate over the same sector targets as
      // the share nets above; market totals aggregate over every
      // stock in the two institutional reports, independent of the
      // sector mapping. A stock-day whose close is missing from the
      // history is skipped here (its shares still count in the lots
      // columns above).
      type PartyAmt = { foreign: number; trust: number; dealer: number };
      const zeroAmt = (): PartyAmt => ({ foreign: 0, trust: 0, dealer: 0 });
      const closeOf = new Map<string, number>();
      for (const s of sessions) {
        for (const mkt of ["listed", "otc"] as const) {
          for (const [code, st] of s[mkt]) {
            if (st.close > 0) closeOf.set(`${s.date}|${mkt}:${code}`, st.close);
          }
        }
      }
      const flowBySector = new Map<string, Map<string, PartyAmt>>();
      const marketByKey = new Map<string, PartyAmt>();
      const addFlow = (days: InstDay[], mkt: "listed" | "otc") => {
        for (const day of days) {
          for (const [code, info] of day.nets) {
            const close = closeOf.get(`${day.date}|${mkt}:${code}`);
            if (close == null) continue;
            const f = (info.foreign * close) / 1e8;
            const t = (info.trust * close) / 1e8;
            const d = (info.dealer * close) / 1e8;
            const mk = `${mkt}|${day.date}`;
            let m = marketByKey.get(mk);
            if (!m) {
              m = zeroAmt();
              marketByKey.set(mk, m);
            }
            m.foreign += f;
            m.trust += t;
            m.dealer += d;
            for (const sec of sectorsOf(industry.get(`${mkt}:${code}`))) {
              let byDate = flowBySector.get(sec);
              if (!byDate) {
                byDate = new Map<string, PartyAmt>();
                flowBySector.set(sec, byDate);
              }
              let a = byDate.get(day.date);
              if (!a) {
                a = zeroAmt();
                byDate.set(day.date, a);
              }
              a.foreign += f;
              a.trust += t;
              a.dealer += d;
            }
          }
        }
      };
      addFlow(listedInstDays, "listed");
      addFlow(otcInstDays, "otc");
      // Whole-market totals: each market contributes its own latest
      // session and its own last-5-session window.
      const marketPick = (pick: (a: PartyAmt) => number) => {
        const latestParts: number[] = [];
        const cumParts: number[] = [];
        const per = (days: InstDay[], mkt: "listed" | "otc") => {
          const first = days[0];
          const l = first
            ? marketByKey.get(`${mkt}|${first.date}`)
            : undefined;
          if (l) latestParts.push(pick(l));
          for (const d of days.slice(0, 5)) {
            const a = marketByKey.get(`${mkt}|${d.date}`);
            if (a) cumParts.push(pick(a));
          }
        };
        per(listedInstDays, "listed");
        per(otcInstDays, "otc");
        const sum = (xs: number[]) => xs.reduce((s, v) => s + v, 0);
        return {
          latest: latestParts.length > 0 ? round2(sum(latestParts)) : null,
          cum: cumParts.length > 0 ? round2(sum(cumParts)) : null,
        };
      };
      const mForeign = marketPick((a) => a.foreign);
      const mTrust = marketPick((a) => a.trust);
      const mDealer = marketPick((a) => a.dealer);
      const mTotal = marketPick((a) => a.foreign + a.trust + a.dealer);
      const flow = {
        latestDate: instDates[0] ?? "",
        foreignYi: mForeign.latest,
        trustYi: mTrust.latest,
        dealerYi: mDealer.latest,
        totalYi: mTotal.latest,
        foreign5dYi: mForeign.cum,
        trust5dYi: mTrust.cum,
        dealer5dYi: mDealer.cum,
        total5dYi: mTotal.cum,
      };

      const catRank: Record<SectorRow["category"], number> = {
        strong: 0,
        turningUp: 1,
        turningDown: 2,
        weak: 3,
        unknown: 4,
      };
      const rows: SectorRow[] = names.map((name) => {
        const series = sessions.map((s) => s.sectorCloses.get(name) ?? null);
        const chg1d = pctBack(series, 1);
        const chg5d = pctBack(series, 5);
        const chg20d = pctBack(series, 20);
        const rs5 =
          chg5d != null && taiex.chg5d != null
            ? round2(chg5d - taiex.chg5d)
            : null;
        const rs20 =
          chg20d != null && taiex.chg20d != null
            ? round2(chg20d - taiex.chg20d)
            : null;
        const category: SectorRow["category"] =
          rs5 == null || rs20 == null
            ? "unknown"
            : rs20 >= 0 && rs5 >= 0
              ? "strong"
              : rs20 < 0 && rs5 >= 0
                ? "turningUp"
                : rs20 >= 0 && rs5 < 0
                  ? "turningDown"
                  : "weak";

        const vols = volBySector.get(name);
        let volumeChangePct: number | null = null;
        if (vols && n >= 6) {
          const latest = vols[n - 1] ?? 0;
          const prior = vols.slice(n - 6, n - 1);
          const avg =
            prior.length > 0
              ? prior.reduce((a, b) => a + b, 0) / prior.length
              : 0;
          if (avg > 0) volumeChangePct = round2((latest / avg - 1) * 100);
        }

        const inst = instBySector.get(name);
        const instLatestLots =
          inst && instDates.length > 0
            ? Math.round((inst.get(instDates[0] ?? "") ?? 0) / 1000)
            : null;
        const inst5dLots =
          inst && instDates.length > 0
            ? Math.round(
                instDates
                  .slice(0, 5)
                  .reduce((sum, d) => sum + (inst.get(d) ?? 0), 0) / 1000,
              )
            : null;

        const flowMap = flowBySector.get(name);
        const fLatest =
          flowMap && instDates.length > 0
            ? flowMap.get(instDates[0] ?? "")
            : undefined;
        const f5 = (pick: (a: PartyAmt) => number): number | null =>
          flowMap
            ? round2(
                instDates.slice(0, 5).reduce((s, d) => {
                  const a = flowMap.get(d);
                  return a ? s + pick(a) : s;
                }, 0),
              )
            : null;

        const pool = latestPool.get(name) ?? [];
        const liquid = pool.filter((p) => p.value >= 5_000_000);
        const pick = liquid.length > 0 ? liquid : pool;
        let leader: SectorRow["leader"] = null;
        let laggard: SectorRow["laggard"] = null;
        if (pick.length > 0) {
          const byPct = [...pick].sort((a, b) => b.changePct - a.changePct);
          const top = byPct[0];
          const bot = byPct[byPct.length - 1];
          if (top)
            leader = { code: top.code, name: top.name, changePct: top.changePct };
          if (bot)
            laggard = {
              code: bot.code,
              name: bot.name,
              changePct: bot.changePct,
            };
        }

        const topConstituents = [...pool]
          .sort((a, b) => b.value - a.value)
          .slice(0, 8)
          .map((p) => ({
            code: p.code,
            name: p.name,
            changePct: p.changePct,
            valueYi: round2(p.value / 1e8),
          }));

        return {
          name,
          close: lastSession?.sectorCloses.get(name) ?? null,
          chg1d,
          chg5d,
          chg20d,
          rs5,
          rs20,
          category,
          volumeChangePct,
          instLatestLots,
          inst5dLots,
          composite: name in COMPOSITE_SECTORS,
          foreignLatestYi: fLatest ? round2(fLatest.foreign) : null,
          trustLatestYi: fLatest ? round2(fLatest.trust) : null,
          dealerLatestYi: fLatest ? round2(fLatest.dealer) : null,
          totalLatestYi: fLatest
            ? round2(fLatest.foreign + fLatest.trust + fLatest.dealer)
            : null,
          foreign5dYi: f5((a) => a.foreign),
          trust5dYi: f5((a) => a.trust),
          dealer5dYi: f5((a) => a.dealer),
          total5dYi: f5((a) => a.foreign + a.trust + a.dealer),
          leader,
          laggard,
          stockCount: pool.length,
          topConstituents,
        };
      });
      rows.sort(
        (a, b) =>
          catRank[a.category] - catRank[b.category] ||
          (b.rs20 ?? -999) - (a.rs20 ?? -999),
      );
      const counts = {
        strong: rows.filter((r) => r.category === "strong").length,
        turningUp: rows.filter((r) => r.category === "turningUp").length,
        turningDown: rows.filter((r) => r.category === "turningDown").length,
        weak: rows.filter((r) => r.category === "weak").length,
      };
      const data: SectorRotation = {
        ok: true,
        message: "板塊輪動已計算",
        tradeDate: market.tradeDate,
        taiex,
        counts,
        sectors: rows,
        sessionsUsed: n,
        instDaysUsed,
        flow,
      };
      sectorCache.current = { key: market.tradeDate, at: Date.now(), data };
      return data;
    } catch (err) {
      return {
        ...empty,
        tradeDate: market.tradeDate,
        message: `板塊輪動計算失敗：${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      sectorInflight.current = null;
    }
  })();
  return sectorInflight.current;
}

export async function sectorRotationData(ctx: Ctx): Promise<SectorRotation> {
  const snap = await loadBoardSnapshot<SectorRotation>(
    ctx,
    "sector_rotation",
  );
  if (
    snap &&
    snap.payload.ok &&
    // A stored empty-sectors payload (computed against a snapshot
    // whose sector list was missing) must recompute, not serve —
    // the every() below is vacuously true for an empty array.
    snap.payload.sectors.length > 0 &&
    // Snapshots stored before the six-section cards (2026-12-13)
    // lack topConstituents; recompute instead of serving them.
    snap.payload.sectors.every((r) => Array.isArray(r.topConstituents)) &&
    Date.now() - snap.computedAt < 30 * 60 * 1000
  ) {
    return snap.payload;
  }
  const result = await computeSectorRotation(ctx);
  if (result.ok && result.sectors.length > 0) {
    await saveBoardSnapshot(
      ctx,
      "sector_rotation",
      result.tradeDate,
      result,
    );
  }
  return result;
}
