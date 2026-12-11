import * as XLSX from 'xlsx';
import {
  CaWeightsConfig,
  DEFAULT_PSYCHOMOTOR,
  DEFAULT_SKILLS,
  PsychomotorRating,
  SkillsRating,
  Student,
  StudentAssessmentRecord,
  StudentTermReportData
} from '../types/cbt';

const INVALID_SHEET_CHARS = /[:\\/?*\[\]]/g;

function sanitizeSheetName(raw: string, usedNames: Set<string>): string {
  const cleaned = (raw || 'Sheet')
    .replace(INVALID_SHEET_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = (cleaned || 'Sheet').slice(0, 31);
  if (!usedNames.has(base.toLowerCase())) {
    usedNames.add(base.toLowerCase());
    return base;
  }
  let idx = 2;
  while (idx < 9999) {
    const suffix = `_${idx}`;
    const candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    if (!usedNames.has(candidate.toLowerCase())) {
      usedNames.add(candidate.toLowerCase());
      return candidate;
    }
    idx++;
  }
  return `Sheet_${Date.now()}`.slice(0, 31);
}

function sanitizeFilename(raw: string): string {
  return (raw || 'Export')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'Export';
}

function autoFitColumns(rows: Array<Array<string | number>>, minWidth = 10, maxWidth = 42) {
  const colWidths: number[] = [];
  rows.forEach(row => {
    row.forEach((cell, colIdx) => {
      const text = cell === null || cell === undefined ? '' : String(cell);
      const len = text.length + 2;
      if (!colWidths[colIdx] || len > colWidths[colIdx]) {
        colWidths[colIdx] = len;
      }
    });
  });
  return colWidths.map(w => ({ wch: Math.min(maxWidth, Math.max(minWidth, w)) }));
}

function saveWorkbook(wb: XLSX.WorkBook, filename: string) {
  XLSX.writeFile(wb, filename);
}

export interface OfficialResultSlipExcelInput {
  schoolName: string;
  address?: string;
  phone?: string;
  email?: string;
  motto?: string;
  resultTitle?: string;
  student: Student;
  formData: Partial<StudentTermReportData>;
  academicSession: string;
  term: string;
  subjects: StudentAssessmentRecord[];
  caMeta: Required<CaWeightsConfig>;
  maxTotalPossible: number;
  grandTotal: number;
  studentAverage: number;
  classAverageLabel?: string | number;
  behaviours?: PsychomotorRating;
  skills?: SkillsRating;
  ratingLabelForScore?: (score: number) => string;
  verificationId?: string;
  verificationDigest?: string;
  getLabel?: (key: string, fallback: string) => string;
}

function buildStudentReportAoA(input: OfficialResultSlipExcelInput): Array<Array<string | number>> {
  const {
    schoolName,
    address,
    phone,
    email,
    motto,
    resultTitle,
    student,
    formData,
    academicSession,
    term,
    subjects,
    caMeta,
    maxTotalPossible,
    grandTotal,
    studentAverage,
    classAverageLabel,
    behaviours = DEFAULT_PSYCHOMOTOR,
    skills = DEFAULT_SKILLS,
    ratingLabelForScore,
    verificationId,
    verificationDigest,
    getLabel
  } = input;

  const lbl = (k: string, fallback: string) => (getLabel ? getLabel(k, fallback) : fallback);
  const wordForRating = (score: number) => {
    if (ratingLabelForScore) return ratingLabelForScore(score);
    const defaults: Record<number, string> = {
      5: 'EXCELLENT',
      4: 'VERY GOOD',
      3: 'GOOD',
      2: 'FAIR',
      1: 'POOR'
    };
    return defaults[score] || 'GOOD';
  };

  const rows: Array<Array<string | number>> = [
    [schoolName || "HONEY'S WORLD HIGH SCHOOL"],
    [address || 'NO. 84 GAA-AJANAKU AIYETORO STREET, ILORIN KW/ST.'],
    [`Tel: ${phone || '-'}   |   Email: ${email || '-'}`],
    [`Motto: ${motto || 'Good Education is the Best Foundation for a Better Future.'}`],
    [`${resultTitle || 'END OF THE TERM REPORT SHEET'} — ${academicSession} (${term})`],
    [],
    ['STUDENT INFORMATION', '', '', '', 'ACADEMIC SUMMARY', ''],
    [
      'Full Name:',
      formData.studentName || student.fullName,
      'Admission No:',
      formData.admissionNumber || student.admissionNumber,
      'Subjects Recorded:',
      subjects.length
    ],
    [
      'Class:',
      formData.classGrade || student.classGrade,
      'Department:',
      formData.department || student.department || 'General',
      'Grand Total:',
      `${grandTotal} / ${subjects.length * maxTotalPossible}`
    ],
    [
      'Category:',
      formData.category || ((student.classGrade || '').toUpperCase().includes('JSS') ? 'JUNIOR SECONDARY' : 'SENIOR SECONDARY'),
      'House / Sex:',
      `${formData.house || '-'} / ${formData.sex || student.gender || '-'}`,
      'Student Average:',
      `${studentAverage.toFixed(1)}%`
    ],
    [
      'No. in Class:',
      formData.noInClass || '-',
      'Age:',
      formData.age || '-',
      'Overall Position / Class Avg:',
      `${formData.overallPosition || '-'}  |  ${
        classAverageLabel !== undefined && classAverageLabel !== ''
          ? classAverageLabel
          : formData.classAverage !== undefined && formData.classAverage !== ''
            ? formData.classAverage
            : '-'
      }`
    ],
    [],
    [
      'S/N',
      'SUBJECT',
      `${caMeta.assignmentLabel} (${caMeta.assignmentMax})`,
      `${caMeta.firstCaLabel} (${caMeta.firstCaMax})`,
      `${caMeta.secondCaLabel} (${caMeta.secondCaMax})`,
      `${caMeta.examLabel} (${caMeta.examMax})`,
      `TOTAL (${maxTotalPossible})`,
      'GRADE',
      'REMARK',
      'CLASS AVG (%)',
      'TEACHER SIGNATURE'
    ]
  ];

  if (subjects.length === 0) {
    rows.push(['-', 'No subject scores recorded yet for this term', 0, 0, 0, 0, 0, '-', '-', '-', '-']);
  } else {
    subjects.forEach((rec, idx) => {
      const firstCa = rec.firstCaScore ?? rec.testScore ?? 0;
      const secondCa = rec.secondCaScore ?? rec.projectScore ?? 0;
      const total = rec.totalScore ?? (rec.assignmentScore || 0) + firstCa + secondCa + (rec.examScore || 0);
      rows.push([
        idx + 1,
        rec.subjectName || 'SUBJECT',
        rec.assignmentScore ?? 0,
        firstCa,
        secondCa,
        rec.examScore ?? 0,
        total,
        rec.grade || '-',
        rec.remark || '-',
        typeof rec.classAverage === 'number' && rec.classAverage > 0 ? Number(rec.classAverage.toFixed(1)) : '-',
        rec.teacherSignature || 'Signed'
      ]);
    });
  }

  const totalAsg = subjects.reduce((s, r) => s + (r.assignmentScore || 0), 0);
  const totalFirst = subjects.reduce((s, r) => s + (r.firstCaScore ?? r.testScore ?? 0), 0);
  const totalSecond = subjects.reduce((s, r) => s + (r.secondCaScore ?? r.projectScore ?? 0), 0);
  const totalExam = subjects.reduce((s, r) => s + (r.examScore || 0), 0);

  rows.push([
    '',
    'TOTAL / STUDENT AVERAGE',
    totalAsg,
    totalFirst,
    totalSecond,
    totalExam,
    grandTotal,
    '',
    `AVG: ${studentAverage.toFixed(1)}%`,
    classAverageLabel !== undefined && classAverageLabel !== ''
      ? classAverageLabel
      : formData.classAverage !== undefined && formData.classAverage !== ''
        ? formData.classAverage
        : '-',
    ''
  ]);

  rows.push([]);
  rows.push(['COMMENTS, RESUMPTION & ADMINISTRATION']);
  rows.push(["Class Teacher's Remarks:", formData.classTeacherRemarks || '']);
  rows.push(["Principal's Remarks:", formData.principalRemarks || '']);
  rows.push(['Next Term Begins:', formData.nextTermBegins || '', 'Next Term School Fees:', formData.nextTermFees || '']);
  rows.push([
    "Principal's Signature:",
    formData.principalSignature || 'Signed',
    "Proprietress' Signature:",
    formData.proprietressSignature || 'Signed'
  ]);
  if (verificationId || verificationDigest) {
    rows.push(['Verification Code:', verificationId || '-', 'Verification Digest:', verificationDigest || '-']);
  }

  rows.push([]);
  rows.push(['BEHAVIOURS & SKILLS ASSESSMENT', 'SCORE (1-5)', 'DESCRIPTOR']);
  const behItems: Array<[string, number]> = [
    [lbl('beh_punctuality', 'Punctuality'), behaviours.punctuality ?? 4],
    [lbl('beh_classAttendance', 'Class Attendance'), behaviours.classAttendance ?? 4],
    [lbl('beh_personalHygiene', 'Personal Hygiene'), behaviours.personalHygiene ?? 4],
    [lbl('beh_attentiveness', 'Attentiveness'), behaviours.attentiveness ?? 4],
    [lbl('beh_honesty', 'Honesty'), behaviours.honesty ?? 5],
    [lbl('beh_neatness', 'Neatness'), behaviours.neatness ?? 4],
    [lbl('beh_participationAtWork', 'Participation At Work'), behaviours.participationAtWork ?? 4],
    [lbl('beh_selfControl', 'Self Control'), behaviours.selfControl ?? 4],
    [lbl('beh_initiative', 'Initiative'), behaviours.initiative ?? 4]
  ];
  behItems.forEach(([trait, val]) => {
    rows.push([`Behaviour — ${trait}`, val, wordForRating(val)]);
  });

  const skillItems: Array<[string, number]> = [
    [lbl('sk_handwriting', 'Handwriting'), skills.handwriting ?? 4],
    [lbl('sk_drawingPainting', 'Drawing & Painting'), skills.drawingPainting ?? 3],
    [lbl('sk_gamesSports', 'Games & Sports'), skills.gamesSports ?? 4],
    [lbl('sk_readingFluency', 'Reading & Fluency'), skills.readingFluency ?? 4],
    [lbl('sk_handlingOfTools', 'Handling of Tools'), skills.handlingOfTools ?? 4]
  ];
  skillItems.forEach(([skill, val]) => {
    rows.push([`Skill — ${skill}`, val, wordForRating(val)]);
  });

  return rows;
}

export function exportOfficialResultSlipToExcel(input: OfficialResultSlipExcelInput): void {
  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();

  const aoa = buildStudentReportAoA(input);
  const wsMain = XLSX.utils.aoa_to_sheet(aoa);
  wsMain['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 10 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 10 } },
    { s: { r: 2, c: 0 }, e: { r: 2, c: 10 } },
    { s: { r: 3, c: 0 }, e: { r: 3, c: 10 } },
    { s: { r: 4, c: 0 }, e: { r: 4, c: 10 } }
  ];
  wsMain['!cols'] = autoFitColumns(aoa, 10, 38);
  XLSX.utils.book_append_sheet(wb, wsMain, sanitizeSheetName('Report Card', usedNames));

  // Also include dedicated Behaviours & Skills + Rating Legend sheet
  const behaviours = input.behaviours || DEFAULT_PSYCHOMOTOR;
  const skills = input.skills || DEFAULT_SKILLS;
  const lbl = (k: string, fallback: string) => (input.getLabel ? input.getLabel(k, fallback) : fallback);
  const wordFor = (score: number) =>
    input.ratingLabelForScore ? input.ratingLabelForScore(score) : ['', 'POOR', 'FAIR', 'GOOD', 'VERY GOOD', 'EXCELLENT'][score] || 'GOOD';

  const bsRows: Array<Array<string | number>> = [
    [`${input.formData.studentName || input.student.fullName} — PSYCHOMOTOR & SKILLS EVALUATION`],
    [`${input.academicSession} (${input.term}) | Class: ${input.formData.classGrade || input.student.classGrade}`],
    [],
    ['BEHAVIOURS TRAIT', 'RATING (1-5)', 'DESCRIPTOR'],
    [lbl('beh_punctuality', 'Punctuality'), behaviours.punctuality ?? 4, wordFor(behaviours.punctuality ?? 4)],
    [lbl('beh_classAttendance', 'Class Attendance'), behaviours.classAttendance ?? 4, wordFor(behaviours.classAttendance ?? 4)],
    [lbl('beh_personalHygiene', 'Personal Hygiene'), behaviours.personalHygiene ?? 4, wordFor(behaviours.personalHygiene ?? 4)],
    [lbl('beh_attentiveness', 'Attentiveness'), behaviours.attentiveness ?? 4, wordFor(behaviours.attentiveness ?? 4)],
    [lbl('beh_honesty', 'Honesty'), behaviours.honesty ?? 5, wordFor(behaviours.honesty ?? 5)],
    [lbl('beh_neatness', 'Neatness'), behaviours.neatness ?? 4, wordFor(behaviours.neatness ?? 4)],
    [lbl('beh_participationAtWork', 'Participation At Work'), behaviours.participationAtWork ?? 4, wordFor(behaviours.participationAtWork ?? 4)],
    [lbl('beh_selfControl', 'Self Control'), behaviours.selfControl ?? 4, wordFor(behaviours.selfControl ?? 4)],
    [lbl('beh_initiative', 'Initiative'), behaviours.initiative ?? 4, wordFor(behaviours.initiative ?? 4)],
    [],
    ['SKILLS TRAIT', 'RATING (1-5)', 'DESCRIPTOR'],
    [lbl('sk_handwriting', 'Handwriting'), skills.handwriting ?? 4, wordFor(skills.handwriting ?? 4)],
    [lbl('sk_drawingPainting', 'Drawing & Painting'), skills.drawingPainting ?? 3, wordFor(skills.drawingPainting ?? 3)],
    [lbl('sk_gamesSports', 'Games & Sports'), skills.gamesSports ?? 4, wordFor(skills.gamesSports ?? 4)],
    [lbl('sk_readingFluency', 'Reading & Fluency'), skills.readingFluency ?? 4, wordFor(skills.readingFluency ?? 4)],
    [lbl('sk_handlingOfTools', 'Handling of Tools'), skills.handlingOfTools ?? 4, wordFor(skills.handlingOfTools ?? 4)],
    [],
    ['KEY RATING LEGEND', 'DESCRIPTION', ''],
    [5, wordFor(5), 'Highest commendation'],
    [4, wordFor(4), 'Above standard expectation'],
    [3, wordFor(3), 'Satisfactory standard'],
    [2, wordFor(2), 'Needs improvement'],
    [1, wordFor(1), 'Requires urgent attention']
  ];

  const wsBs = XLSX.utils.aoa_to_sheet(bsRows);
  wsBs['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 2 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 2 } }
  ];
  wsBs['!cols'] = autoFitColumns(bsRows, 14, 38);
  XLSX.utils.book_append_sheet(wb, wsBs, sanitizeSheetName('Behaviours & Skills', usedNames));

  const studentSlug = sanitizeFilename(input.formData.studentName || input.student.fullName);
  const admSlug = sanitizeFilename(input.formData.admissionNumber || input.student.admissionNumber || 'Slip');
  const termSlug = sanitizeFilename(input.term);
  saveWorkbook(wb, `${studentSlug}_${admSlug}_Result_Slip_${termSlug}.xlsx`);
}

export interface BatchResultSlipStudentEntry {
  student: Student;
  report?: StudentTermReportData;
  subjects: StudentAssessmentRecord[];
  classAverageLabel?: string | number;
}

export function exportBatchResultSlipsToExcel(input: {
  schoolName: string;
  address?: string;
  phone?: string;
  email?: string;
  motto?: string;
  resultTitle?: string;
  selectedClassLabel: string;
  academicSession: string;
  term: string;
  caMeta: Required<CaWeightsConfig>;
  entries: BatchResultSlipStudentEntry[];
}): void {
  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();
  const maxTotalPossible =
    (input.caMeta.assignmentMax || 0) +
    (input.caMeta.firstCaMax || 0) +
    (input.caMeta.secondCaMax || 0) +
    (input.caMeta.examMax || 0) || 100;

  // Sheet 1: Consolidated Class Summary
  const summaryRows: Array<Array<string | number>> = [
    [input.schoolName || "HONEY'S WORLD HIGH SCHOOL"],
    [`BATCH TERMINAL RESULT SUMMARY — ${input.selectedClassLabel} · ${input.academicSession} (${input.term})`],
    [],
    [
      'S/N',
      'ADMISSION NUMBER',
      'STUDENT NAME',
      'CLASS',
      'SUBJECTS RECORDED',
      'GRAND TOTAL',
      'STUDENT AVERAGE (%)',
      'POSITION',
      'CLASS AVERAGE',
      "CLASS TEACHER'S REMARKS",
      "PRINCIPAL'S REMARKS",
      'NEXT TERM BEGINS',
      'NEXT TERM FEES'
    ]
  ];

  let avgSum = 0;
  let avgCount = 0;

  input.entries.forEach((item, idx) => {
    const activeSubjects = item.student.resultWithheld ? [] : item.subjects;
    const grandTotal = activeSubjects.reduce((acc, r) => acc + (r.totalScore || 0), 0);
    const avg = activeSubjects.length > 0 ? Number((grandTotal / activeSubjects.length).toFixed(1)) : 0;
    if (activeSubjects.length > 0) {
      avgSum += avg;
      avgCount++;
    }
    summaryRows.push([
      idx + 1,
      item.student.admissionNumber,
      item.student.fullName,
      item.student.classGrade,
      item.student.resultWithheld ? 'WITHHELD' : activeSubjects.length,
      item.student.resultWithheld ? 'WITHHELD' : grandTotal,
      item.student.resultWithheld ? 'WITHHELD' : avg,
      item.report?.overallPosition || '-',
      item.report?.classAverage || item.classAverageLabel || '-',
      item.report?.classTeacherRemarks || '',
      item.report?.principalRemarks || '',
      item.report?.nextTermBegins || '',
      item.report?.nextTermFees || ''
    ]);
  });

  summaryRows.push([
    '',
    'COHORT SUMMARY',
    `${input.entries.length} Student(s)`,
    input.selectedClassLabel,
    '',
    '',
    avgCount > 0 ? Number((avgSum / avgCount).toFixed(1)) : 0,
    '',
    avgCount > 0 ? `${(avgSum / avgCount).toFixed(1)}%` : '-',
    '',
    '',
    '',
    ''
  ]);

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 12 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 12 } }
  ];
  wsSummary['!cols'] = autoFitColumns(summaryRows, 10, 38);
  XLSX.utils.book_append_sheet(wb, wsSummary, sanitizeSheetName('Class Summary', usedNames));

  // Individual Student Result Sheets
  input.entries.forEach((item, idx) => {
    const activeSubjects = item.student.resultWithheld ? [] : item.subjects;
    const grandTotal = activeSubjects.reduce((acc, r) => acc + (r.totalScore || 0), 0);
    const studentAverage = activeSubjects.length > 0 ? Number((grandTotal / activeSubjects.length).toFixed(1)) : 0;
    const aoa = buildStudentReportAoA({
      schoolName: input.schoolName,
      address: input.address,
      phone: input.phone,
      email: input.email,
      motto: input.motto,
      resultTitle: input.resultTitle,
      student: item.student,
      formData: item.report || {
        studentName: item.student.fullName,
        admissionNumber: item.student.admissionNumber,
        classGrade: item.student.classGrade,
        academicSession: input.academicSession,
        term: input.term as '1st Term' | '2nd Term' | '3rd Term',
        classAverage: item.classAverageLabel || ''
      },
      academicSession: input.academicSession,
      term: input.term,
      subjects: activeSubjects,
      caMeta: input.caMeta,
      maxTotalPossible,
      grandTotal,
      studentAverage,
      classAverageLabel: item.report?.classAverage || item.classAverageLabel,
      behaviours: item.report?.behaviours,
      skills: item.report?.skills
    });

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 10 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 10 } },
      { s: { r: 2, c: 0 }, e: { r: 2, c: 10 } },
      { s: { r: 3, c: 0 }, e: { r: 3, c: 10 } },
      { s: { r: 4, c: 0 }, e: { r: 4, c: 10 } }
    ];
    ws['!cols'] = autoFitColumns(aoa, 10, 38);
    const sheetTitle = sanitizeSheetName(`${idx + 1}_${item.student.fullName}`, usedNames);
    XLSX.utils.book_append_sheet(wb, ws, sheetTitle);
  });

  saveWorkbook(
    wb,
    `Batch_Result_Slips_${sanitizeFilename(input.selectedClassLabel)}_${sanitizeFilename(input.term)}.xlsx`
  );
}

