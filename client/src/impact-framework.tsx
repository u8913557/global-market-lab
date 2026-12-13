// 影響框架 (added 2026-12-13): every 行事曆 event card carries
// one impact-framework section saying what the event may affect
// （營收、毛利率、EPS、配息、評價、產業供需…), mapped by event
// type — 法說會／財報看營收、毛利率、EPS 與展望；除權息看配息
// 與殖利率；月營收公布看營收走勢；股東會看法案與配息. The
// direction is exactly one of 上行／下行／雙向： it names which
// way the affected fundamentals could move, never a price move —
// no 漲跌幅、no 目標價、no 股價預測、no 買賣建議. Almost every
// event is 雙向 before it happens because the outcome is not yet
// known; the one factual exception is a 配息發放日， where the
// cash inflow to holders is already announced （上行）.
//
// Priority: events tied to a holding or a watchlist name (台股
// or 美股）, and market-wide events with no single symbol, show
// the full framework (dimension chips, summary, observation
// points) and sort first inside their date group; other events
// show the same framework compactly (heading, direction,
// dimensions, one summary line) so every card still carries it
// without the long ex-dividend list doubling in length.
//
// 財報前瞻 stays a separate section with the numbers and key
// indicators; this framework only writes impact direction and
// observation points and never repeats the preview's figures.
//
// After the event's last day passes, the section gains an
// 事件後回顧： the actual result as far as this site actually
// holds it (the announced dividend amount from the event detail,
// or an honest 本站未存 pointer to the announcement / the 深入區
// 財報短評卡）, set against the pre-event framework, plus a
// prompt to update the 論點卡評分卡 (with a jump button for
// watchlist names, which are the ones that have a thesis card).
// Deterministic classification from the event's kind/title/
// detail only — no new data source, no stored rows, no numbers
// beyond what the event card already shows.

// The slice of a calendar event the framework reads (the
// calendar page's CalEvent satisfies this shape).
export type ImpactEvent = {
  date: string;
  endDate: string | null;
  title: string;
  detail: string;
  kind: string;
  symbol: string | null;
  name: string | null;
};

type CalEvent = ImpactEvent;

export type ImpactRelation =
  | "held"
  | "watchlist"
  | "us"
  | "market"
  | "other";

const RELATION_LABEL: Record<ImpactRelation, string> = {
  held: "持股・優先顯示",
  watchlist: "觀察名單・優先顯示",
  us: "美股觀察名單・優先顯示",
  market: "全市場・優先顯示",
  other: "非持股・非觀察名單",
};

type Direction = "上行" | "下行" | "雙向";

type Framework = {
  direction: Direction;
  dimensions: string[];
  summary: string;
  watch: string[];
  // Post-event review lines (rendered once the event has ended).
  reviewActual: string;
  reviewCompare: string;
};

function hasAmount(e: CalEvent): boolean {
  return /(NT\$|US\$)\s*[\d]/.test(e.detail);
}

// The announced per-share amount sentence already on the card, if
// the detail carries one — the review quotes it back as the
// actual result instead of inventing a new figure.
function amountSentence(e: CalEvent): string | null {
  const m = e.detail.match(/每股[^。]*。?/);
  return m ? m[0].replace(/。$/, "") : null;
}

