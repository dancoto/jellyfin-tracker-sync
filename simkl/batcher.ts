import { sendNotification } from '../apprise';
import { appConfig } from '../shared/config';
import { logger } from '../shared/logger';
import type { SyncResponse } from './models';
import { defaultSimklResolver } from './resolver';

export type ScrobbleQueueItem =
  | {
      kind: 'anime_episode';
      simklId?: number;
      simklSeason?: number;
      simklEpisode?: number;
      slug?: string;
      anilistId?: number;
      anilistEpisode?: number;
      episodeNumber: number;
      isSpecial: boolean;
      seriesName?: string;
      episodeName?: string;
      year?: number;
      tvdbId?: string;
      tmdbId?: string;
      imdbId?: string;
      seasonNumber?: number;
    }
  | {
      kind: 'anime_movie';
      simklId?: number;
      simklMediaType?: 'anime' | 'movie';
      simklEpisode?: number;
      slug?: string;
      anilistId?: number;
      name: string;
      year?: number;
      tmdbId?: string;
      tvdbId?: string;
      imdbId?: string;
    }
  | {
      kind: 'standard_episode';
      seriesName?: string;
      year?: number;
      seasonNumber: number;
      episodeNumber: number;
      ids: {
        tvdb?: string;
        tmdb?: string;
        imdb?: string;
      };
      episodeName?: string;
      isSpecial?: boolean;
    }
  | {
      kind: 'standard_movie';
      name: string;
      year?: number;
      ids: {
        tmdb?: string;
        imdb?: string;
        tvdb?: string;
      };
    };

export interface SyncPayload {
  movies?: Array<{
    title?: string;
    year?: number;
    ids: Record<string, any>;
    status: 'completed';
  }>;
  shows?: Array<{
    title?: string;
    year?: number;
    ids: Record<string, any>;
    use_tvdb_anime_seasons?: boolean;
    use_tmdb_seasons?: boolean;
    seasons: Array<{
      number: number;
      episodes: Array<{ number: number }>;
    }>;
  }>;
  anime?: Array<{
    title?: string;
    year?: number;
    ids: Record<string, any>;
    episodes: Array<{ number: number }>;
  }>;
}

export interface NotFoundMeta {
  id: string;
  title: string;
  link: string;
  mediaType: string;
  isAnime: boolean;
  isSpecial?: boolean;
  simklId?: number;
  fallbackItems?: ScrobbleQueueItem[];
}

export interface SendSyncPayloadResult {
  success: boolean;
  addedCount: number;
  notFoundCount: number;
}

const registerNotFoundMeta = (
  notFoundMap: Map<string, NotFoundMeta>,
  keys: Array<string | number | undefined>,
  meta: NotFoundMeta,
  fallbackItem?: ScrobbleQueueItem,
): void => {
  const existing = notFoundMap.get(meta.id);
  const target = existing ?? meta;

  if (fallbackItem) {
    if (!target.fallbackItems) {
      target.fallbackItems = [];
    }
    target.fallbackItems.push(fallbackItem);
  }

  notFoundMap.set(target.id, target);
  for (const key of keys) {
    if (key !== undefined && key !== '') {
      const strKey = String(key);
      if (!notFoundMap.has(strKey)) {
        notFoundMap.set(strKey, target);
      }
    }
  }
};

/**
 * Consolidates queued items into an aggregated Simkl /sync/history payload,
 * grouping episodes by show/anime and season.
 */
