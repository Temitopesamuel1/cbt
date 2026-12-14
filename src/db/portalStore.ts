import crypto from 'crypto';
import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { db, isSqlConfigured } from './index.ts';
import {
  caRecords,
  examAttempts,
  examQuestions,
  portalEntities,
  termReports,
  users
} from './schema.ts';
import {
  calculateGrade,
  formatOrdinalExamLabel,
  hasTeacherEnteredSubjectScores,
  type CbtExamEntry,
  type CbtTargetComponent,
  type ExamAttempt,
  type Question,
  type StudentAssessmentRecord,
  type StudentTermReportData
} from '../types/cbt.ts';

const HASH_PREFIX = 'hwhs_v1:';
const UPSERT_CHUNK_SIZE = 200;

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

export function hashSecretServer(plain: string): string {
  const clean = (plain || '').trim();
  if (!clean) return '';
  if (clean.startsWith(HASH_PREFIX)) return clean;
  const saltHex = crypto.randomBytes(12).toString('hex');
  const digest = crypto.createHash('sha256').update(`${saltHex}:${clean}`).digest('hex');
  return `${HASH_PREFIX}${saltHex}:${digest}`;
}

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

// In-memory fallback store used ONLY when Cloud SQL is not configured in the environment
const memUsers = new Map<string, { id: number; uid: string; email: string; createdAt: Date }>();
const memCaRecords = new Map<string, { record: StudentAssessmentRecord; deleted: boolean }>();
const memTermReports = new Map<string, StudentTermReportData>();
const memPortalEntities = new Map<string, Map<string, { payload: Record<string, unknown>; deleted: boolean }>>();
const memQuestions = new Map<string, Map<string, { payload: Question; deleted: boolean }>>();
const memAttempts = new Map<string, ExamAttempt>();

