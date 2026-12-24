# PlayCue

A small browser game: name the song from 0.1 seconds of audio. Widen the clip if you must, because the less you needed, the more the song is worth.

Five songs a run, one from each difficulty band, scored out of 50,000.

No framework, no build step.

```
index.html      markup
styles.css      styles; colours are at the top, one ground per song
room.html/.css/.js   rooms, on top of the same styles
theme.js        song colours and widening type, shared by both pages
app.js          all the game logic, CONFIG at the top
songs.json      the catalogue, edit freely
categories.json the category index the picker reads, generated
playlists/      imported playlists, one JSON each, plus index.json
data/           inputs for the cleanup scripts (Hindi years, popularity)
scripts/add_songs.py        pull more songs in from the iTunes catalogue
scripts/import_playlist.py  import a Spotify or Apple Music playlist
scripts/clean_catalogue.py  drop covers, fill in genres, repair Hindi years
scripts/build_categories.py tag every song and rewrite categories.json
scripts/fetch_hindi_popularity.py  give the Hindi pool a popularity signal
.github/workflows/          the phone-friendly import Action
```

## Run it

```
python3 -m http.server 8000
```

Open <http://localhost:8000>. It has to be served over http, not opened as a file, because the page fetches `songs.json` and the audio.

## Adding songs

Three ways, in order of laziness:

**1. The script, by artist and title**

```
python3 scripts/add_songs.py "Daft Punk - One More Time" "M83 - Midnight City"
python3 scripts/add_songs.py --file my-songs.txt        # one "Artist - Title" per line
python3 scripts/add_songs.py --query "blinding lights"  # just look, do not add
python3 scripts/add_songs.py --popularity 85 "Radiohead - Creep"
```

It looks each one up on iTunes, keeps the 30 second preview, artwork and year, and appends to `songs.json`. Duplicates are skipped, and anything with no preview is reported rather than added. It sleeps about a second between lookups because Apple rate limits the API.

**2. By hand.** Add an object to the `songs` array:

```json
{
  "id": "any-unique-string",
  "title": "One More Time",
  "artist": "Daft Punk",
  "year": 2000,
  "genre": "dance",
  "popularity": 82,
  "artwork": "https://.../300x300bb.jpg",
  "preview": "https://.../file.m4a"
}
```

`preview` is the only required field that does real work: it has to be a direct audio URL the browser can fetch, and the browser needs CORS on it. Apple's preview URLs have it. `artwork` can be empty. `popularity` (0-100) only decides the running order: the game sorts the pool by it and takes one song from each of five equal bands, easiest first. Leave it out and the song sits in the middle.

**3. Both.** The script is a plain Python file with no dependencies, so change the `to_entry` function if you want different fields.

## Categories

A song belongs to more than one category at once: Pop, 2010s and Popular all describe the same track. Genres and decades come from the song's own `genre` and `year`, so they are never copied onto the song. `cats` holds only the tags that cannot be derived:

```json
"cats": ["popular", "classics"]
```

`categories.json` is the index the picker reads. It lists every category with its name, its group (`core`, `genre`, `era`, `theme`) and the count at the time it was built; the count on a chip is always worked out again from the pool that is loaded, never taken from the file.

To add a category, add one rule to `CORE` or `THEMES` in `scripts/build_categories.py` and rerun it. Every song is re-tagged in one pass, and nothing else needs to change.

## Cleanup and popularity

`scripts/clean_catalogue.py` is what keeps the categories honest: it drops cover acts and filler, fills in a real genre for anything that was left in `other`, moves stray Hindi songs into the Hindi pool, and repairs Hindi years that came from reissue compilations.

Hindi songs had no popularity at all (every one was written with 50), so the game could never band a Hindi run easy-to-hard. `scripts/fetch_hindi_popularity.py` fills it from a public streaming signal and stores the raw value in `data/hindi_popularity.json` so it can be audited or replaced. Popularity for Hindi is a song's position among songs of its own decade, not the whole pool: Deezer's rank follows current global streaming, so a pool-wide scale would bury every evergreen classic.

A full rebuild:

```
python3 scripts/clean_catalogue.py                       # years first
python3 scripts/fetch_hindi_popularity.py --report       # popularity, corrected decades
python3 scripts/clean_catalogue.py                       # write popularity into the pool
python3 scripts/build_categories.py                      # tags and the index
```

## Playlists

Rounds can be built from a Spotify or Apple Music playlist instead of the whole catalogue. Imported playlists live in `playlists/`, one JSON file each, listed in `playlists/index.json`. They show up as a Playlist row in Round options.

**From your phone, no laptop:** Actions tab, then "Import a playlist", then Run workflow, then paste the link. It imports the tracks, matches each one to its Apple preview, commits, and the site picks it up about a minute later.

