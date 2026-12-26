
import * as schema from "../src/schema";
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { personalSync } from "../src/personal-sync";
import { Actions } from "../src/actions";

function fixture() {
  const sqlite = new Database(":memory:");
  const db = drizzle(sqlite);
  migrate(db, { migrationsFolder: "drizzle" });
  const personal = personalSync(sqlite);
  const ctx = { db: () => db, personal, invalidateQueries() {} } as any;
  return { sqlite, ctx, personal };
}
const holding = { account: "帳號一", code: "1234", name: "Fixture", shares: 100, averageCost: 10, revision: null };
const batch = { holdings: [holding], dividends: [], deletedDividends: [] };
test("a synced position is available even without a web trade", async () => {
  const { ctx, personal, sqlite } = fixture();
  personal.write.immediate(personal.updates.parse(batch));
  const action = Actions.getRealTrades;
  const data = action.response.parse(await action.handler(ctx, {}));
  expect(data.positions[0]?.shares).toBe(100);
  expect(data.trades).toHaveLength(0);
  sqlite.close();
});

test("buy fee folds into average cost once, never added on top", async () => {
  const { ctx, personal, sqlite } = fixture();
  const a = Actions.addRealTrade;
  const trade = { account: holding.account, symbol: holding.code, name: "Fixture", date: "2025-01-02", price: 10, shares: 100, note: null };
  for (const row of [{side:"buy",feeCents:200},{side:"sell",shares:50,price:11,feeCents:100},{side:"buy",shares:10}]) {
    expect((await a.handler(ctx, a.request.parse({...trade,...row}))).ok).toBe(true);
  }
  const pos=personal.positionSnapshot()[0]!;
  expect(pos.shares).toBe(60);
  expect(pos.buyFeeCents).toBe(0);
  expect(pos.shares*pos.averageCost).toBeCloseTo(601,6); // 50x10.02 + 10x10, fee counted once
  expect(sqlite.query("SELECT realized_pnl FROM real_trades WHERE side='sell'").get()).toEqual({realized_pnl:48});
  sqlite.close();
});

test("legacy synced buyFeeCents folds into average cost, total unchanged", async () => {
  const {ctx,personal,sqlite}=fixture();
  personal.write.immediate(personal.updates.parse({...batch,holdings:[{...holding,buyFeeCents:123}]}));
  const a=Actions.getRealTrades;
  const base=a.response.parse(await a.handler(ctx,{})).bases[0]!;
  expect(base.through).toBe(0);
  expect(base.buyFeeCents).toBe(0);
  expect(base.shares*base.averageCost).toBeCloseTo(1001.23,6); // 100x10 + 1.23 fee, not double counted
  // retrying the same legacy batch stays accepted and unchanged
  expect(personal.write.immediate(personal.updates.parse({...batch,holdings:[{...holding,buyFeeCents:123}]}))).not.toBeNull();
  expect(personal.positionSnapshot()[0]!.shares*personal.positionSnapshot()[0]!.averageCost).toBeCloseTo(1001.23,6);
  sqlite.close();
});

test("stored legacy checkpoint fee migrates into average cost on startup", () => {
  const {personal,sqlite}=fixture();
  personal.write.immediate(personal.updates.parse(batch));
  sqlite.query("UPDATE synced_holdings SET buy_fee_cents=250").run();
  const migrated=personalSync(sqlite);
  const pos=migrated.positionSnapshot()[0]!;
  expect(pos.buyFeeCents).toBe(0);
  expect(pos.shares*pos.averageCost).toBeCloseTo(1002.5,6);
  sqlite.close();
});

