import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Camera,
  Cloud,
  Copy,
  Database,
  Download,
  Images,
  Mail,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings as SettingsIcon,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import {
  exportBackupData,
  fetchStorageStatus,
  fetchStudentDirectoryMeta,
  fetchStudentList,
  fetchStudentLists,
  resetStudentAccountPassword,
  restoreBackupData,
  saveProfile,
  saveStudentPhoto,
  saveStudentPhotosBulk,
  triggerCloudSync,
} from '../../api/attendflow';
import { useAuth } from '../../context/AuthContext';
import { formatDateOnly } from '../../utils/dateUtils';
import { processProfileImageFile } from '../../utils/imageUtils';
import { normalizeStudentId, sortStudents } from '../../utils/roster';
import { DEFAULT_CLASS_STUDENTS } from '../../data/defaultClassRoster';
import Avatar from '../../components/Avatar';
import TelegramBotCard from '../../components/TelegramBotCard';
import toast from 'react-hot-toast';

const Settings = () => {
  const { user, teacherProfile, refreshProfile, updateAdminPhoto } = useAuth();
  const [displayName, setDisplayName] = useState('');
  const [totalExpectedStudents, setTotalExpectedStudents] = useState(32);
  const [saving, setSaving] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [storageStatus, setStorageStatus] = useState(null);
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [showCloudGuide, setShowCloudGuide] = useState(false);

  const adminPhotoInputRef = useRef(null);
  const backupFileInputRef = useRef(null);
  const bulkPhotoInputRef = useRef(null);

  // Classmate photos manager state
  const [lists, setLists] = useState([]);
  const [selectedListId, setSelectedListId] = useState('');
  const [students, setStudents] = useState(DEFAULT_CLASS_STUDENTS);
  const [photosMap, setPhotosMap] = useState({});
  const [accountsMap, setAccountsMap] = useState({});
  const [photoSearch, setPhotoSearch] = useState('');
  const [bulkUploading, setBulkUploading] = useState(false);

  useEffect(() => {
    if (teacherProfile) {
      setDisplayName(teacherProfile.displayName || '');
      setTotalExpectedStudents(teacherProfile.totalExpectedStudents || 32);
    }
  }, [teacherProfile]);

  useEffect(() => {
    if (!user) return;
    Promise.all([
      fetchStudentLists().catch(() => []),
      fetchStudentDirectoryMeta().catch(() => ({ photos: {}, accounts: {} })),
      fetchStorageStatus().catch(() => null),
    ]).then(([savedLists, dirMeta, stStatus]) => {
      setLists(savedLists);
      setPhotosMap(dirMeta.photos || {});
      setAccountsMap(dirMeta.accounts || {});
      if (stStatus) setStorageStatus(stStatus);
      if (savedLists.length > 0) setSelectedListId(savedLists[0].id);
    });
  }, [user]);

  useEffect(() => {
    let cancelled = false;
    if (!selectedListId) {
      setStudents(DEFAULT_CLASS_STUDENTS);
      return undefined;
    }
    fetchStudentList(selectedListId)
      .then((full) => {
        if (!cancelled && full?.students?.length) {
          setStudents(sortStudents(full.students, 'name'));
        }
      })
      .catch(() => {
        if (!cancelled) setStudents(DEFAULT_CLASS_STUDENTS);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedListId]);

  const handleSavePreferences = async (e) => {
    e.preventDefault();
    if (!user) return;
    setSaving(true);
    try {
      await saveProfile({
        displayName: displayName.trim(),
        totalExpectedStudents: Number(totalExpectedStudents) || 32,
      });
      await refreshProfile();
      toast.success('Settings saved!');
    } catch {
      toast.error('Failed to update settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleAdminPhotoFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await processProfileImageFile(file);
      await updateAdminPhoto(dataUrl);
      toast.success('Admin profile photo updated!');
    } catch (err) {
      toast.error(err.message || 'Could not upload admin photo.');
    }
  };

  const handleRemoveAdminPhoto = async () => {
    try {
      await updateAdminPhoto('');
      toast.success('Admin profile photo removed.');
    } catch {
      toast.error('Could not remove photo.');
    }
  };

  const handleSingleStudentPhoto = async (studentId, dataUrl) => {
    const norm = normalizeStudentId(studentId);
    try {
      await saveStudentPhoto(norm, dataUrl);
      setPhotosMap((prev) => {
        const next = { ...prev };
        if (dataUrl) next[norm] = dataUrl;
        else delete next[norm];
        return next;
      });
      toast.success(dataUrl ? `Updated photo for ${norm}` : `Removed photo for ${norm}`);
    } catch (err) {
      toast.error(err.message || 'Could not save student photo.');
    }
  };

  // Bulk match selected image files by Student ID or Student Name in the filename
  const handleBulkPhotosSelected = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;

    setBulkUploading(true);
    try {
      const matchedPayload = {};
      let unmatched = 0;

      for (const file of files) {
        const baseName = file.name.replace(/\.[^.]+$/, '').trim();
        const upperBase = baseName.toUpperCase();
        const compactBase = upperBase.replace(/[^A-Z0-9]/g, '');

        const matchedStudent = students.find((s) => {
          const sid = normalizeStudentId(s.studentId);
          const snameCompact = String(s.studentName || '')
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '');
          return (
            upperBase === sid ||
            upperBase.includes(sid) ||
            (snameCompact.length >= 4 && compactBase === snameCompact)
          );
        });

        if (!matchedStudent) {
          unmatched += 1;
          continue;
        }
        const dataUrl = await processProfileImageFile(file);
        matchedPayload[normalizeStudentId(matchedStudent.studentId)] = dataUrl;
      }

      const matchedCount = Object.keys(matchedPayload).length;
      if (matchedCount === 0) {
        toast.error(
          'No filenames matched a Student ID or Name (name files like E20240672.jpg or SOUNG VICHKA.png).'
        );
        return;
      }

      const res = await saveStudentPhotosBulk(matchedPayload);
      setPhotosMap(res.photos || { ...photosMap, ...matchedPayload });
      toast.success(
        unmatched > 0
          ? `Uploaded ${matchedCount} classmate photos (${unmatched} unmatched files skipped).`
          : `Uploaded ${matchedCount} classmate profile photos!`
      );
    } catch (err) {
      toast.error(err.message || 'Bulk photo upload failed.');
    } finally {
      setBulkUploading(false);
    }
  };

  const filteredStudents = useMemo(() => {
    const q = photoSearch.trim().toLowerCase();
    const sorted = sortStudents(students, 'name');
    if (!q) return sorted;
    return sorted.filter(
      (s) =>
        s.studentId.toLowerCase().includes(q) || s.studentName.toLowerCase().includes(q)
    );
  }, [students, photoSearch]);

  const photosUploadedCount = useMemo(
    () =>
      students.filter((s) => Boolean(photosMap[normalizeStudentId(s.studentId)] || s.photoUrl))
        .length,
    [students, photosMap]
  );

  const handleDownloadBackup = async () => {
    setBackingUp(true);
    try {
      const payload = await exportBackupData();
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json;charset=utf-8;',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `gicb_backup_${formatDateOnly(new Date())}.json`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success('Full data & photos backup downloaded!');
    } catch (err) {
      toast.error(err.message || 'Unable to export backup.');
    } finally {
      setBackingUp(false);
    }
  };

  const handleRestoreFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoring(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const result = await restoreBackupData(parsed);
      await refreshProfile();
      const dirMeta = await fetchStudentDirectoryMeta().catch(() => ({ photos: {}, accounts: {} }));
      setPhotosMap(dirMeta.photos || {});
      setAccountsMap(dirMeta.accounts || {});
      toast.success(
        `Restored ${result.lists_count} lists, ${result.sessions_count} sessions, and ${result.attendance_count} records!`
      );
    } catch (err) {
      toast.error(err.message || 'Invalid backup file.');
    } finally {
      setRestoring(false);
      e.target.value = '';
    }
  };

  return (
    <div className="max-w-5xl space-y-7">
      <div>
        <h1 className="text-2xl font-extrabold text-slate-900">GICB Settings &amp; Profile Photos</h1>
        <p className="text-sm text-slate-500 mt-1">
          Manage your Admin profile photo, classmate roster photos, default class size, and backups.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Admin Profile & Workspace Preferences */}
        <div className="lg:col-span-5 bg-white rounded-3xl border border-slate-200/80 p-6 shadow-sm space-y-6 h-fit">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <SettingsIcon className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-slate-900">Admin Profile</h2>
              <p className="text-xs text-slate-500">{user?.email}</p>
            </div>
          </div>

          {/* Admin Photo Uploader */}
          <div className="rounded-2xl border border-slate-200/90 bg-slate-50/70 p-4 flex items-center gap-4">
            <Avatar
              src={teacherProfile?.photoUrl}
              name={displayName || user?.displayName || 'Admin'}
              seed={user?.email}
              size="xl"
              editable
              onPhotoChange={async (url) => {
                await updateAdminPhoto(url);
                toast.success('Admin profile photo updated!');
              }}
              uploadTitle="Upload admin profile photo"
            />
            <div className="space-y-2 min-w-0">
              <p className="text-xs font-bold text-slate-800">Admin Profile Photo</p>
              <p className="text-[11px] text-slate-500 leading-snug">
                Displayed on your GICB Dashboard and sidebar navigation.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={adminPhotoInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleAdminPhotoFile}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => adminPhotoInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm transition"
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{teacherProfile?.photoUrl ? 'Change Photo' : 'Upload Photo'}</span>
                </button>
                {teacherProfile?.photoUrl && (
                  <button
                    type="button"
                    onClick={handleRemoveAdminPhoto}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-rose-50 text-slate-600 hover:text-rose-600 text-xs font-semibold transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          <form onSubmit={handleSavePreferences} className="space-y-4">
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                Admin Display Name
              </label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-600 outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                Default Class Size
              </label>
              <input
                type="number"
                min="1"
                max="2000"
                required
                value={totalExpectedStudents}
                onChange={(e) => setTotalExpectedStudents(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-blue-600 outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold shadow-sm transition"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'Saving…' : 'Save Preferences'}</span>
            </button>
          </form>

          {/* Backup & Restore */}
          <div className="pt-5 border-t border-slate-100 space-y-3">
            <div className="flex items-center gap-2.5">
              <Database className="w-4 h-4 text-emerald-600" />
              <h3 className="text-sm font-bold text-slate-900">Backup &amp; Restore (.json)</h3>
            </div>
            <p className="text-xs text-slate-500">
              Includes your profile photo, classmate photos, rosters, sessions, and attendance records.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={backingUp}
                onClick={handleDownloadBackup}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{backingUp ? 'Exporting…' : 'Download Backup'}</span>
              </button>

              <input
                ref={backupFileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleRestoreFile}
                className="hidden"
              />
              <button
                type="button"
                disabled={restoring}
                onClick={() => backupFileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-xs font-bold transition"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{restoring ? 'Restoring…' : 'Restore Backup'}</span>
              </button>
            </div>
          </div>

          {/* Cloud Database Persistence (Supabase / Postgres) */}
          <div className="pt-5 border-t border-slate-100 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cloud className="w-4 h-4 text-blue-600" />
                <h3 className="text-sm font-bold text-slate-900">Cloud Database Sync</h3>
              </div>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                  storageStatus?.cloud_configured
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}
              >
                {storageStatus?.cloud_configured
                  ? `Active (${storageStatus.provider})`
                  : 'Local Disk Mode'}
              </span>
            </div>

            <p className="text-xs text-slate-500 leading-relaxed">
              {storageStatus?.cloud_configured
                ? `Automatically syncing all 32 classmate accounts, sessions, and attendance to ${storageStatus.provider}.`
                : 'Currently saving to .data/attendflow.json. For free cloud hosting without a persistent disk, connect a free Supabase Postgres database via environment variables.'}
            </p>

            {storageStatus?.cloud_configured ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={syncingCloud}
                  onClick={async () => {
                    setSyncingCloud(true);
                    try {
                      const res = await triggerCloudSync();
                      if (res.status) setStorageStatus(res.status);
                      if (res.synced) toast.success('Synced to cloud database!');
                      else toast.error(res.error || 'Cloud sync failed.');
                    } catch (err) {
                      toast.error(err.message || 'Cloud sync failed.');
                    } finally {
                      setSyncingCloud(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingCloud ? 'animate-spin' : ''}`} />
                  <span>{syncingCloud ? 'Syncing…' : 'Sync to Cloud Now'}</span>
                </button>
                {storageStatus.last_synced_at && (
                  <span className="text-[11px] text-slate-400">
                    Last sync: {new Date(storageStatus.last_synced_at).toLocaleTimeString()}
                  </span>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => setShowCloudGuide((v) => !v)}
                  className="text-xs font-bold text-blue-600 hover:underline"
                >
                  {showCloudGuide
                    ? 'Hide Supabase Cloud Setup'
                    : 'View Free Supabase Cloud DB Setup →'}
                </button>
                {showCloudGuide && (
                  <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 space-y-2.5 text-xs">
                    <p className="font-semibold text-slate-700">
                      1. Run this SQL once in Supabase SQL Editor:
                    </p>
                    <pre className="p-2.5 rounded-xl bg-slate-900 text-emerald-300 font-mono text-[11px] overflow-x-auto">
                      {storageStatus?.setup_sql ||
                        `CREATE TABLE IF NOT EXISTS public.gicb_kv_store (\n  id text PRIMARY KEY,\n  state jsonb NOT NULL,\n  updated_at timestamptz NOT NULL DEFAULT now()\n);`}
                    </pre>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(
                          storageStatus?.setup_sql ||
                            'CREATE TABLE IF NOT EXISTS public.gicb_kv_store (id text PRIMARY KEY, state jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());'
                        );
                        toast.success('Supabase SQL copied!');
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Copy SQL</span>
                    </button>
                    <p className="text-[11px] text-slate-600 pt-1">
                      2. Set <code className="font-mono text-blue-700">SUPABASE_URL</code> and{' '}
                      <code className="font-mono text-blue-700">SUPABASE_SERVICE_ROLE_KEY</code> on Render / Railway.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Classmate Profile Photos Gallery */}
        <div className="lg:col-span-7 bg-white rounded-3xl border border-slate-200/80 p-6 shadow-sm space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <Users className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-bold text-slate-900">
                  Classmate Profile Photos ({photosUploadedCount} / {students.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Click any classmate&apos;s camera badge to upload their photo, or students can upload their own during check-in.
                </p>
              </div>
            </div>

            <div>
              <input
                ref={bulkPhotoInputRef}
                type="file"
                accept="image/*"
                multiple
                onChange={handleBulkPhotosSelected}
                className="hidden"
              />
              <button
                type="button"
                disabled={bulkUploading}
                onClick={() => bulkPhotoInputRef.current?.click()}
                title="Name files by Student ID (e.g. E20240672.jpg) or Student Name to auto-match"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-700 text-xs font-bold transition shrink-0"
              >
                <Images className="w-4 h-4" />
                <span>{bulkUploading ? 'Matching…' : 'Bulk Upload Photos'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {lists.length > 0 && (
              <select
                value={selectedListId}
                onChange={(e) => setSelectedListId(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-semibold bg-slate-50 focus:ring-2 focus:ring-blue-600 outline-none"
              >
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({l.studentCount} students)
                  </option>
                ))}
              </select>
            )}
            <div className={`relative ${lists.length === 0 ? 'sm:col-span-2' : ''}`}>
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3.5 top-2.5" />
              <input
                type="text"
                value={photoSearch}
                onChange={(e) => setPhotoSearch(e.target.value)}
                placeholder="Search classmate ID or name…"
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-xs focus:ring-2 focus:ring-blue-600 outline-none"
              />
            </div>
          </div>

          <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200/70 rounded-xl px-3 py-2">
            <strong>Tip for Bulk Upload:</strong> Select multiple image files named with each classmate&apos;s ID (for example <code className="font-mono text-blue-700">E20240672.jpg</code>) or full name (<code className="font-mono text-blue-700">SOUNG VICHKA.png</code>) to assign them automatically.
          </p>

          <div className="max-h-[32rem] overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2.5 pr-1">
            {filteredStudents.map((st) => {
              const normId = normalizeStudentId(st.studentId);
              const photoSrc = photosMap[normId] || st.photoUrl || '';
              const accMeta = accountsMap[normId] || {};
              return (
                <div
                  key={normId}
                  className="rounded-2xl border border-slate-200/90 hover:border-blue-200 p-3 flex items-center justify-between gap-2 transition"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar
                      src={photoSrc}
                      name={st.studentName}
                      seed={normId}
                      size="md"
                      editable
                      onPhotoChange={(url) => handleSingleStudentPhoto(normId, url)}
                      uploadTitle={`Upload photo for ${st.studentName}`}
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold text-slate-900 truncate">
                        {st.studentName}
                      </p>
                      <p className="text-[11px] font-mono font-semibold text-blue-700">
                        {normId}
                      </p>
                      {accMeta.email && (
                        <p className="text-[10px] text-slate-500 truncate flex items-center gap-1 mt-0.5">
                          <Mail className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                          <span className="truncate">{accMeta.email}</span>
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {accMeta.has_custom_password && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm(`Reset password for ${st.studentName} back to "${normId}"?`)) return;
                          try {
                            await resetStudentAccountPassword(normId);
                            setAccountsMap((prev) => ({
                              ...prev,
                              [normId]: { ...prev[normId], has_custom_password: false },
                            }));
                            toast.success(`Password reset to ${normId}`);
                          } catch {
                            toast.error('Could not reset password.');
                          }
                        }}
                        title={`Reset password back to ${normId}`}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {photoSrc && (
                      <button
                        type="button"
                        onClick={() => handleSingleStudentPhoto(normId, '')}
                        title="Remove photo"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Telegram Class Group Bot Integration */}
      <TelegramBotCard />
    </div>
  );
};

export default Settings;
