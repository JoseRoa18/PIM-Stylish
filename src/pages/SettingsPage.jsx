import { useEffect, useId, useMemo, useState } from 'react';
import { CalendarClock, Loader2, AlertTriangle, CheckCircle2, Play, Zap, Package, RefreshCw, UserCheck, ShieldCheck, Send, KeyRound, MessageCircle, FileSpreadsheet } from 'lucide-react';
import { useConfirm } from '@/components/ui/ConfirmProvider';
import { getAppSetting, saveAppSetting, runPromoApplyNow } from '@/features/settings/api/appSettings';
import { getInventoryReport, refreshInventory, describeInventoryPull, stockAge } from '@/features/pricing/api/inventory';
import { listPromotions } from '@/features/pricing/api/promotions';
import { listTaskOwners } from '@/features/pricing/api/promoTasks';
import { TASK_CHANNELS } from '@/features/pricing/lib/promoTasks';
import { logActivity } from '@/features/activity/api/activityLog';
import { WARRANTY_BRANDS, getBrandWarranties, setBrandWarranty, countBrandProducts } from '@/features/settings/api/brandWarranty';
import { DocumentRow } from '@/features/media/components/DocumentsSection';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthContext';
import SecuritySettings from '@/features/auth/components/SecuritySettings';
import { startTask } from '@/lib/taskProgress';
import { setOdooPush, listOdooPending } from '@/features/odoo/api/odooPush';
import AssistantSettings from '@/features/assistant/components/AssistantSettings';
import RetailerFilesSection from '@/features/settings/components/RetailerFilesSection';

function monthLabel(period) {
  if (!period) return '';
  const [y, m] = String(period).split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, 1).toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
}

function periodOf(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`;
}

function Switch({ checked, disabled, onChange, label, describedBy }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative w-11 h-6 rounded-full flex-shrink-0 transition-colors disabled:opacity-40 ${
        checked ? 'bg-primary' : 'bg-surface-container-highest border border-outline-variant'
      }`}
    >
      <span
        className={`absolute left-0 top-0.5 w-5 h-5 rounded-full shadow-sm transition-transform ${
          checked ? 'bg-on-primary translate-x-[22px]' : 'bg-on-surface-variant/70 translate-x-0.5'
        }`}
      />
    </button>
  );
}

function SettingRow({ title, description, checked, disabled, onChange }) {
  const descriptionId = useId();
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="text-body-md text-on-surface font-medium">{title}</p>
        <p id={descriptionId} className="text-body-sm text-on-surface-variant mt-0.5">{description}</p>
      </div>
      <Switch checked={checked} disabled={disabled} onChange={onChange} label={title} describedBy={descriptionId} />
    </div>
  );
}

// Stock source (user, 2026-11-10): both markets from Odoo's Calculated
// Inventory, column "Available for Use", one warehouse each, on their own
// every 5 minutes. The last pull's report per market comes from app_settings.
const STOCK_SOURCES = [
  { key: 'us', title: 'USA — Odoo, warehouse ATL' },
  { key: 'ca', title: 'Canada — Odoo, warehouse CBG' },
];

function describeSource(r) {
  if (!r) return 'not loaded yet';
  if (!r.ok) return r.error ?? 'not loaded yet';
  const bits = [`${r.matched} SKUs tracked`, `${r.inStock} in stock`];
  if (r.outOfStock) bits.push(`${r.outOfStock} at 0`);
  return `${bits.join(', ')} · ${stockAge(r.syncedAt)}`;
}

