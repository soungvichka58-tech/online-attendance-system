import React from 'react';

const themeMap = {
  indigo: {
    bar: 'from-blue-600 to-indigo-500',
    iconBg: 'bg-gradient-to-br from-blue-50 to-indigo-100/80 text-blue-700 border-blue-200/70',
    glow: 'bg-blue-500/[0.04]',
  },
  emerald: {
    bar: 'from-emerald-500 to-teal-500',
    iconBg: 'bg-gradient-to-br from-emerald-50 to-teal-100/80 text-emerald-700 border-emerald-200/70',
    glow: 'bg-emerald-500/[0.04]',
  },
  amber: {
    bar: 'from-amber-400 to-orange-500',
    iconBg: 'bg-gradient-to-br from-amber-50 to-orange-100/80 text-amber-700 border-amber-200/70',
    glow: 'bg-amber-500/[0.04]',
  },
  rose: {
    bar: 'from-rose-500 to-pink-500',
    iconBg: 'bg-gradient-to-br from-rose-50 to-pink-100/80 text-rose-700 border-rose-200/70',
    glow: 'bg-rose-500/[0.04]',
  },
};

const StatCard = ({ title, value, subtitle, icon: Icon, color = 'indigo' }) => {
  const theme = themeMap[color] || themeMap.indigo;

  return (
    <div className="group relative bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-sm hover:shadow-lg hover:-translate-y-0.5 transition-all duration-200 overflow-hidden">
      <div className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${theme.bar}`} />
      <div
        className={`pointer-events-none absolute -right-8 -bottom-8 w-28 h-28 rounded-full ${theme.glow}`}
      />
      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-400">{title}</p>
          <p className="text-3xl font-extrabold text-slate-900 mt-2 tabular-nums tracking-tight">
            {value}
          </p>
          {subtitle && (
            <p className="text-xs font-medium text-slate-500 mt-1.5 truncate">{subtitle}</p>
          )}
        </div>
        <div
          className={`w-12 h-12 shrink-0 rounded-2xl border flex items-center justify-center shadow-sm group-hover:scale-105 transition-transform duration-200 ${theme.iconBg}`}
        >
          <Icon className="w-6 h-6" />
        </div>
      </div>
    </div>
  );
};

export default StatCard;
