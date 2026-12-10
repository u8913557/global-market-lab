// 行事曆 page module. Split out of pages.tsx; pages.tsx re-exports.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { US_WATCHLIST } from "./data";

type CalEvent = ApiResponse<typeof api, "getCalendar">["events"][number];

// US watchlist tickers: their events jump to the 觀察名單 page's US
// block (US tickers are not in the 專注 page's scope).
const US_CODES = new Set(US_WATCHLIST.map((w) => w.code));

const CAL_KINDS = [
  { key: "all", label: "全部" },
  { key: "exdiv", label: "除權息" },
  { key: "conference", label: "法說會" },
  { key: "intl", label: "國際事件" },
  { key: "domestic", label: "國內市場" },
  { key: "announce", label: "公告" },
  { key: "company", label: "公司事件" },
] as const;

const CAL_KIND_LABEL: Record<string, string> = {
  exdiv: "除權息",
  conference: "法說會",
  intl: "國際事件",
  domestic: "國內市場",
  announce: "公告",
  company: "公司事件",
};

function calWeekday(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  const names = ["日", "一", "二", "三", "四", "五", "六"];
  return names[d.getDay()] ?? "";
}

function calDateLabel(e: CalEvent): string {
  const base = `${e.date.slice(5).replace("-", "/")}（${calWeekday(e.date)}）`;
  return e.endDate && e.endDate !== e.date
    ? `${base} – ${e.endDate.slice(5).replace("-", "/")}（${calWeekday(e.endDate)}）`
    : base;
}