function frameworkFor(e: CalEvent, relation: ImpactRelation): Framework {
  const title = e.title;
  const isEtf = Boolean(e.symbol && /^00/.test(e.symbol));
  const isUs = relation === "us";

  // 股東會／受益人會議／電子投票：看法案與配息.
  if (/股東會|受益人會議|電子投票/.test(title)) {
    const voting = title.includes("電子投票");
    return {
      direction: "雙向",
      dimensions: ["法案", "配息"],
      summary: voting
        ? "電子投票截止後由會議表決，議案結果牽動配息與資本配置，方向待表決結果確認。"
        : "議案表決結果牽動配息與資本配置（分割、增減資、董監改選等），方向待會議結果確認。",
      watch: [
        "法案：各議案是否通過，有無修正或保留",
        "配息：配息議案的金額與發放時程是否如原案",
        "其他議案對股本、每股盈餘換算與後續營運的影響",
      ],
      reviewActual: voting
        ? "實際結果：電子投票已截止，議案表決結果以會議公告為準，本站未存表決結果。"
        : "實際結果：會議已結束，議案表決結果以公司公告為準，本站未存表決結果。",
      reviewCompare:
        "對照事前框架：逐項確認法案與配息兩個觀察點的實際結果，是否與原先判斷一致。",
    };
  }

  // 配息發放日：現金入帳已公告，方向上行（事實，不是預測）.
  if (/發放日|配息發放/.test(title)) {
    const amt = amountSentence(e);
    return {
      direction: "上行",
      dimensions: ["配息", "現金流"],
      summary:
        "配息入帳，持有人的現金流確定增加；這是已公告的入帳，不牽動公司營運數字。",
      watch: [
        "入帳金額是否與公告一致",
        "扣繳稅費後的實收金額（以入帳紀錄為準）",
      ],
      reviewActual: amt
        ? `實際結果：${amt}，發放日已過。`
        : "實際結果：發放日已過，入帳金額以實際入帳紀錄為準。",
      reviewCompare:
        "對照事前框架：現金流如期入帳，與事前標示的上行方向一致。",
    };
  }

  // 配息金額公告：金額決定這期配息與殖利率.
  if (/配息.*公告|公告.*配息|股利.*公告/.test(title)) {
    return {
      direction: "雙向",
      dimensions: ["配息", "殖利率"],
      summary:
        "公告金額決定這一期的配息水準與殖利率評價，金額公布前方向未定。",
      watch: [
        "配息：公告金額與上一期比較是增是減",
        "殖利率：以公告金額相對市價的水準",
        "除息日與發放日的時程",
      ],
      reviewActual:
        "實際結果：公告時點已過，公告金額以發行公司／投信公告為準，本站未存這次的公告金額。",
      reviewCompare:
        "對照事前框架：確認配息與殖利率兩個觀察點的實際水準，是否與原先判斷一致。",
    };
  }

  // 月營收公布／公告截止：看營收走勢.
  if (/月營收|營收公告/.test(title)) {
    return {
      direction: "雙向",
      dimensions: ["營收走勢", "產業供需"],
      summary: e.symbol
        ? "月營收是營收動能最早的訊號，也反映所屬產業的需求方向，方向待公布數字確認。"
        : "上市櫃公司上月營收公告截止，整體營收走勢反映各產業需求方向，方向待各公司公布數字確認。",
      watch: e.symbol
        ? [
            "營收走勢：年增率方向，以及是否連續同向",
            "累計營收進度與法說展望是否一致",
            "產業供需：同業營收方向是否一致",
          ]
        : [
            "營收走勢：持股與觀察名單各檔的年增率方向",
            "產業供需：各產業別營收方向是否一致",
            "累計營收進度與法說展望是否一致",
          ],
      reviewActual: e.symbol
        ? "實際結果：公告時點已過，該檔月營收數字見觀察名單深入區基本面三圖（同一份資料），本站不在此重寫數字。"
        : "實際結果：公告截止日已過，各公司營收已公告；持股與觀察名單各檔數字見深入區基本面三圖，本站不在此重寫數字。",
      reviewCompare:
        "對照事前框架：確認營收走勢與產業供需兩個觀察點的實際方向，是否與原先判斷一致。",
    };
  }

  // 除權息：看配息與殖利率（除權另看股數與 EPS 換算）.
  if (e.kind === "exdiv" || /除息|除權/.test(title)) {
    const rightsOnly = /除權/.test(title) && !/除息|權息/.test(title);
    const both = /權息/.test(title);
    const amt = amountSentence(e);
    if (rightsOnly) {
      return {
        direction: "雙向",
        dimensions: ["股本與股數", "EPS", "評價"],
        summary:
          "股票股利使股數增加，每股盈餘與每股配息都要重新換算，評價影響待換算後確認。",
        watch: [
          "配股率與股數增加幅度",
          "EPS：換算後的每股盈餘水準",
          "股本膨脹對後續配息能力的影響",
        ],
        reviewActual:
          "實際結果：除權日已過，配股結果以公司公告為準，本站未存實際配股率。",
        reviewCompare:
          "對照事前框架：確認股數與 EPS 換算兩個觀察點，是否與原先判斷一致。",
      };
    }
    return {
      direction: "雙向",
      dimensions: both ? ["配息", "殖利率", "股數與 EPS"] : ["配息", "殖利率"],
      summary: hasAmount(e)
        ? "配息金額已公告，影響在配息現金流與殖利率評價；後續配息能力待下期公告確認。"
        : "配息金額待公告確認，影響在配息現金流與殖利率評價，方向待公告金額確認。",
      watch: [
        "配息：金額與發放時程是否如公告",
        "殖利率：配息相對市價的水準是否改變評價",
        "下期配息是否延續同一水準",
        ...(both ? ["股數增加後每股盈餘與每股配息的換算"] : []),
      ],
      reviewActual: amt
        ? `實際結果：${amt}，除息日已過。`
        : "實際結果：除息日已過，本站未存實際配息金額，以公司公告為準。",
      reviewCompare:
        "對照事前框架：配息如公告進行，殖利率仍隨市價變動；後續配息能力待下期公告再對照。",
    };
  }

  // 法說會／財報：看營收、毛利率、EPS 與展望.
  if (e.kind === "conference" || /財報|法說/.test(title)) {
    if (isEtf) {
      return {
        direction: "雙向",
        dimensions: ["成分股營運", "配息", "評價"],
        summary:
          "ETF 沒有季報，說明會牽動的是成分股整體營運、配息來源與折溢價評價的判斷。",
        watch: [
          "成分股營運：主要成分股的營收與獲利方向",
          "配息：配息來源與水準是否延續",
          "評價：折溢價是否偏離淨值",
        ],
        reviewActual:
          "實際結果：說明會已結束，內容以投信公告為準，本站未存說明會結論。",
        reviewCompare:
          "對照事前框架：確認成分股營運、配息、評價三個觀察點，是否與原先判斷一致。",
      };
    }
    const isConference = e.kind === "conference" || /法說/.test(title);
    return {
      direction: "雙向",
      dimensions: ["營收", "毛利率", "EPS", "展望"],
      summary: isConference
        ? "法說會的說明可能牽動營收動能、毛利率、EPS 與後續展望的判斷，方向待說明內容確認（法說會不必然同日公布新一季財報）。"
        : "財報公布可能牽動營收、毛利率、EPS 與後續展望的判斷，方向待實際數字確認。",
      watch: [
        "營收：成長動能是否延續，展望說法與已公布月營收是否一致",
        "毛利率：變化來自產品組合、價格還是成本",
        "EPS：與營收、毛利率方向是否同步，有無一次性項目",
        "展望：訂單、需求、產能與資本支出的說法有無轉向",
      ],
      reviewActual: isUs
        ? "實際結果：公布時點已過，實際數字以公司財報公告為準，本站未存美股財報數字。"
        : relation === "held" || relation === "watchlist"
          ? "實際結果：事件已結束，實際數字見觀察名單深入區財報短評卡與基本面三圖（與財報前瞻同一份資料），本站不在此重寫數字。"
          : "實際結果：事件已結束，實際數字以公司公告與公開資訊觀測站為準，本站未存這檔的財報短評。",
      reviewCompare:
        "對照事前框架：逐項確認營收、毛利率、EPS、展望四個觀察點的實際方向，是否與原先判斷一致。",
    };
  }

  // 國際事件：利率／物價／就業，各自對應評價與供需.
  if (e.kind === "intl") {
    if (/FOMC|ECB|BoJ|利率|貨幣政策|金融政策/.test(title)) {
      return {
        direction: "雙向",
        dimensions: ["評價", "產業供需"],
        summary:
          "利率決策牽動資金成本與評價的折現基準，也影響需求與產業供需的判斷，方向待決策與聲明確認。",
        watch: [
          "評價：決策與聲明措辭對利率路徑的暗示",
          "經濟預測與點陣圖（若有）的方向",
          "產業供需：記者會對需求與景氣的說法",
        ],
        reviewActual:
          "實際結果：會議已結束，本站未存本次決策結果，以來源公告為準（見下方來源連結）。",
        reviewCompare:
          "對照事前框架：確認評價與產業供需兩個觀察點是否出現變化，是否與原先判斷一致。",
      };
    }
    if (/CPI|PPI|物價/.test(title)) {
      return {
        direction: "雙向",
        dimensions: ["毛利率（成本）", "評價"],
        summary:
          "物價數據牽動成本與毛利率壓力，也影響利率預期與評價，方向待公布數字確認。",
        watch: [
          "毛利率（成本）：數據方向與前值比較，成本壓力是增是減",
          "核心項目走勢是否與整體一致",
          "評價：對利率路徑預期的牽動",
        ],
        reviewActual:
          "實際結果：公布時點已過，本站未存本次實際公布值，以來源公告為準（見下方來源連結）。",
        reviewCompare:
          "對照事前框架：確認成本與評價兩個觀察點的實際方向，是否與原先判斷一致。",
      };
    }
    if (/JOLTS|就業|失業|職缺/.test(title)) {
      return {
        direction: "雙向",
        dimensions: ["產業供需", "評價"],
        summary:
          "就業數據反映需求強弱，牽動產業供需判斷與利率預期評價，方向待公布數字確認。",
        watch: [
          "產業供需：職缺與就業變化反映的需求方向",
          "評價：對利率路徑預期的牽動",
        ],
        reviewActual:
          "實際結果：公布時點已過，本站未存本次實際公布值，以來源公告為準（見下方來源連結）。",
        reviewCompare:
          "對照事前框架：確認產業供需與評價兩個觀察點的實際方向，是否與原先判斷一致。",
      };
    }
    return {
      direction: "雙向",
      dimensions: ["評價", "產業供需"],
      summary:
        "國際事件牽動整體評價基準與產業供需判斷，方向待實際公布內容確認。",
      watch: [
        "評價：公布內容對利率與資金成本的暗示",
        "產業供需：對需求方向的暗示",
      ],
      reviewActual:
        "實際結果：事件已結束，本站未存本次實際結果，以來源公告為準（見下方來源連結）。",
      reviewCompare:
        "對照事前框架：確認評價與產業供需兩個觀察點是否出現變化，是否與原先判斷一致。",
    };
  }

  // 國內市場：結算等市場機制事件.
  if (e.kind === "domestic") {
    if (/結算|最後交易日/.test(title)) {
      return {
        direction: "雙向",
        dimensions: ["評價"],
        summary:
          "期貨結算牽動指數籌碼與評價，不牽動公司營運數字，方向待結算前後籌碼變化確認。",
        watch: [
          "評價：結算前後籌碼變化與現貨評價是否背離",
          "轉倉與未平倉量的變化方向",
        ],
        reviewActual:
          "實際結果：結算日已過，本站未存結算價與籌碼變化，以期交所公告為準。",
        reviewCompare:
          "對照事前框架：確認評價觀察點是否出現變化，是否與原先判斷一致。",
      };
    }
    return {
      direction: "雙向",
      dimensions: ["評價", "產業供需"],
      summary: "國內市場事件牽動整體評價與產業供需判斷，方向待實際內容確認。",
      watch: ["評價：對市場評價基準的牽動", "產業供需：對需求方向的暗示"],
      reviewActual:
        "實際結果：事件已結束，本站未存本次實際結果，以來源公告為準（見下方來源連結）。",
      reviewCompare:
        "對照事前框架：確認評價與產業供需兩個觀察點是否出現變化，是否與原先判斷一致。",
    };
  }

  // 私人行程：不對應單一標的基本面.
  if (e.kind === "personal") {
    return {
      direction: "雙向",
      dimensions: ["評價"],
      summary:
        "私人行程，不對應單一標的的基本面；若與產業活動有關，再對照相關標的的評價與供需。",
      watch: ["是否牽動相關產業的供需或評價判斷"],
      reviewActual: "實際結果：行程已結束。",
      reviewCompare: "對照事前框架：確認是否牽動相關標的的判斷。",
    };
  }

  // 其他公司事件／公告：依公告內容.
  return {
    direction: "雙向",
    dimensions: e.symbol ? ["營收", "EPS", "評價"] : ["評價", "產業供需"],
    summary: e.symbol
      ? "依公告內容可能牽動營運（營收、EPS）或評價，方向待公告細節確認。"
      : "依公告內容可能牽動整體評價與產業供需，方向待公告細節確認。",
    watch: e.symbol
      ? [
          "公告實際內容牽動的是營運、配息還是股本",
          "對營收、EPS 與評價的影響方向",
        ]
      : ["公告實際內容", "對評價與產業供需的影響方向"],
    reviewActual:
      "實際結果：事件已結束，實際內容以公司／來源公告為準，本站未存本次結果。",
    reviewCompare:
      "對照事前框架：確認各觀察點的實際方向，是否與原先判斷一致。",
  };
}

