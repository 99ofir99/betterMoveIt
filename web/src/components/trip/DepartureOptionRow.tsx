/** Shared Moovit-style departure row with arrival-accuracy colors (v5.125). */

import { type ReactNode } from 'react';
import { formatClock12h } from '../../lib/format';
import {
  accuracyCaption,
  confidenceClass,
  formatDelayLabel,
  formatEtaLabel,
  formatSignalUpdated,
  isLiveConfidence,
  resolveConfidence,
  resolveSource,
  shouldShowRelativeEta,
} from '../../lib/arrivalAccuracy';
import { railTrainNumber, transitDestinationLabel } from '../../lib/railLabel';
import { RouteBadge } from '../common/RouteBadge';
import { LiveSignalIcon } from '../icons';
import type { DepartureGroup, DepartureNext } from '../../types';
import type { OptionRowProps } from './types';
import { t } from '../../lib/i18n';

function EtaPillContent({ next }: { next: DepartureNext | null | undefined }) {
  const minutes = next != null ? Math.max(0, next.minutes) : null;
  const confidence = resolveConfidence(next);
  const live = isLiveConfidence(confidence);
  const showRelative = minutes != null && shouldShowRelativeEta(minutes);
  const label =
    minutes == null ? '—' : formatEtaLabel(minutes, { departureSec: next?.departure });

  return (
    <>
      {live && confidence !== 'off_route' && (
        <LiveSignalIcon size={12} className="ld-signal-icon" />
      )}
      {confidence === 'off_route' && (
        <span className="ld-option__warn" aria-label={t("Off route")}>
          !
        </span>
      )}
      {minutes != null && showRelative && minutes > 0 && !label.includes(':') ? (
        <>
          <span className="ld-option__minutes">{minutes}</span>
          <span className="ld-option__unit">{t("min")}</span>
        </>
      ) : (
        <span
          className={`ld-option__minutes${
            minutes != null && !showRelative ? ' ld-option__minutes--clock' : ''
          }`}
        >
          {label}
        </span>
      )}
    </>
  );
}

function LineInfo({
  group,
  confidence,
  source,
  delayLabel,
  updatedLabel,
  live,
  delayLate,
}: {
  group: DepartureGroup;
  confidence: ReturnType<typeof resolveConfidence>;
  source: ReturnType<typeof resolveSource>;
  delayLabel: string | null;
  updatedLabel: string | null;
  live: boolean;
  delayLate: boolean;
}) {
  const badgeLabel = railTrainNumber(group.route, group.headsign);
  const destination = transitDestinationLabel(group.route, group.headsign);

  return (
    <>
      <RouteBadge
        label={badgeLabel}
        typeName={group.route.typeName}
        color={group.route.color}
      />
      <div className="ld-option__info">
        <div className="ld-option__headline">
          {group.platform && <span>{t("Platform:")} {group.platform}</span>}
          {group.platform && destination && (
            <span className="ld-option__dot" aria-hidden="true">
              •
            </span>
          )}
          {destination ? (
            <span className="ld-option__headsign" dir="auto">
              {destination}
            </span>
          ) : null}
        </div>
        <div className={`ld-option__acc-label ${confidenceClass(confidence)}`}>
          {accuracyCaption(confidence, source)}
        </div>
        {delayLabel && (
          <div className={`ld-option__delay${delayLate ? ' is-late' : ' is-early'}`}>
            {delayLabel}
          </div>
        )}
        {updatedLabel && live && <div className="ld-option__updated">{updatedLabel}</div>}
      </div>
    </>
  );
}

function HitWrap({
  selectable,
  onSelect,
  highlighted,
  label,
  children,
}: {
  selectable: boolean;
  onSelect?: () => void;
  highlighted?: boolean;
  label: string;
  children: ReactNode;
}) {
  if (selectable && onSelect) {
    return (
      <button
        type="button"
        className="ld-option__hit"
        onClick={onSelect}
        aria-pressed={highlighted === true}
        aria-label={t('Select line {line}', { line: label })}
      >
        {children}
      </button>
    );
  }
  return (
    <div className="ld-option__hit" aria-label={t('Line {line}', { line: label })}>
      {children}
    </div>
  );
}

export function DepartureOptionRow({ group, highlighted, onSelect }: OptionRowProps) {
  const first = group.next[0];
  const second = group.next[1];
  const confidence = resolveConfidence(first);
  const source = resolveSource(first);
  const live = isLiveConfidence(confidence);
  const minutes = first != null ? Math.max(0, first.minutes) : null;
  const showRelative = minutes != null && shouldShowRelativeEta(minutes);
  const delayLabel = formatDelayLabel(first?.delayMin);
  const updatedLabel = formatSignalUpdated(first);
  const selectable = onSelect != null;
  const className = [
    'ld-option',
    highlighted ? 'ld-option--highlight' : '',
    selectable ? 'ld-option--selectable' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={className}>
      <div className="ld-option__main">
        <HitWrap
          selectable={selectable}
          onSelect={onSelect ? () => onSelect(group.route) : undefined}
          highlighted={highlighted}
          label={railTrainNumber(group.route, group.headsign)}
        >
          <LineInfo
            group={group}
            confidence={confidence}
            source={source}
            delayLabel={delayLabel}
            updatedLabel={updatedLabel}
            live={live}
            delayLate={Boolean(first?.delayMin && first.delayMin > 0)}
          />
        </HitWrap>

        <div className="ld-option__eta">
          <div className={`ld-option__pill ${confidenceClass(confidence)}`}>
            <EtaPillContent next={first} />
          </div>
          {first != null && showRelative && (
            <div className="ld-option__times">
              {formatClock12h(first.departure)}
              {second != null && `, ${formatClock12h(second.departure)}`}
            </div>
          )}
          {first != null && !showRelative && second != null && (
            <div className="ld-option__times">{formatClock12h(second.departure)}</div>
          )}
        </div>
      </div>
    </div>
  );
}
