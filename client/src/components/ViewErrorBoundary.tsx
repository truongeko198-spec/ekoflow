import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import i18n from '../i18n';

interface ViewErrorBoundaryProps {
  resetKey?: string;
  children: React.ReactNode;
}

interface ViewErrorBoundaryState {
  error: Error | null;
}

export class ViewErrorBoundary extends React.Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  state: ViewErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ViewErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[EkoFlow] View crashed:', error, info?.componentStack);
  }

  componentDidUpdate(prev: ViewErrorBoundaryProps) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (!this.state.error) return this.props.children;
    const t = (key: string) => i18n.t(`common:viewError.${key}`);
    return (
      <div className="flex-1 flex items-center justify-center p-8" role="alert" data-testid="view-error-boundary">
        <div className="max-w-sm text-center space-y-3">
          <AlertTriangle className="w-8 h-8 mx-auto text-[#D97706]" />
          <div className="text-sm font-bold">{t('title')}</div>
          <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('hint')}
          </div>
          <div className="flex justify-center gap-2">
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {t('retry')}
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="studio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {t('reload')}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
