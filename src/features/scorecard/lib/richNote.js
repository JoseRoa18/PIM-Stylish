// A note with formatting (user, 2026-12-03, about the day-by-day tab's Special
// activity: "una caja de texto que al darle click se expanda para poder
// escribir y que tenga como para personalizar el texto, es decir, colocar
// viñetas, números, negritas y eso"). Such a note is the small HTML the app's
// rich text editor writes — paragraphs, bullet and numbered lists, bold,
// italic, underline, links — kept in the value's `note`, where a plain note is
// plain text. Everything that shows a note as words (a cell, its tooltip, the
// Activity Log, Copy) reads it through noteText; only RichNote draws the
// formatting, and never as raw HTML.

const OPENS = /^\s*<(p|ul|ol)[\s>]/i;
const CLOSES = /<\/(p|ul|ol)>\s*$/i;

/** true when the note is the editor's HTML: it starts and ends with one of its blocks, which typed text does not. */
export const isRichNote = (note) => typeof note === 'string' && OPENS.test(note) && CLOSES.test(note);

const isList = (node) => node.nodeType === 1 && (node.tagName === 'UL' || node.tagName === 'OL');
// every run of spaces — a tab, a non-breaking space — is one space; line breaks stay
const tidy = (text) => text.replace(/[^\S\n]+/g, ' ').trim();

function listLines(list, indent) {
  return [...list.children].flatMap((item, i) => {
    const own = tidy([...item.childNodes].filter((n) => !isList(n)).map((n) => n.textContent).join(' '));
    const mark = list.tagName === 'OL' ? `${i + 1}.` : '•';
    return [`${indent}${mark} ${own}`, ...[...item.children].filter(isList).flatMap((inner) => listLines(inner, `${indent}  `))];
  });
}

/**
 * A note as plain text: its words, one line per paragraph or list item
 * ("• " for a bullet, "1. " for a number). A plain note comes back as it is.
 */
export function noteText(note) {
  if (!isRichNote(note)) return note ?? '';
  if (typeof DOMParser === 'undefined') return tidy(note.replace(/<[^>]+>/g, ' '));
  const body = new DOMParser().parseFromString(note, 'text/html').body;
  body.querySelectorAll('script, style, template').forEach((node) => node.remove());
  body.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  const lines = [...body.children].flatMap((block) => (isList(block) ? listLines(block, '') : block.textContent.split('\n').map(tidy)));
  return lines.filter(Boolean).join('\n');
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** What the editor starts with: the note's own HTML, or a plain note as one paragraph per line. */
export function noteHtml(note) {
  if (!note) return '';
  if (isRichNote(note)) return note;
  return String(note).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => `<p>${escape(line)}</p>`).join('');
}

/** The editor's HTML without the empty paragraphs it leaves at its start and at its end. */
export const trimNote = (html) => String(html ?? '').replace(/^(?:<p>(?:<br\s*\/?>)?<\/p>)+|(?:<p>(?:<br\s*\/?>)?<\/p>)+$/g, '');

/** true when the editor's HTML holds no words (empty paragraphs, an empty list). */
export const isBlankNote = (html) => !tidy(noteText(html ?? '').replace(/^[•\d.\s]+$/gm, ''));
