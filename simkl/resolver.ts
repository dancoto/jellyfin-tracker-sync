import { appConfig } from '../shared/config';
import { logger } from '../shared/logger';
import {
  getDefaultSimklCacheDb,
  type SimklCacheDatabase,
  type SimklCachedEntry,
  type SimklCachedEpisodeRow,
  type SimklCachedRelation,
} from './cache-db';

export const NEGATIVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const ENDED_ENTRY_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const AIRING_ENTRY_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

const FRANCHISE_ANIME_TYPES = new Set(['tv', 'ona', 'ova', 'special']);
const SIMKL_REDIRECT_REGEX = /\/(anime|tv|movies)\/(\d+)(?:\/([^/?#]+))?/i;

export interface SimklEpisodeMatch {
  simklId: number;
  simklSeason: number; // 1 = flat regular/OVA/special entry; 0 = inline special
  simklEpisode: number;
  slug?: string;
  title?: string;
  animeType?: string;
  source:
    | 'override'
    | 'cache-anilist'
    | 'cache-tvdb'
    | 'cache-tmdb'
    | 'redirect-anilist'
    | 'redirect-tvdb'
    | 'redirect-tmdb'
    | 'redirect-title';
}

export interface SimklMovieMatch {
  simklId: number;
  mediaType: 'anime' | 'movie';
  simklEpisode?: number;
  totalEpisodes?: number;
  slug?: string;
  title?: string;
  animeType?: string;
  source:
    | 'override'
    | 'cache-anilist'
    | 'cache-tmdb'
    | 'cache-tvdb'
    | 'cache-imdb'
    | 'redirect-anilist'
    | 'redirect-tmdb'
    | 'redirect-tvdb'
    | 'redirect-imdb'
    | 'redirect-title';
}

export interface CachedSimklEpisodeInfo {
  simklId: number;
  slug?: string;
  title?: string;
  animeType?: string;
  season: number;
  episode: number;
  matchSource: 'anilist' | 'tvdb' | 'tmdb';
}

export type SimklShowMappingsMap = Record<string, Record<string, CachedSimklEpisodeInfo | null>>;
export type SimklMappingsMap = Record<string, SimklShowMappingsMap>;

export interface SimklEpisodeLookupQuery {
  tvdbId?: string;
  tmdbId?: string;
  seriesName?: string;
  year?: number;
  seasonNumber: number;
  episodeNumber: number;
  anilistId?: number;
  anilistEpisode?: number;
  isSpecial?: boolean;
  override?: {
    simklId?: number;
    simklSeason?: number;
    simklEpisode?: number;
    skipSimkl?: boolean;
  };
  forceRefresh?: boolean;
}

export interface SimklMovieLookupQuery {
  tvdbId?: string;
  tmdbId?: string;
  imdbId?: string;
  title?: string;
  year?: number;
  anilistId?: number;
  override?: {
    simklId?: number;
    simklEpisode?: number;
    skipSimkl?: boolean;
  };
  forceRefresh?: boolean;
}

export interface FetchSimklForShowParams {
  tvdbId: string;
  tmdbId?: string;
  title: string;
  year?: number;
  isMovie?: boolean;
  seasons: Record<
    string,
    {
      seasonNumber: number;
      episodes: Record<string, { episodeNumber: number }>;
    }
  >;
  anilistByEpisode?: Record<string, Record<string, { anilistId: number; anilistEpisode: number } | null>>;
  forceRefresh?: boolean;
}

export interface FetchSimklForShowSummary {
  resolvedEntries: number;
  mappedEpisodes: number;
  mappedSpecials: number;
  redirectCallsUsed: number;
  rootSimklId?: number;
}

interface RedirectResult {
  mediaType: 'anime' | 'tv' | 'movie';
  simklId: number;
  slug?: string;
}

export const normalizeSimklTitle = (title: string): string =>
  title
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, ' ')
    .trim();

export const titlesMatchLoosely = (queryTitle: string, candidates: Array<string | undefined>): boolean => {
  const normQuery = normalizeSimklTitle(queryTitle);
  if (!normQuery) return false;

  for (const cand of candidates) {
    if (!cand) continue;
    const normCand = normalizeSimklTitle(cand);
    if (!normCand) continue;
    if (normCand === normQuery) return true;
    if (normQuery.length >= 6 && normCand.includes(normQuery)) return true;
    if (normCand.length >= 6 && normQuery.includes(normCand)) return true;
  }
  return false;
};

const parseIntOrUndefined = (val: unknown): number | undefined => {
  if (val === undefined || val === null || val === '') return undefined;
  const n = typeof val === 'number' ? val : parseInt(String(val), 10);
  return Number.isInteger(n) ? n : undefined;
};

const parseStringOrUndefined = (val: unknown): string | undefined => {
  if (val === undefined || val === null) return undefined;
  const s = String(val).trim();
  return s.length > 0 ? s : undefined;
};

const extractAltTitles = (rawAlt: unknown): string[] | undefined => {
  if (!Array.isArray(rawAlt)) return undefined;
  const result: string[] = [];
  for (const item of rawAlt) {
    if (typeof item === 'string' && item.trim()) {
      result.push(item.trim());
    } else if (item && typeof item === 'object' && typeof (item as any).name === 'string') {
      const n = (item as any).name.trim();
      if (n) result.push(n);
    }
  }
  return result.length > 0 ? result : undefined;
};

const extractRelations = (rawRelations: unknown): SimklCachedRelation[] | undefined => {
  if (!Array.isArray(rawRelations)) return undefined;
  const out: SimklCachedRelation[] = [];
  for (const r of rawRelations) {
    if (!r || typeof r !== 'object') continue;
    const simklId = parseIntOrUndefined((r as any).ids?.simkl ?? (r as any).ids?.simkl_id);
    if (!simklId) continue;
    out.push({
      simklId,
      title: parseStringOrUndefined((r as any).title),
      relationType: parseStringOrUndefined((r as any).relation_type),
      isDirect: typeof (r as any).is_direct === 'boolean' ? (r as any).is_direct : undefined,
      animeType: parseStringOrUndefined((r as any).anime_type),
    });
  }
  return out.length > 0 ? out : undefined;
};

const isStandaloneSpecialType = (animeType?: string): boolean =>
  animeType === 'ova' ||
  animeType === 'special' ||
  animeType === 'movie' ||
  animeType === 'ona';

const isNumericId = (id?: string): boolean => Boolean(id && /^\d+$/.test(id.trim()));

export class SimklResolver {
  private cacheDb: SimklCacheDatabase | null = null;
  private customDbPath?: string;

  constructor(cacheDb?: SimklCacheDatabase) {
    if (cacheDb) {
      this.cacheDb = cacheDb;
    }
  }

  public setCacheDb(db: SimklCacheDatabase | null): void {
    this.cacheDb = db;
  }

  public setCacheDbPath(path?: string): void {
    this.customDbPath = path;
    this.cacheDb = null;
  }

  public getCache(): SimklCacheDatabase {
    if (!this.cacheDb) {
      this.cacheDb = getDefaultSimklCacheDb(this.customDbPath);
    }
    return this.cacheDb;
  }

  public invalidateEntry(simklId: number): void {
    this.getCache().deleteEntry(simklId);
  }

  private buildApiUrl(path: string, params: Record<string, string | number | undefined>): URL | null {
    const clientId = appConfig.simkl?.client_id?.trim();
    if (!clientId) {
      return null;
    }
    const appName = appConfig.simkl?.app_name?.trim() || 'jellyfin-tracker-sync';
    const url = new URL(`https://api.simkl.com${path}`);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('app-name', appName);
    url.searchParams.set('app-version', '2.0');
    return url;
  }

  private getHeaders(): Headers {
    const appName = appConfig.simkl?.app_name?.trim() || 'jellyfin-tracker-sync';
    const headers = new Headers();
    headers.set('User-Agent', `${appName}/2.0`);
    return headers;
  }

  private isLookupNegativeFresh(lookupKey: string, forceRefresh?: boolean): boolean {
    if (forceRefresh) return false;
    const row = this.getCache().getLookup(lookupKey);
    if (!row || row.simklId !== null) return false;
    return Date.now() - row.fetchedAt < NEGATIVE_CACHE_TTL_MS;
  }

  private isEntryFresh(entry: SimklCachedEntry, forceRefresh?: boolean): boolean {
    if (forceRefresh) return false;
    const age = Date.now() - entry.fetchedAt;
    if (entry.status === 'ended') {
      return age < ENDED_ENTRY_TTL_MS;
    }
    return age < AIRING_ENTRY_TTL_MS;
  }

  public async resolveRedirect(
    params: Record<string, string | number | undefined>,
  ): Promise<RedirectResult | null> {
    const url = this.buildApiUrl('/redirect', { to: 'simkl', ...params });
    if (!url) return null;

    try {
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        headers: this.getHeaders(),
      });

      const location = response.headers.get('location');
      if (!location) {
        return null;
      }

      const match = location.match(SIMKL_REDIRECT_REGEX);
      if (!match) {
        return null;
      }

      const rawType = match[1]!.toLowerCase();
      const simklId = parseInt(match[2]!, 10);
      const slug = match[3] || undefined;

      if (!Number.isInteger(simklId)) {
        return null;
      }

      const mediaType: RedirectResult['mediaType'] =
        rawType === 'movies' ? 'movie' : rawType === 'tv' ? 'tv' : 'anime';

      return { mediaType, simklId, slug };
    } catch (error) {
      logger.warn('[Simkl Resolver] Error calling /redirect:', error);
      return null;
    }
  }

  private async fetchDetailJson(
    mediaType: 'anime' | 'tv' | 'movie',
    simklId: number,
  ): Promise<Record<string, any> | null> {
    const path =
      mediaType === 'movie'
        ? `/movies/${simklId}`
        : mediaType === 'tv'
          ? `/tv/${simklId}`
          : `/anime/${simklId}`;
    const url = this.buildApiUrl(path, {});
    if (!url) return null;

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: this.getHeaders(),
      });
      if (!response.ok) {
        return null;
      }
      const data = await response.json();
      if (!data || typeof data !== 'object') return null;
      return data as Record<string, any>;
    } catch (error) {
      logger.warn(`[Simkl Resolver] Error fetching ${path}:`, error);
      return null;
    }
  }

  private async fetchAnimeEpisodesJson(simklId: number): Promise<Array<Record<string, any>> | null> {
    const url = this.buildApiUrl(`/anime/episodes/${simklId}`, {});
    if (!url) return null;

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: this.getHeaders(),
      });
      if (!response.ok) {
        return null;
      }
      const data = await response.json();
      return Array.isArray(data) ? (data as Array<Record<string, any>>) : null;
    } catch (error) {
      logger.warn(`[Simkl Resolver] Error fetching /anime/episodes/${simklId}:`, error);
      return null;
    }
  }

  private detailToCachedEntry(
    mediaType: 'anime' | 'tv' | 'movie',
    simklId: number,
    detail: Record<string, any>,
    fallbackSlug?: string,
  ): SimklCachedEntry {
    const ids = (detail.ids ?? {}) as Record<string, unknown>;
    const mappedSeasons = Array.isArray(detail.mapped_tvdb_seasons)
      ? detail.mapped_tvdb_seasons
          .map((s: unknown) => parseIntOrUndefined(s))
          .filter((n): n is number => n !== undefined)
      : undefined;

    return {
      simklId,
      slug: parseStringOrUndefined(ids.slug) ?? fallbackSlug,
      title: parseStringOrUndefined(detail.title),
      enTitle: parseStringOrUndefined(detail.en_title),
      altTitles: extractAltTitles(detail.alt_titles),
      mediaType,
      animeType: parseStringOrUndefined(detail.anime_type),
      status: parseStringOrUndefined(detail.status)?.toLowerCase(),
      totalEpisodes: parseIntOrUndefined(detail.total_episodes),
      anilistId: parseIntOrUndefined(ids.anilist),
      tvdbId: parseStringOrUndefined(ids.tvdb),
      tmdbId: parseStringOrUndefined(ids.tmdb),
      imdbId: parseStringOrUndefined(ids.imdb),
      mappedTvdbSeasons: mappedSeasons,
      relations: extractRelations(detail.relations),
      fetchedAt: Date.now(),
    };
  }

  public async hydrateEntry(
    simklId: number,
    mediaType: 'anime' | 'tv' | 'movie' = 'anime',
    options?: {
      fallbackSlug?: string;
      forceRefresh?: boolean;
      fetchEpisodes?: boolean;
      contextTvdbId?: string;
      contextTmdbId?: string;
    },
  ): Promise<SimklCachedEntry | null> {
    const cache = this.getCache();
    const existing = cache.getEntry(simklId);
    const shouldFetchDetail = !existing || !this.isEntryFresh(existing, options?.forceRefresh);

    let entry: SimklCachedEntry | null = existing;

    if (shouldFetchDetail) {
      const detail = await this.fetchDetailJson(mediaType, simklId);
      if (detail) {
        entry = this.detailToCachedEntry(mediaType, simklId, detail, options?.fallbackSlug);
        cache.upsertEntry(entry);
      } else if (!existing) {
        return null;
      }
    }

    if (!entry) return null;

    const wantEpisodes =
      options?.fetchEpisodes !== false &&
      entry.mediaType === 'anime' &&
      entry.animeType !== 'movie';

    if (wantEpisodes) {
      const needEpisodes =
        shouldFetchDetail ||
        Boolean(options?.forceRefresh) ||
        !cache.hasEpisodesForEntry(simklId);

      if (needEpisodes) {
        const rawEpisodes = await this.fetchAnimeEpisodesJson(simklId);
        if (rawEpisodes) {
          const rows = this.parseAnimeEpisodeRows(
            entry,
            rawEpisodes,
            options?.contextTvdbId,
            options?.contextTmdbId,
          );
          cache.replaceEpisodesForEntry(simklId, rows);
        }
      }
    }

    return entry;
  }

  private parseAnimeEpisodeRows(
    entry: SimklCachedEntry,
    rawEpisodes: Array<Record<string, any>>,
    contextTvdbId?: string,
    contextTmdbId?: string,
  ): SimklCachedEpisodeRow[] {
    // If an entry matched the franchise via shared TMDB (e.g. Monogatari cours with legacy TVDB splits),
    // store contextTvdbId so TVDB-keyed queries resolve cleanly alongside TMDB queries.
    const effectiveTvdbId =
      contextTvdbId &&
      entry.tvdbId !== contextTvdbId &&
      contextTmdbId &&
      entry.tmdbId === contextTmdbId
        ? contextTvdbId
        : (entry.tvdbId ?? contextTvdbId);

    const effectiveTmdbId = entry.tmdbId ?? contextTmdbId;

    const rows: SimklCachedEpisodeRow[] = [];
    for (const raw of rawEpisodes) {
      if (!raw || typeof raw !== 'object') continue;
      const epNum = parseIntOrUndefined(raw.episode);
      if (epNum === undefined) continue;

      const isSpecialType = raw.type === 'special' || raw.season === 0;
      const episodeType: 'episode' | 'special' = isSpecialType ? 'special' : 'episode';
      const simklSeason = isSpecialType ? 0 : 1;

      const tvdbSeason = parseIntOrUndefined(raw.tvdb?.season);
      const tvdbEpisode = parseIntOrUndefined(raw.tvdb?.episode);
      const tmdbSeason = parseIntOrUndefined(raw.tmdb?.season);
      const tmdbEpisode = parseIntOrUndefined(raw.tmdb?.episode);

      rows.push({
        simklId: entry.simklId,
        simklSeason,
        simklEpisode: epNum,
        episodeType,
        title: parseStringOrUndefined(raw.title),
        tvdbId: tvdbSeason !== undefined && tvdbEpisode !== undefined ? effectiveTvdbId : undefined,
        tvdbSeason,
        tvdbEpisode,
        tmdbId: tmdbSeason !== undefined && tmdbEpisode !== undefined ? effectiveTmdbId : undefined,
        tmdbSeason,
        tmdbEpisode,
      });
    }
    return rows;
  }

  public async hydrateFranchiseFromRoot(
    rootSimklId: number,
    context: {
      tvdbId?: string;
      tmdbId?: string;
      fallbackSlug?: string;
      forceRefresh?: boolean;
    },
  ): Promise<SimklCachedEntry[]> {
    const root = await this.hydrateEntry(rootSimklId, 'anime', {
      fallbackSlug: context.fallbackSlug,
      forceRefresh: context.forceRefresh,
      fetchEpisodes: true,
      contextTvdbId: context.tvdbId,
      contextTmdbId: context.tmdbId,
    });

    if (!root) return [];

    const hydrated: SimklCachedEntry[] = [root];
    const targetTvdbId = context.tvdbId ?? root.tvdbId;
    const targetTmdbId = context.tmdbId ?? root.tmdbId;

    const relations = (root.relations ?? []).filter(
      (r) =>
        r.simklId !== rootSimklId &&
        (!r.animeType || FRANCHISE_ANIME_TYPES.has(r.animeType.toLowerCase())),
    );

    if (relations.length === 0) {
      return hydrated;
    }

    // Fetch relation details with bounded concurrency (Cloudflare-cached endpoint allows parallel)
    const concurrency = 4;
    for (let i = 0; i < relations.length; i += concurrency) {
      const batch = relations.slice(i, i + concurrency);
      const details = await Promise.all(
        batch.map(async (rel) => {
          // First fetch detail without episodes so we can filter out unrelated spin-offs
          const relEntry = await this.hydrateEntry(rel.simklId, 'anime', {
            forceRefresh: context.forceRefresh,
            fetchEpisodes: false,
          });
          if (!relEntry) return null;

          // Filter out spin-offs belonging to a different TVDB/TMDB franchise
          const tvdbMatches = Boolean(targetTvdbId && relEntry.tvdbId === targetTvdbId);
          const tmdbMatches = Boolean(targetTmdbId && relEntry.tmdbId === targetTmdbId);
          const hasNeitherTarget = !targetTvdbId && !targetTmdbId;

          if (!tvdbMatches && !tmdbMatches && !hasNeitherTarget) {
            return null;
          }

          // Hydrate episode map for this matching franchise entry
          const cache = this.getCache();
          if (context.forceRefresh || !cache.hasEpisodesForEntry(relEntry.simklId)) {
            const rawEpisodes = await this.fetchAnimeEpisodesJson(relEntry.simklId);
            if (rawEpisodes) {
              const rows = this.parseAnimeEpisodeRows(
                relEntry,
                rawEpisodes,
                targetTvdbId,
                targetTmdbId,
              );
              cache.replaceEpisodesForEntry(relEntry.simklId, rows);
            }
          }

          return relEntry;
        }),
      );

      for (const d of details) {
        if (d) hydrated.push(d);
      }
    }

    return hydrated;
  }

  private lookupEpisodeInCache(query: {
    anilistId?: number;
    anilistEpisode?: number;
    tvdbId?: string;
    tmdbId?: string;
    seasonNumber: number;
    episodeNumber: number;
    isSpecial?: boolean;
  }): SimklEpisodeMatch | null {
    const cache = this.getCache();

    // 1. Direct AniList ID match in cache
    if (query.anilistId !== undefined) {
      const entry = cache.getEntryByAnilistId(query.anilistId);
      if (entry) {
        const isStandaloneSpecial = isStandaloneSpecialType(entry.animeType);
        // Only trust direct AniList match for S0 if it points to a standalone OVA/special/movie,
        // or if this is a regular episode.
        if (!query.isSpecial || isStandaloneSpecial) {
          return {
            simklId: entry.simklId,
            simklSeason: 1,
            simklEpisode: query.anilistEpisode ?? query.episodeNumber,
            slug: entry.slug,
            title: entry.title,
            animeType: entry.animeType,
            source: 'cache-anilist',
          };
        }
      }
    }

    // 2. TVDB (season, episode) match in episode map
    if (query.tvdbId && isNumericId(query.tvdbId)) {
      const hit = cache.findEpisodeByTvdb(
        query.tvdbId.trim(),
        query.seasonNumber,
        query.episodeNumber,
      );
      if (hit) {
        return {
          simklId: hit.simklId,
          simklSeason: hit.simklSeason,
          simklEpisode: hit.simklEpisode,
          slug: hit.slug,
          title: hit.title,
          animeType: hit.animeType,
          source: 'cache-tvdb',
        };
      }
    }

    // 3. TMDB (season, episode) match in episode map (covers TMDB-only shows AND Bucket 2 inline specials)
    if (query.tmdbId) {
      const hit = cache.findEpisodeByTmdb(
        query.tmdbId.trim(),
        query.seasonNumber,
        query.episodeNumber,
      );
      if (hit) {
        return {
          simklId: hit.simklId,
          simklSeason: hit.simklSeason,
          simklEpisode: hit.simklEpisode,
          slug: hit.slug,
          title: hit.title,
          animeType: hit.animeType,
          source: 'cache-tmdb',
        };
      }
    }

    return null;
  }

  private async refreshStaleAiringEntries(tvdbId?: string, tmdbId?: string): Promise<boolean> {
    const cache = this.getCache();
    const candidates: SimklCachedEntry[] = [];
    if (tvdbId && isNumericId(tvdbId)) {
      candidates.push(...cache.getEntriesByTvdbId(tvdbId.trim()));
    }
    if (tmdbId) {
      for (const e of cache.getEntriesByTmdbId(tmdbId.trim(), 'anime')) {
        if (!candidates.some((c) => c.simklId === e.simklId)) {
          candidates.push(e);
        }
      }
    }

    const staleAiring = candidates.filter(
      (e) => e.status !== 'ended' && Date.now() - e.fetchedAt >= AIRING_ENTRY_TTL_MS,
    );
    if (staleAiring.length === 0) return false;

    for (const entry of staleAiring) {
      await this.hydrateEntry(entry.simklId, 'anime', {
        forceRefresh: true,
        fetchEpisodes: true,
        contextTvdbId: tvdbId && isNumericId(tvdbId) ? tvdbId.trim() : undefined,
        contextTmdbId: tmdbId?.trim(),
      });
    }
    return true;
  }

  public async resolveEpisode(query: SimklEpisodeLookupQuery): Promise<SimklEpisodeMatch | null> {
    // 0. Manual override in mapping-overrides.json always wins
    if (query.override?.skipSimkl) {
      return null;
    }
    if (query.override?.simklId !== undefined) {
      const existing = this.getCache().getEntry(query.override.simklId);
      return {
        simklId: query.override.simklId,
        simklSeason: query.override.simklSeason ?? 1,
        simklEpisode: query.override.simklEpisode ?? query.episodeNumber,
        slug: existing?.slug,
        title: existing?.title,
        animeType: existing?.animeType,
        source: 'override',
      };
    }

    const numericTvdbId =
      query.tvdbId && isNumericId(query.tvdbId) ? query.tvdbId.trim() : undefined;
    const cleanTmdbId = query.tmdbId?.trim() || undefined;

    // 1. Local SQLite cache check (0 HTTP calls)
    if (!query.forceRefresh) {
      const cached = this.lookupEpisodeInCache({
        anilistId: query.anilistId,
        anilistEpisode: query.anilistEpisode,
        tvdbId: numericTvdbId,
        tmdbId: cleanTmdbId,
        seasonNumber: query.seasonNumber,
        episodeNumber: query.episodeNumber,
        isSpecial: query.isSpecial,
      });
      if (cached) {
        return cached;
      }

      // If we already have airing entries cached for this show, refresh their episode lists
      // before spending a /redirect call.
      const refreshed = await this.refreshStaleAiringEntries(numericTvdbId, cleanTmdbId);
      if (refreshed) {
        const afterRefresh = this.lookupEpisodeInCache({
          anilistId: query.anilistId,
          anilistEpisode: query.anilistEpisode,
          tvdbId: numericTvdbId,
          tmdbId: cleanTmdbId,
          seasonNumber: query.seasonNumber,
          episodeNumber: query.episodeNumber,
          isSpecial: query.isSpecial,
        });
        if (afterRefresh) {
          return afterRefresh;
        }
      }
    }

    // No client_id configured -> skip live Simkl resolution cleanly
    if (!appConfig.simkl?.client_id?.trim()) {
      return null;
    }

    const cache = this.getCache();

    // 2. Live Step A — AniList via /redirect (cross-verified by ids.anilist)
    if (query.anilistId !== undefined) {
      const lookupKey = `anilist:${query.anilistId}`;
      if (!this.isLookupNegativeFresh(lookupKey, query.forceRefresh)) {
        const redir = await this.resolveRedirect({ anilist: query.anilistId });
        if (redir && redir.mediaType === 'anime') {
          const entry = await this.hydrateEntry(redir.simklId, 'anime', {
            fallbackSlug: redir.slug,
            forceRefresh: query.forceRefresh,
            fetchEpisodes: true,
            contextTvdbId: numericTvdbId,
            contextTmdbId: cleanTmdbId,
          });
          if (entry && entry.anilistId === query.anilistId) {
            cache.setLookup(lookupKey, entry.simklId);
            const isStandaloneSpecial = isStandaloneSpecialType(entry.animeType);
            if (!query.isSpecial || isStandaloneSpecial) {
              return {
                simklId: entry.simklId,
                simklSeason: 1,
                simklEpisode: query.anilistEpisode ?? query.episodeNumber,
                slug: entry.slug,
                title: entry.title,
                animeType: entry.animeType,
                source: 'redirect-anilist',
              };
            }
          } else {
            logger.warn(
              `[Simkl Resolver] /redirect?anilist=${query.anilistId} returned Simkl ${redir.simklId} whose ids.anilist (${entry?.anilistId ?? 'none'}) did not match. Falling back.`,
            );
            cache.setLookup(lookupKey, null);
          }
        } else {
          cache.setLookup(lookupKey, null);
        }
      }
    }

    // 3. Live Step B — TVDB (or TMDB if TVDB missing) via /redirect + relations[] franchise walk
    if (numericTvdbId) {
      const lookupKey = `tvdb:${numericTvdbId}`;
      const existingLookup = cache.getLookup(lookupKey);
      const alreadyHydrated =
        !query.forceRefresh &&
        existingLookup &&
        (existingLookup.simklId === null
          ? Date.now() - existingLookup.fetchedAt < NEGATIVE_CACHE_TTL_MS
          : Date.now() - existingLookup.fetchedAt < AIRING_ENTRY_TTL_MS);

      if (!alreadyHydrated) {
        const redir = await this.resolveRedirect({ tvdb: numericTvdbId });
        if (redir && redir.mediaType === 'anime') {
          cache.setLookup(lookupKey, redir.simklId);
          await this.hydrateFranchiseFromRoot(redir.simklId, {
            tvdbId: numericTvdbId,
            tmdbId: cleanTmdbId,
            fallbackSlug: redir.slug,
            forceRefresh: query.forceRefresh,
          });
          const hit = this.lookupEpisodeInCache({
            tvdbId: numericTvdbId,
            tmdbId: cleanTmdbId,
            seasonNumber: query.seasonNumber,
            episodeNumber: query.episodeNumber,
            isSpecial: query.isSpecial,
          });
          if (hit) {
            return { ...hit, source: 'redirect-tvdb' };
          }
        } else {
          cache.setLookup(lookupKey, null);
        }
      }
    } else if (cleanTmdbId) {
      const lookupKey = `tmdb:tv:${cleanTmdbId}`;
      const existingLookup = cache.getLookup(lookupKey);
      const alreadyHydrated =
        !query.forceRefresh &&
        existingLookup &&
        (existingLookup.simklId === null
          ? Date.now() - existingLookup.fetchedAt < NEGATIVE_CACHE_TTL_MS
          : Date.now() - existingLookup.fetchedAt < AIRING_ENTRY_TTL_MS);

      if (!alreadyHydrated) {
        const redir = await this.resolveRedirect({ type: 'tv', tmdb: cleanTmdbId });
        if (redir && redir.mediaType === 'anime') {
          cache.setLookup(lookupKey, redir.simklId);
          await this.hydrateFranchiseFromRoot(redir.simklId, {
            tmdbId: cleanTmdbId,
            fallbackSlug: redir.slug,
            forceRefresh: query.forceRefresh,
          });
          const hit = this.lookupEpisodeInCache({
            tmdbId: cleanTmdbId,
            seasonNumber: query.seasonNumber,
            episodeNumber: query.episodeNumber,
            isSpecial: query.isSpecial,
          });
          if (hit) {
            return { ...hit, source: 'redirect-tmdb' };
          }
        } else {
          cache.setLookup(lookupKey, null);
        }
      }
    }

    // 4. Live Step C — Raw Title (+ Year) via /redirect + cross-verification + relations[] walk
    if (query.seriesName?.trim()) {
      const cleanTitle = query.seriesName.trim();
      const lookupKey = `title:anime:${normalizeSimklTitle(cleanTitle)}:${query.year ?? ''}`;
      if (!this.isLookupNegativeFresh(lookupKey, query.forceRefresh)) {
        const redir = await this.resolveRedirect({
          type: 'anime',
          title: cleanTitle,
          year: query.year,
        });
        if (redir && redir.mediaType === 'anime') {
          const root = await this.hydrateEntry(redir.simklId, 'anime', {
            fallbackSlug: redir.slug,
            forceRefresh: query.forceRefresh,
            fetchEpisodes: false,
          });

          const conflictingTvdb = Boolean(numericTvdbId && root?.tvdbId && root.tvdbId !== numericTvdbId);
          const conflictingTmdb = Boolean(cleanTmdbId && root?.tmdbId && root.tmdbId !== cleanTmdbId);
          const titleMatches = root
            ? titlesMatchLoosely(cleanTitle, [
                root.title,
                root.enTitle,
                ...(root.altTitles ?? []),
              ])
            : false;

          if (root && !conflictingTvdb && !conflictingTmdb && titleMatches) {
            cache.setLookup(lookupKey, root.simklId);
            const effectiveTvdb = numericTvdbId ?? root.tvdbId;
            const effectiveTmdb = cleanTmdbId ?? root.tmdbId;
            await this.hydrateFranchiseFromRoot(root.simklId, {
              tvdbId: effectiveTvdb,
              tmdbId: effectiveTmdb,
              fallbackSlug: redir.slug,
              forceRefresh: query.forceRefresh,
            });
            const hit = this.lookupEpisodeInCache({
              tvdbId: effectiveTvdb,
              tmdbId: effectiveTmdb,
              seasonNumber: query.seasonNumber,
              episodeNumber: query.episodeNumber,
              isSpecial: query.isSpecial,
            });
            if (hit) {
              return { ...hit, source: 'redirect-title' };
            }
          } else {
            logger.warn(
              `[Simkl Resolver] Rejected title redirect match for "${cleanTitle}" -> Simkl ${redir.simklId} ("${root?.title ?? 'unknown'}") due to cross-verification mismatch.`,
            );
            cache.setLookup(lookupKey, null);
          }
        } else {
          cache.setLookup(lookupKey, null);
        }
      }
    }

    return null;
  }

  private lookupMovieInCache(query: {
    anilistId?: number;
    tmdbId?: string;
    tvdbId?: string;
    imdbId?: string;
  }): SimklMovieMatch | null {
    const cache = this.getCache();

    if (query.anilistId !== undefined) {
      const entry = cache.getEntryByAnilistId(query.anilistId);
      if (entry) {
        return {
          simklId: entry.simklId,
          mediaType: entry.mediaType === 'movie' ? 'movie' : 'anime',
          totalEpisodes: entry.totalEpisodes,
          slug: entry.slug,
          title: entry.title,
          animeType: entry.animeType,
          source: 'cache-anilist',
        };
      }
    }

    if (query.tmdbId) {
      const entries = cache.getEntriesByTmdbId(query.tmdbId.trim());
      const movieEntry = entries.find(
        (e) => e.mediaType === 'movie' || e.animeType === 'movie',
      );
      if (movieEntry) {
        return {
          simklId: movieEntry.simklId,
          mediaType: movieEntry.mediaType === 'movie' ? 'movie' : 'anime',
          totalEpisodes: movieEntry.totalEpisodes,
          slug: movieEntry.slug,
          title: movieEntry.title,
          animeType: movieEntry.animeType,
          source: 'cache-tmdb',
        };
      }
    }

    if (query.tvdbId && isNumericId(query.tvdbId)) {
      const entries = cache.getEntriesByTvdbId(query.tvdbId.trim());
      const movieEntry = entries.find(
        (e) => e.mediaType === 'movie' || e.animeType === 'movie',
      );
      if (movieEntry) {
        return {
          simklId: movieEntry.simklId,
          mediaType: movieEntry.mediaType === 'movie' ? 'movie' : 'anime',
          totalEpisodes: movieEntry.totalEpisodes,
          slug: movieEntry.slug,
          title: movieEntry.title,
          animeType: movieEntry.animeType,
          source: 'cache-tvdb',
        };
      }
    }

    if (query.imdbId) {
      const entry = cache.getEntryByImdbId(query.imdbId.trim());
      if (entry && (entry.mediaType === 'movie' || entry.animeType === 'movie')) {
        return {
          simklId: entry.simklId,
          mediaType: entry.mediaType === 'movie' ? 'movie' : 'anime',
          totalEpisodes: entry.totalEpisodes,
          slug: entry.slug,
          title: entry.title,
          animeType: entry.animeType,
          source: 'cache-imdb',
        };
      }
    }

    return null;
  }

  public async resolveMovie(query: SimklMovieLookupQuery): Promise<SimklMovieMatch | null> {
    if (query.override?.skipSimkl) {
      return null;
    }
    if (query.override?.simklId !== undefined) {
      const existing = this.getCache().getEntry(query.override.simklId);
      const mediaType: 'anime' | 'movie' =
        existing?.mediaType === 'movie' && query.override.simklEpisode === undefined
          ? 'movie'
          : 'anime';
      return {
        simklId: query.override.simklId,
        mediaType,
        simklEpisode: query.override.simklEpisode,
        totalEpisodes: existing?.totalEpisodes,
        slug: existing?.slug,
        title: existing?.title,
        animeType: existing?.animeType,
        source: 'override',
      };
    }

    const numericTvdbId =
      query.tvdbId && isNumericId(query.tvdbId) ? query.tvdbId.trim() : undefined;
    const cleanTmdbId = query.tmdbId?.trim() || undefined;
    const cleanImdbId = query.imdbId?.trim() || undefined;

    if (!query.forceRefresh) {
      const cached = this.lookupMovieInCache({
        anilistId: query.anilistId,
        tmdbId: cleanTmdbId,
        tvdbId: numericTvdbId,
        imdbId: cleanImdbId,
      });
      if (cached) return cached;
    }

    if (!appConfig.simkl?.client_id?.trim()) {
      return null;
    }

    const cache = this.getCache();

    // 1. AniList
    if (query.anilistId !== undefined) {
      const lookupKey = `anilist:${query.anilistId}`;
      if (!this.isLookupNegativeFresh(lookupKey, query.forceRefresh)) {
        const redir = await this.resolveRedirect({ anilist: query.anilistId });
        if (redir) {
          const entry = await this.hydrateEntry(redir.simklId, redir.mediaType, {
            fallbackSlug: redir.slug,
            forceRefresh: query.forceRefresh,
            fetchEpisodes: false,
          });
          if (entry && entry.anilistId === query.anilistId) {
            cache.setLookup(lookupKey, entry.simklId);
            return {
              simklId: entry.simklId,
              mediaType: entry.mediaType === 'movie' ? 'movie' : 'anime',
              totalEpisodes: entry.totalEpisodes,
              slug: entry.slug,
              title: entry.title,
              animeType: entry.animeType,
              source: 'redirect-anilist',
            };
          }
          cache.setLookup(lookupKey, null);
        } else {
          cache.setLookup(lookupKey, null);
        }
      }
    }

    // 2. TMDB (movie)
    if (cleanTmdbId) {
      const lookupKey = `tmdb:movie:${cleanTmdbId}`;
      if (!this.isLookupNegativeFresh(lookupKey, query.forceRefresh)) {
        const redir = await this.resolveRedirect({ type: 'movie', tmdb: cleanTmdbId });
        if (redir) {
          const entry = await this.hydrateEntry(redir.simklId, redir.mediaType, {
            fallbackSlug: redir.slug,
            forceRefresh: query.forceRefresh,
            fetchEpisodes: false,
          });
          if (entry) {
            cache.setLookup(lookupKey, entry.simklId);
            return {
              simklId: entry.simklId,
              mediaType: entry.mediaType === 'movie' ? 'movie' : 'anime',
              totalEpisodes: entry.totalEpisodes,
              slug: entry.slug,
              title: entry.title,
              animeType: entry.animeType,
              source: 'redirect-tmdb',
            };
          }
        }
        cache.setLookup(lookupKey, null);
      }
    }

    // 3. TVDB
    if (numericTvdbId) {
      const lookupKey = `tvdb:movie:${numericTvdbId}`;
      if (!this.isLookupNegativeFresh(lookupKey, query.forceRefresh)) {
        const redir = await this.resolveRedirect({ type: 'movie', tvdb: numericTvdbId });
        if (redir) {
          const entry = await this.hydrateEntry(redir.simklId, redir.mediaType, {
            fallbackSlug: redir.slug,
            forceRefresh: query.forceRefresh,
            fetchEpisodes: false,
          });
          if (entry) {
            cache.setLookup(lookupKey, entry.simklId);
            return {
              simklId: entry.simklId,
              mediaType: entry.mediaType === 'movie' ? 'movie' : 'anime',
              totalEpisodes: entry.totalEpisodes,
              slug: entry.slug,
              title: entry.title,
              animeType: entry.animeType,
              source: 'redirect-tvdb',
            };
          }
        }
        cache.setLookup(lookupKey, null);
      }
    }

    // 4. IMDb
    if (cleanImdbId) {
      const lookupKey = `imdb:${cleanImdbId}`;
      if (!this.isLookupNegativeFresh(lookupKey, query.forceRefresh)) {
        const redir = await this.resolveRedirect({ imdb: cleanImdbId });
        if (redir) {
          const entry = await this.hydrateEntry(redir.simklId, redir.mediaType, {
            fallbackSlug: redir.slug,
            forceRefresh: query.forceRefresh,
            fetchEpisodes: false,
          });
          if (entry) {
            cache.setLookup(lookupKey, entry.simklId);
            return {
              simklId: entry.simklId,
              mediaType: entry.mediaType === 'movie' ? 'movie' : 'anime',
              totalEpisodes: entry.totalEpisodes,
              slug: entry.slug,
              title: entry.title,
              animeType: entry.animeType,
              source: 'redirect-imdb',
            };
          }
        }
        cache.setLookup(lookupKey, null);
      }
    }

    // 5. Title (+ Year)
    if (query.title?.trim()) {
      const cleanTitle = query.title.trim();
      const lookupKey = `title:movie:${normalizeSimklTitle(cleanTitle)}:${query.year ?? ''}`;
      if (!this.isLookupNegativeFresh(lookupKey, query.forceRefresh)) {
        const redir = await this.resolveRedirect({
          type: 'movie',
          title: cleanTitle,
          year: query.year,
        });
        if (redir) {
          const entry = await this.hydrateEntry(redir.simklId, redir.mediaType, {
            fallbackSlug: redir.slug,
            forceRefresh: query.forceRefresh,
            fetchEpisodes: false,
          });
          if (
            entry &&
            titlesMatchLoosely(cleanTitle, [entry.title, entry.enTitle, ...(entry.altTitles ?? [])])
          ) {
            cache.setLookup(lookupKey, entry.simklId);
            return {
              simklId: entry.simklId,
              mediaType: entry.mediaType === 'movie' ? 'movie' : 'anime',
              totalEpisodes: entry.totalEpisodes,
              slug: entry.slug,
              title: entry.title,
              animeType: entry.animeType,
              source: 'redirect-title',
            };
          }
        }
        cache.setLookup(lookupKey, null);
      }
    }

    return null;
  }

  /**
   * Pure local SQLite lookup for a catalog show (0 network requests).
   * Used by GET /api/overrides to display cached Simkl mappings without touching Simkl API.
   */
  public lookupCachedShowSimklMap(params: {
    tvdbId: string;
    tmdbId?: string;
    isMovie?: boolean;
    seasons: Record<
      string,
      {
        seasonNumber: number;
        episodes: Record<string, { episodeNumber: number }>;
      }
    >;
    anilistByEpisode?: Record<
      string,
      Record<string, { anilistId: number; anilistEpisode: number } | null>
    >;
  }): SimklShowMappingsMap {
    const cache = this.getCache();
    const numericTvdbId = isNumericId(params.tvdbId) ? params.tvdbId.trim() : undefined;
    const effectiveTmdbId =
      params.tmdbId?.trim() ||
      (params.tvdbId.startsWith('tmdb-') ? params.tvdbId.slice('tmdb-'.length).trim() : undefined);

    const result: SimklShowMappingsMap = {};

    // Preload TVDB & TMDB episode maps in at most 2 fast indexed queries
    const tvdbMap = new Map<string, CachedSimklEpisodeInfo>();
    if (numericTvdbId) {
      for (const row of cache.getEpisodesForTvdbShow(numericTvdbId)) {
        const key = `${row.tvdbSeason}:${row.tvdbEpisode}`;
        if (!tvdbMap.has(key)) {
          tvdbMap.set(key, {
            simklId: row.simklId,
            slug: row.slug,
            title: row.title,
            animeType: row.animeType,
            season: row.simklSeason,
            episode: row.simklEpisode,
            matchSource: 'tvdb',
          });
        }
      }
    }

    const tmdbMap = new Map<string, CachedSimklEpisodeInfo>();
    if (effectiveTmdbId) {
      for (const row of cache.getEpisodesForTmdbShow(effectiveTmdbId)) {
        const key = `${row.tmdbSeason}:${row.tmdbEpisode}`;
        if (!tmdbMap.has(key)) {
          tmdbMap.set(key, {
            simklId: row.simklId,
            slug: row.slug,
            title: row.title,
            animeType: row.animeType,
            season: row.simklSeason,
            episode: row.simklEpisode,
            matchSource: 'tmdb',
          });
        }
      }
    }

    const anilistEntryCache = new Map<number, SimklCachedEntry | null>();
    const getAnilistEntry = (anilistId: number): SimklCachedEntry | null => {
      if (!anilistEntryCache.has(anilistId)) {
        anilistEntryCache.set(anilistId, cache.getEntryByAnilistId(anilistId));
      }
      return anilistEntryCache.get(anilistId) ?? null;
    };

    // Detect standalone movie
    const seasonKeys = Object.keys(params.seasons || {});
    const isMovieShow =
      Boolean(params.isMovie) ||
      (seasonKeys.length === 1 &&
        seasonKeys[0] === '0' &&
        Object.keys(params.seasons['0']?.episodes || {}).length === 1 &&
        Boolean(params.seasons['0']?.episodes['1']));

    for (const [seasonNumStr, season] of Object.entries(params.seasons || {})) {
      const seasonNum = parseInt(seasonNumStr, 10);
      result[seasonNumStr] = {};

      for (const [epNumStr] of Object.entries(season.episodes || {})) {
        const epNum = parseInt(epNumStr, 10);
        const anilistInfo = params.anilistByEpisode?.[seasonNumStr]?.[epNumStr] ?? null;

        let match: CachedSimklEpisodeInfo | null = null;

        // 1. Movie match (when standalone movie S0E1)
        if (isMovieShow && seasonNum === 0 && epNum === 1) {
          const movieMatch = this.lookupMovieInCache({
            anilistId: anilistInfo?.anilistId,
            tmdbId: effectiveTmdbId,
            tvdbId: numericTvdbId,
          });
          if (movieMatch) {
            const matchSource: 'anilist' | 'tvdb' | 'tmdb' =
              movieMatch.source === 'cache-anilist'
                ? 'anilist'
                : movieMatch.source === 'cache-tvdb'
                  ? 'tvdb'
                  : 'tmdb';
            match = {
              simklId: movieMatch.simklId,
              slug: movieMatch.slug,
              title: movieMatch.title,
              animeType: movieMatch.animeType ?? 'movie',
              season: 1,
              episode: 1,
              matchSource,
            };
          }
        }

        // 2. AniList match
        if (!match && anilistInfo?.anilistId) {
          const entry = getAnilistEntry(anilistInfo.anilistId);
          if (entry) {
            const isStandaloneSpecial = isStandaloneSpecialType(entry.animeType);
            if (seasonNum !== 0 || isStandaloneSpecial) {
              match = {
                simklId: entry.simklId,
                slug: entry.slug,
                title: entry.title,
                animeType: entry.animeType,
                season: 1,
                episode: anilistInfo.anilistEpisode,
                matchSource: 'anilist',
              };
            }
          }
        }

        // 3. TVDB episode map match (covers regular seasons AND Bucket 1 S0 OVAs!)
        if (!match) {
          match = tvdbMap.get(`${seasonNum}:${epNum}`) ?? null;
        }

        // 4. TMDB episode map match (covers TMDB-only shows AND Bucket 2 inline S0 specials!)
        if (!match) {
          match = tmdbMap.get(`${seasonNum}:${epNum}`) ?? null;
        }

        result[seasonNumStr][epNumStr] = match;
      }
    }

    return result;
  }

  /**
   * On-demand single-series Simkl fetch for the Overrides UI button.
   * Respects /redirect guardrails by doing minimal /redirect calls for 1 show,
   * then hydrating the full franchise via free Cloudflare-cached /anime/{id} & /anime/episodes/{id}.
   */
  public async fetchSimklForShow(
    params: FetchSimklForShowParams,
  ): Promise<{ summary: FetchSimklForShowSummary; simkl: SimklShowMappingsMap }> {
    const cache = this.getCache();
    const numericTvdbId = isNumericId(params.tvdbId) ? params.tvdbId.trim() : undefined;
    const effectiveTmdbId =
      params.tmdbId?.trim() ||
      (params.tvdbId.startsWith('tmdb-') ? params.tvdbId.slice('tmdb-'.length).trim() : undefined);

    let redirectCallsUsed = 0;
    const resolvedEntryIds = new Set<number>();
    let rootSimklId: number | undefined;

    const seasonKeys = Object.keys(params.seasons || {});
    const isMovieShow =
      Boolean(params.isMovie) ||
      (seasonKeys.length === 1 &&
        seasonKeys[0] === '0' &&
        Object.keys(params.seasons['0']?.episodes || {}).length === 1 &&
        Boolean(params.seasons['0']?.episodes['1']));

    if (isMovieShow) {
      const anilistInfo = params.anilistByEpisode?.['0']?.['1'] ?? null;
      const movieMatch = await this.resolveMovie({
        anilistId: anilistInfo?.anilistId,
        tmdbId: effectiveTmdbId,
        tvdbId: numericTvdbId,
        title: params.title,
        year: params.year,
        forceRefresh: params.forceRefresh,
      });
      if (movieMatch) {
        resolvedEntryIds.add(movieMatch.simklId);
        rootSimklId = movieMatch.simklId;
        if (movieMatch.source.startsWith('redirect-')) {
          redirectCallsUsed++;
        }
      }
    } else {
      // 1. Try TVDB -> TMDB -> Title once to hydrate the whole franchise via relations[]
      let rootRedir: RedirectResult | null = null;

      if (numericTvdbId) {
        redirectCallsUsed++;
        rootRedir = await this.resolveRedirect({ tvdb: numericTvdbId });
        cache.setLookup(`tvdb:${numericTvdbId}`, rootRedir?.simklId ?? null);
      }

      if (!rootRedir && effectiveTmdbId) {
        redirectCallsUsed++;
        rootRedir = await this.resolveRedirect({ type: 'tv', tmdb: effectiveTmdbId });
        cache.setLookup(`tmdb:tv:${effectiveTmdbId}`, rootRedir?.simklId ?? null);
      }

      if (!rootRedir && params.title?.trim()) {
        redirectCallsUsed++;
        const titleRedir = await this.resolveRedirect({
          type: 'anime',
          title: params.title.trim(),
          year: params.year,
        });
        if (titleRedir && titleRedir.mediaType === 'anime') {
          const candidate = await this.hydrateEntry(titleRedir.simklId, 'anime', {
            fallbackSlug: titleRedir.slug,
            forceRefresh: params.forceRefresh,
            fetchEpisodes: false,
          });
          const conflictingTvdb = Boolean(
            numericTvdbId && candidate?.tvdbId && candidate.tvdbId !== numericTvdbId,
          );
          const conflictingTmdb = Boolean(
            effectiveTmdbId && candidate?.tmdbId && candidate.tmdbId !== effectiveTmdbId,
          );
          if (
            candidate &&
            !conflictingTvdb &&
            !conflictingTmdb &&
            titlesMatchLoosely(params.title, [
              candidate.title,
              candidate.enTitle,
              ...(candidate.altTitles ?? []),
            ])
          ) {
            rootRedir = titleRedir;
          }
        }
      }

      if (rootRedir && rootRedir.mediaType === 'anime') {
        rootSimklId = rootRedir.simklId;
        const hydrated = await this.hydrateFranchiseFromRoot(rootRedir.simklId, {
          tvdbId: numericTvdbId,
          tmdbId: effectiveTmdbId,
          fallbackSlug: rootRedir.slug,
          forceRefresh: params.forceRefresh,
        });
        for (const e of hydrated) {
          resolvedEntryIds.add(e.simklId);
        }
      }

      // 2. For any distinct AniList IDs in this show that weren't already covered by franchise hydration
      // (e.g., standalone OVAs/specials or split entries not linked via TVDB), resolve them via /redirect?anilist=
      const distinctAnilistIds = new Set<number>();
      for (const seasonMap of Object.values(params.anilistByEpisode || {})) {
        for (const info of Object.values(seasonMap || {})) {
          if (info?.anilistId) {
            distinctAnilistIds.add(info.anilistId);
          }
        }
      }

      for (const anilistId of distinctAnilistIds) {
        const existing = cache.getEntryByAnilistId(anilistId);
        if (existing && !params.forceRefresh) {
          resolvedEntryIds.add(existing.simklId);
          continue;
        }
        if (existing && resolvedEntryIds.has(existing.simklId)) {
          continue;
        }

        redirectCallsUsed++;
        const redir = await this.resolveRedirect({ anilist: anilistId });
        if (redir && redir.mediaType === 'anime') {
          const entry = await this.hydrateEntry(redir.simklId, 'anime', {
            fallbackSlug: redir.slug,
            forceRefresh: params.forceRefresh,
            fetchEpisodes: true,
            contextTvdbId: numericTvdbId,
            contextTmdbId: effectiveTmdbId,
          });
          if (entry && entry.anilistId === anilistId) {
            cache.setLookup(`anilist:${anilistId}`, entry.simklId);
            resolvedEntryIds.add(entry.simklId);
            if (!rootSimklId) rootSimklId = entry.simklId;
          } else {
            cache.setLookup(`anilist:${anilistId}`, null);
          }
        } else {
          cache.setLookup(`anilist:${anilistId}`, null);
        }
      }
    }

    const simkl = this.lookupCachedShowSimklMap({
      tvdbId: params.tvdbId,
      tmdbId: params.tmdbId,
      isMovie: params.isMovie,
      seasons: params.seasons,
      anilistByEpisode: params.anilistByEpisode,
    });

    let mappedEpisodes = 0;
    let mappedSpecials = 0;
    for (const [sKey, eps] of Object.entries(simkl)) {
      for (const info of Object.values(eps)) {
        if (!info) continue;
        if (sKey === '0' && !isMovieShow) {
          mappedSpecials++;
        } else {
          mappedEpisodes++;
        }
      }
    }

    return {
      summary: {
        resolvedEntries: resolvedEntryIds.size,
        mappedEpisodes,
        mappedSpecials,
        redirectCallsUsed,
        rootSimklId,
      },
      simkl,
    };
  }
}

export const defaultSimklResolver = new SimklResolver();