test("pre-import client resend does not erase the folded fee", () => {
  const {personal,sqlite}=fixture();
  personal.write.immediate(personal.updates.parse(batch));
  const before=personal.snapshot().holdings[0]!;
  Bun.env.HOLDINGS_ACCOUNT_1_BUY_FEES="2.50";
  try {
    const imported=personalSync(sqlite);
    expect(imported.positionSnapshot()[0]!.shares*imported.positionSnapshot()[0]!.averageCost).toBeCloseTo(1002.5,6);
    // exact resend based on the pre-import revision: no-op, fee kept
    const resend={...batch,holdings:[{...holding,revision:before.revision}]};
    expect(imported.write.immediate(imported.updates.parse(resend))).not.toBeNull();
    expect(imported.positionSnapshot()[0]!.shares*imported.positionSnapshot()[0]!.averageCost).toBeCloseTo(1002.5,6);
    // changed values on the stale base: conflict, fee kept
    const changed={...batch,holdings:[{...holding,shares:90,revision:before.revision}]};
    expect(imported.write.immediate(imported.updates.parse(changed))).toBeNull();
    expect(imported.positionSnapshot()[0]!.shares).toBe(100);
  } finally { delete Bun.env.HOLDINGS_ACCOUNT_1_BUY_FEES; }
  sqlite.close();
});

test("duplicate holding keys and stale receipt revisions cannot change positions", () => {
  const {personal,sqlite}=fixture();
  expect(personal.updates.safeParse({...batch,holdings:[holding,{...holding,shares:2}]}).success).toBe(false);
  const draft={key:crypto.randomUUID(),account:holding.account,symbol:"1234",name:"Fixture",exDate:"2025-01-01",payDate:"2025-01-03",units:10,perUnit:1,grossAmount:10,netAmount:10};
  const data=personal.write.immediate(personal.updates.parse({...batch,holdings:[],dividends:[draft]}))!;
  const id=(data.dividends[0] as any).id;
  expect(personal.write.immediate(personal.updates.parse({...batch,deletedDividends:[id],deleteVersions:{[id]:0}}))).toBeNull();
  expect(personal.snapshot().dividends).toHaveLength(1);
  expect(personal.positionSnapshot()).toHaveLength(0);
  sqlite.close();
});

import { createMorningScheduler } from "../src/scheduler";
test("scheduler saves successful action results without an HTTP envelope",async()=>{
  const {sqlite}=fixture();
  const date="2025-02-10";
  const tick=createMorningScheduler(async name=>({ok:name==="lockPrediction",targetDate:date}),sqlite,()=>new Date(date+"T07:35:00+08:00"));
  await tick();
  expect(sqlite.query("select job from scheduled_morning_runs").all()).toEqual([{job:"lockPrediction"}]);
  sqlite.close();
});

import { isSession,nextSessionDate,closures } from "../src/trading-calendar";
test("TWSE skips settlement-only days, holidays and weekends",()=>{
  expect(nextSessionDate("2026-02-11")).toBe("2026-02-23");
  expect(nextSessionDate("2026-12-24")).toBe("2026-12-28");
  expect(isSession("2027-01-04")).toBe(true);
  expect(closures([["2027-01-04","年初開始交易日"],["2027-02-02","市場無交易"]],2027)).toEqual(["2027-02-02"]);
});

import { canLock } from "../src/trading-calendar";
test("target survives validation and final closes at market open",()=>{
  const date="2026-12-28";
  for(const action of [Actions.lockPrediction,Actions.lockMethodPredictions]){
    expect(action.request.parse({kind:"final",scheduledTargetDate:date}).scheduledTargetDate).toBe(date);
  }
  const now={today:date,minutes:455};
  expect(canLock(date,"final",now,date)).toBe(true);
  expect(canLock(date,"final",{...now,minutes:540},date)).toBe(false);
  expect(canLock(date,"final",now,"2026-12-29")).toBe(false);
  expect(canLock("2026-12-29","final",now)).toBe(false);
});

test("recordPrediction cannot replace a finalized probability",async()=>{
  const {sqlite,ctx}=fixture();
  const a=Actions.recordPrediction;
  for(const probability of [60,10]) await a.handler(ctx,a.request.parse({date:"2026-02-02",kind:"final",probability}));
  expect(sqlite.query("SELECT probability FROM market_predictions").get()).toEqual({probability:60});
  sqlite.close();
});

