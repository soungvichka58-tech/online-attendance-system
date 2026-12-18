import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Pencil,
  Plus,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import {
  MAX_ROSTER_FILE_BYTES,
  cleanText,
  isValidStudentId,
  listNameFromFilename,
  normalizeStudentId,
  parseRosterFile,
  sortStudents,
} from '../utils/roster';
import {
  createStudentList,
  deleteStudentList,
  fetchStudentList,
  fetchStudentLists,
  saveStudentPhoto,
  updateStudentList,
} from '../api/attendflow';
import Avatar from './Avatar';
import { DEFAULT_CLASS_LIST_NAME, DEFAULT_CLASS_STUDENTS } from '../data/defaultClassRoster';

const TEMPLATE_CSV =
  'ID,Noms\r\n' +
  DEFAULT_CLASS_STUDENTS.map((s) => `${s.studentId},${s.studentName}`).join('\r\n') +
  '\r\n';

const StudentPreview = ({ students, totalCount }) => {
  const [expanded, setExpanded] = useState(false);
  const hasKh = students.some((student) => student.nameKh);
  const hasGroup = students.some((student) => student.group);
  const visible = expanded ? students : students.slice(0, 5);
  const canExpand = students.length > 5;
  const displayTotal = totalCount || students.length;

  return (
    <div className="space-y-1.5">
      <div className="overflow-x-auto max-h-64 rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 text-slate-600 sticky top-0 border-b border-slate-200">
            <tr>
              <th className="py-2 px-2.5 w-10">#</th>
              <th className="py-2 px-2.5">Student ID</th>
              <th className="py-2 px-2.5">Full Name</th>
              {hasKh && <th className="py-2 px-2.5">Name (KH)</th>}
              {hasGroup && <th className="py-2 px-2.5">Group</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {visible.map((student, idx) => (
              <tr key={student.studentId} className="hover:bg-slate-50/80">
                <td className="py-2 px-2.5 text-slate-400 tabular-nums">{idx + 1}</td>
                <td className="py-2 px-2.5 font-mono font-semibold text-indigo-700">{student.studentId}</td>
                <td className="py-2 px-2.5 font-medium text-slate-800">
                  <div className="flex items-center gap-2">
                    <Avatar
                      src={student.photoUrl}
                      name={student.studentName}
                      seed={student.studentId}
                      size="xs"
                    />
                    <span>{student.studentName}</span>
                  </div>
                </td>
                {hasKh && <td className="py-2 px-2.5 text-slate-700">{student.nameKh}</td>}
                {hasGroup && <td className="py-2 px-2.5 text-slate-600">{student.group}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>
          Showing {visible.length} of {displayTotal} students
        </span>
        {canExpand && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:text-indigo-800"
          >
            {expanded ? (
              <>
                <span>Show fewer</span>
                <ChevronUp className="w-3.5 h-3.5" />
              </>
            ) : (
              <>
                <span>View all {students.length}</span>
                <ChevronDown className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
};

const StudentListPicker = ({
  teacherId,
  value,
  onChange,
  onBusyChange,
  disabled = false,
  autoSelectFirst = false,
}) => {
  const selectId = useId();
  const fileId = useId();
  const nameId = useId();
  const sortId = useId();
  const fileRef = useRef(null);
  const [lists, setLists] = useState([]);
  const [loadingLists, setLoadingLists] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState(null); // { students, filename }
  const [draftName, setDraftName] = useState('');
  const [draftSort, setDraftSort] = useState('name');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  // Edit existing saved list
  const [editingSaved, setEditingSaved] = useState(false);
  const [editListName, setEditListName] = useState('');
  const [editStudents, setEditStudents] = useState([]);
  const [newStudentId, setNewStudentId] = useState('');
  const [newStudentName, setNewStudentName] = useState('');

  const openEditSavedList = async () => {
    if (!value) return;
    setError('');
    setBusyState('loading-edit');
    try {
      const full = await fetchStudentList(value.id);
      setEditListName(full.name);
      setEditStudents(sortStudents(full.students, 'name'));
      setEditingSaved(true);
    } catch (err) {
      setError(err.message || 'Unable to load list for editing.');
    } finally {
      setBusyState('');
    }
  };

  const handleAddStudentToEdit = () => {
    const sid = normalizeStudentId(newStudentId);
    const sname = cleanText(newStudentName);
    if (!isValidStudentId(sid)) {
      setError('Student ID must contain 2–30 letters, numbers, underscores, or hyphens.');
      return;
    }
    if (sname.length < 2) {
      setError('Student name must be at least 2 characters.');
      return;
    }
    if (editStudents.some((s) => normalizeStudentId(s.studentId) === sid)) {
      setError(`Student ID "${sid}" is already in this list.`);
      return;
    }
    setError('');
    setEditStudents((prev) => sortStudents([...prev, { studentId: sid, studentName: sname }], 'name'));
    setNewStudentId('');
    setNewStudentName('');
  };

  const handleSaveEditedList = async () => {
    const cleanName = cleanText(editListName);
    if (!cleanName) {
      setError('Enter a name for this student list.');
      return;
    }
    if (editStudents.length === 0) {
      setError('A saved student list must keep at least 1 student.');
      return;
    }
    setError('');
    setBusyState('saving');
    try {
      const updated = await updateStudentList(value.id, {
        name: cleanName,
        students: sortStudents(editStudents, 'name'),
      });
      setLists((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
      onChange(updated);
      setEditingSaved(false);
    } catch (err) {
      setError(err.message || 'Could not update student list.');
    } finally {
      setBusyState('');
    }
  };

  const setBusyState = (state) => {
    setBusy(state);
    onBusyChange?.(Boolean(state));
  };

  const didAutoSelectRef = useRef(false);

  const loadLists = async () => {
    setLoadingLists(true);
    setLoadError('');
    try {
      const fetched = await fetchStudentLists();
      setLists(fetched);
      if (autoSelectFirst && !didAutoSelectRef.current && !value && fetched.length > 0) {
        didAutoSelectRef.current = true;
        onChange(fetched[0]);
      }
    } catch (err) {
      console.error(err);
      setLoadError('Unable to load your saved student lists.');
    } finally {
      setLoadingLists(false);
    }
  };

  const restoreDefaultList = async () => {
    setError('');
    setBusyState('saving');
    try {
      const saved = await createStudentList({
        name: DEFAULT_CLASS_LIST_NAME,
        students: DEFAULT_CLASS_STUDENTS,
      });
      setLists((prev) => [saved, ...prev]);
      onChange(saved);
    } catch (err) {
      console.error(err);
      setError(err.message || 'Unable to save default class list.');
    } finally {
      setBusyState('');
    }
  };

  useEffect(() => {
    if (teacherId) loadLists();
  }, [teacherId]);

  const options = value && !lists.some((list) => list.id === value.id) ? [value, ...lists] : lists;

  const sortedDraftStudents = useMemo(
    () => (draft ? sortStudents(draft.students, draftSort) : []),
    [draft, draftSort]
  );

  const handleFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError('');
    setBusyState('reading');
    try {
      if (!/\.(csv|xlsx|xls)$/i.test(file.name)) throw new Error('Choose a CSV, XLSX, or XLS file.');
      if (file.size > MAX_ROSTER_FILE_BYTES) throw new Error('Choose a student list smaller than 5 MB.');
      const students = parseRosterFile(await file.arrayBuffer());
      setDraft({ students, filename: file.name });
      setDraftSort('name');
      setDraftName(listNameFromFilename(file.name) || 'Student list');
    } catch (err) {
      setError(err.message || 'Unable to read this file. Please check the student list.');
    } finally {
      setBusyState('');
      event.target.value = '';
    }
  };

  const cancelDraft = () => {
    setDraft(null);
    setDraftName('');
    setError('');
    if (fileRef.current) fileRef.current.value = '';
  };

  const saveDraft = async () => {
    const name = draftName.trim().replace(/\s+/g, ' ');
    if (!name || name.length > 80) {
      setError('Give the list a name of 1–80 characters.');
      return;
    }
    setError('');
    setBusyState('saving');
    try {
      const saved = await createStudentList({ name, students: sortedDraftStudents });
      setLists((prev) => [saved, ...prev]);
      onChange(saved);
      cancelDraft();
    } catch (err) {
      console.error(err);
      setError(err.message || 'Unable to save the student list. Check your connection and try again.');
    } finally {
      setBusyState('');
    }
  };

  const handleDelete = async () => {
    if (!value) return;
    setError('');
    setBusyState('deleting');
    try {
      const { sessionCount } = await fetchStudentList(value.id);
      const warning = sessionCount
        ? `Delete "${value.name}"? It is removed from your saved lists, but the ${sessionCount} session(s) already using it keep working.`
        : `Delete the saved list "${value.name}"?`;
      if (!window.confirm(warning)) return;
      await deleteStudentList(value.id);
      setLists((prev) => prev.filter((list) => list.id !== value.id));
      onChange(null);
    } catch (err) {
      console.error(err);
      setError('Unable to delete the student list. Please try again.');
    } finally {
      setBusyState('');
    }
  };

  const locked = disabled || Boolean(busy);

  return (
    <section className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 sm:p-5 space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <span className="w-7 h-7 rounded-lg bg-indigo-100 text-indigo-600 flex items-center justify-center">
            <Users className="w-4 h-4" />
          </span>
          <span>Class Roster / Student List</span>
        </h3>
        {value && (
          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800">
            <CheckCircle2 className="w-3.5 h-3.5" />
            {value.studentCount} students
          </span>
        )}
      </div>
      <p className="text-xs text-slate-600 leading-relaxed">
        Choose a saved class list or import a CSV/Excel roster once to reuse across sessions. Students enter their ID and confirm their exact name before submitting.
      </p>

      <div>
        <label htmlFor={selectId} className="block text-xs font-semibold text-slate-700 mb-1.5">
          Saved student lists
        </label>
        <select
          id={selectId}
          value={value?.id ?? ''}
          disabled={locked || loadingLists}
          onChange={(event) => onChange(options.find((list) => list.id === event.target.value) ?? null)}
          className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm focus:ring-2 focus:ring-indigo-600 focus:border-indigo-600 outline-none disabled:opacity-60"
        >
          <option value="">No list (any student ID can check in)</option>
          {options.map((list) => (
            <option key={list.id} value={list.id}>
              {list.name} ({list.studentCount} students)
            </option>
          ))}
        </select>
        {loadingLists && <p role="status" className="mt-1.5 text-xs text-slate-500">Loading saved lists…</p>}
        {loadError && (
          <p role="alert" className="mt-1.5 text-xs text-rose-700">
            {loadError}{' '}
            <button type="button" onClick={loadLists} className="font-semibold text-indigo-600 hover:underline">
              Retry
            </button>
          </p>
        )}
        {!loadingLists && !loadError && lists.length === 0 && !draft && (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-white p-2.5">
            <span className="text-xs text-slate-600">No saved class list found.</span>
            <button
              type="button"
              disabled={locked}
              onClick={restoreDefaultList}
              className="rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3 py-1.5 text-xs font-semibold text-white transition"
            >
              Load My Class List (32 Students)
            </button>
          </div>
        )}
      </div>

      {value && !draft && (
        <div className="space-y-2.5 rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-3">
          <p role="status" className="text-xs font-semibold text-emerald-800">
            Active list: &ldquo;{value.name}&rdquo; ({value.studentCount} students). Expected class size follows this list.
          </p>
          {editingSaved ? (
            <div className="rounded-xl border border-indigo-200 bg-white p-3 space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">List Name</label>
                <input
                  type="text"
                  value={editListName}
                  onChange={(e) => setEditListName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:ring-2 focus:ring-indigo-600 outline-none"
                />
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={newStudentId}
                  onChange={(e) => setNewStudentId(e.target.value)}
                  placeholder="New ID (e.g. E20240999)"
                  className="sm:w-36 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono uppercase focus:ring-2 focus:ring-indigo-600 outline-none"
                />
                <input
                  type="text"
                  value={newStudentName}
                  onChange={(e) => setNewStudentName(e.target.value)}
                  placeholder="Student Name"
                  className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:ring-2 focus:ring-indigo-600 outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddStudentToEdit}
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add</span>
                </button>
              </div>

              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200">
                {editStudents.map((st, idx) => (
                  <div key={st.studentId} className="px-2.5 py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="text-slate-400 tabular-nums w-5 shrink-0">{idx + 1}.</span>
                      <Avatar
                        src={st.photoUrl}
                        name={st.studentName}
                        seed={st.studentId}
                        size="sm"
                        editable
                        onPhotoChange={async (url) => {
                          await saveStudentPhoto(st.studentId, url);
                          setEditStudents((prev) =>
                            prev.map((x) =>
                              x.studentId === st.studentId ? { ...x, photoUrl: url } : x
                            )
                          );
                        }}
                        uploadTitle={`Upload photo for ${st.studentName}`}
                      />
                      <div className="min-w-0 truncate">
                        <span className="font-mono font-semibold text-indigo-700 mr-2">{st.studentId}</span>
                        <span className="font-medium text-slate-800">{st.studentName}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setEditStudents((prev) => prev.filter((x) => x.studentId !== st.studentId))
                      }
                      title="Remove student"
                      className="p-1 text-slate-400 hover:text-rose-600 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={locked}
                  onClick={handleSaveEditedList}
                  className="rounded-lg bg-indigo-600 hover:bg-indigo-700 px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                >
                  {busy === 'saving' ? 'Saving…' : `Save List (${editStudents.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingSaved(false)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              {value.students?.length > 0 && (
                <StudentPreview students={sortStudents(value.students, 'name')} totalCount={value.studentCount} />
              )}
              <div className="flex flex-wrap items-center gap-3 pt-0.5">
                <button
                  type="button"
                  disabled={locked}
                  onClick={openEditSavedList}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  {busy === 'loading-edit' ? 'Loading…' : 'Edit / Add students'}
                </button>
                <button
                  type="button"
                  disabled={locked}
                  onClick={handleDelete}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-rose-600 hover:text-rose-700 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {busy === 'deleting' ? 'Deleting…' : 'Delete list'}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      <div className="border-t border-slate-200 pt-3.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={fileId} className="block text-xs font-semibold text-slate-700">
            Import a new list (CSV or Excel)
          </label>
          <a
            download="student-list-template.csv"
            href={'data:text/csv;charset=utf-8,' + encodeURIComponent(TEMPLATE_CSV)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800"
          >
            <Download className="w-3.5 h-3.5" />
            Download CSV template
          </a>
        </div>
        <p className="text-xs text-slate-500">
          Needs <strong>ID</strong> and <strong>Name / Noms</strong> columns (<strong>Name_KH</strong> and <strong>Groupe</strong> are also saved). Single worksheet, up to 2,000 students.
        </p>
        <input
          ref={fileRef}
          id={fileId}
          type="file"
          accept=".csv,.xlsx,.xls"
          disabled={locked}
          onChange={handleFile}
          className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-xl file:border-0 file:bg-indigo-100 hover:file:bg-indigo-200 file:px-3.5 file:py-2 file:font-semibold file:text-indigo-700 file:cursor-pointer disabled:opacity-50"
        />
        {busy === 'reading' && (
          <p role="status" className="text-xs text-indigo-600 flex items-center gap-1.5">
            <Upload className="w-3.5 h-3.5 animate-bounce" />
            Reading student list…
          </p>
        )}
      </div>

      {draft && (
        <div className="rounded-xl border border-indigo-200 bg-white p-3.5 space-y-3 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <p className="text-xs font-semibold text-slate-800">
              {sortedDraftStudents.length} students ready from <span className="font-mono text-indigo-700">{draft.filename}</span>
            </p>
            <div className="flex items-center gap-1.5">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
              <label htmlFor={sortId} className="text-xs font-medium text-slate-600">
                Order:
              </label>
              <select
                id={sortId}
                value={draftSort}
                disabled={locked}
                onChange={(e) => setDraftSort(e.target.value)}
                className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 text-xs font-semibold text-slate-700 outline-none focus:ring-2 focus:ring-indigo-600"
              >
                <option value="name">Name (A → Z)</option>
                <option value="id">Student ID (A → Z)</option>
                <option value="group">Group, then Name</option>
                <option value="list">Original File Order</option>
              </select>
            </div>
          </div>

          <StudentPreview students={sortedDraftStudents} />

          <div>
            <label htmlFor={nameId} className="block text-xs font-semibold text-slate-700 mb-1">
              List name
            </label>
            <input
              id={nameId}
              value={draftName}
              maxLength={80}
              disabled={locked}
              onChange={(event) => setDraftName(event.target.value)}
              placeholder="e.g., I3-GIC Semester 1"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-600 outline-none"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={locked}
              onClick={saveDraft}
              className="rounded-xl bg-indigo-600 hover:bg-indigo-700 px-4 py-2 text-xs font-semibold text-white shadow-sm transition disabled:opacity-60"
            >
              {busy === 'saving' ? 'Saving sorted list…' : 'Save List & Use It'}
            </button>
            <button
              type="button"
              disabled={locked}
              onClick={cancelDraft}
              className="rounded-xl border border-slate-300 hover:bg-slate-50 px-3.5 py-2 text-xs font-semibold text-slate-700 transition disabled:opacity-60"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-2.5">{error}</p>}
    </section>
  );
};

export default StudentListPicker;