export function CalendarPage({
  onGoStock,
  onGoUsStock,
}: {
  onGoStock: (code: string) => void;
  onGoUsStock: (symbol: string) => void;
}) {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<string>("all");
  const query = useQuery({
    queryKey: ["calendar"],
    queryFn: () => api.getCalendar({}),
  });
  const refreshMut = useMutation({
    mutationFn: () => api.refreshCalendar({}),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["calendar"] }),
  });
  const refreshedOnce = useRef(false);
  useEffect(() => {
    if (refreshedOnce.current) return;
    if (query.data && query.data.autoCount === 0) {
      refreshedOnce.current = true;
      refreshMut.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.data]);

  const events = query.data?.events ?? [];
  const filtered =
    kind === "all" ? events : events.filter((e) => e.kind === kind);
  const groups = useMemo(() => {
    const map = new Map<string, CalEvent[]>();
    for (const e of filtered) {
      const list = map.get(e.date) ?? [];
      list.push(e);
      map.set(e.date, list);
    }
    return [...map.entries()];
  }, [filtered]);
  const dateCount = new Set(events.map((e) => e.date)).size;
  const todayIso = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }, []);

  return (
    <div className="wrap">
      <section className="card">
        <h2>行事曆</h2>
        <p className="sub">
          除權息、法說會、國際事件與國內市場行程・共 {events.length} 筆、跨{" "}
          {dateCount} 個日期（不限持股，全市場；含美股 13 檔的財報日與除息事件）
          {query.data?.fetchedAt
            ? `・自動資料更新於 ${query.data.fetchedAt.slice(0, 10)}`
            : ""}
        </p>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            alignItems: "center",
            marginBottom: 10,
          }}
        >
          <div className="seg" role="group" aria-label="事件類型篩選" style={{ marginBottom: 0 }}>
            {CAL_KINDS.map((k) => (
              <button
                key={k.key}
                type="button"
                className={kind === k.key ? "on" : ""}
                aria-pressed={kind === k.key}
                onClick={() => setKind(k.key)}
              >
                {k.label}
                {k.key !== "all"
                  ? ` ${events.filter((e) => e.kind === k.key).length}`
                  : ""}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="refresh-btn"
            disabled={refreshMut.isPending}
            onClick={() => refreshMut.mutate()}
          >
            {refreshMut.isPending ? "更新中…" : "更新行事曆"}
          </button>
        </div>
        {refreshMut.data && !refreshMut.data.ok && (
          <p className="sub" role="status">
            {refreshMut.data.message}
          </p>
        )}
        {query.isPending ? (
          <p style={{ fontSize: 14 }}>載入中…</p>
        ) : filtered.length === 0 ? (
          <p style={{ fontSize: 14 }}>
            目前沒有此類型的事件紀錄。點「更新行事曆」可重新向證交所、櫃買中心與公開資訊觀測站抓取最新公告。
          </p>
        ) : (
          groups.map(([date, list]) => (
            <div key={date} style={{ marginBottom: 14 }}>
              <h3
                style={{
                  fontSize: 15,
                  margin: "10px 0 2px",
                  color: "var(--navy-2)",
                }}
              >
                {date.slice(5).replace("-", "/")}（{calWeekday(date)}）
                {date < todayIso ? (
                  <span className="tag mid" style={{ marginLeft: 8 }}>
                    已過
                  </span>
                ) : null}
              </h3>
              <ul className="plain">
                {list.map((e) => (
                  <li key={e.id}>
                    <div
                      style={{
                        display: "flex",
                        flexWrap: "wrap",
                        gap: "4px 8px",
                        alignItems: "baseline",
                      }}
                    >
                      <span style={{ fontWeight: 700 }}>{e.title}</span>
                      <span className="tag">{CAL_KIND_LABEL[e.kind] ?? e.kind}</span>
                      {e.endDate && e.endDate !== e.date ? (
                        <span className="stk-code">{calDateLabel(e)}</span>
                      ) : null}
                      {e.timeLabel ? (
                        <span className="tag ok">{e.timeLabel}</span>
                      ) : null}
                    </div>
                    {e.detail ? (
                      <span className="div-note">{e.detail}</span>
                    ) : null}
                    <span
                      className="div-note"
                      style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}
                    >
                      <span>來源：{e.source}</span>
                      {e.symbol ? (
                        <button
                          type="button"
                          onClick={() =>
                            US_CODES.has(e.symbol ?? "")
                              ? onGoUsStock(e.symbol ?? "")
                              : onGoStock(e.symbol ?? "")
                          }
                          aria-label={
                            US_CODES.has(e.symbol)
                              ? `前往觀察名單美股區塊查看 ${e.symbol} ${e.name ?? ""}`
                              : `查看 ${e.symbol} ${e.name ?? ""} 行情`
                          }
                          style={{
                            background: "none",
                            border: "1px solid var(--border)",
                            borderRadius: 20,
                            color: "var(--accent)",
                            cursor: "pointer",
                            fontSize: 12.5,
                            padding: "2px 10px",
                            minHeight: 28,
                            fontFamily: "inherit",
                            fontWeight: 700,
                          }}
                        >
                          {e.symbol} {e.name ?? ""}・看行情 →
                        </button>
                      ) : null}
                      {e.sourceUrl ? (
                        <a
                          href={e.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: "var(--accent)", fontSize: 12.5 }}
                        >
                          原始來源
                        </a>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
        <p className="sub" style={{ marginTop: 10 }}>
          資料來源：除權息為證交所／櫃買中心除權除息預告表；法說會為公開資訊觀測站重大訊息公告（日期、時間、地點取自公告本文）；
          國際事件依聯準會、BLS、歐洲央行與日本銀行公布的會議／發布行事曆（美國時間為美東，另註台北時間）；
          配息發放日與 00919 公告時點為使用者確認事項。美股事件：13 檔的財報日為財報日曆預估（手動查核寫入，標明來源與美東日期，
          另註台北時間對照，公司尚未正式公告者以公告為準）；除息日為 Yahoo Finance chart events
          公布之已宣告股利事件（美東日期）。美股事件的「看行情」前往觀察名單頁的美股區塊（美股不在專注頁範圍內）。
          事件如有異動，以各來源最新公告為準。
        </p>
      </section>
    </div>
  );
}

