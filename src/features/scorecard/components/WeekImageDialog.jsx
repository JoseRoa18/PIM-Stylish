import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import Dialog from '@/components/ui/Dialog';
import Checkbox from '@/components/ui/Checkbox';
import { cn } from '@/lib/cn';
import { weekImageAlt, weekImageFileName, weekImageModel, weekPeriod } from '../lib/weekImage';
import { canvasBlob, renderWeekImage } from '../lib/weekImageCanvas';
import { weekTag } from '../lib/weeks';

const field = 'px-3 py-2 rounded-lg border border-outline-variant bg-surface text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary';

// One week of a scorecard tab as a picture to send (user, 2026-12-04: the
// status of a marketplace was a screen capture of the whole grid, "no quisiera
// tener que como tal tomar un capture, sino que haya un botón que me saque los
// KPI y … solo me muestre el de la semana actual"). The dialog shows the
// picture as it will be sent — one week, every measurable with its target —
// and copies it to the clipboard or downloads it as a PNG. It only reads: any
// role, nothing written.
//
// `title`   what the picture is of ("BB&B / Overstock · USA")
// `groups`  the tab's themes with their rows, as the grid draws them — every
//           row of the tab and country, whatever filter the grid has on
// `values`  the grid's own values (`<row id>|<week>`)
// `weeks`   the weeks to choose from (the ones the grid shows, none to come)
// `week`    the one it opens on: the week under review
export default function WeekImageDialog({ title, groups, values, weeks, thisWeek, week: firstWeek, onClose }) {
  const ids = { week: useId(), notes: useId() };
  const [week, setWeek] = useState(firstWeek);
  const [notes, setNotes] = useState(false);
  const [picture, setPicture] = useState(null); // { model, blob, url, width, height }
  const [error, setError] = useState(null);
  const [said, setSaid] = useState(null); // { ok, text, copied }: what the last press did
  const model = useMemo(() => weekImageModel({ title, groups, values, week, thisWeek, notes }), [title, groups, values, week, thisWeek, notes]);

  // The picture is drawn again whenever the week or the notes change. The one
  // on show stays until the new one is ready, so the dialog never blinks.
  const shownUrl = useRef(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { canvas, width, height } = await renderWeekImage(model);
        const blob = await canvasBlob(canvas);
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        if (shownUrl.current) URL.revokeObjectURL(shownUrl.current);
        shownUrl.current = url;
        setError(null);
        setPicture({ model, blob, url, width, height });
      } catch (err) {
        if (!cancelled) setError(err);
      }
    })();
    return () => { cancelled = true; };
  }, [model]);
  useEffect(() => () => { if (shownUrl.current) URL.revokeObjectURL(shownUrl.current); }, []);

  // What a press did, said for a few seconds: on screen and to a screen reader.
  const quiet = useRef(null);
  function say(next) {
    clearTimeout(quiet.current);
    setSaid(next);
    quiet.current = setTimeout(() => setSaid(null), 5000);
  }
  useEffect(() => () => clearTimeout(quiet.current), []);

  // The buttons act on the picture of the week chosen — never on the one before it, still on show for an instant.
  const ready = picture?.model === model;
  const canCopy = typeof navigator !== 'undefined' && Boolean(navigator.clipboard?.write) && typeof ClipboardItem !== 'undefined';

  async function copy() {
    if (!ready) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture.blob })]);
      say({ ok: true, copied: true, text: 'Copied. Paste it in an email or a chat.' });
    } catch {
      say({ ok: false, text: 'The browser did not let the page copy the image. Download it instead.' });
    }
  }

  function download() {
    if (!ready) return;
    const name = weekImageFileName(model);
    const url = URL.createObjectURL(picture.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say({ ok: true, text: `Downloaded ${name}.` });
  }

  return (
    <Dialog
      onClose={onClose}
      title="Week image"
      subtitle={`${title} — one week of the scorecard, to paste or send.`}
      maxWidth="max-w-3xl"
      footer={(
        <>
          {/* the live region is always there and outside the buttons, so what a press did is announced */}
          <span role="status" className={cn('mr-auto self-center text-body-sm', said?.ok === false ? 'text-error' : 'text-on-surface-variant')}>{said?.text}</span>
          <button type="button" onClick={download} className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">
            <Download className="w-4 h-4" aria-hidden />
            Download
          </button>
          {canCopy && (
            <button type="button" onClick={copy} className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold hover:opacity-90 transition-opacity">
              {said?.copied ? <Check className="w-4 h-4" aria-hidden /> : <Copy className="w-4 h-4" aria-hidden />}
              Copy image
            </button>
          )}
        </>
      )}
    >
      <div className="flex items-end gap-x-5 gap-y-3 flex-wrap mb-4">
        {/* on a phone the longest week ("… · in progress") is wider than the dialog: the list keeps to its width */}
        <div className="min-w-0 max-w-full">
          <label htmlFor={ids.week} className="block text-label-md text-on-surface mb-1">Week</label>
          <select id={ids.week} value={week} onChange={(e) => setWeek(e.target.value)} className={cn(field, 'max-w-full')}>
            {/* the newest first: the week in progress, then the week under review */}
            {[...weeks].reverse().map((w) => (
              <option key={w} value={w}>
                {weekTag(w)} · {weekPeriod(w, w > thisWeek)}{w > thisWeek ? ' · in progress' : ''}
              </option>
            ))}
          </select>
        </div>
        {model.noteCount > 0 && (
          <div className="flex items-center gap-2 min-h-[2.625rem]">
            <Checkbox id={ids.notes} checked={notes} onChange={(e) => setNotes(e.target.checked)} />
            <label htmlFor={ids.notes} className="text-body-md text-on-surface cursor-pointer">
              Include the notes{model.noteCount > 1 ? ` (${model.noteCount})` : ''}
            </label>
          </div>
        )}
      </div>

      {error ? (
        <p role="alert" className="rounded-xl bg-error-container text-on-error-container px-4 py-3 text-body-sm">The image could not be made: {error.message}</p>
      ) : (
        <div aria-busy={!ready} className="rounded-xl border border-outline-variant bg-surface-container p-3 sm:p-4">
          {picture ? (
            <img
              src={picture.url}
              alt={weekImageAlt(picture.model)}
              width={picture.width}
              height={picture.height}
              className="block w-full h-auto rounded-lg shadow-sm"
            />
          ) : (
            <div role="status" aria-label="Drawing the image" className="animate-pulse rounded-lg bg-surface-container-high h-80" />
          )}
        </div>
      )}
    </Dialog>
  );
}
