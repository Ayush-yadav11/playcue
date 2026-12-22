#!/usr/bin/env python3
"""Cut the long tail out of the catalogue, keeping songs people can name.

The rule, stated plainly: a song added by the expansion stays only if it showed
up in the first 70 results of one of the hits-style seed queries ("top hits",
"90s hits", "rock classics" and so on), or appeared in two or more of them.
Deep cuts that only surfaced 150th in one artist's catalogue are dropped. The
original curated 500 are kept regardless: they are known-good.

  python3 scripts/trim_catalogue.py
"""
import glob
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SONGS = os.path.join(ROOT, "songs.json")
CACHE = "/tmp/catalogue_cache"

GENRE_SEEDS = {
    "top hits", "pop hits", "rock classics", "hip hop hits", "r&b hits",
    "dance hits", "country hits", "80s hits", "90s hits", "2000s hits",
    "2010s hits", "indie hits", "alternative rock hits", "party songs",
    "love songs", "summer hits", "one hit wonders", "grammy winners",
}
TOP_N = 70


def main():
    data = json.load(open(SONGS, encoding="utf-8"))
    songs = data["songs"]

    # where each song showed up in the hits-style queries, and how high
    best = {}
    seen_in = {}
    for path in glob.glob(os.path.join(CACHE, "*.json")):
        seed = os.path.basename(path)[:-5].replace("_", " ")
        rows = json.load(open(path, encoding="utf-8"))
        for item in rows:
            row = item.get("row") or {}
            sid = row.get("id")
            if not sid:
                continue
            rank = item.get("rank", 999)
            if seed in GENRE_SEEDS:
                seen_in.setdefault(sid, set()).add(seed)
                if sid not in best or rank < best[sid]:
                    best[sid] = rank

    # soundalike versions are not the song anyone knows
    BAD = ("rerecorded", "re-recorded", "re recorded", "karaoke", "tribute",
           "made famous", "in the style of", "cover version", "live at",
           "live from", "(live)", "[live]", "instrumental")
    kept, dropped = [], 0
    for song in songs:
        curated = "streams" in song          # the original 500
        if curated:
            kept.append(song)
            continue
        title = (song.get("title") or "").lower()
        if any(b in title for b in BAD):
            dropped += 1
            continue
        rank = best.get(song["id"])
        hits = len(seen_in.get(song["id"], ()))
        if (rank is not None and rank < TOP_N) or hits >= 2:
            kept.append(song)
        else:
            dropped += 1

    kept.sort(key=lambda s: (s.get("year") or 0, s["title"]))
    with open(SONGS, "w", encoding="utf-8") as fh:
        json.dump({"version": 1, "songs": kept}, fh, indent=1, ensure_ascii=False)
        fh.write("\n")

    decades = {}
    for song in kept:
        y = song.get("year") or 0
        decades[(y // 10) * 10] = decades.get((y // 10) * 10, 0) + 1
    size = os.path.getsize(SONGS)
    print(f"kept {len(kept)}, dropped {dropped}, {size/1024:.0f} KB, "
          f"{len({s.get('artist_key') or s['artist'] for s in kept})} artists")
    print("by decade:", dict(sorted(decades.items())))
    old = [s for s in kept if 1955 <= (s.get("year") or 0) < 1980]
    print(f"pre-1980 songs: {len(old)}")
    for s in old[:8]:
        print("   ", s["year"], s["title"], "—", s["artist"])


if __name__ == "__main__":
    main()