export function exportSubjectBroadsheetToExcel(input: {
  schoolName: string;
  classGrade: string;
  subjectName: string;
  academicSession: string;
  term: string;
  teacherName?: string;
  caMeta: Required<CaWeightsConfig>;
  rows: Array<{
    admissionNumber: string;
    studentName: string;
    assignmentScore: number;
    firstCaScore: number;
    secondCaScore: number;
    examScore: number;
    totalScore: number;
    grade: string;
    remark: string;
    teacherComment?: string;
  }>;
  classAverage?: number | string;
  highestScore?: number;
  passRate?: number;
}): void {
  const wb = XLSX.utils.book_new();
  const totalCaMax =
    (input.caMeta.assignmentMax || 0) + (input.caMeta.firstCaMax || 0) + (input.caMeta.secondCaMax || 0);
  const overallMax = totalCaMax + (input.caMeta.examMax || 0);

  const aoa: Array<Array<string | number>> = [
    [input.schoolName || "HONEY'S WORLD HIGH SCHOOL"],
    [`SUBJECT CONTINUOUS ASSESSMENT BROADSHEET — ${input.subjectName} (${input.classGrade})`],
    [
      `Session: ${input.academicSession}   |   Term: ${input.term}${
        input.teacherName ? `   |   Instructor: ${input.teacherName}` : ''
      }`
    ],
    [],
    [
      'S/N',
      'ADMISSION NUMBER',
      'STUDENT NAME',
      `${input.caMeta.assignmentLabel} (${input.caMeta.assignmentMax})`,
      `${input.caMeta.firstCaLabel} (${input.caMeta.firstCaMax})`,
      `${input.caMeta.secondCaLabel} (${input.caMeta.secondCaMax})`,
      `TOTAL CA (${totalCaMax})`,
      `${input.caMeta.examLabel} (${input.caMeta.examMax})`,
      `TOTAL SCORE (${overallMax})`,
      'GRADE',
      'REMARK',
      'TEACHER / ADMIN COMMENT'
    ]
  ];

  input.rows.forEach((r, idx) => {
    const totalCa = r.assignmentScore + r.firstCaScore + r.secondCaScore;
    aoa.push([
      idx + 1,
      r.admissionNumber,
      r.studentName,
      r.assignmentScore,
      r.firstCaScore,
      r.secondCaScore,
      totalCa,
      r.examScore,
      r.totalScore,
      r.grade,
      r.remark,
      r.teacherComment || ''
    ]);
  });

  aoa.push([]);
  aoa.push([
    '',
    'CLASS SUMMARY',
    `${input.rows.length} Student(s)`,
    '',
    '',
    '',
    '',
    'Class Avg:',
    input.classAverage ?? '-',
    'Highest:',
    input.highestScore ?? '-',
    typeof input.passRate === 'number' ? `Pass Rate: ${input.passRate}%` : ''
  ]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: 11 } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: 11 } },
    { s: { r: 2, c: 0 }, e: { r: 2, c: 11 } }
  ];
  ws['!cols'] = autoFitColumns(aoa, 10, 36);
  XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName(`${input.classGrade}_${input.subjectName}`, new Set()));

  saveWorkbook(
    wb,
    `Broadsheet_${sanitizeFilename(input.classGrade)}_${sanitizeFilename(input.subjectName)}_${sanitizeFilename(input.term)}.xlsx`
  );
}

