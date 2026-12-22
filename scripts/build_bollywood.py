#!/usr/bin/env python3
"""Build playlists/bollywood.json from the iTunes catalogue.

Hindi film music as its own pool. Seeds are singers, composers and era queries
so the result spans the 1960s to today; iTunes' own "Bollywood" genre keeps it
on topic and only tracks with a preview are kept.

  python3 scripts/build_bollywood.py --target 400
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from canonical_artists import canonical  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "playlists", "bollywood.json")
INDEX = os.path.join(ROOT, "playlists", "index.json")

SEARCH = "https://itunes.apple.com/search"

SEEDS = [
    # singers
    "Arijit Singh", "Shreya Ghoshal", "Kishore Kumar", "Lata Mangeshkar",
    "Mohammed Rafi", "Asha Bhosle", "Mukesh", "Sonu Nigam", "Alka Yagnik",
    "Udit Narayan", "Kumar Sanu", "Neha Kakkar", "Atif Aslam", "Sunidhi Chauhan",
    "Jubin Nautiyal", "Armaan Malik", "Kavita Krishnamurthy", "K.K.",
    "Mohit Chauhan", "Shaan", "Abhijeet", "Anuradha Paudwal", "Alisha Chinai",
    "Rahat Fateh Ali Khan", "Darshan Raval", "Sukhwinder Singh", "Hariharan",
    "Kumar Sanu 90s", "Sadhana Sargam",
    # composers
    "A.R. Rahman", "Pritam", "Amit Trivedi", "Shankar Ehsaan Loy",
    "Vishal Shekhar", "Sachin-Jigar", "Himesh Reshammiya", "Anu Malik",
    "Nadeem Shravan", "R.D. Burman", "S.D. Burman", "Shankar Jaikishan",
    "Laxmikant Pyarelal", "Kalyanji Anandji", "Bappi Lahiri", "Madan Mohan",
    "Salil Chowdhury", "C. Ramchandra", "Jatin-Lalit", "Mithoon",
    "Jeet Gannguli", "Sajid-Wajid", "Meet Bros", "Viju Shah",
    # era and mood queries
    "Bollywood classics", "Bollywood 90s hits", "Bollywood 80s songs",
    "Bollywood romantic songs", "Bollywood party songs", "Bollywood sad songs",
    "Hindi film songs", "Bollywood item songs", "Bollywood 2000s hits",
    "old Hindi film songs",
]

OK_GENRES = {"bollywood", "indian", "hindi", "filmi", "ghazal", "sufi", "devotional"}
BAD_WORDS = ("karaoke", "tribute", "made famous", "in the style of", "instrumental",
             "backing track", "cover version", "8d audio", "slowed", "reverb", "lofi",
             "lo-fi", "sped up")


def search(term, limit=200):
    q = urllib.parse.urlencode(
        {"term": term, "entity": "song", "media": "music", "limit": limit, "country": "IN"}
    )
    req = urllib.request.Request(SEARCH + "?" + q, headers={"User-Agent": "songless/1.0"})
    with urllib.request.urlopen(req, timeout=25) as res:
        return json.load(res).get("results", [])


def base_title(name):
    t = (name or "").strip()
    t = re.split(r"\s*[\(\[]\s*(from|feat\.?|with)\b", t, flags=re.I)[0]
    return t.strip()


def key_of(title, artist):
    t = re.sub(r"[^a-z0-9]+", "", base_title(title).lower())
    a = re.sub(r"[^a-z0-9]+", "", (artist or "").lower())
    return t + "|" + a


def entry(row):
    credits = [c.strip() for c in (row.get("artistName") or "").split(",") if c.strip()]
    artist = row.get("artistName", "").strip()
    primary = credits[0] if credits else artist
    return {
        "id": "it" + str(row.get("trackId")),
        "title": row.get("trackName", "").strip(),
        "artist": artist,
        "artist_key": canonical(primary),
        "year": int((row.get("releaseDate") or "0000")[:4] or 0),
        "genre": "bollywood",
        "popularity": 50,
        "artwork": (row.get("artworkUrl100") or "").replace("100x100bb", "300x300bb"),
        "preview": row.get("previewUrl") or "",
        "explicit": row.get("trackExplicitness") == "explicit",
        "explicit_source": "itunes",
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", type=int, default=400)
    ap.add_argument("--sleep", type=float, default=0.4)
    args = ap.parse_args()

    cache_dir = "/tmp/bolly_cache"
    os.makedirs(cache_dir, exist_ok=True)
    buckets = []
    for seed in SEEDS:
        cache = os.path.join(cache_dir, re.sub(r"[^a-z0-9]+", "_", seed.lower()) + ".json")
        if os.path.exists(cache):
            with open(cache, encoding="utf-8") as fh:
                buckets.append(json.load(fh))
            continue
        try:
            rows = search(seed)
        except Exception as exc:
            print(f"  ! {seed}: {exc}", flush=True)
            time.sleep(3)
            continue
        keep = []
        for row in rows:
            genre = (row.get("primaryGenreName") or "").lower()
            title = (row.get("trackName") or "")
            if not row.get("previewUrl") or not title:
                continue
            if genre not in OK_GENRES:
                continue
            if any(w in title.lower() for w in BAD_WORDS):
                continue
            keep.append(row)
        buckets.append(keep)
        with open(cache, "w", encoding="utf-8") as fh:
            json.dump(keep, fh)
        print(f"  {seed}: {len(rows)} results, {len(keep)} kept", flush=True)
        time.sleep(args.sleep)

    # round robin across seeds so one prolific singer does not fill the pool
    songs, seen, ids = [], set(), set()
    i = 0
    while len(songs) < args.target and any(i < len(b) for b in buckets):
        for b in buckets:
            if i < len(b) and len(songs) < args.target:
                row = b[i]
                k = key_of(row.get("trackName"), row.get("artistName"))
                tid = row.get("trackId")
                if k not in seen and tid not in ids:
                    seen.add(k)
                    ids.add(tid)
                    songs.append(entry(row))
        i += 1

    songs.sort(key=lambda s: (s["year"] or 0))
    payload = {
        "version": 1,
        "name": "Bollywood",
        "slug": "bollywood",
        "source": "apple",
        "source_url": "https://itunes.apple.com/search?country=IN",
        "updated": time.strftime("%Y-%m-%d"),
        "songs": songs,
    }
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=1, ensure_ascii=False)
        fh.write("\n")

    index = json.load(open(INDEX, encoding="utf-8"))
    index = [p for p in index if p.get("slug") != "bollywood"]
    index.append({
        "slug": "bollywood",
        "name": "Bollywood",
        "source": "apple",
        "count": len(songs),
        "updated": payload["updated"],
    })
    with open(INDEX, "w", encoding="utf-8") as fh:
        json.dump(index, fh, indent=1, ensure_ascii=False)
        fh.write("\n")

    years = [s["year"] for s in songs if s["year"]]
    print(f"wrote {len(songs)} songs, years {min(years)}-{max(years)}, "
          f"{len({s['artist_key'] for s in songs})} artists")


if __name__ == "__main__":
    main()
