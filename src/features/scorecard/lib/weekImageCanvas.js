// Draws the picture of one scorecard week (lib/weekImage.js says what it
// holds) on a canvas, and hands it over as a PNG. Drawn by hand, with no
// library and nothing of the page captured: the picture is always the light
// look, whatever theme the person works in, since it is made to be pasted in
// an email or a chat — and it reads the same on any screen.
//
// The colours are the light theme's own tokens (index.css) and the faces the
// app's own stacks, so it reads as a piece of the PIM.

const SANS = '"Futura", "Futura PT", "Jost", system-ui, sans-serif';
const DISPLAY = '"Century Gothic", "Jost", system-ui, sans-serif';
const font = (weight, size, family = SANS, style = '') => `${style ? `${style} ` : ''}${weight} ${size}px ${family}`;

const C = {
  page: '#ffffff',
  ink: '#0c0c0c',
  muted: '#474747',
  faint: '#919191',
  line: '#e5e5e5',
  border: '#d8d8d8',
  band: '#f2f2f2',
  head: '#fafafa',
  primary: '#8b0000',
  weekBox: '#f5e0e0',
  weekInk: '#4a0000',
  on: '#2e6e4e',
  onTint: '#e6f1e9',
  onPill: '#dcebe0',
  onPillInk: '#1b4332',
  off: '#b71c1c',
  offTint: '#fde6e4',
  offPill: '#fdd9d7',
  offPillInk: '#410002',
  nonePill: '#ebebeb',
  soFarPill: '#e5dcd3',
  soFarInk: '#2d251e',
};

// The picture's own measures, in CSS pixels (it is drawn at twice that).
const W = 720;
const PAD = 40;
const BAR = 6; // the brand's line across the top
const BOX_H = 62; // the week's box
const PILL_H = 26;
const HEAD_H = 36;
const BAND_H = 30;
const ROW_H = 34;
const VALUE_W = 140;
const TARGET_W = 120;
const TABLE_W = W - PAD * 2;
const NOTE_LINE = 19;
const NOTE_GAP = 8; // between two blocks of a note

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