export function exportMasterBroadsheetToExcel(input: {
  schoolName: string;
  classGrade: string;
  academicSession: string;
  term: string;
  subjectNames: string[];
  rows: Array<{
    positionLabel: string;
    admissionNumber: string;
    studentName: string;
    subjectScores: Array<number | ''>;
    subjectsCount: number;
    totalScoreSum: number;
    averagePct: number;
    gpa: number;
  }>;
  subjectAverages: number[];
  overallClassAverage: number;
}): void {
  const wb = XLSX.utils.book_new();
  const totalCols = 3 + input.subjectNames.length + 4;
  const aoa: Array<Array<string | number>> = [
    [input.schoolName || "HONEY'S WORLD HIGH SCHOOL"],
    [`MASTER CLASS BROADSHEET MATRIX — ${input.classGrade} (${input.academicSession} · ${input.term})`],
    [],
    [
      'RANK',
      'ADMISSION NUMBER',
      'STUDENT NAME',
      ...input.subjectNames,
      'SUBJECTS TAKEN',
      'GRAND TOTAL',
      'AVERAGE (%)',
      'GPA'
    ]
  ];

  input.rows.forEach(r => {
    aoa.push([
      r.positionLabel,
      r.admissionNumber,
      r.studentName,
      ...r.subjectScores,
      r.subjectsCount,
      r.totalScoreSum,
      r.averagePct,
      Number(r.gpa.toFixed(2))
    ]);
  });

  aoa.push([
    'CLASS AVG',
    '',
    `${input.rows.length} Candidates`,
    ...input.subjectAverages,
    '',
    '',
    input.overallClassAverage,
    ''
  ]);

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: Math.max(0, totalCols - 1) } },
    { s: { r: 1, c: 0 }, e: { r: 1, c: Math.max(0, totalCols - 1) } }
  ];
  ws['!cols'] = autoFitColumns(aoa, 9, 32);
  XLSX.utils.book_append_sheet(wb, ws, sanitizeSheetName(`${input.classGrade} Matrix`, new Set()));

  saveWorkbook(
    wb,
    `Master_Broadsheet_${sanitizeFilename(input.classGrade)}_${sanitizeFilename(input.term)}.xlsx`
  );
}
