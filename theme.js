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

// Keep the suggestions on screen: scroll the field up if there is little space
// under it, then let the list fill what is left. The visual viewport is the part
// a phone keyboard leaves uncovered.
export function fitResults(list, input) {
  const WANTED = 260;
  const view = window.visualViewport;
  const top = view ? view.offsetTop : 0;
  const bottom = top + (view ? view.height : window.innerHeight);
  const space = () => bottom - input.getBoundingClientRect().bottom - 28;
  list.style.maxHeight = WANTED + 'px';
  const short = Math.min(WANTED, list.scrollHeight) - space();
  if (short > 0) {
    const spare = input.getBoundingClientRect().top - top - 12;
    window.scrollBy(0, Math.max(0, Math.min(short, spare)));
  }
  list.style.maxHeight = Math.round(Math.min(360, Math.max(88, space()))) + 'px';
}

// The row of lengths can be wider than the screen. Slide it sideways so the
// current length comes first and the longer ones follow.
export function showPreset(box) {
  const next = box.querySelector('.on') || box.querySelector('button:not(.spent)') || box.lastElementChild;
  if (next) box.scrollTo({ left: next.offsetLeft, behavior: 'smooth' });
}
