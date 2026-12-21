# -*- coding: utf-8 -*-
"""일봉 스캐너: 코스피·코스닥 전체 + 미국 S&P 500.
시세를 받아 시장별 보고서(HTML)와 목록 페이지를 reports 폴더에 저장합니다."""
import argparse
import base64
import csv
import gzip
import json
import shutil
import sys
import time
import webbrowser
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPORTS = HERE / "reports"
CACHE = HERE / "cache"

MARKETS = {
    "kospi": {"label": "코스피", "cur": "KRW"},
    "kosdaq": {"label": "코스닥", "cur": "KRW"},
    "us": {"label": "미국 주식", "cur": "USD"},
}


# ---------------------------------------------------------------- 종목 목록
def read_universe_csv(path):
    rows = []
    with open(path, encoding="utf-8-sig", newline="") as f:
        for r in csv.reader(f):
            if not r or not r[0].strip() or r[0].strip().lower() in ("code", "symbol"):
                continue
            rows.append({"code": r[0].strip(), "name": (r[1].strip() if len(r) > 1 else r[0].strip())})
    return rows


def kr_universe(min_amount):
    """코스피/코스닥 전체(보통주). 최근 거래대금이 너무 작은 종목은 받기 전에 제외합니다."""
    import FinanceDataReader as fdr
    df = fdr.StockListing("KRX")
    df = df[df["Market"].isin(["KOSPI", "KOSDAQ", "KOSDAQ GLOBAL"])].copy()
    df["Code"] = df["Code"].astype(str).str.zfill(6)
    df = df[df["Code"].str.endswith("0")]                         # 우선주 제외
    df = df[~df["Name"].astype(str).str.contains("스팩|제[0-9]+호", regex=True)]  # 스팩 제외
    total = len(df)
    if "Amount" in df.columns and df["Amount"].fillna(0).sum() > 0:
        df = df[df["Amount"].fillna(0) >= min_amount * 0.3]       # 하루 값은 들쭉날쭉해서 느슨하게
    out = {"kospi": [], "kosdaq": []}
    for _, r in df.iterrows():
        key = "kospi" if r["Market"] == "KOSPI" else "kosdaq"
        out[key].append({"code": r["Code"], "name": str(r["Name"])})
    print(f"  한국: 전체 {total}종목 중 거래대금 사전 필터 후 코스피 {len(out['kospi'])}, 코스닥 {len(out['kosdaq'])}")
    return out


def us_universe():
    p = HERE / "universe_us.csv"
    if p.exists():
        rows = read_universe_csv(p)
        return rows, f"직접 지정한 목록(universe_us.csv) {len(rows)}종목"
    import FinanceDataReader as fdr
    df = fdr.StockListing("S&P500")
    rows = [{"code": str(r["Symbol"]).replace(".", "-"), "name": str(r.get("Name", r["Symbol"]))}
            for _, r in df.iterrows()]
    return rows, f"S&P 500 {len(rows)}종목"


# ---------------------------------------------------------------- 시세 받기
def cache_path(market, code):
    return CACHE / date.today().isoformat() / market / f"{code}.json"


