import React, { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Camera,
  Check,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Send,
  MapPin,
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
import { processProfileImageFile } from '../../utils/imageUtils';
import {
  checkIn,
  fetchPublicSession,
  fetchPublicStudentPhoto,
  lookupStudent,
  uploadPublicStudentPhoto,
} from '../../api/attendflow';
import Avatar from '../../components/Avatar';
import { useStudentAuth } from '../../context/StudentAuthContext';
import { appendStudentHistory } from './StudentCodeEntry';
import toast from 'react-hot-toast';

const STORAGE_KEY = 'attendflow_student_draft';

const readSavedStudent = () => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { studentId: '', studentName: '', photoUrl: '' };
    const parsed = JSON.parse(raw);
    return {
      studentId: typeof parsed?.studentId === 'string' ? parsed.studentId : '',
      studentName: typeof parsed?.studentName === 'string' ? parsed.studentName : '',
      photoUrl: typeof parsed?.photoUrl === 'string' ? parsed.photoUrl : '',
    };
  } catch {
    return { studentId: '', studentName: '', photoUrl: '' };
  }
};

const writeSavedStudent = (studentId, studentName, photoUrl = '') => {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ studentId, studentName, photoUrl })
    );
  } catch {
    // Ignore storage quota / privacy mode restrictions.
  }
};

