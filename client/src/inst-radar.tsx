// 三大法人資金雷達 (added 2026-12-23, user request with reference
// screenshots): four-quadrant bubble chart of institutional money
// flow over 30 self-built thematic sectors in 5 categories.
// Coordinates per sector per session: x = last-5-session three-party
// net amount (NT$ 億, right = net buying), y = acceleration
// (5-session mean daily flow minus prior-20-session mean), bubble
// size = |x|. Quadrants: right-up 漲潮 / left-up 止跌 / right-down
// 降溫 / left-down 退潮. Bubble color is fixed by category (same
// category, same color, never recolored by quadrant); each bubble
// drags a 15-session trail whose segments take the quadrant color
// of their destination point, older segments fainter. Axes are
// signed-log (symlog) so a 300億 sector and a 3億 sector can share
// the chart, matching the reference screenshots' tick layout.
// Data: getInstRadar (TWSE T86 + TPEx 3insti net shares x close,
// stored per session server-side; see actions.ts RADAR_CATEGORIES).
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { chgCls, fmtPct } from "./shared";
import { STALE, qk } from "./query-keys";

type RadarData = ApiResponse<typeof api, "getInstRadar">;
type Sector = RadarData["sectors"][number];
type Stock = RadarData["stocks"][number];

// Category colors, assigned by category order. A future category
// simply takes the next color in this palette.
const CATEGORY_COLORS = [
  "#8b7cf6", // 半導體 purple
  "#f28c28", // AI硬體 orange
  "#14b8a6", // 金融 teal
  "#ec5f8f", // 傳產 pink
  "#5b8def", // 其他 blue
  "#a3b81c",
  "#d97706",
  "#06b6d4",
  "#b45309",
  "#64748b",
];

type QuadrantKey = "rising" | "bottoming" | "cooling" | "ebbing";
const QUADRANTS: Record<
  QuadrantKey,
  { label: string; color: string; tint: string }
> = {
  rising: { label: "漲潮", color: "#e5484d", tint: "rgba(229,72,77,0.10)" },
  bottoming: { label: "止跌", color: "#e8b93e", tint: "rgba(232,185,62,0.09)" },
  cooling: { label: "降溫", color: "#4a90d9", tint: "rgba(74,144,217,0.11)" },
  ebbing: { label: "退潮", color: "#2fbf71", tint: "rgba(47,191,113,0.09)" },
};

function quadrantOf(x: number, y: number): QuadrantKey {
  if (x >= 0) return y >= 0 ? "rising" : "cooling";
  return y >= 0 ? "bottoming" : "ebbing";
}

// Signed-log transform: linear near zero, log for large flows.
function symlog(v: number): number {
  return Math.sign(v) * Math.log10(1 + Math.abs(v));
}

// 輸入已是億元、只加正負號不帶單位；與 shared fmtYi（元→億換算）不同。
function fmtYiSignedBare(v: number, digits = 1): string {
  const sign = v > 0 ? "+" : v < 0 ? "−" : "";
  return `${sign}${Math.abs(v).toFixed(digits)}`;
}

function yiCls(v: number): string {
  return v > 0 ? "up" : v < 0 ? "down" : "flat";
}

type SectorPoint = { x: number; y: number };

type SectorSeries = {
  sector: Sector;
  color: string;
  daily: number[];
  prefix: number[];
  // Bubble coordinate per session index (null before 25 sessions).
  points: Array<SectorPoint | null>;
};

function buildSeries(data: RadarData): SectorSeries[] {
  const catIndex = new Map(data.categories.map((c, i) => [c.id, i]));
  return data.sectors.map((sector) => {
    const daily = data.dates.map(
      (_, i) =>
        (sector.foreignYi[i] ?? 0) +
        (sector.trustYi[i] ?? 0) +
        (sector.dealerYi[i] ?? 0),
    );
    const prefix = [0];
    for (const v of daily) prefix.push((prefix[prefix.length - 1] ?? 0) + v);
    const sum = (from: number, to: number) =>
      (prefix[to + 1] ?? 0) - (prefix[from] ?? 0);
    const points = data.dates.map((_, i) => {
      if (i < 24) return null;
      const x = sum(i - 4, i);
      const y = x / 5 - sum(i - 24, i - 5) / 20;
      return { x, y };
    });
    const ci = catIndex.get(sector.categoryId) ?? 0;
    return {
      sector,
      color: CATEGORY_COLORS[ci % CATEGORY_COLORS.length] ?? "#64748b",
      daily,
      prefix,
      points,
    };
  });
}

