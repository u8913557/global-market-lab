import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { arrow, chgCls, fmtInt, fmtPct, fmtPrice } from "./shared";
import { STALE, qk } from "./query-keys";

// 道氏理論 page (added 2026-12-14, user request: 「說明跟工具都要」).
// Top half is the tool: getDowTheory reads the TAIEX's swing structure
// （主要／次級／小型趨勢）, the primary-trend stage estimate, volume
// confirmation, key levels, the 123 法則 watch and the classic Dow
// Jones Industrial vs Transportation confirmation, extended
// 2026-12-22 with 費城半導體 (^SOX) and 那斯達克 (^IXIC) as a
// tech-side cross-check. Bottom half is the
// explanation text the user supplied. Method and sources are disclosed
// in the page footer; the stage is a labelled heuristic （推估）, and
// nothing here is trading advice.

type Dow = ApiResponse<typeof api, "getDowTheory">;
type Layer = NonNullable<Dow["primary"]>;
type Pivot = Dow["primaryPivots"][number];
type Direction = Layer["direction"];

function dirTagClass(d: Direction): string {
  // 紅漲／綠跌 convention, same as the 板塊 page: 多頭 red, 空頭 green.
  return d === "up" ? "tag bad" : d === "down" ? "tag good" : "tag mid";
}

function dirArrow(d: Direction): string {
  return d === "up" ? "▲ " : d === "down" ? "▼ " : "◆ ";
}

function pivotText(p: Pivot | null): string {
  if (!p) return "—";
  return `${fmtPrice(p.close)}（${p.date}${p.confirmed ? "" : "・進行中"}）`;
}

/* ---------- chart ---------- */

const RANGES = [
  { key: "6m", label: "近半年", sessions: 126 },
  { key: "1y", label: "近一年", sessions: 252 },
  { key: "2y", label: "近兩年", sessions: 504 },
] as const;
type RangeKey = (typeof RANGES)[number]["key"];

