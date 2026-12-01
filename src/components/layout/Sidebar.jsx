import { useEffect, useRef } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Package,
  Image as ImageIcon,
  Share2,
  FileSpreadsheet,
  Activity,
  BarChart3,
  Settings,
  Users,
  History,
  Plus,
  X,
  DollarSign,
  Target,
  MessageCircle,
  LayoutGrid,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { useAuth } from '@/features/auth/AuthContext';
import { useAssistantAccess } from '@/features/assistant/hooks/useAssistantAccess';
import { prefetchRoute } from '@/lib/routePrefetch';

const NAV_ITEMS = [
  { to: '/', icon: LayoutDashboard, label: 'Dashboard', prefetch: 'dashboard' },
  { to: '/catalog', icon: Package, label: 'Catalog', prefetch: 'catalog' },
  { to: '/assets', icon: ImageIcon, label: 'Assets', soon: true, prefetch: 'comingSoon' },
  { to: '/syndication', icon: Share2, label: 'Syndication', prefetch: 'syndication' },
  { to: '/templates', icon: FileSpreadsheet, label: 'Templates', prefetch: 'templates' },
  { to: '/pricing', icon: DollarSign, label: 'Pricing', prefetch: 'pricing' },
  { to: '/listing-health', icon: Activity, label: 'Listing Health', prefetch: 'listingHealth' },
  { to: '/analytics', icon: BarChart3, label: 'Analytics', prefetch: 'analytics' },
  { to: '/scorecard', icon: Target, label: 'EOS ScoreCard', prefetch: 'scorecard' },
  // Only for the people on the assistant's list (app_settings 'assistant').
  { to: '/assistant', icon: MessageCircle, label: 'Assistant', assistantOnly: true, prefetch: 'assistant' },
  { to: '/users', icon: Users, label: 'Users', adminOnly: true, prefetch: 'users' },
  { to: '/activity', icon: History, label: 'Activity Log', adminOnly: true, prefetch: 'activity' },
  // Everyone: their own password is there (Security). The PIM's rules inside it are for admins.
  { to: '/settings', icon: Settings, label: 'Settings', prefetch: 'settings' },
];

// The company's apps are listed on the Stylish Hub (user, 2026-12-01: "colócale
// el botón en PIM hacia Stylish Hub"): the same button, in the same place, as
// the Product Label Generator has.
const HUB_URL = 'https://stylish-hub.vercel.app/';

export default function Sidebar({ open = false, onClose }) {
  const navigate = useNavigate();
  const { isAdmin, canEdit } = useAuth();
  const assistant = useAssistantAccess();
  const navItems = NAV_ITEMS.filter((item) => (!item.adminOnly || isAdmin) && (!item.assistantOnly || assistant === true));
  const closeRef = useRef(null);

  // Escape closes the mobile drawer
  useEffect(() => {
    if (!open) return;
    function onKey(e) {
      if (e.key === 'Escape') onClose?.();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // The opened drawer takes focus (its close button) and gives it back to
  // "Open menu" when it closes.
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement;
    // One frame later: on the first frame the drawer is still `invisible`
    // (its visibility flips as the slide starts) and can't take focus.
    const id = requestAnimationFrame(() => requestAnimationFrame(() => closeRef.current?.focus()));
    return () => {
      cancelAnimationFrame(id);
      if (prev instanceof HTMLElement) prev.focus();
    };
  }, [open]);

  return (
    <>
      {/* Mobile backdrop */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/40 lg:hidden animate-fade-in"
          onClick={onClose}
          aria-hidden
        />
      )}

      <aside
        id="app-sidebar"
        aria-label="Main menu"
        // Below lg the open drawer is a modal over the page.
        role={open ? 'dialog' : undefined}
        aria-modal={open || undefined}
        className={cn(
          'fixed left-0 top-0 h-full flex flex-col w-64 bg-surface-container-low border-r border-outline-variant z-50 transition-[transform,visibility] duration-200',
          'lg:translate-x-0',
          // Closed below lg: also invisible, so its links leave the Tab
          // order (visibility flips at the end of the slide — same look).
          open ? 'translate-x-0' : '-translate-x-full max-lg:invisible',
        )}
      >
      {/* Brand */}
      <div className="p-6 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <img src="/brand/icon.svg" alt="" className="w-11 h-11 flex-shrink-0" />
          <div className="flex flex-col leading-tight">
            <span className="text-title-lg text-primary">Stylish PIM</span>
            <span className="text-label-md text-on-surface-variant">Enterprise Edition</span>
          </div>
        </div>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          className="relative p-2 rounded-full text-on-surface-variant hover:bg-surface-container-high transition-colors lg:hidden flex-shrink-0 after:absolute after:-inset-1"
          aria-label="Close menu"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Nav items */}
      <nav className="flex-1 px-4 space-y-1 overflow-y-auto">
        {navItems.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            onClick={onClose}
            // Start downloading the route's chunk while the pointer travels —
            // by click time it's usually already in the module cache.
            onPointerEnter={() => prefetchRoute(item.prefetch)}
            onFocus={() => prefetchRoute(item.prefetch)}
            className={({ isActive }) =>
              cn(
                'flex items-center gap-2 px-4 py-2 rounded-lg transition-colors',
                isActive
                  ? 'bg-secondary-container text-on-secondary-container font-semibold'
                  : 'text-secondary hover:bg-surface-container-high'
              )
            }
          >
            <item.icon className="w-5 h-5" />
            <span className="text-label-md">{item.label}</span>
            {item.soon && (
              <span className="ml-auto text-label-sm px-1.5 py-0.5 rounded-full bg-surface-container-high text-on-surface-variant">
                Soon
              </span>
            )}
          </NavLink>
        ))}
      </nav>

      {/* Footer: the primary CTA (hidden for read-only viewers), then the way
          back to the Stylish Hub, for everyone. A real link: the browser's own
          menu and Ctrl / Cmd + click open it in another tab. */}
      <div className="p-4 space-y-2">
        {canEdit && (
          <button
            type="button"
            onClick={() => {
              onClose?.();
              navigate('/catalog?new=1');
            }}
            className="w-full bg-primary text-on-primary py-2 px-4 rounded-lg font-semibold flex items-center justify-center gap-2 hover:opacity-90 transition-opacity text-label-md"
          >
            <Plus className="w-4 h-4" />
            New Product
          </button>
        )}
        <a
          href={HUB_URL}
          className="w-full py-2 px-4 rounded-lg border border-outline-variant text-on-surface flex items-center justify-center gap-2 hover:bg-surface-container-high transition-colors text-label-md"
        >
          <LayoutGrid className="w-4 h-4" />
          Stylish Hub
        </a>
      </div>
      </aside>
    </>
  );
}