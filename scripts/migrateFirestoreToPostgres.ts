import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { initializeApp } from 'firebase/app';
import {
  collection,
  doc,
  documentId,
  getCountFromServer,
  getDoc,
  getDocs,
  initializeFirestore,
  limit,
  memoryLocalCache,
  orderBy,
  query,
  startAfter
} from 'firebase/firestore';
import { and, eq, inArray, sql } from 'drizzle-orm';
import firebaseConfig from '../firebase-applet-config.json';
import { createPool, db as pgDb, isSqlConfigured } from '../src/db/index.ts';
import {
  caRecords,
  examAttempts,
  examQuestions,
  portalEntities,
  termReports
} from '../src/db/schema.ts';
import {
  calculateGrade,
  deriveDeterministicStudentAccessCode,
  type Question,
  type StudentAssessmentRecord,
  type StudentTermReportData
} from '../src/types/cbt.ts';

const PAGE_SIZE = 200;
const BACKUP_DIR = path.resolve(process.cwd(), 'backups');
const CHECKPOINT_PATH = path.join(BACKUP_DIR, 'migration-checkpoint.json');

interface StageCheckpoint {
  completed: boolean;
  lastDocId: string | null;
  processed: number;
  subIndex?: number;
}

interface MigrationCheckpoint {
  version: 1;
  backupManifest: string;
  startedAt: string;
  updatedAt: string;
  stages: Record<string, StageCheckpoint>;
}

const PORTAL_ENTITY_STAGE_MAP: Array<{ stage: string; fsCol: string; sqlCol: string }> = [
  { stage: 'classes', fsCol: 'classes', sqlCol: 'classes' },
  { stage: 'subjects', fsCol: 'subjects', sqlCol: 'subjects' },
  { stage: 'admins', fsCol: 'admins', sqlCol: 'admins' },
  { stage: 'staff', fsCol: 'teachers', sqlCol: 'staff' },
  { stage: 'students', fsCol: 'students', sqlCol: 'students' },
  { stage: 'examinations', fsCol: 'examinations', sqlCol: 'examinations' },
  { stage: 'submissions', fsCol: 'submissions', sqlCol: 'submissions' },
  { stage: 'lesson_notes', fsCol: 'lesson_notes', sqlCol: 'lesson_notes' },
  { stage: 'attendance_records', fsCol: 'attendance_records', sqlCol: 'attendance_records' },
  { stage: 'class_timetables', fsCol: 'class_timetables', sqlCol: 'class_timetables' },
  { stage: 'fee_records', fsCol: 'fee_records', sqlCol: 'fee_records' },
  { stage: 'result_verifications', fsCol: 'result_verifications', sqlCol: 'result_verifications' },
  { stage: 'security_audit_logs', fsCol: 'security_audit_logs', sqlCol: 'security_audit_logs' },
  { stage: 'chat_messages', fsCol: 'chat_messages', sqlCol: 'chat_messages' },
  { stage: 'chat_presence', fsCol: 'chat_presence', sqlCol: 'chat_presence' }
];

function findLatestManifestPath(): string {
  if (!fs.existsSync(BACKUP_DIR)) {
    throw new Error('No backups/ directory found. Run scripts/backupFirestore.ts first.');
  }
  const manifests = fs
    .readdirSync(BACKUP_DIR)
    .filter(f => f.startsWith('firestore-backup-') && f.endsWith('.manifest.json'))
    .sort();
  if (manifests.length === 0) {
    throw new Error('No verified Firestore backup manifest found. Run scripts/backupFirestore.ts first.');
  }
  return path.join(BACKUP_DIR, manifests[manifests.length - 1]);
}