function DowChart({ data, range }: { data: Dow; range: RangeKey }) {
  const sessions = RANGES.find((r) => r.key === range)?.sessions ?? 504;
  const bars = data.chart.slice(-sessions);
  const W = 720;
  const H = 300;
  const padL = 8;
  const padR = 64;
  const padT = 18;
  const padB = 26;
  const model = useMemo(() => {
    if (bars.length < 2) return null;
    const values = bars.flatMap((b) =>
      [b.close, b.ma60, b.ma200].filter((v): v is number => v != null),
    );
    let min = Math.min(...values);
    let max = Math.max(...values);
    const span = max - min || 1;
    min -= span * 0.06;
    max += span * 0.06;
    const x = (i: number) =>
      padL + (i / (bars.length - 1)) * (W - padL - padR);
    const y = (v: number) =>
      padT + (1 - (v - min) / (max - min)) * (H - padT - padB);
    const line = (pick: (b: (typeof bars)[number]) => number | null) => {
      const pts: string[] = [];
      bars.forEach((b, i) => {
        const v = pick(b);
        if (v != null) pts.push(`${x(i).toFixed(1)},${y(v).toFixed(1)}`);
      });
      return pts.join(" ");
    };
    const firstDate = bars[0]?.date ?? "";
    const inRange = (p: Pivot) => p.date >= firstDate;
    const idxByDate = new Map(bars.map((b, i) => [b.date, i]));
    const pivotXY = (p: Pivot) => {
      const i = idxByDate.get(p.date);
      return i == null ? null : { x: x(i), y: y(p.close), p };
    };
    const primary = data.primaryPivots.filter(inRange);
    const primaryPts = primary
      .map(pivotXY)
      .filter((v): v is NonNullable<typeof v> => v != null);
    return {
      min,
      max,
      x,
      y,
      closeLine: line((b) => b.close),
      ma60Line: line((b) => b.ma60),
      ma200Line: line((b) => b.ma200),
      primaryPts,
      last: bars[bars.length - 1],
      first: bars[0],
    };
  }, [bars, data.primaryPivots]);
  if (!model || !model.last || !model.first) return null;
  const { y } = model;
  const secHigh = data.secondary?.lastHigh ?? null;
  const secLow = data.secondary?.lastLow ?? null;
  const gridVals = [model.max, (model.max + model.min) / 2, model.min];
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block" }}
      role="img"
      aria-label={`加權指數走勢圖，${model.first.date} 至 ${model.last.date}，最新 ${fmtPrice(model.last.close)} 點，圖上標示主要趨勢轉折點與次級前高前低`}
    >
      {gridVals.map((v, i) => (
        <g key={i}>
          <line
            x1={padL}
            x2={W - padR}
            y1={y(v)}
            y2={y(v)}
            stroke="var(--line-soft)"
            strokeWidth="1"
          />
          <text x={W - padR + 6} y={y(v) + 4} fontSize="11" fill="var(--dim)">
            {fmtInt(v)}
          </text>
        </g>
      ))}
      {secHigh && secHigh.close >= model.min && secHigh.close <= model.max && (
        <g>
          <line
            x1={padL}
            x2={W - padR}
            y1={y(secHigh.close)}
            y2={y(secHigh.close)}
            stroke="var(--up)"
            strokeWidth="1"
            strokeDasharray="5 4"
            opacity="0.65"
          />
          <text
            x={padL + 2}
            y={y(secHigh.close) - 4}
            fontSize="11"
            fill="var(--up)"
          >
            次級前高 {fmtPrice(secHigh.close)}
          </text>
        </g>
      )}
      {secLow && secLow.close >= model.min && secLow.close <= model.max && (
        <g>
          <line
            x1={padL}
            x2={W - padR}
            y1={y(secLow.close)}
            y2={y(secLow.close)}
            stroke="var(--down)"
            strokeWidth="1"
            strokeDasharray="5 4"
            opacity="0.65"
          />
          <text
            x={padL + 2}
            y={y(secLow.close) + 14}
            fontSize="11"
            fill="var(--down)"
          >
            次級前低 {fmtPrice(secLow.close)}
          </text>
        </g>
      )}
      {model.ma200Line && (
        <polyline
          points={model.ma200Line}
          fill="none"
          stroke="var(--gold)"
          strokeWidth="1.6"
          strokeDasharray="6 3"
        />
      )}
      {model.ma60Line && (
        <polyline
          points={model.ma60Line}
          fill="none"
          stroke="var(--grey-2)"
          strokeWidth="1.2"
          opacity="0.8"
        />
      )}
      <polyline
        points={model.closeLine}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="2"
      />
      {model.primaryPts.length > 1 && (
        <polyline
          points={model.primaryPts
            .map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
            .join(" ")}
          fill="none"
          stroke="var(--navy-2)"
          strokeWidth="1.4"
          opacity="0.55"
        />
      )}
      {model.primaryPts.map((pt, i) => (
        <g key={`${pt.p.date}-${i}`}>
          <circle
            cx={pt.x}
            cy={pt.y}
            r="4"
            fill={pt.p.kind === "high" ? "var(--up)" : "var(--down)"}
            stroke="var(--surface)"
            strokeWidth="1.5"
            opacity={pt.p.confirmed ? 1 : 0.55}
          />
          <text
            x={pt.x}
            y={pt.p.kind === "high" ? pt.y - 9 : pt.y + 17}
            fontSize="10.5"
            textAnchor="middle"
            fill="var(--dim)"
          >
            {fmtInt(pt.p.close)}
          </text>
        </g>
      ))}
      <text x={padL} y={H - 6} fontSize="11" fill="var(--dim)">
        {model.first.date}
      </text>
      <text
        x={W - padR}
        y={H - 6}
        fontSize="11"
        textAnchor="end"
        fill="var(--dim)"
      >
        {model.last.date}
      </text>
    </svg>
  );
}

/* ---------- layers ---------- */

