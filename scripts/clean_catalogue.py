#!/usr/bin/env python3
"""Clean the catalogue so its categories can mean something.

Four passes, all of them derived from the data already in the repo plus the two
files in data/:

  1. Drop cover and filler entries. A name-that-song game cannot ask a player to
     guess "Braveheart" by The Grammy Awards Orchestra, and eight tracks by a
     Swedish covers act and a workout-mix "Rhythm Is a Dancer" are not songs
     anyone knows. These are the residue of loose iTunes search terms.
  2. Empty the "other" genre. 123 songs sat in it: rock, metal, Latin, country,
     gospel, EDM, hip-hop and a handful of film-score covers. Each gets a real
     genre from the map below.
  3. Move the two Hindi songs that were filed in the English catalogue into the
     Hindi pool, where they belong.
  4. Repair the Hindi years that came from reissue compilations (data/hindi_years.json)
     and write the popularity signal (data/hindi_popularity.json).

  python3 scripts/clean_catalogue.py --dry-run
  python3 scripts/clean_catalogue.py

Run order for a full rebuild: this script (years) -> fetch_hindi_popularity.py
--report (popularity uses the corrected years for its decade buckets) -> this
script again (writes popularity) -> build_categories.py.
"""
import argparse
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SONGS = os.path.join(ROOT, "songs.json")
HINDI = os.path.join(ROOT, "playlists", "bollywood.json")
YEARS = os.path.join(ROOT, "data", "hindi_years.json")
POPULARITY = os.path.join(ROOT, "data", "hindi_popularity.json")

# 1. cover acts and filler: not the record anyone knows
DROP_ARTISTS = {
    "The Grammy Awards Orchestra",
    "The Grammy Winners",
    "Hard EDM Workout",
    "Eclipse 6",
}

# 3. Hindi songs that were filed under the English catalogue
MOVE_TO_HINDI = {
    "it1218179624",   # Vijay Antony - Ichu Ichu (From "Vedi")
    "it1516503241",   # Neha Kakkar - O Saki Saki (From "Batla House")
}

# 2. where each "other" song really belongs. Genre stays the coarse bucket;
# finer distinctions belong in the category flags build_categories.py writes.
OTHER_GENRE = {
    "Nancy Adams": "alt",
    "AC/DC": "metal",
    "Blue Öyster Cult": "rock",
    "Van Halen": "rock",
    "Billy Idol & Generation X": "rock",
    "Bob Marley & The Wailers": "rnb",
    "Kenny Loggins": "rock",
    "Europe": "rock",
    "Heart": "rock",
    "Tina Turner & Eros Ramazzotti": "pop",
    "Los Lobos": "latin",
    "Jerry Lee Lewis": "rock",
    "Los Enanitos Verdes": "latin",
    "Frank Sinatra": "pop",
    "Naughty By Nature": "hiphop",
    "Big Mountain": "rnb",
    "Elton John": "pop",
    "Lil' Kim": "hiphop",
    "Nine Inch Nails": "alt",
    "Fuel": "rock",
    "P.O.D.": "rock",
    "Creed": "rock",
    "Yiruma": "classical",
    "Maroon 5": "pop",
    "Sum 41": "rock",
    "Adelaide Symphony Orchestra & Elyakum Shapirra": "classical",
    "Don Omar": "latin",
    "Daddy Yankee": "latin",
    "Allison": "alt",
    "Chubby Carrier": "rnb",
    "Rascal Flatts": "country",
    "Three Days Grace": "rock",
    "Radical Face": "alt",
    "Arcángel": "latin",
    "Ray LaMontagne": "alt",
    "David Guetta": "dance",
    "St. Vincent & Bon Iver": "alt",
    "Keith Pringle": "rnb",
    "Flux Pavilion": "dance",
    "Christina Perri": "pop",
    "Michael Bublé": "pop",
    "Hillsong UNITED & TAYA": "rnb",
    "Avicii": "dance",
    "The Weeknd": "rnb",
    "Meghan Trainor": "pop",
    "Maluma": "latin",
    "What So Not": "dance",
    "Ellie Goulding": "pop",
    "Wild Fire": "alt",
    "ZAYN & Taylor Swift": "pop",
    "Mac Miller": "hiphop",
    "Chris Jedi, J Balvin & Ozuna": "latin",
    "Gryffin & ILLENIUM": "dance",
    "Lecrae & Tori Kelly": "hiphop",
    "Dan & Bass": "dance",
    "Juice WRLD": "hiphop",
    "Bad Bunny": "latin",
    "J Balvin": "latin",
    "Kelly Clarkson & Brett Eldredge": "country",
    "Seyi Vibez": "dance",
    "Atlas Ocean": "alt",
    "Burna Boy": "dance",
    "Metro Boomin & Travis Scott": "hiphop",
    "Fuerza Regida": "latin",
    "Grupo Frontera & Bad Bunny": "latin",
    "Jenn Grant": "alt",
    "Nilo, Mc Paiva ZS & DJ Di Marques": "dance",
    "Zach Top": "country",
    "Adam Port, Stryv & Malachiii": "dance",
    "HUNTR/X, EJAE, AUDREY NUNA, REI AMI & KPop Demon Hunters Cast": "pop",
    "Sam Fender": "alt",
    "Victor Mendivil": "latin",
    "Disney & Shakira": "pop",
    "Neton Vega": "latin",
    "Manuel Turizo": "latin",
    "Bad Bunny & The Marías": "latin",
}


