import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  GraduationCap,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Send,
  ShieldCheck,
  MapPin,
  UserCheck,
  UserX,
  Pencil,
  X,
  ArrowRight,
} from 'lucide-react';
import {
  formatDateTime,
  getSessionComputedStatus,
  getSessionTimeHint,
} from '../../utils/dateUtils';
import { cleanText, normalizeStudentId, isValidStudentId } from '../../utils/roster';
import { getCurrentPosition, checkStudentLocation } from '../../utils/location';
import { locationSettingsFromSession } from '../../utils/sessionRestrictions';
import { checkIn, fetchPublicSession, lookupStudent } from '../../api/attendflow';
import { appendStudentHistory } from './StudentCodeEntry';

const STORAGE_KEY = 'attendflow_student_draft';

const readSavedStudent = () => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { studentId: '', studentName: '' };
    const parsed = JSON.parse(raw);
    return {
      studentId: typeof parsed?.studentId === 'string' ? parsed.studentId : '',
      studentName: typeof parsed?.studentName === 'string' ? parsed.studentName : '',
    };
  } catch {
    return { studentId: '', studentName: '' };
  }
};

const writeSavedStudent = (studentId, studentName) => {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ studentId, studentName }));
  } catch {
    // Ignore storage quota / privacy mode restrictions.
  }
};

