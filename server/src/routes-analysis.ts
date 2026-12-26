import {
  defineAction,
  type ActionsModule,
  z,
} from "./runtime";
import {
  fetchTxPanel,
  loadTaiexIntraday,
  loadTaiexWmReplay,
  loadWarRoom,
  taiexIntradayResponse,
  taiexWmReplayResponse,
  type TaiexIntradayOut,
  type TaiexWmReplayOut,
  type WarRoomOut,
  warRoomResponse,
} from "./war-room";
import {
  channelTrackingResponse,
  loadChannelTracking,
  type ChannelTrackingOut,
} from "./simulation-engine";
import {
  channelIntradayResponse,
  type ChannelIntradayOut,
} from "./shared-simulation-engine";
import { loadChannelIntraday } from "./market-intraday-index";
import {
  loadOpeningList,
  loadOpeningReplay,
  openingListResponse,
  openingReplayResponse,
  type OpeningListOut,
  type OpeningReplayOut,
} from "./opening-replay";
import {
  macroReleaseActualsResponse,
  macroReleaseKey,
  macroReleaseSaveResponse,
} from "./dividend-cashflow";
import * as schema from "./schema";

export const routesAnalysis = {

  getWarRoomPanel: defineAction({
    description:
      "台指期作戰室即時面板 only: TX front-month day-session OHLCV/settlement/change/volume from TAIFEX DailyMarketReportFut plus the newest night （盤後） session — Yahoo Taiwan 台指期近一 WTX& live quote primary (unofficial tw.stock.yahoo.com tick endpoint, user-approved 2026-12-22, so the evening/morning panel shows the current night; day-session-stamped quotes rejected), TAIFEX MIS 盤後 backup, daily-report 盤後 row as settled fallback and separately as the 已結算對照, night change vs the previous trading day's settlement, with the night session's actual interval label, stale/ongoing freshness judgement, quote timestamp, fallback reasons, report date, source and fetch time; on total failure it states the causes and attaches a labelled Yahoo ^TWII cash-index reference (never presented as the futures price). Fast read split from getWarRoom so the panel never waits on the three-dimension aggregation. Read-only, 非投資建議.",
    request: z.object({}),
    response: warRoomResponse.shape.panel,
    async handler(): Promise<WarRoomOut["panel"]> {
      return fetchTxPanel();
    },
  }),

  getWarRoom: defineAction({
    description:
      "台指期作戰室： TX front-month panel: day session from TAIFEX DailyMarketReportFut, newest night （盤後） session from the Yahoo Taiwan 台指期近一 WTX& live quote (TAIFEX MIS 盤後 backup, daily-report 盤後 row as settled fallback/comparison; night change vs the previous trading day's settlement, actual interval label, quote timestamp, fallback reasons + stale/ongoing freshness stated — Yahoo ^TWII cash-index reference only as a labelled fallback when every futures source fails); three-dimension bull/bear scoring mapped from existing Space signals only — 技術面 40% （方法1技術子模型/方法3/4/5/6/7/8 + 道氏主要趨勢 + 轉折通道方向）, 籌碼面 35% （三大法人 BFI82U split + 方法1融資/P-C比/夜盤 sub-signals), 消息面 25% (AI five-factor 新聞情境 mean + latest daily judgment distribution) — and the composite -100..+100 score (0.4/0.35/0.25, five bands ±20/±60) with consistency; plus batch 2 — 關鍵價位雷達 (classic pivot R3–S3 from the prior completed session's official TAIEX OHLC via TWSE MI_5MINS_HIST, Dow key levels and MA5/10/60 from FMTQIK, 轉折通道 bounds, each level's distance/position vs the reference price and TX-basis-shifted equivalent), 今日操作劇本 (Yahoo ^TWII 1-minute bars, delayed and labelled, aggregated to 15-minute trend / 5-minute signal reads with concrete trigger prices), and 最終交易策略 (主要/備用/加碼 plans rule-derived from the composite band + nearest radar levels, with concrete contract counts, stops and targets; user lifted the no-advice rule 2026-12-16, final decision stays with the user, new judgments need replay validation before going live — stated in the payload). Read-only; missing sources state the cause, never estimated.",
    request: z.object({}),
    response: warRoomResponse,
    async handler(ctx): Promise<WarRoomOut> {
      return loadWarRoom(ctx);
    },
  }),

  getChannelTracking: defineAction({
    description:
      "轉折通道即時追蹤 (回測 page): the channel strategy's current 預設建議（預測） presented from existing data only — the latest close-computed signal (ATR 14; five-k vote k=1.5/2/2.5/3/4 from the 2026-12-21 signal, single k=3 before it, with each voter's channel state; target 1.5x = 50% 0050 + 50% 00631L when 偏多， 0.5x = 50% 0050 + 50% cash when 偏空; displayed bounds are the k=3 reference channel), channel bounds/S, trigger prices that would flip the target at a close (next-session adjustment), intraday live TAIEX quote shown against those triggers as 推估 while the locked signal stands, the current segment and the channel paper account's ledger P&L since its 2026-12-11 NT$1,000,000 opening, a same-start same-amount buy-and-hold 0050 comparison (opening-session STOCK_DAY close, same commission model, price return only), switch-to-switch signal segments over the last ~3 years (ledger P&L only where the account era overlaps, measured between snapshot totals at adjustment closes; earlier segments state index moves only), and the index + channel-bounds chart series with switch markers. Read-only; missing sources state the cause, never estimated; no new signal logic.",
    request: z.object({}),
    response: channelTrackingResponse,
    async handler(ctx): Promise<ChannelTrackingOut> {
      return loadChannelTracking(ctx);
    },
  }),

  getChannelIntraday: defineAction({
    description:
      "轉折通道分段明細短區間走勢圖的資料：Yahoo Finance ^TWII 1 分鐘 OHLC（延遲，Space 既有的 1 分鐘線來源，range=5d 約近 5 個交易日，僅台股 09:00–13:30），供前端聚合 1/5/15/30/60 分 K 線並疊日線通道上下緣當觸發價位參考。唯讀；抓不到明示缺因，不以日線冒充短線。",
    request: z.object({}),
    response: channelIntradayResponse,
    async handler(): Promise<ChannelIntradayOut> {
      return loadChannelIntraday();
    },
  }),

  getTaiexIntraday: defineAction({
    description:
      "市場頁大盤分時主圖資料：今日交易時段價格線與量柱同出證交所 MIS 分時（getChartOhlcStatis t00 每分鐘指數收盤＋每分鐘成交金額億元，每根標示該分鐘結束時間、進行中分鐘標 partial；開高低昨收最新價取 MIS t00 即時報價，累計成交金額取 MIS staticObj.tz）；非交易時段或 MIS 無資料時價格線退回 Yahoo Finance ^TWII 1 分鐘線最近交易日（延遲），量柱僅在 MIS 日期與價格線交易日一致時才畫。昨收基準 MIS 昨收優先，備援證交所 FMTQIK 官方昨收與 Yahoo 前一交易日最後一根分鐘收盤取日期較新者（同日取 FMTQIK 官方值，避免 FMTQIK 月表截斷時拿舊收盤當昨收）並標明；量柱加總與 MIS 累計核對不符時不畫量柱並明示原因。唯讀；抓不到明示缺因，不以日線或其他量冒充。",
    request: z.object({}),
    response: taiexIntradayResponse,
    async handler(): Promise<TaiexIntradayOut> {
      return loadTaiexIntraday();
    },
  }),

  getTaiexWmReplay: defineAction({
    description:
      "大盤 W 底／M 頭型態歷史回放驗證：證交所 MI_5MINS_HIST 加權指數日線 1999 年至今（index_history 快取，月份覆蓋率須 ≥95%），道氏 zigzag 收盤轉折 3.5%（次級層）＋型態掃描 double_bottom 幾何（雙極值相差 ≤3%、間隔 ≥10 日、頸線反彈／回落 ≥5%，M 頭鏡像）；雛形出現日＝第二轉折被反向 3.5% 確認當日（無未來函數），60 日內收盤破頸線為確認、破極值外側為失效；回傳 W/M 各自樣本數、確認／失效／未定、20/60/120 日前瞻報酬分布與無條件基準、預先訂定的上線門檻判定（n≥20、60 日中位方向正確且優於基準、勝率 ≥55%）、目前進行中型態與近 12 次訊號。櫃買缺長歷史序列，不在此驗證。唯讀（除 index_history 快取填補）。",
    request: z.object({}),
    response: taiexWmReplayResponse,
    async handler(ctx): Promise<TaiexWmReplayOut> {
      return loadTaiexWmReplay(ctx);
    },
  }),


  getOpeningList: defineAction({
    description:
      "開盤法盤中清單（觀察名單頁「開盤法」組，範圍限台股觀察名單 33 檔）：逐列現價/漲跌幅、今日 K 棒圖示（開高低現價）、漲停/跌停標記（證交所 MIS u/w 漲跌停價，推算備援標明）、法人買賣超（張，三大法人合計＝外資＋投信＋自營商，掛股票名下並標日期——T86/櫃買三大法人收盤後公布，盤中為前一交易日，不冒充盤中即時，展開看三方拆分）、週轉率（成交量÷已發行股數/ETF 發行單位數，可排序）、同時段均量比（Yahoo 5 分鐘線今日累計量至最後完成根 ÷ 前 4 個交易日同時段累計量平均，兩邊同口徑，口徑與樣本日數明示）、盤中迷你走勢圖（5 分 K 收盤＋昨收基準＋第一根高低進場價線），以及 5 分 K 開盤法判定：進場價＝第一根 5 分 K（09:00–09:05）高/低點，只用已完成 5 分 K 收盤判定突破/假突破/破頂翻/破頂翻後站回/破底翻/破底翻後跌回/跌破第一根低點/站回低點待確認/區間內（嚴格越過才算，連續 2 根確認翻轉），附狀態起始時間與逐次轉換事件。資料證交所優先（MIS 即時報價＋MIS 分時）、Yahoo Finance 5 分鐘線延遲備援並逐列標來源與最新一根時間，Yahoo 落後交易日時不以舊日 K 棒判定；抓不到明示缺因、不塞假資料。不含適合分數/摩卡三件事；四種判定是否升級為訊號呈現由 getOpeningReplay 回放驗證門檻決定。唯讀，伺服器快取 45 秒，force 可略過快取。",
    request: z.object({ force: z.boolean().optional() }),
    response: openingListResponse,
    async handler(_ctx, args): Promise<OpeningListOut> {
      return loadOpeningList(args.force ?? false);
    },
  }),

  getOpeningReplay: defineAction({
    description:
      "開盤法 5 分 K 判定回放驗證（觀察名單頁「開盤法」組下方驗證區）：用 Yahoo Finance 5 分鐘線可取得的最長歷史（range=60d，約 60 個交易日；證交所 MIS 分時僅今日、無官方歷史分時來源，範圍與限制在頁面明示）對觀察名單 33 檔逐股票日重跑與盤中清單完全相同的判定狀態機，統計突破/破底翻（偏多）與假突破/破頂翻（偏空警示）首次成立後當日（觸發收盤→當日收盤）與次日（觸發收盤→次一交易日收盤）方向報酬、勝率（報酬恰為 0 不算勝）、中位/平均與樣本數，並與同時刻基準比較（全部股票日在相同觸發時刻無條件進場的報酬，避免觸發早晚製造假優勢）。預先訂定門檻：當日與次日樣本皆 ≥100，且兩段勝率皆優於基準、方向中位報酬皆為正且優於基準，才把該判定升級為訊號呈現；未過維持描述層並逐項明示未過原因。結果存檔（opening_replay_runs），同日開啟直接顯示存檔、跨日或 force 才重算；資料不足不覆蓋先前結論。未扣手續費/稅/滑價，次日報酬含除權息跳空，樣本重疊非獨立——頁面皆明示。唯讀驗證，不產生買賣建議。",
    request: z.object({ force: z.boolean().optional() }),
    response: openingReplayResponse,
    async handler(ctx, args): Promise<OpeningReplayOut> {
      return loadOpeningReplay(ctx, args.force ?? false);
    },
  }),

  getMacroReleaseActuals: defineAction({
    description:
      "美國 PCE／GDP 公布對照卡已填入的實際值（今日頁事件組）：回傳核心 PCE 年增與 GDP 年化兩列使用者在公布後填入的實際值與填入時間；尚無列＝待公布。前值（3.3%／4.3%）固定在前端，不在此回傳。",
    request: z.object({}),
    response: macroReleaseActualsResponse,
    async handler(
      ctx,
    ): Promise<z.infer<typeof macroReleaseActualsResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.macroReleaseActuals);
      return {
        rows: rows.map((r) => ({
          key: r.key,
          actualValue: r.actualValue,
          updatedAt: r.updatedAt.toISOString(),
        })),
      };
    },
  }),

  setMacroReleaseActual: defineAction({
    description:
      "填入或清空美國 PCE／GDP 公布對照卡的實際值（今日頁事件組）：key 為 core-pce-yoy 或 gdp-annualized，actualValue 為公布實際值（百分比數字，如 3.2），傳 null 清空回到待公布。",
    request: z.object({
      key: macroReleaseKey,
      actualValue: z.number().min(-50).max(50).nullable(),
    }),
    response: macroReleaseSaveResponse,
    async handler(
      ctx,
      args,
    ): Promise<z.infer<typeof macroReleaseSaveResponse>> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      await db
        .insert(schema.macroReleaseActuals)
        .values({ key: args.key, actualValue: args.actualValue, updatedAt: now })
        .onConflictDoUpdate({
          target: schema.macroReleaseActuals.key,
          set: { actualValue: args.actualValue, updatedAt: now },
        });
      ctx.invalidateQueries();
      return { ok: true, key: args.key, actualValue: args.actualValue };
    },
  }),
} satisfies ActionsModule;
