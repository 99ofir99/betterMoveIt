import { formatLineLongName, formatRailFinalCity } from '../../lib/lineCategory';
import { isHeavyRailRoute, railTrainNumber } from '../../lib/railLabel';
import { isLightRailRoute } from '../../lib/transportMode';
import { LineEndpoints } from '../shared/LineEndpoints';
import { LineBadge } from '../shared/LineBadge';
import type { LineRowProps } from './types';
import { operatorColor } from '../../lib/operatorColor';

function lineBadgeMode(line: LineRowProps['line']): 'bus' | 'rail' | 'tram' {
  if (isLightRailRoute(line)) return 'tram';
  const tn = (line.typeName || '').toLowerCase();
  if (tn === 'rail' || line.type === 2 || (line.type != null && line.type >= 100 && line.type < 200)) {
    return 'rail';
  }
  return 'bus';
}

export function LineRow({ line, onOpen, showDivider = true }: LineRowProps) {
  const rail = isHeavyRailRoute(line);
  const name = rail ? railTrainNumber(line) : line.displayName || line.shortName;
  // A train line shows both ends ("Nahariya ↔ Modi'in"); a single train its last stop.
  const subtitle = rail && !line.trainLine
    ? formatRailFinalCity(line.longName) || formatLineLongName(line.longName)
    : formatLineLongName(line.longName);

  return (
    <div className={`line-row ${showDivider ? 'line-row--divided' : ''}`}>
      <button type="button" className="line-row__btn" onClick={() => onOpen(line)}>
        <LineBadge label={name} mode={lineBadgeMode(line)} accentColor={operatorColor(line)} />
        <span className="line-row__name" dir="auto">
          <LineEndpoints text={subtitle} />
        </span>
      </button>
    </div>
  );
}
