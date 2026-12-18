// 鎖定輸入快照 section for the 成績 page: every prediction lock now
// stores the COMPLETE inputs behind its call (per method: signal /
// vote raw values, the indicator series, exogenous inputs, weekly
// change series, IMF components) next to the locked result. This
// section lists those snapshots and renders one payload in full.
// Locks from before the feature have no snapshot — the list simply
// starts empty and accumulates from the next lock on; nothing is
// backfilled.
import { useQuery } from "@tanstack/react-query";
import { api, type ApiRequest, type ApiResponse } from "./api";
import { dirLabel, fmtInt, fmtSignedPct, XRow } from "./shared";

type Snapshots = ApiResponse<typeof api, "getPredictionSnapshots">;
type SnapshotRow = Snapshots["snapshots"][number];
type MethodFilter =
  | "gp"
  | "mantra"
  | "tech"
  | "arima"
  | "lstm"
  | "hht"
  | "weekly"
  | "bbands"
  | null;

export type ScoreMethod = NonNullable<ApiRequest<typeof api, "getPredictionSnapshots">["method"]>;
export const SCORE_METHOD_LABELS: Record<ScoreMethod, string> = {
  gp: "方法1・大盤預測模型",
  mantra: "方法2・口訣預測",
  tech: "方法3・技術指標投票",
  arima: "方法4・ARIMAX 統計基準",
  lstm: "方法5・LSTM 深度學習",
  weekly: "方法6・週期望值預測",
  hht: "方法7・HHT 週期預測",
  bbands: "方法8・布林帶均值回歸",
};

function kindText(row: SnapshotRow): string {
  if (row.method === "weekly") {
    return row.windowDays === 60
      ? "過去 3 個月窗口"
      : row.windowDays === 120
        ? "過去 6 個月窗口"
        : `近 ${row.windowDays ?? "—"} 日窗口`;
  }
  if (row.method === "mantra") return "每日紀錄";
  return row.kind === "preliminary" ? "初估" : "定案";
}

function resultText(row: SnapshotRow): string {
  if (row.method === "mantra") return "當日判斷與驗收";
  if (row.method === "weekly") {
    const p = row.probability;
    return `期望週漲幅 ${p == null ? "—" : fmtSignedPct(p)}・${dirLabel(row.direction)}`;
  }
  return `上漲機率 ${row.probability == null ? "—" : `${row.probability.toFixed(1)}%`}・${dirLabel(row.direction)}`;
}

// ---------------------------------------------------------------------------
// Generic payload rendering: scalars and flat objects become key-value
// rows; arrays of objects become tables; number series become a
// scrollable value list. Every stored value is shown — the viewer
// never summarizes the payload away.
// ---------------------------------------------------------------------------

const KEY_LABELS: Record<string, string> = {
  version: "快照版本",
  params: "鎖定當下參數",
  signals: "各訊號原始值",
  votes: "八票原始值",
  indicators: "指標原始值",
  indexSeries: "輸入的加權指數序列",
  order: "模型階數",
  forecastClose: "預測次日收盤",
  forecastChangePct: "預測漲跌幅（%）",
  sigmaPct: "殘差 σ（%）",
  exog: "外生變數",
  series: "指標序列（送入 AI 的輸入）",
  foreignTrustYi: "法人（外資＋投信）買賣超（億元）",
  marginDeltaLots: "融資餘額增減（張）",
  nightPct: "台指期夜盤漲跌（%）",
  intl: "國際指數最新漲跌（%）",
  rationale: "AI 依據",
  windowDays: "窗口（交易日）",
  weeksUsed: "使用週數",
  expectedPct: "期望週漲幅（%）",
  weeklySeries: "窗口內週漲幅序列",
  score: "能量加權方向分數",
  dominantPeriod: "主導週期（日）",
  components: "IMF 分量摘要",
  windowSeries: "HHT 輸入收盤序列",
  imfs: "IMF 分量序列",
  residue: "長期趨勢（殘差）序列",
  day: "當日指數行情",
  matched: "當日情境判斷",
  mantraOutcomes: "逐口訣判定",
};

const COL_LABELS: Record<string, string> = {
  date: "日期",
  close: "收盤",
  changePct: "漲跌%",
  prevClose: "昨收",
  open: "開盤",
  high: "最高",
  low: "最低",
  changePoints: "漲跌點",
  k: "K",
  d: "D",
  rsi: "RSI",
  dif: "DIF",
  dea: "DEA",
  hist: "MACD柱",
  macdHist: "MACD柱",
  ma5: "MA5",
  ma20: "MA20",
  pctB: "%B",
  friday: "週五",
  lastDate: "最後交易日",
  name: "名稱",
  value: "數值",
  signal: "訊號",
  adjustment: "調整（百分點）",
  note: "說明",
  periodDays: "週期（日）",
  energyShare: "能量%",
  contribution: "方向貢獻",
  mantra: "口訣",
  outcome: "判定",
  usMean: "美股平均（%）",
  asiaMean: "日韓平均（%）",
  usBeta: "美股係數",
  asiaBeta: "日韓係數",
  spx: "S&P 500",
  ixic: "那斯達克綜合",
  dji: "道瓊工業",
  kospi: "韓國 KOSPI",
  nikkei: "日經 225",
};

