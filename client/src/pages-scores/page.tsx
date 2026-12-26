// pages-scores/page — P3 自 pages-scores.tsx 拆出（原檔改為 barrel，
// import 路徑不變）；本檔內容為原檔逐字搬移，行為不變。
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { GroupBar, ScrollHint, useGroupScroll } from "../shared";
import { SCORE_METHOD_LABELS, SnapshotsSection } from "../snapshots";
import type { ScoreMethod } from "../snapshots";
import { ConsensusSection } from "../consensus";
import { SignalReplaySummaryCard } from "../signal-replay";
import { STALE, qk } from "../query-keys";
import type { HubView, Ledger, Preview } from "./foundation";
import { ArimaScores, LstmScores, TechScores, WeeklyScores } from "./methods-a";
import { BbandsScores, CompareSummary, HhtScores } from "./methods-b";
import { MantraScores, ModelScores } from "./model-mantra";
import { ParamsHub, ScoringRules } from "./params";
import { METHOD_KEYS as PARAM_METHOD_ORDER } from "../../../server/src/strategy-registry";

// --- 成績頁功能分類（按鈕切換，與今日／持股／觀察名單／板塊／行事曆頁
// 同一做法）：一次只顯示選中那組的區塊，避免資訊塊一直往下長。
// 分組只改變呈現方式——每個區塊的內容、數字與資料來源不變，各組
// 資料切換到該組時才載入（沿用現有 action 與快取）。頁尾計分規則
// 維持收合、不參與切換；上方的方法選擇器常駐，參數區與鎖定快照
// 跟著方法選擇走，連動不變。
//   方法成績：八張方法卡（鎖定／回測視圖）與八種方法比較表，
//     底部另有燈號回放近 1 年摘要卡（完整回放在回測頁）與鎖定
//     快照摺疊區（點一筆展開單筆 payload 明細）
//   八法共識：八法共識區
//   參數優化：參數與自動優化區
// 2026-12-16 整併：個股驗證移至市場頁連漲／連空榜組（它驗證的
// 是那兩張榜）；燈號回放組摘要化；鎖定快照組收進方法成績。
const SCORE_GROUPS = [
  { key: "methods", label: "方法成績" },
  { key: "consensus", label: "八法共識" },
  { key: "params", label: "參數優化" },
] as const;
type ScoreGroupKey = (typeof SCORE_GROUPS)[number]["key"];

/** 鎖定快照收進方法成績組 (2026-12-16 整併）: collapsed by
 *  default so its query only runs once expanded; inside, the
 *  locked-record rows expand one by one to the single payload. */
function SnapshotsFold({
  methodFilter,
}: {
  methodFilter: ScoreMethod | null;
}) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <section className="card" aria-label="鎖定快照">
        <h2 style={{ fontSize: 19 }}>鎖定快照</h2>
        <p className="sub">
          每次鎖定預測的完整輸入快照，跟著上方「方法」選單篩選；展開後點任一筆看單筆
          payload 明細。
        </p>
        <button
          type="button"
          className="refresh-btn"
          aria-expanded={false}
          onClick={() => setOpen(true)}
        >
          展開鎖定快照 ▾
        </button>
      </section>
    );
  }
  return (
    <>
      <SnapshotsSection methodFilter={methodFilter} />
      <p style={{ marginTop: 8 }}>
        <button
          type="button"
          className="refresh-btn"
          aria-expanded={true}
          onClick={() => setOpen(false)}
        >
          收合鎖定快照 ▴
        </button>
      </p>
    </>
  );
}

