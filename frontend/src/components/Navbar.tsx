import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore, type UserRole } from '../stores/useAuthStore';
import { Landmark, ArrowLeftRight, History, LayoutDashboard, LogOut, ShieldCheck, UserCheck, User, ClipboardList, WalletCards } from 'lucide-react';

const roleBadges = {
  customer: { label: 'Khách hàng', icon: User, color: 'bg-blue-500/20 text-blue-300 border-blue-500/40' },
  operator: { label: 'Giao dịch viên', icon: UserCheck, color: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  auditor: { label: 'Kiểm toán viên', icon: ClipboardList, color: 'bg-violet-500/20 text-violet-300 border-violet-500/40' },
  admin: { label: 'Quản trị viên', icon: ShieldCheck, color: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
} satisfies Record<UserRole, { label: string; icon: typeof User; color: string }>;

function renderRoleBadge(role?: UserRole) {
  if (!role) return null;

  const { label, icon: Icon, color } = roleBadges[role];
  return (
    <span className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${color}`}>
      <Icon size={13} /> {label}
    </span>
  );
}

export const Navbar: React.FC = () => {
  const { user, logout } = useAuthStore();
  const navigate = useNavigate();
  const canUseCustomerLinks = user?.role === 'customer' || user?.role === 'admin';
  const canManageAccounts = user?.role === 'operator' || user?.role === 'admin';
  const canAudit = user?.role === 'auditor' || user?.role === 'admin';
  const linkClass = 'flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium hover:bg-slate-800';

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <nav className="bg-slate-900 text-white shadow-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex min-h-16 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
          <div className="flex items-center space-x-3">
            <Landmark className="h-8 w-8 text-blue-400" />
            <span className="font-bold text-xl tracking-wide">DIGITAL BANK</span>
          </div>

          {(canUseCustomerLinks || canManageAccounts || canAudit) && (
            <div className="order-last flex w-full flex-wrap gap-1 lg:order-none lg:w-auto">
              {canUseCustomerLinks && (
                <>
                  <Link to="/" className={linkClass}>
                    <LayoutDashboard aria-hidden="true" size={18} /> Tổng quan
                  </Link>
                  <Link to="/transfer" className={linkClass}>
                    <ArrowLeftRight aria-hidden="true" size={18} /> Chuyển khoản
                  </Link>
                  <Link to="/transactions" className={linkClass}>
                    <History aria-hidden="true" size={18} /> Lịch sử
                  </Link>
                </>
              )}
              {canManageAccounts && (
                <Link to="/operator" className={linkClass}>
                  <WalletCards aria-hidden="true" size={18} /> Quản lý tài khoản
                </Link>
              )}
              {canAudit && (
                <Link to="/auditor" className={linkClass}>
                  <ClipboardList aria-hidden="true" size={18} /> Kiểm toán
                </Link>
              )}
            </div>
          )}

          {/* User info: Họ tên + Vai trò */}
          <div className="flex items-center space-x-3">
            <div className="flex items-center gap-2.5 bg-slate-800/80 px-3.5 py-1.5 rounded-xl border border-slate-700/60">
              <span className="max-w-32 truncate text-sm font-semibold text-slate-100 sm:max-w-40">
                {user?.fullName || user?.phone || user?.email || '—'}
              </span>
              {renderRoleBadge(user?.role)}
            </div>

            <button
              onClick={handleLogout}
              className="p-2 hover:bg-red-600/20 text-red-400 hover:text-red-300 rounded-lg transition"
              title="Đăng xuất"
            >
              <LogOut size={20} />
            </button>
          </div>
        </div>
      </div>
    </nav>
  );
};
