#!/usr/bin/env python3
"""Add a canonical artist key to songs.json (and to playlist files).

The catalogue keeps the raw billing string on each song, because that is what
the reveal screen shows. Grouping needs one key per act: "Selena Gomez" and
"Selena Gomez & The Scene" are the same artist to a player, and so are
"Drake feat. Rihanna" and "Drake".

  python3 scripts/canonical_artists.py            # rewrite songs.json
  python3 scripts/canonical_artists.py --dry-run  # just print the merges
"""
import argparse
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SONGS = os.path.join(ROOT, "songs.json")

# Acts whose name really does contain a joining word. Never split these.
PROTECT = {
    "earth, wind & fire", "simon & garfunkel", "hall & oates", "mumford & sons",
    "kool & the gang", "the mamas & the papas", "sonny & cher", "sam & dave",
    "peter, paul & mary", "crosby, stills & nash", "tears for fears",
    "florence + the machine", "marky mark and the funky bunch", "the b-52's",
    "guns n' roses", "brooks & dunn", "florida georgia line", "chase & status",
    "sly & the family stone", "ike & tina turner", "ashford & simpson",
    "captain & tennille", "nina simone", "the white stripes", "prince",
    "salt-n-pepa", "kriss kross", "womack & womack", "the isley brothers",
    "the black eyed peas", "black eyed peas", "the notorious b.i.g.",
}

# Explicit one-off mappings that rules cannot infer.
ALIASES = {
    "selena gomez & the scene": "Selena Gomez",
    "the weeknd": "The Weeknd",
    "weeknd": "The Weeknd",
}

FEAT = [" feat. ", " feat ", " ft. ", " ft ", " featuring ", " with ", " vs. ", " vs "]
BAND = [" & the ", " + the ", " and the ", " & his ", " & her "]
JOIN = [" & ", " and ", " x ", " + ", " / "]


def canonical(name):
    raw = (name or "").strip()
    low = raw.lower()
    if low in ALIASES:
        return ALIASES[low]
    if low in PROTECT:
        return raw
    for sep in FEAT:
        if sep in low:
            raw = raw[: low.index(sep)].strip()
            low = raw.lower()
    for sep in BAND:
        if sep in low:
            raw = raw[: low.index(sep)].strip()
            low = raw.lower()
    if low in PROTECT:
        return raw
    for sep in JOIN:
        if sep in low:
            head = raw[: low.index(sep)].strip()
            if head and head.lower() not in PROTECT:
                raw = head
                low = raw.lower()
    return raw.strip()


def apply(path, dry_run=False):
    data = json.load(open(path, encoding="utf-8"))
    songs = data["songs"] if isinstance(data, dict) else data
    groups = {}
    for song in songs:
        key = canonical(song.get("artist"))
        song["artist_key"] = key
        groups.setdefault(key, set()).add(song.get("artist"))
    merged = {k: sorted(v) for k, v in groups.items() if len(v) > 1}
    if not dry_run:
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=1, ensure_ascii=False)
            fh.write("\n")
    return len(songs), len(groups), merged


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    n, keys, merged = apply(SONGS, args.dry_run)
    print(f"{n} songs, {keys} artists after grouping")
    for key, raws in sorted(merged.items()):
        print(f"  {key!r} <- {raws}")
