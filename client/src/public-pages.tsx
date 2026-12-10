import { useQuery } from "@tanstack/react-query";
import { publicDemo } from "./public-mode";
import { arrow, chgCls, fmtInt, fmtPct, fmtPrice, PageLink } from "./shared";

type MarketSnapshot = {
  indices: { name: string; date: string; close: number; changePct: number; change?: number }[];
  sectors: { date: string; rows: { name: string; changePct: number }[] };
};

export function usePublicSnapshot() {
  return useQuery({
    queryKey: ["public-market-snapshot"],
    enabled: publicDemo,
    staleTime: 60_000,
    queryFn: async (): Promise<MarketSnapshot> => {
      const response = await fetch("./market-snapshot.json");
      if (!response.ok) throw new Error("公開行情快照暫時無法讀取");
      return response.json();
    },
  });
}

export function PublicSectors({ compact = false, onShowAll }: { compact?: boolean; onShowAll?: () => void }) {
  const snapshot = usePublicSnapshot();
  const sectors = snapshot.data?.sectors;
  const ranked = [...(sectors?.rows ?? [])].sort((a, b) => b.changePct - a.changePct);
  const rows = compact ? [...ranked.slice(0, 3), ...ranked.slice(-3)] : ranked;
  return (
    <section className="card" aria-label="類股輪動">
      <h2>{compact ? "類股輪動" : "類股輪動總表"}</h2>
      {sectors ? <>
        <p className="sub">{sectors.date} 收盤・證交所類股指數漲跌幅{compact && "・漲跌各前三名"}</p>
        <div className="mkt-scroll">
          <table className="hold mkt">
            <thead className="band-real"><tr><th scope="col">類股</th><th scope="col">漲跌幅</th></tr></thead>
            <tbody>{rows.map(({ name, changePct }) => (
              <tr key={name}><td>{name}</td><td className={chgCls(changePct)}>{arrow(changePct)}{fmtPct(changePct)}</td></tr>
            ))}</tbody>
          </table>
        </div>
        {onShowAll && <PageLink label="查看全部類股 →" onClick={onShowAll} />}
      </> : <p className="sub" role="status">{snapshot.isError ? "公開行情快照暫時無法讀取。" : "正在讀取公開行情快照…"}</p>}
    </section>
  );
}

const examplePositions = [
  { code: "2330", name: "台積電", type: "個股", shares: 10, cost: 900, examplePrice: 950 },
  { code: "0050", name: "元大台灣50", type: "市值型 ETF", shares: 100, cost: 70, examplePrice: 72 },
];

export function PublicHoldings() {
  const cost = examplePositions.reduce((sum, row) => sum + row.shares * row.cost, 0);
  const value = examplePositions.reduce((sum, row) => sum + row.shares * row.examplePrice, 0);
  return (
    <div className="wrap">
      <section className="card">
        <h2>我的持有總覽</h2>
        <h3>示範帳戶・2 檔</h3>
        <p className="sub">虛構部位與示範報價（新台幣）</p>
        <div className="tiles">
          <div className="tile"><div className="lab">總市值</div><div className="val num">{fmtInt(value)}</div></div>
          <div className="tile"><div className="lab">未實現損益</div><div className="val num up">+{fmtInt(value - cost)}</div></div>
          <div className="tile"><div className="lab">總成本</div><div className="val num">{fmtInt(cost)}</div></div>
        </div>
        <div className="mkt-scroll">
          <table className="hold mkt">
            <thead className="band-real"><tr><th>代號／名稱</th><th>類別</th><th>股數</th><th>平均成本</th><th>示範價</th><th>市值</th><th>未實現損益</th></tr></thead>
            <tbody>{examplePositions.map((row) => (
              <tr key={row.code}>
                <td>{row.code}　{row.name}</td><td>{row.type}</td><td>{fmtInt(row.shares)}</td>
                <td>{fmtPrice(row.cost)}</td><td>{fmtPrice(row.examplePrice)}</td>
                <td>{fmtInt(row.shares * row.examplePrice)}</td>
                <td className="up">+{fmtInt(row.shares * (row.examplePrice - row.cost))}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </section>
      <section className="card">
        <h2>股息入帳紀錄</h2>
        <p className="sub">虛構入帳紀錄（新台幣）</p>
        <div className="mkt-scroll">
          <table className="hold mkt">
            <thead className="band-real"><tr><th>持股</th><th>持有單位</th><th>每單位配息</th><th>實收金額</th></tr></thead>
            <tbody><tr><td>0050　元大台灣50</td><td>100</td><td>1.00</td><td>100</td></tr></tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

const exampleOrders = [
  { date: "2026-11-24", side: "買進", shares: 500, price: 45 },
  { date: "2026-12-02", side: "賣出", shares: 500, price: 48 },
] as const;

export function PublicSimulation() {
  const [buy, sell] = exampleOrders;
  const profit = sell.shares * sell.price - buy.shares * buy.price;
  return (
    <div className="wrap">
      <section className="card">
        <h2>模擬交易</h2>
        <h3>示範帳戶・歷史交易紀錄</h3>
        <p className="sub">虛構帳本・新台幣</p>
        <div className="tiles">
          <div className="tile"><div className="lab">期初現金</div><div className="val num">{fmtInt(1_000_000)}</div></div>
          <div className="tile"><div className="lab">帳戶總值</div><div className="val num">{fmtInt(1_000_000 + profit)}</div></div>
          <div className="tile"><div className="lab">已實現價差（未計費用）</div><div className="val num up">+{fmtInt(profit)}</div></div>
        </div>
        <div className="mkt-scroll">
          <table className="hold mkt">
            <thead className="band-sim"><tr><th>日期</th><th>動作</th><th>標的</th><th>股數</th><th>成交價</th></tr></thead>
            <tbody>{exampleOrders.map((row) => (
              <tr key={row.date}><td>{row.date}</td><td>{row.side}</td><td>示範 ETF A</td><td>{fmtInt(row.shares)}</td><td>{fmtPrice(row.price)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