export function ScoresPage({
  ledger,
  preview,
  onGoBacktestLights,
}: {
  ledger: Ledger | undefined;
  preview: Preview | undefined;
  /** Jump to the 回測 page's 燈號回放 group (full replay). */
  onGoBacktestLights: () => void;
}) {
  // Selected functional group (see SCORE_GROUPS). Starts on 方法成績
  // every time the page opens; switching only changes which blocks
  // render — data comes from the same actions/cache, fetched when
  // the group is first opened.
  const [group, setGroup] = useState<ScoreGroupKey>("methods");
  const groupBarRef = useRef<HTMLDivElement | null>(null);
  const alignToBar = useGroupScroll(groupBarRef);
  const selectGroup = (key: ScoreGroupKey) => {
    setGroup(key);
    alignToBar();
  };
  const [view, setView] = useState<HubView>("lock");
  // Method filter （方法下拉選單）: defaults to 方法1 (gp) so the
  // page opens on one method's detail; "all" shows every method's
  // sections; picking one method shows only that method's 成績／
  // 試算／回測／鎖定紀錄 (the 比較 summary is cross-method, so with
  // a single method selected it falls back to that method's 鎖定
  // view and the 比較 button is disabled with a hint).
  const [methodSel, setMethodSel] = useState<string>("method-1");
  const showAll = methodSel === "all";
  const effView: HubView =
    !showAll && view === "compare" ? "lock" : view;
  const selMethod: ScoreMethod | null =
    methodSel === "method-1"
      ? "gp"
      : methodSel === "method-2"
        ? "mantra"
        : methodSel === "method-3"
          ? "tech"
          : methodSel === "method-4"
            ? "arima"
            : methodSel === "method-5"
              ? "lstm"
              : methodSel === "method-6"
                ? "weekly"
                : methodSel === "method-7"
                  ? "hht"
                  : methodSel === "method-8"
                    ? "bbands"
                    : null;
  // 方法3/4/5/7/8 與比較表的資料（getMethodForecasts）與方法6
  // 的資料（getWeeklyExpectation）只在方法成績組、且選中的方法
  // 用得到時才載入；同一 query key／快取，之後切換不重複抓取。
  const methods = useQuery({
    queryKey: qk.methodForecasts(),
    queryFn: () => api.getMethodForecasts({}),
    staleTime: STALE.intraday,
    enabled:
      group === "methods" &&
      (showAll ||
        methodSel === "method-3" ||
        methodSel === "method-4" ||
        methodSel === "method-5" ||
        methodSel === "method-7" ||
        methodSel === "method-8"),
  });
  const weekly = useQuery({
    queryKey: qk.weeklyExpectation(),
    queryFn: () => api.getWeeklyExpectation({}),
    staleTime: STALE.intraday,
    enabled: group === "methods" && (showAll || methodSel === "method-6"),
  });
  // A method card's 「前往參數區」 link selects that method at the
  // page level (the params hub follows this selection), switches to
  // the 參數優化 group, then scrolls to the params section.
  useEffect(() => {
    const onSelect = (e: Event) => {
      const detail = (e as CustomEvent<ScoreMethod>).detail;
      const idx = PARAM_METHOD_ORDER.indexOf(detail);
      if (idx < 0) return;
      setMethodSel(`method-${idx + 1}`);
      setGroup("params");
      window.setTimeout(() => {
        document
          .getElementById("scores-params")
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 60);
    };
    window.addEventListener("scores-params-select", onSelect);
    return () => window.removeEventListener("scores-params-select", onSelect);
  }, []);
  const goMethod = (id: string) => {
    if (id === "consensus") {
      setGroup("consensus");
    } else {
      setGroup("methods");
      if (view === "compare") setView("lock");
    }
    window.setTimeout(() => {
      document
        .getElementById(id)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  };
  // 鎖定／回測／比較視圖只作用在方法成績組；從其他組按下時先切回
  // 方法成績組，讓切換的結果看得見。
  const selectView = (v: HubView) => {
    setView(v);
    setGroup("methods");
  };
  return (
    <div className="wrap">
      {/* Functional group switcher + resident controls: sticky under
          the top bar so they stay reachable while scrolling; the
          category button row scrolls horizontally on phones. The
          method selector below the buttons never switches — the
          參數優化 group and the 鎖定快照 fold follow its selection. */}
      <div className="scores-toolbar" ref={groupBarRef}>
        <GroupBar
          groups={SCORE_GROUPS}
          value={group}
          onSelect={selectGroup}
          ariaLabel="成績頁分類"
          className="scores-groupbar"
        />
        <ScrollHint label="成績頁常駐控制">
        <div className="scores-controls">
        <label
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            fontSize: 13.5,
            fontWeight: 700,
          }}
        >
          方法
          <select
            className="strat-select"
            aria-label="選擇預測方法"
            value={methodSel}
            onChange={(e) => setMethodSel(e.target.value)}
          >
            <option value="all">全部方法</option>
            {(
              [
                ["method-1", "gp"],
                ["method-2", "mantra"],
                ["method-3", "tech"],
                ["method-4", "arima"],
                ["method-5", "lstm"],
                ["method-6", "weekly"],
                ["method-7", "hht"],
                ["method-8", "bbands"],
              ] as const
            ).map(([value, key]) => (
              <option value={value} key={value}>
                {SCORE_METHOD_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <div className="seg" role="group" aria-label="預測中樞視圖">
          <button
            type="button"
            className={effView === "lock" ? "on" : ""}
            aria-pressed={effView === "lock"}
            onClick={() => selectView("lock")}
          >
            鎖定
          </button>
          <button
            type="button"
            className={effView === "backtest" ? "on" : ""}
            aria-pressed={effView === "backtest"}
            onClick={() => selectView("backtest")}
          >
            回測
          </button>
          <button
            type="button"
            className={view === "compare" && showAll ? "on" : ""}
            aria-pressed={view === "compare" && showAll}
            disabled={!showAll}
            title={showAll ? undefined : "選全部方法可比較"}
            onClick={() => selectView("compare")}
          >
            比較
          </button>
        </div>
        {!showAll && <span className="compare-hint">選全部方法可比較</span>}
        {showAll && (
          <button
            type="button"
            className="anchor-chip"
            onClick={() => goMethod("consensus")}
          >
            八法共識
          </button>
        )}
        {showAll &&
          (
            [
              ["method-1", "方法1"],
              ["method-2", "方法2"],
              ["method-3", "方法3"],
              ["method-4", "方法4"],
              ["method-5", "方法5"],
              ["method-6", "方法6"],
              ["method-7", "方法7"],
              ["method-8", "方法8"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="anchor-chip"
              onClick={() => goMethod(id)}
            >
              {label}
            </button>
          ))}
        </div>
        </ScrollHint>
      </div>
      {group === "consensus" && <ConsensusSection />}
      {group === "methods" &&
        (view === "compare" && showAll ? (
          <CompareSummary
            ledger={ledger}
            preview={preview}
            methods={methods.data}
            methodsError={methods.isError}
            weekly={weekly.data}
          />
        ) : (
          <>
            {(showAll || methodSel === "method-1") && (
              <ModelScores ledger={ledger} preview={preview} view={effView} />
            )}
            {(showAll || methodSel === "method-2") && (
              <MantraScores ledger={ledger} view={effView} />
            )}
            {(showAll || methodSel === "method-3") && (
              <TechScores
                methods={methods.data}
                view={effView}
                indexQuote={ledger?.indexQuote ?? null}
              />
            )}
            {(showAll || methodSel === "method-4") && (
              <ArimaScores
                methods={methods.data}
                view={effView}
                indexQuote={ledger?.indexQuote ?? null}
              />
            )}
            {(showAll || methodSel === "method-5") && (
              <LstmScores
                methods={methods.data}
                view={effView}
                indexQuote={ledger?.indexQuote ?? null}
              />
            )}
            {(showAll || methodSel === "method-6") && (
              <WeeklyScores weekly={weekly.data} view={effView} />
            )}
            {(showAll || methodSel === "method-7") && (
              <HhtScores
                methods={methods.data}
                view={effView}
                indexQuote={ledger?.indexQuote ?? null}
              />
            )}
            {(showAll || methodSel === "method-8") && (
              <BbandsScores
                methods={methods.data}
                view={effView}
                indexQuote={ledger?.indexQuote ?? null}
              />
            )}
          </>
        ))}
      {group === "methods" && (
        <>
          <SignalReplaySummaryCard onGoFull={onGoBacktestLights} />
          <SnapshotsFold methodFilter={selMethod} />
        </>
      )}
      {group === "params" && <ParamsHub method={selMethod} />}
      <ScoringRules />
    </div>
  );
}
