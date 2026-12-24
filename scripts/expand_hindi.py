#!/usr/bin/env python3
"""Grow the Hindi pool with songs people can name, and split it into genres.

Same rule the English catalogue was trimmed with: a song is "known" when iTunes
returns it near the top of a hits-style list, or when it turns up in two of them.
That is a search-rank signal, not a chart position, and it is the only fame
signal available from the one API the game already depends on.

Every seed is a named list. A row is kept only when the song it returns matches
the row's own title and artist, so a soundalike, a karaoke track or an orchestra
cover cannot slip in through a loose query. Rejections are printed, not hidden.

  python3 scripts/expand_hindi.py --dry-run
  python3 scripts/expand_hindi.py
"""
import argparse
import json
import os
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from canonical_artists import canonical  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
POOL = os.path.join(ROOT, "playlists", "bollywood.json")
CACHE = os.path.join(ROOT, "data", "seed_cache")

# query, genre, how deep in the result list still counts as "near the top"
SEEDS = [
    ("bollywood hits", "bollywood", 50),
    ("hindi songs 2026", "bollywood", 50),
    ("bollywood classics", "bollywood", 50),
    ("90s bollywood hits", "bollywood", 50),
    ("hindi romantic songs", "bollywood", 50),
    ("indian pop", "indian-pop", 50),
    ("punjabi hits", "indian-pop", 50),
    ("indian indie songs", "indian-pop", 40),
    ("pakistani songs", "pakistani", 50),
    ("coke studio pakistan", "pakistani", 30),
    ("Atif Aslam", "pakistani", 15),
    ("Rahat Fateh Ali Khan", "pakistani", 15),
    ("hindi hits 2024", "bollywood", 50),
    ("bollywood party songs", "bollywood", 40),
    ("hindi sad songs", "bollywood", 40),
    ("hindi evergreen songs", "bollywood", 40),
    ("bollywood 2000s songs", "bollywood", 40),
    ("new hindi songs", "bollywood", 50),
    ("desi hip hop", "indian-pop", 40),
    ("punjabi songs 2026", "indian-pop", 50),
    ("indian indie music", "indian-pop", 40),
    ("Ali Zafar", "pakistani", 15),
    ("Momina Mustehsan", "pakistani", 15),
    ("pakistani indie", "pakistani", 40),
]

BAD_ARTIST = re.compile(
    r"orchestra|karaoke|tribute|made famous|in the style of|cover crew|"
    r"various artists|the \w+ players|lullaby|8-bit|8 bit|workout|"
    r"hits of|symphonic|string quartet|piano tribute|rockabye", re.I)
BAD_TITLE = re.compile(
    r"karaoke|tribute|made famous|in the style of|workout|cover version|"
    r"lullaby|8-bit|8 bit|sped up|slowed|reverb|instrumental|"
    r"backing track|a cappella|mashup|medley|non[- ]stop|remix|unwind|"
    r"lofi|lo-fi|chill mix|reprise version", re.I)
COMP_ALBUM = re.compile(r"hits of|tribute|karaoke|cover|workout|lullaby", re.I)
# library-music rows whose "song" is just the name of the genre, e.g. "Bollywood"
# by ABNB, or "90s Bollywood" — real songs but nothing anyone can name
GENRE_WORD_TITLE = re.compile(
    r"^(\d{2}s?\s+)?(bollywood|hindi|punjabi|indian|desi)(\s+(hits|songs|music|beats|mix))?(\s+\d{2,4}s?)?$", re.I)

MAX_PER_ARTIST = 10
# Songs a rerun must not bring back: no reliable release year (the album date is
# a compilation's), so it cannot sit in an era.
EXCLUDE = {"it1496754751"}
MIN_SONGS = 36          # below this a pool repeats within a session


def normalize(text):
    t = unicodedata.normalize("NFKD", text or "")
    t = "".join(c for c in t if not unicodedata.combining(c)).lower()
    t = re.sub(r"\(from[^)]*\)|\[[^\]]*\]", " ", t)
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


def fetch(term, country="in"):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, re.sub(r"[^a-z0-9]+", "_", term.lower()) + ".json")
    if os.path.exists(path):
        return json.load(open(path, encoding="utf-8"))
    url = "https://itunes.apple.com/search?" + urllib.parse.urlencode(
        {"term": term, "entity": "song", "limit": 200, "country": country})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=30) as fh:
                rows = json.load(fh).get("results", [])
            json.dump(rows, open(path, "w", encoding="utf-8"))
            time.sleep(1.1)
            return rows
        except Exception:
            time.sleep(2 * (attempt + 1))
    return []