function filterCaRecordsList(
  records: StudentAssessmentRecord[],
  filters: {
    classGrade?: string;
    studentId?: string;
    admissionNumber?: string;
    subjectId?: string;
    academicSession?: string;
    term?: string;
  }
): StudentAssessmentRecord[] {
  const normCls = normalizeClassCode(filters.classGrade);
  const normSess = normalizeSessionCode(filters.academicSession);
  const normTrm = normalizeTermCode(filters.term);
  const cleanStuId = (filters.studentId || '').trim();
  const normAdm = (filters.admissionNumber || '').replace(/\s+/g, '').toUpperCase();
  const cleanSubId = (filters.subjectId || '').trim();

  return records.filter(rec => {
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
}

function filterTermReportsList(
  reports: StudentTermReportData[],
  filters: {
    classGrade?: string;
    studentId?: string;
    admissionNumber?: string;
    academicSession?: string;
    term?: string;
  }
): StudentTermReportData[] {
  const normCls = normalizeClassCode(filters.classGrade);
  const normSess = normalizeSessionCode(filters.academicSession);
  const normTrm = normalizeTermCode(filters.term);
  const cleanStuId = (filters.studentId || '').trim();
  const normAdm = (filters.admissionNumber || '').replace(/\s+/g, '').toUpperCase();

  return reports.filter(rep => {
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
}

export async function getOrCreateUser(uid: string, email: string) {
  if (!isSqlConfigured) {
    const existing = memUsers.get(uid);
    const entry = { id: existing?.id ?? memUsers.size + 1, uid, email, createdAt: existing?.createdAt ?? new Date() };
    memUsers.set(uid, entry);
    return entry;
  }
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
    console.error('Durable database user upsert failed:', error);
    throw new Error('Durable database is unavailable; user record was not confirmed saved.');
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
  if (!isSqlConfigured) {
    const active = Array.from(memCaRecords.values())
      .filter(entry => !entry.deleted)
      .map(entry => entry.record);
    return filterCaRecordsList(active, filters);
  }
  try {
    const cleanStuId = (filters.studentId || '').trim();
    const cleanAdm = (filters.admissionNumber || '').trim();

    let whereClause = eq(caRecords.deleted, false);
    if (cleanStuId && cleanAdm) {
      whereClause = and(
        eq(caRecords.deleted, false),
        or(eq(caRecords.studentId, cleanStuId), ilike(caRecords.admissionNumber, cleanAdm))
      )!;
    } else if (cleanStuId) {
      whereClause = and(eq(caRecords.deleted, false), eq(caRecords.studentId, cleanStuId))!;
    } else if (cleanAdm) {
      whereClause = and(eq(caRecords.deleted, false), ilike(caRecords.admissionNumber, cleanAdm))!;
    }

    const rows = await db
      .select({ payload: caRecords.payload })
      .from(caRecords)
      .where(whereClause);
    return filterCaRecordsList(
      rows.map(row => row.payload as unknown as StudentAssessmentRecord),
      filters
    );
  } catch (error) {
    console.error('Durable CA records query failed:', error);
    throw new Error('Durable database is unavailable; assessment records could not be loaded.');
  }
}

export async function upsertCaRecordsBatch(
  incomingList: Array<Partial<StudentAssessmentRecord> & { id: string }>
): Promise<StudentAssessmentRecord[]> {
  if (!incomingList || incomingList.length === 0) return [];

  const dedupedIncomingMap = new Map<string, Partial<StudentAssessmentRecord> & { id: string }>();
  for (const item of incomingList) {
    if (!item || !item.id) continue;
    const prev = dedupedIncomingMap.get(item.id);
    dedupedIncomingMap.set(item.id, prev ? { ...prev, ...item } : item);
  }
  const uniqueIncoming = Array.from(dedupedIncomingMap.values());
  if (uniqueIncoming.length === 0) return [];

  if (!isSqlConfigured) {
    const saved: StudentAssessmentRecord[] = [];
    for (const incoming of uniqueIncoming) {
      const existingEntry = memCaRecords.get(incoming.id);
      const existing = existingEntry && !existingEntry.deleted ? existingEntry.record : undefined;
      const merged = mergeAssessmentPayload(existing, incoming);
      memCaRecords.set(merged.id, { record: merged, deleted: false });
      saved.push(merged);
    }
    return saved;
  }

  try {
    const ids = uniqueIncoming.map(r => r.id);
    const mergedRows = await db.transaction(async tx => {
      // Serialize writes by record ID, including first-time inserts where SELECT FOR UPDATE
      // cannot lock a row that does not exist yet. All CA writes and deletes use this lock.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(record_id, 0))
        FROM unnest(${ids}::text[]) AS lock_ids(record_id)
        ORDER BY record_id`);

      const existingMap = new Map<string, StudentAssessmentRecord>();
      for (let i = 0; i < ids.length; i += 500) {
        const idChunk = ids.slice(i, i + 500);
        const existingRows = await tx
          .select({ id: caRecords.id, deleted: caRecords.deleted, payload: caRecords.payload })
          .from(caRecords)
          .where(inArray(caRecords.id, idChunk));
        existingRows.forEach(row => {
          if (!row.deleted && row.payload) {
            existingMap.set(row.id, row.payload as unknown as StudentAssessmentRecord);
          }
        });
      }

      const merged: StudentAssessmentRecord[] = uniqueIncoming.map(incoming => {
        const row = mergeAssessmentPayload(existingMap.get(incoming.id), incoming);
        existingMap.set(row.id, row);
        return row;
      });

      for (let i = 0; i < merged.length; i += UPSERT_CHUNK_SIZE) {
        const chunk = merged.slice(i, i + UPSERT_CHUNK_SIZE);
        const values = chunk.map(record => ({
          id: record.id,
          studentId: record.studentId,
          studentName: record.studentName,
          admissionNumber: record.admissionNumber || '',
          classGrade: record.classGrade,
          subjectId: record.subjectId,
          subjectName: record.subjectName,
          academicSession: record.academicSession,
          term: record.term,
          assignmentScore: record.assignmentScore || 0,
          firstCaScore: getCaFirst(record),
          secondCaScore: getCaSecond(record),
          examScore: record.examScore || 0,
          totalScore: record.totalScore || 0,
          grade: record.grade || '',
          remark: record.remark || '',
          classAverage: typeof record.classAverage === 'number' ? record.classAverage : null,
          teacherSignature: record.teacherSignature || 'Signed',
          teacherComment: record.teacherComment || '',
          cbtSubmissionId: record.cbtSubmissionId || null,
          isAutoSynced: Boolean(record.isAutoSynced),
          explicitlySaved: Boolean(record.explicitlySaved),
          manualScoreEdit: Boolean(record.manualScoreEdit),
          payload: record as unknown as Record<string, unknown>,
          deleted: false,
          updatedAt: record.updatedAt
        }));

        await tx
          .insert(caRecords)
          .values(values)
          .onConflictDoUpdate({
            target: caRecords.id,
            set: {
              studentId: sql`excluded.student_id`,
              studentName: sql`excluded.student_name`,
              admissionNumber: sql`excluded.admission_number`,
              classGrade: sql`excluded.class_grade`,
              subjectId: sql`excluded.subject_id`,
              subjectName: sql`excluded.subject_name`,
              academicSession: sql`excluded.academic_session`,
              term: sql`excluded.term`,
              assignmentScore: sql`excluded.assignment_score`,
              firstCaScore: sql`excluded.first_ca_score`,
              secondCaScore: sql`excluded.second_ca_score`,
              examScore: sql`excluded.exam_score`,
              totalScore: sql`excluded.total_score`,
              grade: sql`excluded.grade`,
              remark: sql`excluded.remark`,
              classAverage: sql`excluded.class_average`,
              teacherSignature: sql`excluded.teacher_signature`,
              teacherComment: sql`excluded.teacher_comment`,
              cbtSubmissionId: sql`excluded.cbt_submission_id`,
              isAutoSynced: sql`excluded.is_auto_synced`,
              explicitlySaved: sql`excluded.explicitly_saved`,
              manualScoreEdit: sql`excluded.manual_score_edit`,
              payload: sql`excluded.payload`,
              deleted: sql`excluded.deleted`,
              updatedAt: sql`excluded.updated_at`
            }
          });
      }
      return merged;
    });

    return mergedRows;
  } catch (error) {
    console.error('Durable CA records batch save failed:', error);
    throw new Error('Durable database is unavailable; assessment records were not confirmed saved.');
  }
}

export async function markCaRecordDeleted(recordId: string): Promise<void> {
  const existing = memCaRecords.get(recordId);
  if (existing) {
    memCaRecords.set(recordId, { ...existing, deleted: true });
  }
  if (!isSqlConfigured) return;
  try {
    await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${recordId}, 0))`);
      await tx
        .update(caRecords)
        .set({ deleted: true, updatedAt: new Date().toISOString() })
        .where(eq(caRecords.id, recordId));
    });
  } catch (error) {
    console.error('Durable CA record deletion failed:', error);
    throw new Error('Durable database is unavailable; assessment record deletion was not confirmed.');
  }
}

export async function queryTermReports(filters: {
  classGrade?: string;
  studentId?: string;
  admissionNumber?: string;
  academicSession?: string;
  term?: string;
}): Promise<StudentTermReportData[]> {
  if (!isSqlConfigured) {
    return filterTermReportsList(Array.from(memTermReports.values()), filters);
  }
  try {
    const cleanStuId = (filters.studentId || '').trim();
    const cleanAdm = (filters.admissionNumber || '').trim();

    const rows = cleanStuId && cleanAdm
      ? await db
          .select({ payload: termReports.payload })
          .from(termReports)
          .where(or(eq(termReports.studentId, cleanStuId), ilike(termReports.admissionNumber, cleanAdm)))
      : cleanStuId
      ? await db
          .select({ payload: termReports.payload })
          .from(termReports)
          .where(eq(termReports.studentId, cleanStuId))
      : cleanAdm
      ? await db
          .select({ payload: termReports.payload })
          .from(termReports)
          .where(ilike(termReports.admissionNumber, cleanAdm))
      : await db.select({ payload: termReports.payload }).from(termReports);

    return filterTermReportsList(
      rows.map(r => r.payload as unknown as StudentTermReportData),
      filters
    );
  } catch (error) {
    console.error('Durable term reports query failed:', error);
    throw new Error('Durable database is unavailable; term reports could not be loaded.');
  }
}

export async function upsertTermReportsBatch(reports: StudentTermReportData[]): Promise<void> {
  if (!reports || reports.length === 0) return;
  const nowIso = new Date().toISOString();
  const dedupedMap = new Map<string, StudentTermReportData>();
  for (const rep of reports) {
    if (rep && rep.id) {
      dedupedMap.set(rep.id, { ...rep, updatedAt: rep.updatedAt || nowIso });
    }
  }
  const uniqueReports = Array.from(dedupedMap.values());
  if (uniqueReports.length === 0) return;

  for (const rep of uniqueReports) {
    memTermReports.set(rep.id, rep);
  }
  if (!isSqlConfigured) return;

  try {
    for (let i = 0; i < uniqueReports.length; i += UPSERT_CHUNK_SIZE) {
      const chunk = uniqueReports.slice(i, i + UPSERT_CHUNK_SIZE);
      const values = chunk.map(rep => ({
        id: rep.id,
        studentId: rep.studentId,
        admissionNumber: rep.admissionNumber || '',
        classGrade: rep.classGrade || '',
        academicSession: rep.academicSession || '',
        term: rep.term || '',
        payload: rep as unknown as Record<string, unknown>,
        updatedAt: rep.updatedAt || nowIso
      }));
      await db
        .insert(termReports)
        .values(values)
        .onConflictDoUpdate({
          target: termReports.id,
          set: {
            studentId: sql`excluded.student_id`,
            admissionNumber: sql`excluded.admission_number`,
            classGrade: sql`excluded.class_grade`,
            academicSession: sql`excluded.academic_session`,
            term: sql`excluded.term`,
            payload: sql`excluded.payload`,
            updatedAt: sql`excluded.updated_at`
          }
        });
    }
  } catch (error) {
    console.error('Durable term reports batch save failed:', error);
    throw new Error('Durable database is unavailable; term reports were not confirmed saved.');
  }
}

function normalizeEntityPayload(
  collectionName: string,
  payload: Record<string, unknown>,
  existing?: Record<string, unknown>
): Record<string, unknown> {
  const merged: Record<string, unknown> = existing ? { ...existing, ...payload } : { ...payload };
  if (collectionName === 'admins') {
    const incomingPass = typeof payload.passcode === 'string' ? payload.passcode.trim() : '';
    if (!incomingPass && typeof existing?.passcode === 'string' && existing.passcode.trim()) {
      merged.passcode = existing.passcode;
    }
  } else if (collectionName === 'staff') {
    const incomingPass = typeof payload.password === 'string' ? payload.password.trim() : '';
    const explicitClear = payload._clearPassword === true;
    delete merged._clearPassword;
    if (!incomingPass && !explicitClear && typeof existing?.password === 'string' && existing.password.trim()) {
      merged.password = existing.password;
    }
    merged.assignedSubjectIds = Array.isArray(merged.assignedSubjectIds) ? merged.assignedSubjectIds : [];
    merged.assignedSubjectNames = Array.isArray(merged.assignedSubjectNames) ? merged.assignedSubjectNames : [];
    merged.assignedClasses = Array.isArray(merged.assignedClasses) ? merged.assignedClasses : [];
  } else if (collectionName === 'students') {
    const incomingPass = typeof payload.password === 'string' ? payload.password.trim() : '';
    const explicitClear = payload._clearPassword === true;
    delete merged._clearPassword;
    if (!incomingPass && !explicitClear && typeof existing?.password === 'string' && existing.password.trim()) {
      merged.password = existing.password;
    }
    const incomingPin = typeof payload.parentPin === 'string' ? payload.parentPin.trim() : '';
    if (!incomingPin && typeof existing?.parentPin === 'string' && existing.parentPin.trim()) {
      merged.parentPin = existing.parentPin;
    }
  }
  return merged;
}

export async function countAllPortalEntities(collectionName: string): Promise<number> {
  if (!isSqlConfigured) {
    return memPortalEntities.get(collectionName)?.size ?? 0;
  }
  try {
    const rows = await db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(portalEntities)
      .where(eq(portalEntities.collection, collectionName));
    return rows[0]?.cnt ?? 0;
  } catch (error) {
    console.error(`Durable portal entity count failed (${collectionName}):`, error);
    throw new Error('Durable database is unavailable; school records could not be verified.');
  }
}

export async function queryPortalEntities<T extends { id?: string }>(
  collectionName: string
): Promise<T[]> {
  const readMemory = (): T[] => {
    const bucket = memPortalEntities.get(collectionName);
    if (!bucket) return [];
    return Array.from(bucket.values())
      .filter(entry => !entry.deleted)
      .map(entry => normalizeEntityPayload(collectionName, entry.payload) as unknown as T);
  };
  if (!isSqlConfigured) return readMemory();
  try {
    const rows = await db
      .select({ payload: portalEntities.payload })
      .from(portalEntities)
      .where(and(eq(portalEntities.collection, collectionName), eq(portalEntities.deleted, false)));
    return rows.map(r => normalizeEntityPayload(collectionName, r.payload as Record<string, unknown>) as unknown as T);
  } catch (error) {
    console.error(`Durable portal entity query failed (${collectionName}):`, error);
    throw new Error('Durable database is unavailable; school records could not be loaded.');
  }
}

export async function queryPortalEntityById<T extends { id?: string }>(
  collectionName: string,
  entityId: string
): Promise<T | null> {
  if (!isSqlConfigured) {
    const entry = memPortalEntities.get(collectionName)?.get(entityId);
    if (!entry || entry.deleted) return null;
    return normalizeEntityPayload(collectionName, entry.payload) as unknown as T;
  }
  try {
    const rows = await db
      .select({ payload: portalEntities.payload })
      .from(portalEntities)
      .where(
        and(
          eq(portalEntities.collection, collectionName),
          eq(portalEntities.entityId, entityId),
          eq(portalEntities.deleted, false)
        )
      )
      .limit(1);
    if (!rows[0]) return null;
    return normalizeEntityPayload(collectionName, rows[0].payload as Record<string, unknown>) as unknown as T;
  } catch (error) {
    console.error(`Durable portal entity lookup failed (${collectionName}/${entityId}):`, error);
    throw new Error('Durable database is unavailable; school record could not be loaded.');
  }
}

export async function upsertPortalEntities(
  collectionName: string,
  items: Array<{ id: string; updatedAt?: string } & Record<string, unknown>>
): Promise<void> {
  if (!items || items.length === 0) return;
  const nowIso = new Date().toISOString();

  const dedupedMap = new Map<string, { id: string; updatedAt?: string } & Record<string, unknown>>();
  for (const item of items) {
    if (!item || !item.id) continue;
    const prev = dedupedMap.get(item.id);
    dedupedMap.set(item.id, prev ? { ...prev, ...item } : item);
  }
  const uniqueItems = Array.from(dedupedMap.values());
  if (uniqueItems.length === 0) return;

  let bucket = memPortalEntities.get(collectionName);
  if (!bucket) {
    bucket = new Map();
    memPortalEntities.set(collectionName, bucket);
  }

  const needsSecretPreservation =
    collectionName === 'admins' || collectionName === 'staff' || collectionName === 'students';

  if (!isSqlConfigured) {
    for (const item of uniqueItems) {
      const existing = needsSecretPreservation ? bucket.get(item.id)?.payload : undefined;
      const merged = normalizeEntityPayload(collectionName, item, existing);
      bucket.set(item.id, { payload: merged, deleted: false });
    }
    return;
  }

  try {
    const existingMap = new Map<string, Record<string, unknown>>();
    if (needsSecretPreservation) {
      const ids = uniqueItems.map(i => i.id);
      for (let i = 0; i < ids.length; i += 500) {
        const idChunk = ids.slice(i, i + 500);
        const existingRows = await db
          .select({ entityId: portalEntities.entityId, payload: portalEntities.payload })
          .from(portalEntities)
          .where(and(eq(portalEntities.collection, collectionName), inArray(portalEntities.entityId, idChunk)));
        existingRows.forEach(row => {
          if (row.entityId && row.payload) {
            existingMap.set(row.entityId, row.payload as Record<string, unknown>);
          }
        });
      }
    }

    const prepared = uniqueItems.map(item => {
      const existing = existingMap.get(item.id) || (needsSecretPreservation ? bucket!.get(item.id)?.payload : undefined);
      const finalPayload = needsSecretPreservation
        ? normalizeEntityPayload(collectionName, item, existing)
        : normalizeEntityPayload(collectionName, item);
      if (existing) existingMap.set(item.id, finalPayload);
      bucket!.set(item.id, { payload: finalPayload, deleted: false });

      const updatedAt =
        typeof finalPayload.updatedAt === 'string' && finalPayload.updatedAt
          ? finalPayload.updatedAt
          : nowIso;

      return {
        collection: collectionName,
        entityId: item.id,
        payload: finalPayload,
        deleted: false,
        updatedAt
      };
    });

    for (let i = 0; i < prepared.length; i += UPSERT_CHUNK_SIZE) {
      const chunk = prepared.slice(i, i + UPSERT_CHUNK_SIZE);
      await db
        .insert(portalEntities)
        .values(chunk)
        .onConflictDoUpdate({
          target: [portalEntities.collection, portalEntities.entityId],
          set: {
            payload: sql`excluded.payload`,
            deleted: sql`excluded.deleted`,
            updatedAt: sql`excluded.updated_at`
          }
        });
    }
  } catch (error) {
    console.error(`Durable portal entity batch save failed (${collectionName}):`, error);
    throw new Error('Durable database is unavailable; school records were not confirmed saved.');
  }
}

export async function markPortalEntityDeleted(
  collectionName: string,
  entityId: string
): Promise<void> {
  const bucket = memPortalEntities.get(collectionName);
  const existing = bucket?.get(entityId);
  if (bucket && existing) {
    bucket.set(entityId, { ...existing, deleted: true });
  }
  if (!isSqlConfigured) return;
  try {
    await db
      .update(portalEntities)
      .set({ deleted: true, updatedAt: new Date().toISOString() })
      .where(and(eq(portalEntities.collection, collectionName), eq(portalEntities.entityId, entityId)));
  } catch (error) {
    console.error(`Durable portal entity deletion failed (${collectionName}, ${entityId}):`, error);
    throw new Error('Durable database is unavailable; school record deletion was not confirmed.');
  }
}

// =========================================================================
// Exam Questions Store (Cloud SQL)
// =========================================================================
export async function queryExamQuestions(examId: string): Promise<Question[]> {
  if (!isSqlConfigured) {
    const bucket = memQuestions.get(examId);
    if (!bucket) return [];
    return Array.from(bucket.values())
      .filter(e => !e.deleted)
      .map(e => e.payload)
      .sort((a, b) => (Number(a.questionNumber) || 0) - (Number(b.questionNumber) || 0));
  }
  try {
    const rows = await db
      .select({ payload: examQuestions.payload })
      .from(examQuestions)
      .where(and(eq(examQuestions.examId, examId), eq(examQuestions.deleted, false)))
      .orderBy(asc(examQuestions.questionNumber), asc(examQuestions.id));
    return rows.map(r => r.payload as unknown as Question);
  } catch (error) {
    console.error(`Durable exam questions query failed (${examId}):`, error);
    throw new Error('Durable database is unavailable; examination questions could not be loaded.');
  }
}

export async function upsertExamQuestionsBatch(
  examId: string,
  questionsList: Question[],
  replaceExisting = false
): Promise<Question[]> {
  const nowIso = new Date().toISOString();
  const dedupedMap = new Map<string, Question>();
  for (const q of questionsList) {
    if (q && q.id) {
      dedupedMap.set(q.id, { ...q, examId });
    }
  }
  const uniqueQuestions = Array.from(dedupedMap.values()).sort(
    (a, b) => (Number(a.questionNumber) || 0) - (Number(b.questionNumber) || 0)
  );

  let bucket = memQuestions.get(examId);
  if (!bucket) {
    bucket = new Map();
    memQuestions.set(examId, bucket);
  }
  if (replaceExisting) {
    const keep = new Set(uniqueQuestions.map(q => q.id));
    bucket.forEach((entry, id) => {
      if (!keep.has(id)) bucket!.set(id, { ...entry, deleted: true });
    });
  }
  uniqueQuestions.forEach(q => {
    bucket!.set(q.id, { payload: q, deleted: false });
  });

  if (!isSqlConfigured) return uniqueQuestions;

  try {
    if (replaceExisting) {
      await db
        .update(examQuestions)
        .set({ deleted: true, updatedAt: nowIso })
        .where(eq(examQuestions.examId, examId));
    }

    for (let i = 0; i < uniqueQuestions.length; i += UPSERT_CHUNK_SIZE) {
      const chunk = uniqueQuestions.slice(i, i + UPSERT_CHUNK_SIZE);
      const values = chunk.map((q, idx) => ({
        id: q.id,
        examId,
        questionNumber: Number(q.questionNumber) || i + idx + 1,
        payload: q as unknown as Record<string, unknown>,
        deleted: false,
        updatedAt: nowIso
      }));
      await db
        .insert(examQuestions)
        .values(values)
        .onConflictDoUpdate({
          target: examQuestions.id,
          set: {
            examId: sql`excluded.exam_id`,
            questionNumber: sql`excluded.question_number`,
            payload: sql`excluded.payload`,
            deleted: sql`excluded.deleted`,
            updatedAt: sql`excluded.updated_at`
          }
        });
    }

    return await queryExamQuestions(examId);
  } catch (error) {
    console.error(`Durable exam questions save failed (${examId}):`, error);
    throw new Error('Durable database is unavailable; examination questions were not confirmed saved.');
  }
}

export async function markExamQuestionDeleted(examId: string, questionId: string): Promise<void> {
  const bucket = memQuestions.get(examId);
  const existing = bucket?.get(questionId);
  if (bucket && existing) {
    bucket.set(questionId, { ...existing, deleted: true });
  }
  if (!isSqlConfigured) return;
  try {
    await db
      .update(examQuestions)
      .set({ deleted: true, updatedAt: new Date().toISOString() })
      .where(and(eq(examQuestions.examId, examId), eq(examQuestions.id, questionId)));
  } catch (error) {
    console.error(`Durable question deletion failed (${examId}/${questionId}):`, error);
    throw new Error('Durable database is unavailable; question deletion was not confirmed.');
  }
}

export async function markAllExamQuestionsDeleted(examId: string): Promise<void> {
  const bucket = memQuestions.get(examId);
  if (bucket) {
    bucket.forEach((entry, id) => bucket.set(id, { ...entry, deleted: true }));
  }
  if (!isSqlConfigured) return;
  try {
    await db
      .update(examQuestions)
      .set({ deleted: true, updatedAt: new Date().toISOString() })
      .where(eq(examQuestions.examId, examId));
  } catch (error) {
    console.error(`Durable exam questions cleanup failed (${examId}):`, error);
  }
}

// =========================================================================
// Live Exam Attempts Store (Cloud SQL)
// =========================================================================
export async function queryExamAttempts(filters: {
  studentId?: string;
  examId?: string;
  attemptId?: string;
}): Promise<ExamAttempt[]> {
  if (!isSqlConfigured) {
    return Array.from(memAttempts.values())
      .filter(a => {
        if (filters.attemptId && a.id !== filters.attemptId) return false;
        if (filters.studentId && a.studentId !== filters.studentId) return false;
        if (filters.examId && a.examId !== filters.examId) return false;
        return true;
      })
      .sort((a, b) => new Date(b.lastHeartbeatAt || 0).getTime() - new Date(a.lastHeartbeatAt || 0).getTime());
  }
  try {
    const conditions = [];
    if (filters.attemptId) conditions.push(eq(examAttempts.id, filters.attemptId));
    if (filters.studentId) conditions.push(eq(examAttempts.studentId, filters.studentId));
    if (filters.examId) conditions.push(eq(examAttempts.examId, filters.examId));

    const rows = conditions.length > 0
      ? await db
          .select({ payload: examAttempts.payload })
          .from(examAttempts)
          .where(and(...conditions))
          .orderBy(desc(examAttempts.lastHeartbeatAt))
      : await db
          .select({ payload: examAttempts.payload })
          .from(examAttempts)
          .orderBy(desc(examAttempts.lastHeartbeatAt))
          .limit(500);

    return rows.map(r => r.payload as unknown as ExamAttempt);
  } catch (error) {
    console.error('Durable exam attempts query failed:', error);
    throw new Error('Durable database is unavailable; exam attempts could not be loaded.');
  }
}

export async function upsertExamAttempt(
  incoming: Partial<ExamAttempt> & { id: string }
): Promise<ExamAttempt> {
  const nowIso = new Date().toISOString();
  if (!isSqlConfigured) {
    const existing = memAttempts.get(incoming.id);
    const merged: ExamAttempt = {
      ...(existing || {}),
      ...incoming,
      id: incoming.id,
      examId: incoming.examId || existing?.examId || '',
      studentId: incoming.studentId || existing?.studentId || '',
      studentAdmissionNumber: incoming.studentAdmissionNumber ?? existing?.studentAdmissionNumber ?? '',
      studentName: incoming.studentName ?? existing?.studentName ?? '',
      startTime: incoming.startTime || existing?.startTime || nowIso,
      endTime: incoming.endTime || existing?.endTime || nowIso,
      status: incoming.status || existing?.status || 'in_progress',
      savedAnswers: incoming.savedAnswers ?? existing?.savedAnswers ?? {},
      flaggedQuestions: incoming.flaggedQuestions ?? existing?.flaggedQuestions ?? {},
      lastHeartbeatAt: incoming.lastHeartbeatAt || nowIso
    };
    memAttempts.set(merged.id, merged);
    return merged;
  }

  try {
    return await db.transaction(async tx => {
      // Prevent simultaneous autosave/heartbeat requests from overwriting newer answers.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${incoming.id}, 0))`);
      const existingRows = await tx
        .select({ payload: examAttempts.payload })
        .from(examAttempts)
        .where(eq(examAttempts.id, incoming.id))
        .limit(1);
      const existing = existingRows[0]?.payload as unknown as ExamAttempt | undefined;

      const merged: ExamAttempt = {
        ...(existing || {}),
        ...incoming,
        id: incoming.id,
        examId: incoming.examId || existing?.examId || '',
        studentId: incoming.studentId || existing?.studentId || '',
        studentAdmissionNumber: incoming.studentAdmissionNumber ?? existing?.studentAdmissionNumber ?? '',
        studentName: incoming.studentName ?? existing?.studentName ?? '',
        startTime: incoming.startTime || existing?.startTime || nowIso,
        endTime: incoming.endTime || existing?.endTime || nowIso,
        status: incoming.status || existing?.status || 'in_progress',
        savedAnswers: incoming.savedAnswers ?? existing?.savedAnswers ?? {},
        flaggedQuestions: incoming.flaggedQuestions ?? existing?.flaggedQuestions ?? {},
        lastHeartbeatAt: incoming.lastHeartbeatAt || nowIso
      };

      await tx
        .insert(examAttempts)
        .values({
          id: merged.id,
          examId: merged.examId,
          studentId: merged.studentId,
          status: merged.status,
          payload: merged as unknown as Record<string, unknown>,
          lastHeartbeatAt: merged.lastHeartbeatAt || nowIso,
          updatedAt: nowIso
        })
        .onConflictDoUpdate({
          target: examAttempts.id,
          set: {
            examId: sql`excluded.exam_id`,
            studentId: sql`excluded.student_id`,
            status: sql`excluded.status`,
            payload: sql`excluded.payload`,
            lastHeartbeatAt: sql`excluded.last_heartbeat_at`,
            updatedAt: sql`excluded.updated_at`
          }
        });
      return merged;
    });
  } catch (error) {
    console.error(`Durable exam attempt save failed (${incoming.id}):`, error);
    throw new Error('Durable database is unavailable; exam attempt state was not confirmed saved.');
  }
}

export async function upsertExamAttemptsBatch(attempts: ExamAttempt[]): Promise<number> {
  if (!attempts || attempts.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const deduped = new Map<string, ExamAttempt>();
  for (const att of attempts) {
    if (att?.id) deduped.set(att.id, att);
  }
  const unique = Array.from(deduped.values());
  unique.forEach(a => memAttempts.set(a.id, a));
  if (!isSqlConfigured) return unique.length;

  try {
    for (let i = 0; i < unique.length; i += UPSERT_CHUNK_SIZE) {
      const chunk = unique.slice(i, i + UPSERT_CHUNK_SIZE);
      const values = chunk.map(a => ({
        id: a.id,
        examId: a.examId || '',
        studentId: a.studentId || '',
        status: a.status || 'in_progress',
        payload: a as unknown as Record<string, unknown>,
        lastHeartbeatAt: a.lastHeartbeatAt || nowIso,
        updatedAt: nowIso
      }));
      await db
        .insert(examAttempts)
        .values(values)
        .onConflictDoUpdate({
          target: examAttempts.id,
          set: {
            examId: sql`excluded.exam_id`,
            studentId: sql`excluded.student_id`,
            status: sql`excluded.status`,
            payload: sql`excluded.payload`,
            lastHeartbeatAt: sql`excluded.last_heartbeat_at`,
            updatedAt: sql`excluded.updated_at`
          }
        });
    }
    return unique.length;
  } catch (error) {
    console.error('Durable exam attempts batch save failed:', error);
    throw new Error('Durable database is unavailable; exam attempts were not confirmed saved.');
  }
}
