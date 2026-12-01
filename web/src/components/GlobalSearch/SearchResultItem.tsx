/** One search hit row — locations always show an empty/filled star. Visual only. */

import { Icon } from '../icons/Icon';
import type { Line, Place, SearchResult, Stop } from '../../types';
import { formatRailFinalCity } from '../../lib/lineCategory';
import { isHeavyRailRoute, railTrainNumber } from '../../lib/railLabel';
import { SearchFavButton } from './SearchFavButton';
import { RouteBadge } from '../common/RouteBadge';
import { operatorColor } from '../../lib/operatorColor';
import { getLocale, t } from '../../lib/i18n';
import { formatDistance } from '../../lib/format';

interface SearchResultItemProps {
  result: SearchResult;
  index: number;
  placeFavored: boolean;
  stopFavored: boolean;
  lineFavored: boolean;
  onPickLine: (line: Line) => void;
  onPickPlace: (place: Place) => void;
  onPickStop: (stop: Stop) => void;
  onTogglePlace: (place: Place) => void;
  onToggleStop: (stop: Stop) => void;
  onToggleLine: (line: Line) => void;
}

export function SearchResultItem({
  result: r,
  index: i,
  placeFavored,
  stopFavored,
  lineFavored,
  onPickLine,
  onPickPlace,
  onPickStop,
  onTogglePlace,
  onToggleStop,
  onToggleLine,
}: SearchResultItemProps) {
  if (r.kind === 'line') {
    const line: Line = {
      id: String(r.id ?? r.index ?? i),
      index: r.index ?? Number(r.id) ?? 0,
      shortName: r.shortName || r.displayName || '',
      longName: r.longName || '',
      displayName: r.displayName || r.shortName || '',
      type: r.type ?? 3,
      typeName: r.typeName || 'bus',
      color: r.color,
      agency: r.agency,
      agencyId: r.agencyId,
    };
    const isTram =
      (line.typeName || '').toLowerCase() === 'tram' ||
      (line.typeName || '').toLowerCase() === 'subway' ||
      line.type === 0 ||
      line.type === 1;
    const rail = isHeavyRailRoute(line);
    const badgeLabel = rail ? railTrainNumber(line) : line.displayName;
    const subtitle = rail
      ? formatRailFinalCity(line.longName) || line.longName || t('Line')
      : line.longName || t('Line');
    return (
      <li className="search-result-row">
        <button type="button" className="suggestions__row" onClick={() => onPickLine(line)}>
          <RouteBadge
            className="suggestions__line-badge"
            label={badgeLabel}
            typeName={isTram ? 'tram' : line.typeName || 'bus'}
            color={line.color}
            accentColor={operatorColor(line)}
          />
          <span className="suggestions__text">
            <span className="suggestions__name">{subtitle}</span>
          </span>
        </button>
        <SearchFavButton
          favored={lineFavored}
          label={badgeLabel || 'line'}
          onToggle={() => onToggleLine(line)}
        />
      </li>
    );
  }

  if (r.lat == null || r.lon == null) return null;

  // Locations (places + stops): always show an empty star until favourited.
  const isStop = r.kind === 'stop' || (r.kind !== 'place' && Boolean(r.id));
  const place: Place = {
    label: r.name,
    lat: r.lat,
    lon: r.lon,
    stopId: isStop ? r.id : undefined,
  };

  if (isStop && r.id) {
    const stop: Stop = {
      id: r.id,
      name: r.name,
      lat: r.lat,
      lon: r.lon,
      code: r.code,
    };
    // How far it is tells same-named stops in different cities apart ("52 km").
    // The English name is for the English app only.
    const stopMeta = [
      r.distance != null ? formatDistance(r.distance) : '',
      getLocale() === 'en' ? r.nameEn : '',
      r.code ? t('Stop {code}', { code: r.code }) : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <li className="search-result-row">
        <button type="button" className="suggestions__row" onClick={() => onPickStop(stop)}>
          <span className="suggestions__icon suggestions__icon--stop" aria-hidden="true">
            <Icon name="bus" size={18} />
          </span>
          <span className="suggestions__text">
            <span className="suggestions__name">{r.name}</span>
            {stopMeta && <span className="suggestions__meta">{stopMeta}</span>}
          </span>
        </button>
        <SearchFavButton
          favored={stopFavored}
          label={r.name}
          onToggle={() => onToggleStop(stop)}
        />
      </li>
    );
  }

  return (
    <li className="search-result-row">
      <button type="button" className="suggestions__row" onClick={() => onPickPlace(place)}>
        <span className="suggestions__icon suggestions__icon--pin" aria-hidden="true">
          <Icon name="place" size={18} />
        </span>
        <span className="suggestions__text">
          <span className="suggestions__name">{r.name}</span>
        </span>
      </button>
      <SearchFavButton
        favored={placeFavored}
        label={r.name}
        onToggle={() => onTogglePlace(place)}
      />
    </li>
  );
}
