import { Navigate, Route, Routes } from 'react-router-dom';
import ProtectedRoute from './components/ProtectedRoute';
import LandingPage from './pages/LandingPage';
import LoginPage from './pages/LoginPage';
import EngineerPortal from './pages/EngineerPortal';
import KioskDashboard from './pages/KioskDashboard';

/**
 * One app, two portals:
 *   /            public landing page (pick a portal, connector info)
 *   /engineer/*  Engineer portal for PCs: Ask Claude · Dashboard · Connect Claude
 *   /kiosk       Raspberry Pi 7" touchscreen kiosk
 */
export default function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/engineer/*"
        element={
          <ProtectedRoute roles={['admin', 'user']}>
            <EngineerPortal />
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
      {/* Old links to the employee page keep working */}
      <Route path="/employee/*" element={<Navigate to="/engineer" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
