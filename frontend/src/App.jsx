import { Navigate, Route, Routes } from 'react-router-dom';
import ProtectedRoute from './components/ProtectedRoute';
import { useAuth } from './context/AuthContext';
import LoginPage from './pages/LoginPage';
import EmployeeQueryUI from './pages/EmployeeQueryUI';
import KioskDashboard from './pages/KioskDashboard';

function HomeRedirect() {
  const { isAuthenticated, checking, preferredUi } = useAuth();
  if (checking) return null;
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  return <Navigate to={preferredUi === 'kiosk' ? '/kiosk' : '/employee'} replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/employee"
        element={
          <ProtectedRoute roles={['admin', 'user']}>
            <EmployeeQueryUI />
          </ProtectedRoute>
        }
      />
      <Route
        path="/kiosk"
        element={
          <ProtectedRoute roles={['admin', 'user']}>
            <KioskDashboard />
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<HomeRedirect />} />
    </Routes>
  );
}