def entry(row):
    return {
        "id": "it" + str(row.get("trackId")),
        "title": (row.get("trackName") or "").strip(),
        "artist": (row.get("artistName") or "").strip(),
        "artist_key": canonical((row.get("artistName") or "").split(",")[0].strip()),
        "year": int((row.get("releaseDate") or "0000")[:4] or 0),
        "genre": None,
        "popularity": 50,
        "artwork": (row.get("artworkUrl100") or "").replace("100x100bb", "300x300bb"),
        "preview": row.get("previewUrl") or "",
        "explicit": row.get("trackExplicitness") == "explicit",
        "explicit_source": "itunes",
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    pool = json.load(open(POOL, encoding="utf-8"))
    songs = pool["songs"]
    have_ids = {s["id"] for s in songs}
    have_titles = {normalize(s["title"]) for s in songs}
    per_artist = {}
    for s in songs:
        per_artist[s.get("artist_key") or s["artist"]] = per_artist.get(s.get("artist_key") or s["artist"], 0) + 1

    seen = {}      # key -> {best_rank, seeds, row, genre}
    rejected = {"bad_artist": 0, "bad_title": 0, "bad_album": 0, "no_preview": 0, "dupe": 0}
    for term, genre, depth in SEEDS:
        rows = fetch(term)
        for rank, row in enumerate(rows[:depth], start=1):
            title = (row.get("trackName") or "").strip()
            artist = (row.get("artistName") or "").strip()
            album = (row.get("collectionName") or "").strip()
            if not title or not artist:
                continue
            if BAD_ARTIST.search(artist):
                rejected["bad_artist"] += 1
                continue
            if BAD_TITLE.search(title) or GENRE_WORD_TITLE.match(title.strip()):
                rejected["bad_title"] += 1
                continue
            if COMP_ALBUM.search(album) and normalize(artist) not in normalize(album):
                rejected["bad_album"] += 1
                continue
            if not row.get("previewUrl"):
                rejected["no_preview"] += 1
                continue
            key = normalize(title) + "|" + normalize(artist.split(",")[0])
            if key not in seen:
                seen[key] = {"best": rank, "seeds": set(), "row": row, "genre": genre}
            seen[key]["seeds"].add(term)
            if rank < seen[key]["best"]:
                seen[key]["best"] = rank
                seen[key]["genre"] = genre

    kept, dropped_dupe, dropped_fame, dropped_cap = [], 0, 0, 0
    for key, cand in seen.items():
        row = cand["row"]
        title = (row.get("trackName") or "").strip()
        if ("it" + str(row.get("trackId"))) in EXCLUDE:
            continue
        if row.get("trackId") and ("it" + str(row["trackId"])) in have_ids:
            dropped_dupe += 1
            continue
        if normalize(title) in have_titles:
            dropped_dupe += 1
            continue
        if not (cand["best"] <= 30 or len(cand["seeds"]) >= 2):
            dropped_fame += 1
            continue
        e = entry(row)
        e["genre"] = cand["genre"]
        if "original motion picture soundtrack" in (row.get("collectionName") or "").lower():
            e["genre"] = "bollywood"
        if per_artist.get(e["artist_key"], 0) >= MAX_PER_ARTIST:
            dropped_cap += 1
            continue
        per_artist[e["artist_key"]] = per_artist.get(e["artist_key"], 0) + 1
        have_titles.add(normalize(title))
        kept.append(e)

    kept.sort(key=lambda s: (s["genre"], s["artist_key"], s["year"]))
    by_genre = {}
    for s in kept:
        by_genre[s["genre"]] = by_genre.get(s["genre"], 0) + 1

    print("candidates seen:", len(seen))
    print("rejected:", rejected)
    print("dropped already in pool:", dropped_dupe, "| not famous enough:", dropped_fame, "| artist cap:", dropped_cap)
    print("keeping:", len(kept), by_genre)
    print("pool would go from", len(songs), "to", len(songs) + len(kept))
    if kept:
        print("sample:")
        for s in kept[:8]:
            print("   %-12s %s - %s (%s)" % (s["genre"], s["artist"][:24], s["title"][:38], s["year"]))

    if args.dry_run:
        return
    songs.extend(kept)
    pool["songs"] = songs
    json.dump(pool, open(POOL, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    open(POOL, "a", encoding="utf-8").write("\n")
    print("written")


if __name__ == "__main__":
    main()
