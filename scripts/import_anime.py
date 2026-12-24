#!/usr/bin/env python3
"""Build the Anime category from the series' own opening themes.

The songs are not invented and not relabelled: each series' English Wikipedia
article names its opening themes and the artist who performed them, and every
one of those is then matched to an Apple preview before it goes in the pool.

  python3 scripts/import_anime.py --probe          # show what it reads, import nothing
  python3 scripts/import_anime.py --limit 120

Matching is strict on purpose: the title must match and the artist must overlap,
because the alternative is the junk the catalogue had to be cleaned of once
already (orchestra covers, karaoke tracks, "in the style of" soundalikes).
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
SEEDS = os.path.join(ROOT, "data", "anime_seeds.json")
CACHE = os.path.join(ROOT, "data", "anime_cache")
SONGS = os.path.join(ROOT, "songs.json")
UA = {"User-Agent": "playcue-catalogue/1.0 ( catalogue@playcue.in )"}

BAD = re.compile(
    r"karaoke|tribute|orchestra|made famous|in the style of|cover|"
    r"lullaby|8-bit|8 bit|instrumental|workout|music box|piano version", re.I)
MAX_PER_SERIES = 3
JUNK_ARTIST = re.compile(r"anime news network|wikipedia|^various", re.I)


def normalize(text):
    t = unicodedata.normalize("NFKD", text or "")
    t = "".join(c for c in t if not unicodedata.combining(c)).lower()
    t = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", t)
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


def get_json(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=25) as fh:
        return json.load(fh)


# Articles whose titles differ from the series name, checked against Wikipedia
# search before being written down. Everything else is found by search.
PAGES = {
    "Demon Slayer: Kimetsu no Yaiba": "Demon Slayer: Kimetsu no Yaiba (TV series)",
    "Fullmetal Alchemist: Brotherhood": "Fullmetal Alchemist: Brotherhood",
    "Bleach": "Bleach (TV series)",
    "Steins;Gate": "Steins;Gate (TV series)",
    "Code Geass": "Code Geass",
    "Cowboy Bebop": "Cowboy Bebop",
    "Dragon Ball Z": "Dragon Ball Z",
    "Fairy Tail": "Fairy Tail (TV series)",
    "The Promised Neverland": "The Promised Neverland (TV series)",
    "Overlord": "Overlord (novel series)",
    "Clannad": "Clannad (video game)",
    "Angel Beats!": "Angel Beats!",
    "Delicious in Dungeon": "Delicious in Dungeon",
    "Psycho-Pass": "Psycho-Pass",
    "Made in Abyss": "Made in Abyss",
    "Samurai Champloo": "Samurai Champloo",
    "Yu Yu Hakusho": "YuYu Hakusho (1992 TV series)",
    "Rurouni Kenshin": "Rurouni Kenshin (1996 TV series)",
    "Detective Conan": "Case Closed (TV series)",
    "Doraemon": "Doraemon (2005 TV series)",
    "Crayon Shin-chan": "Crayon Shin-chan (TV series)",
}


def article_for(series):
    """The Wikipedia article for a series' television run, found by search.

    A search for the name alone lands on the manga, the film or a disambiguation
    page as often as on the TV series, and only the TV series article carries the
    opening themes, so prefer a candidate that says so.
    """
    q = urllib.parse.urlencode({
        "action": "query", "list": "search", "srsearch": series + " anime television series",
        "format": "json", "srlimit": "6"})
    hits = get_json("https://en.wikipedia.org/w/api.php?" + q).get("query", {}).get("search", [])
    if not hits:
        return None

    def score(title):
        low = title.lower()
        s = 0
        if "tv series" in low or "television series" in low or "(anime)" in low:
            s += 3
        if "season" in low:
            s -= 2
        if "manga" in low or "film" in low or "soundtrack" in low:
            s -= 1
        if normalize(series).split()[0] in normalize(title):
            s += 1
        return s

    return sorted(hits, key=lambda h: -score(h["title"]))[0]["title"]


def wikitext(page):
    q = urllib.parse.urlencode({
        "action": "parse", "page": page, "prop": "wikitext", "format": "json", "redirects": "1"})
    return get_json("https://en.wikipedia.org/w/api.php?" + q).get("parse", {}).get("wikitext", {}).get("*", "")


def link_text(raw):
    """[[Page|Shown]] -> Shown ; [[Page]] -> Page"""
    m = re.match(r"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]", raw.strip())
    if not m:
        return raw.strip().strip('"').strip()
    return (m.group(2) or m.group(1)).strip()


def openings(text):
    """Every (song, artist) the article credits as an opening theme."""
    out = []
    for m in re.finditer(r"[Oo]pening theme", text):
        window = text[m.start(): m.start() + 300]
        title = None
        song = re.search(r'"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]"', window)
        if song:
            title = (song.group(2) or song.group(1)).strip()
        if not title:
            quoted = re.search(r'"([^"]{2,60})"', window)
            if quoted:
                title = quoted.group(1).strip()
        artist = None
        by = re.search(r"by\s+\[\[([^\]|]+)(?:\|([^\]]+))?\]\]", window)
        if by:
            artist = (by.group(2) or by.group(1)).strip()
        else:
            plain = re.search(r"by\s+([A-Z][^.,;()\[\]]{2,50})", window)
            if plain:
                artist = plain.group(1).strip()
        if not title or not artist:
            continue
        if "{{" in title:
            lt = re.search(r"lt=([^|}]+)", title)
            title = lt.group(1).strip() if lt else ""
        if not title:
            continue
        if normalize(title) == normalize(artist):
            continue
        if JUNK_ARTIST.search(artist):
            continue
        out.append((title, artist))
    return out


MATCH_CACHE = os.path.join(ROOT, "data", "anime_match")


def itunes_cached(title, artist):
    os.makedirs(MATCH_CACHE, exist_ok=True)
    key = re.sub(r"[^a-z0-9]+", "_", (title + "|" + artist).lower())[:80]
    path = os.path.join(MATCH_CACHE, key + ".json")
    if os.path.exists(path):
        return json.load(open(path, encoding="utf-8"))
    row = itunes(title, artist)
    json.dump(row, open(path, "w", encoding="utf-8"))
    return row


def itunes(title, artist):
    for country in ("us", "jp"):
        q = urllib.parse.urlencode({
            "term": "%s %s" % (title, artist), "entity": "song",
            "limit": 8, "country": country})
        try:
            rows = get_json("https://itunes.apple.com/search?" + q).get("results", [])
        except Exception:
            rows = []
        time.sleep(1.1)
        want = normalize(title)
        mine = {w for w in normalize(artist).split() if len(w) > 2}
        for row in rows:
            if normalize(row.get("trackName")) != want:
                continue
            theirs = {w for w in normalize(row.get("artistName")).split() if len(w) > 2}
            if not (mine & theirs):
                continue
            if not row.get("previewUrl"):
                continue
            if BAD.search((row.get("trackName") or "") + " " + (row.get("artistName") or "")):
                continue
            return row
    return None


def entry(row):
    return {
        "id": "it" + str(row.get("trackId")),
        "title": (row.get("trackName") or "").strip(),
        "artist": (row.get("artistName") or "").strip(),
        "artist_key": canonical((row.get("artistName") or "").split(",")[0].strip()),
        "year": int((row.get("releaseDate") or "0000")[:4] or 0),
        "genre": "pop",
        "popularity": 50,
        "artwork": (row.get("artworkUrl100") or "").replace("100x100bb", "300x300bb"),
        "preview": row.get("previewUrl") or "",
        "explicit": row.get("trackExplicitness") == "explicit",
        "explicit_source": "itunes",
        "cats": ["anime"],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--limit", type=int, default=120)
    args = ap.parse_args()

    series = json.load(open(SEEDS, encoding="utf-8"))["series"]
    catalogue = json.load(open(SONGS, encoding="utf-8"))
    songs = catalogue["songs"]
    have_titles = {normalize(s["title"]) for s in songs}
    have_ids = {s["id"] for s in songs}
    os.makedirs(CACHE, exist_ok=True)

    found = []
    missed_series = []
    for name in series:
        slug = re.sub(r"[^a-z0-9]+", "_", name.lower())
        path = os.path.join(CACHE, slug + ".json")
        if os.path.exists(path):
            pairs = json.load(open(path, encoding="utf-8"))
        else:
            try:
                page = PAGES.get(name) or article_for(name)
                pairs = openings(wikitext(page)) if page else []
            except Exception:
                pairs = []
            json.dump(pairs, open(path, "w", encoding="utf-8"))
            time.sleep(0.3)
        if not pairs:
            missed_series.append(name)
        for title, artist in pairs[:MAX_PER_SERIES]:
            found.append((name, title, artist))

    print("series read:", len(series) - len(missed_series), "of", len(series))
    if missed_series:
        print("no themes found for:", ", ".join(missed_series))
    print("opening themes read:", len(found))
    if args.probe:
        for name, title, artist in found[:30]:
            print("   %-28s %s - %s" % (name[:28], artist[:26], title[:44]))
        return

    kept, seen = [], set()
    for i, (name, title, artist) in enumerate(found, start=1):
        if i % 25 == 0:
            print("  matched %d/%d, kept %d" % (i, len(found), len(kept)), flush=True)
        if normalize(title) in have_titles:
            continue
        row = itunes_cached(title, artist)
        if not row:
            continue
        e = entry(row)
        if e["id"] in have_ids or e["id"] in seen:
            continue
        seen.add(e["id"])
        have_titles.add(normalize(e["title"]))
        kept.append(e)
        if len(kept) >= args.limit:
            break
    print("matched with a preview:", len(kept))
    songs.extend(kept)
    catalogue["songs"] = songs
    json.dump(catalogue, open(SONGS, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    open(SONGS, "a", encoding="utf-8").write("\n")
    print("catalogue now", len(songs))


if __name__ == "__main__":
    main()
