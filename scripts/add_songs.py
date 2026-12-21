#!/usr/bin/env python3
"""Add songs to songs.json from the iTunes catalogue.

Usage
  python3 scripts/add_songs.py "Daft Punk - One More Time" "M83 - Midnight City"
  python3 scripts/add_songs.py --query "blinding lights"        # look up, then confirm
  python3 scripts/add_songs.py --file my-songs.txt              # one "Artist - Title" per line
  python3 scripts/add_songs.py --popularity 80 "Radiohead - Creep"

Every entry needs a 30 second preview URL, which is what the game plays.
Tracks with no preview are skipped and reported.

No dependencies. The iTunes Search API is rate limited to roughly 20 calls a
minute, so this sleeps between lookups.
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

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SONGS_PATH = os.path.join(ROOT, "songs.json")
SEARCH = "https://itunes.apple.com/search"


def normalize(text):
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def load(path):
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    if isinstance(data, list):
        return {"version": 1, "songs": data}
    data.setdefault("songs", [])
    return data


def save(path, data):
    data["updated"] = time.strftime("%Y-%m-%d")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=1, ensure_ascii=False)
        fh.write("\n")


def search(term, limit=5, country="US"):
    query = urllib.parse.urlencode(
        {"term": term, "entity": "song", "media": "music", "limit": limit, "country": country}
    )
    req = urllib.request.Request(SEARCH + "?" + query, headers={"User-Agent": "songless/1.0"})
    with urllib.request.urlopen(req, timeout=20) as res:
        payload = json.load(res)
    return payload.get("results", [])


def to_entry(row, popularity):
    artwork = (row.get("artworkUrl100") or "").replace("100x100bb", "300x300bb")
    return {
        "id": "it" + str(row.get("trackId")),
        "title": row.get("trackName", "").strip(),
        "artist": row.get("artistName", "").strip(),
        "year": int((row.get("releaseDate") or "0000")[:4] or 0),
        "genre": (row.get("primaryGenreName") or "other").lower().replace(" ", ""),
        "popularity": popularity,
        "artwork": artwork,
        "preview": row.get("previewUrl") or "",
    }


def best_match(results, want_title=None, want_artist=None):
    if not results:
        return None
    if want_title and want_artist:
        nt, na = normalize(want_title), normalize(want_artist)
        for row in results:
            if normalize(row.get("trackName")) == nt and na in normalize(row.get("artistName")):
                return row
        for row in results:
            if nt in normalize(row.get("trackName")) and na in normalize(row.get("artistName")):
                return row
    return results[0]


def main():
    ap = argparse.ArgumentParser(description="Add songs to the Songless catalogue.")
    ap.add_argument("tracks", nargs="*", help='entries like "Artist - Title"')
    ap.add_argument("--query", help="free text search, prints the matches")
    ap.add_argument("--file", help="text file, one 'Artist - Title' per line")
    ap.add_argument("--popularity", type=int, default=50, help="0-100, higher deals earlier (default 50)")
    ap.add_argument("--country", default="US", help="iTunes storefront (default US)")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    wanted = list(args.tracks)
    if args.file:
        with open(args.file, encoding="utf-8") as fh:
            wanted += [line.strip() for line in fh if line.strip() and not line.startswith("#")]
    if args.query:
        rows = search(args.query, limit=8, country=args.country)
        for i, row in enumerate(rows, 1):
            print(f"{i}. {row.get('trackName')} — {row.get('artistName')} ({(row.get('releaseDate') or '')[:4]})")
        if not rows:
            print("No matches.")
        return

    if not wanted:
        ap.print_help()
        return

    data = load(SONGS_PATH)
    songs = data["songs"]
    seen = {(normalize(s["title"]), normalize(s["artist"])) for s in songs}
    added, skipped = 0, 0

    for line in wanted:
        if " - " in line:
            artist, title = [part.strip() for part in line.split(" - ", 1)]
            term = f"{artist} {title}"
        else:
            artist, title, term = None, None, line
        try:
            rows = search(term, country=args.country)
        except Exception as exc:  # network, rate limit
            print(f"! {line}: search failed ({exc})")
            skipped += 1
            continue
        row = best_match(rows, title, artist)
        if not row:
            print(f"! {line}: no match")
            skipped += 1
            continue
        entry = to_entry(row, args.popularity)
        key = (normalize(entry["title"]), normalize(entry["artist"]))
        if key in seen:
            print(f"= {entry['artist']} — {entry['title']}: already in the catalogue")
            skipped += 1
            continue
        if not entry["preview"]:
            print(f"! {entry['artist']} — {entry['title']}: no 30s preview, skipped")
            skipped += 1
            continue
        seen.add(key)
        songs.append(entry)
        added += 1
        print(f"+ {entry['artist']} — {entry['title']} ({entry['year']})")
        time.sleep(1.2)  # be kind to the API

    if args.dry_run:
        print(f"\nDry run: would add {added}, skipped {skipped}.")
        return
    save(SONGS_PATH, data)
    print(f"\nAdded {added}, skipped {skipped}. Catalogue now {len(songs)} songs.")


if __name__ == "__main__":
    sys.exit(main())
