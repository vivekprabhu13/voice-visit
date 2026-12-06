import React from 'react';
import { Check, ClipboardList, ShieldAlert, X } from 'lucide-react';
import type { ActionLogEntry, SavedVisitRecord } from '../types/visit.ts';

interface SupervisorPanelProps {
  visits: SavedVisitRecord[];
  actionLogs: ActionLogEntry[];
  busyVisitId: string | null;
  onDecision: (visitId: string, decision: 'approved' | 'rejected') => Promise<void>;
}

export function SupervisorPanel({
  visits,
  actionLogs,
  busyVisitId,
  onDecision,
}: SupervisorPanelProps) {
  const pendingVisits = visits.filter((v) => v.approvalStatus === 'pending');

  return (
    <div className="space-y-4 p-3.5 lg:p-0">
      {/* Summary Strip */}
      <div className="grid grid-cols-3 gap-2.5">
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <span className="block text-[11px] text-slate-500">Visits Saved</span>
          <span className="font-mono-tabular mt-0.5 block text-xl font-bold text-slate-900">
            {visits.length}
          </span>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <span className="block text-[11px] text-slate-500">Pending Review</span>
          <span className="font-mono-tabular mt-0.5 block text-xl font-bold text-rose-700">
            {pendingVisits.length}
          </span>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <span className="block text-[11px] text-slate-500">Agent Actions</span>
          <span className="font-mono-tabular mt-0.5 block text-xl font-bold text-teal-800">
            {actionLogs.length}
          </span>
        </div>
      </div>

      {/* Pending Approvals */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
          <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900">
            <ShieldAlert className="h-4 w-4 text-rose-600" />
            Supervisor / ANM Approvals
          </h2>
          <span className="font-mono-tabular text-xs text-slate-500">
            {pendingVisits.length} pending
          </span>
        </div>

        {pendingVisits.length === 0 ? (
          <p className="mt-3 text-xs text-slate-500">
            No high-risk referrals awaiting approval right now.
          </p>
        ) : (
          <div className="mt-3 space-y-2.5">
            {pendingVisits.map((visit) => (
              <div
                key={visit.visitId}
                className="rounded-xl border border-rose-200 bg-rose-50/60 p-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-display text-sm font-semibold text-slate-900">
                      {visit.patientName}
                    </p>
                    <p className="text-slate-600">
                      {visit.village} · w/o {visit.husbandName} · {visit.stageMonths} mo.{' '}
                      {visit.stageType === 'pregnant' ? 'Pregnant' : 'Baby'}
                    </p>
                  </div>
                  <span className="font-mono-tabular font-semibold text-rose-800">
                    BP {visit.bpSystolic}/{visit.bpDiastolic}
                  </span>
                </div>

                <p className="mt-1.5 text-slate-700">{visit.guidelineNotes[0]}</p>

                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyVisitId === visit.visitId}
                    onClick={() => void onDecision(visit.visitId, 'approved')}
                    className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-teal-700 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    Approve Referral
                  </button>
                  <button
                    type="button"
                    disabled={busyVisitId === visit.visitId}
                    onClick={() => void onDecision(visit.visitId, 'rejected')}
                    className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
                  >
                    <X className="h-4 w-4" />
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Live Agent Action Timeline */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
          <h2 className="font-display text-sm font-semibold text-slate-900">
            Live Agent Action Timeline
          </h2>
          <span className="text-xs text-slate-500">Tool calls & latency</span>
        </div>

        <div className="mt-2.5 max-h-56 divide-y divide-slate-100 overflow-y-auto">
          {actionLogs.slice(0, 12).map((entry) => (
            <div
              key={entry.id}
              className="flex items-start justify-between gap-2 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-mono-tabular text-[11px] text-slate-400">
                    {entry.timestamp}
                  </span>
                  <span
                    className={`font-mono-tabular font-semibold ${
                      entry.status === 'flagged'
                        ? 'text-rose-700'
                        : entry.status === 'warning'
                          ? 'text-amber-700'
                          : entry.status === 'undone'
                            ? 'text-slate-500'
                            : 'text-teal-800'
                    }`}
                  >
                    {entry.tool}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-slate-700">{entry.summary}</p>
              </div>
              <span className="font-mono-tabular shrink-0 text-[11px] text-slate-500">
                {entry.latencyMs} ms
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Saved Visit Records */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
          <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900">
            <ClipboardList className="h-4 w-4 text-teal-700" />
            Recorded Visits
          </h2>
          <span className="font-mono-tabular text-xs text-slate-500">
            {visits.length} total
          </span>
        </div>

        <div className="mt-2.5 space-y-2.5">
          {visits.map((v) => (
            <div
              key={v.visitId}
              className="rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-display font-semibold text-slate-900">
                  {v.patientName} · {v.village}
                </span>
                <span className="font-mono-tabular font-semibold text-slate-800">
                  {v.bpSystolic}/{v.bpDiastolic}
                </span>
              </div>
              <p className="mt-0.5 text-slate-600">
                w/o {v.husbandName} · {v.stageMonths} mo.{' '}
                {v.stageType === 'pregnant' ? 'Pregnant' : 'Baby'} · Follow-up {v.nextFollowupDate}
              </p>
              <p className="mt-1 text-slate-700">{v.comments}</p>
              {v.approvalStatus !== 'not_required' && (
                <p
                  className={`mt-1 font-semibold ${
                    v.approvalStatus === 'approved'
                      ? 'text-teal-800'
                      : v.approvalStatus === 'rejected'
                        ? 'text-slate-600'
                        : 'text-rose-700'
                  }`}
                >
                  Referral status: {v.approvalStatus.toUpperCase()}
                </p>
              )}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