test("partial locks retry only missing methods before report generation",async()=>{
  const {sqlite}=fixture(),date="2026-02-02";
  const requests:any[]=[];
  drizzle(sqlite).insert(schema.marketPredictions).values({date,probability:50}).run();
  drizzle(sqlite).insert(schema.methodPredictions).values({date,method:"tech",probability:50}).run();
  const tick=createMorningScheduler(async (name,args)=>{
    requests.push({name,args});
    return {ok:true,targetDate:date};
  },sqlite,()=>new Date(date+"T08:00:00+08:00"));
  await tick();await tick();
  expect(requests).toHaveLength(2);
  expect(requests[0].args.methods).not.toContain("tech");
  expect(requests[0].args.methods).toContain("bbands");
  sqlite.close();
});

import { mergeSeries, newer, cacheLifetime } from "../src/snapshot-cache";
test("partial quotes never erase a newer market series",()=>{
  const row=(key:string,date:string)=>({def:{key},days:[{date}]});
  const prior=[row("a","2025-01-09"), row("b","2025-01-01")];
  expect(mergeSeries(prior,[])).toEqual(prior);
  expect(mergeSeries(prior,[row("a","2025-01-08"),row("b","2025-01-02")])).toEqual([prior[0]!,row("b","2025-01-02")]);
  expect(newer("2025-01-01",null,d=>d)).toBe("2025-01-01");
  expect(cacheLifetime(true)).toBeLessThan(cacheLifetime(false));
});

import {strategies, labels, scheduledMethods} from "../src/strategy-registry";
test("method order and daily eligibility are shared",()=>{
  expect(strategies.map(m=>m.number)).toEqual([1,2,3,4,5,6,7,8]);
  expect(Object.keys(labels)).toHaveLength(8);
  expect(scheduledMethods(false)).toEqual(["tech","arima","hht","bbands"]);
  expect(scheduledMethods(true)).toContain("lstm");
});

import {weeklyReport} from "../src/strategy-registry";
test("weekly estimates stay separate from daily probabilities",()=>{
  expect(weeklyReport([]).status).toBe("本週待更新");
  const w=weeklyReport([{windowDays:60,expectedPct:1.2}]);
  expect(w.method).toBe("weekly");
  expect(w.probability).toBeNull();
  expect(w.basis).toContain("1.20%");
});

import {withStore,storeCtx} from "../src/action-context";
test("overlapping async actions never see another request context",async()=>{
  const a=fixture(), b=fixture();
  await Promise.all([a,b].map(({ctx})=>withStore(ctx,async()=>{
    await Promise.resolve();
    expect(storeCtx()).toBe(ctx);
  })));
  expect(storeCtx()).toBeNull();
  a.sqlite.close();b.sqlite.close();
});

test("replacing a dividend in the same sync batch survives retries", () => {
  const {personal, sqlite} = fixture();
  const receipt = {key:crypto.randomUUID(), account:holding.account, symbol:holding.code, name:"Test",
    exDate:"2025-01-02", payDate:"2025-01-15", units:10, perUnit:2, grossAmount:20, netAmount:20};
  const put = (key:string, deletedDividends:number[]) => personal.write.immediate(personal.updates.parse({
    holdings:[], dividends:[{...receipt,key}], deletedDividends,
  }));
  const old = put(receipt.key, [])!.dividends[0] as {id:number};
  expect(()=>put(receipt.key,[old.id])).toThrow();
  expect(personal.snapshot().dividends).toHaveLength(1);
  const key = crypto.randomUUID();
  expect(put(key, [old.id])!.dividends).toHaveLength(1);
  expect(put(key, [old.id])!.dividends).toHaveLength(1);
  sqlite.close();
});

