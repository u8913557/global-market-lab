import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("authenticated Android writes are immediately reflected in the web ledger and vice versa", async () => {
  const dir = mkdtempSync(join(tmpdir(),"market-http-"));
  const port = Bun.listen({hostname:"127.0.0.1",port:0,socket:{data(){}}});
  const url = "http://127.0.0.1:" + port.port;
  const password = crypto.randomUUID();
  const headers = {authorization:"Basic " + Buffer.from("fixture:"+password).toString("base64"),"content-type":"application/json"};
  const snapshot = async () => (await fetch(url+"/sync/personal",{headers})).json() as Promise<any>;
  const action = async (action:string,args:object) => {
    const r = await fetch(url+"/actions",{headers,method:"POST",body:JSON.stringify({action,args})});
    expect(r.status).toBe(200);
    return (await r.json() as any).data;
  };
  const n = port.port;
  port.stop(true);
  const server = Bun.spawn([process.execPath,"server/src/serve.ts"],{
    env:{PATH:process.env.PATH, PORT:String(n), ENABLE_SCHEDULER:"0",AI_PROVIDER:"off",APP_USERNAME:"fixture",
      APP_PASSWORD:password,DATABASE_PATH:join(dir,"fixture.db")}, stdout:"ignore", stderr:"inherit"
  });
  try {
    for(let i=0;i<100;i++){
      if(await fetch(url+"/healthz").then(r=>r.ok).catch(()=>false)) break;
      await Bun.sleep(50);
    }
    expect((await fetch(url+"/sync/personal")).status).toBe(401);
    expect((await snapshot()).holdings).toEqual([]);
    const account="帳號一",symbol="1234",name="Test";
    const dividend={account,name,symbol,exDate:"2025-01-02",payDate:"2025-01-15",units:100,perUnit:1,grossAmount:100,netAmount:100,key:crypto.randomUUID()};
    const body=JSON.stringify({holdings:[{account,name,code:symbol,shares:100,averageCost:10,revision:null}],dividends:[dividend],deletedDividends:[]});
    for(let i=0;i<2;i++) expect((await fetch(url+"/sync/personal",{headers,method:"PUT",body})).status).toBe(200);
    expect((await action("getRealTrades",{})).positions[0].shares).toBe(100);
    expect((await snapshot()).dividends).toHaveLength(1);
    expect((await action("addRealTrade",{account,symbol,name,side:"buy",shares:10,price:10,feeCents:100,date:"2025-01-15",note:null})).ok).toBe(true);
    const synced=(await snapshot()).holdings[0];
    expect(synced.shares).toBe(110);
    expect(synced.buyFeeCents).toBe(0);
    expect(synced.shares*synced.averageCost).toBeCloseTo(1101,6); // buy fee folded into cost once
    expect((await fetch(url+"/sync/personal",{headers,method:"PUT",body})).status).toBe(409);
    expect((await snapshot()).holdings[0].shares).toBe(110);
    const id=(await snapshot()).dividends[0].id;
    const edit={id,account,name,symbol,currency:"台幣",exDate:"2025-01-02",payDate:"2025-01-15",
      units:100,perUnit:1.2,grossAmount:120,taxWithheld:0,nhiPremium:0,unclaimed:0,fee:0,
      netAmount:120,paymentMethod:"匯款",bankAccount:"",breakdown:[],source:"",note:null,confirmed:true};
    expect((await action("updateDividendRecord",edit)).ok).toBe(true);
    const edited=(await action("getDividendRecords",{})).records[0];
    expect(edited.netAmount).toBe(120);
    expect(edited.confirmed).toBe(true);
    // Duplicate of another record is refused, input preserved server-side (no write).
    expect((await action("addDividendRecord",{...edit,id:undefined,confirmed:undefined})).ok).toBe(false);
    expect((await action("updateDividendRecord",{...edit,id:id+999})).ok).toBe(false);
    expect((await action("deleteDividendRecord",{id})).ok).toBe(true);
    expect((await snapshot()).dividends).toEqual([]);
  } finally {
    server.kill();
    await server.exited;
    rmSync(dir,{recursive:true,force:true});
  }
},15000);
