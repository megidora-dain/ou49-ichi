#!/usr/bin/env python3
"""GTFS-JP（都営バス）から王49(route_id=116)に必要な分だけ data/o49.json に書き出す。
使い方: python tools/build_data.py [GTFS zipのパス or URL]
"""
import csv, io, json, sys, zipfile, urllib.request, datetime, pathlib

SRC = sys.argv[1] if len(sys.argv) > 1 else "https://api-public.odpt.org/api/v4/files/Toei/data/ToeiBus-GTFS.zip"
ROUTE_ID = "116"
TARGET = "王子駅前"
OUT = pathlib.Path(__file__).resolve().parent.parent / "data" / "o49.json"

raw = urllib.request.urlopen(SRC).read() if SRC.startswith("http") else open(SRC, "rb").read()
z = zipfile.ZipFile(io.BytesIO(raw))

def rows(name):
    if name not in z.namelist():
        return
    with z.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, "utf-8-sig"))

route = next((r for r in rows("routes.txt") if r["route_id"] == ROUTE_ID), None)
if not route:
    sys.exit(f"route_id={ROUTE_ID} が routes.txt にありません")
trips = {t["trip_id"]: t for t in rows("trips.txt") if t["route_id"] == ROUTE_ID}

st = {}
for r in rows("stop_times.txt"):
    if r["trip_id"] in trips:
        st.setdefault(r["trip_id"], []).append((int(r["stop_sequence"]), r["stop_id"]))

stops_all = {s["stop_id"]: s for s in rows("stops.txt")}
shape_ids = {t.get("shape_id") for t in trips.values()} - {None, ""}
shapes = {}
for r in rows("shapes.txt"):
    if r["shape_id"] in shape_ids:
        shapes.setdefault(r["shape_id"], []).append(
            (int(r["shape_pt_sequence"]), round(float(r["shape_pt_lat"]), 6), round(float(r["shape_pt_lon"]), 6)))

patterns, pkey, trip_map, used = [], {}, {}, set()
for tid, lst in st.items():
    lst.sort()  # stop_sequenceは連番と仮定せず、数値順に並べるだけ
    key = tuple(lst)
    if key not in pkey:
        sids = [s for _, s in lst]
        t = trips[tid]
        sh = shapes.get(t.get("shape_id"))
        line = [[a, b] for _, a, b in sorted(sh)] if sh else \
               [[float(stops_all[s]["stop_lat"]), float(stops_all[s]["stop_lon"])] for s in sids]
        last = stops_all[sids[-1]]["stop_name"]
        pkey[key] = len(patterns)
        patterns.append({
            "stops": sids, "seqs": [q for q, _ in lst],
            "headsign": t.get("trip_headsign") or last,
            "toTarget": TARGET in last,
            "shape": line, "shapeFromStops": not sh,
        })
        used.update(sids)
    trip_map[tid] = pkey[key]

feed = next(rows("feed_info.txt"), {}) or {}
data = {
    "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
    "feedVersion": feed.get("feed_version", ""),
    "feedEnd": feed.get("feed_end_date", ""),
    "routeId": ROUTE_ID, "routeName": route.get("route_short_name") or route.get("route_long_name"),
    "target": TARGET,
    "stops": {s: {"n": stops_all[s]["stop_name"],
                  "lat": round(float(stops_all[s]["stop_lat"]), 6),
                  "lon": round(float(stops_all[s]["stop_lon"]), 6)} for s in sorted(used)},
    "patterns": patterns, "trips": trip_map,
}
OUT.parent.mkdir(exist_ok=True)
OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), "utf-8")
print(f"{OUT}: trips={len(trip_map)} patterns={len(patterns)} "
      f"(王子駅前行き {sum(p['toTarget'] for p in patterns)}) stops={len(used)}")
