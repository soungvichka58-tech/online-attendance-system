import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import Navbar from './Navbar';

const ProtectedRoute = ({ children }) => {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gic-workspace">
        <div className="flex flex-col items-center gap-3.5 bg-white/90 backdrop-blur px-8 py-7 rounded-3xl border border-slate-200/80 shadow-lg">
          <img
            src="/gic-logo.jpg"
            alt="GICB logo"
            className="w-12 h-12 rounded-full object-cover ring-2 ring-blue-100 shadow-sm animate-pulse"
          />
          <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
            Loading GICB Workspace…
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return (
    <div className="min-h-screen bg-gic-workspace flex flex-col lg:flex-row">
      <Navbar />
      <main className="flex-1 lg:pl-64">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-8 animate-fade-in-up">
          {children}
        </div>
      </main>
    </div>
  );
};

export default ProtectedRoute;
