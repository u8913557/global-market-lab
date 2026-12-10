"""Publish only validated official Taiwan market close data to the Pages stage."""

import argparse
import json
import math
from datetime import date, datetime, time
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

TWSE = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX"
TPEX = "https://www.tpex.org.tw/www/zh-tw/afterTrading/indexSummary"
PUBLISHED = "https://u8913557.github.io/global-market-lab/market-snapshot.json"


def read_json(url):
    request = Request(url, headers={"Accept": "application/json", "Cache-Control": "no-cache"})
    with urlopen(request, timeout=25) as response:
        return json.load(response)


def number(text):
    value = float(str(text).strip().replace(",", "").replace("−", "-"))
    if not math.isfinite(value):
        raise ValueError("Non-finite closing value")
    return value


def index_record(name, session, close, change):
    price = number(close)
    if price <= 0:
        raise ValueError("Closing index must be positive")
    return {"name": name, "date": session.isoformat(), "time": "收盤",
            "close": price, "changePct": number(change)}


def make_snapshot(twse, tpex, session, sector_names):
    stamp = session.strftime("%Y%m%d")
    if (twse.get("stat") != "OK" or twse.get("date") != stamp
            or tpex.get("stat") != "ok" or tpex.get("date") != stamp):
        return None

    listed = next(t for t in twse["tables"] if "價格指數(臺灣證券交易所)" in t["title"])
    listed_fields = listed["fields"]
    listed_name = listed_fields.index("指數")
    listed_close = listed_fields.index("收盤指數")
    listed_change = listed_fields.index("漲跌百分比(%)")
    main = next(row for row in listed["data"] if row[listed_name] == "發行量加權股價指數")
    sectors = {
        row[listed_name].removesuffix("類指數"): number(row[listed_change])
        for row in listed["data"]
        if row[listed_name].endswith("類指數")
        and row[listed_name].removesuffix("類指數") in sector_names
    }
    if sectors.keys() != sector_names:
        raise ValueError("Official sector report is incomplete")

    otc = next(t for t in tpex["tables"] if t["title"] == "上櫃股價指數收盤行情")
    otc_fields = otc["fields"]
    otc_name = otc_fields.index("指數")
    otc_close = otc_fields.index("收市指數")
    otc_change = otc_fields.index("漲跌幅度(%)")
    row = next(row for row in otc["data"] if row[otc_name] == "櫃買指數")
    return {
        "indices": [
            index_record("加權指數", session, main[listed_close], main[listed_change]),
            index_record("櫃買指數", session, row[otc_close], row[otc_change]),
        ],
        "sectors": {
            "date": session.isoformat(),
            "rows": [{"name": name, "changePct": change} for name, change in sorted(sectors.items())],
        },
    }


def collect(session, sector_names):
    listed_url = TWSE + "?" + urlencode({"date": session.strftime("%Y%m%d"), "type": "IND", "response": "json"})
    otc_url = TPEX + "?" + urlencode({"date": session.strftime("%Y/%m/%d"), "response": "json"})
    return make_snapshot(read_json(listed_url), read_json(otc_url), session, sector_names)


def should_publish(candidate, published):
    newest = max(
        date.fromisoformat(row["date"])
        for row in [*published["indices"], published["sectors"]]
    )
    return date.fromisoformat(candidate["sectors"]["date"]) >= newest and candidate != published


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path, help="Directory containing the Pages snapshot")
    parser.add_argument("--date", type=date.fromisoformat, help="Test the public feeds for a past session")
    parser.add_argument("--use-published", action="store_true", help="Stage the current public snapshot for an interface-only deployment")
    args = parser.parse_args()
    path = args.site / "market-snapshot.json"
    if args.use_published:
        published = read_json(PUBLISHED)
        seed = json.loads(path.read_text(encoding="utf-8-sig"))
        rows = published["sectors"]["rows"]
        if (len(rows) != 37 or {row["name"] for row in rows} != {row["name"] for row in seed["sectors"]["rows"]}
                or [row["name"] for row in published["indices"]] != [row["name"] for row in seed["indices"]]):
            raise ValueError("The deployed snapshot does not match the expected public indices and sectors")
        snapshot = {
            "indices": [
                index_record(row["name"], date.fromisoformat(row["date"]), row["close"], row["changePct"])
                for row in published["indices"]
            ],
            "sectors": {
                "date": date.fromisoformat(published["sectors"]["date"]).isoformat(),
                "rows": [{"name": row["name"], "changePct": number(row["changePct"])} for row in rows],
            },
        }
        path.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return
    now = datetime.now(ZoneInfo("Asia/Taipei"))
    session = args.date or now.date()
    if session > now.date() or (session == now.date() and now.time() < time(13, 30)):
        print("Taipei: trading session is not closed.")
        return
    if session.weekday() >= 5:
        print("Taipei: weekend. No publication.")
        return

    seed = json.loads(path.read_text(encoding="utf-8-sig"))
    sector_names = {row["name"] for row in seed["sectors"]["rows"]}
    if len(sector_names) != 37:
        raise ValueError("The public site seed must identify 37 official indices")
    candidate = collect(session, sector_names)
    if candidate is None:
        print(f"{session}: no matched closing reports; keeping the published snapshot.")
        return

    published = read_json(PUBLISHED)
    if not should_publish(candidate, published):
        print(f"{session}: published snapshot is the same or newer.")
        return
    path.write_text(json.dumps(candidate, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if not args.date:
        import os
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            output.write("publish=true\n")
    print(f"{session}: validated two official closing indices and {len(sector_names)} sector returns.")


if __name__ == "__main__":
    main()
