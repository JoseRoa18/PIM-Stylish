import { useEffect, useId, useState } from 'react';
import { AlertTriangle, Check, CheckCircle2, Copy, Download, FileSpreadsheet, Loader2, RefreshCw } from 'lucide-react';
import { RETAILER_MARKETS, getRetailerFiles, retailerLink, updateRetailerFiles } from '@/features/settings/api/retailerFiles';
import { stockAge } from '@/features/pricing/api/inventory';
import { startTask } from '@/lib/taskProgress';

// The retailers' product files (user, 2026-12-03: "link fijo que se actualiza
// solo"): one Excel per country at a link that never changes, written again
// minutes after a product, its images or its documents change (user,
// 2026-12-04) and every night. This section is where the links are taken from,
// and where the files can be written again at once.

const BUTTON = 'inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40';
const SMALL_BUTTON = 'inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors';
const FIELD = 'w-full min-w-0 px-3 py-2 rounded-lg border border-outline-variant bg-surface text-body-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function FileRow({ market, file, loading }) {
  const m = RETAILER_MARKETS[market];
  const link = retailerLink(market);
  const fieldId = useId();
  const [copied, setCopied] = useState(false);
  const written = Boolean(file?.at);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* the clipboard is blocked: the field can still be selected */ }
  }

  return (
    <div className="relative rounded-xl bg-surface-container-low/60 p-4">
      <div className="flex items-baseline justify-between gap-x-4 gap-y-1 flex-wrap">
        <label htmlFor={fieldId} className="text-label-lg font-medium text-on-surface">
          {m.label} <span className="font-normal text-on-surface-variant">— prices in {m.currency}</span>
        </label>
        <p className="text-body-sm text-on-surface-variant">
          {loading ? 'Loading…' : written ? `${plural(file.products, 'product', 'products')} · updated ${stockAge(file.at)}` : 'Not written yet'}
        </p>
      </div>

      <div className="mt-2 flex items-center gap-2 flex-wrap sm:flex-nowrap">
        <input id={fieldId} readOnly value={link} onFocus={(e) => e.target.select()} className={FIELD} />
        {/* two files, two buttons: each one's name says which link it copies */}
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? `Copied the link to the ${m.label} file` : `Copy link to the ${m.label} file`}
          className={`${SMALL_BUTTON} flex-shrink-0`}
        >
          {copied ? <Check className="w-3.5 h-3.5 text-success" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy link'}
        </button>
        <span role="status" className="sr-only">{copied ? `The link to the ${m.label} file was copied.` : ''}</span>
        {written && (
          <a href={link} download={m.file} className={`${SMALL_BUTTON} flex-shrink-0`} aria-label={`Download the ${m.label} file`}>
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Download
          </a>
        )}
      </div>

      {file?.error && (
        <p role="alert" className="mt-2 text-body-sm text-on-error-container bg-error-container/60 rounded-lg px-3 py-2 inline-flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
          <span>The last update did not replace this file. {file.error}</span>
        </p>
      )}
      {written && file.noPrice?.length > 0 && (
        <p className="mt-2 text-body-sm text-on-surface-variant [overflow-wrap:anywhere]">
          Not in it, with no MAP in {m.currency}: {file.noPrice.join(', ')}
        </p>
      )}
    </div>
  );
}

export default function RetailerFilesSection() {
  const [report, setReport] = useState(undefined); // undefined while loading, null = never run
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    getRetailerFiles().then((r) => setReport(r ?? null)).catch((err) => { setReport(null); setMsg({ tone: 'error', text: err.message }); });
  }, []);

  async function update() {
    setBusy(true);
    setMsg(null);
    // A call per country: the bar moves as each file is written.
    const task = startTask('Retailer files', { detail: 'Writing the files…' });
    try {
      const r = await updateRetailerFiles({ onStep: (label, done, total) => task.count(done, total, `Writing the ${label} file…`) });
      setReport(r);
      const failed = Object.keys(RETAILER_MARKETS).filter((k) => r.files?.[k]?.error);
      if (failed.length) {
        const text = failed.map((k) => `${RETAILER_MARKETS[k].label}: ${r.files[k].error}`).join(' · ');
        task.fail(text);
        setMsg({ tone: 'error', text });
      } else {
        const text = `Files updated — ${Object.keys(RETAILER_MARKETS).map((k) => `${RETAILER_MARKETS[k].label} ${plural(r.files?.[k]?.products ?? 0, 'product', 'products')}`).join(', ')}. The links are the same.`;
        task.finish('Files updated');
        setMsg({ tone: 'success', text });
      }
    } catch (err) {
      task.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center flex-shrink-0">
          <FileSpreadsheet className="w-5 h-5" strokeWidth={2} aria-hidden="true" />
        </div>
        <div>
          <h2 className="text-title-md text-on-surface font-semibold">Retailer files</h2>
          <p className="text-body-sm text-on-surface-variant mt-0.5 max-w-xl">
            An Excel with our products for the retailers that list them, one per country. They follow the PIM by themselves: a few minutes after a product, its images or its documents change, the files are written again. A file’s link never changes: whoever has it always downloads the data as it is in the PIM. A file holds the products that are Ready to Sell and have a MAP in that currency — what each one is, its MSRP and MAP, specifications, measures, shipping box, warranty, texts, and links to its images, documents and videos. No costs, so a link can be given to any retailer.
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-3">
        {Object.keys(RETAILER_MARKETS).map((market) => (
          <FileRow key={market} market={market} file={report?.files?.[market]} loading={report === undefined} />
        ))}
      </div>

      <div className="mt-4 flex items-center gap-3 flex-wrap">
        <button type="button" onClick={update} disabled={busy || report === undefined} aria-busy={busy} className={BUTTON}>
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />}
          Update the files now
        </button>
      </div>

      {msg && (
        <p role={msg.tone === 'error' ? 'alert' : 'status'} className={`mt-3 text-body-sm rounded-lg px-3 py-2 inline-flex items-start gap-2 ${msg.tone === 'error' ? 'bg-error-container/60 text-on-error-container' : 'bg-surface-container text-on-surface-variant'}`}>
          {msg.tone === 'error' ? <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" /> : <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />}
          {msg.text}
        </p>
      )}
    </section>
  );
}
