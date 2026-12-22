// The look of a round, shared by the solo game and rooms.
// Every song gets its own ground colour, and type is set wider the more of the
// clip is open. The colours themselves live in styles.css under [data-ground].

const GROUNDS = 5;

// ground 0 is the home colour; songs run through 1 to 5
export const groundOf = (index) => 1 + (index % GROUNDS);

export function setGround(ground) {
  document.documentElement.dataset.ground = String(ground);
  // phones tint the browser bar with this, so the colour runs to the top edge
  const meta = document.querySelector('meta[name="theme-color"]');
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  if (meta && bg) meta.content = bg;
}

// 0 at the shortest clip, 1 with the whole preview open, on the ear's log scale
export function setOpen(el, ms, minMs, maxMs) {
  const open = Math.log(Math.max(ms, minMs) / minMs) / Math.log(maxMs / minMs);
  el.style.setProperty('--open', Math.min(1, open).toFixed(3));
}

// one bar every few pixels, so the waveform reads the same on any screen width
export const barCount = (width) => Math.min(180, Math.max(48, Math.round(width / 8)));