function verifyLatestBackup(): {
  manifestName: string;
  counts: Record<string, { serverCount: number; extractedCount: number; match: boolean }>;
  examIds: string[];
  deletedSets: Record<string, Set<string>>;
} {
  const manifestPath = findLatestManifestPath();
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const backupPath = path.join(BACKUP_DIR, manifest.backupFile);
  if (!fs.existsSync(backupPath)) {
    throw new Error(`Backup file missing: ${backupPath}`);
  }
  const raw = fs.readFileSync(backupPath, 'utf8');
  const actualSha = crypto.createHash('sha256').update(raw).digest('hex');
  if (actualSha !== manifest.sha256) {
    throw new Error(`Backup SHA-256 verification failed for ${manifest.backupFile}`);
  }
  const parsed = JSON.parse(raw);
  const counts = manifest.counts as Record<
    string,
    { serverCount: number; extractedCount: number; match: boolean }
  >;
  for (const [k, v] of Object.entries(counts)) {
    if (!v.match || v.serverCount !== v.extractedCount) {
      throw new Error(`Backup count mismatch in manifest for ${k}`);
    }
  }
  const examIds = Array.isArray(parsed.collections?.examinations)
    ? (parsed.collections.examinations as Array<{ id: string }>).map(e => e.id)
    : [];
  const syncDoc = Array.isArray(parsed.collections?.settings)
    ? (parsed.collections.settings as Array<{ id: string; data: Record<string, unknown> }>).find(
        s => s.id === 'syncState'
      )?.data || {}
    : {};
  const toSet = (key: string) =>
    new Set(Array.isArray(syncDoc[key]) ? (syncDoc[key] as string[]) : []);

  return {
    manifestName: path.basename(manifestPath),
    counts,
    examIds,
    deletedSets: {
      admins: toSet('deletedAdminIds'),
      staff: toSet('deletedStaffIds'),
      students: toSet('deletedStudentIds'),
      classes: toSet('deletedClassIds'),
      subjects: toSet('deletedSubjectIds'),
      examinations: toSet('deletedExamIds'),
      submissions: toSet('deletedSubmissionIds'),
      caRecords: toSet('deletedCaRecordIds'),
      lesson_notes: toSet('deletedLessonNoteIds')
    }
  };
}

function loadCheckpoint(manifestName: string, resume: boolean): MigrationCheckpoint {
  if (resume && fs.existsSync(CHECKPOINT_PATH)) {
    const existing = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8')) as MigrationCheckpoint;
    if (
      !existing ||
      existing.version !== 1 ||
      !existing.stages ||
      typeof existing.stages !== 'object' ||
      existing.backupManifest !== manifestName
    ) {
      throw new Error(
        'Migration checkpoint does not match the verified backup manifest. Preserve the checkpoint, then rerun with resume disabled or restore the matching backup.'
      );
    }
    return existing;
  }
  return {
    version: 1,
    backupManifest: manifestName,
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    stages: {}
  };
}

function saveCheckpoint(cp: MigrationCheckpoint): void {
  cp.updatedAt = new Date().toISOString();
  fs.writeFileSync(CHECKPOINT_PATH, JSON.stringify(cp, null, 2), { encoding: 'utf8', mode: 0o600 });
}

