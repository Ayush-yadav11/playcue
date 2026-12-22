#!/usr/bin/env python3
"""Grow the Hindi pool to recognisable songs only.

The first 400 were taken round-robin off singer/composer seeds, which keeps the
eras covered but drags in album filler and deep cuts. This pass adds seeds that
point at songs people actually know (hit films, decade hits, evergreen
playlists) and then keeps an expansion song only when it is genuinely near the
top of one of those lists:

  keep  = the existing 400
        + any song in the top 70 of a hits-style seed
        + any song that shows up in two or more seeds

Same rule as the English trim, so "known" means "iTunes returns it near the top
of a list of hits", which is a search-rank signal, not a chart position.

  python3 scripts/expand_bollywood.py --sleep 1.0
"""
import argparse
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_bollywood import OUT, INDEX, entry, key_of, search, BAD_WORDS, OK_GENRES  # noqa: E402

CACHE = "/tmp/bolly_cache"

# films and era queries: the song lists of films people know
SEEDS = [
    # golden age films
    "Shree 420 songs", "Pyaasa songs", "Mughal-e-Azam songs", "Madhumati songs",
    "Guide songs", "Sangam songs", "Hum Dono songs", "Teesri Manzil songs",
    "Jewel Thief songs", "Aradhana songs", "Anand songs", "Kati Patang songs",
    "Mera Naam Joker songs", "Bobby songs", "Amar Akbar Anthony songs",
    "Kabhi Kabhie songs", "Chupke Chupke songs", "Gol Maal songs",
    "Don 1978 songs", "Sholay songs", "Deewaar songs", "Yaadon Ki Baaraat songs",
    # 80s and 90s
    "Silsila songs", "Umrao Jaan songs", "Mr India songs", "Qayamat Se Qayamat Tak songs",
    "Chandni songs", "Maine Pyar Kiya songs", "Hum Aapke Hain Koun songs",
    "Dilwale Dulhania Le Jayenge songs", "Rangeela songs", "Dil To Pagal Hai songs",
    "Kuch Kuch Hota Hai songs", "Aashiqui songs", "Saajan songs", "Baazigar songs",
    # 2000s onward
    "Lagaan songs", "Dil Chahta Hai songs", "Kal Ho Naa Ho songs", "Veer-Zaara songs",
    "Om Shanti Om songs", "Jab We Met songs", "3 Idiots songs", "Dev D songs",
    "Zindagi Na Milegi Dobara songs", "Yeh Jawaani Hai Deewani songs",
    "Bajirao Mastani songs", "Gully Boy songs", "Aashiqui 2 songs",
    "Rockstar songs", "Tamasha songs", "Barfi songs",
    # era and evergreen lists
    "Bollywood 50s hits", "Bollywood 60s hits", "Bollywood 70s hits",
    "old Bollywood hits", "Bollywood evergreen songs", "Hindi evergreen hits",
    "Kishore Kumar hits", "Lata Mangeshkar hits", "Mohammed Rafi hits",
    "Mukesh hits", "Asha Bhosle hits", "Rafi Lata duets",
    "Hindi film classic songs", "retro Bollywood songs",
]

TOP_N = 70


def fetch(seed, sleep):
    path = os.path.join(CACHE, re.sub(r"[^a-z0-9]+", "_", seed.lower()) + ".json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            return json.load(fh), True
    try:
        rows = search(seed)
    except Exception as exc:
        print(f"  ! {seed}: {exc}", flush=True)
        time.sleep(3)
        return None, False
    keep = []
    for row in rows:
        genre = (row.get("primaryGenreName") or "").lower()
        title = row.get("trackName") or ""
        if not row.get("previewUrl") or not title:
            continue
        if genre not in OK_GENRES:
            continue
        if any(w in title.lower() for w in BAD_WORDS):
            continue
        if re.search(r"\(re-?recorded\)|\[re-?recorded\]", title, re.I):
            continue
        keep.append(row)
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(keep, fh)
    print(f"  {seed}: {len(rows)} results, {len(keep)} kept", flush=True)
    time.sleep(sleep)
    return keep, False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sleep", type=float, default=1.0)
    args = ap.parse_args()

    payload = json.load(open(OUT, encoding="utf-8"))
    floor = payload["songs"]
    floor_keys = {s["id"] for s in floor}
    floor_key_pairs = {key_of(s["title"], s["artist"]) for s in floor}

    buckets = []
    for seed in SEEDS:
        rows, cached = fetch(seed, args.sleep)
        if rows:
            buckets.append(rows)
    # the seeds the first 400 came from, so ranks stay comparable
    for name in sorted(os.listdir(CACHE)):
        if name.endswith(".json"):
            with open(os.path.join(CACHE, name), encoding="utf-8") as fh:
                rows = json.load(fh)
            if rows and not any(rows is b for b in buckets):
                buckets.append(rows)

    hits, appearances = set(), {}
    for rows in buckets:
        for rank, row in enumerate(rows):
            k = key_of(row.get("trackName"), row.get("artistName"))
            appearances[k] = appearances.get(k, 0) + 1
            if rank < TOP_N:
                hits.add(k)

    songs, seen_ids, seen_keys = [], set(), set()
    for s in floor:
        if s["id"] in seen_ids:
            continue
        seen_ids.add(s["id"])
        seen_keys.add(key_of(s["title"], s["artist"]))
        songs.append(s)
    added = 0
    for rows in buckets:
        for row in rows:
            k = key_of(row.get("trackName"), row.get("artistName"))
            if k in seen_keys or row.get("trackId") in seen_ids:
                continue
            if k not in hits and appearances.get(k, 0) < 2:
                continue
            e = entry(row)
            if e["id"] in seen_ids:
                continue
            seen_ids.add(e["id"])
            seen_keys.add(k)
            songs.append(e)
            added += 1

    songs.sort(key=lambda s: (s["year"] or 0))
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
    index = [p for p in index if p.get("slug") != "bollywood"] + [entry_idx]
    with open(INDEX, "w", encoding="utf-8") as fh:
        json.dump(index, fh, indent=1, ensure_ascii=False)
        fh.write("\n")

    from collections import Counter
    dec = sorted(Counter((s["year"] // 10) * 10 for s in songs if s["year"]).items())
    print(f"floor {len(floor)} + added {added} = {len(songs)} songs, "
          f"{len({s['artist_key'] for s in songs})} artists")
    print("by decade:", dict(dec))
    pre = [s for s in songs if s["year"] and s["year"] < 1980]
    print(f"pre-1980: {len(pre)}")
    for s in pre[:15]:
        print(f"    {s['year']} {s['title']} — {s['artist']}")


if __name__ == "__main__":
    main()