test("unchanged Android echo keeps local trades editable",async()=>{
 const {ctx,personal,sqlite}=fixture();
 const a=Actions.addRealTrade;
 await a.handler(ctx,a.request.parse({account:holding.account,symbol:holding.code,name:"Fixture",date:"2025-01-02",price:10,shares:100,note:null,side:"buy"}));
 personal.write.immediate(personal.updates.parse({...batch,holdings:personal.snapshot().holdings}));
 expect(sqlite.query("SELECT COUNT(*) AS n FROM synced_holdings").get()).toEqual({n:0});
 sqlite.close();
});

test("invalid calendar and future trades rejected",()=>{for(const date of ["2025-02-29","2999-01-01"]) expect(Actions.addRealTrade.request.safeParse({account:holding.account,symbol:"1234",side:"buy",date,price:10,shares:100,name:"Fixture",note:null}).success).toBe(false)});

import {quoteCodes,heldCodes} from "../src/services/universe";
test("news and badges use active positions only",async()=>{
 const {ctx,personal,sqlite}=fixture();
 expect([...heldCodes(ctx)]).toEqual([]);
 expect((await Actions.getHoldingsNews.handler(ctx,{})).items).toEqual([]);
 personal.write.immediate(personal.updates.parse(batch));
 expect([...heldCodes(ctx)]).toEqual(["1234"]);
 expect(quoteCodes(ctx)).toContain("1234");
 sqlite.close();
});

test("history accepts trade symbols up to ten chars",()=>{expect(Actions.getHoldingsValueHistory.request.safeParse({symbols:["123456789A"]}).success).toBe(true)});

import {sameSession,valuationDay} from "../src/shared/valuation";
test("exclude older prices from totals",()=>{const day=valuationDay(["2025-01-03","2025-01-02"]); expect(sameSession("2025-01-02",day)).toBe(false);expect(sameSession(day,day)).toBe(true)});

import {judgeQuoteFreshness,taipeiClockOf} from "../src/shared/quote-session";
test("post close anchor accepts final print",()=>expect(judgeQuoteFreshness({tradeDate:"2025-01-03",tradeTime:"13:30"},taipeiClockOf(Date.parse("2025-01-03T15:00:00+08:00"))).stale).toBe(false));

import {judgeQuoteFreshness as judgeWithCalendar} from "../src/shared-market-runtime";
test("weekday holiday intraday is non-trading day, previous close not stale",()=>{const f=judgeWithCalendar({tradeDate:"2026-12-24",tradeTime:"13:30"},taipeiClockOf(Date.parse("2026-12-25T10:00:00+08:00")));expect(f.sessionState).toBe("non_trading_day");expect(f.stale).toBe(false)});
test("trading day intraday stale anchor still stale",()=>{const f=judgeWithCalendar({tradeDate:"2026-12-23",tradeTime:"13:30"},taipeiClockOf(Date.parse("2026-12-24T10:00:00+08:00")));expect(f.sessionState).toBe("intraday");expect(f.stale).toBe(true)});

import {paidBy} from "../src/shared/receipts";
test("manual pending overrides date",()=>{expect(paidBy({payDate:"2025-01-01",confirmed:false},"2025-01-02")).toBe(false);expect(paidBy({payDate:"2025-01-01"},"2025-01-02")).toBe(true)});

import {operations} from "../src/operations";
test("operations require same origin and persist schedule",async()=>{
 const {sqlite}=fixture(),op=operations(sqlite,true);
 const url="http://localhost/ops/interval";
 expect((await op.handle(new Request(url))).status).toBe(403);
 await op.handle(new Request(url,{method:"POST",headers:{"x-gml":"1","sec-fetch-site":"same-origin"},body:"15"}));
 expect(operations(sqlite,true).interval()).toBe(15);
 sqlite.close();
});

