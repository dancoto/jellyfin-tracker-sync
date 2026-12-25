import type { MediaServerType } from '../shared/config';

export type { MediaServerType };

export interface RawJellyfinPayload extends Record<string, any> {
  NotificationType?: string;
  NotificationUsername?: string;
  Username?: string;
  UserId?: string;
  ItemType?: string;
  ItemId?: string;
  Name?: string;
  SeriesName?: string;
  SeriesId?: string;
  SeasonNumber?: number;
  EpisodeNumber?: number;
  EpisodeNumberEnd?: number;
  IndexNumberEnd?: number;
  Year?: number;
  PlaybackPositionTicks?: number;
  RunTimeTicks?: number;
  Played?: boolean;
  LibraryName?: string;
  Library?: string;
  CollectionName?: string;
  Path?: string;
}

export interface RawEmbyPayload extends Record<string, any> {
  Event?: string;
  Title?: string;
  Description?: string;
  Date?: string;
  Server?: {
    Name?: string;
    Id?: string;
    Version?: string;
  };
  User?: {
    Name?: string;
    Id?: string;
  };
  PlaybackInfo?: {
    PlayedToCompletion?: boolean;
    PositionTicks?: number;
    PlaylistIndex?: number;
    PlaylistLength?: number;
    PlaylistItemId?: string;
  };
  Item?: {
    Id?: string | number;
    Name?: string;
    Type?: string;
    MediaType?: string;
    SeriesName?: string;
    SeriesId?: string | number;
    SeasonId?: string | number;
    SeasonName?: string;
    ParentIndexNumber?: number | null;
    IndexNumber?: number | null;
    IndexNumberEnd?: number | null;
    ProductionYear?: number | null;
    RunTimeTicks?: number | null;
    Path?: string;
    ProviderIds?: Record<string, string | number | null | undefined>;
    SeriesProviderIds?: Record<string, string | number | null | undefined>;
  };
}

export type RawMediaServerPayload = RawJellyfinPayload | RawEmbyPayload;

export interface NormalizedPlaybackEvent {
  serverType?: MediaServerType;
  notificationType: string;
  username: string;
  itemType: 'Episode' | 'Movie' | 'Series' | 'Season' | 'Other';
  itemId?: string;
  name: string;
  seriesName?: string;
  seriesId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  episodeNumberEnd?: number;
  year?: number;
  libraryName?: string;
  path?: string;
  playbackPositionTicks: number;
  runTimeTicks: number;
  progressPercentage: number;
  isCompleted: boolean;
  providerIds: {
    tvdb?: string;
    tmdb?: string;
    imdb?: string;
    [key: string]: string | undefined;
  };
  seriesProviderIds: {
    tvdb?: string;
    tmdb?: string;
    imdb?: string;
    [key: string]: string | undefined;
  };
}

export interface MediaServerUser {
  id: string;
  name: string;
}

export interface MediaServerVirtualFolder {
  name: string;
  itemId: string;
  collectionType?: string;
}

export interface MediaServerItem {
  Id: string;
  Name?: string;
  Type?: string;
  SeriesId?: string;
  SeriesName?: string;
  SeasonName?: string;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  ProviderIds?: Record<string, string>;
  LocationType?: string;
  Path?: string;
  Container?: string;
}

export interface GetItemsParams {
  parentId?: string;
  ids?: string[];
  includeItemTypes?: string[];
  recursive?: boolean;
  startIndex?: number;
  limit?: number;
  fields?: string[];
}

export interface MediaServerClient {
  readonly type: MediaServerType;
  readonly label: string;
  getSeriesProviderIds(
    seriesId?: string,
    options?: { forceRefresh?: boolean },
  ): Promise<Record<string, string> | null>;
  getLibraryName(itemId?: string): Promise<string | null>;
  getUsers(): Promise<MediaServerUser[]>;
  getVirtualFolders(): Promise<MediaServerVirtualFolder[]>;
  getItems(params: GetItemsParams): Promise<MediaServerItem[]>;
  getItemById(itemId: string, fields?: string[]): Promise<MediaServerItem | null>;
  setCachedSeries(seriesId: string, providerIds: Record<string, string>): void;
  setCachedLibrary(itemId: string, libraryName: string): void;
  clearCache(): void;
}