const StudentAttend = () => {
  const { sessionId } = useParams();

  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [networkError, setNetworkError] = useState('');

  const initialDraft = readSavedStudent();
  const [studentId, setStudentId] = useState(initialDraft.studentId);
  const [studentName, setStudentName] = useState(initialDraft.studentName);
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [submittedRecord, setSubmittedRecord] = useState(null);
  const [submissionStage, setSubmissionStage] = useState('');
  const [locationResult, setLocationResult] = useState(null);
  // Result of looking up the typed ID in the session's class list.
  const [lookup, setLookup] = useState({ status: 'idle', studentId: '', student: null });

  const usesClassList = Boolean(session?.requiresRoster);
  const normalizedInputId = normalizeStudentId(studentId);

  useEffect(() => {
    if (!usesClassList) return undefined;
    if (!isValidStudentId(normalizedInputId)) {
      setLookup({ status: 'idle', studentId: '', student: null });
      return undefined;
    }
    let cancelled = false;
    setLookup({ status: 'checking', studentId: normalizedInputId, student: null });
    const timer = setTimeout(async () => {
      try {
        const student = await lookupStudent(sessionId, normalizedInputId);
        if (!cancelled) {
          setLookup({
            status: student ? 'found' : 'notfound',
            studentId: normalizedInputId,
            student,
          });
        }
      } catch (err) {
        console.error(err);
        if (!cancelled) setLookup({ status: 'error', studentId: normalizedInputId, student: null });
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [usesClassList, sessionId, normalizedInputId]);

  const confirmedStudent =
    lookup.status === 'found' && lookup.studentId === normalizedInputId ? lookup.student : null;

  useEffect(() => {
    const fetchSession = async () => {
      setLoading(true);
      setNetworkError('');
      try {
        setSession(await fetchPublicSession(sessionId));
      } catch (err) {
        console.error(err);
        if (err.status === 404) {
          setSession(null);
          return;
        }
        setNetworkError(
          'Unable to connect to the attendance server. Please check your internet connection and try again.'
        );
      } finally {
        setLoading(false);
      }
    };

    if (sessionId) {
      fetchSession();
    } else {
      setLoading(false);
    }
  }, [sessionId]);

  const resolvedName = usesClassList
    ? confirmedStudent?.studentName ?? ''
    : cleanText(studentName);

  const validateBeforeReview = () => {
    setFormError('');
    if (!isValidStudentId(normalizedInputId)) {
      setFormError('Student ID must contain 2–30 letters, numbers, underscores, or hyphens.');
      return false;
    }
    if (usesClassList && !confirmedStudent) {
      setFormError(
        `Student ID "${normalizedInputId}" was not found in the class list. Please check your ID and try again.`
      );
      return false;
    }
    if (resolvedName.length < 2 || resolvedName.length > 100) {
      setFormError('Please enter your full name (at least 2 characters).');
      return false;
    }
    if (getSessionComputedStatus(session) !== 'open') {
      setFormError('This attendance session is no longer accepting submissions.');
      return false;
    }
    return true;
  };

  const handleContinueToReview = (e) => {
    e.preventDefault();
    if (!validateBeforeReview()) return;
    if (!usesClassList) {
      setStudentName(resolvedName);
    }
    setStudentId(normalizedInputId);
    setReviewing(true);
  };

  const handleConfirmSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    if (!validateBeforeReview()) {
      setReviewing(false);
      return;
    }

    setSubmitting(true);
    setFormError('');
    setLocationResult(null);
    try {
      let location;
      if (session.requiresLocation) {
        setSubmissionStage('Verifying classroom location…');
        const result = checkStudentLocation(
          await getCurrentPosition(),
          locationSettingsFromSession(session)
        );
        setLocationResult(result);
        location = {
          latitude: result.latitude,
          longitude: result.longitude,
          accuracy: result.accuracy,
        };
      }
      setSubmissionStage('Submitting attendance…');
      const record = await checkIn(sessionId, {
        studentId: normalizedInputId,
        studentName: resolvedName,
        location,
      });
      writeSavedStudent(normalizedInputId, resolvedName);
      const savedReceipt = {
        sessionId: session.id,
        sessionTitle: session.title,
        className: session.className,
        studentId: record.studentId || normalizedInputId,
        studentName: record.studentName || resolvedName,
        nameKh: confirmedStudent?.nameKh || '',
        group: confirmedStudent?.group || '',
        statusType: record.statusType || 'present',
        submittedAt: record.submittedAt || new Date(),
      };
      appendStudentHistory(savedReceipt);
      setSubmittedRecord(savedReceipt);
    } catch (err) {
      console.error('Submission error:', err);
      if (
        err.code === 'session_closed' ||
        err.code === 'session_not_open' ||
        err.code === 'not_found'
      ) {
        try {
          setSession(await fetchPublicSession(sessionId));
        } catch {
          setSession(null);
        }
      }
      setFormError(
        err.message || 'Unable to submit attendance. Check your connection and try again.'
      );
      setReviewing(false);
    } finally {
      setSubmitting(false);
      setSubmissionStage('');
    }
  };

  const handleClearIdentity = () => {
    setStudentId('');
    if (!usesClassList) setStudentName('');
    setReviewing(false);
    setFormError('');
    setLookup({ status: 'idle', studentId: '', student: null });
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm font-medium text-slate-600">Loading attendance session…</p>
        </div>
      </div>
    );
  }

  if (networkError) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 p-8 text-center shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">Connection Error</h1>
          <p className="text-sm text-slate-600 mt-2">{networkError}</p>
          <button
            onClick={() => window.location.reload()}
            className="mt-6 w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold rounded-xl transition"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  const sessionStatus = getSessionComputedStatus(session);
  if (!session || sessionStatus !== 'open') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 p-8 text-center shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">
            {!session
              ? 'Invalid Attendance Link'
              : sessionStatus === 'scheduled'
              ? 'Session Not Open Yet'
              : 'Attendance Session Closed'}
          </h1>
          <p className="text-sm text-slate-600 mt-2">
            {!session
              ? 'This attendance link does not exist or may have been removed by the instructor.'
              : sessionStatus === 'scheduled'
              ? `This session will open at ${formatDateTime(session.opensAt)}.`
              : `This session "${session.title}" is closed and no longer accepting attendance submissions.`}
          </p>
          {session && (
            <div className="mt-5 p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-600 space-y-1">
              <p className="font-semibold text-slate-800">{session.title}</p>
              <p>Class: {session.className}</p>
              <p>Closed at: {formatDateTime(session.closesAt)}</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (submittedRecord) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-emerald-50/70 via-slate-50 to-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200 p-8 text-center shadow-xl space-y-5">
          <div className="w-16 h-16 rounded-2xl bg-emerald-50 text-emerald-600 border border-emerald-100 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-10 h-10" />
          </div>
          <div>
            <span
              className={`inline-flex px-3 py-1 rounded-full text-xs font-semibold mb-2 ${
                submittedRecord.statusType === 'late'
                  ? 'bg-amber-100 text-amber-800'
                  : 'bg-emerald-100 text-emerald-800'
              }`}
            >
              {submittedRecord.statusType === 'late' ? 'Recorded (Late Arrival)' : 'Verified & Saved'}
            </span>
            <h1 className="text-2xl font-bold text-slate-900">Attendance Recorded!</h1>
            <p className="text-sm text-slate-600 mt-1">
              Your check-in has been confirmed for this class session.
            </p>
          </div>

          <div className="bg-slate-50 rounded-2xl border border-slate-200 p-4 text-left text-sm space-y-2.5">
            <div className="flex justify-between gap-3">
              <span className="text-slate-500">Student ID</span>
              <span className="font-mono font-bold text-indigo-700">
                {submittedRecord.studentId}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-500">Full Name</span>
              <span className="font-semibold text-slate-900 text-right">
                {submittedRecord.studentName}
              </span>
            </div>
            {submittedRecord.nameKh && (
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Name (KH)</span>
                <span className="font-medium text-slate-800 text-right">
                  {submittedRecord.nameKh}
                </span>
              </div>
            )}
            <div className="flex justify-between gap-3">
              <span className="text-slate-500">Class / Group</span>
              <span className="font-medium text-slate-800 text-right">
                {session.className}
                {submittedRecord.group ? ` · Group ${submittedRecord.group}` : ''}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-slate-500">Session</span>
              <span className="font-medium text-slate-800 text-right">{session.title}</span>
            </div>
            <div className="flex justify-between gap-3 pt-1.5 border-t border-slate-200/80 text-xs">
              <span className="text-slate-500">Recorded At</span>
              <span className="font-medium text-slate-700">
                {formatDateTime(submittedRecord.submittedAt)}
              </span>
            </div>
          </div>

          <p className="text-xs text-slate-400">You may now safely close this tab.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-indigo-50/70 via-slate-50 to-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-3xl border border-slate-200/90 shadow-xl overflow-hidden">
        <div className="bg-gradient-to-br from-indigo-600 to-indigo-700 p-6 text-white">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-2 text-indigo-100 text-xs font-semibold uppercase tracking-wider">
              <GraduationCap className="w-4 h-4" />
              <span>AttendFlow Check-In</span>
            </div>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/15 text-white text-xs font-semibold">
              <Clock className="w-3 h-3" />
              {getSessionTimeHint(session)}
            </span>
          </div>
          <h1 className="text-xl font-bold leading-snug">{session.title}</h1>
          <p className="text-xs text-indigo-100 mt-1.5">
            {session.className} · Closes at {formatDateTime(session.closesAt)}
          </p>

          <div className="mt-4 pt-3.5 border-t border-white/15 flex items-center gap-2 text-xs font-medium">
            <span
              className={`px-2.5 py-1 rounded-lg ${
                !reviewing ? 'bg-white text-indigo-700 font-bold' : 'bg-white/15 text-indigo-100'
              }`}
            >
              1. Enter Details
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-indigo-200" />
            <span
              className={`px-2.5 py-1 rounded-lg ${
                reviewing ? 'bg-white text-indigo-700 font-bold' : 'bg-white/15 text-indigo-100'
              }`}
            >
              2. Verify &amp; Submit
            </span>
          </div>
        </div>

        {reviewing ? (
          <form onSubmit={handleConfirmSubmit} className="p-6 sm:p-8 space-y-5">
            <div className="rounded-2xl border border-indigo-200 bg-indigo-50/60 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-indigo-700">
                  <UserCheck className="w-4 h-4" />
                  Verify Your Information
                </p>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setReviewing(false)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Edit / Correct
                </button>
              </div>

              <p className="text-xs text-slate-600">
                Please double-check your name and ID before submitting. Only one submission is allowed per student ID.
              </p>

              <div className="rounded-xl bg-white border border-slate-200 p-3.5 space-y-2 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Student ID</span>
                  <span className="font-mono font-bold text-indigo-700">{normalizedInputId}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-slate-500">Full Name</span>
                  <span className="font-bold text-slate-900 text-right">{resolvedName}</span>
                </div>
                {confirmedStudent?.nameKh && (
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Name (KH)</span>
                    <span className="font-medium text-slate-800 text-right">
                      {confirmedStudent.nameKh}
                    </span>
                  </div>
                )}
                {confirmedStudent?.group && (
                  <div className="flex justify-between gap-3">
                    <span className="text-slate-500">Group</span>
                    <span className="font-semibold text-slate-800">{confirmedStudent.group}</span>
                  </div>
                )}
                <div className="flex justify-between gap-3 pt-1.5 border-t border-slate-100 text-xs">
                  <span className="text-slate-500">Class</span>
                  <span className="font-medium text-slate-700">{session.className}</span>
                </div>
              </div>
            </div>

            {session.requiresLocation && (
              <div className="rounded-xl border border-indigo-100 bg-slate-50 p-3 space-y-1.5 text-xs text-slate-700">
                <p className="flex items-center gap-1.5 font-semibold text-indigo-800">
                  <MapPin className="w-4 h-4" />
                  Location verification ({session.radiusMeters} m classroom radius)
                </p>
                <p>
                  Your browser will verify your classroom distance when you tap Confirm below.
                </p>
                {locationResult && (
                  <p role="status" className="text-emerald-700 font-medium">
                    Verified: {Math.ceil(locationResult.distanceMeters)} m away (±
                    {Math.ceil(locationResult.accuracy)} m).
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setReviewing(false)}
                className="sm:w-2/5 py-3 px-4 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-semibold flex items-center justify-center gap-1.5 transition disabled:opacity-50"
              >
                <Pencil className="w-4 h-4" />
                <span>Correct Info</span>
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="sm:w-3/5 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-semibold shadow-md shadow-emerald-200 flex items-center justify-center gap-2 transition"
              >
                <Send className="w-4 h-4" />
                <span role="status">
                  {submitting
                    ? submissionStage
                    : session.requiresLocation
                    ? 'Check Location & Confirm'
                    : 'Confirm & Submit'}
                </span>
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleContinueToReview} className="p-6 sm:p-8 space-y-5">
            {formError && (
              <div
                role="alert"
                className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-start gap-2.5"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            {usesClassList && (
              <p className="rounded-xl bg-indigo-50 border border-indigo-100 p-3 text-xs text-indigo-800 leading-relaxed">
                Enter your <strong>Student ID</strong>. Your official name from the class roster will appear automatically so you can verify it before submitting.
              </p>
            )}

            {session.requiresLocation && (
              <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-3 space-y-1.5 text-xs text-indigo-800">
                <p className="flex items-center gap-1.5 font-semibold">
                  <MapPin className="w-4 h-4" />
                  Classroom location required (within {session.radiusMeters} m)
                </p>
                <p>Allow precise location access on the next step when confirming attendance.</p>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
                Class / Group
              </label>
              <input
                type="text"
                readOnly
                value={session.className}
                className="w-full px-4 py-2.5 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 text-sm font-semibold cursor-not-allowed"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700">
                  Student ID <span className="text-rose-500">*</span>
                </label>
                {studentId && (
                  <button
                    type="button"
                    onClick={handleClearIdentity}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-rose-600"
                  >
                    <X className="w-3 h-3" />
                    Clear
                  </button>
                )}
              </div>
              <input
                type="text"
                required
                value={studentId}
                disabled={submitting}
                onChange={(e) => {
                  setStudentId(e.target.value);
                  if (formError) setFormError('');
                }}
                placeholder="e.g., E20240001"
                className="w-full px-4 py-3 rounded-xl border border-slate-300 text-sm font-mono uppercase focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 outline-none"
              />
            </div>

            {usesClassList ? (
              <div aria-live="polite">
                {lookup.status === 'checking' && (
                  <p className="text-xs text-slate-500">Looking up your name in the class roster…</p>
                )}
                {confirmedStudent && (
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50/80 p-4 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-700">
                        <UserCheck className="w-4 h-4" />
                        Class Member Found
                      </p>
                      <button
                        type="button"
                        onClick={handleClearIdentity}
                        className="text-xs font-semibold text-slate-600 hover:text-rose-600"
                      >
                        Not you? Change ID
                      </button>
                    </div>
                    <p className="text-base font-bold text-slate-900">
                      {confirmedStudent.studentName}
                    </p>
                    {confirmedStudent.nameKh && (
                      <p className="text-sm font-medium text-slate-800">{confirmedStudent.nameKh}</p>
                    )}
                    <p className="text-xs text-slate-600">
                      ID <span className="font-mono font-semibold">{confirmedStudent.studentId}</span>
                      {confirmedStudent.group ? ` · Group ${confirmedStudent.group}` : ''}
                    </p>
                  </div>
                )}
                {lookup.status === 'notfound' && lookup.studentId === normalizedInputId && (
                  <p
                    role="alert"
                    className="flex items-start gap-2 rounded-xl bg-rose-50 border border-rose-200 p-3 text-xs font-medium text-rose-700"
                  >
                    <UserX className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      ID <strong>{lookup.studentId}</strong> is not in the class list for{' '}
                      <strong>{session.className}</strong>. Please check and correct your ID.
                    </span>
                  </p>
                )}
                {lookup.status === 'error' && (
                  <p
                    role="alert"
                    className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800"
                  >
                    Unable to check the class list right now. Check your connection and retype your ID.
                  </p>
                )}
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-700 mb-1.5">
                  Full Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={studentName}
                  disabled={submitting}
                  onChange={(e) => {
                    setStudentName(e.target.value);
                    if (formError) setFormError('');
                  }}
                  placeholder="Enter your full name (e.g., SOK DARA)"
                  className="w-full px-4 py-3 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 outline-none"
                />
                <p className="text-xs text-slate-500 mt-1">
                  You will review and confirm your spelling on the next step before submitting.
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || (usesClassList && !confirmedStudent)}
              className="w-full py-3.5 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-semibold rounded-xl shadow-md shadow-indigo-200 flex items-center justify-center gap-2 transition"
            >
              <span>Review &amp; Verify Attendance</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <div className="flex items-center justify-center gap-1.5 text-xs text-slate-400 pt-1">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>One submission allowed per student ID</span>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default StudentAttend;