def fetch_one(market, item, bars, start):
    cp = cache_path(market, item["code"])
    if cp.exists():
        try:
            return json.loads(cp.read_text(encoding="utf-8")), None
        except Exception:  # noqa: BLE001
            pass
    import FinanceDataReader as fdr
    last_err = None
    for attempt in range(3):
        try:
            df = fdr.DataReader(item["code"], start)
            df = df[["Open", "High", "Low", "Close", "Volume"]].dropna()
            df = df[(df["Close"] > 0) & (df["Open"] > 0)]
            if len(df) < 60:
                return None, "봉 수 부족"
            df = df.tail(bars)
            nd = 2 if market == "us" else 0
            rows = []
            for d, (o, h, l, c, v) in zip(df.index, df.values):
                rows.append([int(d.strftime("%y%m%d")), round(float(o), nd), round(float(h), nd),
                             round(float(l), nd), round(float(c), nd), int(v)])
            rec = {**item, "bars": rows}
            cp.parent.mkdir(parents=True, exist_ok=True)
            cp.write_text(json.dumps(rec, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            return rec, None
        except Exception as e:  # noqa: BLE001
            last_err = e
            time.sleep(1.5 * (attempt + 1))
    return None, f"{type(last_err).__name__}"


def fetch_market(market, universe, bars, workers, min_value):
    label = MARKETS[market]["label"]
    start = (date.today() - timedelta(days=int(bars * 1.6) + 40)).isoformat()
    stocks, failed = [], []
    t0 = time.time()
    print(f"[{label}] {len(universe)}종목 받는 중...")
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(fetch_one, market, it, bars, start): it for it in universe}
        for k, fut in enumerate(as_completed(futs), 1):
            res, err = fut.result()
            if res:
                stocks.append(res)
            else:
                failed.append((futs[fut]["code"], futs[fut]["name"], err))
            if k % 50 == 0 or k == len(universe):
                print(f"  {label} {k}/{len(universe)} ({time.time() - t0:.0f}초)", flush=True)

    # 거래정지 등으로 마지막 날짜가 오래된 종목, 20일 평균 거래대금이 작은 종목 제외
    if stocks:
        latest = max(s["bars"][-1][0] for s in stocks)
        keep = []
        for s in stocks:
            b = s["bars"]
            if _days_between(b[-1][0], latest) > 7:
                failed.append((s["code"], s["name"], "최근 거래 없음"))
                continue
            val = sum(r[4] * r[5] for r in b[-20:]) / min(20, len(b))
            if val < min_value:
                failed.append((s["code"], s["name"], "거래대금 작음"))
                continue
            keep.append(s)
        stocks = keep
    stocks.sort(key=lambda s: s["code"])
    return stocks, failed


def _days_between(a, b):
    fa = datetime.strptime(str(a), "%y%m%d")
    fb = datetime.strptime(str(b), "%y%m%d")
    return abs((fb - fa).days)


# ---------------------------------------------------------------- 보고서
def pack(payload):
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return base64.b64encode(gzip.compress(raw, 9)).decode("ascii")


def build_market_report(market, stocks, source, failed, run_day, index_name):
    tpl = (HERE / "report_template.html").read_text(encoding="utf-8")
    eng = (HERE / "engine.js").read_text(encoding="utf-8").replace("</script", "<\\/script")
    asof = max(s["bars"][-1][0] for s in stocks)
    payload = {
        "market": market, "label": MARKETS[market]["label"], "cur": MARKETS[market]["cur"],
        "asof": "20%s-%s-%s" % (str(asof)[:2], str(asof)[2:4], str(asof)[4:6]),
        "generated": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "source": source, "index": index_name,
        "failed": [list(f) for f in failed],
        "stocks": [{"code": s["code"], "name": s["name"], "bars": s["bars"]} for s in stocks],
    }
    html = (tpl.replace("/*__ENGINE__*/", eng)
               .replace("/*__DATA__*/", 'const DATA_GZ = "' + pack(payload) + '";')
               .replace("__TITLE__", MARKETS[market]["label"]))
    REPORTS.mkdir(exist_ok=True)
    name = f"scan_{run_day}_{market}.html"
    (REPORTS / name).write_text(html, encoding="utf-8")
    return name, payload["asof"], (REPORTS / name).stat().st_size


def build_index(run_day, cards):
    tpl = (HERE / "index_template.html").read_text(encoding="utf-8")
    past = sorted({p.name[5:15] for p in REPORTS.glob("scan_????-??-??_*.html")}, reverse=True)
    past = [d for d in past if d != run_day][:30]
    data = {"day": run_day, "generated": datetime.now().strftime("%Y-%m-%d %H:%M"), "cards": cards,
            "past": [{"day": d, "files": [{"market": m, "label": MARKETS[m]["label"], "file": f"scan_{d}_{m}.html"}
                                          for m in MARKETS if (REPORTS / f"scan_{d}_{m}.html").exists()]} for d in past]}
    html = tpl.replace("/*__INDEX__*/", "const INDEX = " + json.dumps(data, ensure_ascii=False) + ";")
    name = f"scan_{run_day}.html"
    (REPORTS / name).write_text(html, encoding="utf-8")
    return name


def clean_old_cache(keep_days=3):
    if not CACHE.exists():
        return
    limit = (date.today() - timedelta(days=keep_days)).isoformat()
    for d in CACHE.iterdir():
        if d.is_dir() and d.name < limit:
            shutil.rmtree(d, ignore_errors=True)


# ---------------------------------------------------------------- 실행
def main():
    ap = argparse.ArgumentParser(description="코스피·코스닥 전체 + 미국 S&P 500 일봉 스캐너")
    ap.add_argument("--markets", default="kospi,kosdaq,us", help="받을 시장 (쉼표로 구분: kospi,kosdaq,us)")
    ap.add_argument("--bars", type=int, default=250, help="종목당 일봉 수 (기본 250, 최소 120 권장)")
    ap.add_argument("--workers", type=int, default=6, help="동시에 받는 개수 (기본 6)")
    ap.add_argument("--min-value-kr", type=float, default=5e8, help="20일 평균 거래대금 하한(원). 기본 5억")
    ap.add_argument("--min-value-us", type=float, default=2e7, help="20일 평균 거래대금 하한(달러). 기본 2천만")
    ap.add_argument("--no-open", action="store_true", help="끝나고 브라우저를 열지 않음(예약 실행용)")
    ap.add_argument("--limit", type=int, default=0, help="테스트용: 시장마다 앞의 N종목만")
    a = ap.parse_args()

    wanted = [m.strip() for m in a.markets.split(",") if m.strip() in MARKETS]
    if not wanted:
        print("--markets 에는 kospi, kosdaq, us 중 하나 이상을 쓰세요.")
        sys.exit(1)
    run_day = date.today().isoformat()
    clean_old_cache()
    REPORTS.mkdir(exist_ok=True)

    print("종목 목록을 만드는 중...")
    uni, sources = {}, {}
    if "kospi" in wanted or "kosdaq" in wanted:
        kr = kr_universe(a.min_value_kr)
        for m in ("kospi", "kosdaq"):
            if m in wanted:
                uni[m] = kr[m]
                sources[m] = f"{MARKETS[m]['label']} 보통주 전체 중 거래대금 상위(우선주·스팩 제외, 20일 평균 거래대금 {a.min_value_kr / 1e8:.0f}억원 이상)"
    if "us" in wanted:
        rows, src = us_universe()
        uni["us"] = rows
        sources["us"] = f"{src} (20일 평균 거래대금 ${a.min_value_us / 1e6:.0f}M 이상)"

    cards = []
    index_name = f"scan_{run_day}.html"
    for m in wanted:
        lst = uni[m][: a.limit] if a.limit else uni[m]
        mv = a.min_value_us if m == "us" else a.min_value_kr
        stocks, failed = fetch_market(m, lst, a.bars, a.workers, mv)
        if not stocks:
            print(f"[{MARKETS[m]['label']}] 받은 종목이 없어 건너뜁니다.")
            cards.append({"market": m, "label": MARKETS[m]["label"], "ok": False})
            continue
        name, asof, size = build_market_report(m, stocks, sources[m], failed, run_day, index_name)
        print(f"[{MARKETS[m]['label']}] {len(stocks)}종목 저장 → {name} ({size / 1e6:.1f}MB), 제외·실패 {len(failed)}종목")
        cards.append({"market": m, "label": MARKETS[m]["label"], "ok": True, "file": name, "count": len(stocks),
                      "asof": asof, "size": round(size / 1e6, 1), "source": sources[m]})
    if not any(c["ok"] for c in cards):
        print("받은 종목이 없습니다. 인터넷 연결과 설치(install.bat)를 확인하세요.")
        sys.exit(1)
    idx = build_index(run_day, cards)
    out = REPORTS / idx
    shutil.copyfile(out, REPORTS / "index.html")   # 웹(GitHub Pages) 첫 화면용 복사본
    print(f"\n완료. 목록 페이지: {out}")
    if not a.no_open:
        webbrowser.open(out.as_uri())


if __name__ == "__main__":
    main()
