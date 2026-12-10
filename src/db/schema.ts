import {
  boolean,
  doublePrecision,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at').defaultNow()
});

export const caRecords = pgTable('ca_records', {
  id: text('id').primaryKey(),
  studentId: text('student_id').notNull(),
  studentName: text('student_name').notNull().default('Student'),
  admissionNumber: text('admission_number').notNull().default(''),
  classGrade: text('class_grade').notNull().default(''),
  subjectId: text('subject_id').notNull().default(''),
  subjectName: text('subject_name').notNull().default(''),
  academicSession: text('academic_session').notNull().default(''),
  term: text('term').notNull().default(''),
  assignmentScore: doublePrecision('assignment_score').notNull().default(0),
  firstCaScore: doublePrecision('first_ca_score').notNull().default(0),
  secondCaScore: doublePrecision('second_ca_score').notNull().default(0),
  examScore: doublePrecision('exam_score').notNull().default(0),
  totalScore: doublePrecision('total_score').notNull().default(0),
  grade: text('grade').notNull().default(''),
  remark: text('remark').notNull().default(''),
  classAverage: doublePrecision('class_average'),
  teacherSignature: text('teacher_signature').notNull().default('Signed'),
  teacherComment: text('teacher_comment').notNull().default(''),
  cbtSubmissionId: text('cbt_submission_id'),
  isAutoSynced: boolean('is_auto_synced').notNull().default(false),
  explicitlySaved: boolean('explicitly_saved').notNull().default(false),
  manualScoreEdit: boolean('manual_score_edit').notNull().default(false),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  deleted: boolean('deleted').notNull().default(false),
  updatedAt: text('updated_at').notNull()
});

export const termReports = pgTable('term_reports', {
  id: text('id').primaryKey(),
  studentId: text('student_id').notNull(),
  admissionNumber: text('admission_number').notNull().default(''),
  classGrade: text('class_grade').notNull().default(''),
  academicSession: text('academic_session').notNull().default(''),
  term: text('term').notNull().default(''),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  updatedAt: text('updated_at').notNull()
});

export const portalEntities = pgTable(
  'portal_entities',
  {
    collection: text('collection').notNull(),
    entityId: text('entity_id').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    deleted: boolean('deleted').notNull().default(false),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [primaryKey({ columns: [table.collection, table.entityId] })]
);
