declare const __PUBLIC_DEMO__: boolean;
import { publicDemo } from "./public-mode";
import { ACCOUNT_1_LABEL, ACCOUNT_1_SHORT, ACCOUNT_2_LABEL, ACCOUNT_2_SHORT } from "./account-labels";
// 持股健檢 card (added 2026-12-12, user request 「先做持股健檢」).
// Three fact blocks over the two broker accounts combined, on
// exactly the holdings overview's basis: the caller passes the
// same per-code market values (live MIS quote × shares, both
// accounts summed per code) that feed the overview and the
// 損益貢獻分解 card, so every total here reconciles with the
// overview. ETF constituents come from the stored
// etf_constituents snapshots (each issuer's official holdings
// list — CMoney 持股明細 only as fallback for 00878 / 00687B /
// 00918 when the issuer site is unreachable, labelled per ETF
// on the card — refreshed monthly / by button) — opening the
// page never fetches issuer sites. Facts and reminders only;
// no buy/sell
// advice anywhere in this card.

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { InfoTip, fmtInt } from "./shared";
import { STALE, qk } from "./query-keys";

export type HealthRow = {
  code: string;
  name: string;
  mv: number;
  quoteDate: string;
};

// Category by tracked index / asset class (user-specified
// grouping, 2026-12-12). A holding outside the map (manual-trade
// additions) lands in 其他類 so the shares still sum to 100%.
const CATEGORIES: Array<{ label: string; codes: string[] }> = typeof __PUBLIC_DEMO__ !== "undefined" && __PUBLIC_DEMO__ ? [
  { label: "台灣50", codes: ["0050"] },
  { label: "高股息", codes: ["0056", "00878"] },
  { label: "個股", codes: ["2330"] },
] : [
  { label: "台灣50", codes: ["0050", "006208"] },
  { label: "高股息", codes: ["0056", "00878", "00919", "00918"] },
  { label: "半導體", codes: ["00891", "00927"] },
  { label: "美股", codes: ["00646", "00662", "009800"] },
  { label: "美債", codes: ["00679B", "00687B", "00937B"] },
  { label: "個股", codes: ["1101", "2884"] },
];

const SAME_INDEX_PAIRS: Array<{ a: string; b: string; index: string }> = typeof __PUBLIC_DEMO__ !== "undefined" && __PUBLIC_DEMO__ ? [] : [
  { a: "0050", b: "006208", index: "FTSE 台灣50 指數" },
  { a: "00662", b: "009800", index: "NASDAQ-100 指數" },
];

function pct1(v: number): string {
  return `${v.toFixed(1)}%`;
}

function dateLabel(iso: string): string {
  return iso ? iso.replaceAll("-", "/") : "—";
}

