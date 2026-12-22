# Soft light: a second UI pass for Songless

A restyle of the existing screens in a softer, lighter direction. Same game, same
routes, same JavaScript. Only the visual layer changed: `styles.css`, `room.css`
and the small inline style block in `room.html`.

## The language

| | |
|---|---|
| Ground | off-white to pale lilac wash, white highlights top-left |
| Surface | white cards, 22–26px radius, one soft shadow, no hard borders |
| Accent | one indigo, `#5b5bd6`, used only for the thing you press or the number that matters |
| Ink | `#1c1c2b` headings, `#4e4e63` body, `#6f6f8a` labels |
| Type | DM Sans throughout. Labels are 10.5px, 600 weight, `0.14em` tracking. DM Mono is kept for numbers only (clip length, scores, room code) |
| Shape | pill controls, rounded fields (16px), rounded art (18px) |
| Shadow | `0 10px 30px rgba(56,58,110,.07)` at rest, `0 16px 40px rgba(56,58,110,.11)` for the focal card |

The serif display face is gone. Every heading was Playfair; the soft-light
language is all sans, so the serif token now resolves to DM Sans and headings
carry the hierarchy through weight and tracking instead.

## What changed, screen by screen

- **Start** – the three rules are now separate white cards with indigo step
  numbers, so the page reads as a stack of surfaces rather than a ruled list.
- **Setup** – the fixed action bar became a floating glass pill that sits 12px
  off the bottom edge, with the page keeping clearance under it. Segmented rows
  are a lilac tray with a white selected pill. Chips are pills; a selected chip
  is a tint, not a solid block of ink.
- **Game** – the stage is a white card with a deeper shadow, the clip value is
  sans at 46px, the play button has a wider indigo glow, and the waveform reads
  from new `--wave-*` tokens (indigo on pale lilac).
- **Reveal** – white card, album art at 18px radius with a soft drop shadow.
- **End** – the summary is a card; the score is the one large accent number.
- **Options sheet** – white panel, 28px top radius, blurred scrim.
- **Lobby / room** – same tokens, so both inherit the pass. The room stage card,
  player chips, room code and phase banner were adjusted to match.

## What was left alone

Behaviour, routing, copy, state handling, Supabase calls, the playlist import and
the waveform drawing code. `app.js`, `room.js`, `rooms.js` and `audio.js` are
untouched; the canvas only picks up the new colour tokens it already read from
CSS.

## Contrast

Labels sit at roughly 4.6:1 on the ground, body at 7:1, the accent at 5:1 on
white. The focus ring is kept on every control and softened on filled buttons so
it reads as a halo rather than a second border.
