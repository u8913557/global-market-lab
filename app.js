const integer = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const viewIds = ["today", "holdings", "boards", "simulation"];

function showView() {
  const fragment = window.location.hash.slice(1);
  const view = fragment === "dividends" ? "holdings" : viewIds.includes(fragment) ? fragment : "today";
  for (const id of viewIds) document.getElementById(id).hidden = id !== view;
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === "#" + view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

window.addEventListener("hashchange", showView);
showView();

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function numberClass(value) {
  return value > 0 ? "num up" : value < 0 ? "num down" : "num";
}

function signed(value, format) {
  return (value > 0 ? "+" : "") + format.format(value);
}

function tile(label, value, note, valueClass = "") {
  const card = element("article", null, "card");
  card.append(element("div", label, "muted"), element("strong", value, "metric " + valueClass));
  if (note) card.append(element("div", note, "muted"));
  return card;
}

function row(tableId, values, highlight) {
  const tr = element("tr");
  values.forEach((value, index) => {
    tr.append(element("td", value, index === highlight?.index ? numberClass(highlight.value) : ""));
  });
  document.getElementById(tableId).append(tr);
}

// Fictional fixtures for the display pages. No personal records are imported.
const holdings = [
  { symbol: "示範 ETF A", shares: 1200, average: 45, price: 48.25 },
  { symbol: "示範個股 B", shares: 750, average: 63.5, price: 61 },
  { symbol: "示範 ETF C", shares: 2000, average: 22, price: 22.4 },
];
let marketValue = 0;
let cost = 0;
for (const { symbol, shares, average, price } of holdings) {
  const value = shares * price;
  const profit = value - shares * average;
  marketValue += value;
  cost += shares * average;
  row("holding-rows", [
    symbol, integer.format(shares), decimal.format(average), decimal.format(price),
    integer.format(value), signed(profit, integer),
  ], { index: 5, value: profit });
}
document.getElementById("holding-metrics").append(
  tile("總市值", integer.format(marketValue), "示範資料・NT$"),
  tile("未實現損益", signed(marketValue - cost, integer), "示範資料・NT$", numberClass(marketValue - cost)),
);
for (const [name, date, perShare, shares] of [
  ["示範 ETF A", "2026-11-18", 0.6, 1200],
  ["示範 ETF C", "2026-12-02", 0.4, 2000],
]) {
  row("dividend-rows", [name, date, decimal.format(perShare), integer.format(shares), integer.format(perShare * shares)]);
}
row("simulation-rows", ["2026-11-24", "買進", "示範 ETF A", "500", "45.00"]);
row("simulation-rows", ["2026-12-02", "賣出", "示範 ETF A", "500", "48.00"]);

async function showMarket() {
  const status = document.getElementById("market-status");
  try {
    const response = await fetch("./market-snapshot.json");
    if (!response.ok) throw new Error("Snapshot unavailable");
    const { indices, sectors } = await response.json();
    const addIndex = (index) => tile(index.name, decimal.format(index.close),
      index.date + " " + index.time + "（台北）・" + signed(index.changePct, decimal) + "%");
    const [listed, otc] = indices;
    document.getElementById("session-date").textContent = listed.date + "・公開行情快照";
    document.getElementById("indices").append(
      addIndex(listed),
      tile("加權指數漲跌幅", signed(listed.changePct, decimal) + "%", listed.date, numberClass(listed.changePct)),
      addIndex(otc),
    );
    const ranked = [...sectors.rows].sort((a, b) => b.changePct - a.changePct);
    for (const [label, rows] of [
      ["收盤最強", ranked.slice(0, 3)],
      ["收盤最弱", ranked.slice(-3).reverse()],
    ]) {
      const group = element("div");
      const list = element("ul", null, "sector-list");
      for (const sector of rows) {
        const item = element("li");
        item.append(element("span", sector.name), element("span", signed(sector.changePct, decimal) + "%", numberClass(sector.changePct)));
        list.append(item);
      }
      group.append(element("h3", label), list);
      document.getElementById("sectors").append(group);
    }
    document.getElementById("sector-status").textContent = sectors.date + " 收盤・證交所類股指數";
    document.getElementById("boards-date").textContent = sectors.date + " 收盤・證交所類股指數";
    for (const sector of ranked) {
      row("sector-rows", [sector.name, signed(sector.changePct, decimal) + "%"], { index: 1, value: sector.changePct });
    }
    status.hidden = true;
  } catch {
    status.textContent = "公開行情快照目前無法讀取。";
  }
}

void showMarket();
