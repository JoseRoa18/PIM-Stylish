import { Suspense, lazy, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera } from 'lucide-react';
import { cn } from '@/lib/cn';

// The drawing code is loaded when the button is first pressed.
const WeekImageDialog = lazy(() => import('./WeekImageDialog'));

/**
 * "Week image" (user, 2026-12-04): one week of the tab on show as an image to
 * paste or send, in the place of a screen capture of the whole grid. For every
 * role: it only reads. The props are WeekImageDialog's.
 *
 * The dialog is drawn in <main>, not here: the button sits in the page's
 * pinned controls, a layer of its own under the top bar, and a dialog inside
 * it would open under that bar.
 */
export default function WeekImageButton({ className, ...dialog }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="One week of this tab as an image, to paste or send"
        className={cn('inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors', className)}
      >
        <Camera className="w-3.5 h-3.5" aria-hidden />
        Week image
      </button>
      {open && createPortal(
        <Suspense fallback={null}>
          <WeekImageDialog {...dialog} onClose={() => setOpen(false)} />
        </Suspense>,
        document.getElementById('main-content') ?? document.body,
      )}
    </>
  );
}
