import {jobKey} from "./operations";
import { scheduledMethods } from "./strategy-registry";
import { addClosures, closures, isSession } from "./trading-calendar";
import type { Database } from "bun:sqlite";
import { Cron } from "croner";
import type { Actions } from "./actions";

type Job = [name: keyof typeof Actions, args: object];
type Invoke = (name: Job[0], args: Job[1]) => Promise<{ok?: boolean; date?: string; targetDate?: string}>;

// Self-hosted calendar maintenance (moved out of the shared pure
// trading-calendar module): restore stored closures, then refresh
// this year + next from TWSE every 6 hours, merging via addClosures.
function maintainCalendar(db: Database) {
  db.exec("CREATE TABLE IF NOT EXISTS exchange_closures (day TEXT PRIMARY KEY)");
  addClosures(
    db.query<{ day: string }, []>("SELECT day FROM exchange_closures").all().map((row) => row.day),
  );
  const refresh = async () => {
    const y = new Date(Date.now() + 28800000).getUTCFullYear();
    for (const year of [y, y + 1]) {
      try {
        const r = await fetch(
          "https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&date=" + year + "0101",
          { signal: AbortSignal.timeout(8000) },
        );
        if (!r.ok) continue;
        const dates = closures(((await r.json()) as { data: unknown }).data, year);
        if (dates.length < 5) continue;
        const save = db.query("INSERT OR IGNORE INTO exchange_closures VALUES (?)");
        for (const date of dates) save.run(date);
        addClosures(dates);
      } catch {
        console.warn("Using saved exchange calendar", year);
      }
    }
  };
  void refresh();
  setInterval(refresh, 6 * 3600000).unref();
}