export const buildSyncPayload = (
  items: ScrobbleQueueItem[],
): { payload: SyncPayload; notFoundMap: Map<string, NotFoundMeta> } => {
  const notFoundMap = new Map<string, NotFoundMeta>();

  const showsMap = new Map<
    string,
    {
      title?: string;
      year?: number;
      ids: Record<string, any>;
      useTvdbAnimeSeasons?: boolean;
      useTmdbSeasons?: boolean;
      seasons: Map<number, Set<number>>;
    }
  >();

  const animeMap = new Map<
    string,
    {
      title?: string;
      year?: number;
      ids: Record<string, any>;
      episodes: Set<number>;
    }
  >();

  const moviesMap = new Map<
    string,
    { title?: string; year?: number; ids: Record<string, any> }
  >();

  for (const item of items) {
    if (item.kind === 'anime_episode') {
      // Case 1: Direct Simkl ID match (covers regular episodes, Bucket 1 OVAs/specials, and Bucket 2 inline S0 specials)
      if (item.simklId !== undefined && Number.isInteger(item.simklId)) {
        const targetSeason = item.simklSeason ?? 1;
        const targetEpisode = item.simklEpisode ?? item.anilistEpisode ?? item.episodeNumber;
        const simklLink = item.slug
          ? targetSeason === 0
            ? `https://simkl.com/anime/${item.simklId}/${item.slug}/season-0/episode-${targetEpisode}/`
            : `https://simkl.com/anime/${item.simklId}/${item.slug}/episode-${targetEpisode}/`
          : `https://simkl.com/anime/${item.simklId}`;

        // Only build a TVDB/TMDB fallback for regular non-special episodes (avoid mis-scrobbling unmapped S0)
        const fallbackItem: ScrobbleQueueItem | undefined =
          !item.isSpecial &&
          item.seasonNumber !== 0 &&
          (item.tvdbId || item.tmdbId || item.imdbId)
            ? {
                kind: 'standard_episode',
                seriesName: item.seriesName,
                year: item.year,
                seasonNumber: item.seasonNumber ?? 1,
                episodeNumber: item.episodeNumber,
                ids: {
                  tvdb: item.tvdbId,
                  tmdb: item.tmdbId,
                  imdb: item.imdbId,
                },
                episodeName: item.episodeName,
                isSpecial: false,
              }
            : undefined;

        if (targetSeason === 0) {
          // Bucket 2 inline special: lives at season 0 on the Simkl anime entry
          const showKey = `simkl:${item.simklId}`;
          let showEntry = showsMap.get(showKey);
          if (!showEntry) {
            showEntry = {
              ids: { simkl: item.simklId },
              seasons: new Map(),
            };
            showsMap.set(showKey, showEntry);
          }
          let eps = showEntry.seasons.get(0);
          if (!eps) {
            eps = new Set();
            showEntry.seasons.set(0, eps);
          }
          eps.add(targetEpisode);
        } else {
          // Regular episode or Bucket 1 standalone OVA/Special entry: flat episodes under payload.anime
          const animeKey = `simkl:${item.simklId}`;
          let animeEntry = animeMap.get(animeKey);
          if (!animeEntry) {
            animeEntry = {
              ids: { simkl: item.simklId },
              episodes: new Set(),
            };
            animeMap.set(animeKey, animeEntry);
          }
          animeEntry.episodes.add(targetEpisode);
        }

        const meta: NotFoundMeta = {
          id: String(item.simklId),
          title: item.seriesName
            ? `${item.seriesName} - ${item.episodeName}`
            : (item.episodeName ?? 'Anime'),
          link: simklLink,
          mediaType: targetSeason === 0 ? 'anime special' : 'anime series',
          isAnime: true,
          isSpecial: targetSeason === 0 || item.isSpecial,
          simklId: item.simklId,
        };
        registerNotFoundMeta(
          notFoundMap,
          [item.simklId, item.seriesName],
          meta,
          fallbackItem,
        );
        continue;
      }

      // Without a direct Simkl ID, exclude anime specials from Simkl to prevent mis-scrobbles
      if (item.isSpecial || item.seasonNumber === 0) {
        logger.debug(
          `[Simkl Batcher] Skipping unmapped anime special "${item.seriesName ?? item.episodeName}" (S0E${item.episodeNumber}) - no direct Simkl ID.`,
        );
        continue;
      }

      // Case 2: AniList ID fallback (when /redirect lookup was skipped/unavailable)
      if (item.anilistId) {
        const animeKey = `anilist:${item.anilistId}`;
        let animeEntry = animeMap.get(animeKey);
        if (!animeEntry) {
          animeEntry = {
            title: item.seriesName,
            ...(item.year ? { year: item.year } : {}),
            ids: { anilist: String(item.anilistId) },
            episodes: new Set(),
          };
          animeMap.set(animeKey, animeEntry);
        }
        animeEntry.episodes.add(item.anilistEpisode ?? item.episodeNumber);

        const fallbackItem: ScrobbleQueueItem | undefined =
          item.tvdbId || item.tmdbId || item.imdbId
            ? {
                kind: 'standard_episode',
                seriesName: item.seriesName,
                year: item.year,
                seasonNumber: item.seasonNumber ?? 1,
                episodeNumber: item.episodeNumber,
                ids: {
                  tvdb: item.tvdbId,
                  tmdb: item.tmdbId,
                  imdb: item.imdbId,
                },
                episodeName: item.episodeName,
                isSpecial: false,
              }
            : undefined;

        const meta: NotFoundMeta = {
          id: String(item.anilistId),
          title: item.seriesName
            ? `${item.seriesName} - ${item.episodeName}`
            : (item.episodeName ?? 'Anime'),
          link: `https://anilist.co/anime/${item.anilistId}`,
          mediaType: 'anime series',
          isAnime: true,
          isSpecial: false,
        };
        registerNotFoundMeta(
          notFoundMap,
          [item.anilistId, item.seriesName],
          meta,
          fallbackItem,
        );
        continue;
      }

      // Case 3: TVDB/TMDB fallback (regular seasons) with Simkl cross-mapping flag
      const showKey = item.tvdbId
        ? `tvdb:${item.tvdbId}`
        : item.tmdbId
          ? `tmdb:${item.tmdbId}`
          : item.imdbId
            ? `imdb:${item.imdbId}`
            : `title:${item.seriesName ?? 'unknown'}`;
      let showEntry = showsMap.get(showKey);
      if (!showEntry) {
        const ids: Record<string, any> = {};
        if (item.tvdbId) ids.tvdb = item.tvdbId;
        if (item.tmdbId) ids.tmdb = item.tmdbId;
        if (item.imdbId) ids.imdb = item.imdbId;
        showEntry = {
          title: item.seriesName,
          ...(item.year ? { year: item.year } : {}),
          ids,
          useTvdbAnimeSeasons: Boolean(item.tvdbId),
          useTmdbSeasons: !item.tvdbId && Boolean(item.tmdbId),
          seasons: new Map(),
        };
        showsMap.set(showKey, showEntry);
      }

      const seasonNum = item.seasonNumber ?? 1;
      let episodesSet = showEntry.seasons.get(seasonNum);
      if (!episodesSet) {
        episodesSet = new Set();
        showEntry.seasons.set(seasonNum, episodesSet);
      }
      episodesSet.add(item.episodeNumber);

      const fallbackId = item.tvdbId ?? item.tmdbId ?? item.imdbId ?? item.seriesName ?? 'unknown';
      const meta: NotFoundMeta = {
        id: fallbackId,
        title: item.seriesName
          ? `${item.seriesName} - ${item.episodeName}`
          : (item.episodeName ?? 'Anime'),
        link: item.tvdbId
          ? `https://thetvdb.com/dereferrer/series/${item.tvdbId}`
          : item.tmdbId
            ? `https://www.themoviedb.org/tv/${item.tmdbId}`
            : `https://simkl.com/search/?q=${encodeURIComponent(item.seriesName ?? item.episodeName ?? '')}`,
        mediaType: 'anime series',
        isAnime: true,
        isSpecial: false,
      };
      registerNotFoundMeta(
        notFoundMap,
        [fallbackId, item.tvdbId, item.tmdbId, item.imdbId, item.seriesName],
        meta,
      );
    } else if (item.kind === 'anime_movie') {
      if (item.simklId !== undefined && Number.isInteger(item.simklId)) {
        // Simkl models anime movies under its anime catalog (/anime/{id}) as 1-N flat episodes
        // ("Complete Movie" = ep 1, or parts 1..N for multi-part films like Kara no Kyoukai / AOT films).
        // Only send under payload.movies when Simkl explicitly classifies the ID as a non-anime movie
        // and no specific part/episode number was requested.
        const useMoviesEnvelope =
          item.simklMediaType === 'movie' && item.simklEpisode === undefined;

        if (useMoviesEnvelope) {
          const movieKey = `simkl:${item.simklId}`;
          if (!moviesMap.has(movieKey)) {
            moviesMap.set(movieKey, {
              ids: { simkl: item.simklId },
            });
          }
        } else {
          const animeKey = `simkl:${item.simklId}`;
          let animeEntry = animeMap.get(animeKey);
          if (!animeEntry) {
            animeEntry = {
              ids: { simkl: item.simklId },
              episodes: new Set(),
            };
            animeMap.set(animeKey, animeEntry);
          }
          animeEntry.episodes.add(item.simklEpisode ?? 1);
        }

        const fallbackItem: ScrobbleQueueItem | undefined =
          item.tmdbId || item.imdbId || item.tvdbId
            ? {
                kind: 'standard_movie',
                name: item.name,
                year: item.year,
                ids: {
                  tmdb: item.tmdbId,
                  imdb: item.imdbId,
                  tvdb: item.tvdbId,
                },
              }
            : undefined;

        const section = useMoviesEnvelope ? 'movies' : 'anime';
        const simklLink = item.slug
          ? `https://simkl.com/${section}/${item.simklId}/${item.slug}`
          : `https://simkl.com/${section}/${item.simklId}`;
        const meta: NotFoundMeta = {
          id: String(item.simklId),
          title: item.name,
          link: simklLink,
          mediaType: 'anime movie',
          isAnime: true,
          isSpecial: false,
          simklId: item.simklId,
        };
        registerNotFoundMeta(notFoundMap, [item.simklId, item.name], meta, fallbackItem);
        continue;
      }

      const movieKey = item.anilistId
        ? `anilist:${item.anilistId}`
        : item.tmdbId
          ? `tmdb:${item.tmdbId}`
          : item.imdbId
            ? `imdb:${item.imdbId}`
            : `title:${item.name}`;
      if (!moviesMap.has(movieKey)) {
        const ids: Record<string, any> = {};
        if (item.anilistId) ids.anilist = String(item.anilistId);
        if (item.tmdbId) ids.tmdb = item.tmdbId;
        if (item.imdbId) ids.imdb = item.imdbId;
        if (item.tvdbId) ids.tvdb = item.tvdbId;
        moviesMap.set(movieKey, {
          title: item.name,
          ...(item.year ? { year: item.year } : {}),
          ids,
        });
      }

      const id = item.anilistId
        ? String(item.anilistId)
        : (item.tmdbId ?? item.imdbId ?? item.tvdbId ?? item.name);
      const meta: NotFoundMeta = {
        id,
        title: item.name,
        link: item.anilistId
          ? `https://anilist.co/anime/${item.anilistId}`
          : `https://simkl.com/search/?q=${encodeURIComponent(item.name)}`,
        mediaType: 'anime movie',
        isAnime: true,
        isSpecial: false,
      };
      registerNotFoundMeta(
        notFoundMap,
        [id, item.name, item.tmdbId, item.imdbId, item.tvdbId],
        meta,
      );
    } else if (item.kind === 'standard_episode') {
      const showKey =
        (item.ids.tvdb && `tvdb:${item.ids.tvdb}`) ||
        (item.ids.tmdb && `tmdb:${item.ids.tmdb}`) ||
        (item.ids.imdb && `imdb:${item.ids.imdb}`) ||
        `title:${item.seriesName ?? 'unknown'}`;

      let showEntry = showsMap.get(showKey);
      if (!showEntry) {
        const ids: Record<string, any> = {};
        if (item.ids.tvdb) ids.tvdb = item.ids.tvdb;
        if (item.ids.tmdb) ids.tmdb = item.ids.tmdb;
        if (item.ids.imdb) ids.imdb = item.ids.imdb;

        showEntry = {
          title: item.seriesName,
          ...(item.year ? { year: item.year } : {}),
          ids,
          // Per Simkl docs, use_tvdb_anime_seasons: true is a safe no-op for non-anime TV shows
          // and ensures multi-season anime fallbacks resolve by TVDB seasons instead of AniDB flat numbering.
          useTvdbAnimeSeasons: Boolean(item.ids.tvdb),
          useTmdbSeasons: !item.ids.tvdb && Boolean(item.ids.tmdb),
          seasons: new Map(),
        };
        showsMap.set(showKey, showEntry);
      }

      let episodesSet = showEntry.seasons.get(item.seasonNumber);
      if (!episodesSet) {
        episodesSet = new Set();
        showEntry.seasons.set(item.seasonNumber, episodesSet);
      }
      episodesSet.add(item.episodeNumber);

      const fallbackId =
        item.ids.tvdb ?? item.ids.tmdb ?? item.ids.imdb ?? item.seriesName ?? 'unknown';
      const meta: NotFoundMeta = {
        id: fallbackId,
        title: item.seriesName
          ? `${item.seriesName} - ${item.episodeName}`
          : (item.episodeName ?? 'Series'),
        link: `https://simkl.com/search/?q=${encodeURIComponent(item.seriesName ?? item.episodeName ?? '')}`,
        mediaType: 'series',
        isAnime: false,
        isSpecial: item.isSpecial ?? item.seasonNumber === 0,
      };
      registerNotFoundMeta(
        notFoundMap,
        [fallbackId, item.ids.tvdb, item.ids.tmdb, item.ids.imdb, item.seriesName],
        meta,
      );
    } else if (item.kind === 'standard_movie') {
      const movieKey =
        (item.ids.tmdb && `tmdb:${item.ids.tmdb}`) ||
        (item.ids.imdb && `imdb:${item.ids.imdb}`) ||
        (item.ids.tvdb && `tvdb:${item.ids.tvdb}`) ||
        `title:${item.name}`;

      if (!moviesMap.has(movieKey)) {
        const ids: Record<string, any> = {};
        if (item.ids.tmdb) ids.tmdb = item.ids.tmdb;
        if (item.ids.imdb) ids.imdb = item.ids.imdb;
        if (item.ids.tvdb) ids.tvdb = item.ids.tvdb;

        moviesMap.set(movieKey, {
          title: item.name,
          ...(item.year ? { year: item.year } : {}),
          ids,
        });
      }

      const fallbackId = item.ids.tmdb ?? item.ids.imdb ?? item.ids.tvdb ?? item.name;
      const meta: NotFoundMeta = {
        id: fallbackId,
        title: item.name,
        link: `https://simkl.com/search/?q=${encodeURIComponent(item.name)}`,
        mediaType: 'movie',
        isAnime: false,
      };
      registerNotFoundMeta(
        notFoundMap,
        [fallbackId, item.ids.tmdb, item.ids.imdb, item.ids.tvdb, item.name],
        meta,
      );
    }
  }

  const payload: SyncPayload = {};

  if (moviesMap.size > 0) {
    payload.movies = Array.from(moviesMap.values()).map((m) => ({
      ...(m.title ? { title: m.title } : {}),
      ...(m.year ? { year: m.year } : {}),
      ids: m.ids,
      status: 'completed',
    }));
  }

  if (showsMap.size > 0) {
    payload.shows = Array.from(showsMap.values()).map((s) => {
      const seasons = Array.from(s.seasons.entries())
        .sort(([a], [b]) => a - b)
        .map(([seasonNum, eps]) => ({
          number: seasonNum,
          episodes: Array.from(eps)
            .sort((a, b) => a - b)
            .map((epNum) => ({ number: epNum })),
        }));

      return {
        ...(s.title ? { title: s.title } : {}),
        ...(s.year ? { year: s.year } : {}),
        ids: s.ids,
        ...(s.useTvdbAnimeSeasons ? { use_tvdb_anime_seasons: true } : {}),
        ...(s.useTmdbSeasons ? { use_tmdb_seasons: true } : {}),
        seasons,
      };
    });
  }

  if (animeMap.size > 0) {
    payload.anime = Array.from(animeMap.values()).map((a) => ({
      ...(a.title ? { title: a.title } : {}),
      ...(a.year ? { year: a.year } : {}),
      ids: a.ids,
      episodes: Array.from(a.episodes)
        .sort((a, b) => a - b)
        .map((epNum) => ({ number: epNum })),
    }));
  }

  return { payload, notFoundMap };
};