function LayerCard({
  title,
  metaphor,
  layer,
  note,
}: {
  title: string;
  metaphor: string;
  layer: Layer;
  note: string;
}) {
  return (
    <article
      className="card"
      aria-label={`${title}判定`}
      style={{ marginBottom: 0 }}
    >
      <h3>
        {title}
        <span style={{ color: "var(--dim)", fontSize: 13, fontWeight: 400 }}>
          {" "}
          ・{metaphor}
        </span>{" "}
        <span className={dirTagClass(layer.direction)}>
          {dirArrow(layer.direction)}
          {layer.label}
        </span>
      </h3>
      <p className="kv" style={{ margin: "0 0 6px" }}>
        結構：<b>{layer.structure}</b>
      </p>
      <p className="kv" style={{ margin: "0 0 2px" }}>
        最近高點 {pivotText(layer.lastHigh)}
        {layer.prevHigh ? `，前一高點 ${pivotText(layer.prevHigh)}` : ""}
      </p>
      <p className="kv" style={{ margin: "0 0 2px" }}>
        最近低點 {pivotText(layer.lastLow)}
        {layer.prevLow ? `，前一低點 ${pivotText(layer.prevLow)}` : ""}
      </p>
      {layer.legFrom && layer.legPct != null && (
        <p className="kv" style={{ margin: "0 0 2px" }}>
          目前這一波自 {layer.legFrom.date} 的
          {layer.legFrom.kind === "high" ? "高點" : "低點"}以來{" "}
          <b className={chgCls(layer.legPct)}>{fmtPct(layer.legPct)}</b>
          {layer.legSessions != null
            ? `（${layer.legSessions} 個交易日）`
            : ""}
          {layer.legFrom.confirmed
            ? ""
            : "，該轉折點仍在形成中，尚未確認"}
          。
        </p>
      )}
      <p className="sub" style={{ margin: "6px 0 0" }}>
        {note}
      </p>
    </article>
  );
}

/* ---------- explanation (user-supplied text) ---------- */

function DowExplanation() {
  // Static theory long-form, collapsed by default (2026-12-16
  // 整併：道氏併入今日頁為一組，長文預設收合不拉長今日頁）.
  return (
    <section className="card" aria-label="道氏理論說明">
      <details className="bt-fold">
        <summary>
          道氏理論說明
          <span className="bt-fold-note">三種趨勢層級・六大核心原則・用法與限制</span>
        </summary>
        <div className="bt-fold-body">
      <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
        道氏理論（Dow
        Theory）是現代技術分析的源頭，由《華爾街日報》創辦人查爾斯・道（Charles
        Dow）在 19
        世紀末提出，後經漢密爾頓與羅伯特・雷亞整理成系統，主要用來判斷大盤的長期趨勢與多空方向。
      </p>
      <p style={{ fontSize: 14.5, lineHeight: 1.8 }}>
        它把市場走勢比喻成大海：看懂大方向（潮汐），再決定順勢跟進或避開大跌，而不是去猜每一朵小浪花的高低點。
      </p>

      <h3 style={{ marginTop: 18 }}>三種趨勢層級</h3>
      <ul style={{ fontSize: 14.5, lineHeight: 1.8, paddingLeft: 20, margin: 0 }}>
        <li>
          <b>主要趨勢</b>
          ：像大海的潮汐，持續一年以上，決定是牛市還是熊市，是道氏理論最核心的觀察層級。
        </li>
        <li>
          <b>次級趨勢</b>
          ：像波浪，與主要趨勢方向相反（回檔或反彈），通常持續數週到數個月。
        </li>
        <li>
          <b>小型趨勢</b>
          ：像漣漪，持續幾天到幾週，容易受短線雜訊或情緒干擾。
        </li>
      </ul>

      <h3 style={{ marginTop: 18 }}>六大核心原則</h3>
      <ol style={{ fontSize: 14.5, lineHeight: 1.8, paddingLeft: 20, margin: 0 }}>
        <li>
          <b>價格反映一切</b>
          ：市場價格已綜合反映已知消息與預期，重點看價格走勢本身。
        </li>
        <li>
          <b>趨勢分三層</b>
          ：同時存在主要、次級與小型趨勢，看盤要先分清看的是哪一層。
        </li>
        <li>
          <b>主要趨勢分三階段</b>
          ：以牛市為例，通常經歷「累積階段（早期布局）」、「大眾參與階段（加速上漲）」與「分配／過度階段（情緒過熱、出貨）」。
        </li>
        <li>
          <b>指數相互驗證</b>
          ：傳統上觀察道瓊工業平均指數與道瓊運輸平均指數，兩者同向創新高或跌破前低，趨勢訊號才更扎實。本工具另加費城半導體與那斯達克，作為科技側的延伸驗證。
        </li>
        <li>
          <b>成交量驗證趨勢</b>
          ：順著趨勢方向通常伴隨較明顯的成交量變化，作為輔助確認。
        </li>
        <li>
          <b>趨勢延續直到明確反轉</b>
          ：高點越來越高、低點越來越高時視為多頭延續，直到出現明確反轉訊號才改變判斷。
        </li>
      </ol>

      <h3 style={{ marginTop: 18 }}>實戰常見用法與限制</h3>
      <ul style={{ fontSize: 14.5, lineHeight: 1.8, paddingLeft: 20, margin: 0 }}>
        <li>
          <b>用法</b>
          ：多頭時看「頭頭高、底底高」，等回檔不破前低、再突破前高確認方向；許多交易者也會延伸出「123
          法則」或箱型盤整突破來輔助判斷。
        </li>
        <li>
          <b>限制</b>
          ：因為強調「等確認才動作」，進出場訊號通常比最高點、最低點晚一段，震盪盤容易反覆進出，且只看大盤方向，不負責挑個股或估值。
        </li>
      </ul>
        </div>
      </details>
    </section>
  );
}