**Locally:**

```
python3 scripts/import_playlist.py "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"
python3 scripts/import_playlist.py "https://music.apple.com/us/playlist/todays-hits/pl.f4d106fed2bd41149aaacabb233eb5eb"
python3 scripts/import_playlist.py --name "Road trip" --append "https://open.spotify.com/playlist/..."
python3 scripts/import_playlist.py --file tracks.txt --name "My list"
```

No API keys and no developer apps. A public Spotify embed page carries the track list in its `__NEXT_DATA__` JSON, and a public Apple Music playlist page carries it in `serialized-server-data`. Both are read as ordinary pages. Each track is then matched to its preview through the iTunes Search API.

Limits worth knowing: those public pages show the first 50 tracks, so longer playlists import their first 50. Tracks with no 30 second preview are skipped and listed at the end. Matching is by artist and title, so a very obscure or very new release can miss; add it by hand if it does.

## Tuning the game

Everything lives in `CONFIG` at the top of `app.js`:

| key | meaning |
| --- | --- |
| `songsPerRun` | songs in a run, default 5 |
| `minClipMs` / `maxClipMs` | 100 ms to 30,000 ms. The previews are 30 seconds, so raising `maxClipMs` gives you silence |
| `presetsMs` | the quick jump buttons |
| `topPoints` / `basePoints` | what a song is worth at the shortest and longest clip |
| `penaltyPerWrong` | what a wrong guess costs. The song keeps going either way |
| `curve` | how fast the value falls as the clip grows |
| `recentMemory` | how many recent songs to avoid re-dealing |

## How the scoring works

The score is logarithmic, the way hearing is: going from 0.1s to 1s costs far more than going from 20s to 21s. The waveform is drawn in real time, so dragging it is linear.

```
s(ms)   = ln(ms / 100) / ln(300)                  // 0 at 0.1s, 1 at 30s
worth   = max(3500, round(3500 + 6500 * (1 - s)^1.55))
score   = max(0, worth - 500 * wrongGuesses)
```

Which gives:

| clip | points |
| --- | --- |
| 0.1s | 10,000 |
| 0.5s | 7,388 |
| 1s | 6,417 |
| 3s | 5,093 |
| 10s | 4,006 |
| 30s | 3,500 |

A wrong guess costs 500 and the song carries on, so guessing blind is rarely the cheap option. Skip is zero.

## How the answer box works

It is a search-and-select, not free text. Every keystroke scores the catalogue against what you typed (exact title, title prefix, word boundary, artist, and so on) and shows the top matches. Tap one, or press Enter for the first. Titles are normalised first, so `The Weeknd` matches `Weeknd`, `Blinding Lights` matches `Blinding Lights (feat. ...)`, and ` - Remastered 2011` tails are ignored. See `scoreSong()` and `findCandidates()`.

## Leaderboard

The end of a run asks for a name and posts the score: total, the clip the run
started at, and how many wrong guesses it took. The board shows the best score
per player for the pool the run used.

Scores live in Supabase (`scores`, `blocked_words`) behind two functions, so the
browser never touches the tables:

- `submit_score(name, score, clip_ms, mistakes, songs, pool, device)` checks the
  name and the run, then stores the row. The score ceiling is
  `songs * worth_ms(clip_ms)`, the same curve as `CONFIG` above, so a score above
  what that clip could pay is refused. One post per device per 15 seconds, 20 an
  hour, enforced in the same function.
- `leaderboard(pool, limit)` returns the best row per name, ranked.

Names are folded first (NFKC, control/zero-width/bidi characters stripped,
Cyrillic and Greek lookalikes mapped to Latin, lowercased) and matched against
the word list with leetspeak folded too, so `b1tch` and `f u c k` are caught.
A flagged word is censored in place on the name that gets stored, keeping its
first two letters: `fuck` becomes `fu**`, `asshole` becomes `as*****`. Names are
2 to 16 characters.

The word list is LDNOOBW's English and Hindi lists plus a Punjabi and romanised
Hindi set, 633 entries.

## Deploying

GitHub Pages serves this repo as is, from the root of `main`. Nothing to build. Push and it is live.

## A note on the audio

Previews stream from Apple's catalogue, which the game does not host. Apple's terms describe those previews as promotional, for store content rather than entertainment, so a game like this sits outside them. Every site in this genre does the same thing and publishes a takedown page. Your call how far you want to take it. If you ever want it clean, the swap is `songs.json`: point `preview` at audio you have the rights to and nothing else changes.

The starter catalogue was assembled from publicly listed chart and streaming data, with each preview URL checked live when it was built.
