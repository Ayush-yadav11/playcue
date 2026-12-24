#!/usr/bin/env python3
"""Give the Hindi pool a real popularity signal.

The pool was built from iTunes search results, which carry no popularity field,
so every Hindi song was written with popularity 50. A flat 50 means the game
never bands a Hindi run easy-to-hard and a "Popular" category cannot exist.

This reads a public streaming signal (Deezer's per-track rank, the number its
own charts are built on), keeps the raw value in data/hindi_popularity.json for
audit, and maps it to the 0-100 popularity the game already understands:
percentile of log(rank) inside the pool, so the pool always spreads across the
whole scale whatever the raw numbers look like.

  python3 scripts/fetch_hindi_popularity.py            # fetch what is missing
  python3 scripts/fetch_hindi_popularity.py --report    # just show the spread

Resumable: results are cached to data/hindi_popularity.json as they arrive, and
a rerun skips ids already there. Deezer's public API needs no key.
"""
import argparse
import json
from concurrent.futures import ThreadPoolExecutor
import math
import os
import re
import time
import unicodedata
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
POOL = os.path.join(ROOT, "playlists", "bollywood.json")
OUT = os.path.join(ROOT, "data", "hindi_popularity.json")
SEARCH = "https://api.deezer.com/search"


def normalize(text):
    t = unicodedata.normalize("NFKD", text or "")
    t = "".join(c for c in t if not unicodedata.combining(c)).lower()
    t = re.sub(r"\(from[^)]*\)|\([^)]*\)|\[[^\]]*\]", " ", t)
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


def load(path, default):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (FileNotFoundError, json.JSONDecodeError):
        return default


ALIAS = {"mohd": "mohammed", "md": "mohammed", "mohd": "mohammed"}


def title_key(title):
    t = normalize(title)
    return t


def artist_tokens(name):
    out = set()
    for part in re.split(r",|&|feat\.|ft\.", name or ""):
        for tok in normalize(part).split():
            if len(tok) > 2:
                out.add(ALIAS.get(tok, tok))
    return out


def lookup(song):
    """Best Deezer rank for this song, or None.

    Searches the title alone and then keeps rows whose title matches exactly:
    a query that also carries the full billing string ("Sridevi Boney Kapoor &
    Jolly Mukherjee") finds nothing, while the title alone finds the original.
    Among exact-title rows the highest rank wins, which favours the original
    over a cover.
    """
    want = title_key(song["title"])
    if not want:
        return None
    words = " ".join(song["title"].split("(")[0].split()[:8])
    url = SEARCH + "?" + urllib.parse.urlencode({"q": words, "limit": 25})
    with urllib.request.urlopen(url, timeout=20) as fh:
        rows = json.load(fh).get("data", [])
    mine = artist_tokens(song.get("artist", ""))
    best = None
    for row in rows:
        got = title_key(row.get("title", ""))
        if got != want:
            continue
        theirs = artist_tokens((row.get("artist") or {}).get("name", ""))
        if not (mine & theirs):
            continue
        rank = row.get("rank")
        if not isinstance(rank, int) or rank <= 0:
            continue
        cand = {"rank": rank, "title": row.get("title", ""),
                "artist": (row.get("artist") or {}).get("name", ""), "id": row.get("id")}
        if best is None or cand["rank"] > best["rank"]:
            best = cand
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sleep", type=float, default=0.15)
    ap.add_argument("--limit", type=int, default=0, help="stop after this many new lookups")
    ap.add_argument("--threads", type=int, default=4, help="parallel lookups")
    ap.add_argument("--retry-missing", action="store_true", help="look again at songs that found no rank")
    ap.add_argument("--report", action="store_true")
    args = ap.parse_args()

    pool = load(POOL, {"songs": []})["songs"]
    cache = load(OUT, {"source": "deezer search rank", "songs": {}})
    songs = cache.setdefault("songs", {})

    if not args.report:
        todo = [s for s in pool if s["id"] not in songs
                or (args.retry_missing and not songs[s["id"]].get("rank"))]
        if args.limit:
            todo = todo[: args.limit]
        print("to look up:", len(todo), flush=True)

        def work(song):
            time.sleep(args.sleep)
            for attempt in range(3):
                try:
                    return song, lookup(song)
                except Exception:
                    time.sleep(1.5 * (attempt + 1))
            return song, "ERROR"

        done = failed = 0
        with ThreadPoolExecutor(max_workers=max(1, args.threads)) as pool_ex:
            for song, hit in pool_ex.map(work, todo):
                done += 1
                if hit == "ERROR":
                    failed += 1          # not stored, so a rerun tries again
                    continue
                songs[song["id"]] = hit if hit else {"rank": None}
                if done % 100 == 0:
                    json.dump(cache, open(OUT, "w", encoding="utf-8"), indent=1)
                    print("fetched", done, flush=True)
        print("requests failed:", failed, flush=True)
        json.dump(cache, open(OUT, "w", encoding="utf-8"), indent=1)

    ranks = [v["rank"] for v in songs.values() if v.get("rank")]
    print("pool %d, looked up %d, with a rank %d" % (len(pool), len(songs), len(ranks)))
    if not ranks:
        return
    # Popularity is the song's position among songs of the same decade, not in
    # the whole pool. Deezer's rank follows current global streaming, so a flat
    # pool-wide scale would put every evergreen 1960s classic at the bottom and
    # every song released this year at the top. Within a decade the comparison
    # is fair: it answers "how big was this song for its time".
    by_decade = {}
    for song in pool:
        v = songs.get(song["id"]) or {}
        if not v.get("rank"):
            continue
        year = song.get("year") or 0
        by_decade.setdefault((year // 10 * 10) if year else 0, []).append(v["rank"])
    pos = {}
    for decade, values in by_decade.items():
        values.sort()
        n = len(values)
        for i, r in enumerate(values):
            pos[(decade, r)] = int(round(100 * i / max(1, n - 1)))
    for song in pool:
        v = songs.get(song["id"]) or {}
        if not v.get("rank"):
            continue
        year = song.get("year") or 0
        decade = (year // 10 * 10) if year else 0
        v["popularity"] = pos[(decade, v["rank"])]
        v["decade"] = decade
    top = sorted((s for s in pool if songs.get(s["id"], {}).get("popularity") is not None),
                 key=lambda s: -songs[s["id"]]["popularity"])[:10]
    low = sorted((s for s in pool if songs.get(s["id"], {}).get("popularity") is not None),
                 key=lambda s: songs[s["id"]]["popularity"])[:10]
    print("\nhighest:")
    for s in top:
        print("  %3d  %s - %s" % (songs[s["id"]]["popularity"], s["artist"][:28], s["title"][:44]))
    print("\nlowest:")
    for s in low:
        print("  %3d  %s - %s" % (songs[s["id"]]["popularity"], s["artist"][:28], s["title"][:44]))
    json.dump(cache, open(OUT, "w", encoding="utf-8"), indent=1)


if __name__ == "__main__":
    main()
