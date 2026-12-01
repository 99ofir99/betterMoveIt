import type { FavoriteLine, FavoritePlace, FavoriteStop, LatLon, Place, Stop } from '../../types';

export interface FavoritesTabProps {
  onPlanTo: (place: Place) => void;
  onOpenStop: (stop: Stop) => void;
  onOpenLine: (lineId: string) => void;
  onGoDirections: () => void;
  onAddPlace?: () => void;
  /** Map bias for place search when setting Home / Work. */
  searchBias?: LatLon | null;
}

export interface SetPlacePickerProps {
  /** 'custom' = the Add button: pick any place, then name it. */
  kind: 'home' | 'work' | 'custom';
  bias: LatLon | null;
  onClose: () => void;
  onPickPlace: (place: Place) => void;
  onPickCurrentLocation: () => void;
  onChooseOnMap?: () => void;
}

export interface SavePlaceSheetProps {
  place: Place;
  /** Home / Work already saved (choosing it again replaces that one). */
  hasHome: boolean;
  hasWork: boolean;
  onSave: (kind: 'home' | 'work' | 'custom', name: string) => void;
  onCancel: () => void;
}

export interface PlaceRowProps {
  kind: 'home' | 'work' | 'custom';
  place?: FavoritePlace;
  label?: string;
  onSet: () => void;
  onGo: () => void;
  onClear: () => void;
  /** Save a hand-typed address, and for a named place its new name. */
  onEditAddress?: (address: string, name?: string) => void;
}

export interface StopRowProps {
  item: FavoriteStop;
  onOpen: () => void;
  onRemove: () => void;
}

export interface LineRowProps {
  item: FavoriteLine;
  onOpen: () => void;
  onRemove: () => void;
}

export interface SectionHeaderProps {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  actionAriaLabel?: string;
}
