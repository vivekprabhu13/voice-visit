import React, { useMemo, useState } from 'react';
import { BookOpen, ChevronDown, ChevronUp, MessageSquarePlus, Search } from 'lucide-react';
import type { AshaDutyItem } from '../data/ashaGuidelines.ts';
import type { PatientRecord } from '../types/visit.ts';

interface PatientRosterProps {
  patients: PatientRecord[];
  ashaDuties: AshaDutyItem[];
  onStartVisit: (patient: PatientRecord) => void;
}

export function PatientRoster({ patients, ashaDuties, onStartVisit }: PatientRosterProps) {
  const [query, setQuery] = useState('');
  const [showDuties, setShowDuties] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return patients;
    return patients.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.village.toLowerCase().includes(q) ||
        p.husbandName.toLowerCase().includes(q)
    );
  }, [patients, query]);

  return (
    <div className="flex h-full flex-col bg-[#F7F8FA]">
      <div className="border-b border-slate-200 bg-white p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, village, or husband..."
            className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none"
          />
        </div>

        <button
          type="button"
          onClick={() => setShowDuties((prev) => !prev)}
          className="mt-2.5 flex min-h-[40px] w-full items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
        >
          <span className="flex items-center gap-2">
            <BookOpen className="h-3.5 w-3.5 text-teal-700" />
            ASHA Worker Duties Guide
          </span>
          {showDuties ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>

        {showDuties && (
          <div className="mt-2 space-y-2.5 rounded-xl border border-slate-200 bg-white p-3 text-xs">
            {ashaDuties.map((group) => (
              <div key={group.category}>
                <p className="font-display font-semibold text-slate-900">{group.category}</p>
                <ul className="mt-1 space-y-1 text-slate-600">
                  {group.duties.map((duty) => (
                    <li key={duty} className="leading-snug">
                      • {duty}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex-1 divide-y divide-slate-200 overflow-y-auto bg-white">
        {filtered.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-500">
            No matching beneficiaries found.
          </div>
        ) : (
          filtered.map((patient) => {
            const isHighBp = patient.lastBpSystolic >= 140 || patient.lastBpDiastolic >= 90;
            return (
              <div
                key={patient.id}
                className="flex items-center justify-between gap-3 px-3.5 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <p className="truncate font-display text-sm font-semibold text-slate-900">
                      {patient.name}
                    </p>
                    <span className="font-mono-tabular shrink-0 text-xs text-slate-500">
                      {patient.age}y
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-slate-600">
                    {patient.village} · w/o {patient.husbandName}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    <span className="font-medium text-slate-700">
                      {patient.stageMonths} mo. {patient.stageType === 'pregnant' ? 'Pregnant' : 'Baby'}
                    </span>
                    <span aria-hidden="true"> · </span>
                    <span
                      className={`font-mono-tabular font-medium ${
                        isHighBp ? 'text-rose-700' : 'text-slate-700'
                      }`}
                    >
                      BP {patient.lastBpSystolic}/{patient.lastBpDiastolic}
                    </span>
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onStartVisit(patient)}
                  className="flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-teal-700 bg-teal-50 px-3 py-2 text-xs font-semibold text-teal-800 transition-colors hover:bg-teal-700 hover:text-white active:scale-[0.98]"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  Visit
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
