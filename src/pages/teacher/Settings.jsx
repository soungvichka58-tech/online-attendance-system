import React, { useState, useEffect, useRef } from 'react';
import { Database, Download, Save, Settings as SettingsIcon, Upload } from 'lucide-react';
import { exportBackupData, restoreBackupData, saveProfile } from '../../api/attendflow';
import { useAuth } from '../../context/AuthContext';
import { formatDateOnly } from '../../utils/dateUtils';
import toast from 'react-hot-toast';

const Settings = () => {
  const { user, teacherProfile, refreshProfile } = useAuth();
  const [displayName, setDisplayName] = useState('');
  const [totalExpectedStudents, setTotalExpectedStudents] = useState(32);
  const [saving, setSaving] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const fileInputRef = useRef(null);

  useEffect(() => {
    if (teacherProfile) {
      setDisplayName(teacherProfile.displayName || '');
      setTotalExpectedStudents(teacherProfile.totalExpectedStudents || 32);
    }
  }, [teacherProfile]);

  const handleSave = async (e) => {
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
      link.setAttribute('download', `attendflow_backup_${formatDateOnly(new Date())}.json`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success('Full data backup downloaded!');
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
    <div className="max-w-xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Instructor Settings</h1>
        <p className="text-sm text-slate-500 mt-1">
          Configure your profile, default class size, and back up or restore your attendance data.
        </p>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-sm">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <SettingsIcon className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-bold text-slate-900">Workspace Preferences</h2>
            <p className="text-xs text-slate-500">{user?.email}</p>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1.5">
              Instructor Display Name
            </label>
            <input
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-1.5">
              Default Total Students per Class
            </label>
            <input
              type="number"
              min="1"
              max="2000"
              required
              value={totalExpectedStudents}
              onChange={(e) => setTotalExpectedStudents(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-300 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
            />
            <p className="text-xs text-slate-500 mt-1">
              Used when a session does not attach a saved student list.
            </p>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm transition"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'Saving...' : 'Save Preferences'}</span>
          </button>
        </form>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-sm space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-bold text-slate-900">Backup &amp; Restore Data (.json)</h2>
            <p className="text-xs text-slate-500">
              Save a complete copy of your class lists, sessions, and attendance records, or restore onto another computer.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            disabled={backingUp}
            onClick={handleDownloadBackup}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-semibold shadow-sm transition"
          >
            <Download className="w-4 h-4" />
            <span>{backingUp ? 'Exporting…' : 'Download Backup (.json)'}</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleRestoreFile}
            className="hidden"
          />
          <button
            type="button"
            disabled={restoring}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-700 text-sm font-semibold transition"
          >
            <Upload className="w-4 h-4" />
            <span>{restoring ? 'Restoring…' : 'Restore from Backup'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default Settings;
