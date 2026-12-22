#!/usr/bin/env python3
"""Collapse duplicate pool entries for the same recording.

Compilations and reissues deliver one song several times, with a qualifier
bolted on: "(with Dialogues)", "(From \"Sachaa Jhutha\")", "(2024 Remaster)",
"(Duet)". The player then sees one song offered twice.

Two entries collapse only when their titles match after the qualifiers are
stripped AND they share at least one credited artist, so "Love" by John Lennon
and "Love" by Musiq Soulchild stay separate. The plain recording is kept when
there is a choice.

  python3 scripts/dedupe_titles.py songs.json playlists/bollywood.json
"""
import json
import re
import sys

# a qualifier that turns the same recording into a second entry
QUALIFIER = re.compile(r"\([^)]*\)|\[[^\]]*\]")
JUNK = re.compile(
    r"\((cover|reprise|tribute|karaoke|instrumental|remix|with dialogues|"
    r"with narration|commentary)\)|\[(cover|reprise)\]", re.I)


def base_title(title):
    t = QUALIFIER.sub(" ", title or "")
    t = re.split(r"\s+-\s+", t)[0]
    return re.sub(r"[^a-z0-9]+", "", t.lower())


def credits(artist):
    parts = re.split(r",|&|\bfeat\.?\b|\bwith\b|\bvs\.?\b|\bx\b", artist or "", flags=re.I)
    out = set()
    for p in parts:
        n = re.sub(r"[^a-z0-9]+", "", p.lower())
        if n:
            out.add(n)
    return out


def plainness(song):
    """Lower is plainer: no qualifier at all beats one qualifier beats two."""
    return len(QUALIFIER.findall(song.get("title") or ""))


def dedupe(songs):
    parent = list(range(len(songs)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    by_title = {}
    for i, song in enumerate(songs):
        by_title.setdefault(base_title(song["title"]), []).append(i)
    for idxs in by_title.values():
        for a in range(len(idxs)):
            for b in range(a + 1, len(idxs)):
                if credits(songs[idxs[a]].get("artist")) & credits(songs[idxs[b]].get("artist")):
                    union(idxs[a], idxs[b])

    clusters = {}
    for i in range(len(songs)):
        clusters.setdefault(find(i), []).append(i)

    keep, removed = [], []
    for idxs in clusters.values():
        if len(idxs) == 1:
            keep.append(songs[idxs[0]])
            continue
        best = min(
            idxs,
            key=lambda i: (songs[i].get("_plainness", plainness(songs[i])),
                           0 if songs[i].get("streams") else 1,
                           songs[i].get("year") or 9999),
        )
        keep.append(songs[best])
        removed.extend(songs[i] for i in idxs if i != best)
    for song in keep:
        song.pop("_plainness", None)
    keep.sort(key=lambda s: (s.get("year") or 0, s.get("title") or ""))
    return keep, removed


def clean_junk_titles(songs):
    """Strip the qualifier off rather than deleting the song.

    A qualifier is only a reason to drop a copy when a plain copy exists; the
    dedupe below does that. On its own, the song keeps its place with the
    qualifier removed from the title.
    """
    cleaned = []
    for song in songs:
        title = song.get("title") or ""
        song = dict(song)
        # remember how qualified the original title was, so a copy that always
        # had "(with Dialogues)" never wins over the plain recording
        song["_plainness"] = plainness(song)
        if JUNK.search(title):
            bare = QUALIFIER.sub(" ", title)
            bare = re.sub(r"\s{2,}", " ", bare).strip(" -")
            if bare:
                song["title"] = bare
        cleaned.append(song)
    return cleaned


def main():
    for path in sys.argv[1:]:
        with open(path, encoding="utf-8") as fh:
            payload = json.load(fh)
        songs = payload["songs"] if isinstance(payload, dict) else payload
        before = len(songs)
        songs = clean_junk_titles(songs)
        songs, dupes = dedupe(songs)
        if isinstance(payload, dict):
            payload["songs"] = songs
        else:
            payload = songs
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=1, ensure_ascii=False)
            fh.write("\n")
        print(f"{path}: {before} -> {len(songs)} (collapsed {len(dupes)} duplicates)")
        for song in dupes[:6]:
            print(f"    dupe removed: {song['title']} — {song['artist']}")



if __name__ == "__main__":
    main()
