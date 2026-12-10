import crypto from 'crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import { caRecords, portalEntities, termReports, users } from './schema.ts';
import {
  calculateGrade,
  formatOrdinalExamLabel,
  hasTeacherEnteredSubjectScores,
  type CbtExamEntry,
  type CbtTargetComponent,
  type StudentAssessmentRecord,
  type StudentTermReportData
} from '../types/cbt.ts';

const HASH_PREFIX = 'hwhs_v1:';

const normalizeClassCode = (val?: string) =>
  (val || '').trim().toLowerCase().replace(/[\s.\-_]/g, '');

const normalizeTermCode = (val?: string) => {
  const clean = (val || '').trim().toLowerCase().replace(/[\s\-_]/g, '');
  if (clean.startsWith('first') || clean === '1st') return '1stterm';
  if (clean.startsWith('second') || clean === '2nd') return '2ndterm';
  if (clean.startsWith('third') || clean === '3rd') return '3rdterm';
  return clean;
};

const normalizeSessionCode = (val?: string) =>
  (val || '').trim().replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

const getCaFirst = (r?: Partial<StudentAssessmentRecord>): number => {
  if (!r) return 0;
  return typeof r.firstCaScore === 'number' && Number.isFinite(r.firstCaScore)
    ? r.firstCaScore
    : (typeof r.testScore === 'number' && Number.isFinite(r.testScore) ? r.testScore : 0);
};

const getCaSecond = (r?: Partial<StudentAssessmentRecord>): number => {
  if (!r) return 0;
  return typeof r.secondCaScore === 'number' && Number.isFinite(r.secondCaScore)
    ? r.secondCaScore
    : (typeof r.projectScore === 'number' && Number.isFinite(r.projectScore) ? r.projectScore : 0);
};

export function verifySecretServer(plain: string, stored?: string | null): boolean {
  if (!stored || !stored.trim()) return false;
  const cleanPlain = plain.trim();
  const cleanStored = stored.trim();
  if (cleanStored.startsWith(HASH_PREFIX)) {
    const rest = cleanStored.slice(HASH_PREFIX.length);
    const sepIdx = rest.indexOf(':');
    if (sepIdx <= 0) return false;
    const saltHex = rest.slice(0, sepIdx);
    const expected = rest.slice(sepIdx + 1);
    const actual = crypto.createHash('sha256').update(`${saltHex}:${cleanPlain}`).digest('hex');
    return actual === expected;
  }
  return cleanStored === cleanPlain;
}

