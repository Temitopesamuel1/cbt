import crypto from 'crypto';
import { and, eq, inArray, or, count, sql } from 'drizzle-orm';
import { db, isSqlConfigured } from './index.ts';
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

// In-memory fallback store used when Cloud SQL is not configured in the environment
const memUsers = new Map<string, { id: number; uid: string; email: string; createdAt: Date }>();
const memCaRecords = new Map<string, { record: StudentAssessmentRecord; deleted: boolean }>();
const memTermReports = new Map<string, StudentTermReportData>();
const memPortalEntities = new Map<string, Map<string, { payload: Record<string, unknown>; deleted: boolean }>>();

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
    if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
      throw new Error('Durable PostgreSQL is not configured; refusing non-persistent storage operation.');
    }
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
    if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
      throw new Error('Durable PostgreSQL is not configured; refusing non-persistent storage operation.');
    }
    const active = Array.from(memCaRecords.values())
      .filter(entry => !entry.deleted)
      .map(entry => entry.record);
    return filterCaRecordsList(active, filters);
  }
  try {
    // Apply selective filters in PostgreSQL so a single-student result request
    // never downloads the entire CA table into the Node process.
    const conditions = [eq(caRecords.deleted, false)];
    if (filters.classGrade) conditions.push(eq(caRecords.classGrade, filters.classGrade) as never);
    if (filters.subjectId && !filters.subjectId.startsWith('sub_general')) {
      conditions.push(eq(caRecords.subjectId, filters.subjectId) as never);
    }
    if (filters.academicSession) conditions.push(eq(caRecords.academicSession, filters.academicSession) as never);
    if (filters.term) conditions.push(eq(caRecords.term, filters.term) as never);
    const studentId = (filters.studentId || '').trim();
    const admissionNumber = (filters.admissionNumber || '').trim();
    if (studentId && admissionNumber) {
      conditions.push(or(eq(caRecords.studentId, studentId), eq(caRecords.admissionNumber, admissionNumber)) as never);
    } else if (studentId) {
      conditions.push(eq(caRecords.studentId, studentId) as never);
    } else if (admissionNumber) {
      conditions.push(eq(caRecords.admissionNumber, admissionNumber) as never);
    }
    const rows = await db.select().from(caRecords).where(and(...conditions));
    // Keep the existing normalisation checks as a compatibility guard for
    // legacy class/session/term labels while the database narrows the result set.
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
  const upsertMemory = (): StudentAssessmentRecord[] => {
    const saved: StudentAssessmentRecord[] = [];
    const rowsToSave = incomingList
      .filter((incoming): incoming is Partial<StudentAssessmentRecord> & { id: string } => Boolean(incoming?.id))
      .map(incoming => {
        const merged = mergeAssessmentPayload(existingMap.get(incoming.id), incoming);
        existingMap.set(merged.id, merged);
        saved.push(merged);
        return {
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
        };
      });

    // One parameterized multi-row upsert replaces one round trip per student/subject.
    if (rowsToSave.length > 0) {
      await db.insert(caRecords).values(rowsToSave).onConflictDoUpdate({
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
          deleted: false,
          updatedAt: sql`excluded.updated_at`
        }
      });
    }
    return saved;
  };

  if (!isSqlConfigured) {
    if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
      throw new Error('Durable PostgreSQL is not configured; refusing non-persistent storage operation.');
    }
    return upsertMemory();
  }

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
    console.error('Durable CA records batch save failed:', error);
    throw new Error('Durable database is unavailable; assessment records were not confirmed saved.');
  }
}

