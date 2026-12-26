import {useQuery} from "@tanstack/react-query";
import {useState} from "react";

type Status={accounts:string[];ai:string;configured:boolean;android:boolean;interval:number;scheduler:boolean;
  migration:{count:number;version:number};jobs:{name:string;success:number;failure:number;detail:string;next:number}[]};
async function ops(action:string,value?:unknown){
  const r=await fetch("/ops/"+action,{method:value===undefined?"GET":"POST",headers:{"x-gml":"1","content-type":"application/json"},body:JSON.stringify(value)});
  if(!r.ok)throw Error("操作失敗，請檢查權限或伺服器紀錄");
  return r;
}
const date=(ms:number)=>ms?new Date(ms).toLocaleString("zh-TW",{timeZone:"Asia/Taipei"}):"—";
export function Operations(){
  const [open,setOpen]=useState(false);
  const q=useQuery<Status>({queryKey:["ops"],queryFn:async()=> (await ops("status")).json(),enabled:open,refetchInterval:open?30000:false,retry:false});
  const s=q.data;
  return <details className="card" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary style={{cursor:"pointer"}}>系統設定與維護</summary>
    {q.isError&&<p role="alert">無法取得本機狀態，請確認同源 HTTPS 或 localhost 連線。</p>}
    {s&&<>
      <p>帳戶名稱（由 .env 設定）　{s.accounts.join(" ／ ")}　資料庫版本 {s.migration.version}（{s.migration.count} 次遷移）</p>
      <p>AI　{s.ai}・{s.configured?"已設定，尚未測試連線":"未啟用或設定不完整"}　Android 同步　{s.android?"已啟用":"未啟用"}</p>
      <label>排程 {s.scheduler?"開啟":"關閉"}　盤中行情　
        <select disabled={!s.scheduler} value={s.interval} onChange={async e=>{
          try{await ops("interval",Number(e.target.value));await q.refetch()}catch{alert("設定失敗")}
        }}>{[0,5,10,15,30].map(i=><option key={i} value={i}>{i?i+" 分鐘":"暫停"}</option>)}</select>
      </label>
      <details><summary>執行紀錄（台北時間）</summary><div style={{overflowX:"auto"}}>
      <table><thead><tr><th>工作</th><th>最近成功</th><th>最近失敗</th><th>下次排程</th></tr></thead>
      <tbody>{s.jobs.map(j=><tr key={j.name}><td>{j.name}</td><td>{date(j.success)}</td><td>{date(j.failure)} {j.detail}</td><td>{date(j.next)}</td></tr>)}</tbody></table></div></details>
    </>}
  </details>
}