function mergeAssessmentPayload(
  existing: StudentAssessmentRecord | undefined,
  incoming: Partial<StudentAssessmentRecord> & { id: string }
): StudentAssessmentRecord {
  const nowIso = new Date().toISOString();
  if (!existing) {
    const firstCa = getCaFirst(incoming);
    const secondCa = getCaSecond(incoming);
    const asg = Number(incoming.assignmentScore || 0);
    const exam = Number(incoming.examScore || 0);
    const total = Math.min(
      100,
      typeof incoming.totalScore === 'number' && Number.isFinite(incoming.totalScore)
        ? incoming.totalScore
        : asg + firstCa + secondCa + exam
    );
    const gradeInfo = calculateGrade(total);
    return {
      ...(incoming as StudentAssessmentRecord),
      id: incoming.id,
      studentId: incoming.studentId || 'unknown_student',
      studentName: incoming.studentName || 'Student',
      admissionNumber: incoming.admissionNumber || '',
      classGrade: incoming.classGrade || 'General',
      subjectId: incoming.subjectId || 'sub_general',
      subjectName: incoming.subjectName || 'SUBJECT',
      academicSession: incoming.academicSession || '2025/2026',
      term: (incoming.term as '1st Term' | '2nd Term' | '3rd Term') || '1st Term',
      assignmentScore: asg,
      firstCaScore: firstCa,
      secondCaScore: secondCa,
      testScore: firstCa,
      projectScore: secondCa,
      examScore: exam,
      totalScore: total,
      grade: incoming.grade || gradeInfo.grade,
      remark: incoming.remark || gradeInfo.remark.toUpperCase(),
      teacherSignature: incoming.teacherSignature || 'Signed',
      teacherComment: incoming.teacherComment || '',
      updatedAt: incoming.updatedAt || nowIso
    };
  }

  const incomingAsRecord = { ...existing, ...incoming } as StudentAssessmentRecord;
  const existingHasScores = hasTeacherEnteredSubjectScores(existing);
  const incomingHasScores = hasTeacherEnteredSubjectScores(incoming as Partial<StudentAssessmentRecord>);
  if (existingHasScores && !incomingHasScores && !incoming.explicitlySaved) {
    return existing;
  }

  const clearedSet = new Set(incoming.clearedComponents || existing.clearedComponents || []);
  const protectManualFromAuto = Boolean(incoming.isAutoSynced && !incoming.manualScoreEdit);

  let assignmentScore =
    typeof incoming.assignmentScore === 'number' ? incoming.assignmentScore : existing.assignmentScore || 0;
  let firstCaScore =
    typeof incoming.firstCaScore === 'number' || typeof incoming.testScore === 'number'
      ? getCaFirst(incoming)
      : getCaFirst(existing);
  let secondCaScore =
    typeof incoming.secondCaScore === 'number' || typeof incoming.projectScore === 'number'
      ? getCaSecond(incoming)
      : getCaSecond(existing);
  let examScore = typeof incoming.examScore === 'number' ? incoming.examScore : existing.examScore || 0;

  if (protectManualFromAuto) {
    const incomingTargets = new Set<CbtTargetComponent>();
    (incoming.examEntries || []).forEach(e => incomingTargets.add(e.targetCaComponent || 'exam'));

    if (assignmentScore === 0 && (existing.assignmentScore || 0) > 0 && !clearedSet.has('assignment')) {
      assignmentScore = existing.assignmentScore;
    }
    const prevFirst = getCaFirst(existing);
    if (firstCaScore === 0 && prevFirst > 0 && !clearedSet.has('first_ca') && (!incomingTargets.has('first_ca') || Boolean(existing.manualScoreEdit))) {
      firstCaScore = prevFirst;
    }
    const prevSecond = getCaSecond(existing);
    if (secondCaScore === 0 && prevSecond > 0 && !clearedSet.has('second_ca') && (!incomingTargets.has('second_ca') || Boolean(existing.manualScoreEdit))) {
      secondCaScore = prevSecond;
    }
    if (examScore === 0 && (existing.examScore || 0) > 0 && !clearedSet.has('exam') && (!incomingTargets.has('exam') || Boolean(existing.manualScoreEdit))) {
      examScore = existing.examScore;
    }
  }

  const entryMap = new Map<string, CbtExamEntry>();
  (existing.examEntries || []).forEach(e => {
    if (e?.submissionId) entryMap.set(e.submissionId, e);
  });
  (incoming.examEntries || []).forEach(e => {
    if (e?.submissionId) entryMap.set(e.submissionId, e);
  });
  const mergedEntries =
    entryMap.size > 0
      ? Array.from(entryMap.values())
          .sort((a, b) => new Date(a.submittedAt || 0).getTime() - new Date(b.submittedAt || 0).getTime())
          .map((item, idx) => ({
            ...item,
            sittingNumber: idx + 1,
            sittingLabel: formatOrdinalExamLabel(idx + 1)
          }))
      : undefined;

  const totalScore = Math.min(100, assignmentScore + firstCaScore + secondCaScore + examScore);
  const gradeInfo = calculateGrade(totalScore);
  const preserveIncomingGrade = Boolean(incoming.manualGradeEdit && incoming.grade);
  const preserveExistingGrade = Boolean(
    existing.manualGradeEdit &&
      existing.grade &&
      !incoming.manualScoreEdit &&
      incoming.manualGradeEdit !== false
  );
  const resolvedGrade = preserveIncomingGrade
    ? (incoming.grade as string).trim().toUpperCase()
    : preserveExistingGrade
    ? existing.grade
    : gradeInfo.grade;
  const resolvedRemark = preserveIncomingGrade
    ? (incoming.remark || gradeInfo.remark).toUpperCase()
    : preserveExistingGrade
    ? (existing.remark || gradeInfo.remark).toUpperCase()
    : gradeInfo.remark.toUpperCase();

  return {
    ...incomingAsRecord,
    id: existing.id,
    assignmentScore,
    firstCaScore,
    secondCaScore,
    testScore: firstCaScore,
    projectScore: secondCaScore,
    examScore,
    totalScore,
    grade: resolvedGrade,
    remark: resolvedRemark,
    manualScoreEdit: Boolean(incoming.manualScoreEdit || existing.manualScoreEdit),
    manualGradeEdit: preserveIncomingGrade || preserveExistingGrade,
    clearedComponents: Array.from(clearedSet),
    explicitlySaved: Boolean(incoming.explicitlySaved || existing.explicitlySaved || totalScore > 0 || preserveIncomingGrade || preserveExistingGrade),
    teacherComment: incoming.teacherComment || existing.teacherComment || '',
    teacherSignature: incoming.teacherSignature || existing.teacherSignature || 'Signed',
    classAverage: typeof incoming.classAverage === 'number' ? incoming.classAverage : existing.classAverage,
    examEntries: mergedEntries,
    updatedAt: incoming.updatedAt || nowIso
  };
}

