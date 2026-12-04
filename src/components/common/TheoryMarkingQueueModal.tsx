import React, { useState, useMemo, useEffect } from 'react';
import {
  FileText,
  CheckCircle2,
  Clock,
  Search,
  Award,
  X,
  Save,
  UserCheck
} from 'lucide-react';
import { Submission, QuestionResultDetail } from '../../types/cbt';
import { gradeSubmissionTheoryScores } from '../../services/firebase';
import { FormattedAcademicText } from './FormattedAcademicText';

interface TheoryMarkingQueueModalProps {
  isOpen: boolean;
  onClose: () => void;
  submissions: Submission[];
  initialSubmission?: Submission | null;
  graderName: string;
  onGraded?: (updated: Submission) => void;
  showNotification?: (text: string, type?: 'success' | 'error') => void;
}

export const TheoryMarkingQueueModal: React.FC<TheoryMarkingQueueModalProps> = ({
  isOpen,
  onClose,
  submissions,
  initialSubmission = null,
  graderName,
  onGraded,
  showNotification
}) => {
  const [filterMode, setFilterMode] = useState<'pending' | 'graded' | 'all'>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>('');
  const [scoreInputs, setScoreInputs] = useState<Record<string, { score: string; feedback: string }>>({});
  const [saving, setSaving] = useState(false);

  const theorySubmissions = useMemo(() => {
    return submissions.filter(sub => {
      const hasTheoryFlag =
        sub.gradingStatus === 'pending_theory' ||
        (sub.theoryMax && sub.theoryMax > 0) ||
        (sub.detailedResults || []).some(d => d.questionType === 'theory');
      return hasTheoryFlag;
    });
  }, [submissions]);

  const filteredList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return theorySubmissions
      .filter(sub => {
        if (filterMode === 'pending' && sub.gradingStatus !== 'pending_theory') return false;
        if (filterMode === 'graded' && sub.gradingStatus === 'pending_theory') return false;
        if (
          q &&
          !sub.studentName.toLowerCase().includes(q) &&
          !sub.admissionNumber.toLowerCase().includes(q) &&
          !sub.examTitle.toLowerCase().includes(q) &&
          !sub.subject.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.gradingStatus === 'pending_theory' && b.gradingStatus !== 'pending_theory') return -1;
        if (b.gradingStatus === 'pending_theory' && a.gradingStatus !== 'pending_theory') return 1;
        return new Date(b.submittedAt || 0).getTime() - new Date(a.submittedAt || 0).getTime();
      });
  }, [theorySubmissions, filterMode, searchQuery]);

  useEffect(() => {
    if (!isOpen) return;
    if (initialSubmission?.id) {
      setSelectedId(initialSubmission.id);
      if (initialSubmission.gradingStatus !== 'pending_theory') {
        setFilterMode('all');
      } else {
        setFilterMode('pending');
      }
      return;
    }
    if (filteredList.length > 0 && !filteredList.some(s => s.id === selectedId)) {
      setSelectedId(filteredList[0].id || '');
    }
  }, [isOpen, initialSubmission, filteredList, selectedId]);

  const activeSubmission = useMemo(
    () => theorySubmissions.find(s => s.id === selectedId) || filteredList[0] || null,
    [theorySubmissions, filteredList, selectedId]
  );

  const theoryItems: Array<{ item: QuestionResultDetail; key: string }> = useMemo(() => {
    if (!activeSubmission?.detailedResults) return [];
    return activeSubmission.detailedResults
      .map((item, idx) => ({
        item,
        key: item.questionId || `q_${item.questionNumber || idx + 1}`
      }))
      .filter(x => x.item.questionType === 'theory');
  }, [activeSubmission]);

  useEffect(() => {
    if (!activeSubmission) return;
    const init: Record<string, { score: string; feedback: string }> = {};
    (activeSubmission.detailedResults || []).forEach((item, idx) => {
      if (item.questionType === 'theory') {
        const key = item.questionId || `q_${item.questionNumber || idx + 1}`;
        init[key] = {
          score: item.awardedMarks !== undefined ? String(item.awardedMarks) : '0',
          feedback: item.teacherFeedback || ''
        };
      }
    });
    setScoreInputs(init);
  }, [activeSubmission]);

  if (!isOpen) return null;

  const pendingCount = theorySubmissions.filter(s => s.gradingStatus === 'pending_theory').length;

  const liveTheoryTotal = theoryItems.reduce((sum, { item, key }) => {
    const max = Math.max(1, Number(item.maxMarks) || 10);
    const val = Math.min(max, Math.max(0, Number(scoreInputs[key]?.score) || 0));
    return sum + val;
  }, 0);
  const liveTheoryMax = theoryItems.reduce((sum, { item }) => sum + Math.max(1, Number(item.maxMarks) || 10), 0);
  const objScore = activeSubmission?.objectiveScore ?? 0;
  const objMax = activeSubmission?.objectiveMax ?? 0;
  const liveCombinedTotal = Math.max(1, objMax + liveTheoryMax);
  const liveCombinedScore = Math.min(liveCombinedTotal, objScore + liveTheoryTotal);
  const liveCombinedPct = Math.round((liveCombinedScore / liveCombinedTotal) * 100);

  const handleSubmitGrades = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSubmission?.id || saving) return;
    setSaving(true);
    try {
      const payload: Record<string, { score: number; feedback?: string }> = {};
      theoryItems.forEach(({ item, key }) => {
        const max = Math.max(1, Number(item.maxMarks) || 10);
        const rawVal = Number(scoreInputs[key]?.score) || 0;
        payload[key] = {
          score: Math.min(max, Math.max(0, rawVal)),
          feedback: scoreInputs[key]?.feedback || ''
        };
      });

      const updated = await gradeSubmissionTheoryScores(activeSubmission.id, payload, graderName);
      if (updated) {
        showNotification?.(
          `Saved ${updated.studentName}'s theory grades (${updated.theoryScore}/${updated.theoryMax}) -> ${updated.percentage}% synced to CA broadsheet.`
        );
        onGraded?.(updated);
      }
    } catch (err: any) {
      showNotification?.(err?.message || 'Failed to save theory grades.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-60 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-6xl w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between border-b-2 border-amber-400 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/40 flex items-center justify-center">
              <FileText className="w-5 h-5 text-amber-300" />
            </div>
            <div>
              <h3 className="font-black text-sm sm:text-base">
                Theory & Essay Marking Workbench
              </h3>
              <p className="text-[11px] text-slate-300">
                Grade written candidate scripts, award marks per question, and auto-sync final percentage to Report Broadsheet
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-400 text-slate-950 font-black text-xs">
              <Clock className="w-3.5 h-3.5" />
              {pendingCount} Pending
            </span>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body Split Layout */}
        <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
          {/* Left Queue Sidebar */}
          <div className="lg:w-80 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50 flex flex-col max-h-64 lg:max-h-full">
            <div className="p-3 border-b border-slate-200 space-y-2.5 bg-white">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search student or subject..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-3 gap-1 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => setFilterMode('pending')}
                  className={`py-1 rounded-lg border cursor-pointer ${
                    filterMode === 'pending'
                      ? 'bg-amber-500 text-slate-950 border-amber-500'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                  }`}
                >
                  Pending ({pendingCount})
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode('graded')}
                  className={`py-1 rounded-lg border cursor-pointer ${
                    filterMode === 'graded'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                  }`}
                >
                  Graded
                </button>
                <button
                  type="button"
                  onClick={() => setFilterMode('all')}
                  className={`py-1 rounded-lg border cursor-pointer ${
                    filterMode === 'all'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                  }`}
                >
                  All ({theorySubmissions.length})
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-200">
              {filteredList.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  No scripts in this queue view.
                </div>
              ) : (
                filteredList.map(sub => {
                  const isActive = activeSubmission?.id === sub.id;
                  const isPending = sub.gradingStatus === 'pending_theory';
                  return (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => setSelectedId(sub.id || '')}
                      className={`w-full text-left p-3 transition-colors cursor-pointer ${
                        isActive ? 'bg-blue-50 border-l-4 border-l-blue-900' : 'hover:bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-xs text-slate-900 truncate">{sub.studentName}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase shrink-0 ${
                            isPending ? 'bg-amber-100 text-amber-900' : 'bg-emerald-100 text-emerald-900'
                          }`}
                        >
                          {isPending ? 'Needs Marking' : `${sub.percentage}%`}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                        {sub.subject} · {sub.classGrade} · {sub.admissionNumber}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Grading Area */}
          <div className="flex-1 overflow-y-auto p-5 sm:p-6 bg-white">
            {!activeSubmission ? (
              <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 py-16 space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 opacity-60" />
                <div className="text-sm font-bold text-slate-700">No Theory Script Selected</div>
                <p className="text-xs max-w-sm">
                  Select a candidate script from the left panel to grade essay responses and publish their combined score.
                </p>
              </div>
            ) : (
              <form onSubmit={handleSubmitGrades} className="space-y-5">
                {/* Script Score Summary Header */}
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-base font-black text-slate-900">{activeSubmission.studentName}</h4>
                      <span className="text-xs font-mono text-slate-500">({activeSubmission.admissionNumber})</span>
                      <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-900 text-[10px] font-bold">
                        {activeSubmission.classGrade}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-0.5">
                      {activeSubmission.examTitle} · <strong>{activeSubmission.subject}</strong>
                    </p>
                    {activeSubmission.gradedBy && (
                      <p className="text-[11px] text-emerald-700 font-semibold mt-1 flex items-center gap-1">
                        <UserCheck className="w-3.5 h-3.5" />
                        Last graded by {activeSubmission.gradedBy}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-3 bg-white border border-slate-200 rounded-xl px-4 py-2.5 shrink-0">
                    {objMax > 0 && (
                      <div className="text-center pr-3 border-r border-slate-200">
                        <div className="text-[10px] font-bold text-slate-400 uppercase">MCQ Part</div>
                        <div className="text-sm font-black font-mono text-slate-800">{objScore}/{objMax}</div>
                      </div>
                    )}
                    <div className="text-center pr-3 border-r border-slate-200">
                      <div className="text-[10px] font-bold text-indigo-600 uppercase">Theory Part</div>
                      <div className="text-sm font-black font-mono text-indigo-900">{liveTheoryTotal}/{liveTheoryMax}</div>
                    </div>
                    <div className="text-center">
                      <div className="text-[10px] font-bold text-emerald-700 uppercase">Combined</div>
                      <div className="text-lg font-black font-mono text-emerald-800">{liveCombinedPct}%</div>
                    </div>
                  </div>
                </div>

                {/* Theory Questions */}
                <div className="space-y-4">
                  {theoryItems.map(({ item, key }, idx) => {
                    const max = Math.max(1, Number(item.maxMarks) || 10);
                    const state = scoreInputs[key] || { score: '0', feedback: '' };
                    return (
                      <div key={key} className="rounded-2xl border border-slate-200 bg-slate-50/50 p-4 sm:p-5 space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span className="px-2 py-0.5 rounded bg-indigo-900 text-white font-mono font-bold text-xs">
                                Q{item.questionNumber || idx + 1} · ESSAY
                              </span>
                              {item.topic && (
                                <span className="text-[11px] font-semibold text-slate-500">
                                  Topic: {item.topic}
                                </span>
                              )}
                            </div>
                            <div className="text-xs sm:text-sm font-bold text-slate-900">
                              <FormattedAcademicText text={item.questionText} />
                            </div>
                          </div>
                          <span className="px-2.5 py-1 rounded-lg bg-slate-900 text-amber-300 font-mono font-black text-xs shrink-0">
                            Max {max} Marks
                          </span>
                        </div>

                        {item.markingScheme && (
                          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-950">
                            <strong>Marking Guide:</strong> {item.markingScheme}
                          </div>
                        )}

                        <div className="bg-white border border-slate-300 rounded-xl p-3.5 space-y-1">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            Candidate&apos;s Written Response
                          </div>
                          <div className="text-xs sm:text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                            {item.theoryAnswer && item.theoryAnswer.trim()
                              ? item.theoryAnswer
                              : 'No written response submitted by candidate.'}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-1">
                          <div>
                            <label className="block text-[11px] font-bold text-slate-700 mb-1">
                              Award Marks (0 – {max})
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={max}
                              step="0.5"
                              required
                              value={state.score}
                              onChange={(e) =>
                                setScoreInputs(prev => ({
                                  ...prev,
                                  [key]: { ...state, score: e.target.value }
                                }))
                              }
                              className="w-full px-3 py-2 text-sm font-mono font-black bg-white border border-indigo-300 rounded-xl text-indigo-950"
                            />
                          </div>
                          <div className="sm:col-span-3">
                            <label className="block text-[11px] font-bold text-slate-700 mb-1">
                              Teacher Feedback / Remark (Optional)
                            </label>
                            <input
                              type="text"
                              placeholder="Good point on definition; show full working steps next time..."
                              value={state.feedback}
                              onChange={(e) =>
                                setScoreInputs(prev => ({
                                  ...prev,
                                  [key]: { ...state, feedback: e.target.value }
                                }))
                              }
                              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Footer Save Action */}
                <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 sticky bottom-0 bg-white py-3">
                  <div className="text-xs text-slate-600 flex items-center gap-1.5">
                    <Award className="w-4 h-4 text-emerald-600" />
                    <span>
                      Combined Result: <strong className="font-mono">{liveCombinedScore}/{liveCombinedTotal} ({liveCombinedPct}%)</strong>
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer"
                    >
                      Close
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-5 py-2.5 text-xs font-bold bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl shadow-sm flex items-center gap-2 cursor-pointer disabled:opacity-50"
                    >
                      <Save className="w-4 h-4" />
                      <span>{saving ? 'Saving & Syncing...' : 'Save Grades & Sync to Broadsheet'}</span>
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
