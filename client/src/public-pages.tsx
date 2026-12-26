import { usePublicSnapshot } from "./public-snapshot";
import { arrow, chgCls, fmtInt, fmtPct, fmtPrice, PageLink } from "./shared";
import { useState } from "react";
import { sections } from "./App/navigation";
import { PAGES, type PageKey } from "./data";
import { PageIcon } from "./App/search";
import { Dashboard } from "./App/dashboard";
import { HoldingsPage } from "./holdings";
import { days, quotes, receipts } from "./public-fixture";
import { strategies, labels } from "../../server/src/strategy-registry";

export function PublicSectors({
  compact = false,
  onShowAll,
}: {
  compact?: boolean;
  onShowAll?: () => void;
}) {
  const snapshot = usePublicSnapshot();
  const sectors = snapshot.data?.sectors;
  const ranked = [...(sectors?.rows ?? [])].sort(
    (a, b) => b.changePct - a.changePct,
  );
  const rows =
    compact && ranked.length > 6
      ? [...ranked.slice(0, 3), ...ranked.slice(-3)]
      : ranked;
  return (
    <section className="card" aria-label="類股輪動">
      <h2>{compact ? "類股輪動" : "類股輪動總表"}</h2>
      {sectors ? (
        <>
          <p className="sub">
            {sectors.date} 收盤・證交所類股指數漲跌幅
            {compact && "・漲跌各前三名"}
          </p>
          <div className="mkt-scroll">
            <table className="hold mkt">
              <thead className="band-real">
                <tr>
                  <th scope="col">類股</th>
                  <th scope="col">漲跌幅</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ name, changePct }) => (
                  <tr key={name}>
                    <td>{name}</td>
                    <td className={chgCls(changePct)}>
                      {arrow(changePct)}
                      {fmtPct(changePct)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {onShowAll && <PageLink label="查看全部類股 →" onClick={onShowAll} />}
        </>
      ) : (
        <p className="sub" role="status">
          {snapshot.isError
            ? "公開行情快照暫時無法讀取。"
            : "正在讀取公開行情快照…"}
        </p>
      )}
    </section>
  );
}