const StudentAttend = () => {
  const { sessionId } = useParams();
  const { student: loggedInStudent } = useStudentAuth() || {};

  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [networkError, setNetworkError] = useState('');

  const initialDraft = readSavedStudent();
  const [studentId, setStudentId] = useState(initialDraft.studentId);
  const [studentName, setStudentName] = useState(initialDraft.studentName);
  const [customPhotoUrl, setCustomPhotoUrl] = useState(initialDraft.photoUrl);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const photoInputRef = useRef(null);

  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [submittedRecord, setSubmittedRecord] = useState(null);
  const [submissionStage, setSubmissionStage] = useState('');
  const [locationResult, setLocationResult] = useState(null);
  const [lookup, setLookup] = useState({ status: 'idle', studentId: '', student: null });

  useEffect(() => {
    if (loggedInStudent && !studentId) {
      setStudentId(loggedInStudent.studentId);
      setStudentName(loggedInStudent.studentName);
      if (loggedInStudent.photoUrl) setCustomPhotoUrl(loggedInStudent.photoUrl);
    }
  }, [loggedInStudent]);

  const usesClassList = Boolean(session?.requiresRoster);
  const normalizedInputId = normalizeStudentId(studentId);

  // Lookup student profile (including photoUrl) from class list as they type their ID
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
          if (student) {
            setCustomPhotoUrl(student.photoUrl || '');
          }
        }
      } catch (err) {
        console.error(err);
        if (!cancelled) setLookup({ status: 'error', studentId: normalizedInputId, student: null });
      }
    }, 320);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [usesClassList, sessionId, normalizedInputId]);

  // For open sessions without a roster, still fetch any saved photo for the typed ID
  useEffect(() => {
    if (usesClassList || !session || !isValidStudentId(normalizedInputId)) return undefined;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const savedPhoto = await fetchPublicStudentPhoto(sessionId, normalizedInputId);
        if (!cancelled && savedPhoto) setCustomPhotoUrl(savedPhoto);
      } catch {
        // Ignore lookup error on open sessions
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [usesClassList, session, sessionId, normalizedInputId]);

  const confirmedStudent =
    lookup.status === 'found' && lookup.studentId === normalizedInputId ? lookup.student : null;

  const activePhotoUrl = confirmedStudent?.photoUrl || customPhotoUrl || '';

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

  const handleSaveStudentPhoto = async (dataUrl) => {
    if (!isValidStudentId(normalizedInputId)) {
      toast.error('Enter your Student ID first to save your profile photo.');
      return;
    }
    setUploadingPhoto(true);
    try {
      const savedUrl = await uploadPublicStudentPhoto(sessionId, normalizedInputId, dataUrl);
      setCustomPhotoUrl(savedUrl);
      setLookup((prev) =>
        prev.student && prev.studentId === normalizedInputId
          ? { ...prev, student: { ...prev.student, photoUrl: savedUrl } }
          : prev
      );
      if (submittedRecord) {
        setSubmittedRecord((prev) => (prev ? { ...prev, photoUrl: savedUrl } : prev));
      }
      writeSavedStudent(normalizedInputId, resolvedName || studentName, savedUrl);
      toast.success(savedUrl ? 'Profile photo updated!' : 'Profile photo removed.');
    } catch (err) {
      toast.error(err.message || 'Unable to upload profile photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleButtonPhotoPick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await processProfileImageFile(file);
      await handleSaveStudentPhoto(dataUrl);
    } catch (err) {
      toast.error(err.message || 'Could not process image.');
    }
  };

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
        photoUrl: activePhotoUrl || undefined,
      });
      const finalPhoto = record.photoUrl || activePhotoUrl || '';
      writeSavedStudent(normalizedInputId, resolvedName, finalPhoto);
      const savedReceipt = {
        sessionId: session.id,
        sessionTitle: session.title,
        className: session.className,
        studentId: record.studentId || normalizedInputId,
        studentName: record.studentName || resolvedName,
        nameKh: confirmedStudent?.nameKh || '',
        group: confirmedStudent?.group || '',
        photoUrl: finalPhoto,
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
    setCustomPhotoUrl('');
    setReviewing(false);
    setFormError('');
    setLookup({ status: 'idle', studentId: '', student: null });
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gic-student-canvas flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3 bg-white px-8 py-7 rounded-[28px] shadow-[0_24px_60px_-15px_rgba(30,58,138,0.16)] border border-white">
          <img
            src="/gic-logo.jpg"
            alt="GICB logo"
            className="w-12 h-12 rounded-full object-cover ring-2 ring-blue-100 shadow-sm animate-pulse"
          />
          <div className="w-8 h-8 border-4 border-[#0d6efd] border-t-transparent rounded-full animate-spin" />
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Loading GICB Session…
          </p>
        </div>
      </div>
    );
  }

  if (networkError) {
    return (
      <div className="min-h-screen bg-gic-student-canvas flex items-center justify-center p-4">
        <div className="w-full max-w-[420px] bg-white rounded-[28px] border border-white p-8 text-center shadow-[0_24px_60px_-15px_rgba(30,58,138,0.16)]">
          <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">Connection Error</h1>
          <p className="text-sm text-slate-600 mt-2">{networkError}</p>
          <button
            onClick={() => window.location.reload()}
            className="mt-6 w-full py-3 px-4 bg-gradient-to-r from-[#0b63f6] to-[#5b3df5] text-white font-bold rounded-xl shadow-md transition"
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
      <div className="min-h-screen bg-gic-student-canvas flex items-center justify-center p-4">
        <div className="w-full max-w-[420px] bg-white rounded-[28px] border border-white p-8 text-center shadow-[0_24px_60px_-15px_rgba(30,58,138,0.16)]">
          <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-slate-100 text-slate-800 text-xs font-bold mb-4">
            <img
              src="/gic-logo.jpg"
              alt="GICB logo"
              className="w-5 h-5 rounded-full object-cover bg-white"
            />
            <span>GICB Student Check-In</span>
          </div>
          <div className="w-14 h-14 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <h1 className="text-xl font-extrabold text-slate-900">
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
            <div className="mt-5 p-4 rounded-2xl bg-slate-50 border border-slate-200 text-xs text-slate-600 space-y-1">
              <p className="font-bold text-slate-800">{session.title}</p>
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
      <div className="min-h-screen bg-gic-student-canvas flex items-center justify-center p-4">
        <div className="w-full max-w-[420px] bg-white rounded-[28px] border border-white shadow-[0_24px_60px_-15px_rgba(30,58,138,0.18)] overflow-hidden animate-fade-in-up">
          <div className="bg-gradient-to-b from-[#071d3d] via-[#0c357a] to-[#0a58ca] p-6 text-white text-center space-y-3">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/15 border border-white/20 text-xs font-bold">
              <img
                src="/gic-logo.jpg"
                alt="GICB logo"
                className="w-5 h-5 rounded-full object-cover bg-white"
              />
              <span>GICB Official Check-In</span>
            </div>
            <div className="flex justify-center">
              <div className="relative">
                <Avatar
                  src={submittedRecord.photoUrl}
                  name={submittedRecord.studentName}
                  seed={submittedRecord.studentId}
                  size="xl"
                  toneClass="bg-[#0ca678]"
                />
                <span className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-[#0ca678] border-2 border-white text-white flex items-center justify-center shadow">
                  <Check className="w-4 h-4 stroke-[3]" />
                </span>
              </div>
            </div>
            <div>
              <span
                className={`inline-flex px-3 py-0.5 rounded-full text-[11px] font-bold mb-1 ${
                  submittedRecord.statusType === 'late'
                    ? 'bg-amber-300 text-amber-950'
                    : 'bg-emerald-300 text-emerald-950'
                }`}
              >
                {submittedRecord.statusType === 'late'
                  ? 'Recorded · Late Arrival'
                  : 'Verified & Saved'}
              </span>
              <h1 className="text-xl font-extrabold">Attendance Recorded!</h1>
            </div>
          </div>

          <div className="p-6 space-y-4">
            <div className="rounded-2xl border border-[#ccebd9] bg-[#eefaf3] p-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-extrabold text-slate-900 truncate">
                  {submittedRecord.studentName}
                </p>
                {submittedRecord.nameKh && (
                  <p className="text-xs font-medium text-slate-700 truncate">
                    {submittedRecord.nameKh}
                  </p>
                )}
                <p className="text-xs text-slate-500">
                  ID{' '}
                  <span className="font-mono font-bold text-[#14804a]">
                    {submittedRecord.studentId}
                  </span>
                  {submittedRecord.group ? ` · Group ${submittedRecord.group}` : ''}
                </p>
              </div>
              <CheckCircle2 className="w-6 h-6 text-[#0ca678] shrink-0" />
            </div>

            <div className="bg-slate-50 rounded-2xl border border-slate-200/80 p-4 text-left text-xs space-y-2">
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Session</span>
                <span className="font-bold text-slate-800 text-right">{session.title}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Class / Group</span>
                <span className="font-semibold text-slate-800 text-right">
                  {session.className}
                </span>
              </div>
              <div className="flex justify-between gap-3 pt-2 border-t border-slate-200/80">
                <span className="text-slate-500">Recorded At</span>
                <span className="font-semibold text-slate-700 tabular-nums">
                  {formatDateTime(submittedRecord.submittedAt)}
                </span>
              </div>
            </div>

            <div className="text-center space-y-2">
              <Link
                to={loggedInStudent ? '/student' : '/student/login'}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0b63f6] hover:underline"
              >
                <span>View My Attendance History by Sessions</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
              <p className="text-xs text-slate-400">
                You may also safely close this tab.
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gic-student-canvas flex items-center justify-center p-4">
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        onChange={handleButtonPhotoPick}
        className="hidden"
      />

      <div className="w-full max-w-[420px] bg-white rounded-[28px] border border-white/90 shadow-[0_24px_60px_-15px_rgba(30,58,138,0.18)] overflow-hidden animate-fade-in-up">
        {/* Mockup Navy -> Electric Blue Header */}
        <div className="bg-gradient-to-b from-[#071d3d] via-[#0b3578] to-[#0a58ca] px-6 pt-6 pb-5 text-white">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3">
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
                  Student Check-In
                </div>
              </div>
            </div>

            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-teal-400/15 border border-teal-300/35 text-[#7ef3d8] text-xs font-semibold shrink-0">
              <Clock className="w-3.5 h-3.5" />
              <span>{getSessionTimeHint(session)}</span>
            </span>
          </div>

          <h1 className="text-lg font-bold text-white leading-snug mt-4">{session.title}</h1>
          <p className="text-xs text-blue-100/85 mt-1.5 flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 text-blue-200/80 shrink-0" />
            <span>
              {session.className} · Closes {formatDateTime(session.closesAt)}
            </span>
          </p>

          {/* Connected Pill Stepper */}
          <div className="mt-4 pt-3.5 border-t border-white/15 flex items-center">
            <div
              className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs transition ${
                !reviewing
                  ? 'bg-[#0d6efd] text-white font-bold shadow-[0_4px_14px_rgba(13,110,253,0.55)] border border-blue-300/40'
                  : 'bg-white/12 text-blue-100 font-semibold border border-white/20'
              }`}
            >
              {!reviewing && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
              <span>1. Enter ID</span>
            </div>

            <div
              className={`flex-1 h-[1.5px] mx-2.5 rounded-full ${
                reviewing ? 'bg-blue-300/75' : 'bg-white/25'
              }`}
            />

            <div
              className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs transition ${
                reviewing
                  ? 'bg-[#0d6efd] text-white font-bold shadow-[0_4px_14px_rgba(13,110,253,0.55)] border border-blue-300/40'
                  : 'bg-white/10 text-blue-100/90 font-medium border border-white/20'
              }`}
            >
              {reviewing && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
              <span>2. Confirm</span>
            </div>
          </div>
        </div>

        {reviewing ? (
          <form onSubmit={handleConfirmSubmit} className="p-6 space-y-4">
            {session.requiresLocation && (
              <div className="rounded-xl bg-[#eef5ff] border border-[#d6e6ff] px-3.5 py-2.5 flex items-center gap-2 text-xs font-semibold text-[#1d5bbf]">
                <MapPin className="w-4 h-4 shrink-0 text-[#2563eb]" />
                <span>
                  {locationResult
                    ? `Verified GPS: ${Math.ceil(locationResult.distanceMeters)} m away (±${Math.ceil(
                        locationResult.accuracy
                      )} m)`
                    : `Classroom GPS required (within ${session.radiusMeters} m)`}
                </span>
              </div>
            )}

            <div className="rounded-2xl border border-[#ccebd9] bg-[#eefaf3] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#14804a]">
                  <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Confirm Your Profile</span>
                </p>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setReviewing(false)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-800 disabled:opacity-50"
                >
                  <Pencil className="w-3 h-3" />
                  <span>Edit</span>
                </button>
              </div>

              <div className="flex items-center gap-3.5">
                <Avatar
                  src={activePhotoUrl}
                  name={resolvedName}
                  seed={normalizedInputId}
                  size="lg"
                  toneClass="bg-[#0ca678]"
                  editable
                  onPhotoChange={handleSaveStudentPhoto}
                  uploadTitle="Change your profile photo"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-base font-extrabold text-slate-900 truncate">{resolvedName}</p>
                  {confirmedStudent?.nameKh && (
                    <p className="text-xs font-medium text-slate-700 truncate">
                      {confirmedStudent.nameKh}
                    </p>
                  )}
                  <p className="text-xs text-slate-500 mt-0.5">
                    ID{' '}
                    <span className="font-mono font-bold text-[#14804a]">
                      {normalizedInputId}
                    </span>
                    {confirmedStudent?.group ? ` · Group ${confirmedStudent.group}` : ''}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setReviewing(false)}
                className="w-1/3 py-3.5 px-3 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition disabled:opacity-50"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Edit</span>
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="w-2/3 py-3.5 px-4 rounded-xl bg-gradient-to-r from-[#0b63f6] via-[#2b5bf5] to-[#5b3df5] hover:from-[#0956d9] hover:to-[#4c2fe0] disabled:opacity-60 text-white text-xs sm:text-sm font-bold shadow-[0_10px_24px_-6px_rgba(43,91,245,0.5)] flex items-center justify-center gap-2 transition"
              >
                <Send className="w-4 h-4" />
                <span role="status">
                  {submitting
                    ? submissionStage
                    : session.requiresLocation
                    ? 'Verify GPS & Submit'
                    : 'Confirm & Submit'}
                </span>
              </button>
            </div>

            <div className="flex items-center justify-center gap-1.5 text-xs text-slate-500 pt-0.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#10b981]" />
              <span>One verified submission per student ID</span>
            </div>
          </form>
        ) : (
          <form onSubmit={handleContinueToReview} className="p-6 space-y-4">
            {formError && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-start gap-2.5"
              >
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            {session.requiresLocation && (
              <div className="rounded-xl bg-[#eef5ff] border border-[#d6e6ff] px-3.5 py-2.5 flex items-center gap-2 text-xs font-semibold text-[#1d5bbf]">
                <MapPin className="w-4 h-4 shrink-0 text-[#2563eb]" />
                <span>Classroom GPS required (within {session.radiusMeters} m)</span>
              </div>
            )}

            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                Student ID <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={studentId}
                  disabled={submitting}
                  onChange={(e) => {
                    setStudentId(e.target.value);
                    if (formError) setFormError('');
                  }}
                  placeholder="E20240672"
                  className="w-full pl-4 pr-10 py-3 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-900 uppercase tracking-wide shadow-[0_1px_2px_rgba(15,23,42,0.03)] focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 outline-none transition"
                />
                {studentId && (
                  <button
                    type="button"
                    onClick={handleClearIdentity}
                    aria-label="Clear student ID"
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-600 transition"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {usesClassList ? (
              <div aria-live="polite">
                {lookup.status === 'checking' && (
                  <p className="text-xs font-medium text-blue-600 animate-pulse">
                    Checking class roster…
                  </p>
                )}
                {confirmedStudent && (
                  <div className="rounded-2xl border border-[#ccebd9] bg-[#eefaf3] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#14804a]">
                        <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                        <span>Class Member Matched</span>
                      </p>
                      <button
                        type="button"
                        onClick={handleClearIdentity}
                        className="text-xs font-medium text-slate-500 hover:text-slate-800"
                      >
                        Not you?
                      </button>
                    </div>
                    <div className="flex items-center gap-3.5">
                      <Avatar
                        src={activePhotoUrl}
                        name={confirmedStudent.studentName}
                        seed={confirmedStudent.studentId}
                        size="lg"
                        toneClass="bg-[#0ca678]"
                        editable
                        onPhotoChange={handleSaveStudentPhoto}
                        uploadTitle="Upload or change your profile photo"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-extrabold text-slate-900 truncate">
                          {confirmedStudent.studentName}
                        </p>
                        {confirmedStudent.nameKh && (
                          <p className="text-xs font-medium text-slate-700 truncate">
                            {confirmedStudent.nameKh}
                          </p>
                        )}
                        <p className="text-xs text-slate-500 mt-0.5">
                          ID{' '}
                          <span className="font-mono font-bold text-[#14804a]">
                            {confirmedStudent.studentId}
                          </span>
                          {confirmedStudent.group ? ` · Group ${confirmedStudent.group}` : ''}
                        </p>
                        <button
                          type="button"
                          disabled={uploadingPhoto}
                          onClick={() => photoInputRef.current?.click()}
                          className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-[#0b63f6] hover:text-blue-800 disabled:opacity-50"
                        >
                          <Camera className="w-3 h-3" />
                          <span>
                            {uploadingPhoto
                              ? 'Saving photo…'
                              : activePhotoUrl
                              ? 'Change profile photo'
                              : 'Upload your photo'}
                          </span>
                        </button>
                      </div>
                    </div>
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
                      <strong>{session.className}</strong>. Check your ID and try again.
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
              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Student Name <span className="text-rose-500">*</span>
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
                    placeholder="SOUNG VICHKA"
                    className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.03)] focus:border-blue-500 focus:ring-4 focus:ring-blue-500/10 outline-none transition"
                  />
                </div>

                {isValidStudentId(normalizedInputId) && (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-3.5 flex items-center gap-3">
                    <Avatar
                      src={activePhotoUrl}
                      name={studentName || normalizedInputId}
                      seed={normalizedInputId}
                      size="md"
                      editable
                      onPhotoChange={handleSaveStudentPhoto}
                      uploadTitle="Upload your profile photo"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-800 truncate">
                        {studentName.trim() || normalizedInputId}
                      </p>
                      <button
                        type="button"
                        disabled={uploadingPhoto}
                        onClick={() => photoInputRef.current?.click()}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#0b63f6] hover:underline"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span>
                          {uploadingPhoto
                            ? 'Uploading…'
                            : activePhotoUrl
                            ? 'Change profile photo'
                            : 'Add profile photo'}
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || (usesClassList && !confirmedStudent)}
              className="w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-[#0b63f6] via-[#2b5bf5] to-[#5b3df5] hover:from-[#0956d9] hover:to-[#4c2fe0] disabled:opacity-55 text-white text-sm font-bold shadow-[0_10px_24px_-6px_rgba(43,91,245,0.5)] flex items-center justify-center gap-2 transition"
            >
              <span>Review &amp; Verify Attendance</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            <div className="flex items-center justify-center gap-1.5 text-xs text-slate-500 pt-0.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#10b981]" />
              <span>One verified submission per student ID</span>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default StudentAttend;
