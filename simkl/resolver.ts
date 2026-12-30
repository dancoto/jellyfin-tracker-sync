import { appConfig } from '../shared/config';
import { logger } from '../shared/logger';
import {
  getDefaultSimklCacheDb,
  type SimklCacheDatabase,
  type SimklCachedEntry,
  type SimklCachedEpisodeRow,
  type SimklCachedExtIds,
  type SimklCachedRelation,
  type SimklExtAnilistRow,
  type SimklExtIdMapping,
  type SimklRangeItem,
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

const ROMAN_TO_INT: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
  x: 10,
};

/**
 * Extract an explicit part/chapter/movie number (1..maxParts) from a multi-part movie title.
 * Examples:
 * - "Kizumonogatari Part 2: Nekketsu" -> 2
 * - "Kizumonogatari III: Reiketsu-hen" -> 3
 * - "The Garden of Sinners Chapter 4: The Hollow Shrine" -> 4
 */
export const extractMoviePartNumber = (
  title: string | undefined,
  maxParts: number,
): number | undefined => {
  if (!title || !Number.isInteger(maxParts) || maxParts <= 1) return undefined;
  const trimmed = title.trim();
  if (!trimmed) return undefined;

  const checkBound = (n: number): number | undefined =>
    Number.isInteger(n) && n >= 1 && n <= maxParts ? n : undefined;

  // 1. Explicit numeric label: Part 2, Pt. 3, Chapter 4, Movie 1, Film 2, Act 2, Vol. 3
  const numLabel = trimmed.match(
    /\b(?:part|pt\.?|chapter|ch\.?|movie|film|act|vol\.?)\s*(\d+)\b/i,
  );
  if (numLabel) {
    const bound = checkBound(parseInt(numLabel[1]!, 10));
    if (bound !== undefined) return bound;
  }

  // 2. Explicit Roman numeral label: Part II, Chapter IV, Movie III
  const romanLabel = trimmed.match(
    /\b(?:part|pt\.?|chapter|ch\.?|movie|film|act|vol\.?)\s*(i{1,3}|iv|vi{0,3}|ix|x)\b/i,
  );
  if (romanLabel) {
    const val = ROMAN_TO_INT[romanLabel[1]!.toLowerCase()];
    if (val !== undefined) {
      const bound = checkBound(val);
      if (bound !== undefined) return bound;
    }
  }

  // 3. Standalone Roman numeral after a prefix word (avoids pronoun "I" at start of title)
  const standaloneRoman = trimmed.match(
    /\S[\s:\-–—]+(i{1,3}|iv|vi{0,3}|ix|x)(?=$|[\s:\-–—])/i,
  );
  if (standaloneRoman) {
    const val = ROMAN_TO_INT[standaloneRoman[1]!.toLowerCase()];
    if (val !== undefined) {
      const bound = checkBound(val);
      if (bound !== undefined) return bound;
    }
  }

  return undefined;
};

/**
 * Match a multi-part movie title against Simkl's /anime/episodes/{id} episode titles.
 * Returns the simklEpisode number only when exactly one episode matches unambiguously.
 */
