import type { SmsToastData } from '../types';

interface SmsAlibiToastProps {
  toast: SmsToastData | null;
  onDismiss: () => void;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Just now';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function SmsAlibiToast({ toast, onDismiss }: SmsAlibiToastProps) {
  if (!toast) return null;

  const isSimulated = toast.status.toLowerCase() === 'simulated';

  return (
    <div
      className="sms-alibi-toast"
      data-testid="sms-alibi-toast"
      role="status"
      aria-live="polite"
    >
      <div className="sms-toast-header">
        <div className="sms-toast-sender">
          <span className="sms-toast-icon" aria-hidden="true">
            📱
          </span>
          <strong>{toast.personaName}</strong>
          <span className="sms-sim-badge">
            {isSimulated ? 'SIMULATED SMS' : toast.status.toUpperCase()}
          </span>
        </div>
        <div className="sms-toast-meta">
          <span className="sms-toast-time">{formatTime(toast.timestamp)}</span>
          <button
            type="button"
            className="sms-dismiss-btn"
            onClick={onDismiss}
            aria-label="Dismiss SMS alert"
            title="Dismiss"
          >
            ✕
          </button>
        </div>
      </div>
      <div className="sms-toast-body">“{toast.message}”</div>
    </div>
  );
}
