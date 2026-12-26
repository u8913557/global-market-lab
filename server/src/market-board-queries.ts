import { type Ctx, z } from "./runtime";
import { type InstBoardsOut } from "./shared-simulation-engine";
import { loadMarket } from "./shared-market-runtime";
import {
  computeTopBuyAmount,
  instRowOut,
  loadBoardSnapshot,
  saveBoardSnapshot,
  type BeginnerLists,
  type InstStreakRow,
  type YearBoards,
} from "./shared-market-boards";
import { computeInstData } from "./market-institutional-data";
import { computeBeginnerLists, computeYearBoards } from "./market-board-rankings";

export async function instBoardsData(ctx: Ctx): Promise<InstBoardsOut> {
  const market = await loadMarket(ctx);
  if (!market) {
    return {
      ok: false,
      message: "全市場收盤快照尚未建立（背景預熱尚未完成），請稍後再試。",
      tradeDate: "",
      daysUsed: 0,
      netBuy: [],
      netSell: [],
      marginUp: [],
      instDate: "",
      topBuy: [],
    };
  }
  const snap = await loadBoardSnapshot<InstBoardsOut>(ctx, "inst_boards");
  if (snap && snap.tradeDate === market.tradeDate && snap.payload.ok) {
    return snap.payload;
  }
  try {
    const data = await computeInstData(market.tradeDate);
    const toOut = (
      r: InstStreakRow,
      streak: number,
      total: number,
    ): z.infer<typeof instRowOut> => ({
      code: r.code,
      name: r.name,
      market: r.market,
      streak,
      totalNetLots: Math.round(total / 1000),
      latestNetLots: Math.round(r.latestNet / 1000),
    });
    // The amount ranking is an add-on: if its extra inputs
    // (history closes) fail, the streak / margin boards still
    // return with an empty topBuy rather than failing whole.
    const topBuyResult = await computeTopBuyAmount(
      data.listedDays,
      data.otcDays,
    ).catch(() => ({ instDate: "", topBuy: [] }));
    const result: InstBoardsOut = {
      ok: true,
      message: "法人與融資排行已計算",
      tradeDate: market.tradeDate,
      daysUsed: data.daysUsed,
      netBuy: data.all
        .filter((r) => r.streakBuy >= 2)
        .sort((a, b) => b.streakBuy - a.streakBuy || b.buyTotal - a.buyTotal)
        .slice(0, 30)
        .map((r) => toOut(r, r.streakBuy, r.buyTotal)),
      netSell: data.all
        .filter((r) => r.streakSell >= 2)
        .sort(
          (a, b) => b.streakSell - a.streakSell || a.sellTotal - b.sellTotal,
        )
        .slice(0, 30)
        .map((r) => toOut(r, r.streakSell, r.sellTotal)),
      marginUp: data.marginUp.slice(0, 12),
      instDate: topBuyResult.instDate,
      topBuy: topBuyResult.topBuy,
    };
    await saveBoardSnapshot(ctx, "inst_boards", market.tradeDate, result);
    return result;
  } catch (err) {
    return {
      ok: false,
      message: `法人排行計算失敗：${err instanceof Error ? err.message : String(err)}`,
      tradeDate: market.tradeDate,
      daysUsed: 0,
      netBuy: [],
      netSell: [],
      marginUp: [],
      instDate: "",
      topBuy: [],
    };
  }
}

export async function yearBoardsData(ctx: Ctx): Promise<YearBoards> {
  const market = await loadMarket(ctx);
  if (market) {
    const snap = await loadBoardSnapshot<YearBoards>(ctx, "year_boards");
    if (snap && snap.tradeDate === market.tradeDate && snap.payload.ok) {
      return snap.payload;
    }
  }
  try {
    const result = await computeYearBoards(ctx);
    if (result.ok && result.tradeDate) {
      await saveBoardSnapshot(ctx, "year_boards", result.tradeDate, result);
    }
    return result;
  } catch (err) {
    return {
      ok: false,
      message: `一年新高／新低比對失敗：${err instanceof Error ? err.message : String(err)}`,
      tradeDate: "",
      coverage: 0,
      highs: [],
      lows: [],
    };
  }
}

export async function beginnerListsData(ctx: Ctx): Promise<BeginnerLists> {
  const market = await loadMarket(ctx);
  if (market) {
    const snap = await loadBoardSnapshot<BeginnerLists>(
      ctx,
      "beginner_lists",
    );
    if (snap && snap.tradeDate === market.tradeDate && snap.payload.ok) {
      return snap.payload;
    }
  }
  try {
    const result = await computeBeginnerLists(ctx);
    if (result.ok && result.tradeDate) {
      await saveBoardSnapshot(
        ctx,
        "beginner_lists",
        result.tradeDate,
        result,
      );
    }
    return result;
  } catch (err) {
    return {
      ok: false,
      message: `新手名單計算失敗：${err instanceof Error ? err.message : String(err)}`,
      tradeDate: "",
      longEtfs: [],
      shortPicks: [],
    };
  }
}
