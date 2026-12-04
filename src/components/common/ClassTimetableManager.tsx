import React, { useState, useEffect, useMemo } from 'react';
import {
  CalendarDays,
  Plus,
  Trash2,
  Save,
  Clock,
  Copy,
  Sparkles,
  Coffee
} from 'lucide-react';
import {
  ClassTimetable,
  SchoolClass,
  Subject,
  TimetableDay,
  TimetableSlot
} from '../../types/cbt';
import {
  buildTimetableId,
  saveClassTimetable,
  subscribeClassTimetables
} from '../../services/firebase';

interface ClassTimetableManagerProps {
  classes: SchoolClass[];
  subjects: Subject[];
  currentUserName: string;
  academicSession: string;
  currentTerm: '1st Term' | '2nd Term' | '3rd Term';
  showNotification: (text: string, type?: 'success' | 'error') => void;
}

const WEEKDAYS: TimetableDay[] = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const normalizeClassKey = (v?: string) => (v || '').trim().toUpperCase().replace(/\s+/g, ' ');

export const ClassTimetableManager: React.FC<ClassTimetableManagerProps> = ({
  classes,
  subjects,
  currentUserName,
  academicSession,
  currentTerm,
  showNotification
}) => {
  const [selectedClass, setSelectedClass] = useState<string>(() => classes[0]?.code || 'SS 1');
  const [selectedSession, setSelectedSession] = useState<string>(academicSession || '2025/2026');
  const [selectedTerm, setSelectedTerm] = useState<'1st Term' | '2nd Term' | '3rd Term'>(
    currentTerm || '1st Term'
  );
  const [selectedDay, setSelectedDay] = useState<TimetableDay>('Monday');
  const [allTimetables, setAllTimetables] = useState<ClassTimetable[]>([]);
  const [slots, setSlots] = useState<TimetableSlot[]>([]);
  const [saving, setSaving] = useState(false);

  // New period composer state
  const [slotForm, setSlotForm] = useState<{
    startTime: string;
    endTime: string;
    subjectName: string;
    teacherName: string;
    room: string;
    isBreak: boolean;
  }>({
    startTime: '08:00',
    endTime: '08:45',
    subjectName: subjects[0]?.name || 'Mathematics',
    teacherName: '',
    room: '',
    isBreak: false
  });

  useEffect(() => {
    if (classes.length > 0 && !classes.some(c => normalizeClassKey(c.code) === normalizeClassKey(selectedClass))) {
      setSelectedClass(classes[0].code);
    }
  }, [classes, selectedClass]);

  useEffect(() => {
    const unsub = subscribeClassTimetables(list => {
      setAllTimetables(list || []);
    });
    return () => unsub();
  }, []);

  const activeTimetableId = useMemo(
    () => buildTimetableId(selectedClass, selectedSession, selectedTerm),
    [selectedClass, selectedSession, selectedTerm]
  );

  const existingTimetable = useMemo(
    () =>
      allTimetables.find(
        t =>
          t.id === activeTimetableId ||
          (normalizeClassKey(t.classGrade) === normalizeClassKey(selectedClass) &&
            t.academicSession === selectedSession &&
            t.term === selectedTerm)
      ) || null,
    [allTimetables, activeTimetableId, selectedClass, selectedSession, selectedTerm]
  );

  useEffect(() => {
    setSlots(existingTimetable?.slots ? [...existingTimetable.slots] : []);
  }, [activeTimetableId, existingTimetable]);

  const daySlots = useMemo(() => {
    return slots
      .filter(s => s.day === selectedDay)
      .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || '') || a.periodNumber - b.periodNumber);
  }, [slots, selectedDay]);

  const handleAddPeriod = (e: React.FormEvent) => {
    e.preventDefault();
    const nextNum = daySlots.length + 1;
    const label = slotForm.isBreak
      ? slotForm.subjectName.trim() || 'Short Break / Assembly'
      : slotForm.subjectName.trim() || subjects[0]?.name || 'General Subject';

    const created: TimetableSlot = {
      id: `slot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      day: selectedDay,
      periodNumber: nextNum,
      startTime: slotForm.startTime || '08:00',
      endTime: slotForm.endTime || '08:45',
      subjectName: label,
      teacherName: slotForm.teacherName.trim(),
      room: slotForm.room.trim(),
      isBreak: slotForm.isBreak
    };

    setSlots(prev => [...prev, created]);
    // Auto-advance start/end time by 45 mins for smooth consecutive entry
    const [h, m] = (slotForm.endTime || '08:45').split(':').map(Number);
    if (!isNaN(h) && !isNaN(m)) {
      const nextEndTotal = h * 60 + m + 45;
      const nh = String(Math.floor(nextEndTotal / 60) % 24).padStart(2, '0');
      const nm = String(nextEndTotal % 60).padStart(2, '0');
      setSlotForm(prev => ({
        ...prev,
        startTime: slotForm.endTime,
        endTime: `${nh}:${nm}`,
        isBreak: false
      }));
    }
  };

  const handleDeleteSlot = (slotId: string) => {
    setSlots(prev => prev.filter(s => s.id !== slotId));
  };

  const handleLoadStarterDay = () => {
    const pickSubj = (idx: number) => subjects[idx % Math.max(1, subjects.length)]?.name || ['Mathematics', 'English Language', 'Physics', 'Chemistry', 'Biology', 'Computer Studies'][idx % 6];
    const starter: TimetableSlot[] = [
      { id: `st_${Date.now()}_1`, day: selectedDay, periodNumber: 1, startTime: '08:00', endTime: '08:45', subjectName: pickSubj(0), room: selectedClass, isBreak: false },
      { id: `st_${Date.now()}_2`, day: selectedDay, periodNumber: 2, startTime: '08:45', endTime: '09:30', subjectName: pickSubj(1), room: selectedClass, isBreak: false },
      { id: `st_${Date.now()}_3`, day: selectedDay, periodNumber: 3, startTime: '09:30', endTime: '10:15', subjectName: pickSubj(2), room: selectedClass, isBreak: false },
      { id: `st_${Date.now()}_4`, day: selectedDay, periodNumber: 4, startTime: '10:15', endTime: '10:40', subjectName: 'Short Break', isBreak: true },
      { id: `st_${Date.now()}_5`, day: selectedDay, periodNumber: 5, startTime: '10:40', endTime: '11:25', subjectName: pickSubj(3), room: selectedClass, isBreak: false },
      { id: `st_${Date.now()}_6`, day: selectedDay, periodNumber: 6, startTime: '11:25', endTime: '12:10', subjectName: pickSubj(4), room: selectedClass, isBreak: false },
      { id: `st_${Date.now()}_7`, day: selectedDay, periodNumber: 7, startTime: '12:10', endTime: '12:45', subjectName: 'Long Break', isBreak: true },
      { id: `st_${Date.now()}_8`, day: selectedDay, periodNumber: 8, startTime: '12:45', endTime: '13:30', subjectName: pickSubj(5), room: selectedClass, isBreak: false }
    ];
    setSlots(prev => [...prev.filter(s => s.day !== selectedDay), ...starter]);
    showNotification(`Loaded 8-period template for ${selectedDay}. Customize subjects or save when ready.`);
  };

  const handleCopyDayToAllWeekdays = () => {
    if (daySlots.length === 0) {
      showNotification(`Add periods to ${selectedDay} before copying to other weekdays.`, 'error');
      return;
    }
    const next: TimetableSlot[] = [];
    WEEKDAYS.forEach(day => {
      daySlots.forEach((slot, i) => {
        next.push({
          ...slot,
          id: `cp_${day}_${Date.now()}_${i}`,
          day,
          periodNumber: i + 1
        });
      });
    });
    setSlots(next);
    showNotification(`Copied ${selectedDay}'s ${daySlots.length} periods across Monday–Friday.`);
  };

  const handleSaveTimetable = async () => {
    if (!selectedClass) {
      showNotification('Please select a class cohort.', 'error');
      return;
    }
    setSaving(true);
    try {
      const payload: ClassTimetable = {
        id: activeTimetableId,
        classGrade: selectedClass,
        academicSession: selectedSession,
        term: selectedTerm,
        slots,
        updatedBy: currentUserName,
        updatedAt: new Date().toISOString()
      };
      await saveClassTimetable(payload);
      showNotification(
        `Weekly timetable saved for ${selectedClass} (${selectedTerm}, ${slots.length} total periods) and synced live to Student Portal.`
      );
    } catch (err: any) {
      showNotification(err?.message || 'Could not save timetable.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-blue-50 text-blue-900 text-[11px] font-bold border border-blue-200 uppercase tracking-wide mb-1">
              <CalendarDays className="w-3.5 h-3.5 text-blue-700" />
              <span>Weekly Class Timetable</span>
            </div>
            <h2 className="text-xl font-black text-slate-900">Class Schedule & Period Matrix (Mon–Fri)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Publish subject timings, classrooms, and break windows. Students see their updated weekly timetable immediately.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadStarterDay}
              className="px-3 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-xs font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-700" />
              <span>Load 8-Period Template ({selectedDay})</span>
            </button>
            <button
              type="button"
              onClick={handleCopyDayToAllWeekdays}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy {selectedDay} to Mon–Fri</span>
            </button>
            <button
              type="button"
              onClick={handleSaveTimetable}
              disabled={saving}
              className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving Timetable...' : 'Save Weekly Timetable'}</span>
            </button>
          </div>
        </div>

        {/* Selectors */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Class Cohort</label>
            <select
              value={selectedClass}
              onChange={(e) => setSelectedClass(e.target.value)}
              className="w-full px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-300 rounded-xl cursor-pointer"
            >
              {classes.map(c => (
                <option key={c.id} value={c.code}>
                  {c.name} ({c.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Academic Session</label>
            <select
              value={selectedSession}
              onChange={(e) => setSelectedSession(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono font-bold bg-slate-50 border border-slate-300 rounded-xl cursor-pointer"
            >
              {['2024/2025', '2025/2026', '2026/2027', '2027/2028'].map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Academic Term</label>
            <select
              value={selectedTerm}
              onChange={(e) => setSelectedTerm(e.target.value as '1st Term' | '2nd Term' | '3rd Term')}
              className="w-full px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-300 rounded-xl cursor-pointer"
            >
              <option value="1st Term">1st Term</option>
              <option value="2nd Term">2nd Term</option>
              <option value="3rd Term">3rd Term</option>
            </select>
          </div>
        </div>

        {/* Weekday Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-3">
          {WEEKDAYS.map(day => {
            const count = slots.filter(s => s.day === day).length;
            const active = selectedDay === day;
            return (
              <button
                key={day}
                type="button"
                onClick={() => setSelectedDay(day)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold cursor-pointer transition-colors flex items-center gap-1.5 ${
                  active
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                }`}
              >
                <span>{day}</span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[10px] font-mono ${
                    active ? 'bg-white/20 text-white' : 'bg-white text-slate-600'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Add Period Form */}
        <form onSubmit={handleAddPeriod} className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-900">Add Period to {selectedDay}</span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer font-bold text-amber-900">
              <input
                type="checkbox"
                checked={slotForm.isBreak}
                onChange={(e) =>
                  setSlotForm(prev => ({
                    ...prev,
                    isBreak: e.target.checked,
                    subjectName: e.target.checked ? 'Short Break' : (subjects[0]?.name || 'Mathematics')
                  }))
                }
                className="rounded text-amber-600"
              />
              <Coffee className="w-3.5 h-3.5 text-amber-700" />
              <span>Break / Assembly Slot</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end">
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Start</label>
              <input
                type="time"
                required
                value={slotForm.startTime}
                onChange={(e) => setSlotForm({ ...slotForm, startTime: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">End</label>
              <input
                type="time"
                required
                value={slotForm.endTime}
                onChange={(e) => setSlotForm({ ...slotForm, endTime: e.target.value })}
                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg font-mono text-xs"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">
                {slotForm.isBreak ? 'Break / Event Label' : 'Subject'}
              </label>
              {slotForm.isBreak ? (
                <input
                  type="text"
                  required
                  value={slotForm.subjectName}
                  onChange={(e) => setSlotForm({ ...slotForm, subjectName: e.target.value })}
                  placeholder="e.g. Short Break, Long Break, Assembly"
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
                />
              ) : (
                <select
                  value={slotForm.subjectName}
                  onChange={(e) => setSlotForm({ ...slotForm, subjectName: e.target.value })}
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-bold"
                >
                  {subjects.map(s => (
                    <option key={s.id} value={s.name}>{s.name}</option>
                  ))}
                  {subjects.length === 0 && <option value="Mathematics">Mathematics</option>}
                </select>
              )}
            </div>

            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Teacher / Room</label>
              <input
                type="text"
                value={slotForm.teacherName}
                onChange={(e) => setSlotForm({ ...slotForm, teacherName: e.target.value })}
                placeholder="e.g. Mr. Ade · Lab 1"
                className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
              />
            </div>

            <button
              type="submit"
              className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-lg inline-flex items-center justify-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Slot</span>
            </button>
          </div>
        </form>

        {/* Active Day Schedule */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <h3 className="font-black text-slate-900">
              {selectedClass} · {selectedDay} Schedule ({daySlots.length} Slots)
            </h3>
            <span className="text-[11px] text-slate-500">
              Remember to click &quot;Save Weekly Timetable&quot; above after editing.
            </span>
          </div>

          {daySlots.length === 0 ? (
            <div className="py-10 text-center border border-dashed border-slate-200 rounded-xl text-xs text-slate-400">
              No periods added for {selectedDay} yet. Use the form above or click &quot;Load 8-Period Template&quot;.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {daySlots.map((slot, idx) => (
                <div
                  key={slot.id}
                  className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                    slot.isBreak
                      ? 'bg-amber-50/70 border-amber-200'
                      : 'bg-white border-slate-200'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-lg flex items-center justify-center font-mono font-black text-xs shrink-0 ${
                        slot.isBreak
                          ? 'bg-amber-200 text-amber-950'
                          : 'bg-blue-900 text-white'
                      }`}
                    >
                      {slot.isBreak ? <Coffee className="w-4 h-4" /> : `P${idx + 1}`}
                    </div>
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 text-xs truncate">
                        {slot.subjectName}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono flex items-center gap-2 mt-0.5">
                        <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                        <span>{slot.startTime} – {slot.endTime}</span>
                        {(slot.teacherName || slot.room) && (
                          <span className="truncate font-sans text-slate-600">
                            · {[slot.teacherName, slot.room].filter(Boolean).join(' · ')}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteSlot(slot.id)}
                    className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer shrink-0"
                    title="Remove period"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Full Mon-Fri Compact Overview Matrix */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-3">
        <h3 className="text-sm font-black text-slate-900">
          Full Monday–Friday Overview ({selectedClass} · {selectedTerm})
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          {WEEKDAYS.map(day => {
            const list = slots
              .filter(s => s.day === day)
              .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
            return (
              <div key={day} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                <div className="font-black text-xs text-slate-900 border-b border-slate-200 pb-1.5 flex items-center justify-between">
                  <span>{day}</span>
                  <span className="text-[10px] font-mono text-slate-500">{list.length}</span>
                </div>
                {list.length === 0 ? (
                  <p className="text-[11px] text-slate-400 italic">No periods</p>
                ) : (
                  <div className="space-y-1.5">
                    {list.map(slot => (
                      <div
                        key={slot.id}
                        className={`p-2 rounded-lg text-[11px] border ${
                          slot.isBreak
                            ? 'bg-amber-50 border-amber-200 text-amber-900'
                            : 'bg-white border-slate-200 text-slate-800'
                        }`}
                      >
                        <div className="font-bold truncate">{slot.subjectName}</div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {slot.startTime}–{slot.endTime}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
