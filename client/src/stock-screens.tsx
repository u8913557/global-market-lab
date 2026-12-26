// 選股篩選流程 (added 2026-12-13): four fact screens beside the
// 排行 page 事實榜 — 價值／成長／品質／主題掃描， each its own card
// stating 入選門檻 and 排除條件， candidates from getStockScreens
// (same stores/numbers as the fact boards and 板塊 page). The
// 價值 thresholds （本益比上限／殖利率下限／股價淨值比上限， defaults
// 12／5%／2) are user-adjustable on the card; changing them
// re-queries the server (never filters the top-10 client-side).
// A
// candidate can be added to the 篩選加入觀察股 list; after adding,
// the card prompts to build a 論點 and mounts the thesis card
// inline. Candidate lists only — no buy/sell advice, buy points,
// target prices, or price predictions anywhere in this module.
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { STALE, qk } from "./query-keys";

const ThesisCard = lazy(() =>
  import("./thesis").then((m) => ({ default: m.ThesisCard })),
);

type ScreensData = ApiResponse<typeof api, "getStockScreens">;
type ScreenSection = ScreensData["sections"][number];
type ScreenKey = ScreenSection["key"];
type ValueThresholds = ScreensData["valueThresholds"];
type ThresholdInputs = Record<keyof ValueThresholds, string>;

const VALUE_THRESHOLD_DEFAULTS: ValueThresholds = {
  maxPE: 12,
  minYield: 5,
  maxPB: 2,
};

function fmtThreshold(v: number): string {
  return String(Number(v.toFixed(2)));
}

const SCREEN_LABEL: Record<string, string> = {
  value: "價值篩選",
  growth: "成長篩選",
  quality: "品質篩選",
  theme: "主題掃描",
};

const SCREEN_COPY: Record<
  ScreenKey,
  { title: string; thresholds: string[]; exclusions: string[]; sortNote: string }
> = {
  value: {
    title: "價值篩選",
    thresholds: [
      "本益比大於 0 且不超過 12 倍",
      "殖利率不低於 5%",
      "股價淨值比不超過 2 倍",
    ],
    exclusions: [
      "本益比無值（虧損股證交所不公布本益比）排除",
      "殖利率或股價淨值比缺值排除",
      "ETF 不在證交所 BWIBBU 估值表內，不入篩",
    ],
    sortNote: "符合門檻者依殖利率由高至低列前 10 檔；殖利率為證交所公布值（依股利年度計算），不代表未來配息。",
  },
  growth: {
    title: "成長篩選",
    thresholds: [
      "最新月營收年增率不低於 50%",
      "累計營收年增率不低於 30%（單月與累計同時看，避免只靠單月基期）",
      "當月營收不低於 1 億元",
      "最新一季累計 EPS 大於 0（獲利為正）",
    ],
    exclusions: [
      "月營收年增或累計年增缺值排除",
      "當月營收未滿 1 億元排除（基期太小，年增率容易失真）",
      "累計 EPS 小於或等於 0、或季報缺值排除",
    ],
    sortNote:
      "符合門檻者依累計營收年增率由高至低列前 10 檔。EPS 成長一項：以累計 EPS 為正把關，累計 EPS 年增（對去年同季，公開資訊觀測站彙總表歷史回補）列在候選指標中；不把累計值本身寫成成長率。年增率受去年同月基期與一次性收入（建案入帳等）影響，請併看累計年增。",
  },
  quality: {
    title: "品質篩選",
    thresholds: [
      "最新一季累計毛利率不低於 30%（營業毛利淨額 ÷ 營業收入，年初至該季底累計口徑）",
      "推估 ROE 最新值不低於 15%，且最新、約 60 個交易日前、約 120 個交易日前三個取樣日皆不低於 10%（穩定門檻）",
      "最新一季累計 EPS 大於 0",
      "累計營收不低於 1 億元",
    ],
    exclusions: [
      "金融業（銀行／證券／金控／保險）綜合損益表無營業毛利欄位，不入篩",
      "累計毛利率達 95% 以上排除（營業型態特殊，毛利口徑失真）",
      "任一取樣日推估 ROE 缺值或低於 10% 排除",
    ],
    sortNote:
      "符合門檻者依累計毛利率由高至低列前 10 檔。本站沒有資產負債表 ROE 來源，ROE 以推估值呈現：推估 ROE＝股價淨值比 ÷ 本益比（同日估值，約當每股盈餘 ÷ 每股淨值），不是公司申報的 ROE，請勿與財報 ROE 混用。毛利率為累計口徑，不是單季毛利率。",
  },
  theme: {
    title: "主題掃描",
    thresholds: [
      "板塊分類為強勢（近 5 日與近 20 日相對強弱 RS 皆不小於 0）或轉強（RS5 不小於 0、RS20 小於 0）",
      "板塊近 5 個交易日三大法人（外資＋投信＋自營商）淨流入合計大於 0",
      "候選為符合板塊中最新日成交金額前 4 名成分股",
    ],
    exclusions: [
      "複合指數板塊（電子工業／機電等，成分與子板塊重疊）排除，避免重複計算",
      "轉弱／弱勢板塊、或近 5 日法人淨流出（小於或等於 0）的板塊排除",
    ],
    sortNote:
      "符合門檻的板塊依近 5 日法人淨流入由高至低取前 3 個板塊列候選。法人淨流入為買賣超股數 × 收盤價的換算金額（交易所日報公布的是股數）；板塊強弱與資金流向是已發生的事實統計，不是後續走勢判斷。",
  },
};

