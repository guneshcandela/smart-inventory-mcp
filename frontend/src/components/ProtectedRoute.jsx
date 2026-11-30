import { Navigate, useLocation } from 'react-router-dom';
import { LoaderCircle, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

/**
 * Guards a route: requires a logged-in user and (optionally) one of `roles`.
 *   <ProtectedRoute roles={['admin']}>...</ProtectedRoute>
 */
export default function ProtectedRoute({ children, roles }) {
  const { isAuthenticated, user, checking } = useAuth();
  const location = useLocation();

  if (checking) {
    return (
      <div className="flex h-full items-center justify-center gap-3 text-slate-500">
        <LoaderCircle className="h-6 w-6 animate-spin" />
        <span className="text-sm font-medium">Checking your session…</span>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  if (roles && !roles.includes(user.role)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <ShieldCheck className="h-10 w-10 text-amber-500" />
        <h1 className="text-xl font-bold">Access restricted</h1>
        <p className="max-w-sm text-sm text-slate-500">
          This area needs the <strong>{roles.join(' or ')}</strong> role. You are signed in as <strong>{user.role}</strong>.
        </p>
      </div>
    );
  }

  return children;
}
