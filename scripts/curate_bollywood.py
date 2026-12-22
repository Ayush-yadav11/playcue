#!/usr/bin/env python3
"""Curate the Hindi pool: dedupe, repair years, keep only known songs.

Reads every cached iTunes seed list in /tmp/bolly_cache, keeps the original 400
as the floor, and adds an expansion song only when it is near the top of a
hits-style seed list or turns up in two or more seeds. Two cleanups on top:

  * dedupe: the same song arrives from a film seed and from three compilations,
    with and without "(From \"Chandni\")" in the title.
  * year: compilation albums carry the compilation's release date, which put
    1989 Chandni songs in 1942. The year is taken from a non-compilation
    release when one exists.

  python3 scripts/curate_bollywood.py --target 900
"""
import argparse
import json
import os
import re
import time
from collections import Counter, defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "playlists", "bollywood.json")
INDEX = os.path.join(ROOT, "playlists", "index.json")
FLOOR = "/tmp/bolly_400.json"
CACHE = "/tmp/bolly_cache"
TOP_N = 70

BAD_TITLE = re.compile(
    r"remix|re-mix|\bmix\b|flip|jhankar|trap|chillout|slowed|reverb|8d|"
    r"instrumental|karaoke|tribute|cover version|in the style of|made famous|"
    r"unplugged|a cappella|mashup|medley|non[- ]stop|dj |club mix|"
    r"re-?recorded|backing track|sped up|lofi|lo-fi", re.I)

COMP = re.compile(
    r"hits|best of|bestof|evergreen|collection|golden|greatest|essential|"
    r"jukebox|compilation|melodies|retro|the ultimate|top \d|\b100\b|\b50\b|"
    r"love songs|sad songs|party|dance|romantic|songs? of the", re.I)


def strip_title(name):
    t = name or ""
    t = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", t)
    t = re.split(r"\s+-\s+", t)[0]
    t = re.sub(r"[^a-z0-9]+", "", t.lower())
    return t


def norm_artist(artist):
    credits = [c.strip() for c in re.split(r"[,&]| feat\.? | with ", artist or "") if c.strip()]
    a = credits[0] if credits else (artist or "")
    return re.sub(r"[^a-z0-9]+", "", a.lower())


def key_of(row):
    return strip_title(row.get("trackName")) + "|" + norm_artist(row.get("artistName"))