function CandidateRow({
  candidate,
  rank,
  screen,
  onAdded,
}: {
  candidate: ScreenSection["candidates"][number];
  rank: number;
  screen: ScreenKey;
  onAdded: (code: string, name: string, message: string) => void;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState("");
  const addMut = useMutation({
    mutationFn: async () =>
      await api.addToWatchlistFromScreen({ code: candidate.code, screen }),
    onError: (err) =>
      setError(err instanceof Error ? err.message : "加入失敗，請再試一次。"),
    onSuccess: (res) => {
      if (!res.ok) {
        setError(res.message);
        return;
      }
      setError("");
      void queryClient.invalidateQueries({ queryKey: qk.stockScreens() });
      void queryClient.invalidateQueries({ queryKey: qk.watchlistAdditions() });
      onAdded(res.code, res.name, res.message);
    },
  });
  const already = candidate.inWatchlist || candidate.added;
  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "baseline",
        gap: "2px 10px",
        padding: "8px 0",
        borderTop: "1px solid var(--border)",
      }}
    >
      <span className="rank-no">{rank}</span>
      <span>
        <span className="stk-name">{candidate.name}</span>{" "}
        <span className="stk-code">
          {candidate.code}・{candidate.market === "listed" ? "上市" : "上櫃"}
        </span>
        {candidate.inWatchlist && (
          <span className="tag mid" style={{ marginLeft: 6 }}>
            已在觀察名單
          </span>
        )}
        {!candidate.inWatchlist && candidate.added && (
          <span className="tag ok" style={{ marginLeft: 6 }}>
            已加入觀察名單
          </span>
        )}
      </span>
      <span style={{ flex: 1 }} />
      <button
        type="button"
        className="refresh-btn"
        aria-label={
          already
            ? `為 ${candidate.code} ${candidate.name} 建立論點`
            : `將 ${candidate.code} ${candidate.name} 加入觀察名單`
        }
        disabled={addMut.isPending}
        onClick={() => {
          if (already) {
            onAdded(
              candidate.code,
              candidate.name,
              `${candidate.name}（${candidate.code}）已在觀察名單中。下一步：去論點卡建立論點，寫下你自己的判斷與失效條件。`,
            );
          } else {
            addMut.mutate();
          }
        }}
      >
        {addMut.isPending
          ? "加入中…"
          : already
            ? "建立論點"
            : "加入觀察名單"}
      </button>
      <div
        style={{
          flexBasis: "100%",
          display: "flex",
          flexWrap: "wrap",
          gap: "2px 14px",
          fontSize: 13,
          color: "var(--dim)",
        }}
      >
        {candidate.metrics.map((m) => (
          <span key={m.label}>
            {m.label}{" "}
            <b className="num" style={{ color: "var(--text)" }}>
              {m.value}
            </b>
          </span>
        ))}
      </div>
      {error && (
        <p
          role="alert"
          style={{ flexBasis: "100%", fontSize: 13, margin: "2px 0 0" }}
        >
          {error}
        </p>
      )}
    </div>
  );
}

