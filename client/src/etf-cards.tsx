// ETF 卡片列表 (added 2026-12-21, user request: ETF 分類＋
// 卡片頁， modeled on the 存股 App max ETF list): category pills
// with counts + search + sort switch + one card per listed ETF
// （名稱/代號/分類標籤/價格/漲跌/年報酬/週KD(9)/殖利率/迷你
// 走勢圖/成交量）. Data comes from getEtfCards (TWSE closing
// table + t187ap47_L basics + weekly sampled MI_INDEX closes +
// TWT49U ex-dividend history; see server etf-categories.ts for
// the classification rules). 價值排序 has no reliable valuation
// basis for ETFs here, so it is shown disabled with the reason
// instead of pretending.
//
// 主動式警示＋比較籃 (added 2026-12-21, user request): active-ETF
// cards carry the 高配息 warning banner (distribution-source
// breakdown has no official aggregate feed — per-issuer
// announcements only — so no 收益平準金占比 is shown or estimated).
// Cards can be added to a 比較籃 (max 4, kept in localStorage);
// the 比較籃 group (functional-group switch, one group at a time)
// compares 年報酬/殖利率/規模/成交量/週KD side by side from the
// same card payload, 費用率 as explicit 無資料 (no TWSE/Yahoo
// aggregate fee source, same finding as the ETF detail page), and
// 成分重疊 from getEtfCompareOverlap — only the 16 ETFs with
// stored constituent snapshots are covered, the rest say 未涵蓋.
// 特價/便宜徽章 deliberately not built (user decision).
//
// 區間含息報酬＋獎盃＋折溢價 (added 2026-12-21, user request):
// cards show 近1年含息報酬 (distributions added back simply, no
// reinvestment; OTC price-only labeled 未含息） and 預估折溢價
// from 證交所 MIS all_etf.txt with its disclosure timestamp.
// The compare table gains a 當日/近1月/近3月/近6月/近1年 switch
// driving the 區間總報酬 row, a 折溢價（預估） row, and 🏆 best
// marks on exactly four rows — 區間總報酬最高、殖利率最高、
// 規模最大、折溢價最接近零 — with the judging rule in each row
// label. 收盤/週KD/配息頻率 never get a trophy.
import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
  FavStar,
  arrow,
  chgCls,
  fmtInt,
  fmtPct,
  fmtPrice,
} from "./shared";

type EtfCardRow = ApiResponse<typeof api, "getEtfCards">["rows"][number];
type OverlapData = ApiResponse<typeof api, "getEtfCompareOverlap">;

const BASKET_MAX = 4;
const BASKET_KEY = "etf-compare-basket-v1";

const ACTIVE_WARNING =
  "主動式 ETF 高配息警示：配息可能含選擇權權利金或收益平準金，不等於穩健收益，請看總報酬而非只看配息率。";

function ActiveWarning({ codes }: { codes?: string[] }) {
  return (
    <div className="etf-active-warn" role="note">
      <strong>{ACTIVE_WARNING}</strong>
      {codes && codes.length > 0 && (
        <span>（本籃主動式：{codes.join("、")}）</span>
      )}
      <span className="etf-active-warn-sub">
        配息來源占比（收益平準金等）無官方彙總來源，僅各投信逐次公告，本站未顯示、不推估。
      </span>
    </div>
  );
}