import {backups} from "../src/backups";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
test("isolated snapshot validates, restores, rolls back and rejects schema drift",()=>{
 const {personal,sqlite}=fixture();
 const dir=mkdtempSync(join(tmpdir(),"review-db-"));
 try{
  const service=backups(sqlite,dir);
  personal.write.immediate(personal.updates.parse(batch));
  const saved=service.create("manual");
  expect(()=>service.file("../app.db")).toThrow();
  expect(service.inspect(saved)).toMatchObject({checkpoints:1});
  sqlite.exec("DELETE FROM synced_holdings");
  const undo=service.restore(saved);
  expect(personal.positionSnapshot()[0]?.shares).toBe(100);
  service.restore(undo);
  expect(personal.positionSnapshot()).toHaveLength(0);
  sqlite.exec("CREATE TABLE drift(n INTEGER)");
  expect(()=>service.restore(saved)).toThrow();
 }finally{sqlite.close();rmSync(dir,{recursive:true,force:true})}
});

test("reinvestment respects pay date, balance, fees and cancellation",async()=>{
 const {ctx,personal,sqlite}=fixture();
 personal.write.immediate(personal.updates.parse({holdings:[],deletedDividends:[],dividends:[{key:crypto.randomUUID(),account:"",symbol:"1234",name:"Test",exDate:"2025-01-01",payDate:"2025-01-05",units:100,perUnit:1,grossAmount:100,netAmount:100}]}));
 const a=Actions.addRealTrade;
 const buy=(date:string,cents:number)=>a.handler(ctx,a.request.parse({date,symbol:"1234",account:holding.account,name:"",price:10,shares:10,feeCents:100,side:"buy",note:null,dividendCents:cents}));
 expect((await buy("2025-01-03",5000)).ok).toBe(false);
 expect((await buy("2025-01-07",8000)).ok).toBe(true);
 expect((await buy("2025-01-08",2001)).ok).toBe(false);
 expect(personal.available("2025-01-06","2025-01-08")).toBe(2000);
 expect(personal.positionSnapshot()[0]?.averageCost).toBe(10.1);
 expect(()=>personal.write.immediate(personal.updates.parse({holdings:[],deletedDividends:[1],dividends:[]}))).toThrow();
 expect(personal.confirmReceipt(1,false,"2025-01-08")).toBe(0);
 sqlite.close();
});

import {performance as measure} from "../src/shared/performance";
test("year return excludes external cash and offsets reinvested dividends",()=>{
 const r=measure([{date:"2024-04-01",total:100},{date:"2025-04-01",total:110}],[{date:"2025-01-01",amount:10},{date:"2025-01-01",amount:-10}]);
 expect(r?.profit).toBe(10);expect(r?.twr).toBeCloseTo(.1);expect(r?.xirr).toBeCloseTo(.1);
 expect(measure([{date:"2025-01-01",total:100},{date:"2025-02-01",total:180}],[{date:"2025-02-01",amount:-100}])?.drawdown).toBeCloseTo(-.2);
 expect(measure([],[])).toBeNull();
});

test("ETF look-through excludes snapshots beyond requested day",async()=>{
 const {ctx,sqlite}=fixture();
 for(const date of ["2025-01-10","2025-02-10"])sqlite.query("INSERT INTO etf_constituents(etf_code,constituent_code,weight,data_date,fetched_at) VALUES ('0050','1234',25,?,0)").run(date);
 const a=Actions.getEtfConstituents;
 const result=await a.handler(ctx,a.request.parse({asOf:"2025-01-31"}));
 expect(result.etfs.find(e=>e.etfCode==="0050")?.dataDate).toBe("2025-01-10");
 sqlite.close();
});

import {plan} from "../src/shared/rebalance";
test("preview buys only underweight shares without spending more than budget",()=>{
 const rows=[{code:"A",mv:800,shares:8},{code:"B",mv:200,shares:2}];
 const p=plan(rows,{A:50,B:50},250);
 expect(p?.orders.map(o=>o.qty)).toEqual([0,2]);expect(p?.cash).toBe(50);
 expect(plan(rows,{A:30,B:50},250)).toBeNull();
 expect(plan(rows,{A:50,B:50},-1)).toBeNull();
});