const THRESHOLD_FIELDS: Array<{
  key: keyof ValueThresholds;
  label: string;
  unit: string;
  sliderMin: number;
  sliderMax: number;
  step: number;
}> = [
  { key: "maxPE", label: "本益比上限", unit: "倍", sliderMin: 1, sliderMax: 30, step: 0.5 },
  { key: "minYield", label: "殖利率下限", unit: "%", sliderMin: 0, sliderMax: 15, step: 0.1 },
  { key: "maxPB", label: "股價淨值比上限", unit: "倍", sliderMin: 0.1, sliderMax: 5, step: 0.1 },
];

/** Adjustable 價值 thresholds: number input + slider per leg.
 *  Edits are debounced in StockScreensSection and re-queried from
 *  the server; this component only holds the raw input strings. */
function ValueThresholdControls({
  inputs,
  error,
  updating,
  onChange,
  onReset,
}: {
  inputs: ThresholdInputs;
  error: string;
  updating: boolean;
  onChange: (key: keyof ValueThresholds, value: string) => void;
  onReset: () => void;
}) {
  const isDefault = THRESHOLD_FIELDS.every(
    (f) => inputs[f.key] === String(VALUE_THRESHOLD_DEFAULTS[f.key]),
  );
  return (
    <div style={{ margin: "2px 0 12px" }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: "10px 18px",
        }}
      >
        {THRESHOLD_FIELDS.map((f) => {
          const parsed = Number.parseFloat(inputs[f.key]);
          const sliderValue = Number.isFinite(parsed)
            ? Math.min(f.sliderMax, Math.max(f.sliderMin, parsed))
            : VALUE_THRESHOLD_DEFAULTS[f.key];
          const inputId = `value-threshold-${f.key}`;
          return (
            <div key={f.key} className="strat-field">
              <label htmlFor={inputId}>
                {f.label}（預設 {fmtThreshold(VALUE_THRESHOLD_DEFAULTS[f.key])}
                {f.unit}）
              </label>
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  id={inputId}
                  type="number"
                  inputMode="decimal"
                  aria-label={`價值篩選${f.label}（${f.unit}）`}
                  step={f.step}
                  value={inputs[f.key]}
                  style={{ width: 110 }}
                  onChange={(e) => onChange(f.key, e.target.value)}
                />
                <span aria-hidden="true">{f.unit}</span>
              </span>
              <input
                type="range"
                aria-label={`價值篩選${f.label}滑桿（${f.unit}）`}
                min={f.sliderMin}
                max={f.sliderMax}
                step={f.step}
                value={sliderValue}
                style={{ width: "100%", minHeight: 44 }}
                onChange={(e) => onChange(f.key, e.target.value)}
              />
            </div>
          );
        })}
      </div>
      <p className="sub" style={{ margin: "4px 0 0" }}>
        調整門檻後，清單與符合總數會依新門檻重新計算（最新一期快照）。
        {!isDefault && (
          <button
            type="button"
            className="refresh-btn"
            style={{ marginLeft: 8 }}
            onClick={onReset}
          >
            回到預設門檻（12／5%／2）
          </button>
        )}
        {updating && (
          <span role="status" style={{ marginLeft: 8 }}>
            依新門檻更新中…
          </span>
        )}
      </p>
      {error && (
        <p role="alert" style={{ fontSize: 13, margin: "6px 0 0" }}>
          {error}
        </p>
      )}
    </div>
  );
}

