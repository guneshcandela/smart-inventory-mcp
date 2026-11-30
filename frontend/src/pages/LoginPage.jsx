import { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Boxes,
  Eye,
  EyeOff,
  LoaderCircle,
  Lock,
  Mail,
  Monitor,
  Server,
  ShieldCheck,
  Tablet,
  User,
  Zap,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiError } from '../api/axiosClient';

const DEMO = {
  admin: { email: 'admin@company.com', password: 'Admin@123' },
  user: { email: 'employee@company.com', password: 'User@123' },
};

const INTERFACES = [
  {
    id: 'employee',
    title: 'Employee PC UI',
    subtitle: 'Ask in plain English · FastMCP',
    icon: Monitor,
  },
  {
    id: 'kiosk',
    title: 'Pi Kiosk UI',
    subtitle: '7" touchscreen · REST + WebSocket',
    icon: Tablet,
  },
];

export default function LoginPage() {
  const { login, isAuthenticated, checking, preferredUi, setPreferredUi } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();

  const fromPath = location.state?.from;
  const initialUi = params.get('ui') || (fromPath === '/kiosk' ? 'kiosk' : fromPath === '/employee' ? 'employee' : preferredUi);

  const [ui, setUi] = useState(initialUi === 'kiosk' ? 'kiosk' : 'employee');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
  }, [email, password]);

  if (!checking && isAuthenticated && !busy) {
    return <Navigate to={ui === 'kiosk' ? '/kiosk' : '/employee'} replace />;
  }

  async function doLogin(credentials, source) {
    setBusy(source);
    setError('');
    try {
      await login(credentials.email.trim(), credentials.password);
      setPreferredUi(ui);
      navigate(ui === 'kiosk' ? '/kiosk' : '/employee', { replace: true });
    } catch (err) {
      setError(apiError(err, 'Login failed'));
      setBusy(null);
    }
  }

  const onSubmit = (event) => {
    event.preventDefault();
    if (!email || !password) {
      setError('Enter your email and password');
      return;
    }
    doLogin({ email, password }, 'form');
  };

  return (
    <div className="flex min-h-full bg-gradient-to-br from-brand-950 via-brand-900 to-slate-900">
      {/* Architecture side panel (large screens only, hidden on the 7" kiosk) */}
      <aside className="relative hidden w-[44%] flex-col justify-between overflow-hidden p-12 text-white xl:flex">
        <div className="absolute -left-24 -top-24 h-96 w-96 rounded-full bg-brand-500/20 blur-3xl" />
        <div className="absolute -bottom-32 right-0 h-96 w-96 rounded-full bg-kiosk-amber/10 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20">
            <Boxes className="h-6 w-6" />
          </div>
          <div>
            <p className="text-lg font-bold">Smart Inventory</p>
            <p className="text-xs text-brand-200">Inventory room · Claude · MCP</p>
          </div>
        </div>

        <div className="relative space-y-6">
          <h1 className="text-4xl font-extrabold leading-tight">
            Ask about stock in plain language.
            <br />
            <span className="text-kiosk-amber">Collect it at the kiosk.</span>
          </h1>
          <div className="space-y-3 text-sm">
            {[
              { icon: Monitor, title: 'Employee PCs', text: 'Prompt bar → FastMCP server over HTTPS → read-only tools' },
              { icon: Tablet, title: 'Raspberry Pi kiosk', text: 'Touch stock updates → REST + live WebSocket feed' },
              { icon: Zap, title: 'Claude (web · mobile · desktop)', text: 'MCP over HTTPS via Cloudflare Tunnel / Tailscale' },
              { icon: Server, title: 'Inventory Backend', text: 'Express · MongoDB · Excel ingestion · audit log' },
            ].map(({ icon: Icon, title, text }) => (
              <div key={title} className="flex items-start gap-3 rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
                <Icon className="mt-0.5 h-5 w-5 shrink-0 text-brand-200" />
                <div>
                  <p className="font-semibold">{title}</p>
                  <p className="text-brand-200">{text}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
        <p className="relative text-xs text-brand-300">Example: “How many ESP32 boards are in stock?” → get_stock → backend → MongoDB → answer</p>
      </aside>

      {/* Login card */}
      <main className="flex flex-1 items-center justify-center p-3 sm:p-6 [@media(max-height:540px)]:p-2">
        <div className="w-full max-w-[560px] rounded-3xl bg-white p-5 shadow-2xl sm:p-7 [@media(max-height:540px)]:p-4">
          <div className="mb-4 flex items-center gap-3 xl:hidden [@media(max-height:540px)]:hidden">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-white">
              <Boxes className="h-5 w-5" />
            </div>
            <div>
              <p className="text-base font-bold leading-tight">Smart Inventory</p>
              <p className="text-xs text-slate-500">Sign in to continue</p>
            </div>
          </div>
          <h2 className="hidden text-2xl font-extrabold text-slate-900 xl:block">Welcome back</h2>
          <p className="mb-4 hidden text-sm text-slate-500 xl:block">Choose an interface and sign in.</p>

          {/* Interface choice */}
          <div className="mb-4 grid grid-cols-2 gap-2 [@media(max-height:540px)]:mb-3" role="radiogroup" aria-label="Interface">
            {INTERFACES.map(({ id, title, subtitle, icon: Icon }) => {
              const active = ui === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setUi(id)}
                  className={`flex min-h-[56px] items-center gap-3 rounded-2xl border-2 px-3 py-2 text-left transition ${
                    active ? 'border-brand-600 bg-brand-50' : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <Icon className={`h-6 w-6 shrink-0 ${active ? 'text-brand-600' : 'text-slate-400'}`} />
                  <span>
                    <span className="block text-sm font-bold text-slate-900">{title}</span>
                    <span className="block text-[11px] leading-tight text-slate-500">{subtitle}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <form onSubmit={onSubmit} className="space-y-3" noValidate>
            <label className="block">
              <span className="sr-only">Email</span>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="email"
                  autoComplete="username"
                  placeholder="you@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="input min-h-[48px] pl-10"
                />
              </div>
            </label>
            <label className="block">
              <span className="sr-only">Password</span>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="input min-h-[48px] pl-10 pr-12"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </label>

            {error && (
              <p className="rounded-xl bg-red-50 px-4 py-2.5 text-sm font-medium text-red-700 ring-1 ring-red-200" role="alert">
                {error}
              </p>
            )}

            <button type="submit" disabled={Boolean(busy)} className="btn-primary min-h-[52px] w-full text-base">
              {busy === 'form' ? <LoaderCircle className="h-5 w-5 animate-spin" /> : null}
              Sign in to {ui === 'kiosk' ? 'Kiosk' : 'Employee UI'}
            </button>
          </form>

          <div className="my-4 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400 [@media(max-height:540px)]:my-2.5">
            <span className="h-px flex-1 bg-slate-200" />
            One-click demo
            <span className="h-px flex-1 bg-slate-200" />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => doLogin(DEMO.admin, 'admin')}
              className="flex min-h-[56px] items-center justify-center gap-2 rounded-2xl bg-slate-900 px-3 text-sm font-bold text-white transition hover:bg-slate-800 active:scale-[0.98] disabled:opacity-50"
            >
              {busy === 'admin' ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <ShieldCheck className="h-5 w-5 text-kiosk-amber" />}
              Demo Admin
            </button>
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => doLogin(DEMO.user, 'user')}
              className="flex min-h-[56px] items-center justify-center gap-2 rounded-2xl bg-brand-50 px-3 text-sm font-bold text-brand-700 ring-1 ring-brand-200 transition hover:bg-brand-100 active:scale-[0.98] disabled:opacity-50"
            >
              {busy === 'user' ? <LoaderCircle className="h-5 w-5 animate-spin" /> : <User className="h-5 w-5" />}
              Demo Employee
            </button>
          </div>
          <p className="mt-3 text-center text-[11px] text-slate-400 [@media(max-height:540px)]:mt-2">
            admin@company.com / Admin@123 · employee@company.com / User@123
          </p>
        </div>
      </main>
    </div>
  );
}
