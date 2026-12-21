#!/usr/bin/env python3
"""Import a Spotify or Apple Music playlist into Songless.

Usage
  python3 scripts/import_playlist.py "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"
  python3 scripts/import_playlist.py "https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb"
  python3 scripts/import_playlist.py --name "Road trip" --append "https://open.spotify.com/playlist/..."
  python3 scripts/import_playlist.py --file tracks.txt --name "My list"

How it reads a playlist without any API keys:
  Spotify  the public embed page, open.spotify.com/embed/playlist/<id>,
           carries the track list in its __NEXT_DATA__ JSON.
  Apple    the public playlist page carries it in the serialized-server-data
           JSON blob, section "track-list".

Both pages show the first 50 tracks. Anything longer needs the official APIs.

Each track is then matched to its 30 second Apple preview through the iTunes
Search API, which is what the game plays. No dependencies.
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from add_songs import best_match, normalize, search, to_entry  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PLAYLISTS = os.path.join(ROOT, "playlists")
INDEX = os.path.join(PLAYLISTS, "index.json")
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

GENRE_MAP = {
    "pop": "pop",
    "hiphop/rap": "hiphop", "hip-hop/rap": "hiphop", "hip hop/rap": "hiphop",
    "rap": "hiphop", "hip-hop": "hiphop",
    "alternative": "alt", "alt": "alt", "indie": "alt",
    "rock": "rock", "hard rock": "rock", "metal": "rock",
    "dance": "dance", "electronic": "dance", "house": "dance", "techno": "dance", "edm": "dance",
    "r&b/soul": "rnb", "r&b": "rnb", "soul": "rnb",
    "country": "country",
}


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"})
    with urllib.request.urlopen(req, timeout=25) as res:
        return res.read().decode("utf-8", "replace")


def json_blob(html, script_id):
    match = re.search(
        r'<script[^>]*id="' + re.escape(script_id) + r'"[^>]*>(.*?)</script>', html, re.S
    )
    if not match:
        raise ValueError(f"no {script_id} blob on the page")
    return json.loads(match.group(1))


def clean(text):
    return re.sub(r"\s+", " ", (text or "").replace("\xa0", " ")).strip()


# ---------------------------------------------------------------- spotify
def parse_spotify(url):
    match = re.search(r"playlist[/:]([A-Za-z0-9]+)", url)
    if not match:
        raise ValueError("that does not look like a Spotify playlist link")
    pid = match.group(1)
    html = get(f"https://open.spotify.com/embed/playlist/{pid}")
    data = json_blob(html, "__NEXT_DATA__")
    entity = data["props"]["pageProps"]["state"]["data"]["entity"]
    tracks = [
        {"title": clean(t.get("title")), "artist": clean(t.get("subtitle"))}
        for t in entity.get("trackList") or []
        if t.get("title")
    ]
    return clean(entity.get("name")) or f"Spotify playlist {pid}", tracks, f"https://open.spotify.com/playlist/{pid}"


# ---------------------------------------------------------------- apple music
def parse_apple(url):
    html = get(url)
    data = json_blob(html, "serialized-server-data")
    page = data["data"][0]["data"]
    sections = page.get("sections") or []
    name = "Apple Music playlist"
    for section in sections:
        if "header" in (section.get("id") or ""):
            items = section.get("items") or []
            if items and items[0].get("title"):
                name = clean(items[0]["title"])
            break
    tracks = []
    for section in sections:
        if section.get("itemKind") == "trackLockup":
            for item in section.get("items") or []:
                if item.get("title"):
                    tracks.append({"title": clean(item["title"]), "artist": clean(item.get("artistName"))})
            break
    return name, tracks, page.get("canonicalURL") or url


# ---------------------------------------------------------------- helpers
def slugify(text):
    return re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")[:48] or "playlist"


def read_lines(path):
    with open(path, encoding="utf-8") as fh:
        lines = [line.strip() for line in fh if line.strip() and not line.startswith("#")]
    tracks = []
    for line in lines:
        if " - " in line:
            artist, title = [part.strip() for part in line.split(" - ", 1)]
            tracks.append({"title": title, "artist": artist})
        else:
            tracks.append({"title": line, "artist": ""})
    return tracks


def resolve(track, popularity, country):
    """Match one playlist track to an iTunes entry with a preview."""
    artist, title = track.get("artist", ""), track.get("title", "")
    queries = []
    if artist and title:
        queries.append(f"{artist} {title}")
    queries.append(title)
    for query in queries:
        try:
            rows = search(query, limit=6, country=country)
        except Exception:
            time.sleep(2)
            continue
        row = best_match(rows, title, artist or None)
        if row and row.get("previewUrl"):
            entry = to_entry(row, popularity)
            entry["genre"] = GENRE_MAP.get(
                (row.get("primaryGenreName") or "").lower().strip(), "other"
            )
            return entry
    return None


def load_index():
    if not os.path.exists(INDEX):
        return []
    try:
        with open(INDEX, encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, list) else data.get("playlists", [])
    except Exception:
        return []


def save_index(entries):
    os.makedirs(PLAYLISTS, exist_ok=True)
    with open(INDEX, "w", encoding="utf-8") as fh:
        json.dump(entries, fh, indent=1, ensure_ascii=False)
        fh.write("\n")


def main():
    ap = argparse.ArgumentParser(description="Import a playlist into Songless.")
    ap.add_argument("url", nargs="?", help="Spotify or Apple Music playlist URL")
    ap.add_argument("--file", help="text file of 'Artist - Title' lines instead of a URL")
    ap.add_argument("--name", help="playlist name, defaults to the playlist's own name")
    ap.add_argument("--limit", type=int, default=0, help="only import the first N tracks")
    ap.add_argument("--popularity", type=int, default=50, help="0-100, default 50")
    ap.add_argument("--country", default="US", help="iTunes storefront, default US")
    ap.add_argument("--append", action="store_true", help="also add these songs to songs.json")
    ap.add_argument("--dry-run", action="store_true", help="print what would be imported")
    args = ap.parse_args()

    if not args.url and not args.file:
        ap.print_help()
        return 1

    if args.file:
        tracks = read_lines(args.file)
        name = args.name or os.path.splitext(os.path.basename(args.file))[0]
        source = "file"
        source_url = ""
    elif "spotify" in args.url:
        name, tracks, source_url = parse_spotify(args.url)
        source = "spotify"
    elif "music.apple.com" in args.url:
        name, tracks, source_url = parse_apple(args.url)
        source = "apple"
    else:
        print("Give a Spotify or Apple Music playlist URL, or use --file.")
        return 1

    if args.name:
        name = args.name
    if args.limit:
        tracks = tracks[: args.limit]
    print(f"{name}: {len(tracks)} tracks from {source}")

    if args.dry_run:
        for t in tracks:
            print(f"  {t['title']} — {t['artist']}")
        return 0

    songs, missing = [], []
    for i, track in enumerate(tracks, 1):
        entry = resolve(track, args.popularity, args.country)
        if entry:
            songs.append(entry)
            print(f"  {i:>2}/{len(tracks)} + {entry['artist']} — {entry['title']}")
        else:
            missing.append(track)
            print(f"  {i:>2}/{len(tracks)} ! no preview: {track['title']} — {track['artist']}")
        time.sleep(1.1)

    # de-duplicate inside the playlist
    seen, unique = set(), []
    for song in songs:
        key = (normalize(song["title"]), normalize(song["artist"]))
        if key in seen:
            continue
        seen.add(key)
        unique.append(song)

    slug = slugify(name)
    os.makedirs(PLAYLISTS, exist_ok=True)
    payload = {
        "version": 1,
        "name": name,
        "slug": slug,
        "source": source,
        "source_url": source_url,
        "updated": time.strftime("%Y-%m-%d"),
        "songs": unique,
    }
    with open(os.path.join(PLAYLISTS, f"{slug}.json"), "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=1, ensure_ascii=False)
        fh.write("\n")

    index = [row for row in load_index() if row.get("slug") != slug]
    index.append({"slug": slug, "name": name, "source": source, "count": len(unique), "updated": payload["updated"]})
    index.sort(key=lambda row: row["name"].lower())
    save_index(index)

    if args.append:
        songs_path = os.path.join(ROOT, "songs.json")
        with open(songs_path, encoding="utf-8") as fh:
            catalogue = json.load(fh)
        if isinstance(catalogue, list):
            catalogue = {"version": 1, "songs": catalogue}
        have = {(normalize(s["title"]), normalize(s["artist"])) for s in catalogue["songs"]}
        added = 0
        for song in unique:
            key = (normalize(song["title"]), normalize(song["artist"]))
            if key not in have:
                catalogue["songs"].append(song)
                have.add(key)
                added += 1
        catalogue["updated"] = time.strftime("%Y-%m-%d")
        with open(songs_path, "w", encoding="utf-8") as fh:
            json.dump(catalogue, fh, indent=1, ensure_ascii=False)
            fh.write("\n")
        print(f"Appended {added} to songs.json")

    print(f"\nWrote playlists/{slug}.json with {len(unique)} songs, {len(missing)} unmatched.")
    if missing:
        print("Unmatched (no 30s preview found):")
        for t in missing[:10]:
            print(f"  {t['title']} — {t['artist']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
