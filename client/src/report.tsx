import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
PageLink,
PredictionSnapshot,
chgCls,
fmtPct,
fmtPrice,
type IntlRow,
} from "./shared";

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

/** Topic labels for the AI market summary, matched in the order the
 *  generation prompt asks the AI to cover them. Stored summaries are
 *  often one dense paragraph covering all seven topics, so the body
 *  is re-split into sentences at render time and consecutive
 *  sentences on the same topic are grouped under that topic's
 *  heading; a sentence naming no topic continues the previous one. */
const SUMMARY_TOPICS: { label: string; pattern: RegExp }[] = [
  { label: "國際市場", pattern: /美股|那斯達克|標普|道瓊|費半|日經|KOSPI|日韓|隔夜/ },
  { label: "五種方法預測", pattern: /五種|方法[一二三四五]|預測|共識|分歧/ },
  { label: "昨日驗收", pattern: /昨日|驗收|命中/ },
  { label: "板塊輪動", pattern: /板塊|類股|族群|輪動/ },
  { label: "持股新聞情緒", pattern: /新聞|情緒|公告|重大訊息/ },
  { label: "開盤前觀察", pattern: /觀察重點|開盤前|留意|關注|今日重點/ },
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
    queryKey: ["daily-reports", "latest"],
    queryFn: () => api.getDailyReports({}),
  });
  const latest = query.data?.selected ?? null;
  return (
    <section className="card" aria-label="最新日報">
      <h3>AI 日報</h3>
      {latest ? (
        <>
          <p className="kv" style={{ margin: "2px 0" }}>
            <b>{latest.date}</b>・{latest.headline || "市場日報"}
          </p>
          <p className="sub" style={{ margin: "2px 0 6px" }}>
            市場總覽、五種方法預測、板塊亮點、新聞情緒與口訣摘要的每日彙整，以日報頁為準。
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

/** One-line direction summary of one international-index group from
 *  the report's stored snapshot. The full index card (levels,
 *  correlation, signal contribution) lives only on the 今日 page;
 *  the report keeps just the direction + data date so the same
 *  numbers are not printed twice. */
function intlGroupLine(rows: IntlRow[]): string {
  const dates = [...new Set(rows.map((r) => r.date))];
  const dateText = dates.length === 1 ? dates[0] : "日期不一";
  const up = rows.filter((r) => r.changePct > 0).length;
  const down = rows.filter((r) => r.changePct < 0).length;
  const dir =
    down === 0 && up > 0
      ? "全面上漲"
      : up === 0 && down > 0
        ? "全面下跌"
        : up === 0 && down === 0
          ? "全面持平"
          : `漲跌互見（漲 ${up} 檔、跌 ${down} 檔）`;
  return `${dateText}・${dir}`;
}

function ReportBody({
  report,
  failures,
  onGoToday,
}: {
  report: Report;
  failures: ReportsData["failures"];
  onGoToday?: () => void;
}) {
  const m = report.market;
  const ai = report.aiStatus;
  return (
    <>
      {/* ======= Headline + AI summary ======= */}
      <section className="card report-summary-card" aria-label="AI 市場總結">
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
        {report.summary ? (
          <div className="report-summary-body">
            {summaryBlocks(report.summary).map((b, i) => (
              <div key={i} className="summary-block">
                {b.label && <div className="summary-topic">{b.label}</div>}
                <p>{b.text}</p>
              </div>
            ))}
          </div>
        ) : (
          <div className="report-summary-body">
            <div className="summary-block">
              <p>
                本次產生時 AI 總結未取得（AI 服務暫時無回應），下方各節數據照常呈現；可按上方「重新產生今日日報」再試一次。
              </p>
            </div>
          </div>
        )}
      </section>

      {/* ======= Market overview — futures only. The TAIEX close /
          change / trade value tiles duplicated the 今日 page's live
          numbers, so they were removed; the stored snapshot keeps
          them server-side (the AI prompt still reads them). ======= */}
      <section className="card" aria-label="市場總覽">
        <h3>市場總覽</h3>
        <p className="sub">
          台指期夜盤與台積電期貨為期交所最新一期每日行情；加權指數收盤、漲跌與成交值以今日頁為準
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
                </>
              ) : (
                "期交所資料未取得"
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

      {/* ======= International indices — one-line summary only.
          The full card (all indices with levels, correlation and
          signal contribution) is identical to the 今日 page's live
          card, so the report keeps just each group's direction and
          data date from its stored snapshot, plus a pointer. ======= */}
      {m.intl && m.intl.length > 0 && (
        <section className="card" aria-label="國際指數摘要">
          <h3>國際指數</h3>
          {(
            [
              ["us", "美股隔夜"],
              ["asia", "日韓早盤"],
            ] as const
          ).map(([key, title]) => {
            const rows = (m.intl ?? []).filter((r) => r.group === key);
            if (rows.length === 0) return null;
            return (
              <p key={key} className="kv" style={{ margin: "2px 0" }}>
                <b>{title}</b>
                <span style={{ color: "var(--dim)" }}>
                  {" "}
                  {intlGroupLine(rows)}
                </span>
              </p>
            );
          })}
          {onGoToday && (
            <p style={{ marginTop: 6 }}>
              <PageLink label="即時數字見今日頁 →" onClick={onGoToday} />
            </p>
          )}
        </section>
      )}

      {/* ======= Five methods + yesterday verification — the shared
          read-only prediction snapshot component ======= */}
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

      {/* ======= Sector highlights ======= */}
      <section className="card" aria-label="板塊輪動亮點">
        <h3>板塊輪動亮點</h3>
        {report.sectors ? (
          <>
            <p className="sub">
              {report.sectors.tradeDate} 收盤・強勢 {report.sectors.counts.strong}、轉強{" "}
              {report.sectors.counts.turningUp}、轉弱 {report.sectors.counts.turningDown}、弱勢{" "}
              {report.sectors.counts.weak}（分類規則同板塊頁）
            </p>
            <h4 className="sim-h">強勢類股</h4>
            {report.sectors.strong.length === 0 ? (
              <p style={{ fontSize: 14 }}>本日沒有強勢類股。</p>
            ) : (
              <div className="rot-chips">
                {report.sectors.strong.map((s) => (
                  <span key={s.name} className="rot-chip">
                    {s.name}{" "}
                    <b className={chgCls(s.chg1d)}>{fmtPct(s.chg1d)}</b>
                    {s.leaderName ? `・領漲 ${s.leaderName}` : ""}
                  </span>
                ))}
              </div>
            )}
            <h4 className="sim-h">轉弱類股</h4>
            {report.sectors.turningDown.length === 0 ? (
              <p style={{ fontSize: 14 }}>本日沒有轉弱類股。</p>
            ) : (
              <div className="rot-chips">
                {report.sectors.turningDown.map((s) => (
                  <span key={s.name} className="rot-chip">
                    {s.name}{" "}
                    <b className={chgCls(s.chg1d)}>{fmtPct(s.chg1d)}</b>
                    {s.leaderName ? `・領漲 ${s.leaderName}` : ""}
                  </span>
                ))}
              </div>
            )}
          </>
        ) : (
          <p style={{ fontSize: 14 }}>產生日報時板塊輪動資料未取得。</p>
        )}
      </section>

      {/* ======= News sentiment ======= */}
      <section className="card" aria-label="持股新聞情緒">
        <h3>持股新聞情緒分析</h3>
        <p className="sub">
          公開資訊觀測站重大訊息・研究清單公告，由 AI 於產生日報時逐條評分（−100 最負面至 +100 最正面）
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
            <div className="l">平均情緒分數</div>
          </div>
        </div>
        {report.news.items.length === 0 ? (
          <p style={{ fontSize: 14 }}>
            最近一期重大訊息清單中，尚無 研究清單的公告。
          </p>
        ) : (
          <p style={{ fontSize: 14, margin: "4px 0 0" }}>
            本期共 {report.news.items.length}{" "}
            條持股公告已評分；逐條公告不在日報重複列出，完整清單以今日頁為準。
          </p>
        )}
        {report.news.unscored > 0 && (
          <p className="sub" style={{ marginTop: 6 }}>
            其中 {report.news.unscored} 條未評分（產生時 AI 未回應），不計入平均分數。
          </p>
        )}
        {onGoToday && (
          <p style={{ marginTop: 4 }}>
            <PageLink label="看完整公告清單 → 今日頁" onClick={onGoToday} />
          </p>
        )}
      </section>

      {/* ======= Mantra summary ======= */}
      <section className="card" aria-label="口訣觀察摘要">
        <h3>口訣觀察摘要</h3>
        {report.mantra ? (
          <>
            <p className="sub">
              最新每日紀錄・{report.mantra.date} 收盤{" "}
              {report.mantra.close != null ? fmtPrice(report.mantra.close) : "—"}（
              {fmtPct(report.mantra.changePct)}）
            </p>
            {report.mantra.matched && (
              <div className="report-scenario">
                <h4>情境判斷</h4>
                <div className="report-scenario-blocks">
                  {scenarioSections(report.mantra.matched).map(({ label, text }, index) => (
                    <div className={label ? "report-scenario-row" : "report-scenario-intro"} key={index}>
                      {label && <h5>{label}</h5>}
                      {text && <p>{text}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {report.mantra.verdict && (
              <div className="report-scenario-verdict">
                <h4>收盤驗收</h4>
                <p>{report.mantra.verdict}</p>
              </div>
            )}
          </>
        ) : (
          <p style={{ fontSize: 14 }}>尚無每日紀錄。</p>
        )}
      </section>

      {/* ======= AI inference failure log ======= */}
      {failures.length > 0 && (
        <section className="card" aria-label="AI 推論失敗紀錄">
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
  const [genError, setGenError] = useState("");
  const query = useQuery({
    queryKey: ["daily-reports", selectedDate ?? "latest"],
    queryFn: () => api.getDailyReports({ date: selectedDate }),
  });
  const generate = useMutation({
    mutationFn: async () => await api.generateDailyReport({}),
    onSuccess: (res) => {
      setGenError("");
      if (res.ok && res.date) setSelectedDate(res.date);
      queryClient.invalidateQueries({ queryKey: ["daily-reports"] });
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
          <b>{report ? `${report.date} 日報` : "AI 日報"}</b>
          每天早上 07:30 定案鎖定後自動產生
        </span>
        <span>
          本報凍結於產生當下（約 07:45），之後的即時行情以今日頁為準；內容含期貨、五種預測、板塊輪動、持股新聞情緒與口訣觀察
        </span>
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

      {list.length > 0 && (
        <div
          className="datebar"
          role="group"
          aria-label="歷史日報"
          style={{ marginBottom: 14 }}
        >
          {list.map((r) => (
            <button
              key={r.date}
              type="button"
              className={`date-chip ${report?.date === r.date ? "on" : ""}`}
              aria-pressed={report?.date === r.date}
              onClick={() => setSelectedDate(r.date)}
              title={r.headline || r.date}
            >
              {r.date.slice(5).replace("-", "/")}
            </button>
          ))}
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
            尚無日報。日報會在每個交易日早上 07:30 定案鎖定後（約 07:45）自動產生；
            也可以按上方「重新產生今日日報」立即產生一份，內容即時彙整當下最新的行情、
            五種預測鎖定、板塊輪動與持股新聞情緒。
          </p>
        </section>
      ) : (
        <ReportBody
          report={report}
          failures={data?.failures ?? []}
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
