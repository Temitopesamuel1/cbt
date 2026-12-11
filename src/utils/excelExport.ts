import ExcelJS from 'exceljs';
import QRCode from 'qrcode';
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
  return (
    (raw || 'Export')
      .trim()
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'Export'
  );
}

async function saveWorkbook(wb: ExcelJS.Workbook, filename: string): Promise<void> {
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// =========================================================================
// Shared Styling Helpers & Canvas Image / Chart Builders
// =========================================================================

const BORDER_COLOR = { argb: 'FF1E293B' };
const DARK_BORDER_COLOR = { argb: 'FF0F172A' };
const MUTED_BORDER_COLOR = { argb: 'FF94A3B8' };

const THIN_CELL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: 'thin', color: BORDER_COLOR },
  left: { style: 'thin', color: BORDER_COLOR },
  bottom: { style: 'thin', color: BORDER_COLOR },
  right: { style: 'thin', color: BORDER_COLOR }
};

function styleRange(
  ws: ExcelJS.Worksheet,
  startRow: number,
  startCol: number,
  endRow: number,
  endCol: number,
  opts: {
    font?: Partial<ExcelJS.Font>;
    fill?: ExcelJS.Fill;
    alignment?: Partial<ExcelJS.Alignment>;
    border?: Partial<ExcelJS.Borders>;
    numFmt?: string;
  }
): void {
  for (let r = startRow; r <= endRow; r++) {
    const row = ws.getRow(r);
    for (let c = startCol; c <= endCol; c++) {
      const cell = row.getCell(c);
      if (opts.font) cell.font = { name: 'Arial', ...opts.font };
      if (opts.fill) cell.fill = opts.fill;
      if (opts.alignment) cell.alignment = opts.alignment;
      if (opts.border) cell.border = opts.border;
      if (opts.numFmt) cell.numFmt = opts.numFmt;
    }
  }
}

async function loadImageAsPngDataUrl(src?: string): Promise<string | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  const candidate = (src || '').trim() || '/school-logo.png';

  const tryLoad = (url: string): Promise<string | null> =>
    new Promise(resolve => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 1800);

      const img = new Image();
      if (!url.startsWith('data:')) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          const canvas = document.createElement('canvas');
          const size = 180;
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.clearRect(0, 0, size, size);
          const scale = Math.min(size / (img.width || size), size / (img.height || size));
          const w = (img.width || size) * scale;
          const h = (img.height || size) * scale;
          ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
          resolve(canvas.toDataURL('image/png'));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      };
      img.src = url;
    });

  const primary = await tryLoad(candidate);
  if (primary) return primary;
  if (candidate !== '/school-logo.png') {
    return tryLoad('/school-logo.png');
  }
  return null;
}

