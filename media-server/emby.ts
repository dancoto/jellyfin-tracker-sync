import { BaseMediaServerClient } from './base-client';
import type { NormalizedPlaybackEvent, RawEmbyPayload } from './types';

/**
 * Builds an Emby API URL while preserving any existing subpath and ensuring
 * the canonical `/emby` prefix is present without doubling it.
 */
export const buildEmbyUrl = (
  baseUrl: string,
  endpointPath: string,
  searchParams?: Record<string, string>,
): string => {
  const trimmedBase = baseUrl.replace(/\/+$/, '');
  const parsedBase = new URL(trimmedBase);
  const basePath = parsedBase.pathname.replace(/\/+$/, '');
  const hasEmbyPrefix = basePath.toLowerCase().endsWith('/emby');
  const apiBase = hasEmbyPrefix ? trimmedBase : `${trimmedBase}/emby`;
  const normalizedPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;

  const url = new URL(`${apiBase}${normalizedPath}`);
  if (searchParams) {
    for (const [key, value] of Object.entries(searchParams)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
};

export class EmbyClient extends BaseMediaServerClient {
  public readonly type = 'emby' as const;
  protected override readonly allowDirectItemFallback = false;

  protected buildUrl(
    baseUrl: string,
    endpointPath: string,
    searchParams?: Record<string, string>,
  ): string {
    return buildEmbyUrl(baseUrl, endpointPath, searchParams);
  }

  protected buildHeaders(token: string): Headers {
    const headers = new Headers();
    headers.set('X-Emby-Token', token);
    headers.set('Accept', 'application/json');
    return headers;
  }
}

const mapEmbyEventType = (rawEvent?: string): string => {
  const lower = (rawEvent ?? '').toLowerCase().trim();
  switch (lower) {
    case 'playback.start':
      return 'PlaybackStart';
    case 'playback.stop':
    case 'playback.scrobble':
      return 'PlaybackStop';
    case 'playback.pause':
      return 'PlaybackPause';
    case 'playback.unpause':
      return 'PlaybackUnpause';
    case 'item.markplayed':
    case 'user.markplayed':
    case 'library.markplayed':
    case 'item.markunplayed':
    case 'user.markunplayed':
    case 'library.markunplayed':
      return 'UserDataSaved';
    case 'library.new':
      return 'ItemAdded';
    case 'library.deleted':
      return 'ItemRemoved';
    default:
      return rawEvent || 'PlaybackStop';
  }
};

const toOptionalNumber = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  return Number.isNaN(num) ? undefined : num;
};

const toOptionalString = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  return String(value);
};

