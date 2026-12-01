export interface LiveToastState {
  /** Changes on every Live location press so the toast re-animates. */
  key: number;
  /** null while the first answer is pending. */
  count: number | null;
}

export interface LiveToastProps {
  /** The last live request failed (server or network), as opposed to no buses. */
  failed?: boolean;
  toast: LiveToastState | null;
  /** Tracked line numbers (bus lines only). */
  lines: string[];
  onDismiss: () => void;
  /** Turn Live location off. */
  onTurnOff: () => void;
}
