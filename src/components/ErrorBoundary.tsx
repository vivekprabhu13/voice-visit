import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { formatUserFriendlyFirestoreError } from '../lib/firestoreErrors.ts';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: formatUserFriendlyFirestoreError(error),
    };
  }

  componentDidCatch(error: unknown) {
    console.error('[VoiceVisit ErrorBoundary]', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#E9EDF2] p-4">
          <div className="w-full max-w-sm rounded-2xl border border-rose-200 bg-white p-5 text-slate-900 shadow-sm">
            <div className="flex items-center gap-2 text-rose-700">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h1 className="font-display text-base font-bold">VoiceVisit Recovery</h1>
            </div>
            <p className="mt-2.5 text-sm leading-relaxed text-slate-700">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-800"
            >
              <RefreshCw className="h-4 w-4" />
              Reload VoiceVisit
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