export async function markCaRecordDeleted(recordId: string): Promise<void> {
  const existing = memCaRecords.get(recordId);
  if (existing) {
    memCaRecords.set(recordId, { ...existing, deleted: true });
  }
  if (!isSqlConfigured) {
    if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
      throw new Error('Durable PostgreSQL is not configured; refusing non-persistent storage operation.');
    }
    return;
  }
  try {
    await db
      .update(caRecords)
      .set({ deleted: true, updatedAt: new Date().toISOString() })
      .where(eq(caRecords.id, recordId));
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
    if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
      throw new Error('Durable PostgreSQL is not configured; refusing non-persistent storage operation.');
    }
    return filterTermReportsList(Array.from(memTermReports.values()), filters);
  }
  try {
    // Filter in PostgreSQL before transferring report payloads to the API.
    const conditions = [];
    if (filters.classGrade) conditions.push(eq(termReports.classGrade, filters.classGrade));
    if (filters.academicSession) conditions.push(eq(termReports.academicSession, filters.academicSession));
    if (filters.term) conditions.push(eq(termReports.term, filters.term));
    const studentId = (filters.studentId || '').trim();
    const admissionNumber = (filters.admissionNumber || '').trim();
    if (studentId && admissionNumber) {
      conditions.push(or(eq(termReports.studentId, studentId), eq(termReports.admissionNumber, admissionNumber)));
    } else if (studentId) {
      conditions.push(eq(termReports.studentId, studentId));
    } else if (admissionNumber) {
      conditions.push(eq(termReports.admissionNumber, admissionNumber));
    }
    const rows = await db.select().from(termReports).where(conditions.length ? and(...conditions) : undefined);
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
  for (const rep of reports) {
    if (rep && rep.id) {
      memTermReports.set(rep.id, { ...rep, updatedAt: rep.updatedAt || nowIso });
    }
  }
  if (!isSqlConfigured) {
    if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
      throw new Error('Durable PostgreSQL is not configured; refusing non-persistent storage operation.');
    }
    return;
  }
  try {
    const rows = reports
      .filter((rep): rep is StudentTermReportData => Boolean(rep?.id))
      .map(rep => ({
        id: rep.id,
        studentId: rep.studentId,
        admissionNumber: rep.admissionNumber || '',
        classGrade: rep.classGrade || '',
        academicSession: rep.academicSession || '',
        term: rep.term || '',
        payload: { ...rep, updatedAt: rep.updatedAt || nowIso } as unknown as Record<string, unknown>,
        updatedAt: rep.updatedAt || nowIso
      }));

    if (rows.length > 0) {
      await db.insert(termReports).values(rows).onConflictDoUpdate({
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
    if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
      throw new Error('Durable PostgreSQL is not configured; refusing non-persistent storage operation.');
    }
    return memPortalEntities.get(collectionName)?.size ?? 0;
  }
  try {
    const result = await db
      .select({ total: count() })
      .from(portalEntities)
      .where(eq(portalEntities.collection, collectionName));
    return Number(result[0]?.total || 0);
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
  if (!isSqlConfigured) {
    if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
      throw new Error('Durable PostgreSQL is not configured; refusing non-persistent storage operation.');
    }
    return readMemory();
  }
  try {
    const rows = await db
      .select()
      .from(portalEntities)
      .where(and(eq(portalEntities.collection, collectionName), eq(portalEntities.deleted, false)));
    return rows.map(r => normalizeEntityPayload(collectionName, r.payload as Record<string, unknown>) as unknown as T);
  } catch (error) {
    console.error(`Durable portal entity query failed (${collectionName}):`, error);
    throw new Error('Durable database is unavailable; school records could not be loaded.');
  }
}

export async function upsertPortalEntities(
  collectionName: string,
  items: Array<{ id: string; updatedAt?: string } & Record<string, unknown>>
): Promise<void> {
  if (!items || items.length === 0) return;
  const nowIso = new Date().toISOString();
  let bucket = memPortalEntities.get(collectionName);
  if (!bucket) {
    bucket = new Map();
    memPortalEntities.set(collectionName, bucket);
  }

  const needsSecretPreservation =
    collectionName === 'admins' || collectionName === 'staff' || collectionName === 'students';

  if (!isSqlConfigured) {
    if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
      throw new Error('Durable PostgreSQL is not configured; refusing non-persistent storage operation.');
    }
    for (const item of items) {
      if (!item || !item.id) continue;
      const existing = needsSecretPreservation ? bucket.get(item.id)?.payload : undefined;
      const merged = normalizeEntityPayload(collectionName, item, existing);
      bucket.set(item.id, { payload: merged, deleted: false });
    }
    return;
  }

  try {
    const existingMap = new Map<string, Record<string, unknown>>();
    if (needsSecretPreservation) {
      const ids = Array.from(new Set(items.map(i => i?.id).filter(Boolean)));
      if (ids.length > 0) {
        const existingRows = await db
          .select({ entityId: portalEntities.entityId, payload: portalEntities.payload })
          .from(portalEntities)
          .where(and(eq(portalEntities.collection, collectionName), inArray(portalEntities.entityId, ids)));
        existingRows.forEach(row => {
          if (row.entityId && row.payload) {
            existingMap.set(row.entityId, row.payload as Record<string, unknown>);
          }
        });
      }
    }

    for (const item of items) {
      if (!item || !item.id) continue;
      const existing = existingMap.get(item.id) || (needsSecretPreservation ? bucket.get(item.id)?.payload : undefined);
      const finalPayload = needsSecretPreservation
        ? normalizeEntityPayload(collectionName, item, existing)
        : normalizeEntityPayload(collectionName, item);
      if (existing) existingMap.set(item.id, finalPayload);
      bucket.set(item.id, { payload: finalPayload, deleted: false });

      const updatedAt =
        typeof finalPayload.updatedAt === 'string' && finalPayload.updatedAt
          ? finalPayload.updatedAt
          : nowIso;
      await db
        .insert(portalEntities)
        .values({
          collection: collectionName,
          entityId: item.id,
          payload: finalPayload,
          deleted: false,
          updatedAt
        })
        .onConflictDoUpdate({
          target: [portalEntities.collection, portalEntities.entityId],
          set: {
            payload: finalPayload,
            deleted: false,
            updatedAt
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
  if (!isSqlConfigured) {
    if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
      throw new Error('Durable PostgreSQL is not configured; refusing non-persistent storage operation.');
    }
    return;
  }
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