const isPayloadEmpty = (payload: SyncPayload): boolean =>
  (!payload.movies || payload.movies.length === 0) &&
  (!payload.shows || payload.shows.length === 0) &&
  (!payload.anime || payload.anime.length === 0);

export const sendSyncPayload = async (
  payload: SyncPayload,
  userToken: string,
  notFoundMap: Map<string, NotFoundMeta>,
  maxRetries: number = 3,
  allowFallbackRetry: boolean = true,
): Promise<SendSyncPayloadResult> => {
  if (isPayloadEmpty(payload)) {
    return { success: true, addedCount: 0, notFoundCount: 0 };
  }

  const { client_id, app_name } = appConfig.simkl;
  const appName = app_name || 'jellyfin-tracker-sync';
  const url = new URL('https://api.simkl.com/sync/history');
  url.searchParams.set('client_id', client_id);
  url.searchParams.set('app-name', appName);
  url.searchParams.set('app-version', '2.0');

  const headers = new Headers();
  headers.append('Content-Type', 'application/json');
  headers.append('User-Agent', `${appName}/2.0`);
  headers.append('Authorization', `Bearer ${userToken}`);

  const bodyStr = JSON.stringify(payload);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (attempt === 0) {
        logger.debug(
          '[Batch Scrobble] Simkl history sync payload:',
          JSON.stringify(payload, null, 2),
        );
      } else {
        logger.info(`[Batch Scrobble] Retrying Simkl sync (attempt ${attempt}/${maxRetries})...`);
      }

      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: bodyStr,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        const isRateLimit = response.status === 400 && errorText.includes('RATE_LIMIT');
        const isDailyLimit = response.status === 429 && errorText.includes('limit_exceeded');
        const isRetryable =
          isRateLimit || (response.status === 429 && !isDailyLimit) || response.status >= 500;

        if (isDailyLimit) {
          const retryAfter = response.headers.get('retry-after');
          logger.error(
            `Simkl daily API quota exceeded (HTTP 429${retryAfter ? `, Retry-After: ${retryAfter}s` : ''}): ${errorText}`,
          );
          return { success: false, addedCount: 0, notFoundCount: 0 };
        }

        if (isRetryable && attempt < maxRetries) {
          const delayMs =
            process.env.NODE_ENV === 'test'
              ? 0
              : isRateLimit
                ? (attempt + 1) * 7000
                : (attempt + 1) * 2000;
          logger.warn(
            `Simkl sync returned HTTP ${response.status} (${isRateLimit ? 'Per-user lock RATE_LIMIT' : 'Transient error'}). Retrying in ${delayMs}ms...`,
          );
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          continue;
        }

        logger.error(`Simkl sync failed with HTTP ${response.status}: ${errorText}`);
        return { success: false, addedCount: 0, notFoundCount: 0 };
      }

      const data = (await response.json()) as SyncResponse;
      logger.debug('[Batch Scrobble] Simkl sync response:', JSON.stringify(data, null, 2));

      // Per Simkl docs, failed anime[] items are always returned inside not_found.shows.
      const allNotFound = [
        ...(data.not_found?.movies || []),
        ...(data.not_found?.shows || []),
        ...(data.not_found?.episodes || []),
      ];

      const fallbackQueue: ScrobbleQueueItem[] = [];
      const handledIds = new Set<string>();
      const unresolvedNotFoundMetas: NotFoundMeta[] = [];

      for (const nf of allNotFound) {
        let meta: NotFoundMeta | undefined;

        if (typeof nf === 'object' && nf) {
          const candidateKeys = [
            nf.ids?.simkl,
            nf.ids?.simkl_id,
            nf.ids?.anilist,
            nf.ids?.tvdb,
            nf.ids?.tmdb,
            nf.ids?.imdb,
            nf.title,
          ]
            .filter((v) => v !== undefined && v !== null && v !== '')
            .map(String);

          for (const k of candidateKeys) {
            if (notFoundMap.has(k)) {
              meta = notFoundMap.get(k);
              break;
            }
          }
        } else if (nf !== undefined && nf !== null) {
          meta = notFoundMap.get(String(nf));
        }

        if (meta && !handledIds.has(meta.id)) {
          handledIds.add(meta.id);

          if (allowFallbackRetry && meta.fallbackItems && meta.fallbackItems.length > 0) {
            if (meta.simklId !== undefined) {
              logger.warn(
                `[Batch Scrobble] Simkl returned not_found for cached Simkl ID ${meta.simklId} ("${meta.title}"). Invalidating cache entry and retrying via TVDB/TMDB fallback.`,
              );
              try {
                defaultSimklResolver.invalidateEntry(meta.simklId);
              } catch (invErr) {
                logger.debug('[Batch Scrobble] Cache invalidation skipped:', invErr);
              }
            } else {
              logger.warn(
                `[Batch Scrobble] Simkl returned not_found for "${meta.title}" (${meta.id}). Retrying via TVDB/TMDB fallback.`,
              );
            }
            fallbackQueue.push(...meta.fallbackItems);
          } else {
            unresolvedNotFoundMetas.push(meta);
          }
        }
      }

      let addedCount =
        (data.added?.movies || 0) +
        (data.added?.episodes || 0) +
        (data.added?.shows || 0);
      let notFoundCount = unresolvedNotFoundMetas.length;

      // Notify for items that had no fallback retry
      for (const meta of unresolvedNotFoundMetas) {
        if (meta.isSpecial && !meta.isAnime) {
          logger.debug(
            `[Batch Scrobble] Suppressing Simkl failure notification for non-anime special: ${meta.title} (${meta.id})`,
          );
        } else {
          sendNotification({
            title: `Failed to update Simkl for ${meta.mediaType}`,
            body: `Item: ${meta.title}\nID: ${meta.id}\nLink: ${meta.link}`,
          });
        }
      }

      // Execute one fallback retry batch for any not_found anime items that carry TVDB/TMDB fallback info
      if (allowFallbackRetry && fallbackQueue.length > 0) {
        const { payload: fallbackPayload, notFoundMap: fallbackNotFoundMap } =
          buildSyncPayload(fallbackQueue);
        const fallbackResult = await sendSyncPayload(
          fallbackPayload,
          userToken,
          fallbackNotFoundMap,
          maxRetries,
          false,
        );
        addedCount += fallbackResult.addedCount;
        notFoundCount += fallbackResult.notFoundCount;
      }

      return {
        success: notFoundCount === 0,
        addedCount,
        notFoundCount,
      };
    } catch (error) {
      if (attempt < maxRetries) {
        const delayMs = process.env.NODE_ENV === 'test' ? 0 : (attempt + 1) * 2000;
        logger.warn(`Network error during Simkl sync: ${error}. Retrying in ${delayMs}ms...`);
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        continue;
      }
      console.error('Error sending batch sync payload to Simkl after retries:', error);
      return { success: false, addedCount: 0, notFoundCount: 0 };
    }
  }

  return { success: false, addedCount: 0, notFoundCount: 0 };
};