function pickTimeMs(val: unknown): number {
  if (typeof val !== 'string' || !val) return 0;
  const ms = new Date(val).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function normalizePortalEntityForSql(
  sqlCol: string,
  docId: string,
  rawData: Record<string, unknown>
): Record<string, unknown> {
  const clean: Record<string, unknown> = { ...rawData, id: docId };
  if (sqlCol === 'staff') {
    clean.assignedSubjectIds = Array.isArray(clean.assignedSubjectIds) ? clean.assignedSubjectIds : [];
    clean.assignedSubjectNames = Array.isArray(clean.assignedSubjectNames) ? clean.assignedSubjectNames : [];
    clean.assignedClasses = Array.isArray(clean.assignedClasses) ? clean.assignedClasses : [];
  } else if (sqlCol === 'students') {
    const code = typeof clean.accessCode === 'string' ? clean.accessCode.trim() : '';
    clean.accessCode = code ? code.toUpperCase() : deriveDeterministicStudentAccessCode(docId);
  }
  return clean;
}

async function upsertPortalEntitiesIdempotent(
  sqlCol: string,
  docs: Array<{ id: string; data: Record<string, unknown> }>
): Promise<number> {
  if (docs.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const ids = docs.map(d => d.id);
  const existingRows = await pgDb
    .select({
      entityId: portalEntities.entityId,
      payload: portalEntities.payload,
      updatedAt: portalEntities.updatedAt,
      deleted: portalEntities.deleted
    })
    .from(portalEntities)
    .where(and(eq(portalEntities.collection, sqlCol), inArray(portalEntities.entityId, ids)));

  const existingById = new Map<
    string,
    { payload: Record<string, unknown>; updatedAt: string; deleted: boolean }
  >();
  existingRows.forEach(r => {
    existingById.set(r.entityId, {
      payload: (r.payload || {}) as Record<string, unknown>,
      updatedAt: r.updatedAt,
      deleted: r.deleted
    });
  });

  const toWrite: Array<{
    collection: string;
    entityId: string;
    payload: Record<string, unknown>;
    deleted: boolean;
    updatedAt: string;
  }> = [];

  for (const item of docs) {
    const normalized = normalizePortalEntityForSql(sqlCol, item.id, item.data);
    const incomingUpdatedAt =
      (typeof normalized.updatedAt === 'string' && normalized.updatedAt) ||
      (typeof normalized.createdAt === 'string' && normalized.createdAt) ||
      (typeof normalized.submittedAt === 'string' && normalized.submittedAt) ||
      (typeof normalized.timestamp === 'string' && normalized.timestamp) ||
      nowIso;

    const existing = existingById.get(item.id);
    if (existing && !existing.deleted) {
      const existingIsDefaultSchoolSeed =
        sqlCol === 'settings' &&
        item.id === 'school' &&
        !existing.payload.updatedAt;
      const existingTime = existingIsDefaultSchoolSeed
        ? 0
        : pickTimeMs(existing.payload.updatedAt || existing.updatedAt);
      const incomingTime = pickTimeMs(incomingUpdatedAt);
      // Do not overwrite newer records in PostgreSQL
      if (existingTime > incomingTime) {
        continue;
      }
      // Preserve non-empty secrets if incoming somehow lacked them
      if (sqlCol === 'admins' && !normalized.passcode && existing.payload.passcode) {
        normalized.passcode = existing.payload.passcode;
      }
      if (sqlCol === 'staff' && !normalized.password && existing.payload.password) {
        normalized.password = existing.payload.password;
      }
      if (sqlCol === 'students') {
        if (!normalized.password && existing.payload.password) normalized.password = existing.payload.password;
        if (!normalized.parentPin && existing.payload.parentPin) normalized.parentPin = existing.payload.parentPin;
      }
    }

    toWrite.push({
      collection: sqlCol,
      entityId: item.id,
      payload: normalized,
      deleted: false,
      updatedAt: incomingUpdatedAt
    });
  }

  if (toWrite.length === 0) return 0;

  await pgDb
    .insert(portalEntities)
    .values(toWrite)
    .onConflictDoUpdate({
      target: [portalEntities.collection, portalEntities.entityId],
      set: {
        payload: sql`excluded.payload`,
        deleted: sql`excluded.deleted`,
        updatedAt: sql`excluded.updated_at`
      }
    });

  return toWrite.length;
}

async function upsertCaRecordsIdempotent(
  docs: Array<{ id: string; data: Record<string, unknown> }>
): Promise<number> {
  if (docs.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const ids = docs.map(d => d.id);
  const existingRows = await pgDb
    .select({ id: caRecords.id, updatedAt: caRecords.updatedAt, deleted: caRecords.deleted })
    .from(caRecords)
    .where(inArray(caRecords.id, ids));
  const existingMap = new Map(existingRows.map(r => [r.id, r]));

  const values = [];
  for (const { id, data } of docs) {
    const rec = { ...data, id } as unknown as StudentAssessmentRecord;
    const updatedAt = rec.updatedAt || nowIso;
    const existing = existingMap.get(id);
    if (existing && !existing.deleted && pickTimeMs(existing.updatedAt) > pickTimeMs(updatedAt)) {
      continue;
    }

    const firstCa =
      typeof rec.firstCaScore === 'number' && Number.isFinite(rec.firstCaScore)
        ? rec.firstCaScore
        : typeof rec.testScore === 'number' && Number.isFinite(rec.testScore)
        ? rec.testScore
        : 0;
    const secondCa =
      typeof rec.secondCaScore === 'number' && Number.isFinite(rec.secondCaScore)
        ? rec.secondCaScore
        : typeof rec.projectScore === 'number' && Number.isFinite(rec.projectScore)
        ? rec.projectScore
        : 0;
    const asg = Number(rec.assignmentScore || 0);
    const exam = Number(rec.examScore || 0);
    const total =
      typeof rec.totalScore === 'number' && Number.isFinite(rec.totalScore)
        ? rec.totalScore
        : Math.min(100, asg + firstCa + secondCa + exam);
    const gradeInfo = calculateGrade(total);
    const preservedPayload: StudentAssessmentRecord = {
      ...rec,
      id,
      assignmentScore: asg,
      firstCaScore: firstCa,
      secondCaScore: secondCa,
      testScore: typeof rec.testScore === 'number' ? rec.testScore : firstCa,
      projectScore: typeof rec.projectScore === 'number' ? rec.projectScore : secondCa,
      examScore: exam,
      totalScore: total,
      grade: rec.grade || gradeInfo.grade,
      remark: rec.remark || gradeInfo.remark.toUpperCase(),
      teacherSignature: rec.teacherSignature || 'Signed',
      teacherComment: rec.teacherComment || '',
      updatedAt
    };

    values.push({
      id,
      studentId: preservedPayload.studentId || 'unknown_student',
      studentName: preservedPayload.studentName || 'Student',
      admissionNumber: preservedPayload.admissionNumber || '',
      classGrade: preservedPayload.classGrade || 'General',
      subjectId: preservedPayload.subjectId || 'sub_general',
      subjectName: preservedPayload.subjectName || 'SUBJECT',
      academicSession: preservedPayload.academicSession || '2025/2026',
      term: preservedPayload.term || '1st Term',
      assignmentScore: asg,
      firstCaScore: firstCa,
      secondCaScore: secondCa,
      examScore: exam,
      totalScore: total,
      grade: preservedPayload.grade,
      remark: preservedPayload.remark,
      classAverage:
        typeof preservedPayload.classAverage === 'number' ? preservedPayload.classAverage : null,
      teacherSignature: preservedPayload.teacherSignature,
      teacherComment: preservedPayload.teacherComment,
      cbtSubmissionId: preservedPayload.cbtSubmissionId || null,
      isAutoSynced: Boolean(preservedPayload.isAutoSynced),
      explicitlySaved: Boolean(preservedPayload.explicitlySaved),
      manualScoreEdit: Boolean(preservedPayload.manualScoreEdit),
      payload: preservedPayload as unknown as Record<string, unknown>,
      deleted: false,
      updatedAt
    });
  }

  if (values.length === 0) return 0;

  await pgDb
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

  return values.length;
}

async function upsertTermReportsIdempotent(
  docs: Array<{ id: string; data: Record<string, unknown> }>
): Promise<number> {
  if (docs.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const ids = docs.map(d => d.id);
  const existingRows = await pgDb
    .select({ id: termReports.id, updatedAt: termReports.updatedAt })
    .from(termReports)
    .where(inArray(termReports.id, ids));
  const existingMap = new Map(existingRows.map(r => [r.id, r]));

  const values = [];
  for (const { id, data } of docs) {
    const rep = { ...data, id } as unknown as StudentTermReportData;
    const updatedAt = rep.updatedAt || nowIso;
    const existing = existingMap.get(id);
    if (existing && pickTimeMs(existing.updatedAt) > pickTimeMs(updatedAt)) {
      continue;
    }
    values.push({
      id,
      studentId: rep.studentId || '',
      admissionNumber: rep.admissionNumber || '',
      classGrade: rep.classGrade || '',
      academicSession: rep.academicSession || '',
      term: rep.term || '',
      payload: { ...rep, updatedAt } as unknown as Record<string, unknown>,
      updatedAt
    });
  }

  if (values.length === 0) return 0;

  await pgDb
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

  return values.length;
}

async function upsertExamQuestionsIdempotent(
  examId: string,
  docs: Array<{ id: string; data: Record<string, unknown> }>
): Promise<number> {
  if (docs.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const ids = docs.map(d => d.id);
  const existingRows = await pgDb
    .select({ id: examQuestions.id, updatedAt: examQuestions.updatedAt, deleted: examQuestions.deleted })
    .from(examQuestions)
    .where(inArray(examQuestions.id, ids));
  const existingMap = new Map(existingRows.map(r => [r.id, r]));

  const values = [];
  for (let i = 0; i < docs.length; i++) {
    const { id, data } = docs[i];
    const q = { ...data, id, examId } as unknown as Question & { updatedAt?: string };
    const updatedAt = q.updatedAt || nowIso;
    const existing = existingMap.get(id);
    if (existing && !existing.deleted && pickTimeMs(existing.updatedAt) > pickTimeMs(updatedAt)) {
      continue;
    }
    values.push({
      id,
      examId,
      questionNumber: Number(q.questionNumber) || i + 1,
      payload: q as unknown as Record<string, unknown>,
      deleted: false,
      updatedAt
    });
  }

  if (values.length === 0) return 0;

  await pgDb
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

  return values.length;
}

async function upsertExamAttemptsIdempotent(
  docs: Array<{ id: string; data: Record<string, unknown> }>
): Promise<number> {
  if (docs.length === 0) return 0;
  const nowIso = new Date().toISOString();
  const ids = docs.map(d => d.id);
  const existingRows = await pgDb
    .select({ id: examAttempts.id, lastHeartbeatAt: examAttempts.lastHeartbeatAt })
    .from(examAttempts)
    .where(inArray(examAttempts.id, ids));
  const existingMap = new Map(existingRows.map(r => [r.id, r]));

  const values = [];
  for (const { id, data } of docs) {
    const att = { ...data, id } as Record<string, unknown>;
    const lastHeartbeatAt =
      (typeof att.lastHeartbeatAt === 'string' && att.lastHeartbeatAt) ||
      (typeof att.endTime === 'string' && att.endTime) ||
      (typeof att.startTime === 'string' && att.startTime) ||
      nowIso;
    const existing = existingMap.get(id);
    if (existing && pickTimeMs(existing.lastHeartbeatAt) > pickTimeMs(lastHeartbeatAt)) {
      continue;
    }
    values.push({
      id,
      examId: typeof att.examId === 'string' ? att.examId : '',
      studentId: typeof att.studentId === 'string' ? att.studentId : '',
      status: typeof att.status === 'string' ? att.status : 'in_progress',
      payload: att,
      lastHeartbeatAt,
      updatedAt: nowIso
    });
  }

  if (values.length === 0) return 0;

  await pgDb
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

  return values.length;
}

async function paginateAndMigrateCollection(
  fsDb: ReturnType<typeof initializeFirestore>,
  pathSegments: [string, ...string[]],
  stageKey: string,
  checkpoint: MigrationCheckpoint,
  tombstones: Set<string>,
  writeBatchFn: (docs: Array<{ id: string; data: Record<string, unknown> }>) => Promise<number>
): Promise<{ processed: number; written: number }> {
  const stageState = checkpoint.stages[stageKey] || {
    completed: false,
    lastDocId: null,
    processed: 0
  };
  if (stageState.completed) {
    return { processed: stageState.processed, written: 0 };
  }

  const colRef = collection(fsDb, ...pathSegments);
  let lastDocId = stageState.lastDocId;
  let processed = stageState.processed;
  let totalWritten = 0;

  while (true) {
    const q = lastDocId
      ? query(colRef, orderBy(documentId()), startAfter(lastDocId), limit(PAGE_SIZE))
      : query(colRef, orderBy(documentId()), limit(PAGE_SIZE));
    const snap = await getDocs(q);
    if (snap.empty) break;

    const batch = snap.docs
      .filter(d => !tombstones.has(d.id))
      .map(d => ({ id: d.id, data: d.data() as Record<string, unknown> }));

    const written = await writeBatchFn(batch);
    totalWritten += written;
    processed += snap.docs.length;
    lastDocId = snap.docs[snap.docs.length - 1].id;

    checkpoint.stages[stageKey] = {
      completed: false,
      lastDocId,
      processed
    };
    saveCheckpoint(checkpoint);

    if (snap.docs.length < PAGE_SIZE) break;
  }

  checkpoint.stages[stageKey] = {
    completed: true,
    lastDocId,
    processed
  };
  saveCheckpoint(checkpoint);
  return { processed, written: totalWritten };
}

async function main() {
  if (!isSqlConfigured) {
    throw new Error('PostgreSQL is not configured in runtime environment.');
  }

  const args = new Set(process.argv.slice(2));
  const resetCheckpoint = args.has('--reset-checkpoint');

  const backupInfo = verifyLatestBackup();
  console.log(`[migrate] Verified backup manifest: ${backupInfo.manifestName}`);

  const app = initializeApp(firebaseConfig);
  const fsDb = initializeFirestore(
    app,
    {
      ignoreUndefinedProperties: true,
      localCache: memoryLocalCache()
    },
    firebaseConfig.firestoreDatabaseId
  );

  // Re-verify live Firestore source counts against the verified backup before writing anything
  for (const { fsCol } of PORTAL_ENTITY_STAGE_MAP) {
    const liveCount = (await getCountFromServer(collection(fsDb, fsCol))).data().count;
    const expected = backupInfo.counts[fsCol]?.serverCount ?? -1;
    if (liveCount !== expected) {
      throw new Error(
        `Live Firestore count changed for ${fsCol} (live=${liveCount}, backup=${expected}). Re-run backupFirestore.ts first.`
      );
    }
  }
  console.log('[migrate] Live Firestore counts match verified backup.');

  const checkpoint = loadCheckpoint(backupInfo.manifestName, !resetCheckpoint);

  // 1. Migrate settings/school (replacing uncustomized default seed if needed)
  if (!checkpoint.stages.settings?.completed) {
    const schoolSnap = await getDoc(doc(fsDb, 'settings', 'school'));
    if (schoolSnap.exists()) {
      const data = schoolSnap.data() as Record<string, unknown>;
      const existingRows = await pgDb
        .select({ payload: portalEntities.payload })
        .from(portalEntities)
        .where(and(eq(portalEntities.collection, 'settings'), eq(portalEntities.entityId, 'school')))
        .limit(1);
      const existingPayload = (existingRows[0]?.payload || {}) as Record<string, unknown>;
      const existingIsDefaultSeed =
        !existingPayload.updatedAt &&
        (!existingPayload.schoolLogo || existingPayload.schoolLogo === '/school-logo.png');
      if (existingRows.length === 0 || existingIsDefaultSeed) {
        await pgDb
          .insert(portalEntities)
          .values({
            collection: 'settings',
            entityId: 'school',
            payload: { ...data, id: 'school' },
            deleted: false,
            updatedAt: (typeof data.updatedAt === 'string' && data.updatedAt) || new Date().toISOString()
          })
          .onConflictDoUpdate({
            target: [portalEntities.collection, portalEntities.entityId],
            set: {
              payload: sql`excluded.payload`,
              deleted: sql`excluded.deleted`,
              updatedAt: sql`excluded.updated_at`
            }
          });
        console.log('[migrate] settings/school: 1/1 migrated (authoritative school settings restored)');
      } else {
        await upsertPortalEntitiesIdempotent('settings', [{ id: 'school', data }]);
        console.log('[migrate] settings/school: 1/1 checked/synced');
      }
    }
    checkpoint.stages.settings = { completed: true, lastDocId: 'school', processed: 1 };
    saveCheckpoint(checkpoint);
  } else {
    console.log('[migrate] settings/school: skipped (checkpoint complete)');
  }

  // 2. Migrate root portal_entities collections in dependency order
  for (const { stage, fsCol, sqlCol } of PORTAL_ENTITY_STAGE_MAP) {
    const tombstones = backupInfo.deletedSets[stage] || new Set<string>();
    const res = await paginateAndMigrateCollection(
      fsDb,
      [fsCol],
      stage,
      checkpoint,
      tombstones,
      batch => upsertPortalEntitiesIdempotent(sqlCol, batch)
    );
    console.log(`[migrate] ${stage} (${fsCol} -> ${sqlCol}): processed=${res.processed}, upserted=${res.written}`);
  }

  // 3. Migrate examinations/*/questions
  const qStage = checkpoint.stages.exam_questions || {
    completed: false,
    lastDocId: null,
    processed: 0,
    subIndex: 0
  };
  if (!qStage.completed) {
    // Get current examinations list from PostgreSQL (plus backup fallback)
    const pgExams = await pgDb
      .select({ entityId: portalEntities.entityId })
      .from(portalEntities)
      .where(and(eq(portalEntities.collection, 'examinations'), eq(portalEntities.deleted, false)));
    const examIds = Array.from(new Set([...pgExams.map(e => e.entityId), ...backupInfo.examIds]));
    let totalQProcessed = qStage.processed || 0;
    let totalQWritten = 0;

    for (let idx = qStage.subIndex || 0; idx < examIds.length; idx++) {
      const examId = examIds[idx];
      const subKey = `exam_questions_${examId}`;
      const subRes = await paginateAndMigrateCollection(
        fsDb,
        ['examinations', examId, 'questions'],
        subKey,
        checkpoint,
        new Set<string>(),
        batch => upsertExamQuestionsIdempotent(examId, batch)
      );
      totalQProcessed += subRes.processed;
      totalQWritten += subRes.written;
      checkpoint.stages.exam_questions = {
        completed: false,
        lastDocId: examId,
        processed: totalQProcessed,
        subIndex: idx + 1
      };
      saveCheckpoint(checkpoint);
    }

    checkpoint.stages.exam_questions = {
      completed: true,
      lastDocId: null,
      processed: totalQProcessed,
      subIndex: examIds.length
    };
    saveCheckpoint(checkpoint);
    console.log(`[migrate] exam_questions: processed=${totalQProcessed}, upserted=${totalQWritten}`);
  } else {
    console.log(`[migrate] exam_questions: skipped (checkpoint complete, processed=${qStage.processed})`);
  }

  // 4. Migrate exam_attempts
  const attRes = await paginateAndMigrateCollection(
    fsDb,
    ['attempts'],
    'exam_attempts',
    checkpoint,
    new Set<string>(),
    upsertExamAttemptsIdempotent
  );
  console.log(`[migrate] exam_attempts: processed=${attRes.processed}, upserted=${attRes.written}`);

  // 5. Migrate ca_records (2,401 docs, paginated 200 per batch)
  const caRes = await paginateAndMigrateCollection(
    fsDb,
    ['caRecords'],
    'ca_records',
    checkpoint,
    backupInfo.deletedSets.caRecords || new Set<string>(),
    upsertCaRecordsIdempotent
  );
  console.log(`[migrate] ca_records: processed=${caRes.processed}, upserted=${caRes.written}`);

  // 6. Migrate term_reports (165 docs, paginated 200 per batch)
  const repRes = await paginateAndMigrateCollection(
    fsDb,
    ['termReports'],
    'term_reports',
    checkpoint,
    new Set<string>(),
    upsertTermReportsIdempotent
  );
  console.log(`[migrate] term_reports: processed=${repRes.processed}, upserted=${repRes.written}`);

  // 7. Print authoritative PostgreSQL destination counts vs Firestore source counts
  const pgEntityCounts = await pgDb
    .select({
      collection: portalEntities.collection,
      count: sql<number>`count(*)::int`
    })
    .from(portalEntities)
    .where(eq(portalEntities.deleted, false))
    .groupBy(portalEntities.collection);

  const entityCountMap = new Map(pgEntityCounts.map(r => [r.collection, r.count]));
  const qCount = (
    await pgDb
      .select({ count: sql<number>`count(*)::int` })
      .from(examQuestions)
      .where(eq(examQuestions.deleted, false))
  )[0].count;
  const attCount = (
    await pgDb.select({ count: sql<number>`count(*)::int` }).from(examAttempts)
  )[0].count;
  const caCount = (
    await pgDb
      .select({ count: sql<number>`count(*)::int` })
      .from(caRecords)
      .where(eq(caRecords.deleted, false))
  )[0].count;
  const repCount = (
    await pgDb.select({ count: sql<number>`count(*)::int` }).from(termReports)
  )[0].count;

  console.log('\n=== Migration Verification Summary ===');
  const summaryRows = [
    ...PORTAL_ENTITY_STAGE_MAP.map(({ fsCol, sqlCol }) => ({
      scope: `${fsCol} -> portal_entities(${sqlCol})`,
      source: backupInfo.counts[fsCol]?.serverCount ?? 0,
      destination: entityCountMap.get(sqlCol) ?? 0
    })),
    {
      scope: 'settings/school -> portal_entities(settings)',
      source: 1,
      destination: entityCountMap.get('settings') ?? 0
    },
    {
      scope: 'examinations/*/questions -> exam_questions',
      source: backupInfo.counts['examinations/*/questions']?.serverCount ?? 0,
      destination: qCount
    },
    {
      scope: 'attempts -> exam_attempts',
      source: backupInfo.counts.attempts?.serverCount ?? 0,
      destination: attCount
    },
    {
      scope: 'caRecords -> ca_records',
      source: backupInfo.counts.caRecords?.serverCount ?? 0,
      destination: caCount
    },
    {
      scope: 'termReports -> term_reports',
      source: backupInfo.counts.termReports?.serverCount ?? 0,
      destination: repCount
    }
  ];

  for (const row of summaryRows) {
    const ok = row.destination >= row.source;
    console.log(`  [${ok ? 'OK' : 'MISMATCH'}] ${row.scope}: source=${row.source}, destination=${row.destination}`);
    if (!ok) {
      throw new Error(`Destination count below source count for ${row.scope}`);
    }
  }

  await createPool()?.end();
  process.exit(0);
}

main().catch(async err => {
  console.error('Migration failed:', err);
  try {
    await createPool()?.end();
  } catch {}
  process.exit(1);
});
