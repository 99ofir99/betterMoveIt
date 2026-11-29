/**
 * Moovit corridor badge: one bus chip with `37 / 66 / 51 / 50 / 1`.
 * Extra numbers clip at the row edge — no tip text, no info mark.
 */

import { RouteBadge } from './RouteBadge';
import { formatBundledLineLabel, lineLabel } from './bundledLineLabel';
import type { BundledLineBadgeProps } from './types';
import { t } from '../../lib/i18n';
import { operatorColor, sharedOperatorColor } from '../../lib/operatorColor';

export function BundledLineBadge({ routes, className }: BundledLineBadgeProps) {
  if (!routes.length) return null;

  if (routes.length === 1) {
    const r = routes[0]!;
    return (
      <RouteBadge
        label={lineLabel(r)}
        typeName={r.typeName}
        color={r.color}
        accentColor={operatorColor(r)}
        className={className}
      />
    );
  }

  const label = formatBundledLineLabel(routes);
  const primary = routes[0]!;
  // Same-operator corridors share a strip; mixed corridors use the primary
  // line's company colour (never fall back to generic teal).
  const accent = sharedOperatorColor(routes) ?? operatorColor(primary);

  return (
    <RouteBadge
      label={label}
      typeName={primary.typeName}
      color={primary.color}
      accentColor={accent}
      className={['route-badge--bundled', className].filter(Boolean).join(' ')}
      title={label}
      ariaLabel={t('Lines {line}', { line: label })}
    />
  );
}
