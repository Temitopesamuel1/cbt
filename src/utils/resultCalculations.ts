import {
  hasTeacherEnteredSubjectScores,
  resolveCaWeights,
  type CaWeightsConfig,
  type Student,
  type StudentAssessmentRecord,
  type Subject
} from '../types/cbt.ts';

export const PLACEHOLDER_ADMISSION_NUMBERS = new Set([
  '',
  'ADM/000',
  'N/A',
  'NA',
  'NONE',
  '000',
  'NULL',
  '-',
  'UNKNOWN'
]);

export const normalizeClassCode = (val?: string): string =>
  (val || '').trim().toLowerCase().replace(/[\s.\-_]/g, '');

export const normalizeSessionCode = (val?: string): string =>
  (val || '').trim().replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

export const normalizeTermCode = (val?: string): string => {
  const clean = (val || '').trim().toLowerCase().replace(/[\s\-_]/g, '');
  if (clean.startsWith('first') || clean === '1st' || clean === '1stterm') return '1stterm';
  if (clean.startsWith('second') || clean === '2nd' || clean === '2ndterm') return '2ndterm';
  if (clean.startsWith('third') || clean === '3rd' || clean === '3rdterm') return '3rdterm';
  return clean;
};

export const normalizeSubjectKey = (name?: string): string =>
  (name || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

export const normalizeAdmissionCode = (adm?: string): string =>
  (adm || '').replace(/\s+/g, '').toUpperCase();

export const resolveFirstCa = (rec: Partial<StudentAssessmentRecord>): number => {
  if (typeof rec.firstCaScore === 'number' && rec.firstCaScore > 0) return rec.firstCaScore;
  if (typeof rec.testScore === 'number' && rec.testScore > 0) return rec.testScore;
  return rec.firstCaScore ?? rec.testScore ?? 0;
};

export const resolveSecondCa = (rec: Partial<StudentAssessmentRecord>): number => {
  if (typeof rec.secondCaScore === 'number' && rec.secondCaScore > 0) return rec.secondCaScore;
  if (typeof rec.projectScore === 'number' && rec.projectScore > 0) return rec.projectScore;
  return rec.secondCaScore ?? rec.projectScore ?? 0;
};

export const resolveMaxTotal = (caWeights?: CaWeightsConfig | null): number => {
  const weights = resolveCaWeights(caWeights);
  return (
    (weights.assignmentMax || 0) +
      (weights.firstCaMax || 0) +
      (weights.secondCaMax || 0) +
      (weights.examMax || 0) || 100
  );
};

export const resolveRecordTotalScore = (
  rec: Partial<StudentAssessmentRecord>,
  maxTotal = 100
): number => {
  const firstCa = resolveFirstCa(rec);
  const secondCa = resolveSecondCa(rec);
  const componentSum =
    (Number(rec.assignmentScore) || 0) +
    firstCa +
    secondCa +
    (Number(rec.examScore) || 0);

  if (rec.manualScoreEdit && typeof rec.totalScore === 'number') {
    return Math.min(maxTotal, Math.max(0, Number(rec.totalScore) || 0));
  }
  const raw = componentSum > 0 ? componentSum : Math.max(0, Number(rec.totalScore || 0));
  return Math.min(maxTotal, raw);
};

export const isScoredAssessmentRecord = (
  rec?: Partial<StudentAssessmentRecord> | null,
  maxTotal = 100
): boolean => {
  if (!rec) return false;
  const total = resolveRecordTotalScore(rec, maxTotal);
  const hasEntered = hasTeacherEnteredSubjectScores(rec) || Boolean(rec.manualGradeEdit);
  return hasEntered && (total > 0 || Boolean(rec.manualScoreEdit));
};

export const doesRecordBelongToRosterStudent = (
  rec: Partial<StudentAssessmentRecord>,
  studentId: string,
  admissionNumber: string | undefined,
  knownActiveStudentIds: Set<string>
): boolean => {
  const cleanTargetId = (studentId || '').trim();
  const recStudentId = (rec.studentId || '').trim();
  if (cleanTargetId && recStudentId === cleanTargetId) {
    return true;
  }

  const normTargetAdm = normalizeAdmissionCode(admissionNumber);
  const recAdm = normalizeAdmissionCode(rec.admissionNumber);
  if (
    !normTargetAdm ||
    PLACEHOLDER_ADMISSION_NUMBERS.has(normTargetAdm) ||
    !recAdm ||
    recAdm !== normTargetAdm
  ) {
    return false;
  }

  if (!recStudentId) {
    return true;
  }

  if (knownActiveStudentIds.has(recStudentId) && recStudentId !== cleanTargetId) {
    return false;
  }

  return true;
};

export function deduplicateScoredSubjectRecords(
  records: StudentAssessmentRecord[],
  options: {
    academicSession?: string;
    term?: string;
    subjects?: Subject[];
    maxTotal?: number;
  } = {}
): StudentAssessmentRecord[] {
  const targetSessNorm = normalizeSessionCode(options.academicSession);
  const targetTermNorm = normalizeTermCode(options.term);
  const maxTotal = options.maxTotal || 100;

  const subjNameById = new Map<string, string>();
  (options.subjects || []).forEach(s => {
    if (s?.id && s?.name) subjNameById.set(s.id, s.name);
  });

  const bySubjectMap = new Map<string, StudentAssessmentRecord>();

  records.forEach(r => {
    if (!r) return;
    const rTermNorm = normalizeTermCode(r.term);
    if (targetTermNorm && rTermNorm && rTermNorm !== targetTermNorm) return;
    if (!isScoredAssessmentRecord(r, maxTotal)) return;

    const rawName = (r.subjectName || '').trim();
    const resolvedName =
      rawName && rawName.toLowerCase() !== 'subject'
        ? rawName
        : (r.subjectId && subjNameById.get(r.subjectId)) || rawName || r.subjectId || 'SUBJECT';

    const key = normalizeSubjectKey(resolvedName || r.subjectId);
    if (!key) return;

    const normalizedRec =
      resolvedName !== r.subjectName ? { ...r, subjectName: resolvedName } : r;

    const existing = bySubjectMap.get(key);
    if (!existing) {
      bySubjectMap.set(key, normalizedRec);
      return;
    }

    const rMatchesSess =
      Boolean(targetSessNorm) &&
      normalizeSessionCode(normalizedRec.academicSession) === targetSessNorm;
    const exMatchesSess =
      Boolean(targetSessNorm) &&
      normalizeSessionCode(existing.academicSession) === targetSessNorm;

    if (rMatchesSess && !exMatchesSess) {
      bySubjectMap.set(key, normalizedRec);
      return;
    }
    if (!rMatchesSess && exMatchesSess) {
      return;
    }

    const tNew = new Date(normalizedRec.updatedAt || 0).getTime() || 0;
    const tOld = new Date(existing.updatedAt || 0).getTime() || 0;
    if (tNew >= tOld) {
      bySubjectMap.set(key, normalizedRec);
    }
  });

  return Array.from(bySubjectMap.values());
}

export interface ClassAverageSummaryResult {
  classAverage: number;
  classAverageLabel: string;
  scoredStudentCount: number;
  totalStudentsInClass: number;
  classAverageByClassKey: Record<string, string>;
  scoredCountByClassKey: Record<string, number>;
  recordsByStudentId: Record<string, StudentAssessmentRecord[]>;
}

export function computeClassAssessmentStats(input: {
  records: StudentAssessmentRecord[];
  students?: Student[];
  subjects?: Subject[];
  classGrade?: string;
  academicSession?: string;
  term?: string;
  caWeights?: CaWeightsConfig | null;
}): ClassAverageSummaryResult {
  const maxTotal = resolveMaxTotal(input.caWeights);
  const targetClassNorm = normalizeClassCode(input.classGrade);
  const targetSessNorm = normalizeSessionCode(input.academicSession);
  const targetTermNorm = normalizeTermCode(input.term);

  const filteredRecords = (input.records || []).filter(r => {
    if (!r) return false;
    if (targetClassNorm && normalizeClassCode(r.classGrade) !== targetClassNorm) return false;
    if (targetSessNorm && normalizeSessionCode(r.academicSession) !== targetSessNorm) return false;
    if (targetTermNorm && normalizeTermCode(r.term) !== targetTermNorm) return false;
    return isScoredAssessmentRecord(r, maxTotal);
  });

  const allStudents = input.students || [];
  const hasRoster = allStudents.length > 0;
  const knownRosterIds = new Set(
    allStudents.map(s => (s.id || '').trim()).filter(Boolean)
  );

  const targetStudents = hasRoster
    ? targetClassNorm
      ? allStudents.filter(s => normalizeClassCode(s.classGrade) === targetClassNorm)
      : allStudents
    : [];

  const recordsByStudentId: Record<string, StudentAssessmentRecord[]> = {};
  const classBuckets = new Map<string, number[]>();

  if (hasRoster) {
    const targetStudentIds = new Set(
      targetStudents.map(s => (s.id || '').trim()).filter(Boolean)
    );
    const idByNormAdm = new Map<string, string>();
    const ambiguousAdms = new Set<string>();

    targetStudents.forEach(s => {
      const adm = normalizeAdmissionCode(s.admissionNumber);
      if (!adm || PLACEHOLDER_ADMISSION_NUMBERS.has(adm)) return;
      if (idByNormAdm.has(adm)) {
        ambiguousAdms.add(adm);
      } else {
        idByNormAdm.set(adm, s.id);
      }
    });

    const rawByStudentId = new Map<string, StudentAssessmentRecord[]>();
    filteredRecords.forEach(r => {
      const rawId = (r.studentId || '').trim();
      let ownerId = rawId && targetStudentIds.has(rawId) ? rawId : '';
      if (!ownerId) {
        const adm = normalizeAdmissionCode(r.admissionNumber);
        const candId =
          adm && !PLACEHOLDER_ADMISSION_NUMBERS.has(adm) && !ambiguousAdms.has(adm)
            ? idByNormAdm.get(adm) || ''
            : '';
        if (candId && doesRecordBelongToRosterStudent(r, candId, adm, knownRosterIds)) {
          ownerId = candId;
        }
      }
      if (!ownerId) return;
      const arr = rawByStudentId.get(ownerId);
      if (arr) {
        arr.push(r);
      } else {
        rawByStudentId.set(ownerId, [r]);
      }
    });

    targetStudents.forEach(stu => {
      const deduped = deduplicateScoredSubjectRecords(rawByStudentId.get(stu.id) || [], {
        academicSession: input.academicSession,
        term: input.term,
        subjects: input.subjects,
        maxTotal
      });
      recordsByStudentId[stu.id] = deduped;
      if (deduped.length === 0) return;

      const sumTotals = deduped.reduce(
        (acc, r) => acc + resolveRecordTotalScore(r, maxTotal),
        0
      );
      const stuPct = Number(
        ((sumTotals / (deduped.length * maxTotal)) * 100).toFixed(1)
      );
      const clsKey = normalizeClassCode(stu.classGrade) || targetClassNorm || 'default';
      const bucket = classBuckets.get(clsKey) || [];
      bucket.push(stuPct);
      classBuckets.set(clsKey, bucket);
    });
  } else {
    // Fallback when only CA records are provided without an explicit student roster
    const rawByKey = new Map<string, { classKey: string; records: StudentAssessmentRecord[] }>();
    filteredRecords.forEach(r => {
      const stuKey = (r.studentId || normalizeAdmissionCode(r.admissionNumber)).trim();
      if (!stuKey) return;
      const clsKey = normalizeClassCode(r.classGrade) || targetClassNorm || 'default';
      const entry = rawByKey.get(stuKey);
      if (entry) {
        entry.records.push(r);
      } else {
        rawByKey.set(stuKey, { classKey: clsKey, records: [r] });
      }
    });

    rawByKey.forEach((entry, stuKey) => {
      const deduped = deduplicateScoredSubjectRecords(entry.records, {
        academicSession: input.academicSession,
        term: input.term,
        subjects: input.subjects,
        maxTotal
      });
      recordsByStudentId[stuKey] = deduped;
      if (deduped.length === 0) return;

      const sumTotals = deduped.reduce(
        (acc, r) => acc + resolveRecordTotalScore(r, maxTotal),
        0
      );
      const stuPct = Number(
        ((sumTotals / (deduped.length * maxTotal)) * 100).toFixed(1)
      );
      const bucket = classBuckets.get(entry.classKey) || [];
      bucket.push(stuPct);
      classBuckets.set(entry.classKey, bucket);
    });
  }

  const classAverageByClassKey: Record<string, string> = {};
  const scoredCountByClassKey: Record<string, number> = {};
  const allStudentAvgs: number[] = [];

  classBuckets.forEach((avgs, clsKey) => {
    if (avgs.length === 0) return;
    const mean = Number((avgs.reduce((a, b) => a + b, 0) / avgs.length).toFixed(1));
    classAverageByClassKey[clsKey] = `${mean.toFixed(1)}%`;
    scoredCountByClassKey[clsKey] = avgs.length;
    avgs.forEach(v => allStudentAvgs.push(v));
  });

  const targetAvgs = targetClassNorm
    ? classBuckets.get(targetClassNorm) || []
    : allStudentAvgs;

  const scoredStudentCount = targetAvgs.length;
  const classAverage =
    scoredStudentCount > 0
      ? Number((targetAvgs.reduce((a, b) => a + b, 0) / scoredStudentCount).toFixed(1))
      : 0;
  const classAverageLabel = scoredStudentCount > 0 ? `${classAverage.toFixed(1)}%` : '';

  return {
    classAverage,
    classAverageLabel,
    scoredStudentCount,
    totalStudentsInClass: hasRoster ? targetStudents.length : scoredStudentCount,
    classAverageByClassKey,
    scoredCountByClassKey,
    recordsByStudentId
  };
}
