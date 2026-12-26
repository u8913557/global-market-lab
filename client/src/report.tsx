import { ACCOUNT_1_SHORT, ACCOUNT_2_SHORT } from "./account-labels";
import { useRef, useState, type ReactNode } from "react";
import {
keepPreviousData,
useMutation,
useQuery,
useQueryClient,
} from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
GroupBar,
PageLink,
ScrollHint,
PredictionSnapshot,
chgCls,
dirLabel,
fmtInt,
fmtMd,
fmtPct,
fmtPrice,
fmtSigned,
type IntlRow,
} from "./shared";
import { STALE, qk } from "./query-keys";

type ReportsData = ApiResponse<typeof api, "getDailyReports">;
type Report = NonNullable<ReportsData["selected"]>;

function monthText(month: string): string {
  return month.length === 6 ? `${month.slice(0, 4)}/${month.slice(4)}` : month;
}

function fmtTaipeiTime(iso: string): string {
  return new Date(iso).toLocaleString("zh-TW", {
    timeZone: "Asia/Taipei",
    hour12: false,
  });
}

const WEEKDAY = ["日", "一", "二", "三", "四", "五", "六"] as const;

function weekdayText(date: string): string {
  const d = new Date(`${date}T00:00:00`);
  const w = WEEKDAY[d.getDay()];
  return w ? `週${w}` : "";
}

/** Topic labels for the AI market summary, matched in the order the
 *  generation prompt asks the AI to cover them. Stored summaries are
 *  often one dense paragraph covering all seven topics, so the body
 *  is re-split into sentences at render time and consecutive
 *  sentences on the same topic are grouped under that topic's
 *  heading; a sentence naming no topic continues the previous one. */
// Order matters: a sentence is filed under the first topic it
// names, so specific framings （開盤前觀察、昨日驗收） outrank the
// markets/methods they mention, and bare 情緒 does not pull the
// futures paragraph into 持股新聞情緒.
const SUMMARY_TOPICS: { label: string; pattern: RegExp }[] = [
  { label: "開盤前觀察", pattern: /觀察重點|開盤前|今日重點/ },
  { label: "昨日驗收", pattern: /昨日|驗收|命中/ },
  { label: "持股新聞情緒", pattern: /持股新聞|新聞情緒|重大訊息|公告/ },
  { label: "板塊輪動", pattern: /板塊|類股|族群|輪動/ },
  { label: "各方法預測", pattern: /五種|八種|方法[一二三四五六七八]|預測|共識|分歧/ },
  { label: "國際市場", pattern: /美股|那斯達克|標普|道瓊|費半|日經|KOSPI|日韓|隔夜/ },
  { label: "盤勢與期貨", pattern: /收盤|夜盤|台指期|台積電期貨|加權指數|成交值|期貨/ },
];

type SummaryBlock = { label: string | null; text: string };

