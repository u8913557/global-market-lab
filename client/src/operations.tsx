import { platform } from "./platform";
import { api } from "./api";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

type Status = {
  version: string;
  accounts: string[];
  ai: string;
  configured: boolean;
  android: boolean;
  interval: number;
  scheduler: boolean;
  migration: { count: number; version: number };
  jobs: {
    name: string;
    success: number;
    failure: number;
    detail: string;
    retry: number;
    next: number;
  }[];
};
async function ops(action: string, value?: unknown) {
  const r = await fetch("/ops/" + action, {
    method: value === undefined ? "GET" : "POST",
    headers: { "x-gml": "1", "content-type": "application/json" },
    body: JSON.stringify(value),
  });
  if (!r.ok) throw Error("操作失敗，請檢查權限或伺服器紀錄");
  return r;
}
const date = (ms: number) =>
  ms ? new Date(ms).toLocaleString("zh-TW", { timeZone: "Asia/Taipei" }) : "—";
// 系統設定與維護（P4 設定分類頁面內容）：/ops/* 本機維護、
 // 備份還原、排程調整與匯出，僅自架版。
export function Operations() {
  const [open, setOpen] = useState(true);
  const q = useQuery<Status>({
    queryKey: ["ops"],
    queryFn: async () => (await ops("status")).json(),
    enabled: open,
    refetchInterval: open ? 30000 : false,
    retry: false,
  });
  const s = q.data;
  return (
    <details
      className="card"
      open
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary style={{ cursor: "pointer" }}>系統設定與維護</summary>
      {q.isError && (
        <p role="alert">
          無法取得本機狀態，請確認同源 HTTPS 或 localhost 連線。
        </p>
      )}
      {s && (
        <>
          <p>
            版本 {s.version}　帳戶名稱（由 .env 設定）　
            {s.accounts.join(" ／ ")}　資料庫版本 {s.migration.version}（
            {s.migration.count} 次遷移）
          </p>
          <p>
            AI　{s.ai}・
            {s.configured ? "已設定，尚未測試連線" : "未啟用或設定不完整"}
            　Android 同步　{s.android ? "已啟用" : "未啟用"}
          </p>
          <label>
            排程 {s.scheduler ? "開啟" : "關閉"}　盤中行情　
            <select
              disabled={!s.scheduler}
              value={s.interval}
              onChange={async (e) => {
                try {
                  await ops("interval", Number(e.target.value));
                  await q.refetch();
                } catch {
                  alert("設定失敗");
                }
              }}
            >
              {[0, 5, 10, 15, 30].map((i) => (
                <option key={i} value={i}>
                  {i ? i + " 分鐘" : "暫停"}
                </option>
              ))}
            </select>
          </label>
          <details>
            <summary>執行紀錄（台北時間）</summary>
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>工作</th>
                    <th>最近成功</th>
                    <th>最近失敗</th>
                    <th>下次重試</th>
                    <th>下次排程</th>
                  </tr>
                </thead>
                <tbody>
                  {s.jobs.map((j) => (
                    <tr key={j.name}>
                      <td>{j.name}</td>
                      <td>{date(j.success)}</td>
                      <td>
                        {date(j.failure)} {j.detail}
                      </td>
                      <td>{date(j.retry)}</td>
                      <td>{date(j.next)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <Exports />
          <BackupPanel />
        </>
      )}
    </details>
  );
}

function BackupPanel() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const list = useQuery<string[]>({
    queryKey: ["snapshots"],
    queryFn: async () => (await ops("backup", { action: "list" })).json(),
  });
  async function run(action: string, name = "") {
    setBusy(true);
    setMsg("");
    try {
      const res = await ops("backup", { action, name });
      if (action === "download") {
        const el = document.createElement("a");
        el.href = URL.createObjectURL(await res.blob());
        el.download = name;
        el.click();
        setTimeout(() => URL.revokeObjectURL(el.href), 60000);
      } else if (action === "preview") {
        const p = (await res.json()) as Record<string, number>;
        if (
          confirm(
            "版本與完整性檢查通過（" +
              p.migrations +
              " 次遷移）。持股結存 " +
              p.checkpoints +
              "、交易 " +
              p.trades +
              "、股息 " +
              p.receipts +
              " 筆。請先停止其他裝置寫入。確定備份現況並用 " +
              name +
              " 覆蓋資料庫？",
          )
        ) {
          await ops("backup", { action: "restore", name });
          location.reload();
        }
      } else await list.refetch();
    } catch {
      setMsg("未完成。請確認沒有背景作業、備份版本一致且磁碟空間足夠。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>本機 SQLite 備份與還原</summary>
      <p>
        檔案含私人資料，請妥善保管。每日自動保留 7 份，手動與還原前各保留 3
        份。還原不變更環境設定。
      </p>
      <button
        className="refresh-btn"
        disabled={busy}
        onClick={() => run("create")}
      >
        立即備份
      </button>
      <p role="status">{list.isError ? "無法讀取備份" : msg}</p>
      {list.data?.map((n) => (
        <p key={n}>
          {n.split("-")[0]}　{date(Number(n.split("-")[1]?.split(".")[0]))}　
          <button
            className="refresh-btn"
            disabled={busy}
            onClick={() => run("download", n)}
          >
            下載
          </button>
          <button
            className="refresh-btn"
            disabled={busy}
            onClick={() => run("preview", n)}
          >
            預覽還原
          </button>
        </p>
      ))}
    </details>
  );
}

function Exports() {
  async function save(excel: boolean) {
    try {
      const [p, d] = await Promise.all([
        api.getRealTrades({}),
        api.getDividendRecords({}),
      ]);
      const groups = [
        [
          "持股",
          p.positions.map((r) => [
            r.account,
            r.code,
            r.name,
            r.shares,
            r.averageCost,
          ]),
          ["帳戶", "代號", "名稱", "股數", "均價"],
        ],
        [
          "交易",
          p.trades.map((r) => [
            r.account,
            r.symbol,
            r.date,
            r.side,
            r.shares,
            r.price,
            r.feeCents / 100,
          ]),
          ["帳戶", "代號", "日期", "買賣", "股數", "價格", "手續費"],
        ],
        [
          "股息",
          d.records.map((r) => [
            r.account,
            r.symbol,
            r.exDate,
            r.payDate,
            r.units,
            r.grossAmount,
            r.netAmount,
            r.confirmed == null ? "依日期" : r.confirmed ? "確認" : "待確認",
          ]),
          ["帳戶", "代號", "除息日", "發放日", "單位", "總額", "實收", "狀態"],
        ],
      ] as const;
      const xml = (v: unknown) =>
        String(v)
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;");
      const output = excel
        ? '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' +
          groups
            .map(
              ([name, rows, head]) =>
                '<Worksheet ss:Name="' +
                name +
                '"><Table>' +
                [head, ...rows]
                  .map(
                    (row) =>
                      "<Row>" +
                      row
                        .map(
                          (v) =>
                            '<Cell><Data ss:Type="' +
                            (typeof v === "number" ? "Number" : "String") +
                            '">' +
                            xml(v) +
                            "</Data></Cell>",
                        )
                        .join("") +
                      "</Row>",
                  )
                  .join("") +
                "</Table></Worksheet>",
            )
            .join("") +
          "</Workbook>"
        : groups
            .map(([name, rows, head]) =>
              [head, ...rows]
                .map((row) =>
                  [name, ...row]
                    .map(
                      (v) =>
                        '"' +
                        (typeof v === "string" && /^\s*[=+@-]/.test(v)
                          ? "'"
                          : "") +
                        String(v).replaceAll('"', '""') +
                        '"',
                    )
                    .join(","),
                )
                .join("\r\n"),
            )
            .join("\r\n");
      const a = document.createElement("a");
      a.download = excel ? "portfolio.xml" : "portfolio.csv";
      a.href = URL.createObjectURL(
        new Blob(["\ufeff", output], {
          type: excel ? "application/xml" : "text/csv",
        }),
      );
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    } catch {
      alert("匯出失敗");
    }
  }
  return (
    <p>
      匯出持股、交易與股息　
      <button className="refresh-btn" onClick={() => save(false)}>
        CSV
      </button>
      <button className="refresh-btn" onClick={() => save(true)}>
        Excel XML
      </button>
    </p>
  );
}

platform.Maintenance = Operations;
platform.confirmReceipt = async (id, confirmed) => {
  await ops("receipt", { id, confirmed });
};