import {eligibleShares} from "../src/shared/receipts";
test("ex-date purchase is excluded and later sale preserves entitlement",()=>expect(eligibleShares(120,"2025-01-02",[{date:"2025-01-02",side:"buy",shares:30},{date:"2025-01-04",side:"sell",shares:10}])).toBe(100));

import {jobKey} from "../src/operations";
test("schedule keys isolate distinct quote and board runs",()=>expect(jobKey("batch",{batch:"quotes"})).not.toBe(jobKey("batch",{batch:"boards"})));

test("five synced portfolio actions share the Space interface", async () => {
  const { ctx, personal, sqlite } = fixture();
  personal.write.immediate(personal.updates.parse(batch));
  sqlite.query(
    "INSERT INTO dividend_records(symbol,account,name,ex_date,pay_date,units,per_unit,gross_amount,net_amount,source,created_at,updated_at) VALUES ('1234','帳號一','Fixture','2025-01-10','2025-02-10',100,1,100,100,'notice',0,0)",
  ).run();
  sqlite.query(
    "INSERT INTO real_trades(date,account,symbol,name,side,shares,price,amount,fee_cents,note,created_at) VALUES ('2025-02-11','帳號一','1234','Fixture','buy',10,10,100,0,'=SUM(A1)',0)",
  ).run();
  sqlite.query("INSERT INTO reinvestments(id,cents) VALUES (1,6000)").run();

  // income prefs: empty, save both, partial update keeps the other
  const getPrefs = Actions.getIncomePrefs;
  expect(await getPrefs.handler(ctx, {})).toEqual({ annualGoal: 0, targets: {} });
  const setPrefs = Actions.setIncomePrefs;
  expect((await setPrefs.handler(ctx, setPrefs.request.parse({ annualGoal: 120000, targets: { "0050": 60, "00878": 40 } }))).ok).toBe(true);
  expect(await getPrefs.handler(ctx, {})).toEqual({ annualGoal: 120000, targets: { "0050": 60, "00878": 40 } });
  expect((await setPrefs.handler(ctx, setPrefs.request.parse({ annualGoal: 0 }))).ok).toBe(true);
  expect(await getPrefs.handler(ctx, {})).toEqual({ annualGoal: 0, targets: { "0050": 60, "00878": 40 } });

  // confirm: missing id, unconfirm blocked once reinvested, confirm ok
  const confirm = Actions.confirmDividendRecord;
  expect((await confirm.handler(ctx, { id: 999, confirmed: true })).ok).toBe(false);
  expect((await confirm.handler(ctx, { id: 1, confirmed: false })).ok).toBe(false);
  expect((await confirm.handler(ctx, { id: 1, confirmed: true })).ok).toBe(true);
  expect(personal.receiptStatus().get(1)).toBe(true);

  // export: sections, derived funding source, formula-injection guard
  const exp = Actions.exportPortfolioData;
  const csv = await exp.handler(ctx, { format: "csv" });
  expect(csv.filename).toMatch(/\.csv$/);
  expect(csv.content).toContain("# 持股（券商部位基準，手動交易另列）");
  expect(csv.content).toContain("帳號一,1234,100,10");
  expect(csv.content).toContain("mixed,60");
  expect(csv.content).toContain("'=SUM(A1)");
  expect(csv.content).toContain("已確認實收");
  const xls = await exp.handler(ctx, { format: "excel" });
  expect(xls.content).toContain('<Worksheet ss:Name="持股">');
  expect(xls.content).toContain('<Worksheet ss:Name="股息">');

  // maintenance: shape, counts, migrations, no key material
  const status = Actions.getMaintenanceStatus;
  const s = status.response.parse(await status.handler(ctx, {}));
  expect(s.accounts).toEqual(["帳號一", "帳號二"]);
  expect(s.counts).toEqual({ trades: 1, dividendRecords: 1, reinvestments: 1, etfConstituentRows: 0 });
  expect(s.migrations.applied).toBeGreaterThan(0);
  expect(s.ai.keyDisplayed).toBe(false);
  expect(typeof s.ai.provider).toBe("string");
  sqlite.close();
});