interface UserQueueState {
  items: ScrobbleQueueItem[];
  userToken: string;
  timer?: ReturnType<typeof setTimeout>;
  isFlushing?: boolean;
}

const userQueues = new Map<string, UserQueueState>();

/**
 * Enqueues a scrobble item for debouncing and batch submission to Simkl.
 */
export const enqueueScrobble = async (
  username: string,
  userToken: string,
  item: ScrobbleQueueItem,
  options?: { debounceMs?: number },
): Promise<void> => {
  const defaultDebounce = process.env.NODE_ENV === 'test' ? 0 : 2500;
  const debounceMs = options?.debounceMs ?? defaultDebounce;

  let queue = userQueues.get(username);
  if (!queue) {
    queue = { items: [], userToken };
    userQueues.set(username, queue);
  } else {
    queue.userToken = userToken;
  }

  queue.items.push(item);

  if (debounceMs <= 0) {
    await flushUserQueue(username);
    return;
  }

  if (queue.isFlushing) {
    return;
  }

  if (queue.timer) {
    clearTimeout(queue.timer);
  }

  queue.timer = setTimeout(() => {
    flushUserQueue(username).catch((err) => {
      console.error(`Error during debounced queue flush for "${username}":`, err);
    });
  }, debounceMs);
};

/**
 * Flushes all pending queued items for a specific user and posts to Simkl.
 */