function ScreenCard({
  section,
  notice,
  onAdded,
  valueThresholds,
  valueControls,
}: {
  section: ScreenSection;
  notice: { code: string; name: string; message: string } | null;
  onAdded: (screen: ScreenKey, code: string, name: string, message: string) => void;
  /** Thresholds the server actually applied (value card only). */
  valueThresholds?: ValueThresholds;
  valueControls?: ReactNode;
}) {
  const copy = SCREEN_COPY[section.key];
  const thresholds =
    section.key === "value" && valueThresholds
      ? [
          `本益比大於 0 且不超過 ${fmtThreshold(valueThresholds.maxPE)} 倍`,
          `殖利率不低於 ${fmtThreshold(valueThresholds.minYield)}%`,
          `股價淨值比不超過 ${fmtThreshold(valueThresholds.maxPB)} 倍`,
        ]
      : copy.thresholds;
  const [thesisOpen, setThesisOpen] = useState(false);
  return (
    <section className="card" aria-label={copy.title}>
      <h2>{copy.title}</h2>
      <p className="sub">
        {section.key === "theme"
          ? `符合門檻的板塊 ${section.total} 個・${section.universeNote}`
          : `符合門檻共 ${section.total} 檔，下表列前 ${section.candidates.length} 檔・${section.universeNote}`}
        {section.dataDate ? `・資料日期：${section.dataDate}` : ""}
      </p>
      {section.key === "value" && valueControls}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
          gap: "4px 20px",
          fontSize: 13.5,
        }}
      >
        <div>
          <h3 style={{ fontSize: 14.5, margin: "4px 0" }}>入選門檻</h3>
          <ul className="plain" style={{ margin: 0 }}>
            {thresholds.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
        <div>
          <h3 style={{ fontSize: 14.5, margin: "4px 0" }}>排除條件</h3>
          <ul className="plain" style={{ margin: 0 }}>
            {copy.exclusions.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      </div>
      <p className="sub" style={{ marginTop: 10 }}>
        {copy.sortNote}
      </p>
      {section.candidates.length === 0 ? (
        <p style={{ fontSize: 14 }}>{section.emptyNote}</p>
      ) : (
        section.candidates.map((c, i) => (
          <CandidateRow
            key={c.code}
            candidate={c}
            rank={i + 1}
            screen={section.key}
            onAdded={(code, name, message) => {
              setThesisOpen(false);
              onAdded(section.key, code, name, message);
            }}
          />
        ))
      )}
      <p className="sub" style={{ marginTop: 10 }}>
        {section.sourceNote}
        {section.dataDate ? `・資料日期 ${section.dataDate}` : ""}。
        候選名單只整理符合門檻的事實，不寫買賣建議。
      </p>
      {notice && (
        <div
          role="status"
          style={{
            border: "1px solid var(--border)",
            borderRadius: 6,
            padding: "10px 12px",
            marginTop: 10,
          }}
        >
          <p style={{ fontSize: 14, margin: "0 0 8px" }}>{notice.message}</p>
          <button
            type="button"
            className="refresh-btn"
            aria-expanded={thesisOpen}
            onClick={() => setThesisOpen((v) => !v)}
          >
            {thesisOpen
              ? `收合 ${notice.code} ${notice.name} 論點卡`
              : `前往論點卡建立論點（${notice.code} ${notice.name}）`}
          </button>
          {thesisOpen && (
            <Suspense
              fallback={
                <p style={{ fontSize: 14, marginTop: 10 }}>論點卡載入中…</p>
              }
            >
              <div style={{ marginTop: 10 }}>
                <ThesisCard symbol={notice.code} />
              </div>
            </Suspense>
          )}
        </div>
      )}
    </section>
  );
}