def load(path, default=None):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def dump(path, data):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=1)
        fh.write("\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    catalogue = load(SONGS)
    hindi = load(HINDI)
    songs = catalogue["songs"]
    pool = hindi["songs"]

    # 1. covers and filler
    kept, dropped = [], []
    for song in songs:
        if song["artist"] in DROP_ARTISTS:
            dropped.append(song)
        else:
            kept.append(song)
    songs = kept

    # 3. Hindi strays
    moved = [s for s in songs if s["id"] in MOVE_TO_HINDI]
    songs = [s for s in songs if s["id"] not in MOVE_TO_HINDI]
    known = {s["id"] for s in pool}
    for song in moved:
        song["genre"] = "bollywood"
        song["popularity"] = 50
        if song["id"] not in known:
            pool.append(song)

    # 2. empty "other"
    unmapped, retagged = [], 0
    for song in songs:
        if song.get("genre") != "other":
            continue
        target = OTHER_GENRE.get(song["artist"])
        if not target:
            unmapped.append(song)
            continue
        song["genre"] = target
        retagged += 1
    if unmapped:
        raise SystemExit(
            "no genre mapped for %d songs in 'other':\n%s"
            % (len(unmapped), "\n".join("  %s | %s - %s" % (s["id"], s["artist"], s["title"]) for s in unmapped))
        )

    # 4a. Hindi years
    years = {row["title"]: row for row in load(YEARS)["years"]}
    fixed_years, unmatched_years = 0, []
    for title, row in years.items():
        hits = [s for s in pool if s["title"] == title]
        if len(hits) != 1:
            unmatched_years.append((title, len(hits)))
            continue
        if hits[0].get("year") != row["year"]:
            hits[0]["year"] = row["year"]
            fixed_years += 1
    if unmatched_years:
        raise SystemExit("year file did not match exactly one song: %s" % unmatched_years)

    # 4b. Hindi popularity
    pop = load(POPULARITY, {"songs": {}})["songs"]
    applied_pop = 0
    for song in pool:
        row = pop.get(song["id"]) or {}
        if row.get("popularity") is None:
            continue
        if song.get("popularity") != row["popularity"]:
            song["popularity"] = row["popularity"]
            applied_pop += 1

    catalogue["version"] = 2
    catalogue["songs"] = songs
    hindi["songs"] = pool
    hindi["version"] = 2

    print("dropped %d cover/filler entries" % len(dropped))
    print("moved %d Hindi songs into the Hindi pool" % len(moved))
    print("re-tagged %d songs out of 'other' (left: %d)" % (retagged, sum(1 for s in songs if s.get("genre") == "other")))
    print("repaired %d Hindi years" % fixed_years)
    print("wrote popularity for %d Hindi songs" % applied_pop)
    print("catalogue %d, hindi %d" % (len(songs), len(pool)))

    if args.dry_run:
        print("(dry run, nothing written)")
        return
    dump(SONGS, catalogue)
    dump(HINDI, hindi)
    print("written")


if __name__ == "__main__":
    main()