export async function getOrCreateUser(uid: string, email: string) {
  try {
    const result = await db
      .insert(users)
      .values({ uid, email })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email }
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function queryCaRecords(filters: {
  classGrade?: string;
  studentId?: string;
  admissionNumber?: string;
  subjectId?: string;
  academicSession?: string;
  term?: string;
}): Promise<StudentAssessmentRecord[]> {
  try {
    const rows = await db.select().from(caRecords).where(eq(caRecords.deleted, false));
    const normCls = normalizeClassCode(filters.classGrade);
    const normSess = normalizeSessionCode(filters.academicSession);
    const normTrm = normalizeTermCode(filters.term);
    const cleanStuId = (filters.studentId || '').trim();
    const normAdm = (filters.admissionNumber || '').replace(/\s+/g, '').toUpperCase();
    const cleanSubId = (filters.subjectId || '').trim();

    return rows
      .map(row => row.payload as unknown as StudentAssessmentRecord)
      .filter(rec => {
        if (!rec || !rec.id) return false;
        if (cleanStuId || normAdm) {
          const idOk = Boolean(cleanStuId && rec.studentId === cleanStuId);
          const admOk = Boolean(normAdm && (rec.admissionNumber || '').replace(/\s+/g, '').toUpperCase() === normAdm);
          if (!idOk && !admOk) return false;
        }
        if (normCls && normalizeClassCode(rec.classGrade) !== normCls) return false;
        if (normSess && normalizeSessionCode(rec.academicSession) !== normSess) return false;
        if (normTrm && normalizeTermCode(rec.term) !== normTrm) return false;
        if (cleanSubId && !cleanSubId.startsWith('sub_general') && rec.subjectId !== cleanSubId) {
          return false;
        }
        return true;
      });
  } catch (error) {
    console.error('Database queryCaRecords failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function upsertCaRecordsBatch(
  incomingList: Array<Partial<StudentAssessmentRecord> & { id: string }>
): Promise<StudentAssessmentRecord[]> {
  if (!incomingList || incomingList.length === 0) return [];
  try {
    const ids = Array.from(new Set(incomingList.map(r => r.id).filter(Boolean)));
    const existingRows =
      ids.length > 0
        ? await db.select().from(caRecords).where(inArray(caRecords.id, ids))
        : [];
    const existingMap = new Map<string, StudentAssessmentRecord>();
    existingRows.forEach(row => {
      if (!row.deleted && row.payload) {
        existingMap.set(row.id, row.payload as unknown as StudentAssessmentRecord);
      }
    });

    const saved: StudentAssessmentRecord[] = [];
    for (const incoming of incomingList) {
      if (!incoming || !incoming.id) continue;
      const merged = mergeAssessmentPayload(existingMap.get(incoming.id), incoming);
      existingMap.set(merged.id, merged);
      await db
        .insert(caRecords)
        .values({
          id: merged.id,
          studentId: merged.studentId,
          studentName: merged.studentName,
          admissionNumber: merged.admissionNumber || '',
          classGrade: merged.classGrade,
          subjectId: merged.subjectId,
          subjectName: merged.subjectName,
          academicSession: merged.academicSession,
          term: merged.term,
          assignmentScore: merged.assignmentScore || 0,
          firstCaScore: getCaFirst(merged),
          secondCaScore: getCaSecond(merged),
          examScore: merged.examScore || 0,
          totalScore: merged.totalScore || 0,
          grade: merged.grade || '',
          remark: merged.remark || '',
          classAverage: typeof merged.classAverage === 'number' ? merged.classAverage : null,
          teacherSignature: merged.teacherSignature || 'Signed',
          teacherComment: merged.teacherComment || '',
          cbtSubmissionId: merged.cbtSubmissionId || null,
          isAutoSynced: Boolean(merged.isAutoSynced),
          explicitlySaved: Boolean(merged.explicitlySaved),
          manualScoreEdit: Boolean(merged.manualScoreEdit),
          payload: merged as unknown as Record<string, unknown>,
          deleted: false,
          updatedAt: merged.updatedAt
        })
        .onConflictDoUpdate({
          target: caRecords.id,
          set: {
            studentId: merged.studentId,
            studentName: merged.studentName,
            admissionNumber: merged.admissionNumber || '',
            classGrade: merged.classGrade,
            subjectId: merged.subjectId,
            subjectName: merged.subjectName,
            academicSession: merged.academicSession,
            term: merged.term,
            assignmentScore: merged.assignmentScore || 0,
            firstCaScore: getCaFirst(merged),
            secondCaScore: getCaSecond(merged),
            examScore: merged.examScore || 0,
            totalScore: merged.totalScore || 0,
            grade: merged.grade || '',
            remark: merged.remark || '',
            classAverage: typeof merged.classAverage === 'number' ? merged.classAverage : null,
            teacherSignature: merged.teacherSignature || 'Signed',
            teacherComment: merged.teacherComment || '',
            cbtSubmissionId: merged.cbtSubmissionId || null,
            isAutoSynced: Boolean(merged.isAutoSynced),
            explicitlySaved: Boolean(merged.explicitlySaved),
            manualScoreEdit: Boolean(merged.manualScoreEdit),
            payload: merged as unknown as Record<string, unknown>,
            deleted: false,
            updatedAt: merged.updatedAt
          }
        });
      saved.push(merged);
    }
    return saved;
  } catch (error) {
    console.error('Database upsertCaRecordsBatch failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function markCaRecordDeleted(recordId: string): Promise<void> {
  try {
    await db
      .update(caRecords)
      .set({ deleted: true, updatedAt: new Date().toISOString() })
      .where(eq(caRecords.id, recordId));
  } catch (error) {
    console.error('Database markCaRecordDeleted failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function queryTermReports(filters: {
  classGrade?: string;
  studentId?: string;
  admissionNumber?: string;
  academicSession?: string;
  term?: string;
}): Promise<StudentTermReportData[]> {
  try {
    const rows = await db.select().from(termReports);
    const normCls = normalizeClassCode(filters.classGrade);
    const normSess = normalizeSessionCode(filters.academicSession);
    const normTrm = normalizeTermCode(filters.term);
    const cleanStuId = (filters.studentId || '').trim();
    const normAdm = (filters.admissionNumber || '').replace(/\s+/g, '').toUpperCase();

    return rows
      .map(r => r.payload as unknown as StudentTermReportData)
      .filter(rep => {
        if (!rep || !rep.id) return false;
        if (cleanStuId || normAdm) {
          const idOk = Boolean(cleanStuId && rep.studentId === cleanStuId);
          const admOk = Boolean(normAdm && (rep.admissionNumber || '').replace(/\s+/g, '').toUpperCase() === normAdm);
          if (!idOk && !admOk) return false;
        }
        if (normCls && normalizeClassCode(rep.classGrade) !== normCls) return false;
        if (normSess && normalizeSessionCode(rep.academicSession) !== normSess) return false;
        if (normTrm && normalizeTermCode(rep.term) !== normTrm) return false;
        return true;
      });
  } catch (error) {
    console.error('Database queryTermReports failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function upsertTermReportsBatch(reports: StudentTermReportData[]): Promise<void> {
  if (!reports || reports.length === 0) return;
  try {
    const nowIso = new Date().toISOString();
    for (const rep of reports) {
      if (!rep || !rep.id) continue;
      const cleanUpdatedAt = rep.updatedAt || nowIso;
      await db
        .insert(termReports)
        .values({
          id: rep.id,
          studentId: rep.studentId,
          admissionNumber: rep.admissionNumber || '',
          classGrade: rep.classGrade || '',
          academicSession: rep.academicSession || '',
          term: rep.term || '',
          payload: rep as unknown as Record<string, unknown>,
          updatedAt: cleanUpdatedAt
        })
        .onConflictDoUpdate({
          target: termReports.id,
          set: {
            studentId: rep.studentId,
            admissionNumber: rep.admissionNumber || '',
            classGrade: rep.classGrade || '',
            academicSession: rep.academicSession || '',
            term: rep.term || '',
            payload: rep as unknown as Record<string, unknown>,
            updatedAt: cleanUpdatedAt
          }
        });
    }
  } catch (error) {
    console.error('Database upsertTermReportsBatch failed:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function queryPortalEntities<T extends { id?: string }>(
  collectionName: string
): Promise<T[]> {
  try {
    const rows = await db
      .select()
      .from(portalEntities)
      .where(and(eq(portalEntities.collection, collectionName), eq(portalEntities.deleted, false)));
    return rows.map(r => r.payload as unknown as T);
  } catch (error) {
    console.error(`Database queryPortalEntities(${collectionName}) failed:`, error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function upsertPortalEntities(
  collectionName: string,
  items: Array<{ id: string; updatedAt?: string } & Record<string, unknown>>
): Promise<void> {
  if (!items || items.length === 0) return;
  try {
    const nowIso = new Date().toISOString();
    for (const item of items) {
      if (!item || !item.id) continue;
      const updatedAt = typeof item.updatedAt === 'string' && item.updatedAt ? item.updatedAt : nowIso;
      await db
        .insert(portalEntities)
        .values({
          collection: collectionName,
          entityId: item.id,
          payload: item,
          deleted: false,
          updatedAt
        })
        .onConflictDoUpdate({
          target: [portalEntities.collection, portalEntities.entityId],
          set: {
            payload: item,
            deleted: false,
            updatedAt
          }
        });
    }
  } catch (error) {
    console.error(`Database upsertPortalEntities(${collectionName}) failed:`, error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function markPortalEntityDeleted(
  collectionName: string,
  entityId: string
): Promise<void> {
  try {
    await db
      .update(portalEntities)
      .set({ deleted: true, updatedAt: new Date().toISOString() })
      .where(and(eq(portalEntities.collection, collectionName), eq(portalEntities.entityId, entityId)));
  } catch (error) {
    console.error(`Database markPortalEntityDeleted(${collectionName}, ${entityId}) failed:`, error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}
