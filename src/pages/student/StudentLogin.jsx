import React, { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ArrowRight, Info, KeyRound, Lock, Smartphone, User } from 'lucide-react';
import { useStudentAuth } from '../../context/StudentAuthContext';
import MobileAppModal from '../../components/MobileAppModal';
import toast from 'react-hot-toast';

const StudentLogin = () => {
  const { student, loading, loginStudent } = useStudentAuth();
  const navigate = useNavigate();

  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [mobileAppOpen, setMobileAppOpen] = useState(false);

  if (!loading && student) {
    return <Navigate to="/student" replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!loginId.trim() || !password.trim()) {
      toast.error('Enter your Student ID (or Gmail) and password.');
      return;
    }

    setSubmitting(true);
    try {
      const acc = await loginStudent(loginId.trim(), password.trim());
      toast.success(`Welcome, ${acc.studentName}!`);
      navigate('/student');
    } catch (err) {
      toast.error(err.message || 'Invalid Student ID / Gmail or password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gic-student-canvas flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-[430px] space-y-5 animate-fade-in-up">
        <div className="bg-white rounded-[28px] border border-white/90 shadow-[0_24px_60px_-15px_rgba(30,58,138,0.18)] overflow-hidden">
          <div className="bg-gradient-to-b from-[#071d3d] via-[#0b3578] to-[#0a58ca] p-6 text-white">
            <div className="flex items-center gap-3 mb-3.5">
              <img
                src="/gic-logo.jpg"
                alt="GICB logo"
                className="w-11 h-11 rounded-full object-cover bg-white p-0.5 shadow-md shrink-0"
              />
              <div>
                <div className="text-[17px] font-extrabold tracking-tight text-white leading-none">
                  GICB
                </div>
                <div className="text-[10px] text-blue-100/90 font-semibold uppercase tracking-[0.12em] mt-1">
                  Classmate Account
                </div>
              </div>
            </div>
            <h1 className="text-xl font-bold">Classmate Sign In</h1>
            <p className="text-xs text-blue-100/85 mt-1">
              Sign in to submit open attendance sessions and view your attendance history.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="p-6 space-y-4">
            <div className="rounded-xl bg-[#eef5ff] border border-[#d6e6ff] p-3 flex items-start gap-2.5 text-xs text-[#1d5bbf]">
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#2563eb]" />
              <p className="leading-relaxed">
                <strong>First-time login:</strong> Enter your <strong>Student ID</strong> (e.g.{' '}
                <span className="font-mono font-bold">E20240672</span>) as both your ID and Password. You can link your Gmail inside your account.
              </p>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                Student ID or Gmail <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                <input
                  type="text"
                  required
                  value={loginId}
                  onChange={(e) => setLoginId(e.target.value)}
                  placeholder="E20240672 or yourname@gmail.com"
                  className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-900 focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 outline-none transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                Password <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Default: your Student ID"
                  className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-900 focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 outline-none transition"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-[#0b63f6] via-[#2b5bf5] to-[#5b3df5] hover:from-[#0956d9] hover:to-[#4c2fe0] disabled:opacity-60 text-white text-sm font-bold shadow-[0_10px_24px_-6px_rgba(43,91,245,0.5)] flex items-center justify-center gap-2 transition"
            >
              <span>{submitting ? 'Signing in…' : 'Sign In to My Account'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-2 text-xs text-slate-500">
          <div className="flex items-center gap-3">
            <Link
              to="/attend"
              className="inline-flex items-center gap-1 font-semibold text-slate-600 hover:text-[#0b63f6]"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Quick 6-Digit Code</span>
            </Link>
            <button
              type="button"
              onClick={() => setMobileAppOpen(true)}
              className="inline-flex items-center gap-1 font-bold text-[#0ca678] hover:underline"
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>Phone App</span>
            </button>
          </div>
          <Link to="/login" className="font-bold text-[#0b63f6] hover:underline">
            Admin / Teacher Portal →
          </Link>
        </div>
      </div>

      <MobileAppModal open={mobileAppOpen} onClose={() => setMobileAppOpen(false)} />
    </div>
  );
};

export default StudentLogin;
