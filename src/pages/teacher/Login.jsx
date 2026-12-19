import React, { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import {
  Lock,
  Mail,
  User,
  Users,
  ArrowRight,
  QrCode,
  CalendarRange,
  FileSpreadsheet,
  KeyRound,
  MapPin,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import toast from 'react-hot-toast';

const FEATURES = [
  {
    icon: QrCode,
    title: 'Classroom QR & 6-Digit Code',
    desc: 'Project live QR codes and short session codes on screen.',
  },
  {
    icon: CalendarRange,
    title: 'Weekly & Monthly 1-Tap Grid',
    desc: 'Record Present, Late, or Excused across weeks in one tap.',
  },
  {
    icon: FileSpreadsheet,
    title: 'Ordered 6-Column CSV & Excel',
    desc: 'Alphabetical A → Z attendance sheets ready for grading.',
  },
  {
    icon: MapPin,
    title: 'Classroom GPS Verification',
    desc: 'Optional distance radius verification for in-person classes.',
  },
];

const Login = () => {
  const { user, login, registerTeacher } = useAuth();
  const navigate = useNavigate();

  const [isRegistering, setIsRegistering] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [expectedStudents, setExpectedStudents] = useState(32);
  const [acceptTerms, setAcceptTerms] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  if (user) {
    return <Navigate to="/dashboard" replace />;
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!email.trim() || !password.trim()) {
      toast.error('Please enter both email and password.');
      return;
    }

    setSubmitting(true);
    try {
      if (isRegistering) {
        if (name.trim().length < 2) {
          toast.error('Please enter your full name.');
          setSubmitting(false);
          return;
        }
        if (password.length < 8) {
          toast.error('Password must be at least 8 characters.');
          setSubmitting(false);
          return;
        }
        if (!acceptTerms) {
          toast.error('Please accept the terms of use and privacy policy.');
          setSubmitting(false);
          return;
        }
        await registerTeacher(
          name.trim(),
          email.trim(),
          password,
          Number(expectedStudents) || 32,
          inviteCode.trim()
        );
        toast.success('Teacher account created! Welcome to GICB.');
      } else {
        await login(email.trim(), password);
        toast.success('Welcome back to GICB!');
      }
      navigate('/dashboard');
    } catch (err) {
      const code = err.code || '';
      if (code === 'invalid_credentials') {
        toast.error('Invalid email or password.');
      } else if (code === 'email_taken') {
        toast.error('This email is already registered. Please sign in.');
      } else if (code === 'account_suspended') {
        toast.error('This account is suspended.');
      } else if (code === 'rate_limited' || code === 'too_many_attempts') {
        toast.error('Too many login attempts. Please wait 15 minutes and try again.');
      } else if (code === 'registration_locked') {
        toast.error('Admin registration is locked. Enter a valid Admin Invite Code.');
      } else {
        toast.error(err.message || 'Authentication failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gic-hero relative flex items-center justify-center p-4 sm:p-6 overflow-hidden">
      <div className="pointer-events-none absolute inset-0 bg-dot-grid opacity-45" />
      <div className="pointer-events-none absolute -top-24 -left-24 w-96 h-96 rounded-full bg-blue-500/25 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-24 -right-24 w-96 h-96 rounded-full bg-indigo-500/25 blur-3xl" />

      <div className="relative w-full max-w-4xl bg-white rounded-3xl shadow-2xl border border-white/20 overflow-hidden grid grid-cols-1 md:grid-cols-12">
        {/* Left Showcase Panel */}
        <div className="hidden md:flex md:col-span-5 bg-gradient-to-br from-[#0b1930] via-[#122b57] to-[#1d4ed8] text-white p-8 flex-col justify-between relative overflow-hidden">
          <div className="pointer-events-none absolute inset-0 bg-dot-grid opacity-40" />
          <div className="relative space-y-6">
            <div className="flex items-center gap-3.5">
              <img
                src="/gic-logo.jpg"
                alt="GICB logo"
                className="w-13 h-13 w-12 h-12 rounded-full object-cover bg-white p-0.5 shadow-lg"
              />
              <div>
                <h1 className="text-2xl font-extrabold tracking-tight leading-none">GICB</h1>
                <p className="text-xs font-medium text-blue-200 mt-1">
                  Smart Attendance Platform
                </p>
              </div>
            </div>

            <div>
              <h2 className="text-xl font-bold leading-snug">
                Fast, reliable attendance built for modern classrooms.
              </h2>
              <p className="text-xs text-blue-100/80 mt-2 leading-relaxed">
                Manage multiple sessions, verify student rosters alphabetically, and export clean 6-column spreadsheets in seconds.
              </p>
            </div>

            <div className="space-y-3 pt-1">
              {FEATURES.map(({ icon: Icon, title, desc }) => (
                <div
                  key={title}
                  className="rounded-2xl bg-white/[0.08] border border-white/10 p-3 flex items-start gap-3 backdrop-blur-sm"
                >
                  <div className="w-8 h-8 rounded-xl bg-blue-500/25 text-sky-300 flex items-center justify-center shrink-0 mt-0.5">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-white">{title}</p>
                    <p className="text-[11px] text-blue-100/75 mt-0.5 leading-snug">{desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <p className="relative text-[11px] text-blue-200/70 pt-6">
            Department of Information &amp; Communication Engineering · GICB
          </p>
        </div>

        {/* Right Auth Form */}
        <div className="md:col-span-7 p-7 sm:p-10 flex flex-col justify-center">
          <div className="flex md:hidden items-center gap-3 mb-6">
            <img
              src="/gic-logo.jpg"
              alt="GICB logo"
              className="w-11 h-11 rounded-full object-cover bg-white ring-2 ring-blue-100 shadow-md shrink-0"
            />
            <div>
              <h1 className="text-xl font-extrabold text-slate-900 leading-none">GICB</h1>
              <p className="text-xs text-slate-500 mt-0.5">Smart Classroom Attendance</p>
            </div>
          </div>

          <div className="inline-flex rounded-xl bg-slate-100 p-1 w-full mb-6">
            <button
              type="button"
              onClick={() => setIsRegistering(false)}
              className={`flex-1 py-2 rounded-lg text-xs font-bold transition ${
                !isRegistering
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              Teacher Sign In
            </button>
            <button
              type="button"
              onClick={() => setIsRegistering(true)}
              className={`flex-1 py-2 rounded-lg text-xs font-bold transition ${
                isRegistering
                  ? 'bg-white text-blue-700 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              Create Account
            </button>
          </div>

          <h2 className="text-2xl font-extrabold text-slate-900">
            {isRegistering ? 'Create Instructor Workspace' : 'Welcome Back'}
          </h2>
          <p className="text-sm text-slate-500 mt-1 mb-6">
            {isRegistering
              ? 'Set up your GICB account to manage class lists and sessions.'
              : 'Sign in to launch attendance links, QR codes, and reports.'}
          </p>

          <form onSubmit={handleSubmit} className="space-y-4">
            {isRegistering && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Full Name
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                    <input
                      type="text"
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Dr. Sokha"
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-600 focus:border-blue-600 outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Class Size
                  </label>
                  <div className="relative">
                    <Users className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                    <input
                      type="number"
                      min="1"
                      max="2000"
                      required
                      value={expectedStudents}
                      onChange={(e) => setExpectedStudents(e.target.value)}
                      className="w-full pl-10 pr-3 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-600 focus:border-blue-600 outline-none"
                    />
                  </div>
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="instructor@itc.edu.kh"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-600 focus:border-blue-600 outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-600 focus:border-blue-600 outline-none"
                />
              </div>
            </div>

            {isRegistering && (
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                  Admin Invite Code <span className="text-slate-400 font-normal">(Required after 1st Admin)</span>
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                  <input
                    type="password"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    placeholder="Leave blank only for initial setup"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-600 focus:border-blue-600 outline-none"
                  />
                </div>
              </div>
            )}

            {isRegistering && (
              <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={acceptTerms}
                  onChange={(e) => setAcceptTerms(e.target.checked)}
                  className="mt-0.5 rounded text-blue-600"
                />
                <span>I agree to the workspace terms of use and privacy policy.</span>
              </label>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 px-4 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:opacity-60 text-white font-bold rounded-xl shadow-lg shadow-blue-600/25 flex items-center justify-center gap-2 transition"
            >
              <span>
                {submitting
                  ? 'Please wait…'
                  : isRegistering
                  ? 'Create GICB Workspace'
                  : 'Sign In to Dashboard'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-slate-100 flex flex-col sm:flex-row items-center justify-center gap-2.5">
            <Link
              to="/student/login"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-xs font-bold text-blue-700 border border-blue-200/80 transition"
            >
              <span>Classmate Account Login (ID)</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
            <Link
              to="/attend"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-600 border border-slate-200/80 transition"
            >
              <span>Quick 6-Digit Code</span>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Login;