export const flushUserQueue = async (username: string): Promise<void> => {
  const queue = userQueues.get(username);
  if (!queue || queue.items.length === 0) {
    return;
  }

  if (queue.isFlushing) {
    return;
  }

  if (queue.timer) {
    clearTimeout(queue.timer);
    queue.timer = undefined;
  }

  queue.isFlushing = true;
  const itemsToFlush = queue.items.splice(0, queue.items.length);
  const userToken = queue.userToken;

  const { payload, notFoundMap } = buildSyncPayload(itemsToFlush);
  const totalItems = itemsToFlush.length;

  if (isPayloadEmpty(payload)) {
    queue.isFlushing = false;
    if (queue.items.length === 0) {
      userQueues.delete(username);
    }
    return;
  }

  logger.info(
    `[Batch Scrobble] Flushing ${totalItems} item(s) for user "${username}" in 1 request to Simkl...`,
  );

  try {
    const result = await sendSyncPayload(payload, userToken, notFoundMap);
    if (result.success && result.notFoundCount === 0) {
      logger.info(
        `[Batch Scrobble] Successfully synced batch of ${totalItems} item(s) for user "${username}".`,
      );
    } else if (result.notFoundCount > 0) {
      logger.warn(
        `[Batch Scrobble] Batch sync for user "${username}" had ${result.notFoundCount} not_found item(s) (added: ${result.addedCount}).`,
      );
    } else {
      logger.warn(
        `[Batch Scrobble] Batch sync for user "${username}" completed with errors or failures.`,
      );
    }
  } finally {
    queue.isFlushing = false;
    if (queue.items.length > 0) {
      const defaultDebounce = process.env.NODE_ENV === 'test' ? 0 : 2500;
      if (defaultDebounce <= 0) {
        await flushUserQueue(username);
      } else {
        queue.timer = setTimeout(() => {
          flushUserQueue(username).catch((err) => {
            console.error(`Error during subsequent queue flush for "${username}":`, err);
          });
        }, defaultDebounce);
      }
    } else {
      userQueues.delete(username);
    }
  }
};

/**
 * Flushes all pending queues across all users (e.g. on shutdown).
 */
export const flushAllQueues = async (): Promise<void> => {
  const usernames = Array.from(userQueues.keys());
  for (const username of usernames) {
    await flushUserQueue(username);
  }
};