export const normalizeEmbyWebhook = (payload: RawEmbyPayload): NormalizedPlaybackEvent => {
  const rawEvent = (payload.Event ?? '').toLowerCase().trim();
  const notificationType = mapEmbyEventType(payload.Event);

  const item = payload.Item ?? {};
  const playbackInfo = payload.PlaybackInfo ?? {};

  const username =
    payload.User?.Name ?? payload.NotificationUsername ?? payload.Username ?? '';

  let itemType: 'Episode' | 'Movie' | 'Series' | 'Season' | 'Other' = 'Other';
  const rawItemType = String(item.Type ?? payload.ItemType ?? '').toLowerCase();
  if (rawItemType === 'episode') {
    itemType = 'Episode';
  } else if (rawItemType === 'movie') {
    itemType = 'Movie';
  } else if (rawItemType === 'series') {
    itemType = 'Series';
  } else if (rawItemType === 'season') {
    itemType = 'Season';
  } else if (
    (rawEvent === 'library.new' || rawEvent === 'library.deleted') &&
    item.SeriesId !== undefined &&
    item.SeriesId !== null
  ) {
    // Some Emby versions omit Item.Type on library.new/library.deleted episode payloads while including SeriesId
    itemType = 'Episode';
  }

  const itemId = toOptionalString(item.Id ?? payload.ItemId);
  const name = String(item.Name ?? payload.Name ?? '');
  const seriesName = toOptionalString(item.SeriesName ?? payload.SeriesName);
  const seriesId = toOptionalString(item.SeriesId ?? payload.SeriesId);

  const rawLibrary = toOptionalString(
    payload.LibraryName ?? payload.Library ?? (item as any).LibraryName,
  );
  const libraryName = rawLibrary && rawLibrary.toLowerCase() !== 'root' ? rawLibrary : undefined;

  const path = toOptionalString(item.Path ?? payload.Path);

  const seasonNumber = toOptionalNumber(
    item.ParentIndexNumber ?? payload.ParentIndexNumber ?? payload.SeasonNumber,
  );
  const episodeNumber = toOptionalNumber(
    item.IndexNumber ?? payload.IndexNumber ?? payload.EpisodeNumber,
  );
  const episodeNumberEnd = toOptionalNumber(
    item.IndexNumberEnd ?? payload.IndexNumberEnd ?? payload.EpisodeNumberEnd,
  );
  const year = toOptionalNumber(item.ProductionYear ?? payload.ProductionYear ?? payload.Year);

  const playbackPositionTicks = Number(
    playbackInfo.PositionTicks ??
      payload.PlaybackPositionTicks ??
      payload.SessionPlaybackPositionTicks ??
      0,
  );
  const runTimeTicks = Number(item.RunTimeTicks ?? payload.RunTimeTicks ?? 0);

  const playedToCompletion = playbackInfo.PlayedToCompletion === true;
  const isMarkPlayedEvent =
    rawEvent === 'item.markplayed' ||
    rawEvent === 'user.markplayed' ||
    rawEvent === 'library.markplayed' ||
    rawEvent === 'playback.scrobble';
  const isNonCompletionEvent =
    rawEvent === 'playback.start' ||
    rawEvent === 'playback.pause' ||
    rawEvent === 'playback.unpause' ||
    rawEvent === 'item.markunplayed' ||
    rawEvent === 'user.markunplayed' ||
    rawEvent === 'library.markunplayed' ||
    rawEvent === 'library.new' ||
    rawEvent === 'library.deleted';

  let progressPercentage = 0;
  if (runTimeTicks > 0) {
    progressPercentage = (playbackPositionTicks / runTimeTicks) * 100;
  } else if (playedToCompletion || isMarkPlayedEvent || payload.Played === true) {
    progressPercentage = 100;
  }

  const isCompleted = isNonCompletionEvent
    ? false
    : progressPercentage >= 80 ||
      playedToCompletion ||
      isMarkPlayedEvent ||
      payload.Played === true;

  const providerIds: Record<string, string | undefined> = {};
  const seriesProviderIds: Record<string, string | undefined> = {};

  const rawProviderIds = item.ProviderIds ?? payload.ProviderIds;
  if (rawProviderIds && typeof rawProviderIds === 'object') {
    for (const [k, v] of Object.entries(rawProviderIds)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        providerIds[k.toLowerCase()] = String(v).trim();
      }
    }
  }

  const rawSeriesProviderIds =
    payload.SeriesProviderIds ??
    item.SeriesProviderIds ??
    (payload.Series as any)?.ProviderIds;
  if (rawSeriesProviderIds && typeof rawSeriesProviderIds === 'object') {
    for (const [k, v] of Object.entries(rawSeriesProviderIds)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        seriesProviderIds[k.toLowerCase()] = String(v).trim();
      }
    }
  }

  if (itemType === 'Series') {
    for (const [k, v] of Object.entries(providerIds)) {
      if (v && !seriesProviderIds[k]) {
        seriesProviderIds[k] = v;
      }
    }
  }

  return {
    serverType: 'emby',
    notificationType,
    username,
    itemType,
    itemId,
    name,
    seriesName,
    seriesId,
    seasonNumber,
    episodeNumber,
    episodeNumberEnd,
    year,
    libraryName,
    path,
    playbackPositionTicks,
    runTimeTicks,
    progressPercentage,
    isCompleted,
    providerIds,
    seriesProviderIds,
  };
};