// Who answers for each channel whose promotion files go through its own
// portal (Wayfair Canada / USA): the PromoTaskNudge reminders go to that
// person only; a channel without an owner reminds every admin.
function PromoOwnersSection() {
  const [owners, setOwners] = useState(null);
  const [people, setPeople] = useState([]);
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    Promise.all([getAppSetting('promo_channel_owners', {}), listTaskOwners()])
      .then(([o, list]) => { setOwners(o ?? {}); setPeople(list); })
      .catch((err) => setError(err.message));
  }, []);

  async function change(key, value) {
    const prev = owners;
    const next = { ...owners };
    if (value) next[key] = value;
    else delete next[key];
    setOwners(next);
    setSaving(key);
    setError(null);
    try {
      await saveAppSetting('promo_channel_owners', next);
      const channel = TASK_CHANNELS.find((c) => c.key === key);
      const person = people.find((x) => x.id === value);
      logActivity({
        action: 'update',
        entityType: 'setting',
        entityId: 'promo_channel_owners',
        summary: `${channel?.label ?? key} promotion files: ${person ? person.full_name || person.email : 'no owner (every admin)'}`,
        metadata: next,
      });
    } catch (err) {
      setOwners(prev);
      setError(err.message);
    } finally {
      setSaving(null);
    }
  }

  return (
    <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center flex-shrink-0">
          <UserCheck className="w-5 h-5" strokeWidth={2} />
        </div>
        <div>
          <h2 className="text-title-md text-on-surface font-semibold">Promotion file owners</h2>
          <p className="text-body-sm text-on-surface-variant mt-0.5 max-w-md">
            Who gets the reminders for the marketplaces whose files go through their portal: the promotions file and the promo MAP when a promotion starts, and the price change back to Blue when it ends. Without an owner, every admin gets them.
          </p>
        </div>
      </div>

      <div className="mt-4 rounded-xl bg-surface-container-low/60 p-4 space-y-3">
        {owners === null && !error ? (
          <p className="text-body-sm text-on-surface-variant">
            <Loader2 className="w-4 h-4 animate-spin inline mr-1.5 align-middle" />Loading…
          </p>
        ) : TASK_CHANNELS.map((c) => (
          <label key={c.key} className="flex items-center justify-between gap-4">
            <span className="text-label-lg font-medium text-on-surface">{c.label}</span>
            <span className="inline-flex items-center gap-2">
              {saving === c.key && <Loader2 className="w-4 h-4 animate-spin text-on-surface-variant" />}
              <select
                value={owners?.[c.key] ?? ''}
                onChange={(e) => change(c.key, e.target.value || null)}
                disabled={saving !== null || owners === null}
                className="px-3 py-2 rounded-lg border border-outline-variant bg-surface text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
              >
                <option value="">No owner (every admin)</option>
                {people.map((x) => (
                  <option key={x.id} value={x.id}>{x.full_name || x.email}</option>
                ))}
              </select>
            </span>
          </label>
        ))}
        {error && <p role="alert" className="text-body-sm rounded-lg px-3 py-2 bg-error-container/60 text-on-error-container">{error}</p>}
      </div>
    </section>
  );
}

// General warranty per brand (user rule 2026-09-29): one PDF for Stylish and
// one for Azuni; every product of the brand carries it, new ones included.
function WarrantySection() {
  const confirm = useConfirm();
  const [warranties, setWarranties] = useState(null);
  const [busy, setBusy] = useState(null); // brand being uploaded
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    getBrandWarranties().then((w) => setWarranties(w)).catch((err) => { setWarranties({}); setMsg({ tone: 'error', text: err.message }); });
  }, []);

  async function upload(brand, file) {
    setMsg(null);
    const count = await countBrandProducts(brand).catch(() => null);
    const ok = await confirm({
      title: `Use ${file.name} as the ${brand} warranty?`,
      message: `It goes on ${count != null ? `all ${count}` : 'every'} ${brand} product${count === 1 ? '' : 's'} and replaces the warranty file each one has today. New ${brand} products get it automatically.`,
      confirmLabel: 'Use it',
    });
    if (!ok) return;
    setBusy(brand);
    const task = startTask(`${brand} warranty`, { detail: `Uploading ${file.name}…` });
    try {
      const r = await setBrandWarranty(brand, file, { task: task.part(0, 0.9) });
      await task.step('Reloading the warranties…');
      setWarranties(await getBrandWarranties());
      task.finish(`On all ${r.products} ${brand} products`);
      setMsg({ tone: 'success', text: `${file.name} is now the warranty of all ${r.products} ${brand} products.` });
    } catch (err) {
      task.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center flex-shrink-0">
          <ShieldCheck className="w-5 h-5" strokeWidth={2} />
        </div>
        <div>
          <h2 className="text-title-md text-on-surface font-semibold">Warranty documents</h2>
          <p className="text-body-sm text-on-surface-variant mt-0.5 max-w-md">
            One warranty per brand. It goes on every product of the brand — new ones too — and travels wherever the product's warranty does.
          </p>
        </div>
      </div>

      <div className="mt-4 rounded-xl bg-surface-container-low/60 p-4 space-y-2">
        {warranties === null ? (
          <p className="text-body-sm text-on-surface-variant">
            <Loader2 className="w-4 h-4 animate-spin inline mr-1.5 align-middle" />Loading…
          </p>
        ) : WARRANTY_BRANDS.map((brand) => (
          <DocumentRow
            key={brand}
            label={`${brand} warranty`}
            description={`The warranty PDF of every ${brand} product`}
            doc={warranties[brand]?.storage_path ? warranties[brand] : null}
            canEdit
            canRemove={false}
            canPreview={false}
            busy={busy === brand}
            accept=".pdf"
            onUploadFile={(file) => upload(brand, file)}
            onReject={(file) => setMsg({ tone: 'error', text: `${file.name} is not a PDF.` })}
          />
        ))}
      </div>

      {msg && (
        <p role={msg.tone === 'error' ? 'alert' : 'status'} className={`mt-3 text-body-sm rounded-lg px-3 py-2 inline-flex items-start gap-2 ${msg.tone === 'error' ? 'bg-error-container/60 text-on-error-container' : 'bg-surface-container text-on-surface-variant'}`}>
          {msg.tone === 'error' ? <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" /> : <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" />}
          {msg.text}
        </p>
      )}
    </section>
  );
}