export function ImpactFrameworkSection({
  event: e,
  relation,
  priority,
  past,
  hasPreview,
  onGoDetail,
}: {
  event: CalEvent;
  relation: ImpactRelation;
  // Holdings / watchlist / market-wide events show the full
  // framework; the rest show it compactly (still on every card).
  priority: boolean;
  // The event's last day is before today: show the review.
  past: boolean;
  // A 財報前瞻 section sits on the same card: state the split of
  // labour instead of repeating its numbers.
  hasPreview: boolean;
  // Jump to the watchlist 深入區 (thesis card lives there);
  // only passed for 台股 watchlist names.
  onGoDetail?: () => void;
}) {
  const fw = frameworkFor(e, relation);
  const related = e.symbol
    ? `關聯標的：${e.symbol}${e.name ? ` ${e.name}` : ""}`
    : "關聯標的：全市場（無單一標的）";

  const header = (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: "4px 8px",
        alignItems: "baseline",
      }}
    >
      <span style={{ fontWeight: 700, fontSize: 14 }}>影響框架</span>
      <span className="tag">方向：{fw.direction}</span>
      <span className="tag">{RELATION_LABEL[relation]}</span>
      <span style={{ fontSize: 12.5, color: "var(--dim)" }}>{related}</span>
    </div>
  );

  const review = past ? (
    <div style={{ marginTop: 8 }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "4px 8px",
          alignItems: "baseline",
        }}
      >
        <span style={{ fontWeight: 700, fontSize: 13.5 }}>事件後回顧</span>
        <span className="tag mid">已結束</span>
      </div>
      <p style={{ fontSize: 13.5, lineHeight: 1.65, margin: "2px 0" }}>
        {fw.reviewActual}
      </p>
      <p style={{ fontSize: 13.5, lineHeight: 1.65, margin: "2px 0" }}>
        {fw.reviewCompare}
      </p>
      {onGoDetail ? (
        <>
          <p style={{ fontSize: 13.5, lineHeight: 1.65, margin: "2px 0" }}>
            回顧後請更新論點卡評分卡：把實際結果記進論點卡的更新紀錄，逐條對照支柱的原始預期與目前狀態。
          </p>
          <button
            type="button"
            className="refresh-btn"
            style={{ marginTop: 4 }}
            onClick={onGoDetail}
          >
            前往深入區更新論點卡評分卡
          </button>
        </>
      ) : relation === "us" ? (
        <p className="sub" style={{ marginTop: 4 }}>
          這檔是美股觀察名單，沒有論點卡評分卡；回顧只對照上面的框架觀察點。
        </p>
      ) : relation === "market" ? (
        <p className="sub" style={{ marginTop: 4 }}>
          若這次結果牽動持股的判斷，請到各檔觀察名單深入區更新論點卡評分卡。
        </p>
      ) : (
        <p className="sub" style={{ marginTop: 4 }}>
          這檔不在持股與觀察名單，沒有論點卡評分卡；回顧只對照上面的框架觀察點。
        </p>
      )}
    </div>
  ) : null;

  if (!priority) {
    return (
      <div
        aria-label={`影響框架 ${e.title}`}
        style={{ marginTop: 6 }}
      >
        {header}
        <p style={{ fontSize: 13, lineHeight: 1.6, margin: "2px 0 0" }}>
          影響維度：{fw.dimensions.join("、")}。{fw.summary}
        </p>
        {review}
      </div>
    );
  }

  return (
    <div
      aria-label={`影響框架 ${e.title}`}
      style={{
        border: "1px solid var(--border)",
        borderRadius: 8,
        padding: "10px 12px",
        marginTop: 8,
      }}
    >
      {header}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
          marginTop: 6,
        }}
      >
        {fw.dimensions.map((d) => (
          <span key={d} className="tag ok">
            {d}
          </span>
        ))}
      </div>
      <p style={{ fontSize: 13.5, lineHeight: 1.65, margin: "6px 0 0" }}>
        {fw.summary}
      </p>
      <p
        style={{
          fontSize: 13,
          fontWeight: 700,
          color: "var(--accent)",
          margin: "8px 0 2px",
        }}
      >
        觀察點
      </p>
      <ul style={{ margin: 0, paddingLeft: 18 }}>
        {fw.watch.map((w) => (
          <li
            key={w}
            style={{ fontSize: 13.5, lineHeight: 1.65, margin: "2px 0" }}
          >
            {w}
          </li>
        ))}
      </ul>
      {hasPreview ? (
        <p className="sub" style={{ marginTop: 6 }}>
          與財報前瞻分工：前瞻列上次數字與重點指標，這裡只寫影響方向與觀察點，不重複前瞻的數字。
        </p>
      ) : null}
      {review}
    </div>
  );
}