function spaced(ctx, px) {
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${px}px`;
}

/** `text` cut to `max` pixels with an ellipsis (the font is the context's own). */
function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid).trimEnd()}…`).width <= max) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo).trimEnd()}…`;
}

/** One paragraph broken into lines of at most `max` pixels; a word longer than a line is cut. */
function wrap(ctx, text, max) {
  const lines = [];
  let line = '';
  for (let word of text.trim().split(/\s+/)) {
    while (ctx.measureText(word).width > max) {
      let n = word.length - 1;
      while (n > 1 && ctx.measureText(word.slice(0, n)).width > max) n -= 1;
      if (line) { lines.push(line); line = ''; }
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > max) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * A note as the lines it is drawn in. A note the PIM writes in blocks (a blank
 * line between them) gets each block's first line in bold and a gap before it,
 * as the note's own dialog shows it.
 */
function noteLines(ctx, text, max) {
  const blocks = text.split(/\n\s*\n/).map((b) => b.split('\n').filter((l) => l.trim())).filter((b) => b.length);
  const out = [];
  blocks.forEach((block, b) => {
    block.forEach((raw, i) => {
      const bold = blocks.length > 1 && block.length > 1 && i === 0;
      ctx.font = font(bold ? 600 : 400, 13);
      wrap(ctx, raw, max).forEach((line, k) => out.push({ text: line, bold, gap: b > 0 && i === 0 && k === 0 }));
    });
  });
  return out;
}

const noteHeight = (lines) => 14 + 18 + 4 + lines.reduce((h, l) => h + NOTE_LINE + (l.gap ? NOTE_GAP : 0), 0) + 12;

// A counter's little mark, drawn (the faces have no check or cross of their own).
function mark(ctx, kind, x, y, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (kind === 'on') { ctx.moveTo(x, y + 0.5); ctx.lineTo(x + 3.2, y + 3.6); ctx.lineTo(x + 9, y - 3.2); }
  else if (kind === 'off') { ctx.moveTo(x + 1, y - 3.5); ctx.lineTo(x + 8, y + 3.5); ctx.moveTo(x + 8, y - 3.5); ctx.lineTo(x + 1, y + 3.5); }
  else { ctx.moveTo(x + 1, y); ctx.lineTo(x + 8, y); }
  ctx.stroke();
  ctx.restore();
}

/** Everything is drawn here; called once to measure (on a 1 × 1 canvas) and once for real. Returns the picture's height. */
function paint(ctx, model) {
  const { title, tag, period, running, summary, groups } = model;
  const right = W - PAD;

  // What each note takes, before anything is drawn: the table's height depends on it.
  const notes = new Map();
  for (const g of groups) for (const n of g.notes) notes.set(n, noteLines(ctx, n.text, TABLE_W - 32));
  const tableH = HEAD_H + groups.reduce((h, g) => h + BAND_H + g.rows.length * ROW_H + g.notes.reduce((s, n) => s + noteHeight(notes.get(n)), 0), 0);
  const top = BAR + 34;
  const pillsTop = top + BOX_H + 22;
  const tableTop = pillsTop + PILL_H + 20;
  const height = tableTop + tableH + 22 + 14 + 26;

  ctx.fillStyle = C.page;
  ctx.fillRect(0, 0, W, height);
  ctx.fillStyle = C.primary;
  ctx.fillRect(0, 0, W, BAR);

  // The week, on the right: its tag and the days its numbers are of.
  ctx.textBaseline = 'alphabetic';
  ctx.font = font(600, 26, DISPLAY);
  const tagW = ctx.measureText(tag).width;
  ctx.font = font(500, 12.5);
  const days = running ? `${period} · so far` : period;
  const boxW = Math.ceil(Math.max(tagW, ctx.measureText(days).width)) + 36;
  roundRect(ctx, right - boxW, top, boxW, BOX_H, 14);
  ctx.fillStyle = C.weekBox;
  ctx.fill();
  ctx.fillStyle = C.weekInk;
  ctx.textAlign = 'right';
  ctx.font = font(600, 26, DISPLAY);
  ctx.fillText(tag, right - 18, top + 31);
  ctx.font = font(500, 12.5);
  ctx.fillText(days, right - 18, top + 50);

  // The tab, on the left.
  ctx.textAlign = 'left';
  ctx.fillStyle = C.primary;
  ctx.font = font(600, 11);
  spaced(ctx, 1.4);
  ctx.fillText('EOS SCORECARD', PAD, top + 13);
  spaced(ctx, 0);
  // "BB&B / Overstock · USA": the tab in ink, its country after a dot, quieter.
  const [name, ...rest] = title.split(' · ');
  const place = rest.join(' · ');
  const room = right - boxW - 24 - PAD;
  const DOT = 26; // the room the dot takes between the two
  let size = 28;
  const wide = () => { ctx.font = font(500, size, DISPLAY); return ctx.measureText(name).width + (place ? DOT + ctx.measureText(place).width : 0); };
  while (size > 18 && wide() > room) size -= 1;
  ctx.font = font(500, size, DISPLAY);
  ctx.fillStyle = C.ink;
  const shownName = fit(ctx, name, place ? Math.max(120, room - DOT - ctx.measureText(place).width) : room);
  ctx.fillText(shownName, PAD, top + 49);
  if (place) {
    const after = PAD + ctx.measureText(shownName).width;
    ctx.fillStyle = C.faint;
    ctx.beginPath();
    ctx.arc(after + DOT / 2, top + 49 - size * 0.32, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = C.muted;
    ctx.fillText(place, after + DOT, top + 49);
  }

  // The week's counters.
  ctx.textBaseline = 'middle';
  const mid = pillsTop + PILL_H / 2 + 0.5;
  let x = PAD;
  ctx.font = font(400, 13.5);
  ctx.fillStyle = C.muted;
  const filled = `${summary.filled} of ${summary.total} filled${running ? ' so far' : ''}`;
  ctx.fillText(filled, x, mid);
  x += ctx.measureText(filled).width + 14;
  const pills = running
    ? [{ text: 'Week in progress', bg: C.soFarPill, ink: C.soFarInk }]
    : [
      { kind: 'on', text: `${summary.on} on target`, bg: C.onPill, ink: C.onPillInk, n: summary.on },
      { kind: 'off', text: `${summary.off} off target`, bg: C.offPill, ink: C.offPillInk, n: summary.off },
      { kind: 'none', text: `${summary.none} without a target`, bg: C.nonePill, ink: C.muted, n: summary.none },
    ].filter((p) => p.n > 0);
  ctx.font = font(500, 12.5);
  for (const p of pills) {
    const w = ctx.measureText(p.text).width + 24 + (p.kind ? 15 : 0);
    roundRect(ctx, x, pillsTop, w, PILL_H, PILL_H / 2);
    ctx.fillStyle = p.bg;
    ctx.fill();
    if (p.kind) mark(ctx, p.kind, x + 11, mid - 0.5, p.ink);
    ctx.fillStyle = p.ink;
    ctx.fillText(p.text, x + 12 + (p.kind ? 15 : 0), mid);
    x += w + 8;
  }

  // The table: measurable, target, the week's number.
  const valueLeft = right - VALUE_W;
  const targetRight = valueLeft - 14;
  const nameMax = TABLE_W - VALUE_W - TARGET_W - 16 - 12;
  ctx.save();
  roundRect(ctx, PAD, tableTop, TABLE_W, tableH, 14);
  ctx.clip();
  ctx.fillStyle = C.page;
  ctx.fillRect(PAD, tableTop, TABLE_W, tableH);
  const rule = (at) => { ctx.fillStyle = C.line; ctx.fillRect(PAD, at - 1, TABLE_W, 1); };

  let y = tableTop;
  ctx.fillStyle = C.head;
  ctx.fillRect(PAD, y, TABLE_W, HEAD_H);
  ctx.fillStyle = C.weekBox;
  ctx.fillRect(valueLeft, y, VALUE_W, HEAD_H);
  ctx.font = font(500, 12.5);
  ctx.fillStyle = C.muted;
  ctx.textAlign = 'left';
  ctx.fillText('Measurable', PAD + 16, y + HEAD_H / 2 + 0.5);
  ctx.textAlign = 'right';
  ctx.fillText('Target', targetRight, y + HEAD_H / 2 + 0.5);
  ctx.font = font(600, 12.5);
  ctx.fillStyle = C.weekInk;
  ctx.fillText(tag, right - 16, y + HEAD_H / 2 + 0.5);
  y += HEAD_H;
  ctx.fillStyle = C.border;
  ctx.fillRect(PAD, y - 1, TABLE_W, 1);

  for (const g of groups) {
    ctx.fillStyle = C.band;
    ctx.fillRect(PAD, y, TABLE_W, BAND_H);
    ctx.textAlign = 'left';
    ctx.font = font(500, 11);
    ctx.fillStyle = C.muted;
    spaced(ctx, 0.9);
    ctx.fillText(g.label.toUpperCase(), PAD + 16, y + BAND_H / 2 + 1);
    spaced(ctx, 0);
    y += BAND_H;
    rule(y);

    for (const r of g.rows) {
      const center = y + ROW_H / 2 + 0.5;
      if (r.status) {
        ctx.fillStyle = r.status === 'on' ? C.onTint : C.offTint;
        ctx.fillRect(valueLeft, y, VALUE_W, ROW_H - 1);
      }
      ctx.textAlign = 'left';
      ctx.font = font(r.strong ? 600 : 400, 14);
      ctx.fillStyle = C.ink;
      ctx.fillText(fit(ctx, r.name, nameMax), PAD + 16, center);
      ctx.textAlign = 'right';
      if (r.target) {
        ctx.font = font(400, 13);
        ctx.fillStyle = C.muted;
        ctx.fillText(r.target, targetRight, center);
      }
      if (!r.value) {
        ctx.font = font(400, 14);
        ctx.fillStyle = C.faint;
        ctx.fillText('—', right - 16, center);
      } else if (r.words) {
        // a comment typed where a number would be
        ctx.font = font(400, 12.5, SANS, 'italic');
        ctx.fillStyle = C.muted;
        ctx.fillText(fit(ctx, r.value.replace(/\s+/g, ' '), VALUE_W - 24), right - 16, center);
      } else {
        ctx.font = font(600, 14);
        ctx.fillStyle = r.status === 'on' ? C.on : r.status === 'off' ? C.off : C.ink;
        ctx.fillText(r.value, right - 16, center);
      }
      y += ROW_H;
      rule(y);
    }

    for (const n of g.notes) {
      const lines = notes.get(n);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.font = font(600, 13);
      ctx.fillStyle = C.ink;
      ctx.fillText(fit(ctx, n.name, TABLE_W - 32), PAD + 16, y + 14 + 13);
      let at = y + 14 + 18 + 4;
      for (const l of lines) {
        if (l.gap) at += NOTE_GAP;
        ctx.font = font(l.bold ? 600 : 400, 13);
        ctx.fillStyle = l.bold ? C.ink : C.muted;
        ctx.fillText(l.text, PAD + 16, at + 14);
        at += NOTE_LINE;
      }
      ctx.textBaseline = 'middle';
      y += noteHeight(lines);
      rule(y);
    }
  }
  ctx.restore();
  roundRect(ctx, PAD + 0.5, tableTop + 0.5, TABLE_W - 1, tableH - 1, 14);
  ctx.strokeStyle = C.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = font(400, 12);
  ctx.fillStyle = C.faint;
  ctx.fillText('Stylish PIM · EOS ScoreCard', PAD, tableTop + tableH + 22 + 12);
  return height;
}

// The faces the picture is written in must be loaded before it is drawn: a weight the page has not shown yet is not.
async function facesReady() {
  if (typeof document === 'undefined' || !document.fonts?.load) return;
  try {
    await Promise.all(['400 14px Jost', '500 14px Jost', '600 14px Jost'].map((f) => document.fonts.load(f)));
  } catch { /* drawn with the faces the browser has */ }
}

/** The picture of `model` on a canvas, `scale` device pixels to one of its own (2: sharp when it is zoomed or printed). */
export async function renderWeekImage(model, { scale = 2 } = {}) {
  await facesReady();
  const probe = document.createElement('canvas');
  probe.width = 1;
  probe.height = 1;
  const height = Math.ceil(paint(probe.getContext('2d'), model));
  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  paint(ctx, model);
  return { canvas, width: W, height };
}

/** The canvas as a PNG. */
export function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('the browser gave no image back.'))), 'image/png');
  });
}
