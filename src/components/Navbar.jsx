import React, { useCallback, useEffect, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  CalendarClock,
  PlusCircle,
  ClipboardList,
  FileSpreadsheet,
  Inbox,
  Settings,
  Smartphone,
  LogOut,
  Menu,
  X,
  ChevronRight,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { fetchAdminLeaveRequests } from '../api/attendflow';
import { LEAVE_REQUEST_CREATED, onRealtime } from '../api/realtime';
import Avatar from './Avatar';
import MobileAppModal from './MobileAppModal';
import toast from 'react-hot-toast';

const navItems = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/sessions', label: 'Attendance Sessions', icon: CalendarClock },
  { to: '/sessions/new', label: 'Create Sessions', icon: PlusCircle },
  { to: '/records', label: 'Week / Month Sheet', icon: ClipboardList },
  { to: '/leave-requests', label: 'Leave Requests', icon: Inbox, badgeKey: 'leave' },
  { to: '/export', label: 'Export Reports', icon: FileSpreadsheet },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const getInitials = (name) => {
  const parts = String(name || 'Teacher')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'TC';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

const Navbar = () => {
  const { user, teacherProfile, logout, updateAdminPhoto } = useAuth();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileAppOpen, setMobileAppOpen] = useState(false);
  const [pendingLeaveCount, setPendingLeaveCount] = useState(0);

  const refreshLeaveBadge = useCallback(() => {
    if (!user) return;
    fetchAdminLeaveRequests()
      .then((list) => {
        setPendingLeaveCount(list.filter((r) => r.status === 'pending').length);
      })
      .catch(() => {});
  }, [user]);

  useEffect(() => {
    refreshLeaveBadge();
    const onReviewed = () => refreshLeaveBadge();
    window.addEventListener('gicb:leave-reviewed', onReviewed);
    const unsub = onRealtime(LEAVE_REQUEST_CREATED, () => refreshLeaveBadge());
    return () => {
      window.removeEventListener('gicb:leave-reviewed', onReviewed);
      unsub();
    };
  }, [refreshLeaveBadge]);

  const displayName = teacherProfile?.displayName || user?.displayName || 'Teacher';

  const handleAdminPhotoChange = async (dataUrl) => {
    await updateAdminPhoto(dataUrl);
    toast.success('Admin profile photo updated!');
  };

  const handleLogout = async () => {
    try {
      await logout();
      toast.success('Signed out successfully');
      navigate('/login');
    } catch {
      toast.error('Failed to sign out');
    }
  };

  const renderLinks = (onClickItem) => (
    <nav className="flex-1 px-3.5 py-5 space-y-1.5 overflow-y-auto">
      <p className="px-3 pb-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400/80">
        Workspace Menu
      </p>
      {navItems.map(({ to, label, icon: Icon, badgeKey }) => (
        <NavLink
          key={to}
          to={to}
          end={to === '/sessions'}
          onClick={onClickItem}
          className={({ isActive }) =>
            `group flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-150 ${
              isActive
                ? 'bg-gradient-to-r from-blue-600 to-indigo-500 text-white shadow-lg shadow-blue-950/50'
                : 'text-slate-300 hover:bg-white/[0.08] hover:text-white'
            }`
          }
        >
          {({ isActive }) => (
            <>
              <div className="flex items-center gap-3 min-w-0">
                <Icon
                  className={`w-5 h-5 shrink-0 transition-transform duration-150 group-hover:scale-105 ${
                    isActive ? 'text-white' : 'text-slate-400 group-hover:text-blue-300'
                  }`}
                />
                <span className="truncate">{label}</span>
              </div>
              {badgeKey === 'leave' && pendingLeaveCount > 0 ? (
                <span className="px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[11px] font-extrabold shrink-0">
                  {pendingLeaveCount}
                </span>
              ) : (
                isActive && <ChevronRight className="w-4 h-4 text-blue-100 shrink-0" />
              )}
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );

  const renderUserFooter = () => (
    <div className="p-4 border-t border-white/10 bg-slate-950/35 space-y-3">
      <div className="flex items-center gap-3 px-1">
        <Avatar
          src={teacherProfile?.photoUrl}
          name={displayName}
          seed={user?.email}
          size="sm"
          toneClass="bg-gradient-to-br from-blue-500 to-indigo-600"
          editable
          onPhotoChange={handleAdminPhotoChange}
          uploadTitle="Change admin profile photo"
        />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white truncate">{displayName}</p>
          <p className="text-xs text-slate-400 truncate">{user?.email}</p>
        </div>
      </div>
      <button
        type="button"
        onClick={() => setMobileAppOpen(true)}
        className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-emerald-200 hover:text-white bg-emerald-500/15 hover:bg-emerald-600/80 border border-emerald-400/25 rounded-xl transition"
      >
        <Smartphone className="w-3.5 h-3.5" />
        <span>Phone &amp; Mobile App</span>
      </button>
      <button
        onClick={handleLogout}
        className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold text-rose-300 hover:text-white bg-rose-500/10 hover:bg-rose-600/80 border border-rose-400/20 rounded-xl transition"
      >
        <LogOut className="w-3.5 h-3.5" />
        <span>Sign Out</span>
      </button>
    </div>
  );

  return (
    <>
      {/* Mobile Top Bar */}
      <div className="lg:hidden sticky top-0 z-30 bg-[#0c1c38] text-white border-b border-white/10 px-4 py-3 flex items-center justify-between shadow-md">
        <div className="flex items-center gap-2.5">
          <img
            src="/gic-logo.jpg"
            alt="GICB logo"
            className="w-9 h-9 rounded-full object-cover bg-white p-0.5 shadow-sm shrink-0"
          />
          <div>
            <span className="font-extrabold text-white text-lg tracking-tight leading-none block">
              GICB
            </span>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-blue-300 block">
              Attendance Portal
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMobileAppOpen(true)}
            className="p-2 rounded-xl text-emerald-300 hover:bg-white/10 transition"
            title="Get GICB Mobile App"
          >
            <Smartphone className="w-5 h-5" />
          </button>
          <button
            onClick={() => setMobileOpen(!mobileOpen)}
            className="p-2 rounded-xl text-slate-200 hover:bg-white/10 transition"
            aria-label="Toggle navigation menu"
          >
            {mobileOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
          </button>
        </div>
      </div>

      <MobileAppModal open={mobileAppOpen} onClose={() => setMobileAppOpen(false)} />

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex">
          <div
            className="fixed inset-0 bg-slate-950/65 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative w-72 max-w-xs bg-gradient-to-b from-[#0b1930] via-[#102447] to-[#0a162b] text-white h-full flex flex-col justify-between z-50 shadow-2xl border-r border-white/10">
            <div className="p-5 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <img
                  src="/gic-logo.jpg"
                  alt="GICB logo"
                  className="w-10 h-10 rounded-full object-cover bg-white p-0.5 shadow-md shrink-0"
                />
                <div>
                  <span className="font-extrabold text-white text-lg leading-none block">
                    GICB
                  </span>
                  <span className="text-[11px] text-blue-300 font-medium">Teacher Portal</span>
                </div>
              </div>
              <button
                onClick={() => setMobileOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderLinks(() => setMobileOpen(false))}
            {renderUserFooter()}
          </div>
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-gradient-to-b from-[#0b1930] via-[#102447] to-[#0a162b] text-white border-r border-slate-800/80 shadow-xl z-20">
        <div className="p-6 border-b border-white/10 flex items-center gap-3.5">
          <div className="relative shrink-0">
            <div className="absolute -inset-1 rounded-full bg-blue-500/30 blur-sm" />
            <img
              src="/gic-logo.jpg"
              alt="GICB logo"
              className="relative w-11 h-11 rounded-full object-cover bg-white p-0.5 shadow-md"
            />
          </div>
          <div>
            <h1 className="font-extrabold text-white text-xl tracking-tight leading-none">
              GICB
            </h1>
            <p className="text-[11px] font-medium text-blue-300 mt-1">
              Department of GIC · Portal
            </p>
          </div>
        </div>

        {renderLinks()}
        {renderUserFooter()}
      </aside>
    </>
  );
};

export default Navbar;