/** The four screens, mounted under the 事實榜 on the 排行 page. */
export function StockScreensSection() {
  const [thresholdInputs, setThresholdInputs] = useState<ThresholdInputs>({
    maxPE: String(VALUE_THRESHOLD_DEFAULTS.maxPE),
    minYield: String(VALUE_THRESHOLD_DEFAULTS.minYield),
    maxPB: String(VALUE_THRESHOLD_DEFAULTS.maxPB),
  });
  const [appliedThresholds, setAppliedThresholds] =
    useState<ValueThresholds>(VALUE_THRESHOLD_DEFAULTS);
  const [thresholdError, setThresholdError] = useState("");
  // Debounce edits, then re-query the server with the new
  // thresholds (the qualifying total and top-10 must be recomputed
  // over the whole universe, not filtered from the current list).
  // Invalid input keeps the last valid thresholds and says why.
  useEffect(() => {
    const timer = setTimeout(() => {
      const parsed: ValueThresholds = {
        maxPE: Number.parseFloat(thresholdInputs.maxPE),
        minYield: Number.parseFloat(thresholdInputs.minYield),
        maxPB: Number.parseFloat(thresholdInputs.maxPB),
      };
      const valid =
        Number.isFinite(parsed.maxPE) &&
        parsed.maxPE > 0 &&
        parsed.maxPE <= 100 &&
        Number.isFinite(parsed.minYield) &&
        parsed.minYield >= 0 &&
        parsed.minYield <= 100 &&
        Number.isFinite(parsed.maxPB) &&
        parsed.maxPB > 0 &&
        parsed.maxPB <= 20;
      if (!valid) {
        setThresholdError(
          "門檻需為有效數字：本益比上限大於 0 且不超過 100、殖利率下限 0–100%、股價淨值比上限大於 0 且不超過 20；目前清單維持上一個有效門檻。",
        );
        return;
      }
      setThresholdError("");
      setAppliedThresholds((prev) =>
        prev.maxPE === parsed.maxPE &&
        prev.minYield === parsed.minYield &&
        prev.maxPB === parsed.maxPB
          ? prev
          : parsed,
      );
    }, 400);
    return () => clearTimeout(timer);
  }, [thresholdInputs]);
  const query = useQuery({
    queryKey: qk.stockScreens(
      appliedThresholds.maxPE,
      appliedThresholds.minYield,
      appliedThresholds.maxPB,
    ),
    queryFn: () => api.getStockScreens(appliedThresholds),
    staleTime: STALE.intraday,
    placeholderData: (prev) => prev,
  });
  const [notice, setNotice] = useState<{
    screen: ScreenKey;
    code: string;
    name: string;
    message: string;
  } | null>(null);
  const data = query.data;
  return (
    <>
      <section className="card" aria-label="選股篩選流程">
        <h2>選股篩選流程</h2>
        <p className="sub" style={{ marginBottom: 0 }}>
          四種篩選（價值／成長／品質／主題掃描）用市場頁事實榜與台股板塊同一批數據，各自寫明入選門檻與排除條件，篩出候選名單與關鍵數字（標來源與資料日期）。候選名單只產名單，不寫買賣建議、不寫買點、不寫目標價、不預測股價；點一檔候選可加入觀察名單，加入後請去論點卡建立論點。
        </p>
        {query.isPending ? (
          <p style={{ fontSize: 14, marginTop: 10 }}>
            選股篩選計算中…（讀本站資料庫的事實榜與板塊數據）
          </p>
        ) : !data?.ok ? (
          <p style={{ fontSize: 14, marginTop: 10 }}>
            {data?.message ?? "選股篩選暫時無法取得，請稍後重新整理。"}
            <button
              type="button"
              className="refresh-btn"
              style={{ marginLeft: 8 }}
              onClick={() => void query.refetch()}
            >
              重新載入
            </button>
          </p>
        ) : data.syncNotes.length > 0 ? (
          <p className="sub" style={{ marginTop: 8, marginBottom: 0 }}>
            {data.syncNotes.join("；")}
          </p>
        ) : null}
      </section>
      {data?.ok &&
        data.sections.map((section) => (
          <ScreenCard
            key={section.key}
            section={section}
            notice={notice?.screen === section.key ? notice : null}
            onAdded={(screen, code, name, message) =>
              setNotice({ screen, code, name, message })
            }
            valueThresholds={
              section.key === "value" ? data.valueThresholds : undefined
            }
            valueControls={
              section.key === "value" ? (
                <ValueThresholdControls
                  inputs={thresholdInputs}
                  error={thresholdError}
                  updating={query.isFetching && !query.isPending}
                  onChange={(key, value) =>
                    setThresholdInputs((prev) => ({ ...prev, [key]: value }))
                  }
                  onReset={() =>
                    setThresholdInputs({
                      maxPE: String(VALUE_THRESHOLD_DEFAULTS.maxPE),
                      minYield: String(VALUE_THRESHOLD_DEFAULTS.minYield),
                      maxPB: String(VALUE_THRESHOLD_DEFAULTS.maxPB),
                    })
                  }
                />
              ) : undefined
            }
          />
        ))}
    </>
  );
}

