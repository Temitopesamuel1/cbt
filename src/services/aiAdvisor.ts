import { Student, StudentAssessmentRecord, Submission, calculateGrade } from '../types/cbt';

export interface AiAcademicAdvice {
  executiveSummary: string;
  cgpaProjection: string;
  strengths: { subject: string; score: number; praise: string }[];
  weakAreas: { subject: string; score: number; remedy: string }[];
  dailyStudyPlan: {
    day: string;
    focusSubject: string;
    recommendedTopic: string;
    durationMinutes: number;
    activity: string;
  }[];
  examTips: string[];
  motivationalQuote: string;
  isAiGenerated: boolean;
}

export async function generateStudentAiRecommendations(
  student: Student,
  caRecords: StudentAssessmentRecord[],
  submissions: Submission[]
): Promise<AiAcademicAdvice> {
  // Aggregate subject performance metrics
  const subjectScores: Record<string, { total: number; count: number; grades: string[] }> = {};

  caRecords.forEach(r => {
    const sub = r.subjectName || 'General';
    if (!subjectScores[sub]) {
      subjectScores[sub] = { total: 0, count: 0, grades: [] };
    }
    subjectScores[sub].total += r.totalScore;
    subjectScores[sub].count += 1;
    subjectScores[sub].grades.push(r.grade);
  });

  submissions.forEach(s => {
    const sub = s.subject || 'General';
    if (!subjectScores[sub]) {
      subjectScores[sub] = { total: 0, count: 0, grades: [] };
    }
    subjectScores[sub].total += s.percentage;
    subjectScores[sub].count += 1;
    subjectScores[sub].grades.push(calculateGrade(s.percentage).grade);
  });

  const subjectAverages = Object.entries(subjectScores).map(([subject, data]) => ({
    subject,
    average: Math.round(data.total / data.count),
    evalCount: data.count
  })).sort((a, b) => b.average - a.average);

  const strongSubjects = subjectAverages.filter(s => s.average >= 60);
  const weakSubjects = subjectAverages.filter(s => s.average < 60);

  const overallAvg = subjectAverages.length > 0
    ? Math.round(subjectAverages.reduce((acc, s) => acc + s.average, 0) / subjectAverages.length)
    : 65;

  try {
    const res = await fetch('/api/ai-advisor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: student.fullName,
        classGrade: student.classGrade,
        admissionNumber: student.admissionNumber,
        subjectAverages,
        caCount: caRecords.length,
        submissionCount: submissions.length,
        overallAvg
      })
    });
    if (res.ok) {
      const data = (await res.json()) as { advice?: AiAcademicAdvice | null };
      if (data?.advice) {
        return { ...data.advice, isAiGenerated: true };
      }
    }
  } catch (err) {
    console.warn('Server AI advisor fallback to smart heuristic advisor:', err);
  }

  // Smart Heuristic Advisor Fallback (always reliable, immediate, zero latency)
  const defaultStrengths = strongSubjects.length > 0
    ? strongSubjects.map(s => ({
        subject: s.subject,
        score: s.average,
        praise: `Consistently high comprehension demonstrated with an average of ${s.average}%. Excellent mastery of core curriculum foundations.`
      }))
    : [{ subject: 'Curriculum Foundations', score: 65, praise: 'Maintains steady participation and consistent completion of class assessments.' }];

  const defaultWeaknesses = weakSubjects.length > 0
    ? weakSubjects.map(s => ({
        subject: s.subject,
        score: s.average,
        remedy: `Current average is ${s.average}%. Schedule targeted 30-minute daily review sessions on difficult concepts and solve past test problems.`
      }))
    : [{ subject: 'Advanced Problem Solving', score: 58, remedy: 'Challenge yourself with higher-level examination papers to push from Credit to Distinction grade.' }];

  const weekDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const dailyStudyPlan = weekDays.map((day, idx) => {
    const targetSubject = subjectAverages[idx % Math.max(1, subjectAverages.length)]?.subject || 'Mathematics';
    return {
      day,
      focusSubject: targetSubject,
      recommendedTopic: idx % 2 === 0 ? 'Core Term Concepts & Definitions' : 'Past Examination Objective Questions',
      durationMinutes: 45,
      activity: idx % 2 === 0
        ? `Review lecture notes and create summary flashcards for ${targetSubject}.`
        : `Solve at least 15 timed multiple-choice practice questions on ${targetSubject}.`
    };
  });

  return {
    executiveSummary: overallAvg >= 70
      ? `${student.fullName} demonstrates commendable academic dedication in ${student.classGrade}, maintaining a strong ${overallAvg}% weighted average. With targeted refinement in secondary subjects, university honors standing is well within reach.`
      : `${student.fullName} is actively building academic foundations across ${student.classGrade} with a ${overallAvg}% cumulative average. By focusing daily revision on identified lower-scoring subjects, significant grade improvements will follow.`,
    cgpaProjection: overallAvg >= 75
      ? 'First Class Standing (Projected CGPA: 4.50 - 5.00)'
      : overallAvg >= 65
      ? 'Second Class Upper / Distinction Track (Projected CGPA: 3.50 - 4.40)'
      : overallAvg >= 50
      ? 'Second Class Lower / Credit Standing (Projected CGPA: 2.50 - 3.40)'
      : 'Remedial Track (Projected CGPA: 1.50 - 2.40)',
    strengths: defaultStrengths,
    weakAreas: defaultWeaknesses,
    dailyStudyPlan,
    examTips: [
      'Read every question stem completely before looking at multiple-choice options to avoid decoy distractors.',
      'Allocate time methodically: never spend more than 1 minute on any single objective question during CBT tests.',
      'Utilize process of elimination to discard visibly incorrect alternatives before selecting your final answer.',
      'Review all your answered questions during the final 5 minutes of each examination before clicking submit.'
    ],
    motivationalQuote: '“Excellence is not an act, but a habit. The consistency of your daily preparation determines the grandeur of your final grade.”',
    isAiGenerated: false
  };
}