function InventorySection() {
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(null); // 'refresh'
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    getInventoryReport().then((r) => setReport(r ?? {})).catch(() => setReport({}));
  }, []);

  async function refresh() {
    setBusy('refresh');
    setMsg(null);
    // One edge-function call: the stripe moves until it answers.
    const task = startTask('Stock refresh', { detail: 'Waiting for Odoo…' });
    try {
      const r = await refreshInventory();
      task.progress(0.85, 'Reloading the report…');
      setReport((await getInventoryReport()) ?? {});
      if (r.ok) task.finish('Stock refreshed');
      else task.fail(describeInventoryPull(r).join(' · ') || 'The stock could not be refreshed.');
      setMsg({ tone: r.ok ? 'success' : 'error', text: describeInventoryPull(r).join(' · ') });
    } catch (err) {
      task.fail(err);
      setMsg({ tone: 'error', text: err.message });
    } finally {
      setBusy(null);
    }
  }

  const markets = report?.markets ?? {};
  // PIM products Odoo has no record of (both markets read the same products).
  const notInOdoo = [...new Set(Object.values(markets).flatMap((r) => (r?.ok ? r.notInOdoo ?? [] : [])))].sort();
  return (
    <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center flex-shrink-0">
          <Package className="w-5 h-5" strokeWidth={2} />
        </div>
        <div>
          <h2 className="text-title-md text-on-surface font-semibold">Stock</h2>
          <p className="text-body-sm text-on-surface-variant mt-0.5 max-w-md">
            Read from Odoo's Calculated Inventory, column "Available for Use" (free stock plus what can be built from components), every 5 minutes and right after a product is created. Shown in the catalog, on each product and in the promotion tables. A product Odoo does not have is "not tracked", never 0.
          </p>
        </div>
      </div>

      <div className="mt-4 rounded-xl bg-surface-container-low/60 p-4 space-y-3">
        {report === null ? (
          <p className="text-body-sm text-on-surface-variant">
            <Loader2 className="w-4 h-4 animate-spin inline mr-1.5 align-middle" />Loading…
          </p>
        ) : (
          STOCK_SOURCES.map(({ key, title }) => {
            const r = markets[key];
            const fine = Boolean(r?.ok);
            return (
              <div key={key} className="flex items-start gap-2 text-body-sm">
                {fine ? (
                  <CheckCircle2 className="w-4 h-4 text-success flex-shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-on-surface-variant flex-shrink-0 mt-0.5" />
                )}
                <div className="min-w-0">
                  <p className="text-on-surface font-medium">{title} <span className="font-normal text-on-surface-variant">— {describeSource(r)}</span></p>
                </div>
              </div>
            );
          })
        )}
        {notInOdoo.length > 0 && (
          <p className="text-body-sm text-on-surface-variant [overflow-wrap:anywhere]">
            {notInOdoo.length} {notInOdoo.length === 1 ? 'product is' : 'products are'} not in Odoo, so not tracked: {notInOdoo.join(', ')}
          </p>
        )}
      </div>

      <div className="mt-4 flex items-center gap-3 flex-wrap">
        <button
          type="button"
          onClick={refresh}
          disabled={busy !== null}
          aria-busy={busy === 'refresh'}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40"
        >
          {busy === 'refresh' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
          Refresh now
        </button>
      </div>

      {msg && (
        <p role={msg.tone === 'error' ? 'alert' : 'status'} className={`mt-3 text-body-sm rounded-lg px-3 py-2 inline-flex items-start gap-2 ${msg.tone === 'error' ? 'bg-error-container/60 text-on-error-container' : 'bg-surface-container text-on-surface-variant'}`}>
          {msg.tone === 'error' ? <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" /> : <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" />}
          {msg.text}
        </p>
      )}
    </section>
  );
}