/* ---------- 今日頁道氏組 ---------- */

export function DowSection() {
  const [range, setRange] = useState<RangeKey>("2y");
  const query = useQuery({
    queryKey: qk.dowTheory(),
    queryFn: () => api.getDowTheory({}),
    staleTime: STALE.intraday,
  });
  const data = query.data;

  if (query.isPending) {
    return (
      <>
        <section className="card" aria-label="道氏理論載入中">
          <h2>道氏理論・大盤趨勢</h2>
          <p style={{ fontSize: 14 }}>
            正在讀加權指數近兩年走勢，判定主要／次級／小型趨勢與階段…
          </p>
        </section>
        <DowExplanation />
      </>
    );
  }
  if (query.isError || !data || !data.ok || !data.primary || !data.secondary) {
    return (
      <>
        <section className="card" aria-label="道氏理論">
          <h2>道氏理論・大盤趨勢</h2>
          <p style={{ fontSize: 14 }}>
            {data?.message ??
              "大盤趨勢資料暫時無法取得，請稍後重新整理。"}
          </p>
          <button
            type="button"
            className="seg"
            style={{ border: "1px solid var(--border)", cursor: "pointer" }}
            onClick={() => query.refetch()}
          >
            <span style={{ padding: "7px 18px", display: "inline-block" }}>
              重新整理
            </span>
          </button>
        </section>
        <DowExplanation />
      </>
    );
  }

  const primary = data.primary;
  const secondary = data.secondary;
  const minor = data.minor;
  const stage = data.stage;
  const volume = data.volume;
  const confirmation = data.confirmation;

  const principleReadings: Array<{ title: string; reading: string }> = [
    {
      title: "1. 價格反映一切",
      reading: `本工具只看加權指數價格結構本身，不預測消息；最新收盤 ${data.close != null ? fmtPrice(data.close) : "—"} 點（${data.asOf ?? "—"}${data.live ? "，盤中暫值" : ""}）。`,
    },
    {
      title: "2. 趨勢分三層",
      reading: `主要趨勢${primary.label}（${primary.structure}）、次級趨勢${secondary.label}（${secondary.structure}）、小型趨勢${minor?.label ?? "—"}。先看潮汐，再看波浪，漣漪不改方向。`,
    },
    {
      title: "3. 主要趨勢分三階段",
      reading: stage
        ? `目前推估為「${stage.name}」${stage.trendMovePct != null ? `，自趨勢起點以來 ${fmtPct(stage.trendMovePct)}` : ""}。階段為規則推估，依據見下方階段卡。`
        : "階段資料待更新。",
    },
    {
      title: "4. 指數相互驗證",
      reading: confirmation
        ? confirmation.verdict
        : "道瓊工業／運輸／費城半導體／那斯達克資料暫時無法取得，相互驗證待更新。",
    },
    {
      title: "5. 成交量驗證趨勢",
      reading: volume?.verdict ?? "成交金額資料待更新。",
    },
    {
      title: "6. 趨勢延續直到明確反轉",
      reading:
        primary.direction === "up"
          ? `主要多頭視為延續，直到出現明確反轉：收盤跌破主要前低 ${pivotText(primary.lastLow)}，或 123 法則成立（見下方觀察）。`
          : primary.direction === "down"
            ? `主要空頭視為延續，直到出現明確反轉：收盤突破主要前高 ${pivotText(primary.lastHigh)}，或 123 法則成立（見下方觀察）。`
            : "主要趨勢盤整中，等收盤突破箱型上下緣（次級前高／前低）再定方向。",
    },
  ];

  return (
    <>
      <section className="hero" aria-label="道氏理論判定總覽">
        <div className="lab">
          道氏理論・加權指數主要趨勢（{data.asOf ?? "—"}
          {data.live ? "・盤中暫值" : "・收盤"}）
        </div>
        <div className="big">
          {dirArrow(primary.direction)}
          {primary.label}
          {stage ? `・${stage.name}` : ""}
        </div>
        <p className="note" style={{ margin: "6px 0 0" }}>
          加權指數{" "}
          <b className="num">
            {data.close != null ? fmtPrice(data.close) : "—"}
          </b>{" "}
          點
          {data.changePct != null && (
            <span className={chgCls(data.changePct)}>
              {" "}
              {arrow(data.changePct)}
              {fmtPct(data.changePct)}
            </span>
          )}
          ；主要結構「{primary.structure}」，次級趨勢{secondary.label}
          （{secondary.structure}），小型趨勢{minor?.label ?? "—"}。
          {primary.direction === "up" &&
            "潮汐向上，回檔不破前低、突破前高續抱方向；明確反轉訊號出現前不預設高點。"}
          {primary.direction === "down" &&
            "潮汐向下，反彈不過前高、跌破前低續看空；明確反轉訊號出現前不預設低點。"}
          {primary.direction === "range" &&
            "潮汐方向未明，先等突破箱型上下緣確認方向。"}
        </p>
        <p className="note" style={{ margin: "8px 0 0" }}>
          <button
            type="button"
            className="linklike"
            style={{
              background: "none",
              border: "none",
              padding: 0,
              cursor: "pointer",
              fontSize: 12,
              minHeight: 0,
            }}
            onClick={() => query.refetch()}
            disabled={query.isFetching}
          >
            {query.isFetching ? "更新中…" : "重新整理判定"}
          </button>
        </p>
      </section>

      <section className="card" aria-label="加權指數走勢與轉折點">
        <h2>加權指數走勢與主要轉折點</h2>
        <p className="sub">
          藍線收盤、灰線 60 日線、金色虛線 200
          日線；圓點為主要趨勢轉折點（紅高綠低，半透明為進行中、尚未確認），連線即主要波段；紅綠虛線為次級前高／前低。
        </p>
        <div className="seg" role="group" aria-label="走勢圖期間">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              className={range === r.key ? "on" : ""}
              aria-pressed={range === r.key}
              onClick={() => setRange(r.key)}
            >
              {r.label}
            </button>
          ))}
        </div>
        <DowChart data={data} range={range} />
      </section>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: "var(--space-card)",
          marginBottom: "var(--space-card)",
        }}
      >
        <LayerCard
          title="主要趨勢"
          metaphor="潮汐・一年以上"
          layer={primary}
          note="以 8% 轉折幅度切分主要波段；這是道氏理論最核心的層級，決定牛熊方向。"
        />
        <LayerCard
          title="次級趨勢"
          metaphor="波浪・數週到數月"
          layer={secondary}
          note="以 3.5% 轉折幅度切分；多頭中的回檔、空頭中的反彈都屬於這一層，不改主要方向。"
        />
        {minor && (
          <article
            className="card"
            aria-label="小型趨勢判定"
            style={{ marginBottom: 0 }}
          >
            <h3>
              小型趨勢
              <span
                style={{ color: "var(--dim)", fontSize: 13, fontWeight: 400 }}
              >
                {" "}
                ・漣漪・數天到數週
              </span>{" "}
              <span className={dirTagClass(minor.direction)}>
                {dirArrow(minor.direction)}
                {minor.label}
              </span>
            </h3>
            <p className="kv" style={{ margin: "0 0 2px" }}>
              近 5 日{" "}
              <b className={chgCls(minor.chg5)}>{fmtPct(minor.chg5)}</b>
              、近 10 日{" "}
              <b className={chgCls(minor.chg10)}>{fmtPct(minor.chg10)}</b>
            </p>
            <p className="kv" style={{ margin: "0 0 2px" }}>
              5 日線 {minor.ma5 != null ? fmtPrice(minor.ma5) : "—"}、10
              日線 {minor.ma10 != null ? fmtPrice(minor.ma10) : "—"}
            </p>
            <p className="sub" style={{ margin: "6px 0 0" }}>
              {minor.note}
            </p>
          </article>
        )}
      </div>

      {stage && (
        <section className="card" aria-label="主要趨勢階段">
          <h2>
            主要趨勢階段：{stage.name}
            <span
              style={{ color: "var(--dim)", fontSize: 13, fontWeight: 400 }}
            >
              {" "}
              （規則推估）
            </span>
          </h2>
          <p className="sub">
            {primary.direction === "up"
              ? "牛市三階段：累積（早期布局）→ 大眾參與（加速上漲）→ 分配／過度（情緒過熱、出貨）。"
              : primary.direction === "down"
                ? "熊市對應三階段：初跌（分配）→ 恐慌下跌 → 築底（絕望）。"
                : "主要趨勢盤整中，階段等方向確認後再判。"}
          </p>
          <ul
            style={{
              fontSize: 14,
              lineHeight: 1.8,
              paddingLeft: 20,
              margin: 0,
            }}
          >
            {stage.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
          <p className="sub" style={{ marginTop: 8 }}>
            階段由趨勢漲跌幅、歷時、兩年區間位置、200
            日線乖離與成交金額趨勢評分推估，是輔助判讀，不是道氏理論的機械訊號；趨勢方向本身只看轉折結構。
          </p>
        </section>
      )}

      <section className="card" aria-label="六大原則對照現在">
        <h2>六大原則・對照現在</h2>
        <p className="sub">把六大核心原則逐條套到目前的大盤讀數。</p>
        <div style={{ display: "grid", gap: 10 }}>
          {principleReadings.map((p) => (
            <div key={p.title}>
              <p className="kv" style={{ margin: 0 }}>
                <b>{p.title}</b>
              </p>
              <p
                style={{
                  fontSize: 14,
                  lineHeight: 1.7,
                  margin: "2px 0 0",
                  color: "var(--ink-2)",
                }}
              >
                {p.reading}
              </p>
            </div>
          ))}
        </div>
      </section>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
          gap: "var(--space-card)",
          marginBottom: "var(--space-card)",
        }}
      >
        {volume && (
          <article
            className="card"
            aria-label="成交量驗證"
            style={{ marginBottom: 0 }}
          >
            <h3>成交量驗證（成交金額）</h3>
            <p className="kv" style={{ margin: "0 0 2px" }}>
              近 20 日平均{" "}
              <b>
                {volume.avg20Yi != null
                  ? `${fmtInt(volume.avg20Yi)} 億`
                  : "—"}
              </b>
              ，前 60 日平均{" "}
              {volume.avgPrior60Yi != null
                ? `${fmtInt(volume.avgPrior60Yi)} 億`
                : "—"}
              {volume.trendPct != null && (
                <>
                  （
                  <span className={chgCls(volume.trendPct)}>
                    {fmtPct(volume.trendPct)}
                  </span>
                  ）
                </>
              )}
            </p>
            <p className="kv" style={{ margin: "0 0 2px" }}>
              近 20 日上漲日平均{" "}
              {volume.upDayAvgYi != null
                ? `${fmtInt(volume.upDayAvgYi)} 億`
                : "—"}
              、下跌日平均{" "}
              {volume.downDayAvgYi != null
                ? `${fmtInt(volume.downDayAvgYi)} 億`
                : "—"}
              {volume.upDownRatio != null
                ? `，漲跌量比 ${volume.upDownRatio}`
                : ""}
            </p>
            <p style={{ fontSize: 14, lineHeight: 1.7, margin: "6px 0 0" }}>
              {volume.verdict}
            </p>
          </article>
        )}

        <article
          className="card"
          aria-label="關鍵價位"
          style={{ marginBottom: 0 }}
        >
          <h3>關鍵價位（距最新收盤）</h3>
          <div style={{ display: "grid", gap: 4 }}>
            {data.levels.map((l) => (
              <p
                key={l.label}
                className="kv"
                style={{
                  margin: 0,
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                }}
              >
                <span>
                  {l.label}
                  {l.date ? (
                    <span style={{ color: "var(--dim)" }}>・{l.date}</span>
                  ) : null}
                </span>
                <span>
                  <b className="num">{fmtPrice(l.value)}</b>{" "}
                  <span className={chgCls(l.distPct)}>
                    {fmtPct(l.distPct)}
                  </span>
                </span>
              </p>
            ))}
          </div>
          <p className="sub" style={{ marginTop: 8 }}>
            百分比為最新收盤相對該價位的位置：正值表示收盤已在該價位之上。回檔不破次級前低、再突破次級前高，是多頭延續的確認路徑（空頭相反）。
          </p>
        </article>
      </div>

      {data.rule123 && (
        <section className="card" aria-label={data.rule123.title}>
          <h2>{data.rule123.title}</h2>
          <div style={{ display: "grid", gap: 8 }}>
            {data.rule123.steps.map((s) => (
              <p key={s.label} className="kv" style={{ margin: 0 }}>
                <span className={s.done ? "tag mid" : "tag"}>
                  {s.done ? "已成立" : "未成立"}
                </span>{" "}
                <b>{s.label}</b>
                <br />
                <span style={{ color: "var(--ink-2)" }}>{s.note}</span>
              </p>
            ))}
          </div>
          <div className="note-box">{data.rule123.verdict}</div>
        </section>
      )}

      {confirmation && (
        <section className="card" aria-label="指數相互驗證">
          <h2>指數相互驗證・道瓊工業 vs 道瓊運輸＋費城半導體・那斯達克</h2>
          <p className="sub">
            道氏理論的原版驗證對是道瓊工業與道瓊運輸：兩個指數同向創新高或跌破前低，趨勢訊號才更扎實。費城半導體與那斯達克是科技側的延伸驗證（半導體與科技股是否跟上），不併入原版相互驗證的判定。台股主要趨勢以上方加權指數結構為準，這裡看美股大方向是否同向。
          </p>
          <div
            className="stat-grid"
            style={{
              gridTemplateColumns:
                "repeat(auto-fit, minmax(min(220px, 100%), 1fr))",
            }}
          >
            {[
              { name: "道瓊工業指數", v: confirmation.industrial },
              { name: "道瓊運輸指數", v: confirmation.transportation },
              { name: "費城半導體指數", v: confirmation.semiconductor },
              { name: "那斯達克綜合指數", v: confirmation.nasdaq },
            ].map(({ name, v }) => (
              <div
                className="stat"
                key={name}
                style={{ textAlign: "left", padding: "10px 14px" }}
              >
                <div className="l">
                  {name}
                  {v ? `（${v.date}）` : ""}{" "}
                  {v && (
                    <span className={dirTagClass(v.direction)}>
                      {dirArrow(v.direction)}
                      {v.label}
                    </span>
                  )}
                </div>
                {v ? (
                  <>
                    <div className="v num" style={{ fontSize: 19 }}>
                      {fmtPrice(v.close)}
                    </div>
                    <div className="l">結構：{v.structure}</div>
                    <div className="l">
                      52 週高 {fmtPrice(v.high52)}（{v.high52Date}
                      ），距高點{" "}
                      <span className={chgCls(v.distFromHighPct)}>
                        {fmtPct(v.distFromHighPct)}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="l" style={{ marginTop: 6 }}>
                    資料暫時無法取得，未計入驗證。
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="note-box">{confirmation.verdict}</div>
        </section>
      )}

      <DowExplanation />

      <section className="card" aria-label="判定方法與來源">
        <h3>判定方法與來源</h3>
        <p style={{ fontSize: 13.5, lineHeight: 1.8, margin: 0 }}>
          加權指數收盤與上市成交金額取自證交所 FMTQIK（近兩年、共{" "}
          {data.sessions}{" "}
          個交易日），盤中以即時報價補上當日暫值；道瓊工業、道瓊運輸、費城半導體與那斯達克綜合指數取自
          Yahoo Finance 日線。轉折點以收盤價
          zigzag 切分：主要趨勢 8%、次級趨勢
          3.5%、相互驗證四指數 5%，價格反向移動達門檻才確認轉折，最近的極值標示為「進行中」。方向由最近兩個高低點結構判定（頭頭高底底高＝多頭、頭頭低底底低＝空頭，否則盤整）；小型趨勢看近
          5／10 日漲跌與 5／10
          日線位置。階段為評分推估（趨勢漲跌幅、歷時、兩年區間位置、200
          日線乖離、成交金額趨勢），僅供判讀輔助。道氏理論強調等確認才動作，訊號本來就比高低點晚一段；本組只判大盤方向，不挑個股、不估值，也不是買賣建議。
        </p>
      </section>
    </>
  );
}