export const matchMovieEpisodeByTitle = (
  movieTitle: string | undefined,
  episodes: SimklCachedEpisodeRow[],
): number | undefined => {
  if (!movieTitle) return undefined;
  const normMovie = normalizeSimklTitle(movieTitle);
  if (!normMovie) return undefined;

  const regularEps = episodes.filter(
    (e) => e.episodeType === 'episode' && e.simklSeason === 1 && e.title,
  );
  if (regularEps.length === 0) return undefined;

  const matched: number[] = [];
  for (const ep of regularEps) {
    const rawEpTitle = ep.title!;
    const stripped = rawEpTitle
      .replace(/\b(?:arc|movie|film|part)\b/gi, '')
      .trim();
    const candidates = [rawEpTitle, stripped].map(normalizeSimklTitle).filter((c) => c.length >= 5);
    const isHit = candidates.some(
      (cand) =>
        normMovie === cand ||
        normMovie.includes(cand) ||
        (normMovie.length >= 6 && cand.includes(normMovie)),
    );
    if (isHit) {
      matched.push(ep.simklEpisode);
    }
  }

  return matched.length === 1 ? matched[0] : undefined;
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

const parseRangeItem = (raw: unknown): SimklRangeItem | null => {
  if (typeof raw === 'number' && Number.isInteger(raw)) return raw;
  if (
    Array.isArray(raw) &&
    raw.length === 2 &&
    typeof raw[0] === 'number' &&
    typeof raw[1] === 'number' &&
    Number.isInteger(raw[0]) &&
    Number.isInteger(raw[1])
  ) {
    return [raw[0], raw[1]];
  }
  return null;
};

const parseRangeList = (raw: unknown): SimklRangeItem[] | null => {
  if (!Array.isArray(raw)) return null;
  const out: SimklRangeItem[] = [];
  for (const item of raw) {
    const parsed = parseRangeItem(item);
    if (parsed !== null) out.push(parsed);
  }
  return out.length > 0 ? out : null;
};

const extractExtIds = (rawExtIds: unknown): SimklCachedExtIds | undefined => {
  if (!rawExtIds || typeof rawExtIds !== 'object') return undefined;
  const obj = rawExtIds as Record<string, unknown>;

  const parseList = (list: unknown): SimklExtIdMapping[] | undefined => {
    if (!Array.isArray(list)) return undefined;
    const out: SimklExtIdMapping[] = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const extId = parseStringOrUndefined(r.ext_id);
      const seasons = parseRangeList(r.seasons);
      if (!extId || !seasons) continue;
      out.push({
        extId,
        seasons,
        episodes: parseRangeList(r.episodes),
        extSeasons: parseRangeList(r.ext_seasons),
        extEpisodes: parseRangeList(r.ext_episodes),
      });
    }
    return out.length > 0 ? out : undefined;
  };

  const mal = parseList(obj.mal);
  const tmdb = parseList(obj.tmdb);
  if (!mal && !tmdb) return undefined;
  return { ...(mal ? { mal } : {}), ...(tmdb ? { tmdb } : {}) };
};

const toBounds = (item: SimklRangeItem): [number, number] =>
  Array.isArray(item) ? [item[0], item[1]] : [item, item];

const buildExtAnilistRowsForMapping = (
  anilistId: number,
  simklId: number,
  mapping: SimklExtIdMapping,
): SimklExtAnilistRow[] => {
  if (!mapping.episodes || !mapping.extEpisodes) return [];
  const rows: SimklExtAnilistRow[] = [];
  const seasonVal = mapping.seasons[0];
  const simklSeason = seasonVal === undefined ? 0 : Array.isArray(seasonVal) ? seasonVal[0] : seasonVal;

  const pairCount = Math.min(mapping.episodes.length, mapping.extEpisodes.length);
  for (let i = 0; i < pairCount; i++) {
    const [sStart, sEnd] = toBounds(mapping.episodes[i]!);
    const [eStart, eEnd] = toBounds(mapping.extEpisodes[i]!);
    if (sEnd - sStart === eEnd - eStart) {
      rows.push({
        anilistId,
        simklId,
        simklSeason,
        simklEpStart: sStart,
        simklEpEnd: sEnd,
        extEpStart: eStart,
        extEpEnd: eEnd,
      });
    }
  }
  return rows;
};

