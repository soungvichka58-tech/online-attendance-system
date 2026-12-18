import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Clock,
  ExternalLink,
  FileCheck2,
  Inbox,
  RefreshCw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import {
  fetchAdminLeaveRequests,
  mapAdminLeaveRequest,
  reviewAdminLeaveRequest,
} from '../../api/attendflow';
import { LEAVE_REQUEST_CREATED, onRealtime } from '../../api/realtime';
import { formatDateTime } from '../../utils/dateUtils';
import Avatar from '../../components/Avatar';
import toast from 'react-hot-toast';

const REASON_LABELS = {
  sick: { label: 'Sick Leave', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  personal: { label: 'Family / Personal', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  academic: { label: 'University Event', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  other: { label: 'Other', cls: 'bg-slate-100 text-slate-700 border-slate-200' },
};

const LeaveRequests = () => {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('pending'); // 'pending' | 'approved' | 'rejected' | 'all'
  const [search, setSearch] = useState('');
  const [notesDraft, setNotesDraft] = useState({});
  const [busyId, setBusyId] = useState('');
  const [previewAttachment, setPreviewAttachment] = useState(null);

  const loadRequests = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    try {
      const list = await fetchAdminLeaveRequests();
      setRequests(list);
    } catch (err) {
      if (!silent) toast.error(err.message || 'Could not load leave requests.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  useEffect(
    () =>
      onRealtime(LEAVE_REQUEST_CREATED, (raw) => {
        const incoming = mapAdminLeaveRequest(raw);
        setRequests((prev) => {
          const exists = prev.some((x) => x.id === incoming.id);
          return exists
            ? prev.map((x) => (x.id === incoming.id ? incoming : x))
            : [incoming, ...prev];
        });
        toast.success(`New leave request from ${incoming.studentName}`, {
          id: `leave-${incoming.id}`,
        });
      }),
    []
  );

  const counts = useMemo(() => {
    const out = { pending: 0, approved: 0, rejected: 0, all: requests.length };
    for (const r of requests) {
      if (r.status === 'approved') out.approved += 1;
      else if (r.status === 'rejected') out.rejected += 1;
      else out.pending += 1;
    }
    return out;
  }, [requests]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (!q) return true;
      return (
        r.studentName?.toLowerCase().includes(q) ||
        r.studentId?.toLowerCase().includes(q) ||
        r.sessionTitle?.toLowerCase().includes(q) ||
        r.className?.toLowerCase().includes(q)
      );
    });
  }, [requests, statusFilter, search]);

  const handleReview = async (reqItem, nextStatus) => {
    if (busyId) return;
    setBusyId(reqItem.id);
    try {
      const reviewerNote = notesDraft[reqItem.id] ?? reqItem.reviewerNote ?? '';
      const { leaveRequest } = await reviewAdminLeaveRequest(reqItem.id, {
        status: nextStatus,
        reviewerNote,
      });
      setRequests((prev) => prev.map((x) => (x.id === leaveRequest.id ? leaveRequest : x)));
      window.dispatchEvent(new CustomEvent('gicb:leave-reviewed'));
      toast.success(
        nextStatus === 'approved'
          ? `Approved! ${reqItem.studentName} marked Excused.`
          : `Declined leave request for ${reqItem.studentName}.`
      );
    } catch (err) {
      toast.error(err.message || 'Could not update leave request.');
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900">
            Classmate Leave &amp; Permission Requests
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Approving a request automatically sets the classmate&apos;s attendance status to{' '}
            <strong className="text-sky-700">Excused</strong> for that session.
          </p>
        </div>

        <button
          type="button"
          onClick={() => loadRequests()}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 shadow-sm transition w-fit"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh Inbox</span>
        </button>
      </div>

      {/* Filters + Search */}
      <div className="bg-white rounded-3xl border border-slate-200/80 p-5 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="inline-flex flex-wrap rounded-xl bg-slate-100 p-1 gap-1">
          {[
            { key: 'pending', label: `Pending (${counts.pending})` },
            { key: 'approved', label: `Approved (${counts.approved})` },
            { key: 'rejected', label: `Declined (${counts.rejected})` },
            { key: 'all', label: `All (${counts.all})` },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                statusFilter === tab.key
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3.5 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search classmate, ID, or session…"
            className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-xs focus:border-blue-600 outline-none"
          />
        </div>
      </div>

      {loading ? (
        <div className="py-16 flex justify-center">
          <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white rounded-3xl border border-slate-200/80 p-12 text-center space-y-2 shadow-sm">
          <div className="w-12 h-12 rounded-2xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto">
            <Inbox className="w-6 h-6" />
          </div>
          <p className="text-sm font-bold text-slate-800">
            {statusFilter === 'pending'
              ? 'No pending leave requests!'
              : 'No leave requests match this filter.'}
          </p>
          <p className="text-xs text-slate-500">
            When any of your 32 classmates requests an excuse on their portal, it appears here in real time.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filtered.map((reqItem) => {
            const reasonMeta = REASON_LABELS[reqItem.reasonType] || REASON_LABELS.other;
            const isBusy = busyId === reqItem.id;

            return (
              <div
                key={reqItem.id}
                className="bg-white rounded-3xl border border-slate-200/90 p-5 shadow-sm flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar
                        src={reqItem.photoUrl}
                        name={reqItem.studentName}
                        seed={reqItem.studentId}
                        size="md"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-extrabold text-slate-900 truncate">
                          {reqItem.studentName}
                        </p>
                        <p className="text-xs font-mono font-bold text-blue-700">
                          {reqItem.studentId}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${reasonMeta.cls}`}
                      >
                        {reasonMeta.label}
                      </span>
                      {reqItem.status === 'approved' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          <FileCheck2 className="w-3 h-3" />
                          Approved (Excused)
                        </span>
                      ) : reqItem.status === 'rejected' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                          <XCircle className="w-3 h-3" />
                          Declined
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                          <Clock className="w-3 h-3" />
                          Pending
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="rounded-2xl bg-slate-50 border border-slate-200/70 p-3.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <Link
                        to={`/sessions/${reqItem.sessionId}`}
                        className="font-extrabold text-blue-700 hover:underline inline-flex items-center gap-1"
                      >
                        <span>{reqItem.sessionTitle}</span>
                        <ExternalLink className="w-3 h-3" />
                      </Link>
                      <span className="text-slate-500">{reqItem.className}</span>
                    </div>
                    <p className="text-xs sm:text-sm text-slate-800 leading-relaxed">
                      &ldquo;{reqItem.reasonText}&rdquo;
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Submitted {formatDateTime(reqItem.createdAt)}
                    </p>
                  </div>

                  {reqItem.attachmentUrl && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setPreviewAttachment(reqItem.attachmentUrl)}
                        className="inline-flex items-center gap-2 p-2 rounded-xl border border-blue-200 bg-blue-50/60 hover:bg-blue-50 text-xs font-bold text-blue-700 transition"
                      >
                        <img
                          src={reqItem.attachmentUrl}
                          alt="Supporting note"
                          className="w-9 h-9 rounded-lg object-cover border border-blue-200"
                        />
                        <span>View Attached Medical / Supporting Photo</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-slate-100 space-y-2.5">
                  <input
                    type="text"
                    value={notesDraft[reqItem.id] ?? reqItem.reviewerNote ?? ''}
                    onChange={(e) =>
                      setNotesDraft((prev) => ({ ...prev, [reqItem.id]: e.target.value }))
                    }
                    placeholder="Optional note to classmate (e.g. Get well soon!)"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs focus:border-blue-500 outline-none"
                  />

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleReview(reqItem, 'approved')}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>
                        {reqItem.status === 'approved'
                          ? 'Update Note (Approved)'
                          : 'Approve & Mark Excused'}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleReview(reqItem, 'rejected')}
                      className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 text-rose-700 text-xs font-bold transition"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Decline</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {previewAttachment && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setPreviewAttachment(null)}
        >
          <div
            className="relative max-w-xl w-full bg-white rounded-3xl p-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setPreviewAttachment(null)}
              className="absolute top-5 right-5 p-2 rounded-full bg-slate-900/70 text-white hover:bg-slate-900 transition"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={previewAttachment}
              alt="Supporting document"
              className="w-full max-h-[75vh] object-contain rounded-2xl"
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default LeaveRequests;
