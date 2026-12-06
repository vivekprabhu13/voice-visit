import type { RiskLevel, StageType } from '../types/visit.ts';

export interface GuidelineEvaluation {
  riskLevel: RiskLevel;
  guidelineNotes: string[];
  nextFollowupDays: number;
  requiresSupervisorApproval: boolean;
  isValidRange: boolean;
}

export interface AshaDutyItem {
  category: string;
  duties: string[];
}

export const ASHA_DUTY_REFERENCE: AshaDutyItem[] = [
  {
    category: 'Antenatal Care (Pregnant Women)',
    duties: [
      'Ensure 4+ ANC checkups and record Blood Pressure at every visit',
      'Distribute IFA (Iron + Folic Acid) and Calcium tablets from 4th month',
      'Track TT/Td vaccination doses and check for swelling or severe headache',
      'Flag BP >= 140/90 mmHg immediately for ANM / PHC Supervisor referral',
    ],
  },
  {
    category: 'Postnatal & Infant Care (HBNC)',
    duties: [
      'Home visits on Days 1, 3, 7, 14, 21, 28, and 42 after delivery',
      'Check baby weight, warmth, cord care, and danger signs',
      'Counsel exclusive breastfeeding (0-6 months) & complementary feeding (6+ mo)',
      'Track immunization schedule (BCG, OPV, Pentavalent, MR) & ORS/Zinc counseling',
    ],
  },
];

export function evaluateGuidelines(params: {
  bpSystolic: number;
  bpDiastolic: number;
  stageType: StageType;
  stageMonths: number;
  comments: string;
}): GuidelineEvaluation {
  const { bpSystolic, bpDiastolic, stageType, stageMonths, comments } = params;
  const notes: string[] = [];

  if (
    !Number.isFinite(bpSystolic) ||
    !Number.isFinite(bpDiastolic) ||
    bpSystolic < 60 ||
    bpSystolic > 250 ||
    bpDiastolic < 35 ||
    bpDiastolic > 160 ||
    bpSystolic <= bpDiastolic
  ) {
    return {
      riskLevel: 'out_of_range',
      guidelineNotes: [
        `BP ${bpSystolic}/${bpDiastolic} mmHg is outside physiological range. Please verify and re-enter.`,
      ],
      nextFollowupDays: 7,
      requiresSupervisorApproval: false,
      isValidRange: false,
    };
  }

  let riskLevel: RiskLevel = 'normal';
  let nextFollowupDays = stageType === 'pregnant' && stageMonths >= 8 ? 7 : 14;
  let requiresSupervisorApproval = false;

  if (bpSystolic >= 140 || bpDiastolic >= 90) {
    riskLevel = 'high_risk';
    requiresSupervisorApproval = true;
    nextFollowupDays = 3;
    notes.push(
      stageType === 'pregnant'
        ? `High BP (${bpSystolic}/${bpDiastolic}) in month ${stageMonths} pregnancy: PIH warning. Flagged for ANM / PHC referral approval.`
        : `High maternal BP (${bpSystolic}/${bpDiastolic}) during postnatal check: Flagged for ANM / PHC review.`
    );
  } else if (bpSystolic >= 120 || bpDiastolic >= 80) {
    riskLevel = 'elevated';
    nextFollowupDays = 7;
    notes.push(
      `Borderline BP (${bpSystolic}/${bpDiastolic} mmHg): Re-check within 7 days and advise rest.`
    );
  } else {
    notes.push(`BP ${bpSystolic}/${bpDiastolic} mmHg is within normal guideline range.`);
  }

  const lowerComments = comments.toLowerCase();
  if (stageType === 'pregnant') {
    if (stageMonths >= 4 && !/(iron|ifa|goli|tablet|folic)/.test(lowerComments)) {
      notes.push('ASHA Duty Reminder: Verify daily IFA (Iron) & Calcium tablet stock.');
    } else if (/(iron|ifa|goli)/.test(lowerComments)) {
      notes.push('IFA supplementation recorded per ANC protocol.');
    }
    if (stageMonths >= 7) {
      notes.push('3rd Trimester Duty: Review birth preparedness & nearest PHC transport.');
    }
  } else {
    if (stageMonths <= 6) {
      notes.push('Infant Duty (0-6 mo): Reinforce exclusive breastfeeding & check immunization card.');
    } else {
      notes.push('Infant Duty (6+ mo): Counsel complementary feeding & check MR/Vitamin A due.');
    }
  }

  return {
    riskLevel,
    guidelineNotes: notes,
    nextFollowupDays,
    requiresSupervisorApproval,
    isValidRange: true,
  };
}

export function extractAshaDutiesFromComments(comments: string): string[] {
  const duties: string[] = [];
  const lower = comments.toLowerCase();
  if (/(iron|ifa|goli)/.test(lower)) duties.push('IFA (Iron) tablets issued');
  if (/(calcium|ca)/.test(lower)) duties.push('Calcium tablets issued');
  if (/(tt|td|vaccine|tika|immuniz|bcg|opv|penta|measles)/.test(lower)) {
    duties.push('Immunization checked/given');
  }
  if (/(ors|zinc)/.test(lower)) duties.push('ORS / Zinc counseling');
  if (/(weight|wazan|weighing)/.test(lower)) duties.push('Weight recorded');
  if (/(breastfeed|feed|nutrition|poshan)/.test(lower)) duties.push('Nutrition counseling');
  if (duties.length === 0 && comments.trim().length > 0) {
    duties.push('Home visit counseling logged');
  }
  return duties;
}

export function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}