/** 篩選加入的觀察股 on the 觀察名單 page (only rendered once the
 *  user has added at least one screen candidate). */
export function WatchlistAdditionsSection() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: qk.watchlistAdditions(),
    queryFn: () => api.getWatchlistAdditions({}),
    staleTime: STALE.realtime,
  });
  const [thesisCode, setThesisCode] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const removeMut = useMutation({
    mutationFn: async (code: string) =>
      await api.removeWatchlistAddition({ code }),
    onError: (err) =>
      setMessage(err instanceof Error ? err.message : "移出失敗，請再試一次。"),
    onSuccess: (res) => {
      setMessage(res.message);
      void queryClient.invalidateQueries({ queryKey: qk.watchlistAdditions() });
      void queryClient.invalidateQueries({ queryKey: qk.stockScreens() });
    },
  });
  const additions = query.data?.additions ?? [];
  if (additions.length === 0) return null;
  return (
    <section className="card wl-section" aria-label="篩選加入的觀察股">
      <h2>
        篩選加入的觀察股{" "}
        <span className="mode-badge real">{additions.length} 檔</span>
      </h2>
      <p className="sub">
        從市場頁選股篩選（價值／成長／品質／主題掃描）加入的候選，列在這裡追蹤並建立論點；不進模擬交易、口訣自選池與燈號計算，原觀察名單不變。
      </p>
      {additions.map((a) => (
        <div
          key={a.code}
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "baseline",
            gap: "2px 10px",
            padding: "8px 0",
            borderTop: "1px solid var(--border)",
          }}
        >
          <span>
            <span className="stk-name">{a.name}</span>{" "}
            <span className="stk-code">
              {a.code}・{a.market === "otc" ? "上櫃" : "上市"}
            </span>
          </span>
          <span style={{ fontSize: 13, color: "var(--dim)" }}>
            來源：{SCREEN_LABEL[a.sourceScreen] ?? "選股篩選"}・加入日期{" "}
            {a.addedDate}
          </span>
          <span style={{ flex: 1 }} />
          <button
            type="button"
            className="refresh-btn"
            aria-expanded={thesisCode === a.code}
            aria-label={`${thesisCode === a.code ? "收合" : "開啟"} ${a.code} ${a.name} 論點卡`}
            onClick={() =>
              setThesisCode((v) => (v === a.code ? null : a.code))
            }
          >
            {thesisCode === a.code ? "收合論點卡" : "論點卡"}
          </button>
          <button
            type="button"
            className="refresh-btn"
            aria-label={`將 ${a.code} ${a.name} 移出篩選加入的觀察股`}
            disabled={removeMut.isPending}
            onClick={() => removeMut.mutate(a.code)}
          >
            移出
          </button>
          {thesisCode === a.code && (
            <div style={{ flexBasis: "100%", marginTop: 8 }}>
              <Suspense
                fallback={<p style={{ fontSize: 14 }}>論點卡載入中…</p>}
              >
                <ThesisCard symbol={a.code} />
              </Suspense>
            </div>
          )}
        </div>
      ))}
      {message && (
        <p role="status" style={{ fontSize: 13.5, marginTop: 8 }}>
          {message}
        </p>
      )}
    </section>
  );
}
