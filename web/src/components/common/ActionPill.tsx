/** Colourful Moovit pill button (Start / Live location / Share / Stop). */

import type { ActionPillProps } from './types';

export function ActionPill({
  tone,
  label,
  icon,
  onClick,
  pressed,
  ariaLabel,
  className,
  badge,
  live = false,
}: ActionPillProps) {
  // Moovit keeps the "Live location" label; pressed = green glow, not a label swap.
  // Explicit flag: the Hebrew label has no "live" in it.
  const liveOn = Boolean(pressed && live);

  return (
    <button
      type="button"
      className={[
        'action-pill',
        `action-pill--${tone}`,
        pressed ? 'is-active' : '',
        liveOn ? 'action-pill--live-on' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      onClick={onClick}
      aria-label={ariaLabel ?? label}
      aria-pressed={pressed}
    >
      {liveOn && <span className="action-pill__live-dot" aria-hidden="true" />}
      <span className="action-pill__icon">{icon}</span>
      <span className="action-pill__label">{label}</span>
      {badge != null && badge > 0 && (
        <span className="action-pill__badge" aria-label={String(badge)}>
          {badge}
        </span>
      )}
    </button>
  );
}
