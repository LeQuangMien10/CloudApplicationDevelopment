import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { DashboardPage } from './pages/DashboardPage';
import { TransferPage } from './pages/TransferPage';
import { HistoryPage } from './pages/HistoryPage';
import { OperatorPage } from './pages/OperatorPage';
import { AuditorPage } from './pages/AuditorPage';
import { ProtectedRoute } from './routes/ProtectedRoute';
import { Navbar } from './components/Navbar';
import { api } from './services/api';
import { useAuthStore, type User } from './stores/useAuthStore';

function App() {
  useEffect(() => {
    // LoginPage tải hồ sơ cho phiên mới. Ở đây chỉ khôi phục phiên khi mở app.
    const { token, setUser, logout } = useAuthStore.getState();
    if (!token) return;

    const controller = new AbortController();
    const isCurrentSession = () =>
      !controller.signal.aborted && useAuthStore.getState().token === token;

    void api.get<User>('/auth/me', { signal: controller.signal })
      .then(({ data }) => {
        if (isCurrentSession()) setUser(data);
      })
      .catch(() => {
        if (isCurrentSession()) logout();
      });

    return () => controller.abort();
  }, []);

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />

        <Route element={<ProtectedRoute />}>
          <Route
            element={
              <div className="min-h-screen bg-slate-50">
                <Navbar />
                <main>
                  <Outlet />
                </main>
              </div>
            }
          >
            <Route path="/" element={<DashboardPage />} />
            <Route path="/transfer" element={<TransferPage />} />
            <Route path="/transactions" element={<HistoryPage />} />
            <Route element={<ProtectedRoute allowedRoles={['operator', 'admin']} />}>
              <Route path="/operator" element={<OperatorPage />} />
            </Route>
            <Route element={<ProtectedRoute allowedRoles={['auditor', 'admin']} />}>
              <Route path="/auditor" element={<AuditorPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

export default App;
