import React from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuthStore, type UserRole } from '../stores/useAuthStore';

interface ProtectedRouteProps {
  allowedRoles?: UserRole[];
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ allowedRoles }) => {
  const token = useAuthStore((state) => state.token);
  const user = useAuthStore((state) => state.user);
  const { pathname } = useLocation();

  if (!token) {
    return <Navigate to="/login" replace />;
  }

  if (allowedRoles) {
    if (!user) {
      return <p role="status" className="p-8">Đang tải thông tin người dùng...</p>;
    }

    if (!allowedRoles.includes(user.role)) {
      if (pathname !== '/') return <Navigate to="/" replace />;
      return <p role="alert" className="p-8">403 — Bạn không có quyền truy cập trang này.</p>;
    }
  }

  return <Outlet />;
};
