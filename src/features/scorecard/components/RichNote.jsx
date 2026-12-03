import { Fragment, useMemo } from 'react';
import { cn } from '@/lib/cn';

// A formatted note (lib/richNote.js) drawn as React elements — never as raw
// HTML: only the marks the editor writes are kept (paragraphs, lists, bold,
// italic, underline, a line break, a link to a web or mail address), and
// anything else in the stored text shows as its words.
const KEPT = { P: 'p', UL: 'ul', OL: 'ol', LI: 'li', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', U: 'u' };
const DROPPED = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE']);

function draw(node, key) {
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1 || DROPPED.has(node.tagName)) return null;
  const inside = [...node.childNodes].map(draw);
  if (node.tagName === 'BR') return <br key={key} />;
  if (node.tagName === 'A') {
    const href = node.getAttribute('href') ?? '';
    return /^(https?:\/\/|mailto:)/i.test(href)
      ? <a key={key} href={href} target="_blank" rel="noopener noreferrer">{inside}</a>
      : <Fragment key={key}>{inside}</Fragment>;
  }
  const Tag = KEPT[node.tagName];
  return Tag ? <Tag key={key}>{inside}</Tag> : <Fragment key={key}>{inside}</Fragment>;
}

export default function RichNote({ html, className }) {
  const drawn = useMemo(() => [...new DOMParser().parseFromString(html ?? '', 'text/html').body.childNodes].map(draw), [html]);
  return <div className={cn('prose-content select-text text-body-md text-on-surface leading-relaxed', className)}>{drawn}</div>;
}
