import React, { useState, useEffect, useMemo } from 'react';
import {
  Wallet,
  Receipt,
  Plus,
  Search,
  CheckCircle2,
  AlertTriangle,
  Printer,
  Download,
  Trash2,
  Edit3,
  Layers,
  Lock,
  X
} from 'lucide-react';
import {
  FeePaymentEntry,
  FeePaymentMethod,
  FeeRecord,
  SchoolClass,
  SchoolSettings,
  Student
} from '../../types/cbt';
import {
  buildFeeRecordId,
  deleteFeeRecord,
  recordFeePayment,
  saveFeeRecord,
  subscribeFeeRecords
} from '../../services/firebase';

interface AdminBursaryTabProps {
  students: Student[];
  classes: SchoolClass[];
  settings: SchoolSettings;
  adminEmail: string;
  showNotification: (text: string, type?: 'success' | 'error') => void;
  onStudentsUpdated?: () => void;
}

const formatNaira = (amt: number): string =>
  `₦${Math.max(0, Number(amt) || 0).toLocaleString()}`;

const normalizeClassKey = (v?: string) => (v || '').trim().toUpperCase().replace(/\s+/g, ' ');

export const AdminBursaryTab: React.FC<AdminBursaryTabProps> = ({
  students,
  classes,
  settings,
  adminEmail,
  showNotification,
  onStudentsUpdated
}) => {
  const [feeRecords, setFeeRecords] = useState<FeeRecord[]>([]);
  const [selectedSession, setSelectedSession] = useState<string>(settings.academicSession || '2025/2026');
  const [selectedTerm, setSelectedTerm] = useState<'1st Term' | '2nd Term' | '3rd Term'>(
    (settings.currentTerm as '1st Term' | '2nd Term' | '3rd Term') || '1st Term'
  );
  const [selectedClassFilter, setSelectedClassFilter] = useState<string>('All');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Modals
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [batchClass, setBatchClass] = useState<string>(() => classes[0]?.code || 'All');
  const [batchTuition, setBatchTuition] = useState<number>(65000);
  const [batchOther, setBatchOther] = useState<number>(15000);
  const [batchDiscount, setBatchDiscount] = useState<number>(0);
  const [batchAutoWithhold, setBatchAutoWithhold] = useState<boolean>(false);
  const [batchBusy, setBatchBusy] = useState(false);

  const [editingRecord, setEditingRecord] = useState<FeeRecord | null>(null);
  const [showInvoiceModal, setShowInvoiceModal] = useState(false);
  const [invoiceForm, setInvoiceForm] = useState<{
    studentId: string;
    tuitionAmount: number;
    otherFeesAmount: number;
    discountAmount: number;
    autoWithholdIfOwing: boolean;
    waived: boolean;
  }>({
    studentId: '',
    tuitionAmount: 65000,
    otherFeesAmount: 15000,
    discountAmount: 0,
    autoWithholdIfOwing: false,
    waived: false
  });
  const [invoiceBusy, setInvoiceBusy] = useState(false);

  const [paymentModalRecord, setPaymentModalRecord] = useState<FeeRecord | null>(null);
  const [paymentAmount, setPaymentAmount] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<FeePaymentMethod>('Bank Transfer');
  const [paymentRef, setPaymentRef] = useState<string>('');
  const [paymentNote, setPaymentNote] = useState<string>('');
  const [paymentBusy, setPaymentBusy] = useState(false);

  const [receiptModalData, setReceiptModalData] = useState<{
    record: FeeRecord;
    entry: FeePaymentEntry;
  } | null>(null);

  useEffect(() => {
    const unsub = subscribeFeeRecords(list => {
      setFeeRecords(list || []);
    });
    return () => unsub();
  }, []);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return feeRecords.filter(r => {
      if (r.academicSession !== selectedSession) return false;
      if (r.term !== selectedTerm) return false;
      if (selectedClassFilter !== 'All' && normalizeClassKey(r.classGrade) !== normalizeClassKey(selectedClassFilter)) {
        return false;
      }
      if (statusFilter !== 'All' && r.status !== statusFilter) return false;
      if (
        q &&
        !r.studentName.toLowerCase().includes(q) &&
        !r.admissionNumber.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [feeRecords, selectedSession, selectedTerm, selectedClassFilter, statusFilter, searchQuery]);

  const kpi = useMemo(() => {
    const totalBilled = filteredRecords.reduce((s, r) => s + (r.totalBilled || 0), 0);
    const totalCollected = filteredRecords.reduce((s, r) => s + (r.amountPaid || 0), 0);
    const totalBalance = filteredRecords.reduce((s, r) => s + (r.balance || 0), 0);
    const clearedCount = filteredRecords.filter(r => r.status === 'paid' || r.status === 'waived').length;
    const owingCount = filteredRecords.filter(r => r.balance > 0 && r.status !== 'waived').length;
    const withheldCount = filteredRecords.filter(r => r.autoWithholdIfOwing && r.balance > 0 && r.status !== 'waived').length;
    return { totalBilled, totalCollected, totalBalance, clearedCount, owingCount, withheldCount };
  }, [filteredRecords]);

  const handleBatchBill = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetStudents = students.filter(s => {
      if (s.status === 'graduated') return false;
      if (batchClass === 'All') return true;
      return normalizeClassKey(s.classGrade) === normalizeClassKey(batchClass);
    });

    if (targetStudents.length === 0) {
      showNotification(`No active students found in ${batchClass} to bill.`, 'error');
      return;
    }

    setBatchBusy(true);
    try {
      let count = 0;
      for (const stu of targetStudents) {
        const feeId = buildFeeRecordId(stu.id, selectedSession, selectedTerm);
        const existing = feeRecords.find(r => r.id === feeId);
        const tuition = Math.max(0, Number(batchTuition) || 0);
        const other = Math.max(0, Number(batchOther) || 0);
        const discount = Math.max(0, Number(batchDiscount) || 0);
        const totalBilled = Math.max(0, tuition + other - discount);
        const history = existing?.paymentHistory || [];
        const amountPaid = history.reduce((sum, p) => sum + (p.amount || 0), 0);
        const balance = Math.max(0, totalBilled - amountPaid);

        await saveFeeRecord({
          id: feeId,
          studentId: stu.id,
          studentName: stu.fullName,
          admissionNumber: stu.admissionNumber,
          classGrade: stu.classGrade,
          academicSession: selectedSession,
          term: selectedTerm,
          tuitionAmount: tuition,
          otherFeesAmount: other,
          discountAmount: discount,
          totalBilled,
          amountPaid,
          balance,
          status: balance <= 0 ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid',
          autoWithholdIfOwing: batchAutoWithhold,
          paymentHistory: history,
          updatedBy: adminEmail,
          updatedAt: new Date().toISOString()
        });
        count++;
      }

      if (onStudentsUpdated) onStudentsUpdated();
      setShowBatchModal(false);
      showNotification(
        `Generated / updated ${selectedTerm} (${selectedSession}) fee invoices for ${count} student(s) in ${batchClass}.`
      );
    } catch (err: any) {
      showNotification(err?.message || 'Batch billing failed.', 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleOpenCreateInvoice = () => {
    const activeStudents = students.filter(s => s.status !== 'graduated');
    setEditingRecord(null);
    setInvoiceForm({
      studentId: activeStudents[0]?.id || '',
      tuitionAmount: 65000,
      otherFeesAmount: 15000,
      discountAmount: 0,
      autoWithholdIfOwing: false,
      waived: false
    });
    setShowInvoiceModal(true);
  };

  const handleOpenEditInvoice = (record: FeeRecord) => {
    setEditingRecord(record);
    setInvoiceForm({
      studentId: record.studentId,
      tuitionAmount: record.tuitionAmount,
      otherFeesAmount: record.otherFeesAmount,
      discountAmount: record.discountAmount || 0,
      autoWithholdIfOwing: Boolean(record.autoWithholdIfOwing),
      waived: record.status === 'waived'
    });
    setShowInvoiceModal(true);
  };

  const handleSaveSingleInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    const stu = students.find(s => s.id === invoiceForm.studentId);
    if (!stu && !editingRecord) {
      showNotification('Please select a student.', 'error');
      return;
    }

    setInvoiceBusy(true);
    try {
      const targetStuId = editingRecord ? editingRecord.studentId : stu!.id;
      const feeId = editingRecord?.id || buildFeeRecordId(targetStuId, selectedSession, selectedTerm);
      const existing = editingRecord || feeRecords.find(r => r.id === feeId);
      const tuition = Math.max(0, Number(invoiceForm.tuitionAmount) || 0);
      const other = Math.max(0, Number(invoiceForm.otherFeesAmount) || 0);
      const discount = Math.max(0, Number(invoiceForm.discountAmount) || 0);
      const totalBilled = Math.max(0, tuition + other - discount);
      const history = existing?.paymentHistory || [];
      const amountPaid = history.reduce((sum, p) => sum + (p.amount || 0), 0);
      const balance = Math.max(0, totalBilled - amountPaid);

      await saveFeeRecord({
        id: feeId,
        studentId: targetStuId,
        studentName: editingRecord?.studentName || stu!.fullName,
        admissionNumber: editingRecord?.admissionNumber || stu!.admissionNumber,
        classGrade: editingRecord?.classGrade || stu!.classGrade,
        academicSession: selectedSession,
        term: selectedTerm,
        tuitionAmount: tuition,
        otherFeesAmount: other,
        discountAmount: discount,
        totalBilled,
        amountPaid,
        balance,
        status: invoiceForm.waived
          ? 'waived'
          : balance <= 0
          ? 'paid'
          : amountPaid > 0
          ? 'partial'
          : 'unpaid',
        autoWithholdIfOwing: invoiceForm.autoWithholdIfOwing,
        paymentHistory: history,
        updatedBy: adminEmail,
        updatedAt: new Date().toISOString()
      });

      if (onStudentsUpdated) onStudentsUpdated();
      setShowInvoiceModal(false);
      setEditingRecord(null);
      showNotification(`Fee invoice saved for ${editingRecord?.studentName || stu!.fullName}.`);
    } catch (err: any) {
      showNotification(err?.message || 'Could not save invoice.', 'error');
    } finally {
      setInvoiceBusy(false);
    }
  };

  const handleOpenPaymentModal = (record: FeeRecord) => {
    setPaymentModalRecord(record);
    setPaymentAmount(String(record.balance > 0 ? record.balance : 0));
    setPaymentMethod('Bank Transfer');
    setPaymentRef('');
    setPaymentNote('');
  };

  const handleSubmitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentModalRecord) return;
    const amt = Number(paymentAmount);
    if (isNaN(amt) || amt <= 0) {
      showNotification('Enter a valid payment amount greater than zero.', 'error');
      return;
    }

    setPaymentBusy(true);
    try {
      const updated = await recordFeePayment(
        paymentModalRecord,
        {
          amount: amt,
          method: paymentMethod,
          reference: paymentRef,
          note: paymentNote
        },
        adminEmail
      );
      if (onStudentsUpdated) onStudentsUpdated();
      setPaymentModalRecord(null);
      const latestEntry = updated.paymentHistory[updated.paymentHistory.length - 1];
      if (latestEntry) {
        setReceiptModalData({ record: updated, entry: latestEntry });
      }
      showNotification(
        `Recorded ${formatNaira(amt)} for ${updated.studentName}. Remaining balance: ${formatNaira(updated.balance)}.`
      );
    } catch (err: any) {
      showNotification(err?.message || 'Failed to record fee payment.', 'error');
    } finally {
      setPaymentBusy(false);
    }
  };

  const handleDeleteRecord = async (record: FeeRecord) => {
    await deleteFeeRecord(record.id);
    showNotification(`Removed fee ledger entry for ${record.studentName}.`);
  };

  const handleExportLedgerCsv = () => {
    if (filteredRecords.length === 0) return;
    const headers = [
      'Admission Number',
      'Student Name',
      'Class',
      'Session',
      'Term',
      'Tuition',
      'Other Fees',
      'Discount',
      'Total Billed',
      'Amount Paid',
      'Balance',
      'Status',
      'Auto-Withhold Results'
    ];
    const rows = filteredRecords.map(r =>
      [
        `"${r.admissionNumber}"`,
        `"${r.studentName}"`,
        `"${r.classGrade}"`,
        `"${r.academicSession}"`,
        `"${r.term}"`,
        r.tuitionAmount,
        r.otherFeesAmount,
        r.discountAmount || 0,
        r.totalBilled,
        r.amountPaid,
        r.balance,
        `"${r.status}"`,
        r.autoWithholdIfOwing ? 'Yes' : 'No'
      ].join(',')
    );
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `bursary_ledger_${selectedTerm.replace(/\s+/g, '_')}_${Date.now()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleDownloadReceiptText = (record: FeeRecord, entry: FeePaymentEntry) => {
    const lines = [
      `${(settings.schoolName || "HONEY'S WORLD HIGH SCHOOL").toUpperCase()}`,
      `${settings.address || 'Gaa Ajanaku, Ilorin, Kwara State'}`,
      'OFFICIAL BURSARY SCHOOL FEES RECEIPT',
      '--------------------------------------------------',
      `Receipt Number:   ${entry.receiptNumber}`,
      `Date & Time:      ${new Date(entry.paidAt).toLocaleString()}`,
      `Student Name:     ${record.studentName}`,
      `Admission No:     ${record.admissionNumber}`,
      `Class Cohort:     ${record.classGrade}`,
      `Academic Window:  ${record.academicSession} (${record.term})`,
      '--------------------------------------------------',
      `Tuition Fee:      ${formatNaira(record.tuitionAmount)}`,
      `Other Levies:     ${formatNaira(record.otherFeesAmount)}`,
      `Discount/Waiver:  ${formatNaira(record.discountAmount || 0)}`,
      `Total Term Bill:  ${formatNaira(record.totalBilled)}`,
      `This Payment:     ${formatNaira(entry.amount)} (${entry.method})`,
      entry.reference ? `Bank/POS Ref:     ${entry.reference}` : '',
      `Total Paid:       ${formatNaira(record.amountPaid)}`,
      `Balance Due:      ${formatNaira(record.balance)}`,
      `Clearance Status: ${record.status.toUpperCase()}`,
      '--------------------------------------------------',
      `Issued By: ${entry.recordedBy}`
    ].filter(Boolean);

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${entry.receiptNumber}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-slate-100">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-900 text-[11px] font-bold border border-emerald-200 uppercase tracking-wide mb-1">
              <Wallet className="w-3.5 h-3.5 text-emerald-700" />
              <span>Bursary & School Fees Ledger</span>
            </div>
            <h2 className="text-xl font-black text-slate-900">Tuition Billing, Payment Receipts & Clearance</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Bill class cohorts in bulk, issue serialized fee receipts, and optionally auto-withhold results when balances remain unpaid.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportLedgerCsv}
              disabled={filteredRecords.length === 0}
              className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Ledger CSV</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setBatchClass(selectedClassFilter !== 'All' ? selectedClassFilter : classes[0]?.code || 'All');
                setShowBatchModal(true);
              }}
              className="px-3.5 py-2 bg-amber-400 hover:bg-amber-500 text-slate-950 font-bold text-xs rounded-xl inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Batch Bill Class</span>
            </button>
            <button
              type="button"
              onClick={handleOpenCreateInvoice}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
            >
              <Plus className="w-4 h-4 text-amber-400" />
              <span>Create Invoice</span>
            </button>
          </div>
        </div>

        {/* KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">Total Billed</span>
            <span className="text-base sm:text-lg font-black text-slate-900 font-mono">{formatNaira(kpi.totalBilled)}</span>
          </div>
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
            <span className="text-[10px] uppercase font-bold text-emerald-700 block">Collected</span>
            <span className="text-base sm:text-lg font-black text-emerald-900 font-mono">{formatNaira(kpi.totalCollected)}</span>
          </div>
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200">
            <span className="text-[10px] uppercase font-bold text-rose-700 block">Outstanding</span>
            <span className="text-base sm:text-lg font-black text-rose-900 font-mono">{formatNaira(kpi.totalBalance)}</span>
          </div>
          <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200">
            <span className="text-[10px] uppercase font-bold text-blue-700 block">Cleared / Owing</span>
            <span className="text-base sm:text-lg font-black text-blue-950 font-mono">
              {kpi.clearedCount} / {kpi.owingCount}
            </span>
          </div>
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
            <span className="text-[10px] uppercase font-bold text-amber-800 block">Auto-Withheld</span>
            <span className="text-base sm:text-lg font-black text-amber-950 font-mono">{kpi.withheldCount}</span>
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search student name or admission number..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl"
            />
          </div>

          <select
            value={selectedSession}
            onChange={(e) => setSelectedSession(e.target.value)}
            className="px-3 py-2 text-xs font-mono font-bold bg-slate-50 border border-slate-200 rounded-xl cursor-pointer"
          >
            {['2024/2025', '2025/2026', '2026/2027', '2027/2028'].map(s => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>

          <select
            value={selectedTerm}
            onChange={(e) => setSelectedTerm(e.target.value as '1st Term' | '2nd Term' | '3rd Term')}
            className="px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl cursor-pointer"
          >
            <option value="1st Term">1st Term</option>
            <option value="2nd Term">2nd Term</option>
            <option value="3rd Term">3rd Term</option>
          </select>

          <div className="flex gap-2">
            <select
              value={selectedClassFilter}
              onChange={(e) => setSelectedClassFilter(e.target.value)}
              className="flex-1 px-2.5 py-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl cursor-pointer"
            >
              <option value="All">All Classes</option>
              {classes.map(c => (
                <option key={c.id} value={c.code}>{c.code}</option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-2 text-xs font-bold bg-slate-50 border border-slate-200 rounded-xl cursor-pointer"
            >
              <option value="All">All Status</option>
              <option value="paid">Paid</option>
              <option value="partial">Partial</option>
              <option value="unpaid">Unpaid</option>
              <option value="waived">Waived</option>
            </select>
          </div>
        </div>

        {/* Ledger Table */}
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase font-bold text-slate-500">
              <tr>
                <th className="py-3 px-4">Student</th>
                <th className="py-3 px-3">Class</th>
                <th className="py-3 px-3 text-right">Billed</th>
                <th className="py-3 px-3 text-right">Paid</th>
                <th className="py-3 px-3 text-right">Balance</th>
                <th className="py-3 px-3 text-center">Clearance</th>
                <th className="py-3 px-3 text-center">Result Lock</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredRecords.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-400">
                    No fee invoices found for {selectedSession} ({selectedTerm}). Click &quot;Batch Bill Class&quot; or &quot;Create Invoice&quot; to generate term fees.
                  </td>
                </tr>
              ) : (
                filteredRecords.map(rec => {
                  const latestPayment =
                    rec.paymentHistory && rec.paymentHistory.length > 0
                      ? rec.paymentHistory[rec.paymentHistory.length - 1]
                      : null;
                  return (
                    <tr key={rec.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">{rec.studentName}</div>
                        <div className="text-[10px] font-mono text-slate-500">{rec.admissionNumber}</div>
                      </td>
                      <td className="py-3 px-3 font-bold text-slate-700">{rec.classGrade}</td>
                      <td className="py-3 px-3 text-right font-mono font-semibold text-slate-700">
                        {formatNaira(rec.totalBilled)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-bold text-emerald-800">
                        {formatNaira(rec.amountPaid)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono font-black text-rose-800">
                        {formatNaira(rec.balance)}
                      </td>
                      <td className="py-3 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-black uppercase border ${
                            rec.status === 'paid'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : rec.status === 'waived'
                              ? 'bg-blue-50 text-blue-800 border-blue-200'
                              : rec.status === 'partial'
                              ? 'bg-amber-50 text-amber-900 border-amber-300'
                              : 'bg-rose-50 text-rose-800 border-rose-200'
                          }`}
                        >
                          {rec.status}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-center">
                        {rec.autoWithholdIfOwing && rec.balance > 0 && rec.status !== 'waived' ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-100 text-rose-900 text-[10px] font-bold">
                            <Lock className="w-2.5 h-2.5" />
                            Withheld
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-400 font-semibold">
                            {rec.autoWithholdIfOwing ? 'Auto-Cleared' : 'Manual'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          {rec.balance > 0 && rec.status !== 'waived' && (
                            <button
                              type="button"
                              onClick={() => handleOpenPaymentModal(rec)}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] rounded-lg cursor-pointer"
                            >
                              Record Payment
                            </button>
                          )}
                          {latestPayment && (
                            <button
                              type="button"
                              onClick={() => setReceiptModalData({ record: rec, entry: latestPayment })}
                              className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-900 border border-blue-200 font-bold text-[11px] rounded-lg inline-flex items-center gap-1 cursor-pointer"
                              title="View & print serialized receipt"
                            >
                              <Receipt className="w-3 h-3" />
                              <span>Receipt ({rec.paymentHistory.length})</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleOpenEditInvoice(rec)}
                            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
                            title="Edit fee bill & withhold rule"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteRecord(rec)}
                            className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                            title="Delete fee record"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* BATCH BILL CLASS MODAL */}
      {showBatchModal && (
        <div className="fixed inset-0 z-60 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
              <h3 className="font-bold text-sm">Batch Bill Class Cohort</h3>
              <button type="button" onClick={() => setShowBatchModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleBatchBill} className="p-5 space-y-3.5 text-xs">
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 font-semibold">
                Billing Window: <strong>{selectedSession} · {selectedTerm}</strong>. Existing payment history is preserved.
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Target Class Cohort</label>
                <select
                  value={batchClass}
                  onChange={(e) => setBatchClass(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-bold"
                >
                  <option value="All">All Active Students ({students.filter(s => s.status !== 'graduated').length})</option>
                  {classes.map(c => (
                    <option key={c.id} value={c.code}>{c.name} ({c.code})</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Tuition (₦)</label>
                  <input
                    type="number"
                    min="0"
                    value={batchTuition}
                    onChange={(e) => setBatchTuition(Number(e.target.value) || 0)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Other Fees (₦)</label>
                  <input
                    type="number"
                    min="0"
                    value={batchOther}
                    onChange={(e) => setBatchOther(Number(e.target.value) || 0)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Discount (₦)</label>
                  <input
                    type="number"
                    min="0"
                    value={batchDiscount}
                    onChange={(e) => setBatchDiscount(Number(e.target.value) || 0)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <label className="flex items-start gap-2 cursor-pointer p-3 rounded-xl bg-rose-50/70 border border-rose-200 text-rose-950 font-semibold">
                <input
                  type="checkbox"
                  checked={batchAutoWithhold}
                  onChange={(e) => setBatchAutoWithhold(e.target.checked)}
                  className="mt-0.5 rounded text-rose-700"
                />
                <span>
                  Automatically withhold Broadsheet & End-of-Term Report Sheet while student balance &gt; ₦0
                </span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowBatchModal(false)} className="px-4 py-2 text-slate-600 font-bold hover:bg-slate-100 rounded-xl cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={batchBusy}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white font-bold rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {batchBusy ? 'Generating Bills...' : 'Generate Term Bills'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CREATE / EDIT SINGLE INVOICE MODAL */}
      {showInvoiceModal && (
        <div className="fixed inset-0 z-60 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
              <h3 className="font-bold text-sm">{editingRecord ? 'Edit Student Fee Bill' : 'Create Student Fee Invoice'}</h3>
              <button type="button" onClick={() => setShowInvoiceModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveSingleInvoice} className="p-5 space-y-3.5 text-xs">
              {editingRecord ? (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 font-bold text-slate-900">
                  {editingRecord.studentName} ({editingRecord.admissionNumber}) · {editingRecord.classGrade}
                </div>
              ) : (
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Student</label>
                  <select
                    value={invoiceForm.studentId}
                    onChange={(e) => setInvoiceForm({ ...invoiceForm, studentId: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-bold"
                  >
                    {students
                      .filter(s => s.status !== 'graduated')
                      .map(s => (
                        <option key={s.id} value={s.id}>
                          {s.fullName} ({s.admissionNumber} · {s.classGrade})
                        </option>
                      ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Tuition (₦)</label>
                  <input
                    type="number"
                    min="0"
                    value={invoiceForm.tuitionAmount}
                    onChange={(e) => setInvoiceForm({ ...invoiceForm, tuitionAmount: Number(e.target.value) || 0 })}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Other Fees (₦)</label>
                  <input
                    type="number"
                    min="0"
                    value={invoiceForm.otherFeesAmount}
                    onChange={(e) => setInvoiceForm({ ...invoiceForm, otherFeesAmount: Number(e.target.value) || 0 })}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Discount (₦)</label>
                  <input
                    type="number"
                    min="0"
                    value={invoiceForm.discountAmount}
                    onChange={(e) => setInvoiceForm({ ...invoiceForm, discountAmount: Number(e.target.value) || 0 })}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 cursor-pointer font-bold text-blue-900">
                <input
                  type="checkbox"
                  checked={invoiceForm.waived}
                  onChange={(e) => setInvoiceForm({ ...invoiceForm, waived: e.target.checked })}
                  className="rounded text-blue-700"
                />
                <span>Mark as Scholarship / Full Fee Waiver</span>
              </label>

              <label className="flex items-start gap-2 cursor-pointer p-3 rounded-xl bg-rose-50/70 border border-rose-200 text-rose-950 font-semibold">
                <input
                  type="checkbox"
                  checked={invoiceForm.autoWithholdIfOwing}
                  onChange={(e) => setInvoiceForm({ ...invoiceForm, autoWithholdIfOwing: e.target.checked })}
                  className="mt-0.5 rounded text-rose-700"
                />
                <span>Auto-withhold student results while balance &gt; ₦0</span>
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowInvoiceModal(false)} className="px-4 py-2 text-slate-600 font-bold hover:bg-slate-100 rounded-xl cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={invoiceBusy}
                  className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {invoiceBusy ? 'Saving...' : 'Save Fee Invoice'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RECORD PAYMENT MODAL */}
      {paymentModalRecord && (
        <div className="fixed inset-0 z-60 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-emerald-900 text-white px-5 py-4 flex items-center justify-between">
              <h3 className="font-bold text-sm">Record Bursary Fee Payment</h3>
              <button type="button" onClick={() => setPaymentModalRecord(null)} className="text-emerald-200 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitPayment} className="p-5 space-y-3.5 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                <div className="font-bold text-slate-900">{paymentModalRecord.studentName}</div>
                <div className="text-slate-600 font-mono">
                  {paymentModalRecord.admissionNumber} · Outstanding: <strong className="text-rose-700">{formatNaira(paymentModalRecord.balance)}</strong>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Amount Paid (₦)</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono font-bold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Payment Channel</label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as FeePaymentMethod)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-bold"
                  >
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="POS / Card">POS / Card</option>
                    <option value="Cash">Cash</option>
                    <option value="Online / Remita">Online / Remita</option>
                    <option value="Scholarship / Waiver">Scholarship / Waiver</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Teller / Bank Reference (Optional)</label>
                <input
                  type="text"
                  value={paymentRef}
                  onChange={(e) => setPaymentRef(e.target.value)}
                  placeholder="e.g. NIP/260412/9012"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Bursar Note (Optional)</label>
                <input
                  type="text"
                  value={paymentNote}
                  onChange={(e) => setPaymentNote(e.target.value)}
                  placeholder="e.g. First installment confirmed by Bursar"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setPaymentModalRecord(null)} className="px-4 py-2 text-slate-600 font-bold hover:bg-slate-100 rounded-xl cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={paymentBusy}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {paymentBusy ? 'Issuing Receipt...' : 'Save & Issue Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* OFFICIAL SERIALIZED BURSARY RECEIPT MODAL */}
      {receiptModalData && (
        <div className="fixed inset-0 z-70 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden my-6">
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between border-b-2 border-amber-400 no-print">
              <div className="flex items-center gap-2">
                <Receipt className="w-4 h-4 text-amber-300" />
                <h3 className="font-bold text-sm">Official School Fees Receipt</h3>
              </div>
              <button type="button" onClick={() => setReceiptModalData(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              {/* Institutional Header */}
              <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-4">
                <div className="flex items-center gap-3">
                  {settings.schoolLogo && (
                    <img
                      src={settings.schoolLogo}
                      alt="School Crest"
                      className="w-12 h-12 rounded-xl object-cover border border-slate-200"
                    />
                  )}
                  <div>
                    <div className="font-black text-sm text-slate-900 uppercase">
                      {settings.schoolName || "Honey's World High School"}
                    </div>
                    <div className="text-[11px] text-slate-500">{settings.address || 'Gaa Ajanaku, Ilorin'}</div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] font-bold uppercase text-slate-400">Receipt No</div>
                  <div className="font-mono font-black text-blue-900">{receiptModalData.entry.receiptNumber}</div>
                </div>
              </div>

              {/* Student Details */}
              <div className="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Student</span>
                  <strong className="text-slate-900">{receiptModalData.record.studentName}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Admission No</span>
                  <strong className="font-mono text-slate-900">{receiptModalData.record.admissionNumber}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Class & Term</span>
                  <strong>{receiptModalData.record.classGrade} · {receiptModalData.record.term} ({receiptModalData.record.academicSession})</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block uppercase font-bold">Payment Date</span>
                  <strong className="font-mono">{new Date(receiptModalData.entry.paidAt).toLocaleString()}</strong>
                </div>
              </div>

              {/* Payment History Selector if multiple installments */}
              {receiptModalData.record.paymentHistory.length > 1 && (
                <div className="no-print">
                  <span className="text-[10px] font-bold uppercase text-slate-500 block mb-1">Switch Installment Receipt</span>
                  <div className="flex flex-wrap gap-1.5">
                    {receiptModalData.record.paymentHistory.map((item, idx) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setReceiptModalData({ record: receiptModalData.record, entry: item })}
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border cursor-pointer ${
                          item.id === receiptModalData.entry.id
                            ? 'bg-blue-900 text-white border-blue-900'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        #{idx + 1}: {formatNaira(item.amount)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Financial Breakdown */}
              <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                <div className="px-3.5 py-2 flex justify-between">
                  <span className="text-slate-600">Total Term Fee Bill</span>
                  <span className="font-mono font-bold text-slate-900">{formatNaira(receiptModalData.record.totalBilled)}</span>
                </div>
                <div className="px-3.5 py-2 flex justify-between bg-emerald-50/70">
                  <span className="font-bold text-emerald-900">Amount Paid (This Receipt · {receiptModalData.entry.method})</span>
                  <span className="font-mono font-black text-emerald-900">{formatNaira(receiptModalData.entry.amount)}</span>
                </div>
                <div className="px-3.5 py-2 flex justify-between">
                  <span className="text-slate-600">Cumulative Paid to Date</span>
                  <span className="font-mono font-bold text-slate-900">{formatNaira(receiptModalData.record.amountPaid)}</span>
                </div>
                <div className="px-3.5 py-2 flex justify-between">
                  <span className="text-slate-600">Outstanding Balance</span>
                  <span className={`font-mono font-black ${receiptModalData.record.balance > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                    {formatNaira(receiptModalData.record.balance)}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
                <span>Recorded By: <strong>{receiptModalData.entry.recordedBy}</strong></span>
                {receiptModalData.record.balance <= 0 ? (
                  <span className="inline-flex items-center gap-1 font-black text-emerald-700 uppercase">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Cleared in Full
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-bold text-amber-800 uppercase">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Balance Pending
                  </span>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 no-print">
                <button
                  type="button"
                  onClick={() => handleDownloadReceiptText(receiptModalData.record, receiptModalData.entry)}
                  className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Receipt</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Receipt</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
