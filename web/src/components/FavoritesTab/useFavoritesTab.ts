/**
 * Favourites tab logic — load/persist Home/Work/stops/lines.
 */

import { useCallback, useEffect, useState } from 'react';
import type { Place } from '../../types';
import { api } from '../../lib/api';
import {
  FAVORITES_CHANGED_EVENT,
  customPlaceId,
  loadFavorites,
  removePlace,
  saveFavorites,
  toggleFavoriteLine,
  toggleFavoriteStop,
  upsertPlace,
  type FavoritesState,
} from '../../lib/favorites';
import { t } from '../../lib/i18n';
import { smartPlaceSearch } from '../../lib/smartPlaces';
import { fillPlaceAddress, fillSavedPlaceAddresses } from '../../lib/placeAddress';

export function useFavoritesTab() {
  const [favs, setFavs] = useState<FavoritesState>(() => loadFavorites());
  const [settingKind, setSettingKind] = useState<'home' | 'work' | 'custom' | null>(null);
  /** Picked in the Add flow, waiting for a name and type. */
  const [pendingPlace, setPendingPlace] = useState<Place | null>(null);

  useEffect(() => {
    const refresh = () => setFavs(loadFavorites());
    refresh();
    window.addEventListener(FAVORITES_CHANGED_EVENT, refresh);
    fillSavedPlaceAddresses();
    return () => window.removeEventListener(FAVORITES_CHANGED_EVENT, refresh);
  }, []);

  const beginSetSlot = useCallback((kind: 'home' | 'work' | 'custom') => {
    setSettingKind(kind);
  }, []);

  const cancelSetSlot = useCallback(() => {
    setSettingKind(null);
  }, []);

  const confirmPlace = useCallback(
    (place: Place) => {
      if (!settingKind) return;
      if (settingKind === 'custom') {
        setPendingPlace(place);
        setSettingKind(null);
        return;
      }
      const labelDefault = settingKind === 'home' ? 'Home' : 'Work';
      setFavs(upsertPlace(settingKind, place, labelDefault));
      fillPlaceAddress(settingKind, place, labelDefault);
      setSettingKind(null);
    },
    [settingKind]
  );

  const confirmCurrentLocation = useCallback(() => {
    if (!settingKind) return;
    const kind = settingKind;
    const labelDefault = kind === 'home' ? 'Home' : 'Work';
    setSettingKind(null);

    if (!navigator.geolocation) {
      window.alert(t('Location is not available on this device.'));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        void api.reverseGeocode(lat, lon).then((address) => {
          const place: Place = {
            label: address || labelDefault,
            lat,
            lon,
          };
          if (kind === 'custom') setPendingPlace(place);
          else setFavs(upsertPlace(kind, place, labelDefault));
        });
      },
      () => window.alert(t('Could not get your location. Check permissions.'))
    );
  }, [settingKind]);

  /** Add flow, last step: save the picked place as Home, Work or a named place. */
  const savePending = useCallback(
    (kind: 'home' | 'work' | 'custom', name: string) => {
      const place = pendingPlace;
      setPendingPlace(null);
      if (!place) return;
      if (kind === 'custom') {
        setFavs(upsertPlace('custom', place, name.trim() || place.label));
      } else {
        const labelDefault = kind === 'home' ? 'Home' : 'Work';
        setFavs(upsertPlace(kind, place, labelDefault));
        fillPlaceAddress(kind, place, labelDefault);
      }
    },
    [pendingPlace]
  );

  /**
   * Edit a saved place: a new name (named places) and a hand-typed address. When the
   * address is an exact street-and-number match the place moves there (routes used to
   * keep leading to the old spot); text the map does not know only changes the label.
   */
  const editAddress = useCallback((id: string, address: string, name?: string) => {
    let currentId = id;
    const apply = (at?: { lat: number; lon: number }) => {
      const state = loadFavorites();
      const fav = state.places.find((p) => p.id === currentId);
      if (!fav) return;
      const place: Place = { ...fav.place, label: address || fav.place.label, ...(at ?? {}) };
      const next = {
        ...fav,
        id: fav.kind === 'custom' ? customPlaceId(place) : fav.id,
        label: fav.kind === 'custom' && name ? name : fav.label,
        place,
      };
      const updated = { ...state, places: state.places.map((p) => (p.id === currentId ? next : p)) };
      saveFavorites(updated);
      setFavs(updated);
      currentId = next.id;
    };
    const fav = loadFavorites().places.find((p) => p.id === id);
    if (!fav) return;
    apply();
    if (!address || address === fav.place.label || !/\d/.test(address)) return;
    void smartPlaceSearch(address, fav.place)
      .then((found) => {
        const hit = found.addresses[0];
        if (hit && Number.isFinite(hit.lat) && Number.isFinite(hit.lon)) {
          apply({ lat: hit.lat!, lon: hit.lon! });
        }
      })
      .catch(() => {});
  }, []);

  const clearPlace = useCallback((id: string) => {
    setFavs(removePlace(id));
  }, []);

  const removeStop = useCallback((stop: FavoritesState['stops'][number]['stop']) => {
    setFavs(toggleFavoriteStop(stop));
  }, []);

  const removeLine = useCallback((line: FavoritesState['lines'][number]['line']) => {
    setFavs(toggleFavoriteLine(line));
  }, []);

  return {
    home: favs.places.find((p) => p.kind === 'home'),
    work: favs.places.find((p) => p.kind === 'work'),
    customPlaces: favs.places.filter((p) => p.kind === 'custom'),
    stops: favs.stops,
    lines: favs.lines,
    settingKind,
    beginSetSlot,
    cancelSetSlot,
    confirmPlace,
    confirmCurrentLocation,
    clearPlace,
    editAddress,
    pendingPlace,
    savePending,
    cancelPending: () => setPendingPlace(null),
    removeStop,
    removeLine,
  };
}
