import { Link } from 'react-router-dom';
import { ArrowRight, Boxes, Database, Monitor, Plug, Server, Sparkles, Tablet } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

const PORTALS = [
  {
    id: 'engineer',
    to: '/engineer',
    icon: Monitor,
    eyebrow: 'For engineers · PCs and laptops',
    title: 'Engineer portal',
    text: 'Ask Claude about stock, cost, suppliers, shortages and what to reorder. Answers come with info boxes, comparison tables and item cards.',
    bullets: ['Ask Claude in plain English', 'Read-only dashboard', 'Connect Claude to your own account'],
    accent: 'from-brand-600 to-brand-800',
  },
  {
    id: 'kiosk',
    to: '/kiosk',
    icon: Tablet,
    eyebrow: 'Inventory room · Raspberry Pi 7" touchscreen',
    title: 'Inventory kiosk',
    text: 'Tap an item, then Take out or Return. Every change is logged and shows up live on every screen.',
    bullets: ['Big −1 / −5 / +1 / +5 buttons', 'Live WebSocket updates', 'Admin Excel sync'],
    accent: 'from-kiosk-red to-kiosk-redDark',
  },
];

/** Public home page: pick a portal (one app, two portals) or learn how to use the inventory inside Claude. */
export default function LandingPage() {
  const { isAuthenticated, user } = useAuth();
  const target = (p) => (isAuthenticated ? p.to : `/login?ui=${p.id}`);

  return (
    <div className="min-h-full bg-gradient-to-b from-brand-950 via-brand-900 to-slate-900 text-white">
      <div className="mx-auto max-w-6xl px-5 py-8 sm:py-12">
        <header className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white/10 ring-1 ring-white/20">
            <Boxes className="h-6 w-6" />
          </div>
          <div>
            <p className="text-lg font-extrabold">Smart Inventory</p>
            <p className="text-xs text-brand-200">Inventory room · Claude · MCP</p>
          </div>
          <div className="ml-auto text-sm">
            {isAuthenticated ? (
              <span className="text-brand-200">Signed in as <strong className="text-white">{user?.name}</strong></span>
            ) : (
              <Link to="/login" className="rounded-xl bg-white/10 px-4 py-2 font-semibold ring-1 ring-white/20 hover:bg-white/15">
                Sign in
              </Link>
            )}
          </div>
        </header>

        <section className="mt-10 max-w-3xl sm:mt-14">
          <p className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-brand-100 ring-1 ring-white/15">
            <Sparkles className="h-3.5 w-3.5 text-kiosk-amber" /> Answers written by Claude from live inventory data
          </p>
          <h1 className="mt-4 text-4xl font-extrabold leading-tight sm:text-5xl">
            Know what's in stock.
            <br />
            <span className="text-kiosk-amber">Collect it at the kiosk.</span>
          </h1>
          <p className="mt-4 max-w-2xl text-base text-brand-100">
            Engineers ask questions on their PCs or in Claude; the inventory room runs a touchscreen kiosk. Both read and write the same
            live MongoDB inventory.
          </p>
        </section>

        <section className="mt-10 grid gap-5 md:grid-cols-2">
          {PORTALS.map((p) => (
            <Link
              key={p.id}
              to={target(p)}
              className="group flex flex-col overflow-hidden rounded-3xl bg-white text-slate-900 shadow-2xl transition hover:-translate-y-0.5"
            >
              <div className={`flex items-center gap-3 bg-gradient-to-r ${p.accent} px-6 py-5 text-white`}>
                <p.icon className="h-8 w-8" />
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-widest text-white/80">{p.eyebrow}</p>
                  <p className="text-2xl font-extrabold">{p.title}</p>
                </div>
              </div>
              <div className="flex flex-1 flex-col p-6">
                <p className="text-sm text-slate-600">{p.text}</p>
                <ul className="mt-4 space-y-1.5 text-sm text-slate-700">
                  {p.bullets.map((b) => (
                    <li key={b} className="flex items-center gap-2">
                      <span className="h-1.5 w-1.5 rounded-full bg-brand-500" /> {b}
                    </li>
                  ))}
                </ul>
                <span className="mt-6 inline-flex items-center gap-2 text-sm font-bold text-brand-700 group-hover:gap-3">
                  Open {p.title.toLowerCase()} <ArrowRight className="h-4 w-4" />
                </span>
              </div>
            </Link>
          ))}
        </section>

        <section className="mt-5 grid gap-5 md:grid-cols-[1.2fr_1fr]">
          <Link
            to={isAuthenticated ? '/engineer/connect' : '/login?ui=engineer'}
            className="flex items-start gap-4 rounded-3xl bg-white/5 p-6 ring-1 ring-white/10 transition hover:bg-white/10"
          >
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-kiosk-amber text-kiosk-ink">
              <Plug className="h-6 w-6" />
            </span>
            <div>
              <p className="text-lg font-bold">Use it inside Claude</p>
              <p className="mt-1 text-sm text-brand-100">
                Add the inventory as a connector in Claude on the web, desktop or phone and ask “What do we need to order?” from anywhere.
              </p>
              <span className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-kiosk-amber">
                Connector set-up <ArrowRight className="h-4 w-4" />
              </span>
            </div>
          </Link>
          <div className="rounded-3xl bg-white/5 p-6 text-sm ring-1 ring-white/10">
            <p className="font-bold">How it fits together</p>
            <ul className="mt-3 space-y-2 text-brand-100">
              <li className="flex items-center gap-2"><Monitor className="h-4 w-4 shrink-0" /> Engineer portal → MCP server → Claude + read-only tools</li>
              <li className="flex items-center gap-2"><Tablet className="h-4 w-4 shrink-0" /> Kiosk → Inventory backend (REST + live WebSocket)</li>
              <li className="flex items-center gap-2"><Server className="h-4 w-4 shrink-0" /> MCP server → backend read-only API</li>
              <li className="flex items-center gap-2"><Database className="h-4 w-4 shrink-0" /> Backend → MongoDB (items, costs, stock log)</li>
            </ul>
          </div>
        </section>
      </div>
    </div>
  );
}