function cellText(col: string, v: unknown): string {
  if (v == null) return "—";
  if (col === "signal" && typeof v === "string") return dirLabel(v);
  if (col === "outcome" && typeof v === "string") {
    return v === "right" ? "對" : v === "wrong" ? "錯" : "未明確判定";
  }
  if (typeof v === "number") {
    return Number.isInteger(v)
      ? fmtInt(v)
      : String(Math.round(v * 10000) / 10000);
  }
  if (typeof v === "boolean") return v ? "是" : "否";
  return String(v);
}

function isScalar(v: unknown): boolean {
  return v == null || typeof v !== "object";
}

function isFlatObject(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.values(v as Record<string, unknown>).every(isScalar)
  );
}

function ObjectTable({ rows }: { rows: Array<Record<string, unknown>> }) {
  const cols: string[] = [];
  for (const r of rows) {
    for (const k of Object.keys(r)) {
      if (!cols.includes(k)) cols.push(k);
    }
  }
  return (
    <div style={{ maxHeight: 280, overflowY: "auto", overflowX: "auto" }}>
      <table className="mini">
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c}>{COL_LABELS[c] ?? c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c}>{cellText(c, r[c])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// Fallback for values the structured renderers cannot show (nested
// objects, non-number series elements): the raw JSON, so no stored
// value is silently dropped or printed as [object Object].
function JsonBlock({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <div className="sub" style={{ marginBottom: 4 }}>
        {label}
      </div>
      <pre
        style={{
          maxHeight: 280,
          overflowY: "auto",
          whiteSpace: "pre-wrap",
          wordBreak: "break-all",
          fontSize: 12,
          margin: 0,
        }}
      >
        {JSON.stringify(value, null, 2) ?? String(value)}
      </pre>
    </div>
  );
}

function NumberSeries({ values, label }: { values: number[]; label: string }) {
  // Callers cast unchecked payload arrays; verify before joining so
  // object elements never render as [object Object].
  if (
    !Array.isArray(values) ||
    !values.every((v) => typeof v === "number")
  ) {
    return <JsonBlock label={label} value={values} />;
  }
  return (
    <div>
      <div className="sub" style={{ marginBottom: 4 }}>
        {label}・共 {values.length} 點
      </div>
      <pre
        style={{
          maxHeight: 140,
          overflowY: "auto",
          whiteSpace: "pre-wrap",
          wordBreak: "break-all",
          fontSize: 12,
          margin: 0,
        }}
      >
        {values.join(", ")}
      </pre>
    </div>
  );
}

function PayloadBlock({ k, v }: { k: string; v: unknown }) {
  const label = KEY_LABELS[k] ?? k;
  if (Array.isArray(v)) {
    if (v.length === 0) return null;
    if (typeof v[0] === "number") {
      return <NumberSeries values={v as number[]} label={label} />;
    }
    if (Array.isArray(v[0])) {
      // IMF component series: one number series per component.
      return (
        <div>
          {(v as number[][]).map((series, i) => (
            <NumberSeries key={i} values={series} label={`${label} ${i + 1}`} />
          ))}
        </div>
      );
    }
    return (
      <div>
        <div className="sub" style={{ marginBottom: 4 }}>
          {label}
        </div>
        <ObjectTable rows={v as Array<Record<string, unknown>>} />
      </div>
    );
  }
  return null;
}

function PayloadView({ payload }: { payload: Record<string, unknown> }) {
  const entries = Object.entries(payload);
  const kvEntries = entries.filter(([, v]) => isScalar(v) || isFlatObject(v));
  const blocks = entries.filter(([, v]) => Array.isArray(v));
  // Anything else (an object containing arrays/objects) would fall
  // between the two renderers above and vanish; show it as JSON.
  const fallbacks = entries.filter(
    ([, v]) => !isScalar(v) && !isFlatObject(v) && !Array.isArray(v),
  );
  return (
    <div style={{ display: "grid", gap: 14 }}>
      {kvEntries.length > 0 && (
        <table className="mini">
          <tbody>
            {kvEntries.map(([k, v]) => {
              if (isFlatObject(v)) {
                return Object.entries(v).map(([sub, sv]) => (
                  <tr key={`${k}.${sub}`}>
                    <th style={{ whiteSpace: "nowrap" }}>
                      {KEY_LABELS[k] ?? k}・{COL_LABELS[sub] ?? sub}
                    </th>
                    <td>{cellText(sub, sv)}</td>
                  </tr>
                ));
              }
              return (
                <tr key={k}>
                  <th style={{ whiteSpace: "nowrap" }}>{KEY_LABELS[k] ?? k}</th>
                  <td style={{ whiteSpace: "pre-wrap" }}>{cellText(k, v)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {blocks.map(([k, v]) => (
        <PayloadBlock key={k} k={k} v={v} />
      ))}
      {fallbacks.map(([k, v]) => (
        <JsonBlock key={k} label={KEY_LABELS[k] ?? k} value={v} />
      ))}
    </div>
  );
}

function SnapshotDetail({ id }: { id: number }) {
  const q = useQuery({
    queryKey: ["prediction-snapshot", id],
    queryFn: () => api.getPredictionSnapshot({ id }),
    staleTime: 10 * 60 * 1000,
  });
  if (q.isPending) return <p className="sub">快照載入中…</p>;
  if (q.isError || !q.data.snapshot) {
    return <p className="sub">快照讀取失敗，請稍後再試。</p>;
  }
  let payload: Record<string, unknown> | null = null;
  try {
    payload = JSON.parse(q.data.snapshot.payload) as Record<string, unknown>;
  } catch {
    payload = null;
  }
  if (!payload) return <p className="sub">快照內容無法解析。</p>;
  return <PayloadView payload={payload} />;
}

function SnapshotRowView({ row }: { row: SnapshotRow }) {
  return (
    <XRow
      aria-label={`${SCORE_METHOD_LABELS[row.method as ScoreMethod] ?? row.method} ${row.targetDate} 快照`}
      head={
        <span style={{ display: "grid", gap: 2, textAlign: "left" }}>
          <span>
            <b>{SCORE_METHOD_LABELS[row.method as ScoreMethod] ?? row.method}</b>
            {"・"}
            {row.method === "weekly"
              ? `目標週五 ${row.targetDate}`
              : row.method === "mantra"
                ? `紀錄日 ${row.targetDate}`
                : `目標日 ${row.targetDate}`}
            {"・"}
            {kindText(row)}
          </span>
          <span className="sub">
            {resultText(row)}・輸入基準日 {row.asOf || "—"}・快照{" "}
            {row.payloadBytes >= 1024
              ? `${(row.payloadBytes / 1024).toFixed(1)} KB`
              : `${row.payloadBytes} B`}
          </span>
        </span>
      }
    >
      <SnapshotDetail id={row.id} />
    </XRow>
  );
}

export function SnapshotsSection({
  methodFilter = null,
}: {
  methodFilter?: MethodFilter;
}) {
  // Page-level filter: the 成績 page's method dropdown drives this
  // section too — a single method selected there shows only that
  // method's snapshots; 全部方法 (null) shows every method.
  const method = methodFilter;
  const q = useQuery({
    queryKey: ["prediction-snapshots", method],
    queryFn: () =>
      api.getPredictionSnapshots({ method, limit: 60 }),
    staleTime: 60 * 1000,
  });
  const rows = q.data?.snapshots ?? [];
  return (
    <section className="card" id="snapshots" aria-label="鎖定輸入快照">
      <h2>鎖定輸入快照</h2>
      <p className="sub" style={{ marginTop: 2 }}>
        每次鎖定預測時，當時用來計算的完整輸入會連同結果一起存檔——方法5的
        30 日指標序列、法人買賣超、融資增減、夜盤與美股／日韓收盤，方法7的
        IMF 分量，其餘方法各自的訊號、票數、階數與序列——供日後誠實回放、自動優化與長期
        AI 預測使用。展開任一筆即可查看當時存下的全部輸入。
      </p>
      {method ? (
        <p className="sub" role="status" style={{ margin: "10px 0" }}>
          目前依上方「方法」選單只顯示
          <b>{SCORE_METHOD_LABELS[method] ?? method}</b>
          的快照；在上方選「全部方法」即可查看全部方法的快照。
        </p>
      ) : (
        <p className="sub" style={{ margin: "10px 0" }}>
          目前顯示全部方法的快照；在上方「方法」選單選定單一方法時，這裡也會只顯示該方法的快照。
        </p>
      )}
      {q.isPending ? (
        <p className="sub">快照清單載入中…</p>
      ) : q.isError ? (
        <p className="sub">快照清單讀取失敗，請稍後再試。</p>
      ) : rows.length === 0 ? (
        <p className="sub">
          {method
            ? "這個方法尚無快照，將於下一次鎖定時自動存下第一筆。"
            : "尚無快照。快照自本功能上線後、於每次鎖定預測時自動累積；先前鎖定的紀錄只有摘要，未保存完整輸入，不會補造。"}
        </p>
      ) : (
        <div>
          {rows.map((row) => (
            <SnapshotRowView key={row.id} row={row} />
          ))}
        </div>
      )}
    </section>
  );
}
