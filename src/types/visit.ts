export type StageType = 'pregnant' | 'baby';

export type RiskLevel = 'normal' | 'elevated' | 'high_risk' | 'out_of_range';

export type ApprovalStatus = 'not_required' | 'pending' | 'approved' | 'rejected';

export interface PatientRecord {
  id: string;
  name: string;
  age: number;
  village: string;
  husbandName: string;
  stageType: StageType;
  stageMonths: number;
  lastBpSystolic: number;
  lastBpDiastolic: number;
  lastVisitDate: string;
  lastComments: string;
}

export interface StagedVisitDraft {
  draftId: string;
  patientId: string;
  patientName: string;
  village: string;
  husbandName: string;
  stageType: StageType;
  stageMonths: number;
  bpSystolic: number;
  bpDiastolic: number;
  comments: string;
  ashaDutiesCompleted: string[];
  riskLevel: RiskLevel;
  guidelineNotes: string[];
  nextFollowupDays: number;
  nextFollowupDate: string;
  requiresSupervisorApproval: boolean;
  version: number;
}

export interface SavedVisitRecord {
  visitId: string;
  patientId: string;
  patientName: string;
  village: string;
  husbandName: string;
  stageType: StageType;
  stageMonths: number;
  bpSystolic: number;
  bpDiastolic: number;
  comments: string;
  ashaDutiesCompleted: string[];
  riskLevel: RiskLevel;
  guidelineNotes: string[];
  nextFollowupDate: string;
  approvalStatus: ApprovalStatus;
  recordedAt: string;
  version: number;
}

export interface ActionLogEntry {
  id: string;
  timestamp: string;
  tool: string;
  summary: string;
  latencyMs: number;
  status: 'ok' | 'flagged' | 'warning' | 'undone';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  stagedDraft?: StagedVisitDraft;
  savedVisit?: SavedVisitRecord;
  candidates?: PatientRecord[];
  actionLogs?: ActionLogEntry[];
  totalLatencyMs?: number;
}
