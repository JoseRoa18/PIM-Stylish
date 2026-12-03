import { useState } from 'react';
import { createPortal } from 'react-dom';
import Dialog from '@/components/ui/Dialog';
import RichTextEditor from '@/components/ui/LazyRichTextEditor';
import { isBlankNote, noteHtml, trimNote } from '../lib/richNote';

// The box a text row of a day-by-day tab opens to be written in (user,
// 2026-12-03, about Special activity: "una caja de texto que al darle click se
// expanda para poder escribir … colocar viñetas, números, negritas y eso"):
// the app's rich text editor — bold, italic, underline, bullets, numbers,
// links — in a dialog. The editor's code is loaded when the box first opens.
//
// `note`    what the cell holds: the editor's HTML, or a plain note typed before
// `onSave`  async (html | null) — null when the box was left empty (the note is cleared)
//
// In a portal into <main>, like the note's reading dialog: inside the <td> the
// cell's tooltip would show over it.
export default function NoteEditorDialog({ title, subtitle, note, onSave, onClose }) {
  const [html, setHtml] = useState(() => noteHtml(note));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const had = Boolean(note);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await onSave(isBlankNote(html) ? null : trimNote(html));
      onClose();
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  }

  return createPortal(
    <Dialog
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      maxWidth="max-w-2xl"
      footer={(
        <>
          {error && <span role="alert" className="text-body-sm text-error mr-auto">{error}</span>}
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">Cancel</button>
          <button type="button" onClick={save} disabled={saving} className="px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold enabled:hover:opacity-90 disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
        </>
      )}
    >
      <RichTextEditor value={html} onChange={setHtml} minRows={9} autoFocus ariaLabel={`${title}, ${subtitle}`} placeholder="What happened that day…" />
      <p className="mt-2 text-body-sm text-on-surface-variant">
        Use the bar over the box for bold, italic, underline, bullets, numbers and links.{had ? ' Leave the box empty and save to clear the note.' : ''}
      </p>
    </Dialog>,
    document.getElementById('main-content') ?? document.body,
  );
}