function DividendCalendar() {
  const [filter, set] = useState("合計");
  const rows = receipts.records.filter(
    (r) => filter === "合計" || r.account === filter,
  );
  return (
    <section className="card">
      <h2>股息入帳月曆・示範</h2>
      <div className="seg segwrap">
        {["合計", "帳號一", "帳號二"].map((k) => (
          <button
            key={k}
            className={filter === k ? "on" : ""}
            onClick={() => set(k)}
          >
            {k}
          </button>
        ))}
      </div>
      <p>
        實收 NT$ {fmtInt(rows.reduce((t, r) => t + r.netAmount, 0))}・
        {rows.length} 筆
      </p>
      <div className="mkt-scroll">
        <table className="hold mkt">
          <thead className="band-real">
            <tr>
              <th>發放日</th>
              <th>標的</th>
              <th>除息日</th>
              <th>實收</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.payDate}</td>
                <td>
                  {r.symbol} {r.name}
                </td>
                <td>{r.exDate}</td>
                <td>{fmtInt(r.netAmount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function StrategyPreview({ page }: { page: PageKey }) {
  const [method, set] = useState(
    strategies[0].key as (typeof strategies)[number]["key"],
  );
  const [count, setCount] = useState(40);
  const title = PAGES.find((p) => p.key === page)!.label;
  const current = strategies.find((m) => m.key === method)!;
  const series = days.slice(-count - 1);
  const first = series[0]!.closes["0050"]!;
  const last = series.at(-1)!.closes["0050"]!;
  const quantity = current.number * 10;
  let peak = 0,
    dd = 0;
  for (const d of series) {
    const price = d.closes["0050"]!;
    peak = Math.max(peak, price);
    dd = Math.min(dd, price / peak - 1);
  }
  if (page === "backtest")
    return (
      <section className="card">
        <h2>回測・買入持有基準</h2>
        <p className="sub">
          0050
          合成價格，每五天一筆。僅示範價格報酬，不計息、稅費。完整策略運算需自架版。
        </p>
        <div className="seg">
          {[20, 40, 80].map((n) => (
            <button
              key={n}
              className={n === count ? "on" : ""}
              onClick={() => setCount(n)}
            >
              {n} 期
            </button>
          ))}
        </div>
        <p>
          {series[0]!.date} ～ {series.at(-1)!.date}・{fmtPrice(first)} →{" "}
          {fmtPrice(last)}
        </p>
        <div className="tiles">
          <div className="tile">
            <div className="lab">期間報酬</div>
            <div className="val num">{fmtPct((last / first - 1) * 100)}</div>
          </div>
          <div className="tile">
            <div className="lab">最大回撤</div>
            <div className="val num">{fmtPct(dd * 100)}</div>
          </div>
        </div>
      </section>
    );
  if (page === "ai" || page === "warroom")
    return (
      <section className="card">
        <h2>{title}・示範摘要</h2>
        <h3>持股觀察</h3>
        <p>
          示範組合透過多檔 ETF 與個股持有相同公司，可至「資產 → 持股 →
          分析」檢查合併曝險。
        </p>
        <h3>配息追蹤</h3>
        <p>
          合成帳本共收到 {fmtInt(receipts.totalNet)} 元，其中 800 元已再投入。
        </p>
        <p className="sub">此為範例文字，公開版未連接 AI 服務。</p>
      </section>
    );
  return (
    <section className="card">
      <h2>
        {title}・{page === "sim" ? "策略比較" : "方法比較"}
      </h2>
      <p className="sub">以下為虛構範例，並非模型預測或歷史績效。</p>
      <div className="seg segwrap">
        {strategies.map((m) => (
          <button
            key={m.key}
            className={m.key === method ? "on" : ""}
            onClick={() => set(m.key)}
          >
            方法 {m.number}
          </button>
        ))}
      </div>
      <h3>{labels[method]}</h3>
      {page === "sim" ? (
        <>
          <p>示範帳戶・期初 NT$ 100,000・未計手續費</p>
          <p>
            剩餘現金 {fmtInt(100000 - quantity * first)} 元 ・ 未實現損益{" "}
            {fmtInt((last - first) * quantity)} 元
          </p>
          <h3>交易紀錄</h3>
          <p>
            {series[0]!.date}　買進 0050　{quantity} 股 × {fmtPrice(first)} 元
          </p>
        </>
      ) : (
        <>
          <p>
            判斷週期・
            {
              { daily: "次日", intraday: "盤中", weekly: "每週" }[
                current.window
              ]
            }
          </p>
          <div className="mkt-scroll">
            <table className="hold mkt">
              <thead className="band-real">
                <tr>
                  <th>方法</th>
                  <th>示範命中數</th>
                  <th>樣本數</th>
                </tr>
              </thead>
              <tbody>
                {strategies.map((m) => (
                  <tr key={m.key}>
                    <td>{labels[m.key]}</td>
                    <td>{8 + (m.number % 5)}</td>
                    <td>20</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
export function PublicApp() {
  const [page, select] = useState<PageKey>("today");
  const [query, search] = useState("");
  const snapshot = usePublicSnapshot(),
    data = snapshot.data;
  // 公開展示無本機維護後端，不顯示設定分類（P4 六分類僅自架版）。
  const navSections = sections.filter((s) => s.key !== "settings");
  const group =
    navSections.find((s) => s.items.includes(page)) ?? navSections[0]!;
  function go(key: PageKey) {
    select(key);
    window.scrollTo(0, 0);
  }
  // 子頁提示（與 Space／自架版同步）：分類按鈕標出子頁數，子頁列
  // 標明所屬分類與完整對照。公開展示只有五分類共 11 頁，對照行
  // 只列可見分類，不暴露設定頁。
  const pageLabel = (key: string) =>
    PAGES.find((p) => p.key === key)?.label ?? key;
  const sectionSubLabels = (section: (typeof navSections)[number]) =>
    section.items.map(pageLabel).join("、");
  const visiblePageCount = navSections.reduce(
    (n, section) => n + section.items.length,
    0,
  );
  function buttons(mobile = false) {
    return navSections.map((s) => (
      <button
        key={s.key}
        className={s === group ? "on" : ""}
        aria-current={s === group ? "page" : undefined}
        aria-label={`${s.label}分類，共 ${s.items.length} 個子頁：${sectionSubLabels(s)}`}
        title={`${s.label}分類子頁：${sectionSubLabels(s)}`}
        onClick={() => go(s.key)}
      >
        {mobile && (
          <span className="ic" aria-hidden="true">
            <PageIcon pageKey={s.key} />
          </span>
        )}
        {mobile ? (
          <span>
            {s.label}
            {s.items.length > 1 && (
              <span className="nav-count" aria-hidden="true">
                {s.items.length}頁
              </span>
            )}
          </span>
        ) : (
          <>
            {s.label}
            {s.items.length > 1 && (
              <span className="nav-count" aria-hidden="true">
                {s.items.length}頁
              </span>
            )}
          </>
        )}
      </button>
    ));
  }
  const overview = (
    <section className="card">
      <h2>大盤總覽</h2>
      <div className="tiles">
        {data?.indices.map((r) => (
          <div className="tile" key={r.name}>
            <div className="lab">{r.name}・收盤</div>
            <div className="val num">{fmtPrice(r.close)}</div>
            <div className="note">
              <span className={chgCls(r.changePct)}>
                {arrow(r.changePct)} {fmtPct(r.changePct)}
              </span>
              ・{r.date}
            </div>
          </div>
        ))}
        {data && (
          <div className="tile">
            <div className="lab">類股漲跌</div>
            <div className="val num">
              <span className={chgCls(1)}>
                ▲ {data.sectors.rows.filter((r) => r.changePct > 0).length}
              </span>
              　
              <span className={chgCls(-1)}>
                ▼ {data.sectors.rows.filter((r) => r.changePct < 0).length}
              </span>
            </div>
            <div className="note">
              {data.sectors.date}・共 {data.sectors.rows.length} 類
            </div>
          </div>
        )}
      </div>
    </section>
  );
  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)" }}>
      <header className="topbar">
        <div className="topbar-in">
          <div className="brand">
            我的台股<small>TAIWAN MARKET</small>
          </div>
          <nav className="topnav" aria-label="主要頁面">
            {buttons()}
          </nav>
          <div className="top-right">
            <button
              className="btn"
              disabled={snapshot.isFetching}
              onClick={() => void snapshot.refetch()}
            >
              {snapshot.isFetching ? "讀取中…" : "重讀快照"}
            </button>
          </div>
        </div>
      </header>
      <main>
        <div className="wrap cat-subbar-wrap">
          <div className="cat-subbar">
            <span className="cat-subbar-lab">
              {group.label}分類
              <span className="cat-subbar-hint">
                子頁面（共 {group.items.length} 頁）
                {group.items.length > 1 ? "，點選切換：" : "："}
              </span>
            </span>
            <div
              className="seg segwrap compact"
              role="group"
              aria-label={`${group.label}分類子頁面`}
            >
              {PAGES.filter((p) => group.items.includes(p.key)).map((p) => (
                <button
                  key={p.key}
                  className={page === p.key ? "on" : ""}
                  aria-current={page === p.key ? "page" : undefined}
                  aria-pressed={page === p.key}
                  aria-label={`${group.label}分類子頁：${p.label}`}
                  onClick={() => go(p.key)}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <span className="cat-subbar-now" aria-live="polite">
              目前：{group.label} › {pageLabel(page)}
            </span>
          </div>
          <p className="cat-subbar-map">
            全部 {visiblePageCount} 頁都在五分類裡：
            {navSections
              .map((section) => `${section.label}（${sectionSubLabels(section)}）`)
              .join("｜")}
          </p>
          <p className="sub">
            公開展示・指數與類股為公開收盤快照。個股價格、持股、配息及策略紀錄均為合成示範，無法下單或同步。
          </p>
          {snapshot.isError && (
            <p role="alert">行情快照讀取失敗，請按「重讀快照」重試。</p>
          )}
        </div>
        {page === "holdings" ? (
          <HoldingsPage
            demoQuotes={quotes}
            ledger={undefined}
            refreshing={false}
            quoteFetchedAt={null}
            nowMs={Date.now()}
            onGoDetail={(code) => {
              search(code);
              go("watchlist");
            }}
          />
        ) : (
          <div className="wrap">
            {page === "today" ? (
              <Dashboard
                names={["大盤總覽", "類股輪動", "股息入帳月曆"]}
                stamp={"收盤快照 " + (data?.indices[0]?.date ?? "讀取中")}
              >
                {overview}
                <PublicSectors compact onShowAll={() => go("market")} />
                <DividendCalendar />
              </Dashboard>
            ) : page === "calendar" ? (
              <DividendCalendar />
            ) : page === "report" ? (
              <>
                <section className="card">
                  <h2>日報・收盤摘要</h2>
                  {data?.indices.map((r) => (
                    <p key={r.name}>
                      {r.date}　{r.name}收在 {fmtPrice(r.close)} 點，漲跌幅{" "}
                      {fmtPct(r.changePct)}。
                    </p>
                  ))}
                </section>
                <PublicSectors compact />
              </>
            ) : page === "market" ? (
              <PublicSectors />
            ) : page === "watchlist" ? (
              <section className="card">
                <h2>觀察名單・示範價</h2>
                <input
                  type="search"
                  placeholder="搜尋代號或名稱"
                  aria-label="搜尋代號或名稱"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                <div className="tiles">
                  {quotes
                    .filter((r) => (r.name + r.symbol).includes(query.trim()))
                    .map((r) => (
                      <div className="tile" key={r.symbol}>
                        <div className="lab">
                          {r.symbol} {r.name}
                        </div>
                        <div className="val num">{fmtPrice(r.latest)}</div>
                        <div className={chgCls(r.changePct)}>
                          較前期 {fmtPct(r.changePct)}
                        </div>
                      </div>
                    ))}
                </div>
              </section>
            ) : (
              <StrategyPreview page={page} />
            )}
          </div>
        )}
      </main>
      <nav className="bottomnav" aria-label="主要頁面">
        <div className="bottomnav-in">{buttons(true)}</div>
      </nav>
    </div>
  );
}