function loadBasket(): string[] {
  try {
    const raw = localStorage.getItem(BASKET_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((c): c is string => typeof c === "string")
      .slice(0, BASKET_MAX);
  } catch {
    return [];
  }
}

type SortKey = "volume" | "return" | "yield" | "change";

const SORTS: Array<{ key: SortKey | "value"; label: string }> = [
  { key: "value", label: "價值" },
  { key: "return", label: "報酬" },
  { key: "yield", label: "殖利率" },
  { key: "change", label: "漲跌" },
  { key: "volume", label: "量" },
];

const PAGE_SIZE = 60;

/** Weekly-close sparkline (oldest → newest), red when the
 *  window ends up, green when down （紅漲綠跌）. */
function Sparkline({ points, code }: { points: number[]; code: string }) {
  if (points.length < 2) {
    return <div className="etf-spark-empty">走勢資料不足</div>;
  }
  const W = 132;
  const H = 44;
  const lo = Math.min(...points);
  const hi = Math.max(...points);
  const pad = Math.max((hi - lo) * 0.08, hi * 0.002);
  const x = (i: number) => (i / (points.length - 1)) * (W - 2) + 1;
  const y = (v: number) =>
    H - 2 - ((v - (lo - pad)) / (hi - lo + pad * 2)) * (H - 4);
  const first = points[0] ?? 0;
  const last = points[points.length - 1] ?? 0;
  const stroke = last >= first ? "var(--up)" : "var(--down)";
  const line = points.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  return (
    <svg
      className="etf-spark"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`${code} 近 ${points.length} 週收盤走勢，起 ${fmtPrice(first)}，訖 ${fmtPrice(last)}`}
    >
      <polygon
        points={`1,${H - 1} ${line} ${W - 1},${H - 1}`}
        fill={stroke}
        opacity={0.14}
      />
      <polyline
        points={line}
        fill="none"
        stroke={stroke}
        strokeWidth={1.8}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

function yearReturnLabel(r: EtfCardRow): string {
  if (r.yearReturnPct == null) return "資料不足";
  if (r.yearBaseKind === "listing") {
    return `上市以來 ${r.yearReturnDays ?? "—"} 日`;
  }
  if (r.yearBaseKind === "sample") {
    return `近 ${r.yearReturnDays ?? "—"} 日（取樣）`;
  }
  return `近一年（${r.yearReturnDays ?? 364} 日）`;
}

type RangeKey = EtfCardRow["ranges"][number]["key"];
type RangeReturn = EtfCardRow["ranges"][number];

const RANGE_DEFS: Array<{ key: RangeKey; label: string }> = [
  { key: "day", label: "當日" },
  { key: "m1", label: "近1月" },
  { key: "m3", label: "近3月" },
  { key: "m6", label: "近6月" },
  { key: "y1", label: "近1年" },
];

function rangeOf(r: EtfCardRow, key: RangeKey): RangeReturn | undefined {
  return r.ranges.find((x) => x.key === key);
}

/** Per-cell window note: actual span + dividend treatment, so a
 *  fund listed inside the window never reads as a full-window
 *  return. */
function rangeNote(r: EtfCardRow, x: RangeReturn): string {
  const parts: string[] = [];
  if (x.basis === "listing") parts.push(`上市以來 ${x.days ?? "—"} 日`);
  else if (x.basis === "sample") parts.push(`近 ${x.days ?? "—"} 日（取樣）`);
  else if (x.key !== "day" && x.days != null) parts.push(`${x.days} 日`);
  if (!r.divKnown) {
    parts.push(
      r.market === "otc" ? "未含息（櫃買無除息彙總）" : "未含息（配息資料暫缺）",
    );
  } else if (x.divSum > 0) {
    parts.push(`含配息 ${x.divSum.toFixed(2)} 元`);
  }
  return parts.join("・");
}

/** 預估折溢價 cell: signed % with 溢價/折價 wording and the
 *  estimated NAV; undisclosed funds say so instead of 0%. */
function premiumCell(r: EtfCardRow): ReactNode {
  if (r.premiumPct == null) {
    return <span className="etf-card-note">無資料（投信未揭露）</span>;
  }
  const kind = r.premiumPct > 0 ? "溢價" : r.premiumPct < 0 ? "折價" : "平價";
  const stamp =
    r.premiumDate.length === 10
      ? `${r.premiumDate.slice(5).replace("-", "/")} ${r.premiumTime.slice(0, 5)}`
      : "";
  return (
    <span className="num">
      {fmtPct(r.premiumPct)}
      <span className="etf-card-note">
        {" "}
        {kind}
        {r.estNav != null ? `・預估淨值 ${fmtPrice(r.estNav)}` : ""}
        {stamp ? `・${stamp}` : ""}
      </span>
    </span>
  );
}

/** 🏆 best-in-basket mark; the judging rule sits in the row
 *  label, the mark itself carries it for screen readers. */
function Trophy({ rule }: { rule: string }) {
  return (
    <span className="etf-trophy" role="img" aria-label={`最佳：${rule}`}>
      🏆
    </span>
  );
}

function EtfCard({
  r,
  favs,
  toggleFav,
  inBasket,
  basketFull,
  toggleBasket,
}: {
  r: EtfCardRow;
  favs: Set<string>;
  toggleFav: (code: string) => void;
  inBasket: boolean;
  basketFull: boolean;
  toggleBasket: (code: string) => void;
}) {
  return (
    <article className="etf-card">
      <div className="etf-card-head">
        <div className="etf-card-title">
          <span className="etf-card-name">{r.name}</span>
          <span className="etf-card-code num">
            {r.code}・{r.market === "listed" ? "上市" : "上櫃"}・{fmtInt(r.volumeLots)} 張
          </span>
        </div>
        <button
          type="button"
          className={`etf-compare-btn${inBasket ? " on" : ""}`}
          aria-pressed={inBasket}
          aria-label={
            inBasket
              ? `將 ${r.code} ${r.name} 移出比較籃`
              : basketFull
                ? `比較籃已滿（最多 ${BASKET_MAX} 檔），無法加入 ${r.code}`
                : `將 ${r.code} ${r.name} 加入比較籃`
          }
          disabled={!inBasket && basketFull}
          onClick={() => toggleBasket(r.code)}
        >
          {inBasket ? "✓ 比較中" : "＋比較"}
        </button>
        <FavStar code={r.code} favs={favs} toggle={toggleFav} />
      </div>
      <div className="etf-card-tags">
        {r.tags.length > 0 ? (
          r.tags.map((t) => (
            <span key={t} className="tag">
              {t}
            </span>
          ))
        ) : (
          <span className="tag mid">未歸類</span>
        )}
      </div>
      <div className="etf-card-price-row">
        <div>
          <span className={`etf-card-price num ${chgCls(r.changePct)}`}>
            {fmtPrice(r.close)}
          </span>{" "}
          {r.traded ? (
            <span className={`num ${chgCls(r.changePct)}`}>
              {arrow(r.changePct)}
              {r.change > 0 ? "+" : r.change < 0 ? "−" : ""}
              {fmtPrice(Math.abs(r.change))}（{fmtPct(r.changePct)}）
            </span>
          ) : (
            <span className="etf-card-note">當日無成交（近一週取樣收盤）</span>
          )}
        </div>
        <Sparkline points={r.spark} code={r.code} />
      </div>
      <dl className="etf-card-stats">
        <div>
          <dt>近1年含息報酬</dt>
          <dd className={`num ${chgCls(rangeOf(r, "y1")?.totalReturnPct)}`}>
            {rangeOf(r, "y1")?.totalReturnPct != null
              ? fmtPct(rangeOf(r, "y1")?.totalReturnPct)
              : "—"}
            <span className="etf-card-note">
              {" "}
              {(() => {
                const y1 = rangeOf(r, "y1");
                return y1 && y1.totalReturnPct != null
                  ? rangeNote(r, y1)
                  : "資料不足";
              })()}
            </span>
          </dd>
        </div>
        <div>
          <dt>折溢價（預估）</dt>
          <dd>{premiumCell(r)}</dd>
        </div>
        <div>
          <dt>週KD(9)</dt>
          <dd className="num">
            {r.weeklyK != null ? (
              <>
                K {r.weeklyK.toFixed(1)}
                <span className="etf-card-note">
                  {" "}
                  D {r.weeklyD?.toFixed(1) ?? "—"}
                </span>
              </>
            ) : (
              "資料不足"
            )}
          </dd>
        </div>
        <div>
          <dt>殖利率</dt>
          <dd className="num">
            {r.yieldPct != null ? (
              <>
                {r.yieldPct.toFixed(2)}%
                <span className="etf-card-note">
                  {" "}
                  {r.freqLabel}
                  {r.yieldBasis === "partial" ? "・未滿一年未年化" : ""}
                </span>
              </>
            ) : (
              <span className="etf-card-note">{r.freqLabel}</span>
            )}
          </dd>
        </div>
        <div>
          <dt>成交量／規模</dt>
          <dd className="num">
            {fmtInt(r.volumeLots)} 張
            <span className="etf-card-note">
              {" "}
              {r.scaleYi != null ? `規模約 ${fmtInt(r.scaleYi)} 億` : "規模 —"}
            </span>
          </dd>
        </div>
      </dl>
      {r.tags.includes("主動式") && <ActiveWarning />}
    </article>
  );
}

/** 比較籃檢視：區間切換（當日/近1月/近3月/近6月/近1年）＋
 *  並排比較表（折溢價/區間含息總報酬/殖利率/配息頻率/規模/
 *  成交量/週KD/費用）＋成分重疊（僅已抓成分股的 16 檔，其餘
 *  明示未涵蓋）。🏆 只標區間總報酬最高、殖利率最高、規模最大、
 *  折溢價最接近零四列，判定方式寫在列標籤。 */
function EtfCompare({
  rows,
  tradeDate,
  computedAt,
  premiumCovered,
  premiumDate,
  total,
  toggleBasket,
  clearBasket,
  backToList,
}: {
  rows: EtfCardRow[];
  tradeDate: string;
  computedAt: string;
  premiumCovered: number;
  premiumDate: string;
  total: number;
  toggleBasket: (code: string) => void;
  clearBasket: () => void;
  backToList: () => void;
}) {
  const [rangeKey, setRangeKey] = useState<RangeKey>("day");
  const codes = rows.map((r) => r.code);
  const overlap = useQuery({
    queryKey: ["etf-compare-overlap", codes.join(",")],
    queryFn: () => api.getEtfCompareOverlap({ codes }),
    enabled: codes.length >= 2,
    staleTime: 5 * 60 * 1000,
  });
  const ov: OverlapData | undefined = overlap.data;
  const fundOf = (code: string) => ov?.funds.find((f) => f.code === code);
  const activeCodes = rows
    .filter((r) => r.tags.includes("主動式"))
    .map((r) => r.code);

  if (rows.length < 2) {
    return (
      <div className="etf-compare-empty">
        <p>
          比較籃目前 {rows.length} 檔，至少選 2 檔才能並排比較（最多{" "}
          {BASKET_MAX} 檔）。在 ETF 列表卡片上按「＋比較」加入。
        </p>
        <button type="button" className="refresh-btn" onClick={backToList}>
          回 ETF 列表挑選
        </button>
      </div>
    );
  }

  // 🏆 judging: exactly four rows — 區間總報酬最高、殖利率最高、
  // 規模最大、折溢價最接近零. Ties share the mark; a row with
  // fewer than two comparable values awards nothing.
  const trophyCodes = (
    valueOf: (r: EtfCardRow) => number | null,
    mode: "max" | "closestZero",
  ): Set<string> => {
    const vals = rows
      .map((r) => ({ code: r.code, v: valueOf(r) }))
      .filter((x): x is { code: string; v: number } => x.v != null);
    if (vals.length < 2) return new Set();
    const score = (v: number) => (mode === "max" ? v : -Math.abs(v));
    const best = Math.max(...vals.map((x) => score(x.v)));
    return new Set(
      vals.filter((x) => score(x.v) === best).map((x) => x.code),
    );
  };
  const rangeLabel =
    RANGE_DEFS.find((d) => d.key === rangeKey)?.label ?? rangeKey;
  const trophies = {
    premium: trophyCodes((r) => r.premiumPct, "closestZero"),
    range: trophyCodes(
      (r) => rangeOf(r, rangeKey)?.totalReturnPct ?? null,
      "max",
    ),
    yield: trophyCodes((r) => r.yieldPct, "max"),
    scale: trophyCodes((r) => r.scaleYi, "max"),
  };

  const metricRows: Array<{
    label: string;
    cell: (r: EtfCardRow) => ReactNode;
  }> = [
    {
      label: "分類",
      cell: (r) => (r.tags.length > 0 ? r.tags.join("・") : "未歸類"),
    },
    {
      label: "收盤／漲跌",
      cell: (r) => (
        <span className={`num ${chgCls(r.changePct)}`}>
          {fmtPrice(r.close)}
          <span className="etf-card-note">
            {" "}
            {r.traded ? fmtPct(r.changePct) : "當日無成交"}
          </span>
        </span>
      ),
    },
    {
      label: "折溢價（預估）🏆最接近零",
      cell: (r) => (
        <>
          {trophies.premium.has(r.code) && (
            <Trophy rule="折溢價最接近零" />
          )}
          {premiumCell(r)}
          {r.premiumPct != null && r.prevNav != null && (
            <span className="etf-card-note">
              {" "}
              前日淨值 {fmtPrice(r.prevNav)}
            </span>
          )}
        </>
      ),
    },
    {
      label: `區間總報酬（${rangeLabel}・含息）🏆最高`,
      cell: (r) => {
        const x = rangeOf(r, rangeKey);
        if (!x || x.totalReturnPct == null) {
          return (
            <span className="etf-card-note">
              {rangeKey === "day" && !r.traded ? "當日無成交" : "資料不足"}
            </span>
          );
        }
        return (
          <span className={`num ${chgCls(x.totalReturnPct)}`}>
            {trophies.range.has(r.code) && (
              <Trophy rule={`${rangeLabel}區間總報酬最高`} />
            )}
            {fmtPct(x.totalReturnPct)}
            <span className="etf-card-note"> {rangeNote(r, x)}</span>
          </span>
        );
      },
    },
    {
      label: "年報酬（價格・未含息）",
      cell: (r) => (
        <span className={`num ${chgCls(r.yearReturnPct)}`}>
          {r.yearReturnPct != null ? fmtPct(r.yearReturnPct) : "資料不足"}
          <span className="etf-card-note"> {yearReturnLabel(r)}</span>
        </span>
      ),
    },
    {
      label: "殖利率🏆最高",
      cell: (r) =>
        r.yieldPct != null ? (
          <span className="num">
            {trophies.yield.has(r.code) && <Trophy rule="殖利率最高" />}
            {r.yieldPct.toFixed(2)}%
            <span className="etf-card-note">
              {" "}
              近12月配息 {r.divSum12m.toFixed(2)} 元
              {r.yieldBasis === "partial" ? "・未滿一年未年化" : ""}
            </span>
          </span>
        ) : (
          <span className="etf-card-note">{r.freqLabel}</span>
        ),
    },
    {
      label: "配息頻率",
      cell: (r) => r.freqLabel,
    },
    {
      label: "規模🏆最大",
      cell: (r) =>
        r.scaleYi != null ? (
          <span className="num">
            {trophies.scale.has(r.code) && <Trophy rule="規模最大" />}
            約 {fmtInt(r.scaleYi)} 億
          </span>
        ) : (
          <span className="etf-card-note">無資料（單位數未揭露）</span>
        ),
    },
    {
      label: "成交量",
      cell: (r) => <span className="num">{fmtInt(r.volumeLots)} 張</span>,
    },
    {
      label: "週KD(9)",
      cell: (r) =>
        r.weeklyK != null ? (
          <span className="num">
            K {r.weeklyK.toFixed(1)}
            <span className="etf-card-note">
              {" "}
              D {r.weeklyD?.toFixed(1) ?? "—"}
            </span>
          </span>
        ) : (
          "資料不足"
        ),
    },
    {
      label: "費用率",
      cell: () => <span className="etf-card-note">無資料（見下方說明）</span>,
    },
    {
      label: "成分股",
      cell: (r) => {
        const f = fundOf(r.code);
        if (overlap.isPending) return "載入中…";
        if (!f) return <span className="etf-card-note">未涵蓋</span>;
        return f.covered ? (
          <span className="num">
            {f.constituentCount} 檔
            <span className="etf-card-note">
              {" "}
              {f.dataDate}・{f.source}
            </span>
          </span>
        ) : (
          <span className="etf-card-note">未涵蓋（未抓成分股）</span>
        );
      },
    },
  ];

  return (
    <>
      {activeCodes.length > 0 && <ActiveWarning codes={activeCodes} />}
      <div
        className="seg segwrap"
        role="group"
        aria-label="區間總報酬區間切換"
        style={{ marginTop: 2 }}
      >
        {RANGE_DEFS.map((d) => (
          <button
            key={d.key}
            type="button"
            className={rangeKey === d.key ? "on" : ""}
            aria-pressed={rangeKey === d.key}
            aria-label={`區間總報酬看${d.label}`}
            onClick={() => setRangeKey(d.key)}
          >
            {d.label}
          </button>
        ))}
      </div>
      <div
        className="etf-compare-grid"
        style={{
          gridTemplateColumns: `64px repeat(${rows.length}, minmax(0, 1fr))`,
        }}
        role="table"
        aria-label="ETF 比較表"
      >
        <div className="etf-compare-cell etf-compare-corner" role="columnheader">
          項目
        </div>
        {rows.map((r) => (
          <div
            key={r.code}
            className="etf-compare-cell etf-compare-head"
            role="columnheader"
          >
            <span className="etf-compare-name">{r.name}</span>
            <span className="etf-card-code num">
              {r.code}・{r.market === "listed" ? "上市" : "上櫃"}
            </span>
            <button
              type="button"
              className="etf-compare-remove"
              aria-label={`將 ${r.code} ${r.name} 移出比較籃`}
              onClick={() => toggleBasket(r.code)}
            >
              移出
            </button>
          </div>
        ))}
        {metricRows.map((m) => (
          <Fragment key={m.label}>
            <div
              className="etf-compare-cell etf-compare-lab"
              role="rowheader"
            >
              {m.label}
            </div>
            {rows.map((r) => (
              <div
                key={`${m.label}-${r.code}`}
                className="etf-compare-cell"
                role="cell"
              >
                {m.cell(r)}
              </div>
            ))}
          </Fragment>
        ))}
      </div>

      <h3 className="etf-compare-subhead">成分重疊</h3>
      {overlap.isPending && <p className="search-note">成分重疊計算中…</p>}
      {overlap.isError && (
        <p className="search-note">
          成分重疊暫時無法取得（
          {overlap.error instanceof Error
            ? overlap.error.message
            : "查詢失敗"}
          ），請稍後再試；上方比較表數字不受影響。
        </p>
      )}
      {ov &&
        ov.pairs.map((p) => {
          const nameOf = (code: string) =>
            rows.find((r) => r.code === code)?.name ?? code;
          if (!p.covered) {
            const missing = [p.a, p.b].filter(
              (c) => !fundOf(c)?.covered,
            );
            return (
              <div key={`${p.a}-${p.b}`} className="etf-overlap-row">
                <strong>
                  {p.a} {nameOf(p.a)} × {p.b} {nameOf(p.b)}
                </strong>
                <span className="etf-card-note">
                  {" "}
                  未涵蓋：{missing.join("、")}{" "}
                  未抓成分股，無法計算重疊（不推估）。
                </span>
              </div>
            );
          }
          return (
            <div key={`${p.a}-${p.b}`} className="etf-overlap-row">
              <strong>
                {p.a} {nameOf(p.a)} × {p.b} {nameOf(p.b)}
              </strong>
              <span className="num">
                {" "}
                重疊權重 {p.overlapPct?.toFixed(2)}%・共同成分{" "}
                {p.commonCount} 檔
              </span>
              <span className="etf-card-note">
                （共同成分占 {p.a} {p.commonWeightA?.toFixed(2)}%、占 {p.b}{" "}
                {p.commonWeightB?.toFixed(2)}%）
              </span>
              {p.topCommon.length > 0 && (
                <div className="etf-overlap-common">
                  {p.topCommon.map((c) => (
                    <span key={c.code} className="tag num">
                      {c.name || c.code} {c.code}・{p.a} {c.weightA.toFixed(2)}
                      %／{p.b} {c.weightB.toFixed(2)}%
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}

      <p className="search-note">
        比較口徑：{tradeDate}{" "}
        收盤（上市：證交所每日收盤行情；上櫃：櫃買中心每日收盤行情）。區間總報酬含配息，口徑為簡單加回（不含配息再投資複利）：（收盤＋區間內除息配息合計）÷
        區間起點收盤－1；區間起點以週取樣收盤對齊（當日／近1月30日／近3月91日／近6月182日／近1年364日，取起點當日或之前最近取樣收盤），各檔實際天數標在數字旁；上市未滿區間者以上市首日收盤為起點、標示上市以來天數，不年化、不灌水補滿區間。上櫃
        ETF 櫃買中心無除息彙總，區間總報酬為價格報酬並標示未含息。年報酬列為價格報酬（未含息）對照。🏆
        只標四列：區間總報酬最高（隨上方區間切換）、殖利率最高、規模最大、折溢價最接近零；同值並列同標，該列可比檔數少於
        2 檔不標；收盤、週KD、配息頻率不給獎盃。折溢價為預估值：證交所 MIS ETF
        淨值揭露（投信盤中估算淨值，非正式淨值），涵蓋 {premiumCovered}/{total}{" "}
        檔，揭露日期（多數檔）{premiumDate || "—"}
        （逐檔揭露時間標在數字旁；未揭露檔逐欄標示無資料）。殖利率為近 12
        個月實際配息合計 ÷ 收盤價（證交所除權除息計算結果表，未滿一年未年化，上櫃逐欄標示）；規模為發行單位數
        × 收盤價估算（上市：證交所 ETF
        基本資料；上櫃：證交所 MIS 淨值揭露單位數）；週KD(9)
        以週取樣收盤計算（收盤近似）。費用率無資料：證交所與 Yahoo Finance
        皆無 ETF
        經理費／保管費／總費用率彙總來源，約定費率（含規模級距）見各投信公開說明書「受益人應負擔費用」，實際已發生費用率見投信投顧公會「各項費用比率」，不以他欄冒充。成分重疊僅限已抓成分股的{" "}
        {ov ? ov.coveredCodes.length : 16} 檔 ETF
        {ov ? `（${ov.coveredCodes.join("、")}）` : ""}
        ，成分與權重為本站成分股快照（每月更新，官網抓不到的檔以備援來源補齊，資料日期與實際來源逐檔標示於上表，各檔日期可能不同）；重疊權重＝共同成分兩邊權重取小者加總。其餘
        ETF 未涵蓋、明示不推估。計算時間{" "}
        {new Date(computedAt).toLocaleString("zh-TW", {
          timeZone: "Asia/Taipei",
          hour12: false,
        })}
        。
      </p>
      <div className="etf-compare-actions">
        <button type="button" className="refresh-btn" onClick={backToList}>
          回 ETF 列表
        </button>
        <button type="button" className="refresh-btn" onClick={clearBasket}>
          清空比較籃
        </button>
      </div>
    </>
  );
}

export function EtfCards({
  favs,
  toggleFav,
  focusCode,
}: {
  favs: Set<string>;
  toggleFav: (code: string) => void;
  focusCode?: string;
}) {
  const [cat, setCat] = useState<string>("全部");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("volume");
  const [sortDesc, setSortDesc] = useState(true);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [view, setView] = useState<"list" | "compare">("list");
  const [basket, setBasket] = useState<string[]>(loadBasket);
  const toggleBasket = (code: string) => {
    setBasket((prev) => {
      const next = prev.includes(code)
        ? prev.filter((c) => c !== code)
        : prev.length >= BASKET_MAX
          ? prev
          : [...prev, code];
      try {
        localStorage.setItem(BASKET_KEY, JSON.stringify(next));
      } catch {
        // Basket still works for this session without storage.
      }
      return next;
    });
  };
  const clearBasket = () => {
    setBasket([]);
    try {
      localStorage.removeItem(BASKET_KEY);
    } catch {
      // Ignore: in-memory basket is already cleared.
    }
  };
  useEffect(() => {
    if (focusCode) {
      setQ(focusCode);
      setCat("全部");
      setView("list");
    }
  }, [focusCode]);
  useEffect(() => {
    setShown(PAGE_SIZE);
  }, [cat, q, sort, sortDesc]);

  const query = useQuery({
    queryKey: ["etf-cards"],
    queryFn: () => api.getEtfCards({}),
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
  const data = query.data;

  const filtered = useMemo(() => {
    const rows = data?.rows ?? [];
    const kw = q.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (cat === "未歸類") {
        if (r.tags.length > 0) return false;
      } else if (cat !== "全部" && !r.tags.includes(cat)) {
        return false;
      }
      if (
        kw &&
        !(
          r.code.toLowerCase().includes(kw) ||
          r.name.toLowerCase().includes(kw)
        )
      ) {
        return false;
      }
      return true;
    });
    const valueOf = (r: EtfCardRow): number | null => {
      switch (sort) {
        case "return":
          return rangeOf(r, "y1")?.totalReturnPct ?? null;
        case "yield":
          return r.yieldPct;
        case "change":
          return r.changePct;
        default:
          return r.volumeLots;
      }
    };
    return list.slice().sort((a, b) => {
      const va = valueOf(a);
      const vb = valueOf(b);
      // Missing values always sink, whichever direction.
      if (va == null && vb == null) return b.volumeLots - a.volumeLots;
      if (va == null) return 1;
      if (vb == null) return -1;
      return sortDesc ? vb - va : va - vb;
    });
  }, [data, cat, q, sort, sortDesc]);

  if (query.isPending) {
    return (
      <p style={{ fontSize: 14 }}>
        ETF 卡片載入中…（首次計算需彙整近一年週取樣收盤與除息歷史，約需一分鐘，之後每日由背景批次預先算好）
      </p>
    );
  }
  if (!data?.ok) {
    return (
      <p style={{ fontSize: 14 }}>
        {data?.message ?? "ETF 卡片暫時無法取得，請稍後重新整理。"}
      </p>
    );
  }

  const pills = [
    { category: "全部", count: data.total },
    ...data.counts,
    { category: "未歸類", count: data.unclassified },
  ];
  const basketRows = basket
    .map((code) => data.rows.find((r) => r.code === code))
    .filter((r): r is EtfCardRow => r != null);

  return (
    <>
      <div
        className="seg"
        role="group"
        aria-label="ETF 功能切換"
        style={{ marginTop: 2 }}
      >
        <button
          type="button"
          className={view === "list" ? "on" : ""}
          aria-pressed={view === "list"}
          onClick={() => setView("list")}
        >
          ETF 列表
        </button>
        <button
          type="button"
          className={view === "compare" ? "on" : ""}
          aria-pressed={view === "compare"}
          aria-label={`比較籃，目前 ${basketRows.length} 檔`}
          onClick={() => setView("compare")}
        >
          比較籃（{basketRows.length}/{BASKET_MAX}）
        </button>
      </div>
      {view === "compare" ? (
        <EtfCompare
          rows={basketRows}
          tradeDate={data.tradeDate}
          computedAt={data.computedAt}
          premiumCovered={data.premiumCovered}
          premiumDate={data.premiumDate}
          total={data.total}
          toggleBasket={toggleBasket}
          clearBasket={clearBasket}
          backToList={() => setView("list")}
        />
      ) : (
        <>
      {basketRows.length > 0 && (
        <div className="etf-basket-bar" role="status">
          <span>
            比較籃已選 {basketRows.length} 檔：
            {basketRows.map((r) => `${r.code} ${r.name}`).join("、")}
            {basketRows.length < 2
              ? "（再選 1 檔即可比較）"
              : basketRows.length >= BASKET_MAX
                ? `（已滿，最多 ${BASKET_MAX} 檔）`
                : ""}
          </span>
          <button
            type="button"
            className="refresh-btn"
            disabled={basketRows.length < 2}
            aria-label={
              basketRows.length < 2
                ? "查看比較（至少選 2 檔）"
                : "查看比較"
            }
            onClick={() => setView("compare")}
          >
            查看比較
          </button>
          <button
            type="button"
            className="refresh-btn"
            aria-label="清空比較籃"
            onClick={clearBasket}
          >
            清空
          </button>
        </div>
      )}
      <div style={{ margin: "4px 0 10px" }}>
        <input
          type="search"
          aria-label="搜尋 ETF 代號或名稱"
          placeholder="搜尋代號或名稱，如 0050、元大、高股息"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{
            width: "100%",
            border: "1px solid var(--border)",
            borderRadius: 4,
            padding: "8px 10px",
            fontSize: 14,
            minHeight: 44,
          }}
        />
      </div>
      <div
        className="seg segwrap"
        role="group"
        aria-label="ETF 分類篩選"
        style={{ marginTop: 2 }}
      >
        {pills.map((p) => (
          <button
            key={p.category}
            type="button"
            className={cat === p.category ? "on" : ""}
            aria-pressed={cat === p.category}
            onClick={() => setCat(p.category)}
          >
            {p.category} {p.count}
          </button>
        ))}
      </div>
      <div
        className="seg segwrap"
        role="group"
        aria-label="ETF 排序"
        style={{ marginTop: 2 }}
      >
        <span className="seg-lab" aria-hidden="true" style={{ padding: "7px 4px 0 10px" }}>
          排序
        </span>
        {SORTS.map((s) =>
          s.key === "value" ? (
            <button
              key={s.key}
              type="button"
              disabled
              title="特價／便宜判定口徑未定（折溢價已提供預估值），價值排序未提供"
              aria-label="價值排序未提供：特價便宜判定口徑未定"
            >
              價值（未提供）
            </button>
          ) : (
            <button
              key={s.key}
              type="button"
              className={sort === s.key ? "on" : ""}
              aria-pressed={sort === s.key}
              aria-label={`依${s.label}排序${sort === s.key ? (sortDesc ? "，目前由大到小，再按切換方向" : "，目前由小到大，再按切換方向") : ""}`}
              onClick={() => {
                const key = s.key as SortKey;
                if (sort === key) setSortDesc((v) => !v);
                else {
                  setSort(key);
                  setSortDesc(true);
                }
              }}
            >
              {s.label}
              {sort === s.key ? (sortDesc ? " ↓" : " ↑") : ""}
            </button>
          ),
        )}
      </div>
      <p className="search-note">
        上市櫃 ETF {filtered.length} / {data.total} 檔（上市{" "}
        {data.listedCount}・上櫃 {data.otcCount}）・{data.tradeDate}{" "}
        收盤（上市：證交所每日收盤行情；上櫃：櫃買中心每日收盤行情；當日無成交檔以近一週取樣收盤列入並標示）・分類為多標籤（一檔可同時屬多類，分類檔數合計大於總檔數；全部＝總檔數）；未歸類為名稱與指數皆無法判定的檔（含新上市待歸類）。近1年含息報酬為簡單加回口徑（收盤＋近一年除息配息合計）÷
        一年前週取樣收盤－1，不含配息再投資複利；期間內分割已按公告比例調整、未知比例以價格斷層推估；上市未滿一年標示上市以來天數、不年化。折溢價為預估值（證交所
        MIS ETF 淨值揭露，投信盤中估算、非正式淨值），涵蓋 {data.premiumCovered}/
        {data.total} 檔、揭露日期（多數檔）{data.premiumDate || "—"}
        ，逐檔揭露時間標在數字旁，未揭露檔標示無資料。週KD(9)
        以週取樣收盤計算（收盤近似）；殖利率為近 12
        個月實際配息合計 ÷ 收盤價（證交所除權除息計算結果表），未滿一年者為實際合計未年化。排序「報酬」依近1年含息報酬。價值排序未提供：特價／便宜判定口徑未定，不以折溢價冒充估值結論。上櫃
        ETF
        櫃買中心無歷史除息彙總，殖利率/月配息逐欄標示無資料、含息報酬為價格報酬並標示未含息；規模以證交所
        MIS 揭露單位數估算。主動式 ETF
        卡片附高配息警示橫幅；配息來源占比無官方彙總來源、未顯示不推估。卡片「＋比較」可加入比較籃（最多{" "}
        {BASKET_MAX}{" "}
        檔），比較表可切換當日／近1月／近3月／近6月／近1年區間含息總報酬，🏆
        只標區間總報酬最高、殖利率最高、規模最大、折溢價最接近零；費用無彙總來源、明示無資料，成分重疊僅已抓成分股的
        16 檔、其餘明示未涵蓋。計算時間{" "}
        {new Date(data.computedAt).toLocaleString("zh-TW", {
          timeZone: "Asia/Taipei",
          hour12: false,
        })}
        。
      </p>
      {data.message && !data.message.startsWith("上市櫃 ETF") && (
        <p className="search-note">資料狀態：{data.message}</p>
      )}
      <div className="etf-card-grid">
        {filtered.slice(0, shown).map((r) => (
          <EtfCard
            key={r.code}
            r={r}
            favs={favs}
            toggleFav={toggleFav}
            inBasket={basket.includes(r.code)}
            basketFull={basket.length >= BASKET_MAX}
            toggleBasket={toggleBasket}
          />
        ))}
      </div>
      {filtered.length === 0 && (
        <p style={{ fontSize: 14, color: "var(--dim)" }}>
          此分類目前沒有符合的 ETF。
        </p>
      )}
      {filtered.length > shown && (
        <button
          type="button"
          className="refresh-btn"
          onClick={() => setShown((n) => n + PAGE_SIZE)}
          style={{ marginTop: 12 }}
        >
          顯示更多（已顯示 {shown} / {filtered.length} 檔）
        </button>
      )}
        </>
      )}
    </>
  );
}