const matchExtAnilistInEntry = (
  entry: SimklCachedEntry,
  anilistId: number,
  anilistEpisode?: number,
): SimklExtAnilistRow[] => {
  const malList = entry.extIds?.mal;
  if (!malList || malList.length === 0) return [];

  // 1. Exact ID match in ext_ids.mal (covers pre-2016 anime where AniList ID == MAL ID, e.g. Queen's Blade, Ikkitousen)
  const exactMatches = malList.filter((m) => m.extId === String(anilistId));
  if (exactMatches.length > 0) {
    return exactMatches.flatMap((m) => buildExtAnilistRowsForMapping(anilistId, entry.simklId, m));
  }

  // 2. When /redirect?anilist={id} explicitly landed on this parent entry and it has a single ext_ids.mal sub-entry,
  // bind it if the requested episode fits (handles post-2016 specials where AniList ID != MAL ID).
  if (malList.length === 1) {
    const rows = buildExtAnilistRowsForMapping(anilistId, entry.simklId, malList[0]!);
    if (
      rows.length > 0 &&
      (anilistEpisode === undefined ||
        rows.some((r) => anilistEpisode >= r.extEpStart && anilistEpisode <= r.extEpEnd))
    ) {
      return rows;
    }
  }

  return [];
};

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
      extIds: extractExtIds(detail.ext_ids),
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
        // Index ext_ids.mal numeric entries immediately so pre-2016 special AniList IDs hit cache right away
        if (entry.extIds?.mal) {
          const extRows: SimklExtAnilistRow[] = [];
          for (const m of entry.extIds.mal) {
            const parsedExtId = parseIntOrUndefined(m.extId);
            if (parsedExtId !== undefined) {
              extRows.push(...buildExtAnilistRowsForMapping(parsedExtId, entry.simklId, m));
            }
          }
          if (extRows.length > 0) {
            cache.upsertExtAnilistRows(extRows);
          }
        }
      } else if (!existing) {
        return null;
      }
    }

    if (!entry) return null;

    const wantEpisodes =
      options?.fetchEpisodes === true
        ? entry.mediaType === 'anime'
        : options?.fetchEpisodes !== false &&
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

  private hasAnilistConflict(simklId: number, expectedAnilistId?: number): boolean {
    if (expectedAnilistId === undefined) return false;
    const cache = this.getCache();
    const candidate = cache.getEntry(simklId);
    if (!candidate || candidate.anilistId === undefined) return false;
    if (candidate.anilistId === expectedAnilistId) return false;
    if (cache.hasExtAnilistForSimkl(expectedAnilistId, simklId)) return false;
    return true;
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

    // 1. Direct AniList ID match in cache (1:1 regardless of anime_type, e.g. TV-typed S0 OVAs like Western Wolves)
    if (query.anilistId !== undefined) {
      const entry = cache.getEntryByAnilistId(query.anilistId);
      if (entry) {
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

      // 1b. Check ext_ids sub-entry map (e.g. S0 specials bundled under parent TV anime with exact season 0 offsets)
      const extHit = cache.findExtAnilistEpisode(
        query.anilistId,
        query.anilistEpisode ?? query.episodeNumber,
      );
      if (extHit) {
        return {
          simklId: extHit.simklId,
          simklSeason: extHit.simklSeason,
          simklEpisode: extHit.simklEpisode,
          slug: extHit.slug,
          title: extHit.title,
          animeType: extHit.animeType,
          source: 'cache-anilist',
        };
      }
    }

    // 2. TVDB (season, episode) match in episode map (with S0 AniList conflict guard)
    if (query.tvdbId && isNumericId(query.tvdbId)) {
      const hit = cache.findEpisodeByTvdb(
        query.tvdbId.trim(),
        query.seasonNumber,
        query.episodeNumber,
      );
      if (hit && !(query.isSpecial && this.hasAnilistConflict(hit.simklId, query.anilistId))) {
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
      if (hit && !(query.isSpecial && this.hasAnilistConflict(hit.simklId, query.anilistId))) {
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
            return {
              simklId: entry.simklId,
              simklSeason: 1,
              simklEpisode: query.anilistEpisode ?? query.episodeNumber,
              slug: entry.slug,
              title: entry.title,
              animeType: entry.animeType,
              source: 'redirect-anilist',
            };
          } else if (entry) {
            // Check ext_ids on the parent entry (e.g. bundled S0 specials with exact season/episode ranges)
            const targetEp = query.anilistEpisode ?? query.episodeNumber;
            const extRows = matchExtAnilistInEntry(entry, query.anilistId, targetEp);
            if (extRows.length > 0) {
              cache.upsertExtAnilistRows(extRows);
              cache.setLookup(lookupKey, entry.simklId);
              const extHit = cache.findExtAnilistEpisode(query.anilistId, targetEp);
              if (extHit) {
                return {
                  simklId: extHit.simklId,
                  simklSeason: extHit.simklSeason,
                  simklEpisode: extHit.simklEpisode,
                  slug: extHit.slug,
                  title: extHit.title,
                  animeType: extHit.animeType,
                  source: 'redirect-anilist',
                };
              }
            }
            logger.warn(
              `[Simkl Resolver] /redirect?anilist=${query.anilistId} returned Simkl ${redir.simklId} whose ids.anilist (${entry.anilistId ?? 'none'}) and ext_ids did not match. Falling back.`,
            );
            cache.setLookup(lookupKey, null);
          } else {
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
    title?: string;
  }): SimklMovieMatch | null {
    const cache = this.getCache();

    const pickMovieEntry = (entries: SimklCachedEntry[]): SimklCachedEntry | undefined => {
      const movies = entries.filter((e) => e.mediaType === 'movie' || e.animeType === 'movie');
      if (movies.length <= 1 || !query.title) return movies[0];
      return (
        movies.find((e) =>
          titlesMatchLoosely(query.title!, [e.title, e.enTitle, ...(e.altTitles ?? [])]),
        ) ?? movies[0]
      );
    };

    const resolveCachedPart = (entry: SimklCachedEntry): number | undefined => {
      if (entry.mediaType !== 'anime' || (entry.totalEpisodes ?? 1) <= 1) {
        return undefined;
      }
      if (query.title) {
        const episodes = cache.getEpisodesForEntry(entry.simklId);
        const byTitle = matchMovieEpisodeByTitle(query.title, episodes);
        if (byTitle !== undefined) return byTitle;
        const byPart = extractMoviePartNumber(query.title, entry.totalEpisodes!);
        if (byPart !== undefined) return byPart;
      }
      return undefined;
    };

    if (query.anilistId !== undefined) {
      const entry = cache.getEntryByAnilistId(query.anilistId);
      if (entry) {
        return {
          simklId: entry.simklId,
          mediaType: entry.mediaType === 'movie' ? 'movie' : 'anime',
          simklEpisode: resolveCachedPart(entry),
          totalEpisodes: entry.totalEpisodes,
          slug: entry.slug,
          title: entry.title,
          animeType: entry.animeType,
          source: 'cache-anilist',
        };
      }

      // Check simkl_ext_anilist_map (covers multi-part movies like Kizumonogatari / Kara no Kyoukai
      // and anime movies where GET /anime/{id} omits top-level ids.anilist)
      const extHit = cache.findExtAnilistEpisode(query.anilistId, 1);
      if (extHit) {
        const extEntry = cache.getEntry(extHit.simklId);
        return {
          simklId: extHit.simklId,
          mediaType: extEntry?.mediaType === 'movie' ? 'movie' : 'anime',
          simklEpisode: extHit.simklEpisode,
          totalEpisodes: extEntry?.totalEpisodes,
          slug: extHit.slug,
          title: extHit.title,
          animeType: extHit.animeType,
          source: 'cache-anilist',
        };
      }
    }

    if (query.tmdbId) {
      const movieEntry = pickMovieEntry(cache.getEntriesByTmdbId(query.tmdbId.trim()));
      if (movieEntry) {
        return {
          simklId: movieEntry.simklId,
          mediaType: movieEntry.mediaType === 'movie' ? 'movie' : 'anime',
          simklEpisode: resolveCachedPart(movieEntry),
          totalEpisodes: movieEntry.totalEpisodes,
          slug: movieEntry.slug,
          title: movieEntry.title,
          animeType: movieEntry.animeType,
          source: 'cache-tmdb',
        };
      }
    }

    if (query.tvdbId && isNumericId(query.tvdbId)) {
      const movieEntry = pickMovieEntry(cache.getEntriesByTvdbId(query.tvdbId.trim()));
      if (movieEntry) {
        return {
          simklId: movieEntry.simklId,
          mediaType: movieEntry.mediaType === 'movie' ? 'movie' : 'anime',
          simklEpisode: resolveCachedPart(movieEntry),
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
          simklEpisode: resolveCachedPart(entry),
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

  private async finalizeMovieMatch(
    entry: SimklCachedEntry,
    query: SimklMovieLookupQuery,
    source: SimklMovieMatch['source'],
    lookupKey: string,
  ): Promise<SimklMovieMatch> {
    const cache = this.getCache();
    cache.setLookup(lookupKey, entry.simklId);

    const isMultiPartAnimeMovie =
      entry.mediaType === 'anime' && (entry.totalEpisodes ?? 1) > 1;
    let simklEpisode: number | undefined;

    if (isMultiPartAnimeMovie) {
      // 1. Check ext_ids.mal exact ID match (covers pre-2016 multi-part movies like Kara no Kyoukai)
      if (query.anilistId !== undefined) {
        const extRows = matchExtAnilistInEntry(entry, query.anilistId, 1);
        if (extRows.length > 0) {
          cache.upsertExtAnilistRows(extRows);
        }
        const existingExt = cache.findExtAnilistEpisode(query.anilistId, 1);
        if (existingExt && existingExt.simklId === entry.simklId) {
          simklEpisode = existingExt.simklEpisode;
        }
      }

      // 2. Hydrate /anime/episodes/{id} for multi-part movie title matching (cached in SQLite)
      if (simklEpisode === undefined && query.title) {
        if (query.forceRefresh || !cache.hasEpisodesForEntry(entry.simklId)) {
          await this.hydrateEntry(entry.simklId, 'anime', {
            fallbackSlug: entry.slug,
            forceRefresh: false,
            fetchEpisodes: true,
          });
        }
        const episodes = cache.getEpisodesForEntry(entry.simklId);
        simklEpisode = matchMovieEpisodeByTitle(query.title, episodes);
      }

      // 3. Extract explicit Part / Chapter / Roman numeral from the movie title
      if (simklEpisode === undefined && query.title && entry.totalEpisodes) {
        simklEpisode = extractMoviePartNumber(query.title, entry.totalEpisodes);
      }
    }

    // Persist anilistId -> (simklId, simklEpisode) in simkl_ext_anilist_map whenever
    // top-level ids.anilist is missing or this is a multi-part movie so future cache reads are 1:1.
    if (
      query.anilistId !== undefined &&
      (entry.anilistId !== query.anilistId || simklEpisode !== undefined)
    ) {
      const targetEp = simklEpisode ?? 1;
      cache.upsertExtAnilistRows([
        {
          anilistId: query.anilistId,
          simklId: entry.simklId,
          simklSeason: 1,
          simklEpStart: targetEp,
          simklEpEnd: targetEp,
          extEpStart: 1,
          extEpEnd: 1,
        },
      ]);
    }

    return {
      simklId: entry.simklId,
      mediaType: entry.mediaType === 'movie' ? 'movie' : 'anime',
      ...(simklEpisode !== undefined ? { simklEpisode } : {}),
      totalEpisodes: entry.totalEpisodes,
      slug: entry.slug,
      title: entry.title,
      animeType: entry.animeType,
      source,
    };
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
        title: query.title,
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
          if (entry) {
            const directAnilistMatch = entry.anilistId === query.anilistId;
            const extMatch =
              !directAnilistMatch &&
              (cache.hasExtAnilistForSimkl(query.anilistId, entry.simklId) ||
                matchExtAnilistInEntry(entry, query.anilistId, 1).length > 0);
            const missingAnilistMatchesContext =
              entry.anilistId === undefined &&
              (!query.title ||
                titlesMatchLoosely(query.title, [
                  entry.title,
                  entry.enTitle,
                  ...(entry.altTitles ?? []),
                ]) ||
                Boolean(cleanTmdbId && entry.tmdbId === cleanTmdbId) ||
                Boolean(numericTvdbId && entry.tvdbId === numericTvdbId) ||
                Boolean(cleanImdbId && entry.imdbId === cleanImdbId));

            if (directAnilistMatch || extMatch || missingAnilistMatchesContext) {
              return await this.finalizeMovieMatch(entry, query, 'redirect-anilist', lookupKey);
            }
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
            return await this.finalizeMovieMatch(entry, query, 'redirect-tmdb', lookupKey);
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
            return await this.finalizeMovieMatch(entry, query, 'redirect-tvdb', lookupKey);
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
            return await this.finalizeMovieMatch(entry, query, 'redirect-imdb', lookupKey);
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
            return await this.finalizeMovieMatch(entry, query, 'redirect-title', lookupKey);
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
              episode: movieMatch.simklEpisode ?? 1,
              matchSource,
            };
          }
        }

        // 2. AniList match (direct 1:1 or ext_ids bundled special range)
        if (!match && anilistInfo?.anilistId) {
          const entry = getAnilistEntry(anilistInfo.anilistId);
          if (entry) {
            match = {
              simklId: entry.simklId,
              slug: entry.slug,
              title: entry.title,
              animeType: entry.animeType,
              season: 1,
              episode: anilistInfo.anilistEpisode,
              matchSource: 'anilist',
            };
          } else {
            const extHit = cache.findExtAnilistEpisode(
              anilistInfo.anilistId,
              anilistInfo.anilistEpisode,
            );
            if (extHit) {
              match = {
                simklId: extHit.simklId,
                slug: extHit.slug,
                title: extHit.title,
                animeType: extHit.animeType,
                season: extHit.simklSeason,
                episode: extHit.simklEpisode,
                matchSource: 'anilist',
              };
            }
          }
        }

        // 3. TVDB episode map match (covers regular seasons AND Bucket 1 S0 OVAs, with S0 AniList conflict guard)
        if (!match) {
          const candidate = tvdbMap.get(`${seasonNum}:${epNum}`) ?? null;
          if (
            candidate &&
            !(seasonNum === 0 && this.hasAnilistConflict(candidate.simklId, anilistInfo?.anilistId))
          ) {
            match = candidate;
          }
        }

        // 4. TMDB episode map match (covers TMDB-only shows AND Bucket 2 inline S0 specials, with S0 AniList conflict guard)
        if (!match) {
          const candidate = tmdbMap.get(`${seasonNum}:${epNum}`) ?? null;
          if (
            candidate &&
            !(seasonNum === 0 && this.hasAnilistConflict(candidate.simklId, anilistInfo?.anilistId))
          ) {
            match = candidate;
          }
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
        // Check if already covered by ext_ids from an entry we just hydrated in this show
        const extAlready = cache.findExtAnilistEpisode(anilistId, 1);
        if (extAlready && resolvedEntryIds.has(extAlready.simklId)) {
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
          } else if (entry) {
            const extRows = matchExtAnilistInEntry(entry, anilistId);
            if (extRows.length > 0) {
              cache.upsertExtAnilistRows(extRows);
              cache.setLookup(`anilist:${anilistId}`, entry.simklId);
              resolvedEntryIds.add(entry.simklId);
              if (!rootSimklId) rootSimklId = entry.simklId;
            } else {
              cache.setLookup(`anilist:${anilistId}`, null);
            }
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