export function HoldingsHealthCard({
  rows,
  missingCount,
  twTotalMV,
  account2TotalMV,
  onGoDetail,
}: {
  rows: HealthRow[];
  missingCount: number;
  twTotalMV: number | null;
  account2TotalMV: number | null;
  onGoDetail: (code: string) => void;
}) {
  const queryClient = useQueryClient();
  const [showOthers, setShowOthers] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null);

  const [asOf,setAsOf]=useState("");
  const constQ = useQuery({
    queryKey: [...qk.etfConstituents(),asOf],
    queryFn: () => api.getEtfConstituents(asOf?{asOf}:{}),
    staleTime: STALE.daily,
  });
  const refresh = useMutation({
    mutationFn: (force: boolean) => api.refreshEtfConstituents({ force }),
    onSuccess: (r) => {
      setRefreshMsg(r.message);
      void queryClient.invalidateQueries({ queryKey: qk.etfConstituents() });
    },
    onError: () => {
      setRefreshMsg("成分股更新失敗，稍後再試一次。");
    },
  });

  const total = rows.reduce((s, r) => s + r.mv, 0);
  const sorted = useMemo(
    () =>
      [...rows]
        .sort((a, b) => b.mv - a.mv)
        .map((r) => ({ ...r, share: total > 0 ? (r.mv / total) * 100 : 0 })),
    [rows, total],
  );
  const priceDates = [...new Set(rows.map((r) => r.quoteDate).filter(Boolean))].sort();
  const priceDate = priceDates[priceDates.length - 1] ?? "";
  const top5 = sorted.slice(0, 5);
  const top5Share = top5.reduce((s, r) => s + r.share, 0);
  const over10 = sorted.filter((r) => r.share > 10);
  const mainRows = sorted.filter((r) => r.share >= 1);
  const otherRows = sorted.filter((r) => r.share < 1);
  const otherShare = otherRows.reduce((s, r) => s + r.share, 0);
  const otherMv = otherRows.reduce((s, r) => s + r.mv, 0);

  const shareByCode = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of sorted) m.set(r.code, r.share);
    return m;
  }, [sorted]);
  const nameByCode = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows) m.set(r.code, r.name);
    return m;
  }, [rows]);

  const categories = useMemo(() => {
    const claimed = new Set<string>();
    const cats = CATEGORIES.map((c) => {
      const members = c.codes
        .filter((code) => shareByCode.has(code))
        .map((code) => ({ code, share: shareByCode.get(code) ?? 0 }));
      for (const m of members) claimed.add(m.code);
      return {
        label: c.label,
        members,
        share: members.reduce((s, m) => s + m.share, 0),
        mv: members.reduce(
          (s, m) => s + (rows.find((r) => r.code === m.code)?.mv ?? 0),
          0,
        ),
      };
    }).filter((c) => c.members.length > 0);
    const rest = sorted.filter((r) => !claimed.has(r.code));
    if (rest.length > 0) {
      cats.push({
        label: "其他類",
        members: rest.map((r) => ({ code: r.code, share: r.share })),
        share: rest.reduce((s, r) => s + r.share, 0),
        mv: rest.reduce((s, r) => s + r.mv, 0),
      });
    }
    return cats.sort((a, b) => b.share - a.share);
  }, [rows, sorted, shareByCode]);
  const maxCatShare = Math.max(...categories.map((c) => c.share), 1);
  const highDiv = categories.find((c) => c.label === "高股息");

  // --- ETF constituents: overlap + effective exposure ---
  // Memoized so overlapPairs/effective below do not recompute on
  // every render: a fresh heldEtfCodes/withData array each render
  // would bust their useMemo deps (overlapPairs is
  // O(ETF² × constituents)). etfs is memoized too so the `?? []`
  // fallback is not a new array while the query is loading.
  const etfs = useMemo(() => constQ.data?.etfs ?? [], [constQ.data]);
  const heldEtfCodes = useMemo(
    () =>
      sorted
        .map((r) => r.code)
        .filter((code) => etfs.some((e) => e.etfCode === code)),
    [sorted, etfs],
  );
  const withData = useMemo(
    () =>
      etfs.filter(
        (e) => heldEtfCodes.includes(e.etfCode) && e.constituents.length > 0,
      ),
    [etfs, heldEtfCodes],
  );
  const missingEtfs = etfs.filter(
    (e) => heldEtfCodes.includes(e.etfCode) && e.constituents.length === 0,
  );
  const coveredShare = withData.reduce(
    (s, e) => s + (shareByCode.get(e.etfCode) ?? 0),
    0,
  );
  const constDates = [
    ...new Set(withData.map((e) => e.dataDate).filter((d): d is string => !!d)),
  ].sort();

  const overlapPairs = useMemo(() => {
    const pairs: Array<{
      a: string;
      b: string;
      overlap: number;
      common: number;
      sameIndex: string | null;
    }> = [];
    for (let i = 0; i < withData.length; i++) {
      for (let j = i + 1; j < withData.length; j++) {
        const ea = withData[i];
        const eb = withData[j];
        if (!ea || !eb) continue;
        const wb = new Map(eb.constituents.map((c) => [c.code, c.weight]));
        let overlap = 0;
        let common = 0;
        for (const c of ea.constituents) {
          const other = wb.get(c.code);
          if (other != null) {
            overlap += Math.min(c.weight, other);
            common += 1;
          }
        }
        const same = SAME_INDEX_PAIRS.find(
          (p) =>
            (p.a === ea.etfCode && p.b === eb.etfCode) ||
            (p.a === eb.etfCode && p.b === ea.etfCode),
        );
        pairs.push({
          a: ea.etfCode,
          b: eb.etfCode,
          overlap,
          common,
          sameIndex: same?.index ?? null,
        });
      }
    }
    return pairs.sort((x, y) => y.overlap - x.overlap);
  }, [withData]);
  const pinnedPairs = overlapPairs.filter((p) => p.sameIndex);
  const shownPairs = [
    ...pinnedPairs,
    ...overlapPairs.filter((p) => !p.sameIndex && p.overlap >= 5).slice(0, 6),
  ];

  const effective = useMemo(() => {
    const acc = new Map<
      string,
      { code: string; names: string[]; effShare: number; via: string[] }
    >();
    const add = (code: string, name: string, eff: number, via: string) => {
      const cur = acc.get(code) ?? { code, names: [], effShare: 0, via: [] };
      cur.effShare += eff;
      if (name && !cur.names.includes(name)) cur.names.push(name);
      if (!cur.via.includes(via)) cur.via.push(via);
      acc.set(code, cur);
    };
    for (const e of withData) {
      const etfShare = shareByCode.get(e.etfCode) ?? 0;
      for (const c of e.constituents) {
        add(c.code, c.name, (etfShare * c.weight) / 100, e.etfCode);
      }
    }
    // Direct stock holdings are their own effective exposure.
    for (const r of sorted) {
      if (!r.code.startsWith("00") && !etfs.some((e) => e.etfCode === r.code)) {
        add(r.code, r.name, r.share, "直接持有");
      }
    }
    const pickName = (names: string[], code: string) => {
      const cjk = names
        .filter((n) => /[一-鿿]/.test(n))
        .sort((a, b) => a.length - b.length);
      return cjk[0] ?? names[0] ?? code;
    };
    return [...acc.values()]
      .map((x) => ({ ...x, name: pickName(x.names, x.code) }))
      .sort((a, b) => b.effShare - a.effShare);
  }, [withData, sorted, shareByCode, etfs]);
  const sectors=new Map<string,number>();
  for(const x of effective){
    const key=constQ.data?.industries?.[x.code]||"未分類";
    sectors.set(key,(sectors.get(key)??0)+x.effShare);
  }
  const topEffective = effective.slice(0, 10);
  const tsmc = effective.find((x) => x.code === "2330");

  if (rows.length === 0 || total <= 0) {
    return (
      <section className="card" aria-label="持股健檢">
        <h2>持股健檢</h2>
        <p className="sub">目前沒有可計算的持股市值，報價取得後會自動顯示。</p>
      </section>
    );
  }

  return (
    <section className="card" aria-label="持股健檢">
      <h2>
        持股健檢
        <InfoTip text={`兩帳戶（${ACCOUNT_1_LABEL}＋${ACCOUNT_2_LABEL}）合併計算，市值與持股總覽同一口徑（最新報價×股數，同代號兩帳戶相加）。集中度與類別分布即時計算；ETF 成分股讀庫存的持股明細（各投信官網公布為主；00878、00687B、00918 官網無法取得時以 CMoney 持股明細補齊，逐檔標示來源），每月排程更新一次，也可按「更新成分股」手動更新（存檔未滿 25 天的 ETF 不重複下載；「全部重抓」才逐檔重抓）。重疊度＝兩檔 ETF 共同成分股權重取小者加總；有效曝險＝各 ETF 佔比×該 ETF 內成分股權重的加總，個股以直接持有計入。本卡只呈現事實與提醒。`} />
      </h2>
      <p className="sub">
        兩帳戶合併・總市值 NT$ {fmtInt(total)}
        {twTotalMV != null && account2TotalMV != null
          ? `（${ACCOUNT_1_SHORT} ${fmtInt(twTotalMV)}＋${ACCOUNT_2_SHORT} ${fmtInt(account2TotalMV)}）`
          : ""}
        ・價格日期 {dateLabel(priceDate)}
        {priceDates.length > 1
          ? `（部分標的為 ${dateLabel(priceDates[0] ?? "")} 報價）`
          : ""}
        {missingCount > 0 ? `・${missingCount} 檔缺報價未計入` : ""}
      </p>

      {/* 事實提醒 */}
      <div className="note-box hc-facts">
        <div>
          前五大合計 {pct1(top5Share)}（
          {top5.map((r) => `${r.code} ${pct1(r.share)}`).join("、")}）
        </div>
        {over10.length > 0 && (
          <div>
            單一標的超過 10%：{over10.map((r) => `${r.code} ${pct1(r.share)}`).join("、")}
          </div>
        )}
        {highDiv && (
          <div>
            高股息 {highDiv.members.length} 檔合計 {pct1(highDiv.share)}（
            {highDiv.members.map((m) => m.code).join("、")}）
          </div>
        )}
        {tsmc && (
          <div>
            台積電有效曝險 {pct1(tsmc.effShare)}（約 NT${" "}
            {fmtInt((total * tsmc.effShare) / 100)}，經 {tsmc.via.join("、")}）
          </div>
        )}
      </div>

      {/* 第一塊：集中度 */}
      <h3 className="hc-h">集中度</h3>
      <div className="hc-list">
        <div className="hc-head" aria-hidden="true">
          <span>標的</span>
          <span className="r">市值（NT$）</span>
          <span className="r">佔比</span>
        </div>
        {mainRows.map((r) => (
          <div className="hc-row" key={r.code}>
            <button
              type="button"
              className="hc-name"
              onClick={() => onGoDetail(r.code)}
            >
              <span className="hc-code">{r.code}</span>
              {r.name}
              {r.share > 10 && <span className="tag mid hc-flag">超過 10%</span>}
            </button>
            <span className="hc-amt num">{fmtInt(r.mv)}</span>
            <span className="hc-share num">{pct1(r.share)}</span>
          </div>
        ))}
        {otherRows.length > 0 && (
          <div className="hc-row">
            <button
              type="button"
              className="hc-name"
              aria-expanded={showOthers}
              onClick={() => setShowOthers((v) => !v)}
            >
              其他（{otherRows.length} 檔，單檔低於 1%）
              <span className="hc-small"> {showOthers ? "收合" : "展開"}</span>
            </button>
            <span className="hc-amt num">{fmtInt(otherMv)}</span>
            <span className="hc-share num">{pct1(otherShare)}</span>
          </div>
        )}
        {showOthers &&
          otherRows.map((r) => (
            <div className="hc-row hc-row-sub" key={r.code}>
              <button
                type="button"
                className="hc-name"
                onClick={() => onGoDetail(r.code)}
              >
                <span className="hc-code">{r.code}</span>
                {r.name}
              </button>
              <span className="hc-amt num">{fmtInt(r.mv)}</span>
              <span className="hc-share num">{pct1(r.share)}</span>
            </div>
          ))}
        <div className="hc-row hc-row-total">
          <span className="hc-name-static">
            前五大合計
            <span className="hc-small">（{top5.map((r) => r.code).join("、")}）</span>
          </span>
          <span className="hc-amt num">{fmtInt(top5.reduce((s, r) => s + r.mv, 0))}</span>
          <span className="hc-share num">{pct1(top5Share)}</span>
        </div>
      </div>
      <p className="hc-note">價格日期 {dateLabel(priceDate)}，佔比以合併總市值計。</p>

      {/* 第二塊：類別分布 */}
      <h3 className="hc-h">類別分布</h3>
      <div className="hc-cats">
        {categories.map((c) => (
          <div className="hc-cat" key={c.label}>
            <div className="hc-cat-top">
              <span className="hc-cat-label">{c.label}</span>
              <span className="hc-small">
                {c.members.map((m) => `${m.code} ${pct1(m.share)}`).join("・")}
              </span>
              <span className="hc-cat-share num">
                {pct1(c.share)}
                <span className="hc-small"> NT$ {fmtInt(c.mv)}</span>
              </span>
            </div>
            <div className="hc-track" aria-hidden="true">
              <div
                className="hc-bar"
                style={{ width: `${Math.max((c.share / maxCatShare) * 100, 1.5)}%` }}
              />
            </div>
          </div>
        ))}
      </div>
      <p className="hc-note">
        依追蹤指數／資產分類，價格日期 {dateLabel(priceDate)}；橫條以最大類別為滿格。
      </p>

      <h3 className="hc-h">穿透後產業曝險</h3>
      <label>成分截止日　<input type="date" value={asOf} onChange={e=>setAsOf(e.target.value)}/></label>
      <button className="refresh-btn" onClick={()=>setAsOf("")}>最新</button>
      <p className="hc-note">以目前持股市值套用截止日前最近一期成分，依月營收產業歸類。缺成分不推估，並非歷史持股。{missingCount?"部分持股缺價，僅以有報價部位為分母。":""}</p>
      {[...sectors].sort((a,b)=>b[1]-a[1]).map(([key,v])=><p key={key}>{key}　{pct1(v)}　<progress max="100" value={v}/></p>)}
      {/* 第三塊：ETF 重疊與有效曝險 */}
      <h3 className="hc-h">
        ETF 重疊與有效曝險
        {!publicDemo&&<>
        <button
          type="button"
          className="hc-refresh"
          disabled={refresh.isPending}
          onClick={() => {
            setRefreshMsg(null);
            refresh.mutate(false);
          }}
        >
          {refresh.isPending ? "更新中…" : "更新成分股"}
        </button>
        <button
          type="button"
          className="hc-refresh"
          disabled={refresh.isPending}
          onClick={() => {
            setRefreshMsg(null);
            refresh.mutate(true);
          }}
        >
          全部重抓
        </button></>}
      </h3>
      {refreshMsg && <p className="hc-note">{refreshMsg}</p>}
      {constQ.isLoading ? (
        <p className="hc-note">成分股資料讀取中…</p>
      ) : withData.length === 0 ? (
        <p className="hc-note">
          成分股資料尚未建立，按「更新成分股」抓取後顯示。
        </p>
      ) : (
        <>
          <p className="hc-note">
            成分股涵蓋 {withData.length} 檔 ETF（佔總市值 {pct1(coveredShare)}
            ），資料日期{" "}
            {constDates.length > 1
              ? `${dateLabel(constDates[0] ?? "")}–${dateLabel(constDates[constDates.length - 1] ?? "")}`
              : dateLabel(constDates[0] ?? "")}
            {missingEtfs.length > 0
              ? `；${missingEtfs.map((e) => e.etfCode).join("、")} 成分股待更新，未計入重疊與有效曝險`
              : ""}
            。
          </p>

          <h4 className="hc-h4">兩兩重疊（共同成分股權重取小加總）</h4>
          <div className="hc-list">
            {shownPairs.map((p) => (
              <div className="hc-row hc-pair" key={`${p.a}-${p.b}`}>
                <span className="hc-name-static">
                  {p.a} × {p.b}
                  {p.sameIndex && (
                    <span className="tag mid hc-flag">同追蹤 {p.sameIndex}</span>
                  )}
                  <span className="hc-small"> 共同 {p.common} 檔</span>
                </span>
                <span className="hc-share num">重疊 {pct1(p.overlap)}</span>
              </div>
            ))}
            {shownPairs.length === 0 && (
              <p className="hc-note">目前涵蓋的 ETF 之間重疊低於 5%。</p>
            )}
          </div>

          <h4 className="hc-h4">有效單一成分股曝險（前十大）</h4>
          <div className="hc-list">
            <div className="hc-head" aria-hidden="true">
              <span>成分股</span>
              <span className="r">有效金額（NT$）</span>
              <span className="r">有效佔比</span>
            </div>
            {topEffective.map((x) => (
              <div className="hc-row" key={x.code}>
                <span className="hc-name-static">
                  <span className="hc-code">{x.code}</span>
                  {x.name}
                  <span className="hc-small"> 經 {x.via.join("、")}</span>
                </span>
                <span className="hc-amt num">
                  {fmtInt((total * x.effShare) / 100)}
                </span>
                <span className="hc-share num">{pct1(x.effShare)}</span>
              </div>
            ))}
          </div>
          <p className="hc-note">
            有效佔比＝各 ETF 佔比×該 ETF 內成分股權重加總，個股以直接持有計入；
            ETF 內現金、期貨與未涵蓋 ETF 不在此列，合計小於 100%。
          </p>
        </>
      )}

      {/* 成分股資料新鮮度 */}
      {etfs.length > 0 && (
        <>
          <h4 className="hc-h4">成分股資料日期</h4>
          <div className="hc-fresh">
            {etfs
              .filter((e) => heldEtfCodes.includes(e.etfCode))
              .map((e) => (
                <div className="hc-fresh-row" key={e.etfCode}>
                  <span>
                    <span className="hc-code">{e.etfCode}</span>
                    {nameByCode.get(e.etfCode) ?? ""}
                  </span>
                  <span className="hc-small">
                    {e.dataDate
                      ? `${e.source}・${dateLabel(e.dataDate)}・${e.constituents.length} 檔成分`
                      : "待更新"}
                  </span>
                </div>
              ))}
          </div>
          <p className="hc-note">
            來源：各投信官網公布的持股明細為主；官網無法取得時以 CMoney
            持股明細補齊，逐檔標示於上。每月排程更新一次。
          </p>
        </>
      )}
    </section>
  );
}
