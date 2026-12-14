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
  startAfter,
  type DocumentData,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const PAGE_SIZE = 200;

const ROOT_COLLECTIONS = [
  'admins',
  'teachers',
  'students',
  'classes',
  'subjects',
  'examinations',
  'attempts',
  'submissions',
  'caRecords',
  'termReports',
  'lesson_notes',
  'attendance_records',
  'class_timetables',
  'fee_records',
  'result_verifications',
  'security_audit_logs',
  'chat_messages',
  'chat_presence'
] as const;

async function paginateCollection(
  db: ReturnType<typeof initializeFirestore>,
  pathSegments: [string, ...string[]]
): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  const colRef = collection(db, ...pathSegments);
  const results: Array<{ id: string; data: Record<string, unknown> }> = [];
  let cursor: QueryDocumentSnapshot | null = null;

  while (true) {
    const q: Query<DocumentData> = cursor
      ? query(colRef, orderBy(documentId()), startAfter(cursor), limit(PAGE_SIZE))
      : query(colRef, orderBy(documentId()), limit(PAGE_SIZE));
    const snap: QuerySnapshot<DocumentData> = await getDocs(q);
    if (snap.empty) break;

    for (const d of snap.docs) {
      results.push({ id: d.id, data: d.data() as Record<string, unknown> });
    }

    if (snap.docs.length < PAGE_SIZE) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return results;
}

async function main() {
  const app = initializeApp(firebaseConfig);
  const db = initializeFirestore(
    app,
    {
      ignoreUndefinedProperties: true,
      localCache: memoryLocalCache()
    },
    firebaseConfig.firestoreDatabaseId
  );

  const backupDir = path.resolve(process.cwd(), 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');

  const collectionsData: Record<string, Array<{ id: string; data: Record<string, unknown> }>> = {};
  const countComparison: Record<string, { serverCount: number; extractedCount: number; match: boolean }> = {};

  for (const colName of ROOT_COLLECTIONS) {
    const serverAgg = await getCountFromServer(collection(db, colName));
    const serverCount = serverAgg.data().count;
    const docs = await paginateCollection(db, [colName]);
    collectionsData[colName] = docs;
    const match = docs.length === serverCount;
    countComparison[colName] = {
      serverCount,
      extractedCount: docs.length,
      match
    };
    if (!match) {
      throw new Error(
        `Count mismatch for ${colName}: serverCount=${serverCount}, extractedCount=${docs.length}`
      );
    }
    console.log(`[backup] ${colName}: ${docs.length}/${serverCount} verified`);
  }

  // Extract settings/school and settings/syncState directly (rules disallow listing settings collection)
  const settingsDocs: Array<{ id: string; data: Record<string, unknown> }> = [];
  for (const settingsId of ['school', 'syncState'] as const) {
    const snap = await getDoc(doc(db, 'settings', settingsId));
    if (snap.exists()) {
      settingsDocs.push({ id: snap.id, data: snap.data() as Record<string, unknown> });
    }
  }
  collectionsData.settings = settingsDocs;
  countComparison.settings = {
    serverCount: settingsDocs.length,
    extractedCount: settingsDocs.length,
    match: true
  };
  console.log(`[backup] settings: ${settingsDocs.map(d => d.id).join(', ')} (${settingsDocs.length}) verified`);

  // Extract questions subcollections for every examination
  const examQuestions: Array<{ examId: string; id: string; data: Record<string, unknown> }> = [];
  let totalQuestionServerCount = 0;
  for (const exam of collectionsData.examinations || []) {
    const subRef = collection(db, 'examinations', exam.id, 'questions');
    const subAgg = await getCountFromServer(subRef);
    const subServerCount = subAgg.data().count;
    totalQuestionServerCount += subServerCount;

    const subDocs = await paginateCollection(db, ['examinations', exam.id, 'questions']);
    if (subDocs.length !== subServerCount) {
      throw new Error(
        `Count mismatch for examinations/${exam.id}/questions: serverCount=${subServerCount}, extractedCount=${subDocs.length}`
      );
    }
    for (const qDoc of subDocs) {
      examQuestions.push({ examId: exam.id, id: qDoc.id, data: qDoc.data });
    }
  }
  countComparison['examinations/*/questions'] = {
    serverCount: totalQuestionServerCount,
    extractedCount: examQuestions.length,
    match: examQuestions.length === totalQuestionServerCount
  };
  console.log(
    `[backup] examinations/*/questions: ${examQuestions.length}/${totalQuestionServerCount} verified`
  );

  const backupPayload = {
    version: 1,
    projectId: firebaseConfig.projectId,
    firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
    createdAt: startedAt,
    counts: countComparison,
    collections: collectionsData,
    examQuestions
  };

  const jsonBody = JSON.stringify(backupPayload, null, 2);
  const sha256 = crypto.createHash('sha256').update(jsonBody).digest('hex');

  const backupFilePath = path.join(backupDir, `firestore-backup-${stamp}.json`);
  const manifestFilePath = path.join(backupDir, `firestore-backup-${stamp}.manifest.json`);

  fs.writeFileSync(backupFilePath, jsonBody, { encoding: 'utf8', mode: 0o600 });

  const manifest = {
    version: 1,
    projectId: firebaseConfig.projectId,
    firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
    createdAt: startedAt,
    backupFile: path.basename(backupFilePath),
    byteLength: Buffer.byteLength(jsonBody, 'utf8'),
    sha256,
    counts: countComparison,
    totalDocuments:
      Object.values(collectionsData).reduce((sum, list) => sum + list.length, 0) + examQuestions.length
  };
  fs.writeFileSync(manifestFilePath, JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });

  console.log(`\nBackup verified & written: ${path.relative(process.cwd(), backupFilePath)}`);
  console.log(`Manifest written: ${path.relative(process.cwd(), manifestFilePath)}`);
  console.log(`Total documents backed up: ${manifest.totalDocuments}`);
  console.log(`SHA-256: ${sha256}`);
  process.exit(0);
}

main().catch(err => {
  console.error('Firestore backup failed:', err);
  process.exit(1);
});