function renderBehavioursBarChartPng(
  items: Array<{ label: string; rating: number }>,
  title: string
): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const width = 620;
    const height = 290;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // Card background & border
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, height - 2);

    // Title header bar
    ctx.fillStyle = '#CBD5E1';
    ctx.fillRect(8, 8, width - 16, 26);
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 13px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title.toUpperCase(), width / 2, 21);

    const plotLeft = 42;
    const plotRight = width - 18;
    const plotTop = 48;
    const plotBottom = 210;
    const plotHeight = plotBottom - plotTop;

    // Grid lines 0..6
    ctx.font = '11px monospace';
    ctx.textAlign = 'right';
    for (let tick = 0; tick <= 6; tick++) {
      const y = plotBottom - (tick / 6) * plotHeight;
      ctx.strokeStyle = tick === 0 ? '#64748B' : '#E2E8F0';
      ctx.lineWidth = tick === 0 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(plotLeft, y);
      ctx.lineTo(plotRight, y);
      ctx.stroke();

      ctx.fillStyle = '#475569';
      ctx.fillText(String(tick), plotLeft - 7, y);
    }

    // Y axis
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(plotLeft, plotTop);
    ctx.lineTo(plotLeft, plotBottom);
    ctx.stroke();

    // Bars
    const slotW = (plotRight - plotLeft) / Math.max(1, items.length);
    const barW = Math.min(26, slotW * 0.48);

    items.forEach((item, idx) => {
      const val = Math.max(0, Math.min(6, item.rating || 0));
      const cx = plotLeft + slotW * idx + slotW / 2;
      const bh = (val / 6) * plotHeight;
      const bx = cx - barW / 2;
      const by = plotBottom - bh;

      ctx.fillStyle = '#EA580C';
      ctx.fillRect(bx, by, barW, bh);

      // Value above bar
      ctx.fillStyle = '#0F172A';
      ctx.font = 'bold 10px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(val), cx, by - 7);

      // Angled label below x-axis
      ctx.save();
      ctx.translate(cx, plotBottom + 8);
      ctx.rotate(-Math.PI / 5.5);
      ctx.fillStyle = '#334155';
      ctx.font = 'bold 9.5px Arial, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(item.label.slice(0, 18), 0, 0);
      ctx.restore();
    });

    // Legend
    ctx.fillStyle = '#EA580C';
    ctx.fillRect(width / 2 - 36, height - 20, 10, 10);
    ctx.fillStyle = '#475569';
    ctx.font = 'bold 10px Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('RATING (1–5)', width / 2 - 22, height - 15);

    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function renderSkillsLineChartPng(
  items: Array<{ label: string; rating: number }>,
  title: string
): string | null {
  if (typeof document === 'undefined') return null;
  try {
    const width = 620;
    const height = 290;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, height - 2);

    ctx.fillStyle = '#CBD5E1';
    ctx.fillRect(8, 8, width - 16, 26);
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 13px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(title.toUpperCase(), width / 2, 21);

    const plotLeft = 42;
    const plotRight = width - 24;
    const plotTop = 48;
    const plotBottom = 210;
    const plotHeight = plotBottom - plotTop;

    ctx.font = '11px monospace';
    ctx.textAlign = 'right';
    for (let tick = 0; tick <= 6; tick++) {
      const y = plotBottom - (tick / 6) * plotHeight;
      ctx.strokeStyle = tick === 0 ? '#64748B' : '#E2E8F0';
      ctx.lineWidth = tick === 0 ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(plotLeft, y);
      ctx.lineTo(plotRight, y);
      ctx.stroke();

      ctx.fillStyle = '#475569';
      ctx.fillText(String(tick), plotLeft - 7, y);
    }

    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(plotLeft, plotTop);
    ctx.lineTo(plotLeft, plotBottom);
    ctx.stroke();

    const slotW = (plotRight - plotLeft) / Math.max(1, items.length);
    const points = items.map((item, idx) => {
      const val = Math.max(0, Math.min(6, item.rating || 0));
      const x = plotLeft + slotW * idx + slotW / 2;
      const y = plotBottom - (val / 6) * plotHeight;
      return { x, y, val, label: item.label };
    });

    if (points.length > 0) {
      ctx.strokeStyle = '#EA580C';
      ctx.lineWidth = 3;
      ctx.beginPath();
      points.forEach((pt, i) => {
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.stroke();

      points.forEach(pt => {
        ctx.fillStyle = '#EA580C';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = '#0F172A';
        ctx.font = 'bold 10px Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(String(pt.val), pt.x, pt.y - 11);

        ctx.save();
        ctx.translate(pt.x, plotBottom + 10);
        ctx.rotate(-Math.PI / 6);
        ctx.fillStyle = '#334155';
        ctx.font = 'bold 10px Arial, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(pt.label.slice(0, 20), 0, 0);
        ctx.restore();
      });
    }

    ctx.strokeStyle = '#EA580C';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(width / 2 - 42, height - 15);
    ctx.lineTo(width / 2 - 26, height - 15);
    ctx.stroke();
    ctx.fillStyle = '#475569';
    ctx.font = 'bold 10px Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('RATING (1–5)', width / 2 - 20, height - 15);

    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

// =========================================================================
// Official 2-Page Report Sheet Excel Builder (Exact HwsOfficialResultSlip Replica)
// =========================================================================

export interface OfficialResultSlipExcelInput {
  schoolName: string;
  schoolLogo?: string;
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
  verifyUrl?: string;
  orientation?: 'portrait' | 'landscape';
  getLabel?: (key: string, fallback: string) => string;
}

async function populateResultSlipWorksheet(
  wb: ExcelJS.Workbook,
  ws: ExcelJS.Worksheet,
  input: OfficialResultSlipExcelInput,
  preloadedLogoPng?: string | null
): Promise<void> {
  const {
    schoolName,
    schoolLogo,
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
    verifyUrl,
    orientation = 'portrait',
    getLabel
  } = input;

  const lbl = (k: string, fallback: string) => (getLabel ? getLabel(k, fallback) : fallback);
  const wordForRating = (score: number) => {
    if (ratingLabelForScore) return ratingLabelForScore(score);
    const defaults: Record<number, string> = {
      5: 'EXCELLENT',
      4: 'GOOD',
      3: 'FAIR',
      2: 'POOR',
      1: 'VERY POOR'
    };
    return defaults[score] || 'EXCELLENT';
  };

  // Master 10-column widths (Cols A..J) matching HwsOfficialResultSlip
  ws.columns = [
    { width: 31 }, // A: SUBJECTS / Behaviours trait
    { width: 12.5 }, // B: ASSIGNMENT / Behaviours rating
    { width: 11.5 }, // C: 1ST CA / Behaviours descriptor L
    { width: 11.5 }, // D: 2ND CA / Behaviours descriptor R
    { width: 11 }, // E: EXAM / Page-2 whitespace gutter
    { width: 13 }, // F: TOTAL SCORE / Skills L / Key 5
    { width: 11 }, // G: GRADE / Skills R / Key 4
    { width: 14 }, // H: CLASS AVERAGE / Skills rating / Key 3
    { width: 16 }, // I: REMARKS / Skills descriptor L / Key 2
    { width: 17 } // J: TEACHERS SIGNATURE / Skills descriptor R / Key 1
  ];

  // Clean paper view (no faint spreadsheet gridlines behind official borders)
  ws.views = [{ showGridLines: false }];

  // Page Setup: A4 fit-to-1-page-wide x 2-pages-tall
  ws.pageSetup = {
    paperSize: 9,
    orientation: orientation === 'landscape' ? 'landscape' : 'portrait',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 2,
    horizontalCentered: true,
    margins: {
      left: 0.3,
      right: 0.3,
      top: 0.35,
      bottom: 0.35,
      header: 0.15,
      footer: 0.15
    }
  };

  const resolvedClassAverage =
    classAverageLabel !== undefined && classAverageLabel !== ''
      ? String(classAverageLabel)
      : formData.classAverage !== undefined && formData.classAverage !== ''
        ? String(formData.classAverage)
        : '—';

  const studentFullName = (formData.studentName || student.fullName || '').toUpperCase();
  const admNo = formData.admissionNumber || student.admissionNumber || '-';
  const classGrade = (formData.classGrade || student.classGrade || '-').toUpperCase();
  const category = (
    formData.category ||
    (classGrade.includes('JSS') ? 'JUNIOR SECONDARY' : 'SENIOR SECONDARY')
  ).toUpperCase();
  const sex = (formData.sex || student.gender || '-').toUpperCase();
  const house = (formData.house || '-').toUpperCase();
  const dept = (formData.department || student.department || '').toUpperCase();
  const noInClass = formData.noInClass || '-';
  const age = formData.age || '-';

  // =========================================================================
  // PAGE 1: TOP DOUBLE LINE ACCENT + SCHOOL HEADER
  // =========================================================================
  let r = 1;
  ws.getRow(r).height = 6;
  styleRange(ws, r, 1, r, 10, {
    border: {
      top: { style: 'medium', color: DARK_BORDER_COLOR },
      bottom: { style: 'thin', color: DARK_BORDER_COLOR }
    }
  });

  r = 2;
  ws.mergeCells(r, 2, r, 10);
  ws.getRow(r).height = 30;
  const schoolNameCell = ws.getCell(r, 2);
  schoolNameCell.value = (schoolName || "HONEY'S WORLD HIGH SCHOOL").toUpperCase();
  schoolNameCell.font = { name: 'Arial', size: 19, bold: true, color: DARK_BORDER_COLOR };
  schoolNameCell.alignment = { horizontal: 'center', vertical: 'middle' };

  r = 3;
  ws.mergeCells(r, 2, r, 10);
  ws.getRow(r).height = 18;
  styleRange(ws, r, 2, r, 10, {
    font: { size: 10, italic: true, bold: true, color: BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
    alignment: { horizontal: 'center', vertical: 'middle' }
  });
  ws.getCell(r, 2).value = `...Motto: ${motto || 'Good Education is the Best Foundation for a Better Future.'}`;

  r = 4;
  ws.mergeCells(r, 2, r, 10);
  ws.getRow(r).height = 17;
  styleRange(ws, r, 2, r, 10, {
    font: { size: 9, bold: true, color: { argb: 'FF334155' } },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }
  });
  ws.getCell(r, 2).value = `${address || 'NO. 84 GAA-AJANAKU AIYETORO STREET, ILORIN KW/ST.'}   |   Tel: ${
    phone || '08060071766, 08167355968'
  }   |   Email: ${email || 'Honeysworld5@gmail.com'}`;

  // Embed School Logo in A2:A4
  const logoPng = preloadedLogoPng !== undefined ? preloadedLogoPng : await loadImageAsPngDataUrl(schoolLogo);
  if (logoPng) {
    try {
      const logoImgId = wb.addImage({ base64: logoPng, extension: 'png' });
      ws.addImage(logoImgId, {
        tl: { col: 0.3, row: 1.08 } as any,
        ext: { width: 76, height: 76 },
        editAs: 'oneCell'
      });
    } catch {
      // Ignore image embedding failure safely
    }
  }

  r = 5;
  ws.getRow(r).height = 6;

  // Document Title Banner
  r = 6;
  ws.mergeCells(r, 1, r, 10);
  ws.getRow(r).height = 23;
  styleRange(ws, r, 1, r, 10, {
    font: { size: 12, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border: {
      top: { style: 'medium', color: BORDER_COLOR },
      bottom: { style: 'medium', color: BORDER_COLOR },
      left: { style: 'thin', color: BORDER_COLOR },
      right: { style: 'thin', color: BORDER_COLOR }
    }
  });
  ws.getCell(r, 1).value = (resultTitle || 'END OF THE TERM REPORT SHEET').toUpperCase();

  r = 7;
  ws.getRow(r).height = 6;

  // =========================================================================
  // STUDENT BIO GRID (4 BORDERED ROWS — EXACT HWS REPLICA)
  // =========================================================================
  const setBioCell = (rowIdx: number, cStart: number, cEnd: number, label: string, val: string, shaded: boolean) => {
    ws.mergeCells(rowIdx, cStart, rowIdx, cEnd);
    styleRange(ws, rowIdx, cStart, rowIdx, cEnd, {
      fill: shaded ? { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } } : undefined,
      alignment: { horizontal: 'left', vertical: 'middle', wrapText: true },
      border: THIN_CELL_BORDER
    });
    ws.getCell(rowIdx, cStart).value = {
      richText: [
        { text: `${label}  `, font: { name: 'Arial', size: 9.5, bold: true, color: { argb: 'FF334155' } } },
        { text: val, font: { name: 'Arial', size: 10, bold: true, color: DARK_BORDER_COLOR } }
      ]
    };
  };

  r = 8;
  ws.getRow(r).height = 20;
  setBioCell(r, 1, 5, 'NAME:', studentFullName, true);
  setBioCell(r, 6, 8, 'ADMISSION NO:', admNo, true);
  setBioCell(r, 9, 10, 'AGE:', String(age), true);

  r = 9;
  ws.getRow(r).height = 20;
  setBioCell(r, 1, 5, 'CLASS:', classGrade, false);
  setBioCell(r, 6, 8, 'HOUSE:', house, false);
  setBioCell(r, 9, 10, 'SEX:', sex, false);

  r = 10;
  ws.getRow(r).height = 20;
  setBioCell(r, 1, 5, 'NO IN CLASS:', String(noInClass), false);
  setBioCell(r, 6, 8, 'DEPARTMENT:', dept || '-', false);
  setBioCell(r, 9, 10, 'TERM:', String(term).toUpperCase(), false);

  r = 11;
  ws.getRow(r).height = 20;
  setBioCell(r, 1, 7, 'CATEGORY:', category, true);
  setBioCell(r, 8, 10, 'SESSION:', academicSession, true);

  r = 12;
  ws.getRow(r).height = 7;

  // =========================================================================
  // ACADEMIC PERFORMANCE TABLE (10 COLUMNS A..J)
  // =========================================================================
  const headerTop = 13;
  const headerSub = 14;
  ws.getRow(headerTop).height = 28;
  ws.getRow(headerSub).height = 18;

  // Vertical spans in table header (A, G, H, I, J)
  ws.mergeCells(headerTop, 1, headerSub, 1);
  ws.mergeCells(headerTop, 7, headerSub, 7);
  ws.mergeCells(headerTop, 8, headerSub, 8);
  ws.mergeCells(headerTop, 9, headerSub, 9);
  ws.mergeCells(headerTop, 10, headerSub, 10);

  styleRange(ws, headerTop, 1, headerSub, 10, {
    font: { size: 9.5, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
    border: THIN_CELL_BORDER
  });

  ws.getCell(headerTop, 1).value = `${lbl('tableHeaderLine1', 'ANNUAL ACADEMIC')}\n${lbl('tableHeaderLine2', 'PERFORMANCE')}`;
  ws.getCell(headerTop, 2).value = caMeta.assignmentLabel.toUpperCase();
  ws.getCell(headerTop, 3).value = caMeta.firstCaLabel.toUpperCase();
  ws.getCell(headerTop, 4).value = caMeta.secondCaLabel.toUpperCase();
  ws.getCell(headerTop, 5).value = caMeta.examLabel.toUpperCase();
  ws.getCell(headerTop, 6).value = lbl('totalScoreHeading', 'TOTAL SCORE').toUpperCase();
  ws.getCell(headerTop, 7).value = lbl('gradeHeading', 'GRADE').toUpperCase();
  ws.getCell(headerTop, 8).value = lbl('classAverageHeading', 'CLASS AVERAGE').toUpperCase();
  ws.getCell(headerTop, 9).value = lbl('remarksHeading', 'REMARKS').toUpperCase();
  ws.getCell(headerTop, 10).value = lbl('signatureHeading', 'TEACHERS SIGNATURE').toUpperCase();

  ws.getCell(headerSub, 2).value = caMeta.assignmentMax;
  ws.getCell(headerSub, 3).value = caMeta.firstCaMax;
  ws.getCell(headerSub, 4).value = caMeta.secondCaMax;
  ws.getCell(headerSub, 5).value = caMeta.examMax;
  ws.getCell(headerSub, 6).value = maxTotalPossible;

  // Subjects Title Bar Row
  const subjBannerRow = 15;
  ws.getRow(subjBannerRow).height = 19;
  ws.mergeCells(subjBannerRow, 2, subjBannerRow, 10);
  styleRange(ws, subjBannerRow, 1, subjBannerRow, 10, {
    font: { size: 10, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border: THIN_CELL_BORDER
  });
  ws.getCell(subjBannerRow, 1).value = lbl('subjectsHeading', 'SUBJECTS').toUpperCase();

  // Subject Score Rows
  let curRow = 16;
  const firstSubjRow = curRow;

  if (subjects.length === 0) {
    ws.mergeCells(curRow, 1, curRow, 10);
    ws.getRow(curRow).height = 34;
    styleRange(ws, curRow, 1, curRow, 10, {
      font: { size: 10, italic: true, bold: true, color: { argb: 'FF475569' } },
      alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
      border: THIN_CELL_BORDER
    });
    ws.getCell(curRow, 1).value = `No Subject Scores Entered Yet for ${studentFullName}`;
    curRow++;
  } else {
    subjects.forEach((rec, idx) => {
      const isWithheld = rec.remark === 'WITHHELD';
      const firstCa = rec.firstCaScore ?? rec.testScore ?? 0;
      const secondCa = rec.secondCaScore ?? rec.projectScore ?? 0;
      const total =
        rec.totalScore ?? (rec.assignmentScore || 0) + firstCa + secondCa + (rec.examScore || 0);
      const rowBg = idx % 2 === 1 ? 'FFFAFAFC' : 'FFFFFFFF';

      ws.getRow(curRow).height = 19;
      styleRange(ws, curRow, 1, curRow, 10, {
        font: { size: 9.5, color: DARK_BORDER_COLOR },
        fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: rowBg } },
        alignment: { horizontal: 'center', vertical: 'middle' },
        border: THIN_CELL_BORDER
      });

      const subjCell = ws.getCell(curRow, 1);
      subjCell.value = (rec.subjectName || 'SUBJECT').toUpperCase();
      subjCell.font = { name: 'Arial', size: 9.5, bold: true, color: DARK_BORDER_COLOR };
      subjCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };

      ws.getCell(curRow, 2).value = isWithheld ? '-' : rec.assignmentScore ?? 0;
      ws.getCell(curRow, 3).value = isWithheld ? '-' : firstCa;
      ws.getCell(curRow, 4).value = isWithheld ? '-' : secondCa;
      ws.getCell(curRow, 5).value = isWithheld ? '-' : rec.examScore ?? 0;

      const totCell = ws.getCell(curRow, 6);
      totCell.value = isWithheld ? '-' : total;
      totCell.font = { name: 'Arial', size: 10, bold: true, color: DARK_BORDER_COLOR };

      const grCell = ws.getCell(curRow, 7);
      grCell.value = isWithheld ? '-' : rec.grade || '-';
      grCell.font = { name: 'Arial', size: 9.5, bold: true, color: DARK_BORDER_COLOR };

      const remCell = ws.getCell(curRow, 9);
      remCell.value = isWithheld ? 'WITHHELD' : (rec.remark || '-').toUpperCase();
      remCell.font = { name: 'Arial', size: 8.5, bold: true, color: BORDER_COLOR };

      const sigCell = ws.getCell(curRow, 10);
      sigCell.value = isWithheld ? '-' : rec.teacherSignature || 'Signed';
      sigCell.font = { name: 'Arial', size: 8.5, italic: true, color: { argb: 'FF475569' } };

      curRow++;
    });

    // Vertically merge CLASS AVERAGE column across all subject rows (matching exact HWS slip)
    const lastSubjRow = curRow - 1;
    if (lastSubjRow >= firstSubjRow) {
      if (lastSubjRow > firstSubjRow) {
        ws.mergeCells(firstSubjRow, 8, lastSubjRow, 8);
      }
      styleRange(ws, firstSubjRow, 8, lastSubjRow, 8, {
        font: { size: 11, bold: true, color: DARK_BORDER_COLOR },
        fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } },
        alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
        border: THIN_CELL_BORDER
      });
      ws.getCell(firstSubjRow, 8).value = resolvedClassAverage;
    }
  }

  // Totals Footer Row
  const released = subjects.filter(s => s.remark !== 'WITHHELD');
  const totalAsg = released.reduce((s, x) => s + (x.assignmentScore || 0), 0);
  const totalFirst = released.reduce((s, x) => s + (x.firstCaScore ?? x.testScore ?? 0), 0);
  const totalSecond = released.reduce((s, x) => s + (x.secondCaScore ?? x.projectScore ?? 0), 0);
  const totalExam = released.reduce((s, x) => s + (x.examScore || 0), 0);
  const obtainable = Math.max(released.length, 1) * maxTotalPossible;

  ws.getRow(curRow).height = 23;
  ws.mergeCells(curRow, 7, curRow, 10);
  styleRange(ws, curRow, 1, curRow, 10, {
    font: { size: 10, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
    border: {
      top: { style: 'medium', color: DARK_BORDER_COLOR },
      bottom: { style: 'medium', color: DARK_BORDER_COLOR },
      left: { style: 'thin', color: BORDER_COLOR },
      right: { style: 'thin', color: BORDER_COLOR }
    }
  });
  ws.getCell(curRow, 1).value = lbl('totalRowLabel', 'TOTAL:').toUpperCase();
  ws.getCell(curRow, 1).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
  ws.getCell(curRow, 2).value = totalAsg;
  ws.getCell(curRow, 3).value = totalFirst;
  ws.getCell(curRow, 4).value = totalSecond;
  ws.getCell(curRow, 5).value = totalExam;
  ws.getCell(curRow, 6).value = grandTotal;
  ws.getCell(curRow, 7).value = `MARKS OBTAINABLE: ${obtainable}   |   AVERAGE: ${studentAverage.toFixed(1)}%${
    formData.overallPosition ? `   |   Pos: ${formData.overallPosition}` : ''
  }`;

  // Explicit Page Break after Page 1
  ws.getRow(curRow).addPageBreak();
  curRow++;

  // =========================================================================
  // PAGE 2: BEHAVIOURS, SKILLS, KEY RATING, COMMENTS & VISUAL ANALYTICS CHARTS
  // =========================================================================
  ws.getRow(curRow).height = 6;
  styleRange(ws, curRow, 1, curRow, 10, {
    border: {
      top: { style: 'medium', color: DARK_BORDER_COLOR },
      bottom: { style: 'thin', color: DARK_BORDER_COLOR }
    }
  });
  curRow++;

  ws.getRow(curRow).height = 5;
  curRow++;

  const p2TableStart = curRow;

  // Left Table: BEHAVIOURS ASSESSMENT (Cols A..D: A=trait, B=score, C:D=descriptor)
  ws.getRow(p2TableStart).height = 20;
  ws.mergeCells(p2TableStart, 2, p2TableStart, 4);
  styleRange(ws, p2TableStart, 1, p2TableStart, 4, {
    font: { size: 9.5, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border: THIN_CELL_BORDER
  });
  ws.getCell(p2TableStart, 1).value = lbl('behavioursTitle', 'BEHAVIOURS ASSESSMENT').toUpperCase();
  ws.getCell(p2TableStart, 1).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
  ws.getCell(p2TableStart, 2).value = lbl('ratingTitle', 'RATING').toUpperCase();

  // Right Table: SKILLS ASSESSMENT (Cols F..J: F:G=trait, H=score, I:J=descriptor)
  ws.mergeCells(p2TableStart, 6, p2TableStart, 7);
  ws.mergeCells(p2TableStart, 8, p2TableStart, 10);
  styleRange(ws, p2TableStart, 6, p2TableStart, 10, {
    font: { size: 9.5, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border: THIN_CELL_BORDER
  });
  ws.getCell(p2TableStart, 6).value = lbl('skillsTitle', 'SKILLS ASSESSMENT').toUpperCase();
  ws.getCell(p2TableStart, 6).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
  ws.getCell(p2TableStart, 8).value = lbl('ratingTitle', 'RATING').toUpperCase();

  const behItems: Array<{ label: string; rating: number }> = [
    { label: lbl('beh_punctuality', 'PUNCTUALITY').toUpperCase(), rating: behaviours.punctuality ?? 5 },
    { label: lbl('beh_classAttendance', 'CLASS ATTENDANCE').toUpperCase(), rating: behaviours.classAttendance ?? 5 },
    { label: lbl('beh_personalHygiene', 'PERSONAL HYGIENE').toUpperCase(), rating: behaviours.personalHygiene ?? 5 },
    { label: lbl('beh_attentiveness', 'ATTENTIVENESS').toUpperCase(), rating: behaviours.attentiveness ?? 5 },
    { label: lbl('beh_honesty', 'HONESTY').toUpperCase(), rating: behaviours.honesty ?? 5 },
    { label: lbl('beh_neatness', 'NEATNESS').toUpperCase(), rating: behaviours.neatness ?? 5 },
    {
      label: lbl('beh_participationAtWork', 'PARTICIPATION AT WORK').toUpperCase(),
      rating: behaviours.participationAtWork ?? 5
    },
    { label: lbl('beh_selfControl', 'SELF-CONTROL').toUpperCase(), rating: behaviours.selfControl ?? 5 },
    { label: lbl('beh_initiative', 'INITIATIVE').toUpperCase(), rating: behaviours.initiative ?? 5 }
  ];

  const skillItems: Array<{ label: string; rating: number }> = [
    { label: lbl('sk_handwriting', 'HANDWRITING').toUpperCase(), rating: skills.handwriting ?? 5 },
    { label: lbl('sk_drawingPainting', 'DRAWING / PAINTING').toUpperCase(), rating: skills.drawingPainting ?? 5 },
    { label: lbl('sk_gamesSports', 'GAMES & SPORTS').toUpperCase(), rating: skills.gamesSports ?? 5 },
    { label: lbl('sk_readingFluency', 'READING FLUENCY').toUpperCase(), rating: skills.readingFluency ?? 5 },
    { label: lbl('sk_handlingOfTools', 'HANDLING OF TOOLS & LAB.').toUpperCase(), rating: skills.handlingOfTools ?? 5 }
  ];

  // 9 rows align symmetrically: 9 Behaviours on Left (Cols A..D) vs 5 Skills + 1 spacer + 3 Key Rating rows on Right (Cols F..J)
  for (let i = 0; i < behItems.length; i++) {
    const rowIdx = p2TableStart + 1 + i;
    ws.getRow(rowIdx).height = 18;

    // Left: Behaviours row
    const beh = behItems[i];
    ws.mergeCells(rowIdx, 3, rowIdx, 4);
    styleRange(ws, rowIdx, 1, rowIdx, 4, {
      font: { size: 9, bold: true, color: DARK_BORDER_COLOR },
      alignment: { horizontal: 'center', vertical: 'middle' },
      border: THIN_CELL_BORDER
    });
    ws.getCell(rowIdx, 1).value = beh.label;
    ws.getCell(rowIdx, 1).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    ws.getCell(rowIdx, 2).value = beh.rating;
    ws.getCell(rowIdx, 3).value = wordForRating(beh.rating).toUpperCase();

    // Right: Skills (rows 0..4), spacer (row 5), Key Rating Box (rows 6..8)
    if (i < skillItems.length) {
      const sk = skillItems[i];
      ws.mergeCells(rowIdx, 6, rowIdx, 7);
      ws.mergeCells(rowIdx, 9, rowIdx, 10);
      styleRange(ws, rowIdx, 6, rowIdx, 10, {
        font: { size: 9, bold: true, color: DARK_BORDER_COLOR },
        alignment: { horizontal: 'center', vertical: 'middle' },
        border: THIN_CELL_BORDER
      });
      ws.getCell(rowIdx, 6).value = sk.label;
      ws.getCell(rowIdx, 6).alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
      ws.getCell(rowIdx, 8).value = sk.rating;
      ws.getCell(rowIdx, 9).value = wordForRating(sk.rating).toUpperCase();
    } else if (i === 6) {
      // KEY RATING title
      ws.mergeCells(rowIdx, 6, rowIdx, 10);
      styleRange(ws, rowIdx, 6, rowIdx, 10, {
        font: { size: 9.5, bold: true, color: DARK_BORDER_COLOR },
        fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
        alignment: { horizontal: 'center', vertical: 'middle' },
        border: THIN_CELL_BORDER
      });
      ws.getCell(rowIdx, 6).value = lbl('keyRatingTitle', 'KEY RATING').toUpperCase();
    } else if (i === 7) {
      // KEY RATING scores 5 | 4 | 3 | 2 | 1
      styleRange(ws, rowIdx, 6, rowIdx, 10, {
        font: { size: 9.5, bold: true, color: DARK_BORDER_COLOR },
        alignment: { horizontal: 'center', vertical: 'middle' },
        border: THIN_CELL_BORDER
      });
      [5, 4, 3, 2, 1].forEach((n, idx) => {
        ws.getCell(rowIdx, 6 + idx).value = n;
      });
    } else if (i === 8) {
      // KEY RATING labels EXCELLENT | GOOD | FAIR | POOR | VERY POOR
      styleRange(ws, rowIdx, 6, rowIdx, 10, {
        font: { size: 8, bold: true, color: BORDER_COLOR },
        alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
        border: THIN_CELL_BORDER
      });
      [5, 4, 3, 2, 1].forEach((n, idx) => {
        ws.getCell(rowIdx, 6 + idx).value = wordForRating(n).toUpperCase();
      });
    }
  }

  curRow = p2TableStart + 1 + behItems.length;
  ws.getRow(curRow).height = 8;
  curRow++;

  // =========================================================================
  // COMMENTS & ADMINISTRATIVE BOX (COLS A..J)
  // =========================================================================
  ws.getRow(curRow).height = 19;
  ws.mergeCells(curRow, 1, curRow, 10);
  styleRange(ws, curRow, 1, curRow, 10, {
    font: { size: 9.5, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
    alignment: { horizontal: 'left', vertical: 'middle', indent: 1 },
    border: THIN_CELL_BORDER
  });
  ws.getCell(curRow, 1).value = lbl('commentsTitle', 'COMMENTS:').toUpperCase();
  curRow++;

  // Class Teacher's Remarks
  ws.getRow(curRow).height = 22;
  ws.mergeCells(curRow, 1, curRow, 2);
  ws.mergeCells(curRow, 3, curRow, 10);
  styleRange(ws, curRow, 1, curRow, 10, {
    font: { size: 9.5, bold: true, color: DARK_BORDER_COLOR },
    alignment: { horizontal: 'left', vertical: 'middle', indent: 1, wrapText: true },
    border: THIN_CELL_BORDER
  });
  ws.getCell(curRow, 1).value = lbl('classTeacherRemarkLabel', "CLASS TEACHER'S REMARKS:").toUpperCase();
  ws.getCell(curRow, 3).value = (
    formData.classTeacherRemarks || "STAY FOCUS AND YOU'LL REACH YOUR GOALS."
  ).toUpperCase();
  curRow++;

  // Principal's Remarks
  ws.getRow(curRow).height = 22;
  ws.mergeCells(curRow, 1, curRow, 2);
  ws.mergeCells(curRow, 3, curRow, 10);
  styleRange(ws, curRow, 1, curRow, 10, {
    font: { size: 9.5, bold: true, color: DARK_BORDER_COLOR },
    alignment: { horizontal: 'left', vertical: 'middle', indent: 1, wrapText: true },
    border: THIN_CELL_BORDER
  });
  ws.getCell(curRow, 1).value = lbl('principalRemarkLabel', "PRINCIPAL'S REMARKS:").toUpperCase();
  ws.getCell(curRow, 3).value = (
    formData.principalRemarks || 'GOOD PROGRESS! BUT MORE EFFORT ARE NEEDED.'
  ).toUpperCase();
  curRow++;

  // Next Term Begins | Next Term Fees
  ws.getRow(curRow).height = 20;
  ws.mergeCells(curRow, 1, curRow, 2);
  ws.mergeCells(curRow, 3, curRow, 5);
  ws.mergeCells(curRow, 6, curRow, 7);
  ws.mergeCells(curRow, 8, curRow, 10);
  styleRange(ws, curRow, 1, curRow, 10, {
    font: { size: 9.5, bold: true, color: DARK_BORDER_COLOR },
    alignment: { horizontal: 'left', vertical: 'middle', indent: 1 },
    border: THIN_CELL_BORDER
  });
  ws.getCell(curRow, 1).value = lbl('nextTermBeginsLabel', 'NEXT TERM BEGINS:').toUpperCase();
  ws.getCell(curRow, 3).value = (formData.nextTermBegins || '5TH JANUARY, 2026').toUpperCase();
  ws.getCell(curRow, 6).value = lbl('nextTermFeesLabel', 'NEXT TERM FEES:').toUpperCase();
  ws.getCell(curRow, 8).value = `₦${String(formData.nextTermFees || '26,000').replace(/^₦/, '')}`;
  curRow++;

  // Principal's Signature | Proprietress Signature
  ws.getRow(curRow).height = 28;
  ws.mergeCells(curRow, 1, curRow, 2);
  ws.mergeCells(curRow, 3, curRow, 5);
  ws.mergeCells(curRow, 6, curRow, 7);
  ws.mergeCells(curRow, 8, curRow, 10);
  styleRange(ws, curRow, 1, curRow, 10, {
    font: { size: 9.5, bold: true, color: DARK_BORDER_COLOR },
    alignment: { horizontal: 'left', vertical: 'middle', indent: 1 },
    border: THIN_CELL_BORDER
  });
  ws.getCell(curRow, 1).value = lbl('principalSigLabel', "PRINCIPAL'S SIGNATURE:").toUpperCase();
  ws.getCell(curRow, 3).value = formData.principalSignature || 'Signed & Approved';
  ws.getCell(curRow, 3).font = {
    name: 'Georgia',
    size: 10.5,
    italic: true,
    bold: true,
    color: { argb: 'FF1E3A8A' }
  };
  ws.getCell(curRow, 3).alignment = { horizontal: 'center', vertical: 'middle' };

  ws.getCell(curRow, 6).value = lbl('proprietressSigLabel', 'PROPRIETRESS SIGNATURE:').toUpperCase();
  ws.getCell(curRow, 8).value = formData.proprietressSignature || 'Signed';
  ws.getCell(curRow, 8).font = {
    name: 'Georgia',
    size: 10.5,
    italic: true,
    bold: true,
    color: { argb: 'FF1E3A8A' }
  };
  ws.getCell(curRow, 8).alignment = { horizontal: 'center', vertical: 'middle' };
  curRow++;

  // =========================================================================
  // VISUAL ANALYTICS CHARTS (BEHAVIOURS BAR CHART & SKILLS LINE CHART)
  // =========================================================================
  const chartRowStart = curRow;
  const behChartPng = renderBehavioursBarChartPng(behItems, lbl('behavioursTitle', 'BEHAVIOURS ASSESSMENT'));
  const skChartPng = renderSkillsLineChartPng(skillItems, lbl('skillsTitle', 'SKILLS ASSESSMENT'));

  if (behChartPng || skChartPng) {
    ws.getRow(chartRowStart).height = 8;
    const imgTopRow = chartRowStart + 1;
    // Reserve ~11 rows (~198pt) so Page 2 flows cleanly to footer without overlapping
    for (let k = 0; k < 11; k++) {
      ws.getRow(imgTopRow + k).height = 17;
    }

    if (behChartPng) {
      try {
        const id1 = wb.addImage({ base64: behChartPng, extension: 'png' });
        ws.addImage(id1, {
          tl: { col: 0.08, row: imgTopRow - 0.9 } as any,
          ext: { width: 410, height: 192 },
          editAs: 'oneCell'
        });
      } catch {}
    }

    if (skChartPng) {
      try {
        const id2 = wb.addImage({ base64: skChartPng, extension: 'png' });
        ws.addImage(id2, {
          tl: { col: 5.05, row: imgTopRow - 0.9 } as any,
          ext: { width: 410, height: 192 },
          editAs: 'oneCell'
        });
      } catch {}
    }

    curRow = imgTopRow + 11;
  }

  // =========================================================================
  // OFFICIAL VERIFICATION FOOTER + QR CODE
  // =========================================================================
  if (verificationId || verificationDigest) {
    ws.getRow(curRow).height = 6;
    curRow++;

    const verRow = curRow;
    ws.getRow(verRow).height = 40;
    ws.mergeCells(verRow, 1, verRow, 9);
    styleRange(ws, verRow, 1, verRow, 10, {
      font: { size: 8.5, bold: true, color: { argb: 'FF065F46' } },
      fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } },
      alignment: { horizontal: 'left', vertical: 'middle', wrapText: true, indent: 1 },
      border: {
        top: { style: 'thin', color: MUTED_BORDER_COLOR },
        left: { style: 'thin', color: MUTED_BORDER_COLOR },
        bottom: { style: 'thin', color: MUTED_BORDER_COLOR },
        right: { style: 'thin', color: MUTED_BORDER_COLOR }
      }
    });
    ws.getCell(verRow, 1).value = `VERIFIED ACADEMIC RECORD · ${(
      schoolName || "HONEY'S WORLD HIGH SCHOOL"
    ).toUpperCase()}\nVerification Code: ${verificationId || '-'}   |   Digest: ${
      verificationDigest || '-'
    }   |   Verify online at /verify`;

    if (verifyUrl) {
      try {
        const qrPng = await QRCode.toDataURL(verifyUrl, {
          width: 96,
          margin: 1,
          color: { dark: '#0F172A', light: '#FFFFFF' }
        });
        const qrId = wb.addImage({ base64: qrPng, extension: 'png' });
        ws.addImage(qrId, {
          tl: { col: 9.28, row: verRow - 0.95 } as any,
          ext: { width: 48, height: 48 },
          editAs: 'oneCell'
        });
      } catch {}
    }
  }
}

export async function exportOfficialResultSlipToExcel(
  input: OfficialResultSlipExcelInput
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = input.schoolName || "Honey's World High School";
  wb.created = new Date();

  const usedNames = new Set<string>();
  const ws = wb.addWorksheet(sanitizeSheetName('Official Report Sheet', usedNames));
  await populateResultSlipWorksheet(wb, ws, input);

  const studentSlug = sanitizeFilename(input.formData.studentName || input.student.fullName);
  const admSlug = sanitizeFilename(
    input.formData.admissionNumber || input.student.admissionNumber || 'Slip'
  );
  const termSlug = sanitizeFilename(input.term);
  await saveWorkbook(wb, `${studentSlug}_${admSlug}_Result_Slip_${termSlug}.xlsx`);
}

// =========================================================================
// Batch Multi-Student Styled Excel Workbook
// =========================================================================

export interface BatchResultSlipStudentEntry {
  student: Student;
  report?: StudentTermReportData;
  subjects: StudentAssessmentRecord[];
  classAverageLabel?: string | number;
}

export async function exportBatchResultSlipsToExcel(input: {
  schoolName: string;
  schoolLogo?: string;
  address?: string;
  phone?: string;
  email?: string;
  motto?: string;
  resultTitle?: string;
  selectedClassLabel: string;
  academicSession: string;
  term: string;
  orientation?: 'portrait' | 'landscape';
  caMeta: Required<CaWeightsConfig>;
  entries: BatchResultSlipStudentEntry[];
}): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = input.schoolName || "Honey's World High School";
  wb.created = new Date();

  const usedNames = new Set<string>();
  const maxTotalPossible =
    (input.caMeta.assignmentMax || 0) +
      (input.caMeta.firstCaMax || 0) +
      (input.caMeta.secondCaMax || 0) +
      (input.caMeta.examMax || 0) || 100;

  // Sheet 1: Consolidated Class Summary (Styled)
  const wsSummary = wb.addWorksheet(sanitizeSheetName('Class Summary', usedNames));
  wsSummary.columns = [
    { width: 6 },
    { width: 18 },
    { width: 28 },
    { width: 12 },
    { width: 14 },
    { width: 13 },
    { width: 15 },
    { width: 11 },
    { width: 14 },
    { width: 32 },
    { width: 32 },
    { width: 20 },
    { width: 16 }
  ];
  wsSummary.pageSetup = {
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0
  };

  wsSummary.mergeCells(1, 1, 1, 13);
  wsSummary.getRow(1).height = 26;
  styleRange(wsSummary, 1, 1, 1, 13, {
    font: { size: 14, bold: true, color: { argb: 'FFFFFFFF' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } },
    alignment: { horizontal: 'center', vertical: 'middle' }
  });
  wsSummary.getCell(1, 1).value = (input.schoolName || "HONEY'S WORLD HIGH SCHOOL").toUpperCase();

  wsSummary.mergeCells(2, 1, 2, 13);
  wsSummary.getRow(2).height = 20;
  styleRange(wsSummary, 2, 1, 2, 13, {
    font: { size: 10.5, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
    alignment: { horizontal: 'center', vertical: 'middle' }
  });
  wsSummary.getCell(2, 1).value = `BATCH TERMINAL RESULT SUMMARY — ${input.selectedClassLabel} · ${input.academicSession} (${input.term})`;

  const summaryHeaders = [
    'S/N',
    'ADMISSION NO.',
    'STUDENT NAME',
    'CLASS',
    'SUBJECTS',
    'GRAND TOTAL',
    'STUDENT AVG (%)',
    'POSITION',
    'CLASS AVG',
    "CLASS TEACHER'S REMARKS",
    "PRINCIPAL'S REMARKS",
    'NEXT TERM BEGINS',
    'NEXT TERM FEES'
  ];
  wsSummary.getRow(4).height = 24;
  styleRange(wsSummary, 4, 1, 4, 13, {
    font: { size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
    border: THIN_CELL_BORDER
  });
  summaryHeaders.forEach((h, i) => {
    wsSummary.getCell(4, i + 1).value = h;
  });

  let avgSum = 0;
  let avgCount = 0;
  let rowIdx = 5;

  input.entries.forEach((item, idx) => {
    const activeSubjects = item.student.resultWithheld ? [] : item.subjects;
    const grandTotal = activeSubjects.reduce((acc, r) => acc + (r.totalScore || 0), 0);
    const avg = activeSubjects.length > 0 ? Number((grandTotal / activeSubjects.length).toFixed(1)) : 0;
    if (activeSubjects.length > 0) {
      avgSum += avg;
      avgCount++;
    }

    wsSummary.getRow(rowIdx).height = 19;
    const bg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
    styleRange(wsSummary, rowIdx, 1, rowIdx, 13, {
      font: { size: 9.5, color: DARK_BORDER_COLOR },
      fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } },
      alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
      border: THIN_CELL_BORDER
    });

    const vals: Array<string | number> = [
      idx + 1,
      item.student.admissionNumber,
      item.student.fullName.toUpperCase(),
      item.student.classGrade,
      item.student.resultWithheld ? 'WITHHELD' : activeSubjects.length,
      item.student.resultWithheld ? 'WITHHELD' : grandTotal,
      item.student.resultWithheld ? 'WITHHELD' : avg,
      item.report?.overallPosition || '-',
      String(item.report?.classAverage || item.classAverageLabel || '-'),
      item.report?.classTeacherRemarks || '',
      item.report?.principalRemarks || '',
      item.report?.nextTermBegins || '',
      item.report?.nextTermFees || ''
    ];
    vals.forEach((v, c) => {
      const cell = wsSummary.getCell(rowIdx, c + 1);
      cell.value = v;
      if (c === 2 || c === 9 || c === 10) {
        cell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1, wrapText: true };
      }
      if (c === 2 || c === 5 || c === 6) {
        cell.font = { name: 'Arial', size: 9.5, bold: true, color: DARK_BORDER_COLOR };
      }
    });
    rowIdx++;
  });

  wsSummary.getRow(rowIdx).height = 22;
  styleRange(wsSummary, rowIdx, 1, rowIdx, 13, {
    font: { size: 10, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border: {
      top: { style: 'medium', color: DARK_BORDER_COLOR },
      bottom: { style: 'medium', color: DARK_BORDER_COLOR },
      left: { style: 'thin', color: BORDER_COLOR },
      right: { style: 'thin', color: BORDER_COLOR }
    }
  });
  wsSummary.getCell(rowIdx, 2).value = 'COHORT SUMMARY';
  wsSummary.getCell(rowIdx, 3).value = `${input.entries.length} Student(s)`;
  wsSummary.getCell(rowIdx, 4).value = input.selectedClassLabel;
  wsSummary.getCell(rowIdx, 7).value = avgCount > 0 ? Number((avgSum / avgCount).toFixed(1)) : 0;
  wsSummary.getCell(rowIdx, 9).value = avgCount > 0 ? `${(avgSum / avgCount).toFixed(1)}%` : '-';

  // Preload logo once for all student tabs
  const sharedLogoPng = await loadImageAsPngDataUrl(input.schoolLogo);

  for (let idx = 0; idx < input.entries.length; idx++) {
    const item = input.entries[idx];
    const activeSubjects = item.student.resultWithheld ? [] : item.subjects;
    const grandTotal = activeSubjects.reduce((acc, r) => acc + (r.totalScore || 0), 0);
    const studentAverage =
      activeSubjects.length > 0 ? Number((grandTotal / activeSubjects.length).toFixed(1)) : 0;

    const sheetTitle = sanitizeSheetName(`${idx + 1}_${item.student.fullName}`, usedNames);
    const wsStudent = wb.addWorksheet(sheetTitle);
    await populateResultSlipWorksheet(
      wb,
      wsStudent,
      {
        schoolName: input.schoolName,
        schoolLogo: input.schoolLogo,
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
          classAverage:
            item.classAverageLabel !== undefined ? String(item.classAverageLabel) : ''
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
        skills: item.report?.skills,
        orientation: input.orientation || 'portrait'
      },
      sharedLogoPng
    );
  }

  await saveWorkbook(
    wb,
    `Batch_Result_Slips_${sanitizeFilename(input.selectedClassLabel)}_${sanitizeFilename(input.term)}.xlsx`
  );
}

// =========================================================================
// Styled Subject CA Broadsheet Excel Export
// =========================================================================

export async function exportSubjectBroadsheetToExcel(input: {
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
}): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = input.schoolName || "Honey's World High School";
  wb.created = new Date();

  const totalCaMax =
    (input.caMeta.assignmentMax || 0) +
    (input.caMeta.firstCaMax || 0) +
    (input.caMeta.secondCaMax || 0);
  const overallMax = totalCaMax + (input.caMeta.examMax || 0);

  const ws = wb.addWorksheet(
    sanitizeSheetName(`${input.classGrade}_${input.subjectName}`, new Set())
  );
  ws.columns = [
    { width: 6 },
    { width: 18 },
    { width: 28 },
    { width: 14 },
    { width: 14 },
    { width: 14 },
    { width: 14 },
    { width: 13 },
    { width: 15 },
    { width: 10 },
    { width: 15 },
    { width: 26 }
  ];
  ws.pageSetup = {
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0
  };

  ws.mergeCells(1, 1, 1, 12);
  ws.getRow(1).height = 25;
  styleRange(ws, 1, 1, 1, 12, {
    font: { size: 14, bold: true, color: { argb: 'FFFFFFFF' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } },
    alignment: { horizontal: 'center', vertical: 'middle' }
  });
  ws.getCell(1, 1).value = (input.schoolName || "HONEY'S WORLD HIGH SCHOOL").toUpperCase();

  ws.mergeCells(2, 1, 2, 12);
  ws.getRow(2).height = 20;
  styleRange(ws, 2, 1, 2, 12, {
    font: { size: 11, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
    alignment: { horizontal: 'center', vertical: 'middle' }
  });
  ws.getCell(2, 1).value = `SUBJECT CONTINUOUS ASSESSMENT BROADSHEET — ${input.subjectName.toUpperCase()} (${input.classGrade})`;

  ws.mergeCells(3, 1, 3, 12);
  ws.getRow(3).height = 17;
  styleRange(ws, 3, 1, 3, 12, {
    font: { size: 9.5, bold: true, color: { argb: 'FF334155' } },
    alignment: { horizontal: 'center', vertical: 'middle' }
  });
  ws.getCell(3, 1).value = `Session: ${input.academicSession}   |   Term: ${input.term}${
    input.teacherName ? `   |   Instructor: ${input.teacherName}` : ''
  }`;

  const headers = [
    'S/N',
    'ADMISSION NO.',
    'STUDENT NAME',
    `${input.caMeta.assignmentLabel.toUpperCase()} (${input.caMeta.assignmentMax})`,
    `${input.caMeta.firstCaLabel.toUpperCase()} (${input.caMeta.firstCaMax})`,
    `${input.caMeta.secondCaLabel.toUpperCase()} (${input.caMeta.secondCaMax})`,
    `TOTAL CA (${totalCaMax})`,
    `${input.caMeta.examLabel.toUpperCase()} (${input.caMeta.examMax})`,
    `TOTAL (${overallMax})`,
    'GRADE',
    'REMARK',
    'TEACHER / ADMIN COMMENT'
  ];
  ws.getRow(5).height = 25;
  styleRange(ws, 5, 1, 5, 12, {
    font: { size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
    border: THIN_CELL_BORDER
  });
  headers.forEach((h, i) => {
    ws.getCell(5, i + 1).value = h;
  });

  let rowIdx = 6;
  input.rows.forEach((r, idx) => {
    const totalCa = r.assignmentScore + r.firstCaScore + r.secondCaScore;
    const bg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
    ws.getRow(rowIdx).height = 19;
    styleRange(ws, rowIdx, 1, rowIdx, 12, {
      font: { size: 9.5, color: DARK_BORDER_COLOR },
      fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } },
      alignment: { horizontal: 'center', vertical: 'middle' },
      border: THIN_CELL_BORDER
    });

    const rowVals: Array<string | number> = [
      idx + 1,
      r.admissionNumber,
      r.studentName.toUpperCase(),
      r.assignmentScore,
      r.firstCaScore,
      r.secondCaScore,
      totalCa,
      r.examScore,
      r.totalScore,
      r.grade,
      r.remark,
      r.teacherComment || ''
    ];
    rowVals.forEach((v, c) => {
      const cell = ws.getCell(rowIdx, c + 1);
      cell.value = v;
      if (c === 2 || c === 11) {
        cell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1, wrapText: true };
      }
      if (c === 2 || c === 6 || c === 8 || c === 9) {
        cell.font = { name: 'Arial', size: 9.5, bold: true, color: DARK_BORDER_COLOR };
      }
    });
    rowIdx++;
  });

  rowIdx++;
  ws.getRow(rowIdx).height = 22;
  styleRange(ws, rowIdx, 1, rowIdx, 12, {
    font: { size: 10, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border: {
      top: { style: 'medium', color: DARK_BORDER_COLOR },
      bottom: { style: 'medium', color: DARK_BORDER_COLOR },
      left: { style: 'thin', color: BORDER_COLOR },
      right: { style: 'thin', color: BORDER_COLOR }
    }
  });
  ws.getCell(rowIdx, 2).value = 'CLASS SUMMARY';
  ws.getCell(rowIdx, 3).value = `${input.rows.length} Student(s)`;
  ws.getCell(rowIdx, 8).value = 'Class Avg:';
  ws.getCell(rowIdx, 9).value = input.classAverage ?? '-';
  ws.getCell(rowIdx, 10).value = 'High:';
  ws.getCell(rowIdx, 11).value = input.highestScore ?? '-';
  ws.getCell(rowIdx, 12).value =
    typeof input.passRate === 'number' ? `Pass Rate: ${input.passRate}%` : '';

  await saveWorkbook(
    wb,
    `Broadsheet_${sanitizeFilename(input.classGrade)}_${sanitizeFilename(input.subjectName)}_${sanitizeFilename(input.term)}.xlsx`
  );
}