export function startScheduler(invoke: Invoke, sqlite: Database, ops?:ReturnType<typeof import("./operations").operations>) {
  maintainCalendar(sqlite);
  const morning = createMorningScheduler(invoke, sqlite);
  const tickMorning = () => morning().catch((err: unknown) =>
    console.error("Morning scheduler failed:", err instanceof Error ? err.name : "UnknownError"));
  new Cron("*/5 7-8 * * 1-5", { timezone: "Asia/Taipei", protect: true }, tickMorning);
  void tickMorning();
  function schedule(expression: string, jobs: Job[]) {
    const timer=new Cron(expression, { timezone: "Asia/Taipei", protect: true }, async () => {
      for (const [name, args] of jobs) {
        try {
          if (["lockPrediction","lockMethodPredictions","generateAiJudgment","runSimCheckpoint","checkPriceAlerts"].includes(name) && !isSession(new Date(Date.now()+28800000).toISOString().slice(0,10))) continue;
          if(name==="refreshDataBatch" && "batch" in args && args.batch==="quotes" && ops?.interval()===0)continue;
          if(name==="refreshQuote" && ops && (!ops.interval() || new Date().getUTCMinutes()%ops.interval()))continue;
          let body;
          try{body=await invoke(name,args)}catch(error){
            if(name!=="refreshQuote")throw error;
            body={ok:false};
          }
          if(name==="refreshQuote" && body.ok===false && ops?.interval()){
            ops.retry.set(name,Date.now()+60000);
            try{
              await new Promise(resolve=>setTimeout(resolve,60000));
              if(ops.interval())body=await invoke(name,args);
            }finally{ops.retry.delete(name)}
          }
          if (body.ok === false) console.warn("Scheduled action returned no result:", name);
        } catch (error) {
          console.error("Scheduled action failed:", name, error instanceof Error ? error.name : "UnknownError");
        }
      }
    });
    for(const [name,args] of jobs)ops?.next.set(jobKey(name,args),()=>{
      if(name==="refreshQuote"){
        const interval=ops.interval();
        return interval?timer.nextRuns(7).find(d=>d.getUTCMinutes()%interval===0)??null:null;
      }
      return timer.nextRun();
    });
  }

  schedule("*/5 9-13 * * 1-5", [["refreshQuote", {}]]);
  schedule("5 9 * * 1-5", [["runSimCheckpoint", { checkpoint: "09:05" }]]);
  schedule("10 12 * * 1-5", [["runSimCheckpoint", { checkpoint: "12:10" }]]);
  schedule("20 13 * * 1-5", [["runSimCheckpoint", { checkpoint: "13:20" }]]);
  schedule("10 14 * * 1-5", [["warmMarketData", {}]]);
  schedule("30 21 * * 1-5", [
    ["lockPrediction", { kind: "preliminary" }],
    ["lockMethodPredictions", { kind: "preliminary" }],
  ]);
  schedule("35 21 * * 5", [["lockWeeklyPrediction", {}]]);
  schedule("0 23 * * 5", [["runParamOptimization", {}]]);
  // Daily 燈號 history writer (Phase 1): after the US close, ~05:45
  // Asia/Taipei — computes each US ticker's light from completed
  // sessions and stores one signal_lights row per ticker per day.
  schedule("45 5 * * *", [["updateSignalLights", {}]]);
  // Share one slot and run these sequentially to avoid competing
  // for the same market-data sources at the close.
  schedule("5 14 * * *", [
    ["updateTwSignalLights", {}],
    ["updatePatternScan", {}],
    ["updateSrVolScan", {}],
  ]);
  // Daily closing five-level order-book snapshots: weekday 13:40
  // Asia/Taipei, right after the close — stores one
  // order_book_snapshots row per watchlist stock (one MIS
  // request for the whole watchlist). Safe any time: books that
  // are not final yet are skipped, stored sessions never
  // rewritten.
  schedule("40 13 * * 1-5", [["snapshotOrderBooks", {}]]);
  // 證交所歷史回補 (twse-history-backfill): every 15 minutes —
  // one throttled backfill step (watchlist STOCK_DAY months first,
  // then whole-market valuation / margin / daily-bar dates walking
  // backwards to 2023-01-01) into the twse_* tables; stored
  // sessions are never refetched, holidays advance the cursor.
  schedule("*/15 * * * *", [["backfillTwseHistory", {}]]);
  // ETF 成分股每月更新 (etf-constituents-monthly-update): on the
  // 2nd of each month, after the morning report — refreshes each
  // held ETF's constituent snapshot from its issuer's official
  // site (CMoney fallback for 00878 / 00687B / 00918 only).
  schedule("30 8 2 * *", [["refreshEtfConstituents", {}]]);
  // Batched background refresh (data-batch-*): quotes every
  // 30 minutes (off-hours runs are no-ops via local reuse),
  // closing on weekday afternoons, boards later in the
  // afternoon once the T86 / margin publications are out, and
  // international indices each morning.
  schedule("*/30 * * * *", [["refreshDataBatch", { batch: "quotes" }]]);
  schedule("20 14 * * 1-5", [["refreshDataBatch", { batch: "closing" }]]);
  schedule("10 15 * * 1-5", [["refreshDataBatch", { batch: "boards" }]]);
  schedule("5 6 * * *", [["refreshDataBatch", { batch: "intl" }]]);
  // 到價提醒 (price-alerts): intraday check every 15 minutes on
  // weekdays; the action itself gates to 09:00-13:35 Asia/Taipei
  // and latches each crossing so a trigger fires once. Triggered
  // events are recorded for the AI研判 page (self-hosted has no
  // proactive push channel).
  schedule("*/15 9-13 * * 1-5", [["checkPriceAlerts", {}]]);
  // 每日 AI 綜合研判 (ai-judgment): pre-open 08:00 (writes the
  // immutable prediction ledger), post-close 15:00 (grades the
  // ledger), Friday 15:30 weekly accuracy report.
  schedule("0 8 * * 1-5", [["generateAiJudgment", { phase: "pre", notify: true }]]);
  schedule("0 15 * * 1-5", [["generateAiJudgment", { phase: "post", notify: true }]]);
  schedule("30 15 * * 5", [["generateAiJudgment", { phase: "weekly", notify: true }]]);
  // 三大法人資金雷達 (inst-radar): weekday ~16:46 Asia/Taipei,
  // after TWSE T86 / TPEx institutional publications; the action
  // only downloads sessions missing from inst_radar_days.
  schedule("46 16 * * 1-5", [["updateInstRadar", {}]]);
}

const taipeiClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
  weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function createMorningScheduler(invoke: Invoke, sqlite: Database, clock = () => new Date()) {
  const completed = sqlite.query<{ done: number }, [string, string]>(
    "SELECT 1 AS done FROM scheduled_morning_runs WHERE date = ? AND job = ?",
  );
  const save = sqlite.query("INSERT OR IGNORE INTO scheduled_morning_runs (date, job) VALUES (?, ?)");
  const report = sqlite.query<{ done: number }, [string]>("SELECT 1 AS done FROM daily_reports WHERE date = ?");
  const gp = sqlite.query<{ done: number }, [string]>(
    "SELECT 1 AS done FROM market_predictions WHERE date = ? AND kind = 'final' AND probability IS NOT NULL",
  );
  const methods = sqlite.query<{ method: string }, [string]>(
    "SELECT method FROM method_predictions WHERE date = ? AND kind = 'final' AND probability IS NOT NULL AND data_quality IS NULL",
  );
  const ai = (process.env.AI_PROVIDER?.trim() || (process.env.AI_MODEL?.trim() ? "local" : "off")) !== "off";
  const expected = scheduledMethods(ai);
  function missing(date: string) {
    const ready = new Set(methods.all(date).map(r => r.method));
    return expected.filter(id => !ready.has(id));
  }
  const getTime = () => {
    const p = Object.fromEntries(taipeiClock.formatToParts(clock()).map(part => [part.type, part.value]));
    return { date: [p.year, p.month, p.day].join("-"), weekday: p.weekday, minute: Number(p.hour) * 60 + Number(p.minute) };
  };
  let running = false;
  async function attempt(job: Job[0], args: Job[1], date: string) {
    if (job !== "lockMethodPredictions" && completed.get(date, job)) return;
    try {
      const body = await invoke(job, args);
      if (job === "lockMethodPredictions" && missing(date).length) return;
      if (body.ok === true && (body.targetDate ?? body.date) === date) save.run(date, job);
      else console.warn("Morning action not completed:", job);
    } catch (err) {
      console.error("Morning action failed:", job, err instanceof Error ? err.name : "UnknownError");
    }
  }
  return async () => {
    const now = getTime();
    if (running || !isSession(now.date) || !["Mon","Tue","Wed","Thu","Fri"].includes(now.weekday ?? "") ||
      now.minute < 450 || now.minute >= 540) return;
    running = true;
    try {
      // Leave a buffer for market data and inference. An old lock from
      // this date is reused after restarts and is never overwritten here.
      const beforeCutoff = () => {
        const current = getTime();
        return current.date === now.date && current.minute < 510;
      };
      if (!gp.get(now.date) && beforeCutoff()) await attempt("lockPrediction", { kind: "final", scheduledTargetDate: now.date }, now.date);
      const pending = missing(now.date);
      if (pending.length && beforeCutoff()) await attempt("lockMethodPredictions", { kind:"final",scheduledTargetDate:now.date,methods:pending },now.date);
      const current = getTime();
      if (current.date === now.date && current.minute >= 465 && current.minute < 540 &&
        !report.get(now.date) && gp.get(now.date) && (!missing(now.date).length || (current.minute >= 510 && methods.get(now.date)))) {
        await attempt("generateDailyReport", {scheduledTargetDate:now.date}, now.date);
      }
    } finally {
      running = false;
    }
  };
}