// PIM → Odoo, one way (user, 2026-11-11: "apenas alguien le dé SAVE en PIM la
// información viaje a Odoo"): a UPC, shipping box or shipping weight saved in
// the PIM is written to the product in Odoo right away, and a new product can
// be created there (odoo-push). The edge function reads the same switch.
function OdooSection() {
  const confirm = useConfirm();
  const descriptionId = useId();
  const [on, setOn] = useState(null); // null while loading
  const [error, setError] = useState(null);
  // What could not go yet and is tried again every hour.
  const [pending, setPending] = useState([]);

  useEffect(() => {
    getAppSetting('odoo_push', { enabled: false })
      .then((value) => setOn(value?.enabled === true))
      .catch((err) => { setOn(false); setError(err.message); });
    listOdooPending().then(setPending).catch(() => {});
  }, []);

  async function toggle(next) {
    if (next && !(await confirm({
      title: 'Send product data to Odoo?',
      message: 'From now on, what the PIM owns of a product — UPC, shipping box (with its volume in m³) and weight, product weight, general title, model name, brand, category, color, material, finish type, HS code, country of origin, main image and marketplace ids — is written to that product in Odoo right away when it is saved in the PIM, and a new product can be created there with it. Every hour the PIM also compares every product with Odoo and writes what differs, and a product both have is ticked “Managed by PIM” there.',
      confirmLabel: 'Turn on',
    }))) return;
    const prev = on;
    setOn(next);
    setError(null);
    try {
      await setOdooPush(next);
    } catch (err) {
      setOn(prev);
      setError(err.message);
    }
  }

  return (
    <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center flex-shrink-0">
            <Send className="w-5 h-5" strokeWidth={2} />
          </div>
          <div>
            <h2 className="text-title-md text-on-surface font-semibold">Odoo</h2>
            <p id={descriptionId} className="text-body-sm text-on-surface-variant mt-0.5 max-w-md">
              One way, PIM to Odoo. When a product’s UPC, shipping box, shipping weight, product weight, general title, model name, brand, category, color, material, finish type, HS code, country of origin, main image or a marketplace id (Aliases) is saved in the PIM — on its page or through a spreadsheet import — it is written to that product in Odoo right away. Every hour the PIM also compares every product with Odoo, writes what differs and ticks “Managed by PIM” on the products both have. The General Title is the product’s Odoo Description. The Volume (m³) is the shipping box’s, worked out by the PIM and sent with the box. A color, material or finish that Odoo’s list does not have yet is added to it. A new product is created in Odoo when its “Create it in Odoo too” box is ticked. The PIM never empties a field in Odoo, never sends half a box, and holds back a UPC that another Odoo product already has. What was sent or held is in the{' '}
              <Link to="/activity" className="text-primary underline underline-offset-2">Activity Log</Link>.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <span className="text-label-lg text-on-surface">{on === null ? '…' : on ? 'On' : 'Off'}</span>
          <Switch checked={on === true} disabled={on === null} onChange={toggle} label="Send product data to Odoo" describedBy={descriptionId} />
        </div>
      </div>
      {pending.length > 0 && (
        <div className="mt-4 rounded-xl bg-surface-container-low/60 p-4 space-y-2">
          <p className="text-label-lg font-medium text-on-surface">
            Waiting for Odoo — tried again every hour
          </p>
          {pending.map((group) => (
            <p key={group.reason} className="text-body-sm text-on-surface-variant [overflow-wrap:anywhere]">
              <span className="text-on-surface font-medium">{group.skus.length} {group.label}:</span>{' '}
              {group.skus.join(', ')}
            </p>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-body-sm rounded-lg px-3 py-2 inline-flex items-start gap-2 bg-error-container/60 text-on-error-container">
          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          {error}
        </p>
      )}
    </section>
  );
}

// The monthly promotion's automation: its switches, what is loaded for this
// month and the next, and "Run now".
function PromoAutomationSection() {
  const confirm = useConfirm();
  const [settings, setSettings] = useState(null);
  const [promotions, setPromotions] = useState(null);
  const [error, setError] = useState(null);
  const [running, setRunning] = useState(false);
  const [runReport, setRunReport] = useState(null);

  useEffect(() => {
    Promise.all([
      getAppSetting('promo_automation', { enabled: true, wix: true, bestbuy: true, walmart_ca: true, walmart_us: true }),
      listPromotions(),
    ])
      .then(([s, promos]) => {
        setSettings({ enabled: true, wix: true, bestbuy: true, walmart_ca: true, walmart_us: true, ...s });
        setPromotions(promos);
      })
      .catch((err) => setError(err.message));
  }, []);

  async function update(patch) {
    const prev = settings;
    const next = { ...settings, ...patch };
    setSettings(next);
    setError(null);
    try {
      await saveAppSetting('promo_automation', next);
      logActivity({
        action: 'update',
        entityType: 'setting',
        entityId: 'promo_automation',
        summary: `Promo automation settings changed: ${Object.entries(patch).map(([k, v]) => `${k} ${v ? 'on' : 'off'}`).join(', ')}`,
        metadata: next,
      });
    } catch (err) {
      setSettings(prev);
      setError(err.message);
    }
  }

  // The two months automation cares about: this one (what the cron applied /
  // would apply) and the next one (what needs loading before its 1st).
  const promoStatus = useMemo(() => {
    if (!promotions) return null;
    const now = new Date();
    const current = periodOf(now);
    const next = periodOf(new Date(now.getFullYear(), now.getMonth() + 1, 1));
    const find = (p) => promotions.find((x) => x.period === p && x.status !== 'ended') ?? null;
    return [
      { period: current, promo: find(current), tag: 'current' },
      { period: next, promo: find(next), tag: 'next' },
    ];
  }, [promotions]);

  async function runNow() {
    const ok = await confirm({
      title: 'Run promotion automation now?',
      message: 'Re-applies what should be live today on both markets (USA + Canada), re-schedules Best Buy and schedules Walmart Canada / USA when they are not yet. Safe to re-run.',
      confirmLabel: 'Run now',
    });
    if (!ok) return;
    setRunning(true);
    setRunReport(null);
    setError(null);
    // One edge-function call: the stripe moves until it answers.
    const task = startTask('Promotion automation', { detail: "Applying today's promotions on Wix, Best Buy and Walmart…" });
    try {
      const r = await runPromoApplyNow();
      setRunReport(r);
      task.progress(0.9, 'Reloading the promotions…');
      setPromotions(await listPromotions());
      if (r?.errors?.length) task.fail(`${r.errors.length} error${r.errors.length === 1 ? '' : 's'} — see Settings`);
      else task.finish(r?.skipped ? `Skipped: ${r.skipped}` : 'Done');
    } catch (err) {
      task.fail(err);
      setError(err.message);
    } finally {
      setRunning(false);
    }
  }

  const summarizeRun = (r) => {
    if (!r) return '';
    if (r.skipped) return `Skipped: ${r.skipped}`;
    const parts = [];
    if (r.target?.us || r.target?.ca) parts.push(`USA "${r.target.us ?? '—'}" · CAN "${r.target.ca ?? '—'}"`);
    if (r.store) parts.push(`${r.store.on_sale} on sale, ${r.store.cleared} cleared`);
    if (r.us) parts.push(`Wix US ${r.us.pushed}/${r.us.linked}`);
    if (r.ca) parts.push(`Wix CA ${r.ca.pushed}/${r.ca.linked}`);
    if (r.wix_owed) parts.push(r.wix_continuing ? `Wix: ${r.wix_owed} more going out in the background` : `Wix: ${r.wix_owed} left`);
    if (r.bestbuy || r.prep) parts.push(`Best Buy ${(r.bestbuy ?? r.prep).listed} scheduled`);
    for (const [key, label] of [['walmart_ca', 'Walmart CA'], ['walmart_ca_prep', 'Walmart CA'], ['walmart_us', 'Walmart US'], ['walmart_us_prep', 'Walmart US']]) {
      const w = r[key];
      if (!w) continue;
      parts.push(w.skipped ? `${label}: ${w.skipped}` : `${label} ${w.attempted} scheduled${w.itemsFailed ? ` (${w.itemsFailed} rejected)` : ''}`);
    }
    if (r.errors?.length) parts.push(`⚠ ${r.errors.length} error${r.errors.length === 1 ? '' : 's'}`);
    return parts.join(' · ') || 'Nothing to do today';
  };

  return (
    <>
      {error && (
        <div role="alert" className="rounded-xl bg-error-container/60 text-on-error-container px-4 py-3 text-body-sm">
          {error}
        </div>
      )}

      <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6 space-y-1">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary-container flex items-center justify-center flex-shrink-0">
              <CalendarClock className="w-5 h-5" strokeWidth={2} />
            </div>
            <div>
              <h2 className="text-title-md text-on-surface font-semibold">Promotion automation</h2>
              <p className="text-body-sm text-on-surface-variant mt-0.5 max-w-md">
                USA: the 1st · Canada: first Thursday (00:00 ET), scheduled a day
                ahead. Channels without a price API keep using the{' '}
                <Link to="/pricing" className="text-primary underline underline-offset-2">promo files</Link>.
              </p>
            </div>
          </div>
          <Switch
            checked={settings?.enabled !== false}
            disabled={!settings}
            onChange={(v) => update({ enabled: v })}
            label="Promotion automation"
          />
        </div>

        <div className="divide-y divide-outline-variant/50 mt-3 sm:ml-13">
          <SettingRow
            title="Wix — SinksDirect Canada & USA"
            description="USA flips the 1st, Canada the first Thursday. Price fields only."
            checked={settings?.wix !== false}
            disabled={!settings || settings?.enabled === false}
            onChange={(v) => update({ wix: v })}
          />
          <SettingRow
            title="Best Buy Canada"
            description="Discounts scheduled the day before Canada’s window — flip by themselves."
            checked={settings?.bestbuy !== false}
            disabled={!settings || settings?.enabled === false}
            onChange={(v) => update({ bestbuy: v })}
          />
          <SettingRow
            title="Walmart Canada"
            description="Promo prices sent through the Walmart API the day before Canada’s window — Walmart turns them on and off by itself."
            checked={settings?.walmart_ca !== false}
            disabled={!settings || settings?.enabled === false}
            onChange={(v) => update({ walmart_ca: v })}
          />
          <SettingRow
            title="Walmart USA"
            description="Promo prices sent through the Walmart API the day before the 1st — Walmart turns them on and off by itself."
            checked={settings?.walmart_us !== false}
            disabled={!settings || settings?.enabled === false}
            onChange={(v) => update({ walmart_us: v })}
          />
        </div>

        <div className="mt-4 rounded-xl bg-surface-container-low/60 p-4 space-y-2">
          <p className="text-label-lg font-medium text-on-surface">Promotion status</p>
          {promoStatus === null ? (
            <p className="text-body-sm text-on-surface-variant">
              <Loader2 className="w-4 h-4 animate-spin inline mr-1.5 align-middle" />Loading…
            </p>
          ) : (
            promoStatus.map(({ period, promo, tag }) => (
              <div key={period} className="flex items-center gap-2 text-body-sm flex-wrap">
                {promo ? (
                  <CheckCircle2 className="w-4 h-4 text-success flex-shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-on-surface-variant flex-shrink-0" />
                )}
                <span className="text-on-surface font-medium">{monthLabel(period)}</span>
                <span className="text-on-surface-variant">
                  {promo
                    ? `${promo.sku_count} SKUs${promo.bb_schedule ? ` · Best Buy ✓` : ' · Best Buy pending'}`
                    : tag === 'next'
                      ? 'not loaded yet'
                      : 'no promotion'}
                </span>
              </div>
            ))
          )}
        </div>

        <div className="mt-4 flex items-center gap-3 flex-wrap">
          <button
            type="button"
            onClick={runNow}
            disabled={running || settings?.enabled === false}
            aria-busy={running}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-full border border-outline-variant text-label-md text-on-surface hover:bg-surface-container-low transition-colors disabled:opacity-40"
          >
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            Run now
          </button>
          <p className="text-body-sm text-on-surface-variant inline-flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5" />
            Next run: {monthLabel(periodOf(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 1)))} 1, 00:00.
          </p>
        </div>

        {runReport && (
          <p role={runReport.errors?.length ? 'alert' : 'status'} className={`mt-2 text-body-sm rounded-lg px-3 py-2 inline-flex items-center gap-2 ${runReport.errors?.length ? 'bg-error-container/60 text-on-error-container' : 'bg-surface-container text-on-surface-variant'}`}>
            {runReport.errors?.length ? <AlertTriangle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            {summarizeRun(runReport)}
          </p>
        )}
      </section>
    </>
  );
}

// The page's menu (user, 2026-11-23: "un menú dentro de Settings que seccione
// todo, y en una parte diga como Security"). One section at a time, named in
// the address (?section=), so a link can open the right one. "Your account" is
// for everyone; the PIM's own rules are shown to admins only — the database
// refuses them to anyone else whatever the page shows.
const SECTIONS = [
  { key: 'security', label: 'Security', icon: KeyRound, group: 'Your account' },
  { key: 'promotions', label: 'Promotions', icon: CalendarClock, group: 'PIM rules', admin: true },
  { key: 'warranty', label: 'Warranty documents', icon: ShieldCheck, group: 'PIM rules', admin: true },
  { key: 'stock', label: 'Stock', icon: Package, group: 'PIM rules', admin: true },
  { key: 'odoo', label: 'Odoo', icon: Send, group: 'PIM rules', admin: true },
  { key: 'retailers', label: 'Retailer files', icon: FileSpreadsheet, group: 'PIM rules', admin: true },
  { key: 'assistant', label: 'Assistant', icon: MessageCircle, group: 'PIM rules', admin: true },
];

export default function SettingsPage() {
  const { isAdmin } = useAuth();
  const [params] = useSearchParams();
  const sections = SECTIONS.filter((s) => !s.admin || isAdmin);
  // An unknown section, or one this person may not see, opens the first.
  const active = sections.find((s) => s.key === params.get('section')) ?? sections[0];
  const groups = [...new Set(sections.map((s) => s.group))];

  return (
    <div className="max-w-5xl">
      <div className="mb-6">
        <h1 className="text-display-lg text-on-surface">Settings</h1>
        <p className="text-body-md text-on-surface-variant mt-1">
          {isAdmin ? 'Your account, and the rules for what the PIM does on its own.' : 'Your account in the PIM.'}
        </p>
      </div>

      <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-10">
        {/* A column that stays in view from lg; under it, a strip that scrolls inside itself. */}
        <nav
          aria-label="Settings sections"
          className="mb-6 lg:mb-0 lg:sticky lg:top-8 lg:self-start flex gap-1 max-w-full overflow-x-auto scrollbar-hide lg:block lg:overflow-visible lg:space-y-5"
        >
          {groups.map((group) => (
            <div key={group} role="group" aria-label={group} className="contents lg:block">
              <p aria-hidden className="hidden lg:block px-3 mb-1.5 text-label-md font-medium text-on-surface-variant">{group}</p>
              <ul className="contents lg:block lg:space-y-0.5">
                {sections.filter((s) => s.group === group).map((s) => {
                  const current = s.key === active.key;
                  return (
                    <li key={s.key} className="flex-shrink-0">
                      <Link
                        to={`/settings?section=${s.key}`}
                        aria-current={current ? 'page' : undefined}
                        className={`flex items-center gap-2 px-3 py-2 rounded-lg text-label-md whitespace-nowrap transition-colors ${
                          current
                            ? 'bg-secondary-container text-on-secondary-container font-semibold'
                            : 'text-secondary hover:bg-surface-container-high'
                        }`}
                      >
                        <s.icon className="w-4 h-4 flex-shrink-0" aria-hidden />
                        {s.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className="min-w-0 max-w-3xl space-y-6">
          {active.key === 'security' && <SecuritySettings />}
          {active.key === 'promotions' && (
            <>
              <PromoAutomationSection />
              <PromoOwnersSection />
            </>
          )}
          {active.key === 'warranty' && <WarrantySection />}
          {active.key === 'stock' && <InventorySection />}
          {active.key === 'odoo' && <OdooSection />}
          {active.key === 'retailers' && <RetailerFilesSection />}
          {active.key === 'assistant' && <AssistantSettings />}
        </div>
      </div>
    </div>
  );
}