function splitSentences(text: string): string[] {
  return (text.match(/[^。！？；]+[。！？；]?/g) ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Split a stored summary into readable topic blocks: one block per
 *  topic (a fresh block, without repeating the heading, once a block
 *  passes ~200 characters), each rendered as its own paragraph. */
function summaryBlocks(summary: string): SummaryBlock[] {
  const blocks: SummaryBlock[] = [];
  let currentTopic: string | null = null;
  for (const rawPara of summary.split(/\n+/)) {
    for (const sentence of splitSentences(rawPara)) {
      const topic: string | null =
        SUMMARY_TOPICS.find((t) => t.pattern.test(sentence))?.label ??
        currentTopic;
      const last = blocks[blocks.length - 1];
      if (!last || topic !== currentTopic || last.text.length >= 200) {
        blocks.push({
          label: topic !== currentTopic ? topic : null,
          text: sentence,
        });
      } else {
        last.text += sentence;
      }
      currentTopic = topic;
    }
  }
  return blocks;
}

function scenarioSections(text: string): SummaryBlock[] {
  const headingPattern = /(^|[。！？；;]\s*|\r?\n[ \t]*)((?:盤前|開盤(?:檢查)?|盤間|盤中|尾盤|收盤)(?:[ \t]*[（(]\d{1,2}:\d{2}[）)])?)[：:][ \t]*/g;
  const headings = Array.from(text.matchAll(headingPattern), (match) => ({
    start: (match.index ?? 0) + (match[1]?.length ?? 0),
    bodyStart: (match.index ?? 0) + match[0].length,
    label: match[2] ?? null,
  }));
  const first = headings[0];
  if (!first) return [{ label: null, text }];

  const intro = text.slice(0, first.start).trim();
  const sections: SummaryBlock[] = intro ? [{ label: null, text: intro }] : [];
  for (const [index, heading] of headings.entries()) {
    const body = text.slice(heading.bodyStart, headings[index + 1]?.start).trim();
    sections.push({ label: heading.label, text: body });
  }
  return sections;
}

/** Mantra matched/verdict text restates the same sentences several
 *  times (e.g. the era-1 zero-position cash line three times, the
 *  verdict repeating its own figures). Drop exact duplicate
 *  sentences — and duplicate ；-clauses inside a sentence — keeping
 *  the first occurrence, across matched then verdict. Display only;
 *  the stored record is untouched. */
function dedupeMantra(
  matched: string,
  verdict: string,
): { sections: SummaryBlock[]; verdict: string } {
  const seen = new Set<string>();
  // Boilerplate fragments restated with slight wording drift each
  // section （零持股／無可賣部位／現金不變）: keep the first mention,
  // drop the fragment from later sentences.
  const boilerplate = [
    /era 1 零持股/,
    /無可賣部位/,
    /現金 NT\$1,000,000 不變/,
    /總值 NT\$1,000,000/,
  ];
  const seenBoiler = new Set<number>();
  const stripBoiler = (sentence: string): string => {
    const parts = sentence.split(/(?<=，)/);
    const kept = parts.filter((part) => {
      const idx = boilerplate.findIndex((re) => re.test(part));
      if (idx < 0) return true;
      if (seenBoiler.has(idx)) return false;
      seenBoiler.add(idx);
      return true;
    });
    return kept.join("").replace(/，([。；]?)$/, "$1");
  };
  const clean = (text: string): string => {
    const kept: string[] = [];
    for (const sentence of splitSentences(text)) {
      const clauses = sentence
        .split(/(?<=；)/)
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
      const fresh = clauses.filter((c) => {
        const key = c.replace(/[。！？；\s]/g, "");
        if (key.length < 6) return true;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (fresh.length > 0) {
        const stripped = stripBoiler(fresh.join(""));
        if (stripped.replace(/[。！？；\s]/g, "").length > 0) {
          kept.push(stripped);
        }
      }
    }
    return kept.join("");
  };
  const sections = scenarioSections(matched)
    .map((s) => ({ label: s.label, text: clean(s.text) }))
    .filter((s) => s.text.length > 0);
  return { sections, verdict: clean(verdict) };
}

/** Overall lock state of the report's predictions, from the
 *  per-method status labels: any 定案 wins, then 初估, then the
 *  fallback states. */
function overallLockStatus(report: Report): string {
  const statuses = report.predictions.map((p) => p.status);
  if (statuses.some((s) => s.startsWith("定案鎖定"))) return "定案鎖定";
  if (statuses.some((s) => s.includes("初估"))) return "初估鎖定（定案待 07:30）";
  if (statuses.some((s) => s.includes("最新鎖定"))) return "最新鎖定";
  if (statuses.some((s) => s.includes("試算"))) return "即時試算（尚未鎖定）";
  return "待更新";
}

/** Compact pointer to the newest daily report, shown on the 今日 and
 *  成績 pages: the report page is the one authoritative daily summary,
 *  so other pages carry only the latest date + headline + link. */
export function LatestReportLink({
  onGoReport,
}: {
  onGoReport: () => void;
}) {
  const query = useQuery({
    queryKey: qk.dailyReports("latest"),
    queryFn: () => api.getDailyReports({}),
  });
  const latest = query.data?.selected ?? null;
  return (
    <section className="card" aria-label="最新日報">
      <h3>AI 日報</h3>
      {latest ? (
        <>
          <p className="kv" style={{ margin: "2px 0 6px" }}>
            <b>{latest.date}</b>・{latest.headline || "市場日報"}
          </p>
          <PageLink label="看最新日報 →" onClick={onGoReport} />
        </>
      ) : (
        <p style={{ fontSize: 14 }}>
          尚無日報；日報於每個交易日早上 07:45
          自動產生，最新一份完成後會出現在這裡。
        </p>
      )}
    </section>
  );
}

/** Direction summary of one international-index group from the
 *  report's stored snapshot. Per-index numbers are listed under it
 *  (name + change + data date); the full live card stays on 今日. */
function intlGroupDir(rows: IntlRow[]): string {
  const up = rows.filter((r) => r.changePct > 0).length;
  const down = rows.filter((r) => r.changePct < 0).length;
  return down === 0 && up > 0
    ? "全面上漲"
    : up === 0 && down > 0
      ? "全面下跌"
      : up === 0 && down === 0
        ? "全面持平"
        : `漲跌互見（漲 ${up} 檔、跌 ${down} 檔）`;
}

/** Titled text sections from a stored report's `intlSummary`
 *  (older snapshots that saved a US / Asia text summary instead of
 *  per-index rows). Normalizes the stored shapes into title + text
 *  pairs; empty text drops out, so a missing or blank summary
 *  renders nothing. */
function intlSummaryBlocks(
  summary: Report["market"]["intlSummary"],
): { title: string; text: string }[] {
  if (!summary) return [];
  if (typeof summary === "string") {
    const text = summary.trim();
    return text ? [{ title: "國際市場", text }] : [];
  }
  if (Array.isArray(summary)) {
    return summary
      .map((s) => ({
        title:
          s.title?.trim() ||
          s.label?.trim() ||
          (s.group === "us"
            ? "美股"
            : s.group === "asia"
              ? "日韓指數"
              : "國際市場"),
        text: (s.summary ?? s.text ?? s.body ?? "").trim(),
      }))
      .filter((s) => s.text.length > 0);
  }
  return (
    [
      ["美股", summary.us],
      ["日韓指數", summary.asia],
    ] as const
  )
    .map(([title, text]) => ({ title, text: (text ?? "").trim() }))
    .filter((s) => s.text.length > 0);
}

/** Functional groups of the 日報 page (same button-switch pattern
 *  as 今日／持股／觀察名單／板塊／行事曆／成績）: one group's
 *  blocks show at a time, default 總結. The dateline, 重新產生
 *  button and 歷史日報 date switch stay resident around the
 *  sticky button bar; the footer never switches. Grouping only
 *  changes presentation — every block below keeps its content,
 *  and all of it comes from the one getDailyReports payload, so
 *  switching groups fetches nothing extra. */
const REPORT_GROUPS = [
  { key: "summary", label: "總結" },
  { key: "market", label: "市場國際" },
  { key: "predictions", label: "預測驗收" },
  { key: "sectors", label: "板塊新聞" },
  { key: "mantra", label: "口訣紀錄" },
] as const;

type ReportGroupKey = (typeof REPORT_GROUPS)[number]["key"];

/** 晨間筆記 (added 2026-12-13): a five-segment summary resident at
 *  the top of the 日報 page — 大盤 / 隔夜美股 / 持股異動 / 今日事件 /
 *  八法共識狀態. It is a summary of data the page and its sibling
 *  pages already hold, never a second report: 大盤 and 隔夜美股 read
 *  the selected report's stored market snapshot (the same numbers
 *  the 市場國際 group shows), 持股異動 reads getHoldingsTotals
 *  （總市值 + 未實現損益 only, no individual holdings — the
 *  morning-briefing rule), 今日事件 reads the 行事曆 events spanning
 *  the report date, and 八法共識狀態 reads the consensus timeline
 *  entry for the report date. Each segment names its source and
 *  data date, and tapping a segment switches to the corresponding
 *  report group. Facts only — no trading advice, buy points,
 *  target prices or price predictions; the consensus direction is
 *  the already-locked vote restated. */
const MORNING_KIND_LABEL: Record<string, string> = {
  exdiv: "除權息",
  conference: "法說會",
  intl: "國際事件",
  domestic: "國內市場",
  announce: "公告",
  company: "公司事件",
};

function MorningNote({
  title,
  source,
  groupLabel,
  onGo,
  children,
}: {
  title: string;
  source: string;
  groupLabel: string;
  onGo: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="morning-note"
      aria-label={`${title}，前往${groupLabel}組看完整內容`}
      onClick={onGo}
    >
      <span className="morning-note-head">
        <span className="morning-note-title">{title}</span>
        <span className="morning-note-go">{groupLabel}組 →</span>
      </span>
      <span className="morning-note-body">{children}</span>
      <span className="morning-note-src">{source}</span>
    </button>
  );
}

function MorningNotes({
  report,
  onGoGroup,
}: {
  report: Report;
  onGoGroup: (key: ReportGroupKey) => void;
}) {
  const holdingsQ = useQuery({
    queryKey: qk.holdingsTotals(),
    queryFn: () => api.getHoldingsTotals({}),
    staleTime: STALE.realtime,
  });
  const calendarQ = useQuery({
    queryKey: qk.calendar(),
    queryFn: () => api.getCalendar({}),
    staleTime: STALE.intraday,
  });
  const consensusQ = useQuery({
    queryKey: qk.consensusAnalysis(),
    queryFn: () => api.getConsensusAnalysis({}),
    staleTime: STALE.intraday,
  });

  const m = report.market;
  const usRows = (m.intl ?? []).filter((r) => r.group === "us");
  const usDates = [...new Set(usRows.map((r) => r.date))];

  const holdings = holdingsQ.data ?? null;

  const dayEvents = (calendarQ.data?.events ?? []).filter(
    (e) =>
      e.kind !== "personal" &&
      e.date <= report.date &&
      (e.endDate ?? e.date) >= report.date,
  );

  const consensusData = consensusQ.data ?? null;
  const consensusDay =
    consensusData?.timeline.find(
      (d) => d.date === report.date && d.kind === "final",
    ) ??
    consensusData?.timeline.find((d) => d.date === report.date) ??
    (consensusData?.latest?.date === report.date
      ? consensusData.latest
      : null);
  const consensusFallback =
    consensusDay == null ? (consensusData?.latest ?? null) : null;
  const consensusShown = consensusDay ?? consensusFallback;

  return (
    <section className="card morning-notes" aria-label="晨間筆記">
      <h2>晨間筆記</h2>
      <p className="sub">
        {report.date}（{weekdayText(report.date)}
        ）五段摘要，點一段前往對應分類看完整內容
      </p>
      <div className="morning-notes-grid">
        <MorningNote
          title="大盤"
          groupLabel="市場國際"
          source={`來源：日報市場總覽快照・資料日 ${m.asOfDate}`}
          onGo={() => onGoGroup("market")}
        >
          {m.taiexClose != null ? (
            <>
              加權指數收盤{" "}
              <b className="num">{fmtPrice(m.taiexClose)}</b>
              {m.taiexChangePoints != null && (
                <>
                  （
                  <span className={`num ${chgCls(m.taiexChangePct)}`}>
                    {fmtSigned(m.taiexChangePoints)} 點・
                    {fmtPct(m.taiexChangePct)}
                  </span>
                  ）
                </>
              )}
              {m.tradeValueYi != null &&
                `，成交值 ${fmtPrice(m.tradeValueYi)} 億元`}
              {m.txNight?.last != null && (
                <>
                  ；台指期夜盤 <b className="num">{fmtPrice(m.txNight.last)}</b>
                  （較日盤結算{" "}
                  <span className={`num ${chgCls(m.txNight.pct)}`}>
                    {fmtPct(m.txNight.pct)}
                  </span>
                  ）
                </>
              )}
              。
            </>
          ) : (
            "本份日報快照未取得加權指數收盤。"
          )}
        </MorningNote>

        <MorningNote
          title="隔夜美股"
          groupLabel="市場國際"
          source={
            usRows.length > 0
              ? `來源：日報國際指數快照・資料日 ${usDates.join("、")}`
              : "來源：日報國際指數快照"
          }
          onGo={() => onGoGroup("market")}
        >
          {usRows.length > 0 ? (
            <>
              美股{intlGroupDir(usRows)}：
              {usRows.map((r, i) => (
                <span key={r.name}>
                  {i > 0 && "、"}
                  {r.name}{" "}
                  <b className={`num ${chgCls(r.changePct)}`}>
                    {fmtPct(r.changePct)}
                  </b>
                </span>
              ))}
              。
            </>
          ) : (
            "本份日報未保存美股指數快照。"
          )}
        </MorningNote>

        <MorningNote
          title="持股異動"
          groupLabel="板塊新聞"
          source={
            holdings
              ? `來源：持股總覽口徑（${ACCOUNT_1_SHORT}＋${ACCOUNT_2_SHORT}合計與兩帳戶小計，不列個別持股）・報價日 ${holdings.quoteDate ?? "查不到"}`
              : `來源：持股總覽口徑（${ACCOUNT_1_SHORT}＋${ACCOUNT_2_SHORT}合計與兩帳戶小計，不列個別持股）`
          }
          onGo={() => onGoGroup("sectors")}
        >
          {holdingsQ.isPending ? (
            "持股合計載入中…"
          ) : holdingsQ.isError || !holdings ? (
            "持股合計載入失敗，數字以持股頁總覽為準。"
          ) : holdings.totalMarketValue != null &&
            holdings.unrealizedPnl != null ? (
            <>
              總市值{" "}
              <b className="num">
                NT$ {fmtInt(holdings.totalMarketValue)}
              </b>
              ，未實現損益{" "}
              <b className={`num ${chgCls(holdings.unrealizedPnl)}`}>
                NT$ {fmtSigned(holdings.unrealizedPnl)}
                {holdings.unrealizedPct != null &&
                  `（${fmtPct(holdings.unrealizedPct)}）`}
              </b>
              。
              <span className="morning-note-sub">
                {holdings.accounts
                  .map(
                    (a) =>
                      `${a.account}市值 ${
                        a.totalMarketValue != null
                          ? `NT$ ${fmtInt(a.totalMarketValue)}`
                          : "—"
                      }・未實現 ${
                        a.unrealizedPnl != null
                          ? `NT$ ${fmtSigned(a.unrealizedPnl)}`
                          : "—"
                      }`,
                  )
                  .join("；")}
                {holdings.quotedCount < holdings.holdingCount &&
                  `；只有 ${holdings.quotedCount}/${holdings.holdingCount} 檔取得報價`}
                。持股新聞情緒見板塊新聞組。
              </span>
            </>
          ) : (
            `只有 ${holdings.quotedCount}/${holdings.holdingCount} 檔取得報價，總市值與未實現損益不可得，不以成本代替${holdings.quotedMarketValue != null ? `（已報價部分市值 NT$ ${fmtInt(holdings.quotedMarketValue)}，僅供對照）` : ""}。`
          )}
        </MorningNote>

        <MorningNote
          title="今日事件"
          groupLabel="總結"
          source={`來源：行事曆頁市場事件・${report.date}（${weekdayText(report.date)}）`}
          onGo={() => onGoGroup("summary")}
        >
          {calendarQ.isPending ? (
            "行事曆載入中…"
          ) : calendarQ.isError ? (
            "行事曆載入失敗，事件以行事曆頁為準。"
          ) : dayEvents.length > 0 ? (
            <>
              共 {dayEvents.length} 件：
              {dayEvents.slice(0, 3).map((e, i) => (
                <span key={e.id}>
                  {i > 0 && "；"}
                  {e.title}
                  <span className="morning-note-sub">
                    （{MORNING_KIND_LABEL[e.kind] ?? e.kind}
                    {e.timeLabel ? `・${e.timeLabel}` : ""}）
                  </span>
                </span>
              ))}
              {dayEvents.length > 3 && `；其餘 ${dayEvents.length - 3} 件見行事曆頁`}
              。
            </>
          ) : (
            "行事曆查不到該日市場事件（過去事件僅保留 7 天，歷史日報的事件可能已清除）。"
          )}
        </MorningNote>

        <MorningNote
          title="八法共識狀態"
          groupLabel="預測驗收"
          source={
            consensusShown
              ? `來源：成績頁八法共識（方法1/3/4/5/7/8 鎖定投票）・目標日 ${consensusShown.date}・${consensusShown.kind === "final" ? "定案 07:30 版" : "初估 21:30 版"}`
              : "來源：成績頁八法共識（方法1/3/4/5/7/8 鎖定投票）"
          }
          onGo={() => onGoGroup("predictions")}
        >
          {consensusQ.isPending ? (
            "共識狀態載入中…"
          ) : consensusQ.isError || !consensusData ? (
            "共識狀態載入失敗，明細以成績頁八法共識區為準。"
          ) : consensusShown ? (
            <>
              {consensusFallback &&
                `日報日共識不在最近鎖定紀錄內，以下為最新鎖定（${consensusShown.date}）：`}
              {consensusShown.tied || !consensusShown.consensusDirection ? (
                <>
                  票數並列、沒有共識方向（最高{" "}
                  {consensusShown.consensusCount}／
                  {consensusShown.voterCount} 票）。
                </>
              ) : (
                <>
                  共識
                  <b>
                    {dirLabel(consensusShown.consensusDirection, "short")}
                  </b>
                  ，{consensusShown.consensusCount}／
                  {consensusShown.voterCount} 票（共識度{" "}
                  {consensusShown.consensusPct.toFixed(1)}%）。
                </>
              )}
              <span className="morning-note-sub">
                {consensusShown.votes
                  .map(
                    (v) =>
                      `${v.label.split("・")[0] ?? v.label} ${
                        v.direction
                          ? dirLabel(v.direction, "short")
                          : "—"
                      }`,
                  )
                  .join("、")}
                。各法預測與昨日驗收見預測驗收組。
              </span>
            </>
          ) : (
            "目前查不到鎖定紀錄，共識狀態待累積。"
          )}
        </MorningNote>
      </div>
    </section>
  );
}

type SectorRow = NonNullable<Report["sectors"]>["strong"][number];

function SectorGroup({
  title,
  rows,
  count,
  leaderWord,
}: {
  title: string;
  rows: SectorRow[];
  count: number;
  leaderWord: string;
}) {
  return (
    <>
      <h4 className="sim-h">
        {title}
        {count > rows.length ? `（前 ${rows.length} 名・共 ${count} 個）` : ""}
      </h4>
      {rows.length === 0 ? (
        <p style={{ fontSize: 14 }}>本日沒有{title.replace(/板塊$/, "")}板塊。</p>
      ) : (
        <div className="rot-chips">
          {rows.map((s) => (
            <span key={s.name} className="rot-chip">
              {s.name} <b className={chgCls(s.chg1d)}>{fmtPct(s.chg1d)}</b>
              {s.leaderName
                ? `・${leaderWord} ${s.leaderName}${s.leaderPct != null ? ` ${fmtPct(s.leaderPct)}` : ""}`
                : ""}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

function ReportBody({
  report,
  failures,
  group,
  onGoToday,
}: {
  report: Report;
  failures: ReportsData["failures"];
  group: ReportGroupKey;
  onGoToday?: () => void;
}) {
  const m = report.market;
  const ai = report.aiStatus;
  const [summaryOpen, setSummaryOpen] = useState(false);
  const blocks = report.summary ? summaryBlocks(report.summary) : [];
  // The summary restates every section below, so by default only its
  // conclusion shows （開盤前觀察， else the last block); the full
  // text stays one tap away.
  const conclusionIdx = (() => {
    const i = blocks.findIndex((b) => b.label === "開盤前觀察");
    return i >= 0 ? i : blocks.length - 1;
  })();
  const conclusion = blocks[conclusionIdx] ?? null;
  const mantra = report.mantra
    ? dedupeMantra(report.mantra.matched, report.mantra.verdict)
    : null;
  const sectors = report.sectors;
  const hasAllSectorLists =
    sectors != null && sectors.turningUp != null && sectors.weak != null;
  // Older snapshots may carry only the intl text summary (no
  // per-index rows); it stands in for the rows below.
  const intlSummary = intlSummaryBlocks(m.intlSummary);
  // Scored-announcement count: the positive/neutral/negative tally,
  // falling back to per-item sentiment when an older payload's
  // tally is all zero. Never items.length — that includes the
  // unscored announcements and inflates the count.
  const scoredByCounts =
    report.news.positive + report.news.neutral + report.news.negative;
  const scoredNewsCount =
    scoredByCounts > 0
      ? scoredByCounts
      : report.news.items.filter((i) => i.sentiment != null).length;

  return (
    <>
      {/* ======= 總結 group: headline + AI summary (conclusion
          first, full text collapsed — it restates the sections in
          the other groups) ======= */}
      {group === "summary" && (
      <section
        className="card report-summary-card report-anchor"
        id="report-summary"
        aria-label="AI 市場總結"
      >
        <h2>{report.headline || `${report.date} 市場日報`}</h2>
        <div className="report-meta" aria-label="日報狀態">
          <div className="report-meta-row">
            <span className="report-meta-lab">產生時間</span>
            <span>{fmtTaipeiTime(report.generatedAt)}（台北時間）</span>
          </div>
          <div className="report-meta-row">
            <span className="report-meta-lab">AI 狀態</span>
            {ai.ok ? (
              <span className="tag ok">AI 已回應</span>
            ) : ai.preserved ? (
              <span className="tag mid">本次 AI 未回應・保留上次成功總結</span>
            ) : (
              <span className="tag bad">AI 未回應</span>
            )}
            {ai.summaryAt && (
              <span className="report-meta-note">
                總結產生於 {fmtTaipeiTime(ai.summaryAt)}
              </span>
            )}
          </div>
          <div className="report-meta-row">
            <span className="report-meta-lab">預測鎖定</span>
            <span className="tag">{overallLockStatus(report)}</span>
            <span className="report-meta-note">
              本日報收錄 {report.predictions.length} 種方法
            </span>
          </div>
        </div>
        {ai.preserved && (
          <p className="note-box">
            本次（{fmtTaipeiTime(report.generatedAt)}
            ）重新產生時 AI 未回應
            {ai.lastFailureError ? `：${ai.lastFailureError}` : ""}
            。下方標題、市場總結與新聞情緒評分保留上一次成功產生的版本（
            {ai.summaryAt ? fmtTaipeiTime(ai.summaryAt) : "時間不詳"}
            ），其餘數據各節已更新至本次產生時間。
          </p>
        )}
        {!ai.ok && !ai.preserved && ai.lastFailureError && (
          <p className="note-box">
            最近一次 AI 推論失敗：
            {ai.lastFailureAt ? `${fmtTaipeiTime(ai.lastFailureAt)}・` : ""}
            {ai.lastFailureError}
          </p>
        )}
        {blocks.length > 0 ? (
          <div className="report-summary-body">
            {!summaryOpen && conclusion && (
              <div className="summary-block">
                <div className="summary-topic">
                  結論{conclusion.label ? `・${conclusion.label}` : ""}
                </div>
                <p>{conclusion.text}</p>
              </div>
            )}
            {summaryOpen &&
              blocks.map((b, i) => (
                <div key={i} className="summary-block">
                  {b.label && <div className="summary-topic">{b.label}</div>}
                  <p>{b.text}</p>
                </div>
              ))}
            {blocks.length > 1 && (
              <button
                type="button"
                className="report-toggle"
                aria-expanded={summaryOpen}
                onClick={() => setSummaryOpen((o) => !o)}
              >
                {summaryOpen
                  ? "收合 AI 總結 ▴"
                  : `展開完整 AI 總結（共 ${blocks.length} 段）▾`}
              </button>
            )}
          </div>
        ) : (
          <div className="report-summary-body">
            <div className="summary-block">
              <p>
                本次產生時 AI 總結未取得（AI 服務暫時無回應），其他分類的數據照常呈現；可按上方「重新產生今日日報」再試一次。
              </p>
            </div>
          </div>
        )}
      </section>
      )}

      {/* ======= 市場國際 group: market overview (futures only —
          the TAIEX close / change / trade value tiles duplicated
          the 今日 page's live numbers, so they were removed; the
          stored snapshot keeps them server-side, the AI prompt
          still reads them) + international indices below ======= */}
      {group === "market" && (
      <>
      <section className="card report-anchor" id="report-market" aria-label="市場總覽">
        <h3>市場總覽</h3>
        <p className="sub">
          台指期夜盤為日報產生當下的共用市場快照（與作戰室／方法1／開盤前預估同一份；Yahoo 台灣站優先、期交所備援，來源與報價時間標於格內），台積電期貨為期交所最新一期每日行情；加權指數收盤、漲跌與成交值以今日頁為準{m.snapshotAt ? `・快照時間 ${m.snapshotAt.slice(0, 16).replace("T", " ")} UTC` : ""}
        </p>
        <div className="tiles" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
          <div className="tile">
            <div className="lab">台指期夜盤（TX）</div>
            <div className="val num">
              {m.txNight?.last != null ? fmtPrice(m.txNight.last) : "—"}
            </div>
            <div className="note">
              {m.txNight ? (
                <>
                  {monthText(m.txNight.month)} 近月・較日盤結算{" "}
                  <span className={`num ${chgCls(m.txNight.pct)}`}>
                    {fmtPct(m.txNight.pct)}
                  </span>
                  {m.txNight.settle != null
                    ? `（對照結算價 ${fmtPrice(m.txNight.settle)}）`
                    : ""}
                  {m.txNight.label ? `・${m.txNight.label}` : ""}
                  {m.txNight.source ? `・${m.txNight.source}` : ""}
                  {m.txNight.quoteTime
                    ? `・報價時間 ${m.txNight.quoteTime}（台北）`
                    : ""}
                  {m.txNight.stale ? "・過期（上一完成節，不計入判讀）" : ""}
                  {m.txNight.note ? `・${m.txNight.note}` : ""}
                  {m.txNight.last == null && !m.txNight.note
                    ? "・夜盤資料未取得（此份日報產生當下即時來源與期交所盤後列皆無最新一節）"
                    : ""}
                </>
              ) : (
                "夜盤資料未取得"
              )}
            </div>
          </div>
          <div className="tile">
            <div className="lab">台積電期貨・日盤</div>
            <div className="val num">
              {m.tsmcFut?.dayLast != null ? fmtPrice(m.tsmcFut.dayLast) : "—"}
            </div>
            <div className="note">
              {m.tsmcFut
                ? `CDF ${monthText(m.tsmcFut.month)} 近月・結算 ${m.tsmcFut.daySettle != null ? fmtPrice(m.tsmcFut.daySettle) : "—"}`
                : "期交所資料未取得"}
            </div>
          </div>
          <div className="tile">
            <div className="lab">台積電期貨・夜盤</div>
            <div className="val num">
              {m.tsmcFut?.nightLast != null ? fmtPrice(m.tsmcFut.nightLast) : "—"}
            </div>
            <div className="note">
              {m.tsmcFut ? (
                <>
                  較日盤結算{" "}
                  <span className={`num ${chgCls(m.tsmcFut.nightPct)}`}>
                    {fmtPct(m.tsmcFut.nightPct)}
                  </span>
                  {m.tsmcFut.nightLabel ? `・${m.tsmcFut.nightLabel}` : ""}
                  {m.tsmcFut.nightStale ? "・過期（上一完成節）" : ""}
                  {m.tsmcFut.nightNote ? `・${m.tsmcFut.nightNote}` : ""}
                </>
              ) : (
                "期交所資料未取得"
              )}
            </div>
          </div>
        </div>
        {onGoToday && (
          <p style={{ marginTop: 8 }}>
            <PageLink label="看加權指數收盤與成交值 → 今日頁" onClick={onGoToday} />
          </p>
        )}
      </section>

      {/* ======= International indices — direction + per-index
          numbers with their data dates from the stored snapshot.
          Group titles name the data date instead of assuming
          隔夜／早盤， which mislabelled older sessions. Older
          snapshots with only the intlSummary text (no per-index
          rows) show those titled sections instead of dropping
          the whole block. ======= */}
      {((m.intl && m.intl.length > 0) || intlSummary.length > 0) && (
        <section className="card report-anchor" id="report-intl" aria-label="國際指數摘要">
          <h3>國際指數</h3>
          {(!m.intl || m.intl.length === 0) &&
            intlSummary.map((s, i) => (
              <div key={`${s.title}-${i}`} style={{ margin: "2px 0 10px" }}>
                <p className="kv" style={{ margin: "2px 0" }}>
                  <b>{s.title}</b>
                </p>
                <p style={{ fontSize: 14, margin: "2px 0" }}>{s.text}</p>
              </div>
            ))}
          {(
            [
              ["us", "美股"],
              ["asia", "日韓指數"],
            ] as const
          ).map(([key, title]) => {
            const rows = (m.intl ?? []).filter((r) => r.group === key);
            if (rows.length === 0) return null;
            const dates = [...new Set(rows.map((r) => r.date))];
            return (
              <div key={key} style={{ margin: "2px 0 10px" }}>
                <p className="kv" style={{ margin: "2px 0" }}>
                  <b>{title}</b>
                  <span style={{ color: "var(--dim)" }}>
                    {" "}
                    資料日 {dates.join("、")}・{intlGroupDir(rows)}
                  </span>
                </p>
                <div className="rot-chips">
                  {rows.map((r) => (
                    <span key={r.name} className="rot-chip">
                      {r.name}{" "}
                      <b className={chgCls(r.changePct)}>
                        {fmtPct(r.changePct)}
                      </b>
                      {dates.length > 1 ? `・${fmtMd(r.date)}` : ""}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
          {onGoToday && (
            <p style={{ marginTop: 6 }}>
              <PageLink label="即時數字見今日頁 →" onClick={onGoToday} />
            </p>
          )}
        </section>
      )}

      </>
      )}

      {/* ======= 預測驗收 group: methods + yesterday verification
          — the shared read-only prediction snapshot component
          (今日預測 with each method's basis, then 昨日驗收） ======= */}
      {group === "predictions" && (
      <PredictionSnapshot
        targetDate={report.date}
        predictions={report.predictions.map((p) => ({
          label: p.label,
          direction: p.direction,
          probability: p.probability,
          status: p.status,
          basis: p.basis,
        }))}
        yesterday={report.yesterday.map((v) => ({
          label: v.label,
          direction: v.direction,
          probability: v.probability,
          actualChangePct: v.actualChangePct,
          outcome: v.outcome,
        }))}
        yesterdayDate={report.yesterday[0]?.targetDate}
      />
      )}

      {/* ======= 板塊新聞 group: sector highlights (all four
          categories when the stored payload has them; older
          payloads only saved 強勢／轉弱 lists, so say so instead
          of implying the 轉強／弱勢 counts have lists below) +
          news sentiment below ======= */}
      {group === "sectors" && (
      <>
      <section className="card report-anchor" id="report-sectors" aria-label="板塊輪動亮點">
        <h3>板塊輪動亮點</h3>
        {sectors ? (
          <>
            <p className="sub">
              {sectors.tradeDate} 收盤・強勢 {sectors.counts.strong}、轉強{" "}
              {sectors.counts.turningUp}、轉弱 {sectors.counts.turningDown}、弱勢{" "}
              {sectors.counts.weak}（分類規則同市場頁台股板塊）
              {!hasAllSectorLists &&
                "；此份日報只保存強勢與轉弱名單，轉強與弱勢僅有計數"}
            </p>
            <SectorGroup
              title="強勢板塊"
              rows={sectors.strong}
              count={sectors.counts.strong}
              leaderWord="領漲"
            />
            {hasAllSectorLists && sectors.turningUp && (
              <SectorGroup
                title="轉強板塊"
                rows={sectors.turningUp}
                count={sectors.counts.turningUp}
                leaderWord="領漲"
              />
            )}
            <SectorGroup
              title="轉弱板塊"
              rows={sectors.turningDown}
              count={sectors.counts.turningDown}
              leaderWord="抗跌"
            />
            {hasAllSectorLists && sectors.weak && (
              <SectorGroup
                title="弱勢板塊"
                rows={sectors.weak}
                count={sectors.counts.weak}
                leaderWord="抗跌"
              />
            )}
          </>
        ) : (
          <p style={{ fontSize: 14 }}>產生日報時板塊輪動資料未取得。</p>
        )}
      </section>

      {/* ======= News sentiment ======= */}
      <section className="card report-anchor" id="report-news" aria-label="持股新聞情緒">
        <h3>持股新聞情緒分析</h3>
        <p className="sub">
          公開資訊觀測站重大訊息・持股相關公告，由 AI
          於產生日報時逐條評分（−100 最負面至 +100 最正面）
        </p>
        <div className="stat-grid">
          <div className="stat">
            <div className="v num">{report.news.positive}</div>
            <div className="l">正面</div>
          </div>
          <div className="stat">
            <div className="v num">{report.news.neutral}</div>
            <div className="l">中性</div>
          </div>
          <div className="stat">
            <div className="v num">{report.news.negative}</div>
            <div className="l">負面</div>
          </div>
          <div className="stat">
            <div className="v num">
              {report.news.avgScore != null
                ? `${report.news.avgScore > 0 ? "+" : report.news.avgScore < 0 ? "−" : ""}${Math.abs(report.news.avgScore)}`
                : "—"}
            </div>
            <div className="l">
              平均情緒分數
              {report.news.avgScore === 0 &&
              report.news.positive === 0 &&
              report.news.negative === 0 &&
              report.news.neutral > 0
                ? "（僅中性公告）"
                : report.news.avgScore == null
                  ? "（無已評分公告）"
                  : ""}
            </div>
          </div>
        </div>
        {scoredNewsCount === 0 &&
        report.news.unscored === 0 &&
        report.news.items.length === 0 ? (
          <p style={{ fontSize: 14 }}>
            最近一期重大訊息清單中，尚無持股相關公告。
          </p>
        ) : (
          <p style={{ fontSize: 14, margin: "4px 0 0" }}>
            本期共 {scoredNewsCount}{" "}
            條持股公告已評分；逐條公告不在日報重複列出，完整清單以今日頁為準。
          </p>
        )}
        {report.news.unscored > 0 && (
          <p className="sub" style={{ marginTop: 6 }}>
            另有 {report.news.unscored} 條未評分（產生時 AI 未回應），不計入平均分數。
          </p>
        )}
        {onGoToday && (
          <p style={{ marginTop: 4 }}>
            <PageLink label="看完整公告清單 → 今日頁" onClick={onGoToday} />
          </p>
        )}
      </section>

      </>
      )}

      {/* ======= 口訣紀錄 group: mantra summary (duplicate
          sentences shown once) + AI inference failure log
          below ======= */}
      {group === "mantra" && (
      <>
      <section className="card report-anchor" id="report-mantra" aria-label="口訣觀察摘要">
        <h3>口訣觀察摘要</h3>
        {report.mantra && mantra ? (
          <>
            <p className="sub">
              最新每日紀錄・{report.mantra.date} 收盤{" "}
              {report.mantra.close != null ? fmtPrice(report.mantra.close) : "—"}（
              {fmtPct(report.mantra.changePct)}）
            </p>
            {mantra.sections.length > 0 && (
              <div className="report-scenario">
                <h4>情境判斷</h4>
                <div className="report-scenario-blocks">
                  {mantra.sections.map(({ label, text }, index) => (
                    <div className={label ? "report-scenario-row" : "report-scenario-intro"} key={index}>
                      {label && <h5>{label}</h5>}
                      {text && <p>{text}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {mantra.verdict && (
              <div className="report-scenario-verdict">
                <h4>收盤驗收</h4>
                <p>{mantra.verdict}</p>
              </div>
            )}
          </>
        ) : (
          <p style={{ fontSize: 14 }}>尚無每日紀錄。</p>
        )}
      </section>

      {/* ======= AI inference failure log ======= */}
      {failures.length > 0 && (
        <section className="card report-anchor" id="report-failures" aria-label="AI 推論失敗紀錄">
          <h3>AI 推論失敗紀錄</h3>
          <p className="sub">
            本日報日期每次 AI 推論失敗的時間與錯誤原因（最新在前）；失敗不會覆寫已成功的總結
          </p>
          <ul className="plain">
            {failures.map((f, i) => (
              <li key={`${f.at}-${i}`} style={{ fontSize: 13.5 }}>
                <span className="ev-date">{fmtTaipeiTime(f.at)}</span>
                {f.error}
              </li>
            ))}
          </ul>
        </section>
      )}
      </>
      )}
    </>
  );
}

export function ReportPage({
  onGoToday,
}: {
  onGoToday?: () => void;
} = {}) {
  const queryClient = useQueryClient();
  const [selectedDate, setSelectedDate] = useState<string | undefined>(
    undefined,
  );
  // Selected functional group (see REPORT_GROUPS). Starts on 總結
  // every time the page opens and survives history-date switches,
  // so a historical report opens in the group being read.
  const [group, setGroup] = useState<ReportGroupKey>("summary");
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  // Scroll so the toolbar sticks at the top with the group content
  // under it. The page scrolls inside the SDK root container, not
  // the window, so work in the actual scrollable ancestor's
  // coordinates (same approach as the 行事曆 toolbar). The
  // toolbar's natural position is derived from the element above
  // it （晨間筆記 / the generate row), which never sticks, so the
  // math holds whether or not the toolbar is currently stuck.
  const scrollToToolbar = (onlyIfBelow: boolean, smooth: boolean) => {
    const bar = toolbarRef.current;
    if (!bar) return;
    const stickyTop = Number.parseFloat(getComputedStyle(bar).top) || 0;
    let scroller: HTMLElement | null = bar.parentElement;
    while (scroller) {
      const oy = getComputedStyle(scroller).overflowY;
      if (
        (oy === "auto" || oy === "scroll") &&
        scroller.scrollHeight > scroller.clientHeight
      )
        break;
      scroller = scroller.parentElement;
    }
    const prev = bar.previousElementSibling;
    if (scroller && prev) {
      const target =
        prev.getBoundingClientRect().bottom -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop -
        stickyTop;
      if (!onlyIfBelow || scroller.scrollTop > target + 4) {
        scroller.scrollTo({
          top: target,
          behavior: smooth ? "smooth" : "auto",
        });
      }
      return;
    }
    const target =
      bar.getBoundingClientRect().top + window.scrollY - stickyTop;
    if (!onlyIfBelow || window.scrollY > target) {
      window.scrollTo({ top: target, behavior: smooth ? "smooth" : "auto" });
    }
  };
  const alignToToolbar = () => {
    // If the toolbar is already stuck to the top (the reader
    // scrolled deep into the previous group / date), align the
    // new content's top under it instead of leaving the viewport
    // stranded mid-page; near the top, leave the scroll untouched.
    scrollToToolbar(true, false);
  };
  const selectGroup = (key: ReportGroupKey) => {
    setGroup(key);
    alignToToolbar();
  };
  // 晨間筆記 segment tap: switch to the corresponding group and
  // scroll its content under the sticky toolbar (the notes sit
  // above the toolbar, so alignToToolbar's only-if-below rule
  // would leave the reader looking at the notes).
  const goGroup = (key: ReportGroupKey) => {
    setGroup(key);
    requestAnimationFrame(() => scrollToToolbar(false, true));
  };
  const [genError, setGenError] = useState("");
  const query = useQuery({
    queryKey: qk.dailyReports(selectedDate ?? "latest"),
    queryFn: () => api.getDailyReports({ date: selectedDate }),
    // Keep the current report (and its group) on screen while a
    // history date loads instead of collapsing to the loading card.
    placeholderData: keepPreviousData,
  });
  const generate = useMutation({
    mutationFn: async () => await api.generateDailyReport({}),
    onSuccess: (res) => {
      setGenError("");
      if (res.ok && res.date) setSelectedDate(res.date);
      queryClient.invalidateQueries({ queryKey: qk.dailyReports() });
    },
    onError: (err) => {
      setGenError(
        err instanceof Error ? err.message : "日報產生失敗，請稍後再試。",
      );
    },
  });

  const data = query.data;
  const report = data?.selected ?? null;
  const list = data?.reports ?? [];

  return (
    <div className="wrap">
      <p className="dateline">
        <span>
          <b>
            {report
              ? `${report.date}（${weekdayText(report.date)}）日報`
              : "AI 日報"}
          </b>{" "}
          每天早上 07:30 定案鎖定後自動產生
        </span>
        <span>本報凍結於產生當下（約 07:45），之後的即時行情以今日頁為準</span>
      </p>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
          marginBottom: 12,
        }}
      >
        <button
          type="button"
          className="refresh-btn"
          disabled={generate.isPending}
          onClick={() => generate.mutate()}
          aria-label="重新產生今日日報"
        >
          {generate.isPending ? "產生中…（彙整數據與 AI 撰寫）" : "重新產生今日日報"}
        </button>
        {generate.data && !generate.data.ok && (
          <span style={{ fontSize: 13, color: "var(--up)" }}>
            {generate.data.message}
          </span>
        )}
        {genError && (
          <span style={{ fontSize: 13, color: "var(--up)" }}>{genError}</span>
        )}
        {generate.data?.ok && (
          <span style={{ fontSize: 13, color: "var(--dim)" }}>
            {generate.data.message}
          </span>
        )}
      </div>

      {report && <MorningNotes report={report} onGoGroup={goGroup} />}

      {list.length > 0 && (
        <div className="report-toolbar" ref={toolbarRef}>
          {/* Functional group switcher: sticky under the top bar so
              it stays reachable while scrolling; horizontally
              scrollable on phones. The 歷史日報 date switch stays
              resident right under it; the footer below never
              switches. */}
          <GroupBar
            groups={REPORT_GROUPS}
            value={group}
            onSelect={selectGroup}
            ariaLabel="日報頁分類"
            className="report-groupbar"
          />
          <ScrollHint label="歷史日報">
          <div className="datebar" role="group" aria-label="歷史日報">
            {list.map((r, i) => (
              <button
                key={r.date}
                type="button"
                className={`date-chip ${report?.date === r.date ? "on" : ""}`}
                aria-pressed={report?.date === r.date}
                onClick={() => {
                  setSelectedDate(r.date);
                  alignToToolbar();
                }}
                title={r.headline || r.date}
              >
                {fmtMd(r.date)}（{weekdayText(r.date)}）
                {i === 0 ? "・最新" : ""}
              </button>
            ))}
          </div>
          </ScrollHint>
        </div>
      )}

      {query.isPending ? (
        <section className="card" aria-label="日報載入中">
          <h2>AI 日報</h2>
          <p style={{ fontSize: 14 }}>日報載入中…</p>
        </section>
      ) : !report ? (
        <section className="card" aria-label="尚無日報">
          <h2>AI 日報</h2>
          <p style={{ fontSize: 14 }}>
            尚無日報。日報會在每個交易日早上 07:30 定案鎖定後（約
            07:45）自動產生；也可以按上方「重新產生今日日報」立即產生一份，內容即時彙整當下最新的行情、各方法預測鎖定、板塊輪動與持股新聞情緒。
          </p>
        </section>
      ) : (
        <ReportBody
          key={report.date}
          report={report}
          failures={data?.failures ?? []}
          group={group}
          onGoToday={onGoToday}
        />
      )}

      <footer className="pagefoot">
        AI 日報為個人研究紀錄：預測與情緒分數皆為模型推演，不構成投資建議。
        每份日報保存產生當時的數據與 AI 文字，歷史日報不隨後續行情變動。
      </footer>
    </div>
  );
}
