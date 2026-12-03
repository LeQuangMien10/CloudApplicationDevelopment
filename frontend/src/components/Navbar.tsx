import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore, type UserRole } from '../stores/useAuthStore';
import { Landmark, ArrowLeftRight, History, LayoutDashboard, LogOut, ShieldCheck, UserCheck, User, ClipboardList } from 'lucide-react';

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

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <nav className="bg-slate-900 text-white shadow-md">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          <div className="flex items-center space-x-3">
            <Landmark className="h-8 w-8 text-blue-400" />
            <span className="font-bold text-xl tracking-wide">DIGITAL BANK</span>
          </div>

          <div className="flex space-x-4">
            <Link to="/" className="flex items-center gap-1.5 px-3 py-2 rounded-md hover:bg-slate-800 text-sm font-medium">
              <LayoutDashboard size={18} /> Tổng quan
            </Link>
            <Link to="/transfer" className="flex items-center gap-1.5 px-3 py-2 rounded-md hover:bg-slate-800 text-sm font-medium">
              <ArrowLeftRight size={18} /> Chuyển khoản
            </Link>
            <Link to="/transactions" className="flex items-center gap-1.5 px-3 py-2 rounded-md hover:bg-slate-800 text-sm font-medium">
              <History size={18} /> Lịch sử
            </Link>
          </div>

          {/* User info: Họ tên + Vai trò */}
          <div className="flex items-center space-x-3">
            <div className="flex items-center gap-2.5 bg-slate-800/80 px-3.5 py-1.5 rounded-xl border border-slate-700/60">
              <span className="text-sm font-semibold text-slate-100">
                {user?.fullName || user?.email || '—'}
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