def year_of(row):
    try:
        return int((row.get("releaseDate") or "0000")[:4] or 0)
    except ValueError:
        return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", type=int, default=930)
    ap.add_argument("--per-decade", default="25,35,50,65,60,75,85,85,50",
                    help="additions allowed per decade, 1940s..2020s")
    args = ap.parse_args()

    buckets = []
    for name in sorted(os.listdir(CACHE)):
        if not name.endswith(".json"):
            continue
        with open(os.path.join(CACHE, name), encoding="utf-8") as fh:
            rows = json.load(fh)
        if rows:
            buckets.append((name[:-5], rows))

    floor = json.load(open(FLOOR, encoding="utf-8"))["songs"]
    floor_keys = {strip_title(s["title"]) + "|" + norm_artist(s["artist"]) for s in floor}
    floor_ids = {s["id"] for s in floor}

    appearances = Counter()
    best_rank = {}
    years = defaultdict(list)
    rows_by_key = defaultdict(list)
    for seed, rows in buckets:
        seen_here = set()
        for rank, row in enumerate(rows):
            k = key_of(row)
            if not strip_title(row.get("trackName")):
                continue
            rows_by_key[k].append(row)
            years[k].append((year_of(row), row.get("collectionName") or ""))
            if k in seen_here:
                continue
            seen_here.add(k)
            appearances[k] += 1
            if k not in best_rank or rank < best_rank[k]:
                best_rank[k] = rank

    def resolve_year(k, fallback):
        cands = years.get(k) or []
        clean = [y for y, coll in cands if y and not COMP.search(coll)]
        if clean:
            counts = Counter(clean)
            top = max(counts.values())
            return min(y for y, c in counts.items() if c == top)
        plain = [y for y, _ in cands if y]
        if plain:
            return min(plain)
        return fallback

    # a song is known if Apple's own search puts it near the top of a hits list
    # twice over, or once right at the top
    candidates = []
    for k, rows in rows_by_key.items():
        if k in floor_keys:
            continue
        row = rows[0]
        if not row.get("previewUrl"):
            continue
        if any(BAD_TITLE.search(r.get("trackName") or "") for r in rows):
            continue
        if appearances[k] < 2 and best_rank.get(k, 10 ** 6) >= 40:
            continue
        candidates.append((appearances[k], best_rank.get(k, 10 ** 6), k, row))

    candidates.sort(key=lambda c: (-c[0], c[1]))
    budgets = [int(x) for x in args.per_decade.split(",")]
    decades = [1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020]

    def decade_of(year):
        if not year:
            return 2000
        d = (year // 10) * 10
        if d < 1940:
            return 1940
        return min(d, 2020)

    used = {d: 0 for d in decades}
    budget = dict(zip(decades, budgets))
    selected = []
    for app, rank, k, row in candidates:
        d = decade_of(resolve_year(k, year_of(row)))
        if used[d] >= budget[d]:
            continue
        used[d] += 1
        selected.append((app, rank, k, row))

    songs, seen = [], set()
    dropped_floor = []
    for s in floor:
        if BAD_TITLE.search(s["title"]):
            dropped_floor.append(s["title"])
            continue
        k = strip_title(s["title"]) + "|" + norm_artist(s["artist"])
        if k in seen or s["id"] in floor_ids and s["id"] in {x["id"] for x in songs}:
            continue
        seen.add(k)
        s = dict(s)
        s["year"] = resolve_year(k, s.get("year") or 0)
        songs.append(s)

    added = 0
    for app, rank, k, row in selected:
        if k in seen:
            continue
        if len(songs) >= args.target:
            break
        from build_bollywood import entry  # noqa: E402  (import here: needs sys.path set)
        e = entry(row)
        if not e["preview"] or e["id"] in {x["id"] for x in songs}:
            continue
        e["year"] = resolve_year(k, e["year"])
        seen.add(k)
        songs.append(e)
        added += 1

    songs.sort(key=lambda s: (s["year"] or 0))
    payload = json.load(open(OUT, encoding="utf-8"))
    payload["songs"] = songs
    payload["updated"] = time.strftime("%Y-%m-%d")
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=1, ensure_ascii=False)
        fh.write("\n")

    index = json.load(open(INDEX, encoding="utf-8"))
    old = next((p for p in index if p.get("slug") == "bollywood"), {})
    entry_idx = dict(old)
    entry_idx.update({"slug": "bollywood", "name": "Bollywood", "source": "apple",
                      "count": len(songs), "updated": payload["updated"]})
    entry_idx.setdefault("language", "hindi")
    entry_idx.setdefault("whole", True)
    index = [p for p in index if p.get("slug") != "bollywood"] + [entry_idx]
    with open(INDEX, "w", encoding="utf-8") as fh:
        json.dump(index, fh, indent=1, ensure_ascii=False)
        fh.write("\n")

    dec = sorted(Counter((s["year"] // 10) * 10 for s in songs if s["year"]).items())
    if dropped_floor:
        print(f"dropped {len(dropped_floor)} soundalike/remix titles from the old 400: "
              + "; ".join(dropped_floor[:6]))
    print(f"floor {len(floor)} + added {added} = {len(songs)} songs, "
          f"{len({s['artist_key'] for s in songs})} artists, "
          f"{os.path.getsize(OUT)//1024} KB")
    print("by decade:", dict(dec))
    for lo, hi, label in [(1930, 1959, "pre-1960"), (1960, 1979, "1960s-70s")]:
        sample = [s for s in songs if s["year"] and lo <= s["year"] <= hi]
        print(f"{label}: {len(sample)}")
        for s in sample[:14]:
            print(f"    {s['year']} {s['title']} — {s['artist']}")


if __name__ == "__main__":
    main()