function windowSum(prefix: number[], idx: number, len: number): number {
  const from = Math.max(0, idx - len + 1);
  return (prefix[idx + 1] ?? 0) - (prefix[from] ?? 0);
}

const CHART_W = 720;
const CHART_H = 640;
const MARGIN = { left: 54, right: 14, top: 36, bottom: 46 };
const PLOT_W = CHART_W - MARGIN.left - MARGIN.right;
const PLOT_H = CHART_H - MARGIN.top - MARGIN.bottom;
const TICK_X_CANDIDATES = [10, 50, 250, 1000];
const TICK_Y_CANDIDATES = [5, 25, 100, 500];

export function InstRadarContent() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: qk.instRadar(),
    queryFn: () => api.getInstRadar({}),
    staleTime: STALE.intraday,
  });
  const update = useMutation({
    mutationFn: () => api.updateInstRadar({}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.instRadar() });
    },
  });

  // Cold backfill is segmented server-side (the TPEx report
  // endpoint is slow): keep calling update until the 56-session
  // window is complete, stopping if a round makes no progress.
  const autoBackfillRef = useRef(-1);
  const coveredCount = query.data?.dates.length ?? 0;
  const updateMutate = update.mutate;
  useEffect(() => {
    if (!query.data || coveredCount >= 56 || update.isPending) return;
    if (autoBackfillRef.current === coveredCount) return;
    autoBackfillRef.current = coveredCount;
    updateMutate();
  }, [query.data, coveredCount, update.isPending, updateMutate]);

  const data = query.data?.ok ? query.data : null;
  const series = useMemo(() => (data ? buildSeries(data) : []), [data]);
  const stockByCode = useMemo(() => {
    const m = new Map<string, Stock>();
    for (const s of data?.stocks ?? []) m.set(s.code, s);
    return m;
  }, [data]);

  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [dateIdx, setDateIdx] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const detailRef = useRef<HTMLDivElement | null>(null);

  const dates = data?.dates ?? [];
  // First slider session: full 15-session trail needs index 38
  // (25 sessions for the coordinate + 14 trail steps); with less
  // history the trail is simply shorter at the left end.
  const firstIdx = dates.length >= 39 ? 38 : 24;
  const lastIdx = dates.length - 1;
  const idx = Math.min(Math.max(dateIdx ?? lastIdx, firstIdx), lastIdx);

  useEffect(() => {
    if (!playing || lastIdx <= firstIdx) return;
    const timer = setInterval(() => {
      setDateIdx((cur) => {
        const c = cur ?? lastIdx;
        return c >= lastIdx ? firstIdx : c + 1;
      });
    }, 750);
    return () => clearInterval(timer);
  }, [playing, firstIdx, lastIdx]);

  const allIds = useMemo(() => series.map((s) => s.sector.id), [series]);
  const selectedSet = selected ?? new Set(allIds);
  const visible = series.filter((s) => selectedSet.has(s.sector.id));

  // Fixed axis domains across all dates/sectors so bubbles move
  // against a stable frame during replay.
  const domain = useMemo(() => {
    let maxX = 50;
    let maxY = 25;
    for (const s of series) {
      for (const p of s.points) {
        if (!p) continue;
        maxX = Math.max(maxX, Math.abs(p.x));
        maxY = Math.max(maxY, Math.abs(p.y));
      }
    }
    return { fx: symlog(maxX) * 1.08, fy: symlog(maxY) * 1.08, maxX };
  }, [series]);

  const px = (x: number) =>
    MARGIN.left + ((symlog(x) + domain.fx) / (2 * domain.fx)) * PLOT_W;
  const py = (y: number) =>
    MARGIN.top + (1 - (symlog(y) + domain.fy) / (2 * domain.fy)) * PLOT_H;
  const zeroX = px(0);
  const zeroY = py(0);
  const ticksX = TICK_X_CANDIDATES.filter((t) => symlog(t) < domain.fx * 0.98);
  const ticksY = TICK_Y_CANDIDATES.filter((t) => symlog(t) < domain.fy * 0.98);
  // Bubble radius on the same signed-log scale as the axes, so a
  // 378億 sector reads big and a 10億 sector stays small without
  // either vanishing (reference screenshots' proportions).
  const radius = (x: number) =>
    6 + 30 * Math.pow(Math.min(1, symlog(Math.abs(x)) / 2.6), 1.5);

  const toggleSector = (id: string) => {
    const next = new Set(selectedSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };
  const toggleCategory = (sectorIds: string[]) => {
    const next = new Set(selectedSet);
    const allOn = sectorIds.every((id) => next.has(id));
    for (const id of sectorIds) {
      if (allOn) next.delete(id);
      else next.add(id);
    }
    setSelected(next);
  };
  const openDetail = (id: string) => {
    setDetailId(id);
    requestAnimationFrame(() => {
      detailRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  };

  const header = (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <h2 style={{ margin: 0 }}>三大法人資金雷達</h2>
        <button
          type="button"
          className="radar-btn"
          disabled={update.isPending || query.isFetching}
          onClick={() => update.mutate()}
        >
          {update.isPending ? "更新中…" : "更新"}
        </button>
      </div>
      <p className="sub" style={{ marginTop: 6 }}>
        證交所／櫃買中心三大法人買賣超，成分股自建分類，金額為買賣超股數×收盤價估算，單位：億元。
        {data && dates.length > 0
          ? `資料 ${dates[0]} ～ ${dates[dates.length - 1]}（${dates.length} 個交易日），每個交易日收盤後自動更新。`
          : ""}
      </p>
      {update.isError && (
        <p className="radar-error" role="alert">
          更新失敗：{update.error.message}
        </p>
      )}
      {update.isSuccess && (
        <p className="radar-note">{update.data.message}</p>
      )}
    </>
  );

  if (query.isPending) {
    return (
      <div className="card">
        {header}
        <p className="radar-note">
          載入中…首次開啟需回填近兩個月三大法人日報（證交所 T86＋櫃買中心），可能需要一到兩分鐘。
        </p>
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="card">
        {header}
        <p className="radar-error" role="alert">
          資料載入失敗：{query.error.message}
        </p>
        <button
          type="button"
          className="radar-btn"
          onClick={() => void query.refetch()}
        >
          重試
        </button>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="card">
        {header}
        <p className="radar-note">{query.data?.message ?? "資料待更新。"}</p>
        <button
          type="button"
          className="radar-btn"
          disabled={update.isPending}
          onClick={() => update.mutate()}
        >
          {update.isPending ? "回填中…" : "立即回填"}
        </button>
      </div>
    );
  }

  const currentDate = dates[idx] ?? "";
  const ranked = visible
    .map((s) => {
      const p = s.points[idx];
      return p ? { s, p, quad: quadrantOf(p.x, p.y) } : null;
    })
    .filter((r): r is NonNullable<typeof r> => r != null)
    .sort((a, b) => b.p.x - a.p.x);
  const topBuy = ranked[0];
  const topSell = ranked[ranked.length - 1];
  const detail = series.find((s) => s.sector.id === detailId) ?? null;
  const detailPoint = detail?.points[idx] ?? null;

  return (
    <div>
      <div className="card">
        {header}

        {/* Two-level selector: category rows, sector chips after. */}
        <div className="radar-selector-head">
          <strong>類股選擇</strong>
          <span className="radar-dim">
            已選 {selectedSet.size}/{allIds.length}
          </span>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="radar-btn"
            onClick={() => setSelected(new Set(allIds))}
          >
            全部選取
          </button>
          <button
            type="button"
            className="radar-btn"
            onClick={() => setSelected(new Set())}
          >
            全部清除
          </button>
        </div>
        <p className="radar-note">
          點大類＝該類細項全選／全取消；點細項＝個別多選，可跨類混選。圖只顯示選到的板塊。
        </p>
        {data.categories.map((cat, ci) => {
          const color = CATEGORY_COLORS[ci % CATEGORY_COLORS.length] ?? "#64748b";
          const onCount = cat.sectorIds.filter((id) =>
            selectedSet.has(id),
          ).length;
          const allOn = onCount === cat.sectorIds.length;
          const noneOn = onCount === 0;
          return (
            <div key={cat.id} className="radar-cat">
              <button
                type="button"
                className="radar-cat-btn"
                aria-pressed={allOn}
                aria-label={`${cat.name}大類${allOn ? "全取消" : "全選"}`}
                style={{
                  background: allOn ? color : "transparent",
                  borderColor: color,
                  color: allOn ? "#fff" : "var(--text)",
                  opacity: noneOn ? 0.55 : 1,
                }}
                onClick={() => toggleCategory(cat.sectorIds)}
              >
                <span aria-hidden>{allOn ? "☑" : noneOn ? "☐" : "◐"}</span>
                {cat.name}
                <span className="radar-cat-count">
                  {onCount}/{cat.sectorIds.length}
                </span>
              </button>
              <div className="radar-chips">
                {cat.sectorIds.map((id) => {
                  const s = series.find((x) => x.sector.id === id);
                  if (!s) return null;
                  const on = selectedSet.has(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      className="radar-chip"
                      aria-pressed={on}
                      style={{
                        borderColor: color,
                        background: on
                          ? `color-mix(in srgb, ${color} 16%, transparent)`
                          : "transparent",
                        opacity: on ? 1 : 0.45,
                        fontWeight: on ? 700 : 400,
                      }}
                      onClick={() => toggleSector(id)}
                    >
                      <span
                        className="radar-dot"
                        style={{ background: color }}
                        aria-hidden
                      />
                      {s.sector.name}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Quadrant bubble chart. */}
      <div className="card">
        <div className="radar-chart-panel">
          <svg
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            className="radar-svg"
            role="img"
            aria-label={`三大法人資金雷達四象限泡泡圖，${currentDate}，顯示 ${visible.length} 個板塊`}
          >
            {/* Quadrant tints */}
            <rect x={zeroX} y={MARGIN.top} width={MARGIN.left + PLOT_W - zeroX} height={zeroY - MARGIN.top} fill={QUADRANTS.rising.tint} />
            <rect x={MARGIN.left} y={MARGIN.top} width={zeroX - MARGIN.left} height={zeroY - MARGIN.top} fill={QUADRANTS.bottoming.tint} />
            <rect x={zeroX} y={zeroY} width={MARGIN.left + PLOT_W - zeroX} height={MARGIN.top + PLOT_H - zeroY} fill={QUADRANTS.cooling.tint} />
            <rect x={MARGIN.left} y={zeroY} width={zeroX - MARGIN.left} height={MARGIN.top + PLOT_H - zeroY} fill={QUADRANTS.ebbing.tint} />
            {/* Grid + ticks */}
            {ticksX.flatMap((t) => [t, -t]).map((t) => (
              <g key={`x${t}`}>
                <line x1={px(t)} y1={MARGIN.top} x2={px(t)} y2={MARGIN.top + PLOT_H} stroke="rgba(255,255,255,0.07)" />
                <text x={px(t)} y={MARGIN.top + PLOT_H + 20} className="radar-tick" textAnchor="middle">
                  {t > 0 ? `+${t}` : t}
                </text>
              </g>
            ))}
            {ticksY.flatMap((t) => [t, -t]).map((t) => (
              <g key={`y${t}`}>
                <line x1={MARGIN.left} y1={py(t)} x2={MARGIN.left + PLOT_W} y2={py(t)} stroke="rgba(255,255,255,0.07)" />
                <text x={MARGIN.left - 8} y={py(t) + 4} className="radar-tick" textAnchor="end">
                  {t > 0 ? `+${t}` : t}
                </text>
              </g>
            ))}
            <text x={zeroX} y={MARGIN.top + PLOT_H + 20} className="radar-tick" textAnchor="middle">0</text>
            <text x={MARGIN.left - 8} y={zeroY + 4} className="radar-tick" textAnchor="end">0</text>
            {/* Zero axes */}
            <line x1={zeroX} y1={MARGIN.top} x2={zeroX} y2={MARGIN.top + PLOT_H} stroke="rgba(255,255,255,0.35)" />
            <line x1={MARGIN.left} y1={zeroY} x2={MARGIN.left + PLOT_W} y2={zeroY} stroke="rgba(255,255,255,0.35)" />
            {/* Axis titles + quadrant labels */}
            <text x={MARGIN.left} y={20} className="radar-axis-title">加速（億/日）</text>
            <text x={MARGIN.left + PLOT_W} y={CHART_H - 6} className="radar-axis-title" textAnchor="end">
              近5日淨買超（億）→
            </text>
            <text x={MARGIN.left + 8} y={MARGIN.top + 24} className="radar-quad-label" fill={QUADRANTS.bottoming.color}>止跌</text>
            <text x={MARGIN.left + PLOT_W - 8} y={MARGIN.top + 24} className="radar-quad-label" fill={QUADRANTS.rising.color} textAnchor="end">漲潮</text>
            <text x={MARGIN.left + 8} y={MARGIN.top + PLOT_H - 10} className="radar-quad-label" fill={QUADRANTS.ebbing.color}>退潮</text>
            <text x={MARGIN.left + PLOT_W - 8} y={MARGIN.top + PLOT_H - 10} className="radar-quad-label" fill={QUADRANTS.cooling.color} textAnchor="end">降溫</text>

            {/* Trails (15 sessions, quadrant-colored, older fainter) */}
            {visible.map((s) => {
              const start = Math.max(24, idx - 14);
              const pts: Array<{ i: number; p: SectorPoint }> = [];
              for (let i = start; i <= idx; i += 1) {
                const p = s.points[i];
                if (p) pts.push({ i, p });
              }
              return (
                <g key={`trail-${s.sector.id}`}>
                  {pts.slice(1).map((cur, j) => {
                    const prev = pts[j];
                    if (!prev) return null;
                    const age = pts.length > 1 ? (j + 1) / (pts.length - 1) : 1;
                    return (
                      <line
                        key={cur.i}
                        x1={px(prev.p.x)}
                        y1={py(prev.p.y)}
                        x2={px(cur.p.x)}
                        y2={py(cur.p.y)}
                        stroke={QUADRANTS[quadrantOf(cur.p.x, cur.p.y)].color}
                        strokeWidth={1.7}
                        opacity={0.12 + 0.73 * age}
                      />
                    );
                  })}
                  {pts.slice(0, -1).map((cur, j) => {
                    const age = pts.length > 1 ? j / (pts.length - 1) : 1;
                    return (
                      <circle
                        key={`dot-${cur.i}`}
                        cx={px(cur.p.x)}
                        cy={py(cur.p.y)}
                        r={1.9}
                        fill={QUADRANTS[quadrantOf(cur.p.x, cur.p.y)].color}
                        opacity={0.15 + 0.7 * age}
                      />
                    );
                  })}
                </g>
              );
            })}

            {/* Bubbles */}
            {visible.map((s) => {
              const p = s.points[idx];
              if (!p) return null;
              const cx = px(p.x);
              const cy = py(p.y);
              const r = radius(p.x);
              const isDetail = detailId === s.sector.id;
              const labelInside = s.sector.name.length * 14 <= r * 2 - 4;
              return (
                <g
                  key={`bubble-${s.sector.id}`}
                  className="radar-bubble"
                  role="button"
                  tabIndex={0}
                  aria-label={`${s.sector.name}，${QUADRANTS[quadrantOf(p.x, p.y)].label}，近5日 ${fmtYiSignedBare(p.x)} 億，加速 ${fmtYiSignedBare(p.y)} 億每日，點看明細`}
                  onClick={() => openDetail(s.sector.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openDetail(s.sector.id);
                    }
                  }}
                >
                  <circle
                    cx={cx}
                    cy={cy}
                    r={r}
                    fill={s.color}
                    fillOpacity={0.82}
                    stroke={isDetail ? "#ffffff" : "rgba(255,255,255,0.45)"}
                    strokeWidth={isDetail ? 3 : 1.2}
                  />
                  <text
                    x={labelInside ? cx : cx + r + 4}
                    y={cy + 4.5}
                    className="radar-bubble-label"
                    textAnchor={labelInside ? "middle" : "start"}
                  >
                    {s.sector.name}
                  </text>
                </g>
              );
            })}
          </svg>
          {visible.length === 0 && (
            <p className="radar-empty">尚未選取任何板塊，請在上方類股選擇勾選。</p>
          )}
        </div>
        <p className="radar-note" style={{ marginTop: 10 }}>
          泡泡顏色依大類固定（同類同色），大小＝近5日淨買超絕對金額；軌跡為近15個交易日的移動路徑，分段顏色依所在象限（漲潮紅、止跌黃、降溫藍、退潮綠），越舊越淡。座標軸為對數刻度。點泡泡看明細。
          {data.missingCloseDays > 0
            ? `另有 ${data.missingCloseDays} 個成分股日因無收盤價未計入金額。`
            : ""}
        </p>

        {/* Date slider + replay */}
        <div className="radar-slider-row">
          <button
            type="button"
            className="radar-play"
            aria-label={playing ? "暫停回放" : "播放回放"}
            onClick={() => {
              if (!playing && idx >= lastIdx) setDateIdx(firstIdx);
              setPlaying(!playing);
            }}
          >
            {playing ? "❚❚" : "▶"}
          </button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="radar-date-line">
              <strong>{currentDate}</strong>
              <span className="radar-dim">
                {dates[firstIdx]} ～ {dates[lastIdx]}（{lastIdx - firstIdx + 1}{" "}
                個交易日）
              </span>
            </div>
            <input
              type="range"
              className="radar-range"
              aria-label="選擇日期"
              min={firstIdx}
              max={lastIdx}
              step={1}
              value={idx}
              onChange={(e) => setDateIdx(Number(e.target.value))}
            />
          </div>
        </div>
        <div className="radar-extremes">
          <div>
            <div className="radar-dim">近5日買超最多</div>
            {topBuy ? (
              <div className="up radar-extreme-value">
                {topBuy.s.sector.name} {fmtYiSignedBare(topBuy.p.x)} 億
              </div>
            ) : (
              <div className="radar-extreme-value">—</div>
            )}
          </div>
          <div>
            <div className="radar-dim">近5日賣超最多</div>
            {topSell && topSell.p.x < 0 ? (
              <div className="down radar-extreme-value">
                {topSell.s.sector.name} {fmtYiSignedBare(topSell.p.x)} 億
              </div>
            ) : (
              <div className="radar-extreme-value">
                {topSell ? `${topSell.s.sector.name} ${fmtYiSignedBare(topSell.p.x)} 億` : "—"}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Sector detail */}
      {detail && detailPoint && (
        <div className="card" ref={detailRef}>
          <div className="radar-detail-head">
            <span
              className="radar-dot"
              style={{ background: detail.color, width: 12, height: 12 }}
              aria-hidden
            />
            <h3 style={{ margin: 0 }}>{detail.sector.name}</h3>
            <span
              className="radar-quad-badge"
              style={{
                color: QUADRANTS[quadrantOf(detailPoint.x, detailPoint.y)].color,
                borderColor:
                  QUADRANTS[quadrantOf(detailPoint.x, detailPoint.y)].color,
              }}
            >
              {QUADRANTS[quadrantOf(detailPoint.x, detailPoint.y)].label}
            </span>
            <span className="radar-dim">
              {data.categories.find((c) => c.id === detail.sector.categoryId)
                ?.name ?? ""}
              ・{currentDate}
            </span>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              className="radar-btn"
              onClick={() => setDetailId(null)}
            >
              關閉明細
            </button>
          </div>
          <div className="radar-stats">
            <div>
              <div className="radar-dim">近5日淨買超</div>
              <div className={`${yiCls(detailPoint.x)} radar-stat-value`}>
                {fmtYiSignedBare(detailPoint.x)} 億
              </div>
            </div>
            <div>
              <div className="radar-dim">當日淨買超</div>
              <div
                className={`${yiCls(detail.daily[idx] ?? 0)} radar-stat-value`}
              >
                {fmtYiSignedBare(detail.daily[idx] ?? 0)} 億
              </div>
            </div>
            <div>
              <div className="radar-dim">加速（億/日）</div>
              <div className={`${yiCls(detailPoint.y)} radar-stat-value`}>
                {fmtYiSignedBare(detailPoint.y)}
              </div>
            </div>
            <div>
              <div className="radar-dim">前20日平均（億/日）</div>
              <div className="radar-stat-value">
                {fmtYiSignedBare(detailPoint.x / 5 - detailPoint.y)}
              </div>
            </div>
          </div>
          <div className="radar-party">
            {(
              [
                ["外資", detail.sector.foreignYi],
                ["投信", detail.sector.trustYi],
                ["自營商", detail.sector.dealerYi],
              ] as const
            ).map(([label, arr]) => {
              const prefix = [0];
              for (const v of arr) {
                prefix.push((prefix[prefix.length - 1] ?? 0) + v);
              }
              const v5 = windowSum(prefix, idx, 5);
              return (
                <div key={label} className="radar-party-cell">
                  <span className="radar-dim">{label}近5日</span>
                  <strong className={yiCls(v5)}>{fmtYiSignedBare(v5)} 億</strong>
                </div>
              );
            })}
          </div>
          <table className="radar-table">
            <thead>
              <tr>
                <th style={{ textAlign: "left" }}>成分股</th>
                <th>近5日（億）</th>
                <th>當日（億）</th>
                <th>最新收盤</th>
                <th>漲跌</th>
              </tr>
            </thead>
            <tbody>
              {detail.sector.members
                .map((code) => {
                  const stock = stockByCode.get(code);
                  const daily = stock?.dailyYi ?? [];
                  let sum5 = 0;
                  let seen = 0;
                  for (let i = Math.max(0, idx - 4); i <= idx; i += 1) {
                    const v = daily[i];
                    if (v != null) {
                      sum5 += v;
                      seen += 1;
                    }
                  }
                  return { code, stock, sum5, seen, today: daily[idx] ?? null };
                })
                .sort((a, b) => b.sum5 - a.sum5)
                .map(({ code, stock, sum5, seen, today }) => (
                  <tr key={code}>
                    <td style={{ textAlign: "left" }}>
                      {stock?.name ?? code}
                      <span className="radar-dim">
                        {" "}
                        {code}
                        {stock?.market === "otc" ? "・上櫃" : ""}
                      </span>
                    </td>
                    <td className={seen > 0 ? yiCls(sum5) : "flat"}>
                      {seen > 0 ? fmtYiSignedBare(sum5, 2) : "—"}
                    </td>
                    <td className={today != null ? yiCls(today) : "flat"}>
                      {today != null ? fmtYiSignedBare(today, 2) : "—"}
                    </td>
                    <td>{stock?.close != null ? stock.close : "—"}</td>
                    <td className={chgCls(stock?.changePct)}>
                      {fmtPct(stock?.changePct)}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
          <p className="radar-note">
            成分股為自建主題分類的代表股（{detail.sector.members.length}{" "}
            檔），金額加總即板塊資金流向；最新收盤與漲跌為最新交易日（{dates[lastIdx]}）。
          </p>
        </div>
      )}

      {/* Ranking */}
      <div className="card">
        <h3>板塊排行（{currentDate}）</h3>
        <p className="sub">
          依近5日三大法人淨買超金額排序，只列已選板塊；點列看明細。
        </p>
        {ranked.length === 0 ? (
          <p className="radar-note">尚未選取任何板塊。</p>
        ) : (
          <table className="radar-table">
            <thead>
              <tr>
                <th style={{ textAlign: "left" }}>板塊</th>
                <th>象限</th>
                <th>近5日（億）</th>
                <th>當日（億）</th>
                <th>加速</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map(({ s, p, quad }, i) => (
                <tr
                  key={s.sector.id}
                  className="radar-rank-row"
                  onClick={() => openDetail(s.sector.id)}
                >
                  <td style={{ textAlign: "left" }}>
                    <span className="radar-dim">{i + 1}. </span>
                    <span
                      className="radar-dot"
                      style={{ background: s.color }}
                      aria-hidden
                    />{" "}
                    {s.sector.name}
                  </td>
                  <td style={{ color: QUADRANTS[quad].color, fontWeight: 700 }}>
                    {QUADRANTS[quad].label}
                  </td>
                  <td className={yiCls(p.x)}>{fmtYiSignedBare(p.x)}</td>
                  <td className={yiCls(s.daily[idx] ?? 0)}>
                    {fmtYiSignedBare(s.daily[idx] ?? 0)}
                  </td>
                  <td className={yiCls(p.y)}>{fmtYiSignedBare(p.y)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="radar-note" style={{ marginTop: 10 }}>
          口徑：X＝近5個交易日三大法人（外資含外資自營商＋投信＋自營商自行買賣與避險）淨買超金額，Y＝近5日平均每日淨流向減前20日平均；金額以買賣超股數×當日收盤價估算。資料來源：證交所
          T86 三大法人買賣超日報、櫃買中心三大法人買賣明細與每日收盤行情。{data.message}
        </p>
      </div>
    </div>
  );
}
