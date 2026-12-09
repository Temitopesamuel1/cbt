import React from 'react';
import { motion } from 'motion/react';
import {
  School,
  GraduationCap,
  ShieldCheck,
  Clock,
  FileSpreadsheet,
  BarChart2,
  CheckCircle,
  ArrowRight,
  Megaphone,
  Lock,
  Smartphone
} from 'lucide-react';
import { SchoolSettings } from '../../types/cbt';
import { PWAInstallButton } from './PWAInstallButton';
import { CampusVideoShowcase } from './CampusVideoShowcase';
import { CampusPhotoBackdrop } from './CampusPhotoBackdrop';
import { soundscape, triggerCelebrationConfetti } from '../../services/soundscape';

interface LandingGatewayProps {
  onNavigate: (route: string) => void;
  settings: SchoolSettings;
}

export const LandingGateway: React.FC<LandingGatewayProps> = ({ onNavigate, settings }) => {
  const isStudentActive = settings.isStudentPortalActive ?? true;
  const isTeacherActive = settings.isTeacherPortalActive ?? true;

  const enterPortal = (route: string) => {
    soundscape.playSfx('portal');
    onNavigate(route);
  };

  return (
    <div className="min-h-[calc(100vh-3.5rem)] sm:min-h-[calc(100vh-4rem)] bg-slate-50 py-5 sm:py-10 px-3 sm:px-6 lg:px-8">
      <div className="max-w-6xl mx-auto space-y-6 sm:space-y-8">
        {/* Global Announcement Banner from Admin */}
        {settings.announcementBanner && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            className="p-3.5 sm:p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-center gap-3 shadow-xs"
          >
            <div className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-700 flex items-center justify-center shrink-0">
              <Megaphone className="w-4 h-4" />
            </div>
            <div className="flex-1 min-w-0 font-medium leading-relaxed break-words">
              <span className="font-bold text-amber-900 mr-2">Institutional Notice ·</span>
              {settings.announcementBanner}
            </div>
          </motion.div>
        )}

        {/* Institutional Welcome Card */}
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden"
        >
          <div className="bg-slate-900 text-white p-5 sm:p-10 relative overflow-hidden">
            <CampusPhotoBackdrop variant="hero" />
            {/* Subtle animated ambient background glow */}
            <div
              className="pointer-events-none absolute -top-24 -right-24 w-80 h-80 rounded-full bg-amber-400/10 blur-3xl animate-float-slow"
              aria-hidden="true"
            />
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6 relative z-10">
              <motion.button
                type="button"
                whileHover={{ scale: 1.07, rotate: -3 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => triggerCelebrationConfetti()}
                className="w-16 h-16 sm:w-24 sm:h-24 rounded-2xl bg-white p-1.5 border-2 border-amber-400 shadow-lg flex items-center justify-center overflow-hidden shrink-0 animate-float-slow cursor-pointer"
                title="Tap school crest for celebration!"
              >
                <img
                  src={(settings.schoolLogo || '').trim() || '/school-logo.png'}
                  alt={settings.schoolName || 'School Logo'}
                  className="w-full h-full object-contain rounded-xl"
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (!img.dataset.fallbackApplied) {
                      img.dataset.fallbackApplied = '1';
                      img.src = '/school-logo.png';
                    }
                  }}
                />
              </motion.button>

              <div className="max-w-3xl min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 text-blue-300 text-xs font-semibold">
                  <School className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="truncate max-w-full">{settings.schoolName || "Honey's World High School"}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{settings.academicSession}</span>
                  <span aria-hidden="true">·</span>
                  <span>{settings.currentTerm}</span>
                </div>

                <div>
                  <h1 className="text-2xl sm:text-4xl font-black tracking-tight text-white text-balance break-words">
                    {settings.schoolName || "Honey's World High School"}
                  </h1>
                  <p className="text-xs sm:text-base text-amber-300 font-semibold mt-1">
                    {settings.address || 'Gaa Ajanaku, Ilorin, Kwara State'}
                  </p>
                  {settings.motto && (
                    <p className="text-xs text-slate-400 italic mt-0.5 font-medium">
                      "{settings.motto}"
                    </p>
                  )}
                </div>

                <p className="text-xs sm:text-base text-slate-300 leading-relaxed">
                  Computer-Based Examination, Continuous Assessment Master Broadsheet, and Student Information System.
                </p>
              </div>
            </div>
          </div>

          {/* Mobile Phone & PC App Download Banner */}
          <div className="relative overflow-hidden bg-amber-400 text-slate-950 px-4 sm:px-6 py-3.5 sm:py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-amber-500/40">
            <div
              className="pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/30 to-transparent animate-shimmer"
              aria-hidden="true"
            />
            <div className="flex items-center gap-3 relative z-10">
              <div className="w-9 h-9 rounded-xl bg-slate-950 text-amber-300 flex items-center justify-center font-bold shrink-0 shadow-xs">
                <Smartphone className="w-5 h-5" />
              </div>
              <div className="leading-tight">
                <span className="font-black text-xs uppercase tracking-wide block text-slate-950">
                  Install Honey's World CBT on Your Phone or PC
                </span>
                <span className="text-[11px] text-slate-800 font-medium">
                  Works on iPhone Safari, Android Chrome, and Desktop for instant full-screen launch.
                </span>
              </div>
            </div>
            <PWAInstallButton
              className="relative z-10 bg-slate-950 text-amber-300 hover:bg-slate-900 border border-slate-800 self-start sm:self-auto shrink-0 shadow-md"
              label="Download App on Phone"
            />
          </div>
        </motion.div>

        {/* Interactive Animated Campus Video Showcase with Background Soundtrack */}
        <CampusVideoShowcase schoolName={settings.schoolName} />

        {/* Portal Selection Cards */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Student Candidate Portal */}
          <motion.div
            whileHover={{ y: -4 }}
            transition={{ type: 'spring', stiffness: 320, damping: 24 }}
            className="bg-slate-50/70 rounded-xl border border-slate-200 p-6 shadow-xs hover:border-blue-700 hover:shadow-md transition-colors flex flex-col justify-between"
          >
            <div>
              <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-900 flex items-center justify-center mb-4 border border-blue-100">
                <GraduationCap className="w-6 h-6 text-blue-700" />
              </div>

              <div className="text-xs font-semibold text-blue-900 mb-1">
                Candidate Access
              </div>
              <h2 className="text-xl font-bold text-slate-900 mb-2">Student Portal</h2>
              <p className="text-xs text-slate-600 mb-6 leading-relaxed">
                Log in to access your registered class examinations, sit for scheduled objective & theory tests, track timers, and review verified result slips.
              </p>

              <div className="space-y-2 text-xs text-slate-600 mb-6">
                <div className="flex items-center gap-2">
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Instant Login via Passcode or Admission Number</span>
                </div>
                <div className="flex items-center gap-2">
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Disconnection recovery & auto-saving timer</span>
                </div>
                <div className="flex items-center gap-2">
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Timetable, Attendance, Practice Center & Chat</span>
                </div>
              </div>
            </div>

            {isStudentActive ? (
              <button
                onClick={() => enterPortal('/student/login')}
                className="w-full py-3 px-4 bg-blue-900 hover:bg-blue-800 text-white font-bold text-xs rounded-xl shadow-sm transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>Enter Student Portal</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <div className="w-full py-3 px-4 bg-slate-100 text-slate-500 font-bold text-xs rounded-xl text-center border border-slate-200 flex items-center justify-center gap-2">
                <Lock className="w-4 h-4 text-slate-400" />
                <span>Student Portal Temporarily Inactive</span>
              </div>
            )}
          </motion.div>

          {/* Teacher Administration Portal */}
          <motion.div
            whileHover={{ y: -4 }}
            transition={{ type: 'spring', stiffness: 320, damping: 24 }}
            className="bg-slate-50/70 rounded-xl border border-slate-200 p-6 shadow-xs hover:border-slate-800 hover:shadow-md transition-colors flex flex-col justify-between"
          >
            <div>
              <div className="w-12 h-12 rounded-xl bg-slate-900 text-white flex items-center justify-center mb-4">
                <ShieldCheck className="w-6 h-6 text-amber-400" />
              </div>

              <div className="text-xs font-semibold text-slate-500 mb-1">
                Faculty & Invigilation
              </div>
              <h2 className="text-xl font-bold text-slate-900 mb-2">Faculty & Staff Portal</h2>
              <p className="text-xs text-slate-600 mb-6 leading-relaxed">
                Teacher portal for examination schedules, MCQ & theory marking queues, attendance roll-call, and continuous assessment broadsheets.
              </p>

              <div className="space-y-2 text-xs text-slate-600 mb-6">
                <div className="flex items-center gap-2">
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Manage multiple cohorts (JSS1–SS3) & subjects</span>
                </div>
                <div className="flex items-center gap-2">
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Attendance Register & Weekly Timetable</span>
                </div>
                <div className="flex items-center gap-2">
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Auto-sync CBT scores & Theory Marking Queue</span>
                </div>
              </div>
            </div>

            {isTeacherActive ? (
              <button
                onClick={() => enterPortal('/teacher/login')}
                className="w-full py-3 px-4 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl shadow-sm transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <span>Staff & Teacher Sign In</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <div className="w-full py-3 px-4 bg-slate-100 text-slate-500 font-bold text-xs rounded-xl text-center border border-slate-200 flex items-center justify-center gap-2">
                <Lock className="w-4 h-4 text-slate-400" />
                <span>Teacher Portal Temporarily Inactive</span>
              </div>
            )}
          </motion.div>
        </div>

        {/* Animated School Examination Standards Overview */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-5">
          {[
            {
              icon: Clock,
              title: 'Synchronized Timer',
              desc: 'Examination deadlines calculated from recorded server start timestamps.'
            },
            {
              icon: FileSpreadsheet,
              title: 'Excel CSV Integration',
              desc: 'Import question banks and export graded scores directly into Microsoft Excel.'
            },
            {
              icon: BarChart2,
              title: 'Topic Diagnostics',
              desc: 'Automated analytics highlight curriculum concepts requiring remedial instruction.'
            },
            {
              icon: ShieldCheck,
              title: 'Total Admin Control',
              desc: 'Multi-admin accounts, customizable CA weights, and WAEC grading scale.'
            }
          ].map((item, idx) => {
            const Icon = item.icon;
            return (
              <motion.div
                key={item.title}
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.08 * idx, duration: 0.35 }}
                whileHover={{ y: -4 }}
                onClick={() => soundscape.playSfx('spark')}
                className="bg-white p-5 rounded-xl border border-slate-200 hover:border-blue-300 hover:shadow-sm transition-all cursor-pointer"
              >
                <Icon className="w-5 h-5 text-blue-900 mb-2.5" />
                <h3 className="text-xs font-bold text-slate-900 uppercase">{item.title}</h3>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">{item.desc}</p>
              </motion.div>
            );
          })}
        </div>
        {/* SEO & Search Discovery Section: Academic Portal Guide & FAQ */}
        <section
          aria-label="About Honey's World High School CBT Portal"
          className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-6"
        >
          <div className="max-w-3xl space-y-2">
            <h2 className="text-lg sm:text-xl font-black text-slate-900 tracking-tight">
              Official Digital Examination & Result Portal · Honey's World High School, Ilorin
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Designed for JSS 1–SS 3 students, subject teachers, and school administrators across Gaa Ajanaku, Ilorin, Kwara State. Prepare for WAEC, NECO, and terminal assessments with synchronized timers, automated continuous assessment broadsheets, instant Campus Chat notifications, and Android/iPhone mobile installation.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <details className="group rounded-xl border border-slate-200 bg-slate-50/70 p-4 open:bg-white open:shadow-xs transition-all">
              <summary className="text-xs font-bold text-slate-900 cursor-pointer list-none flex items-center justify-between gap-2">
                <span>How do students sign in for CBT exams?</span>
                <span className="text-blue-900 font-black group-open:rotate-45 transition-transform">+</span>
              </summary>
              <p className="text-xs text-slate-600 mt-2.5 leading-relaxed">
                Open the Student Portal and sign in with your unique Student Passcode (e.g. PRM-4821), Admission Number, or connected email address to access scheduled tests and instant results.
              </p>
            </details>

            <details className="group rounded-xl border border-slate-200 bg-slate-50/70 p-4 open:bg-white open:shadow-xs transition-all">
              <summary className="text-xs font-bold text-slate-900 cursor-pointer list-none flex items-center justify-between gap-2">
                <span>How are 1st CA, 2nd CA, and Exam scores synced?</span>
                <span className="text-blue-900 font-black group-open:rotate-45 transition-transform">+</span>
              </summary>
              <p className="text-xs text-slate-600 mt-2.5 leading-relaxed">
                Every CBT exam submitted or entered by a teacher automatically correlates into the exact 1st CA, 2nd CA, or Exam column on the Master Broadsheet and prints onto 2-page official report slips.
              </p>
            </details>

            <details className="group rounded-xl border border-slate-200 bg-slate-50/70 p-4 open:bg-white open:shadow-xs transition-all">
              <summary className="text-xs font-bold text-slate-900 cursor-pointer list-none flex items-center justify-between gap-2">
                <span>How do I install on Android, iPhone, or Play Store?</span>
                <span className="text-blue-900 font-black group-open:rotate-45 transition-transform">+</span>
              </summary>
              <p className="text-xs text-slate-600 mt-2.5 leading-relaxed">
                Tap "Download App on Phone" above for one-tap Chrome/Android installation, iPhone Safari Home Screen setup, or Play Store Android APK/AAB packaging (com.honeysworld.cbtportal).
              </p>
            </details>
          </div>
        </section>
      </div>
    </div>
  );
};
