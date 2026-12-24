#!/usr/bin/env python3
"""Write each song's category flags and the category index the picker reads.

Two things come out of here:

  songs.json / playlists/bollywood.json   a "cats" array on every song
  categories.json                         the list of categories, grouped

A song belongs to many categories at once, the way the reference game works:
Pop, 2010s and Popular all describe the same track. Genres and decades are
already implied by the song's own genre and year, so they are not copied into
"cats"; cats holds only the flags that cannot be derived - what is popular,
what counts as a classic, what is a new hit, what belongs to the golden era.
Add a theme (anime, TV themes, movie songs) by writing one more entry in
THEMES and one more flag rule, and every song is re-tagged on the next run.

  python3 scripts/build_categories.py
"""
import json
import os
from collections import Counter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SONGS = os.path.join(ROOT, "songs.json")
HINDI = os.path.join(ROOT, "playlists", "bollywood.json")
OUT = os.path.join(ROOT, "categories.json")

GENRE_NAMES = {
    "pop": "Pop",
    "rock": "Rock",
    "alt": "Alternative",
    "hiphop": "Hip-Hop",
    "rnb": "R&B",
    "dance": "Dance / EDM",
    "country": "Country",
    "metal": "Metal",
    "latin": "Latin",
    "classical": "Classical",
    "bollywood": "Bollywood",
    "indian-pop": "Indian Pop",
    "pakistani": "Pakistani",
}

# flags a song carries beyond its genre and year
CORE = [
    ("popular", "Popular", lambda s: (s.get("popularity") or 0) >= 90),
    ("classics", "Classics", lambda s: 0 < (s.get("year") or 0) <= 1999),
    ("new-hits", "New Hits", lambda s: (s.get("year") or 0) >= 2025),
]
THEMES = [
    ("golden-era", "Golden Era",
     lambda s: s.get("genre") == "bollywood" and 0 < (s.get("year") or 0) <= 1979),
]

# Themes that come from curation rather than a rule: a song keeps the flag its
# importer gave it. Everything else is recomputed from the song's own fields.
STICKY = {"anime"}

ERA_FROM = 1950


def load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def main():
    catalogue = load(SONGS)
    hindi = load(HINDI)
    songs = catalogue["songs"]
    pool = hindi["songs"]
    everyone = songs + pool

    counts = Counter()
    for song in everyone:
        flags = [slug for slug, _, rule in CORE + THEMES if rule(song)]
        flags += [c for c in song.get("cats", []) if c in STICKY and c not in flags]
        song["cats"] = flags
        for slug in flags:
            counts[slug] += 1

    index = []

    def add(slug, name, group, count):
        index.append({"slug": slug, "name": name, "group": group, "count": count})

    for slug, name, _ in CORE:
        add(slug, name, "core", counts[slug])

    genres = Counter(s.get("genre") for s in everyone)
    for slug, name in GENRE_NAMES.items():
        if genres.get(slug):
            add(slug, name, "genre", genres[slug])

    decades = Counter()
    for song in everyone:
        year = song.get("year") or 0
        if year >= ERA_FROM:
            decades[year // 10 * 10] += 1
    for decade in sorted(decades):
        add("%ds" % decade, "%ds" % decade, "era", decades[decade])

    for slug, name, _ in THEMES:
        if counts[slug]:
            add(slug, name, "theme", counts[slug])
    for slug in STICKY:
        if counts[slug]:
            add(slug, slug.capitalize(), "theme", counts[slug])

    catalogue["version"] = 3
    hindi["version"] = 3
    for path, data in ((SONGS, catalogue), (HINDI, hindi), (OUT, {"version": 1, "categories": index})):
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=1)
            fh.write("\n")

    print("%d songs, %d categories" % (len(everyone), len(index)))
    group = None
    for row in index:
        if row["group"] != group:
            group = row["group"]
            print("\n%s" % group)
        print("  %-14s %-14s %5d" % (row["slug"], row["name"], row["count"]))


if __name__ == "__main__":
    main()
