import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, Loader2, RefreshCw, Image as ImageIcon, Film, FileText, Ruler } from 'lucide-react';
import Dialog from '@/components/ui/Dialog';
import { planWayfairPush, pushWayfairMedia, pushWayfairAttributes, checkWayfairRequestStatus, setWayfairLeadImage } from '../api/wayfairSync';
import { readOutcome } from '../lib/wayfairMessages';
import { startTask } from '@/lib/taskProgress';

const STEP_ICON = { specs: Ruler, images: ImageIcon, videos: Film, documents: FileText };
const thumb = (url) => url.replace('/storage/v1/object/public/', '/storage/v1/render/image/public/') + '?width=96&height=96&resize=contain';

/**
 * Review before pushing to Wayfair: every step in the order it will run,
 * every item it contains, and the spec changes it would make. Nothing is
 * sent until "Push" is pressed; title, description, bullets and prices are
 * never sent at all.
 */
export default function WayfairPushDialog({ sku, supplier = 'CAN', market, label = 'Wayfair Canada', onClose, onPushed }) {
  const [plan, setPlan] = useState(null);
  const [specs, setSpecs] = useState(null);
  const [error, setError] = useState(null);
  const [enabled, setEnabled] = useState({ specs: true, images: true, videos: true, documents: true });
  const [phase, setPhase] = useState('review'); // review | pushing | done
  const [progress, setProgress] = useState([]); // [{ key, label, state, requestId, error, count }]
  const [status, setStatus] = useState({});
  const [lead, setLead] = useState(null); // null | 'busy' | { requestId } | { error }
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let active = true;
    // Two calls (the plan, the spec dry run): the bar counts the settled ones.
    const task = startTask(`Wayfair push plan · ${sku}`, { detail: `Reading ${label}…` });
    let settled = 0;
    let ended = false;
    const counted = (p) => p.finally(() => { settled += 1; if (active) task.count(settled, 2, `Reading ${label}… (${settled} of 2)`); });
    (async () => {
      try {
        const [p, s] = await Promise.all([
          counted(planWayfairPush(sku, { supplier, market })),
          counted(pushWayfairAttributes(sku, { dryRun: true, supplier, market }).catch((e) => ({ error: e.message }))),
        ]);
        if (!active) return;
        ended = true;
        task.finish('Plan ready');
        setPlan(p);
        setSpecs(s);
      } catch (e) {
        if (active) { ended = true; task.fail(e); setError(e.message); }
      }
    })();
    // Closed before the plan came back: the card goes without a word.
    return () => { active = false; if (!ended) task.cancel(); };
  }, [sku, supplier, market, label]);

  const specChanges = specs && !specs.error ? Object.entries(specs.diff ?? {}).filter(([, v]) => v.changed) : [];
  // Every mapped attribute (changed or identical) + the ones with no PIM value.
  const specAll = specs && !specs.error ? Object.entries(specs.diff ?? {}) : [];
  const specSkipped = specs && !specs.error ? Object.entries(specs.skipped ?? {}) : [];
  // What the listing carries and Wayfair does not ask for on its class: never
  // compared or sent, shown with the value Wayfair holds.
  const specNotAsked = specs && !specs.error ? Object.entries(specs.notAsked ?? {}) : [];
  const [showAllSpecs, setShowAllSpecs] = useState(false);
  const steps = [
    { key: 'specs', label: 'Spec attributes', count: specChanges.length, note: specs?.error ? specs.error : specs ? `${specs.updates} mapped · ${specChanges.length} differ from Wayfair` : 'checking…' },
    ...(plan?.steps ?? []).map((s) => ({ key: s.key, label: s.label, count: s.items.length, note: s.note, items: s.items })),
  ];
  const active = steps.filter((s) => enabled[s.key] && s.count > 0);

  // A step ends as what Wayfair DID with it, never as "sent": Wayfair takes a
  // request and judges it afterwards, and a blocked request applies nothing.
  //   applied | partly (some files, not all) | blocked | pending (no answer yet)
  //   error (Wayfair did not take the request) | skipped
  async function push() {
    setPhase('pushing');
    const log = [];
    const record = (entry) => { log.push(entry); setProgress([...log]); };
    const settle = (key, patch) => {
      const i = log.findIndex((l) => l.key === key);
      if (i >= 0) log[i] = { ...log[i], ...patch };
      setProgress([...log]);
    };
    // Stages: the spec attributes (one call), then the media (one call).
    const doSpecs = enabled.specs && specChanges.length > 0;
    const mediaOn = { images: enabled.images, videos: enabled.videos, documents: enabled.documents };
    const doMedia = Object.values(mediaOn).some(Boolean) && (plan?.steps ?? []).some((s) => mediaOn[s.key] && s.items.length);
    const stages = (doSpecs ? 1 : 0) + (doMedia ? 1 : 0);
    const task = startTask(`Wayfair push · ${sku}`, { detail: doSpecs ? 'Sending the spec attributes…' : 'Sending the media…' });
    try {
      if (doSpecs) {
        record({ key: 'specs', label: 'Spec attributes', state: 'running', count: specChanges.length });
        try {
          const r = await pushWayfairAttributes(sku, { validateOnly: false, supplier, market });
          settle('specs', { state: r?.outcome?.state ?? 'pending', requestId: r?.mutation?.requestId ?? null, reasons: r?.outcome?.reasons ?? [], notes: r?.outcome?.notes ?? [], titles: r?.titles ?? {} });
        } catch (e) {
          settle('specs', e.outcome
            ? { state: 'blocked', requestId: e.requestId ?? null, reasons: e.outcome.reasons, notes: e.outcome.notes }
            : { state: 'error', error: e.message });
        }
        if (doMedia) task.count(1, stages, `Sending the media to ${label}… (step 2 of 2)`);
      }
      if (doMedia) {
        for (const s of plan.steps) if (mediaOn[s.key] && s.items.length) record({ key: s.key, label: s.label, state: 'running', count: s.items.length });
        await pushWayfairMedia(sku, {
          steps: mediaOn,
          supplier,
          market,
          onOutcome: (res) => settle(res.step, res.error
            ? { state: 'error', error: res.error, requestId: res.requestId }
            : { state: res.outcome?.state ?? 'pending', requestId: res.requestId, reasons: res.outcome?.reasons ?? [], notes: res.outcome?.notes ?? [], applied: res.outcome?.applied ?? 0 }),
        });
        // Wayfair refused a step: the ones after it were never sent.
        for (const l of log) if (l.state === 'running') l.state = 'skipped';
        setProgress([...log]);
      }
      const names = (list) => list.map((l) => l.label.toLowerCase()).join(', ');
      const failed = log.filter((l) => ['error', 'blocked', 'partly'].includes(l.state));
      const waiting = log.filter((l) => l.state === 'pending');
      if (failed.length) task.fail(`Wayfair did not apply: ${names(failed)}`);
      else if (waiting.length) task.finish(`Sent to ${label} · Wayfair is still processing ${names(waiting)}`);
      else task.finish(`${label} applied it`);
      // A push Wayfair blocked whole changed nothing there: the product is not marked as pushed.
      if (log.some((l) => ['applied', 'partly', 'pending'].includes(l.state))) onPushed?.();
    } catch (e) {
      task.fail(e);
      throw e;
    } finally {
      setPhase('done');
    }
  }

  const imagesDone = progress.some((p) => p.key === 'images' && p.state === 'applied');

  async function forceLead() {
    setLead('busy');
    // One call: the stripe moves until Wayfair answers.
    const task = startTask(`Wayfair lead image · ${sku}`, { detail: 'Asking Wayfair to lead with the white main…' });
    try {
      const r = await setWayfairLeadImage(sku, { supplier, market });
      task.finish('Lead requested');
      setLead(r);
    } catch (e) {
      task.fail(e);
      setLead({ error: e.message });
    }
  }

  // Reads again what Wayfair did: for a step it had not answered yet, and the lead.
  async function refreshStatus() {
    setChecking(true);
    const ids = [...progress.filter((p) => p.state === 'pending').map((p) => p.requestId), lead?.requestId].filter(Boolean);
    // One status read per request id, one after the other.
    const task = startTask(`Wayfair status · ${sku}`, { detail: 'Asking Wayfair what it did…' });
    try {
      const out = {};
      for (const [i, id] of ids.entries()) {
        task.count(i, ids.length, `Request ${i + 1} of ${ids.length}…`);
        try { out[id] = await checkWayfairRequestStatus(id, { supplier }); } catch (e) { out[id] = { error: e.message }; }
      }
      setStatus(out);
      const next = progress.map((p) => {
        // Only a step Wayfair had not answered: applied and blocked are final.
        const read = p.requestId && p.state === 'pending' ? out[p.requestId] : null;
        if (!read || read.error) return p;
        const o = readOutcome(read, p.titles ?? {});
        return { ...p, state: o.state, reasons: o.reasons, notes: o.notes, applied: o.applied };
      });
      setProgress(next);
      const failed = next.filter((p) => ['error', 'blocked', 'partly'].includes(p.state)).length;
      const waiting = next.filter((p) => p.state === 'pending').length;
      task.finish(ids.length
        ? `${ids.length} request${ids.length === 1 ? '' : 's'} read${failed ? ` · ${failed} not applied` : ''}${waiting ? ` · ${waiting} still processing` : ''}`
        : 'No request to check');
    } catch (e) {
      task.fail(e);
      throw e;
    } finally {
      setChecking(false);
    }
  }
  const leadStatus = lead?.requestId ? status[lead.requestId] : null;

  return (
    <Dialog
      onClose={onClose}
      title={`Push ${sku} to ${label}`}
      subtitle="What travels, in this order. Title, description, bullets and prices are never sent."
      maxWidth="max-w-3xl"
      footer={(
        <>
          {phase === 'review' && plan && (
            <span className="mr-auto text-body-sm text-on-surface-variant">
              {plan.listed ? `Listed on Wayfair · ${plan.wayfair?.className ?? ''} · ${plan.wayfair?.status ?? ''}` : 'Not in the Wayfair catalog — media cannot be pushed'}
              {plan.sharedListing ? ' · one listing for Canada and USA' : ''}
              {plan.env !== 'production' ? ' · sandbox' : ''}
            </span>
          )}
          {phase === 'done' && (
            <span className="mr-auto inline-flex items-center gap-2 flex-wrap">
              <button type="button" onClick={refreshStatus} disabled={checking} aria-busy={checking} className="inline-flex items-center gap-2 px-3 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low"><RefreshCw className="w-4 h-4" />Check what Wayfair did</button>
              {imagesDone && (
                <button type="button" onClick={forceLead} disabled={lead === 'busy'} className="inline-flex items-center gap-2 px-3 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low disabled:opacity-60" title="Asks Wayfair to lead with the white main. Wayfair applies it in 15 minutes to a few hours, and only if the image passes its white-background check; confirm in Partner Home">
                  {lead === 'busy' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
                  Set the white main as lead
                </button>
              )}
              {lead && lead !== 'busy' && (
                <span role="status" className={`text-label-md ${lead.error || leadStatus?.problems?.length ? 'text-error' : 'text-success'}`}>
                  {lead.error ?? (leadStatus ? `lead ${leadStatus.status ?? leadStatus.error ?? ''}${leadStatus.problems?.length ? ` · ${leadStatus.problems.length} problems` : ''}` : `lead requested (${String(lead.requestId).slice(0, 8)}…)`)}
                </span>
              )}
            </span>
          )}
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors">{phase === 'done' ? 'Close' : 'Cancel'}</button>
          {phase === 'review' && (
            <button type="button" onClick={push} disabled={!plan || !plan.listed || active.length === 0} className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary text-on-primary text-label-md font-semibold enabled:hover:opacity-90 disabled:bg-on-surface/12 disabled:text-on-surface/38 disabled:cursor-not-allowed">
              Push {active.length} step{active.length === 1 ? '' : 's'} to {label}
            </button>
          )}
        </>
      )}
    >
      {error && <p role="alert" className="text-body-sm text-error flex items-center gap-2"><AlertCircle className="w-4 h-4" />{error}</p>}
      {!plan && !error && <p role="status" className="text-body-sm text-on-surface-variant flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Preparing the push plan…</p>}

      {plan && phase === 'review' && (
        <ol className="space-y-3">
          {steps.map((s, i) => {
            const Icon = STEP_ICON[s.key];
            return (
              <li key={s.key} className={`rounded-xl border ${enabled[s.key] && s.count ? 'border-outline-variant' : 'border-outline-variant/60 opacity-70'} overflow-hidden`}>
                <label className="flex items-center gap-3 px-4 py-3 cursor-pointer">
                  <input type="checkbox" checked={enabled[s.key]} onChange={(e) => setEnabled({ ...enabled, [s.key]: e.target.checked })} disabled={!s.count} className="accent-primary" />
                  <span className="w-6 h-6 rounded-full bg-surface-container text-label-md font-semibold text-on-surface-variant inline-flex items-center justify-center">{i + 1}</span>
                  <Icon className="w-4 h-4 text-on-surface-variant" />
                  <span className="text-body-md text-on-surface font-medium">{s.label}</span>
                  <span className="text-body-sm text-on-surface-variant">· {s.count} {s.key === 'specs' ? 'change' : 'item'}{s.count === 1 ? '' : 's'}</span>
                  <span className="ml-auto text-body-sm text-on-surface-variant truncate max-w-xs" title={s.note}>{s.note}</span>
                </label>
                {s.key === 'specs' && specAll.length > 0 && (
                  <div className="border-t border-outline-variant px-4 py-2 overflow-x-auto">
                    <button type="button" onClick={() => setShowAllSpecs(!showAllSpecs)} aria-expanded={showAllSpecs} className="text-label-md text-primary hover:underline">
                      {showAllSpecs ? 'Show only the changes' : `Show all ${specAll.length} mapped attributes${specSkipped.length ? ` (+${specSkipped.length} without PIM value)` : ''}${specNotAsked.length ? ` · ${specNotAsked.length} more that Wayfair does not ask for` : ''}`}
                    </button>
                    {showAllSpecs && specs?.unmapped && Object.keys(specs.unmapped).length > 0 && (
                      <p className="mt-1 text-label-md text-on-surface-variant" title={Object.keys(specs.unmapped).join(' · ')}>
                        {Object.keys(specs.unmapped).length} more Wayfair attributes have no PIM rule yet and are left as they are.
                      </p>
                    )}
                    {(showAllSpecs || specChanges.length > 0) && (
                      <table className="w-full text-body-sm mt-1">
                        <thead><tr className="text-label-md text-on-surface-variant"><th scope="col" className="text-left py-1 font-medium">Attribute</th><th scope="col" className="text-left py-1 font-medium">Wayfair now</th><th scope="col" className="text-left py-1 font-medium">PIM{showAllSpecs ? '' : ' (will be sent)'}</th>{showAllSpecs && <th scope="col" className="text-left py-1 font-medium">Status</th>}</tr></thead>
                        <tbody>
                          {(showAllSpecs ? specAll : specChanges).map(([title, v]) => (
                            <tr key={title} className="border-t border-outline-variant/60">
                              <td className="py-1 pr-3 text-on-surface">{title}</td>
                              <td className="py-1 pr-3 text-on-surface-variant">{v.current ? v.current.join(', ') : '—'}</td>
                              <td className={`py-1 pr-3 text-on-surface ${v.changed ? 'font-medium' : ''}`}>{v.new}</td>
                              {showAllSpecs && <td className={`py-1 ${v.changed ? 'text-warning font-medium' : 'text-on-surface-variant'}`}>{v.changed ? 'Will change' : 'Same'}</td>}
                            </tr>
                          ))}
                          {showAllSpecs && specSkipped.map(([title, why]) => (
                            <tr key={`skip-${title}`} className="border-t border-outline-variant/60 text-on-surface-variant">
                              <td className="py-1 pr-3">{title}</td>
                              <td className="py-1 pr-3">—</td>
                              <td className="py-1 pr-3">—</td>
                              <td className="py-1">Not sent · {why}</td>
                            </tr>
                          ))}
                          {showAllSpecs && specNotAsked.map(([title, current]) => (
                            <tr key={`not-asked-${title}`} className="border-t border-outline-variant/60 text-on-surface-variant">
                              <td className="py-1 pr-3">{title}</td>
                              <td className="py-1 pr-3">{current?.length ? current.join(', ') : '—'}</td>
                              <td className="py-1 pr-3">—</td>
                              <td className="py-1">Not sent · Wayfair does not ask for it{specs?.class?.className ? ` on ${specs.class.className}` : ''}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
                {s.items && s.items.length > 0 && (
                  <ol className="border-t border-outline-variant px-4 py-2 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1">
                    {s.items.map((it, j) => (
                      <li key={it.url} className="flex items-center gap-2 text-body-sm text-on-surface min-w-0">
                        <span className="w-5 text-on-surface-variant tabular-nums text-right">{j + 1}</span>
                        {it.kind === 'image' ? <img src={thumb(it.url)} alt="" className="w-8 h-8 rounded object-contain bg-white border border-outline-variant flex-shrink-0" loading="lazy" /> : null}
                        <span className="truncate" title={it.label}>{it.label}</span>
                        {it.lead && <span className="text-label-md text-primary font-semibold">lead</span>}
                      </li>
                    ))}
                  </ol>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {phase !== 'review' && (
        // Focusable: on a phone the results scroll, and they hold no control of their own.
        <div tabIndex={0} role="group" aria-label="What Wayfair did with each step" className="space-y-2 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
          <ol className="space-y-2" aria-live="polite">
            {progress.map((p) => {
              const bad = p.state === 'blocked' || p.state === 'error';
              const said = p.state === 'running' ? 'Sending…'
                : p.state === 'applied' ? 'Applied by Wayfair'
                  : p.state === 'partly' ? `${p.applied} of ${p.count} applied`
                    : p.state === 'blocked' ? 'Blocked by Wayfair: nothing was applied'
                      : p.state === 'pending' ? 'Wayfair is still processing it'
                        : p.state === 'error' ? 'Wayfair did not take it'
                          : 'Not sent';
              return (
                <li key={p.key} className="text-body-sm rounded-xl border border-outline-variant px-4 py-3">
                  <div className="flex items-center gap-3 flex-wrap">
                    {p.state === 'running' ? <Loader2 className="w-4 h-4 animate-spin text-on-surface-variant" aria-hidden />
                      : p.state === 'applied' ? <CheckCircle2 className="w-4 h-4 text-success" aria-hidden />
                        : bad ? <AlertCircle className="w-4 h-4 text-error" aria-hidden />
                          : p.state === 'partly' ? <AlertCircle className="w-4 h-4 text-warning" aria-hidden />
                            : p.state === 'pending' ? <Clock className="w-4 h-4 text-on-surface-variant" aria-hidden />
                              : <span className="w-4 h-4" />}
                    <span className="text-on-surface font-medium">{p.label}</span>
                    <span className="text-on-surface-variant">· {p.count} {p.key === 'specs' ? 'changes' : 'items'}</span>
                    <span
                      className={`ml-auto ${bad ? 'text-error font-medium' : p.state === 'applied' ? 'text-success' : p.state === 'partly' ? 'text-warning font-medium' : 'text-on-surface-variant'}`}
                      title={p.requestId ? `Wayfair request ${p.requestId}${status[p.requestId]?.status ? ` · ${status[p.requestId].status}` : ''}` : undefined}
                    >
                      {said}
                    </span>
                  </div>
                  {p.error && <p className="mt-1.5 pl-7 text-error break-words">{p.error}</p>}
                  {p.reasons?.length > 0 && (
                    <ul className="mt-1.5 pl-7 space-y-0.5 text-on-surface break-words">
                      {p.reasons.slice(0, 6).map((r) => <li key={r}>{r}</li>)}
                      {p.reasons.length > 6 && <li className="text-on-surface-variant">and {p.reasons.length - 6} more</li>}
                    </ul>
                  )}
                  {p.notes?.length > 0 && (
                    <p className="mt-1.5 pl-7 text-on-surface-variant break-words">
                      Wayfair also noted: {p.notes.slice(0, 4).join(' · ')}{p.notes.length > 4 ? ` · and ${p.notes.length - 4} more` : ''}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
          {phase === 'done' && <p className="text-body-sm text-on-surface-variant">Each step says what Wayfair did with it. A blocked step applied nothing: one value Wayfair refuses stops the whole step, and its reasons are listed under it. A step still processing can be read again with "Check what Wayfair did". New images land beside the ones Wayfair already holds: once they are applied, remove the old set in Partner Home (Variant Media). The lead takes 15 minutes to a few hours to apply; documents get their type and language in Partner Home after the upload.</p>}
        </div>
      )}
    </Dialog>
  );
}
