import { Navigate, Route, Routes } from 'react-router';
import { LandingPage } from '../pages/Landing/LandingPage.jsx';
import { LoginPage } from '../pages/Login/LoginPage.jsx';
import { RegisterPage } from '../pages/Register/RegisterPage.jsx';
import { DashboardPage } from '../pages/Dashboard/DashboardPage.jsx';
import { EditorPage } from '../pages/Editor/EditorPage.jsx';
import { ProfilePage } from '../pages/Profile/ProfilePage.jsx';
import { SettingsPage } from '../pages/Settings/SettingsPage.jsx';
import { ProtectedRoute } from './ProtectedRoute.jsx';

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />

      <Route element={<ProtectedRoute />}>
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/documents/:id" element={<EditorPage />} />
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