// =========================================================================
// Styled Master Class Broadsheet Matrix Excel Export
// =========================================================================

export async function exportMasterBroadsheetToExcel(input: {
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
}): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = input.schoolName || "Honey's World High School";
  wb.created = new Date();

  const totalCols = 3 + input.subjectNames.length + 4;
  const ws = wb.addWorksheet(sanitizeSheetName(`${input.classGrade} Matrix`, new Set()));

  ws.columns = [
    { width: 9 },
    { width: 17 },
    { width: 27 },
    ...input.subjectNames.map(n => ({ width: Math.max(11, Math.min(20, n.length + 3)) })),
    { width: 12 },
    { width: 13 },
    { width: 13 },
    { width: 9 }
  ];
  ws.pageSetup = {
    paperSize: 9,
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0
  };

  ws.mergeCells(1, 1, 1, totalCols);
  ws.getRow(1).height = 25;
  styleRange(ws, 1, 1, 1, totalCols, {
    font: { size: 14, bold: true, color: { argb: 'FFFFFFFF' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } },
    alignment: { horizontal: 'center', vertical: 'middle' }
  });
  ws.getCell(1, 1).value = (input.schoolName || "HONEY'S WORLD HIGH SCHOOL").toUpperCase();

  ws.mergeCells(2, 1, 2, totalCols);
  ws.getRow(2).height = 20;
  styleRange(ws, 2, 1, 2, totalCols, {
    font: { size: 10.5, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } },
    alignment: { horizontal: 'center', vertical: 'middle' }
  });
  ws.getCell(2, 1).value = `MASTER CLASS BROADSHEET MATRIX — ${input.classGrade} (${input.academicSession} · ${input.term})`;

  const headers = [
    'RANK',
    'ADMISSION NO.',
    'STUDENT NAME',
    ...input.subjectNames.map(s => s.toUpperCase()),
    'SUBJECTS',
    'GRAND TOTAL',
    'AVERAGE (%)',
    'GPA'
  ];
  ws.getRow(4).height = 26;
  styleRange(ws, 4, 1, 4, totalCols, {
    font: { size: 9, bold: true, color: { argb: 'FFFFFFFF' } },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } },
    alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
    border: THIN_CELL_BORDER
  });
  headers.forEach((h, i) => {
    ws.getCell(4, i + 1).value = h;
  });

  let rowIdx = 5;
  input.rows.forEach((r, idx) => {
    const bg = idx % 2 === 1 ? 'FFF8FAFC' : 'FFFFFFFF';
    ws.getRow(rowIdx).height = 19;
    styleRange(ws, rowIdx, 1, rowIdx, totalCols, {
      font: { size: 9.5, color: DARK_BORDER_COLOR },
      fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } },
      alignment: { horizontal: 'center', vertical: 'middle' },
      border: THIN_CELL_BORDER
    });

    const rowVals: Array<string | number> = [
      r.positionLabel,
      r.admissionNumber,
      r.studentName.toUpperCase(),
      ...r.subjectScores,
      r.subjectsCount,
      r.totalScoreSum,
      r.averagePct,
      Number(r.gpa.toFixed(2))
    ];
    rowVals.forEach((v, c) => {
      const cell = ws.getCell(rowIdx, c + 1);
      cell.value = v;
      if (c === 2) {
        cell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
        cell.font = { name: 'Arial', size: 9.5, bold: true, color: DARK_BORDER_COLOR };
      }
      if (c === 0 || c >= totalCols - 3) {
        cell.font = { name: 'Arial', size: 9.5, bold: true, color: DARK_BORDER_COLOR };
      }
    });
    rowIdx++;
  });

  ws.getRow(rowIdx).height = 22;
  styleRange(ws, rowIdx, 1, rowIdx, totalCols, {
    font: { size: 10, bold: true, color: DARK_BORDER_COLOR },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } },
    alignment: { horizontal: 'center', vertical: 'middle' },
    border: {
      top: { style: 'medium', color: DARK_BORDER_COLOR },
      bottom: { style: 'medium', color: DARK_BORDER_COLOR },
      left: { style: 'thin', color: BORDER_COLOR },
      right: { style: 'thin', color: BORDER_COLOR }
    }
  });
  const summaryVals: Array<string | number> = [
    'CLASS AVG',
    '',
    `${input.rows.length} Candidates`,
    ...input.subjectAverages,
    '',
    '',
    input.overallClassAverage,
    ''
  ];
  summaryVals.forEach((v, c) => {
    ws.getCell(rowIdx, c + 1).value = v;
  });

  await saveWorkbook(
    wb,
    `Master_Broadsheet_${sanitizeFilename(input.classGrade)}_${sanitizeFilename(input.term)}.xlsx`
  );
}
