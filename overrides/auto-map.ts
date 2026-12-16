import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { type AnimeResolver, defaultAnimeResolver } from '../anime/resolver';
import {
  TvdbOverridesIndex,
  type RawEpisodeOverride,
  type RawTvdbOverrides,
} from '../anime/tvdb-overrides';
import { logger } from '../shared/logger';
import { loadCatalog } from './catalog-store';
import type { CatalogData, CatalogEpisode, CatalogShow } from './catalog-types';

export interface AutoMappedOverrideDetail {
  tvdbId: string;
  title: string;
  season: number;
  episode: number;
  anilistId?: number;
  anilistEpisode?: number;
  anidbId?: number;
  anidbEpisode?: number;
  inheritedFromEpisode: number;
}

export interface AutoMapSequentialSummary {
  mappedEpisodesCount: number;
  affectedShowsCount: number;
  affectedShowTitles: string[];
  details: AutoMappedOverrideDetail[];
}

export interface AutoMapSequentialOptions {
  customCatalogPath?: string;
  customOverridesPath?: string;
  catalog?: CatalogData;
  resolver?: AnimeResolver;
  targetTvdbId?: string;
}

const isCatalogEpisodeOnDisk = (ep?: CatalogEpisode): boolean => {
  if (!ep) return false;
  if (ep.exists !== undefined) return ep.exists;
  if (ep.locationType !== undefined) return ep.locationType !== 'Virtual';
  if (ep.path !== undefined) return Boolean(ep.path);
  return true;
};

const parsePositiveNumericId = (value: string | number | null | undefined): number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  const trimmed = String(value).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = parseInt(trimmed, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

const getCoveringEpisodeOverride = (
  episodes: Record<string, RawEpisodeOverride>,
  episodeNumber: number,
): RawEpisodeOverride | undefined => {
  if (episodes[String(episodeNumber)] !== undefined) {
    return episodes[String(episodeNumber)];
  }

  for (const [key, conf] of Object.entries(episodes)) {
    if (!key.includes('-')) continue;
    const [startStr, endStr] = key.split('-').map((s) => s.trim());
    if (!startStr || !endStr) continue;
    const start = parseInt(startStr, 10);
    const end = parseInt(endStr, 10);
    if (
      Number.isInteger(start) &&
      Number.isInteger(end) &&
      episodeNumber >= start &&
      episodeNumber <= end
    ) {
      return conf;
    }
  }

  return undefined;
};

const canUseOfficialResolver = (resolver?: AnimeResolver): resolver is AnimeResolver => {
  if (!resolver || typeof resolver.resolveOfficialEpisode !== 'function') {
    return false;
  }
  if (typeof resolver.isInitialized === 'function') {
    return resolver.isInitialized();
  }
  return true;
};

/**
 * Automatically assigns a season's AniList ID to newly synced sequential episodes
 * in numbered seasons (season >= 1, excluding specials and movies).
 *
 * Rules & Guardrails:
 * - Only operates on numbered seasons (seasonNumber >= 1) for non-movie shows.
 * - Only maps episodes that exist on disk (ignores Virtual future placeholders).
 * - Requires the immediately preceding episode (epNum - 1) to exist on disk in the
 *   same season and have a valid numeric AniList ID override (not skipped / null).
 * - Processes episodes in ascending order so multi-episode batch drops chain cleanly.
 * - Never overwrites existing overrides (including explicit null or skipAniList).
 * - Preserves sparse overrides: skips writing when upstream official mappings already
 *   provide the identical mapping or transition to a distinct AniList entry (e.g. Cour 2).
 * - Increments anilistEpisode sequentially from the preceding episode's anilistEpisode,
 *   preserving both 1:1 and offset/split-cour numbering.
 */
export const autoMapSequentialOverrides = (
  options: AutoMapSequentialOptions = {},
): AutoMapSequentialSummary => {
  const overridesPath = options.customOverridesPath || TvdbOverridesIndex.getFilePath();
  const summary: AutoMapSequentialSummary = {
    mappedEpisodesCount: 0,
    affectedShowsCount: 0,
    affectedShowTitles: [],
    details: [],
  };

  if (!existsSync(overridesPath)) {
    return summary;
  }

  let currentOverrides: RawTvdbOverrides = {};
  try {
    const raw = readFileSync(overridesPath, 'utf-8');
    currentOverrides = JSON.parse(raw) as RawTvdbOverrides;
  } catch (err) {
    logger.error(`[AutoMap] Failed reading overrides at ${overridesPath}:`, err);
    return summary;
  }

  const catalog = options.catalog || loadCatalog(options.customCatalogPath);
  if (!catalog || !catalog.shows || Object.keys(catalog.shows).length === 0) {
    return summary;
  }

  const resolver = options.resolver || defaultAnimeResolver;
  const checkOfficial = canUseOfficialResolver(resolver);

  const targetShow = options.targetTvdbId ? catalog.shows[options.targetTvdbId] : undefined;
  const showEntries: [string, CatalogShow][] = options.targetTvdbId
    ? targetShow
      ? [[options.targetTvdbId, targetShow]]
      : []
    : Object.entries(catalog.shows);

  const affectedShows = new Set<string>();
  const affectedTitles = new Set<string>();

  for (const [tvdbId, catShow] of showEntries) {
    if (catShow.isMovie) {
      continue;
    }

    const showOverride = currentOverrides[tvdbId];
    if (!showOverride || !showOverride.seasons) {
      continue;
    }

    const title = showOverride.title || catShow.title || `Show ${tvdbId}`;
    const effectiveTmdbId = showOverride.tmdbId || catShow.tmdbId;

    for (const [sKey, catSeason] of Object.entries(catShow.seasons || {})) {
      const seasonNum = Number.isInteger(catSeason.seasonNumber)
        ? catSeason.seasonNumber
        : parseInt(sKey, 10);

      // Only numbered seasons (exclude Season 0 / specials)
      if (!Number.isInteger(seasonNum) || seasonNum <= 0) {
        continue;
      }

      const seasonOverride = showOverride.seasons[sKey] ?? showOverride.seasons[seasonNum];
      if (!seasonOverride) {
        continue;
      }

      const seasonHandlesAniList = seasonOverride.anilistId !== undefined;
      const seasonHandlesAnidb = seasonOverride.anidbId !== undefined;

      // Season-level shorthand already applies automatically for both providers
      if (seasonHandlesAniList && seasonHandlesAnidb) {
        continue;
      }

      if (!seasonOverride.episodes) {
        continue;
      }

      const sortedEpisodes = Object.entries(catSeason.episodes || {})
        .map(([eKey, catEp]) => ({
          epNum: Number.isInteger(catEp.episodeNumber) ? catEp.episodeNumber : parseInt(eKey, 10),
          catEp,
        }))
        .filter(({ epNum }) => Number.isInteger(epNum) && epNum > 1)
        .sort((a, b) => a.epNum - b.epNum);

      for (const { epNum, catEp } of sortedEpisodes) {
        if (!isCatalogEpisodeOnDisk(catEp)) {
          continue;
        }

        const existingCoverage = getCoveringEpisodeOverride(seasonOverride.episodes, epNum);
        if (existingCoverage?.skip) {
          continue;
        }

        const prevEpNum = epNum - 1;
        const prevEpKey = String(prevEpNum);

        // Preceding episode must exist on disk in the catalog
        const prevCatEp = catSeason.episodes?.[prevEpKey];
        if (!isCatalogEpisodeOnDisk(prevCatEp)) {
          continue;
        }

        const prevEpOverride = seasonOverride.episodes[prevEpKey];
        if (!prevEpOverride || prevEpOverride.skip) {
          continue;
        }

        // Check AniList eligibility
        const anilistCovered =
          seasonHandlesAniList ||
          existingCoverage?.skipAniList === true ||
          existingCoverage?.anilistId !== undefined;

        const prevAnilistId =
          !anilistCovered && !prevEpOverride.skipAniList
            ? parsePositiveNumericId(prevEpOverride.anilistId)
            : null;
        const targetAnilistEpisode =
          prevAnilistId !== null
            ? (typeof prevEpOverride.anilistEpisode === 'number' &&
              Number.isInteger(prevEpOverride.anilistEpisode)
                ? prevEpOverride.anilistEpisode
                : prevEpNum) + 1
            : null;

        // Check AniDB eligibility
        const anidbCovered =
          seasonHandlesAnidb ||
          existingCoverage?.skipAnidb === true ||
          existingCoverage?.anidbId !== undefined;

        const prevAnidbId =
          !anidbCovered && !prevEpOverride.skipAnidb
            ? parsePositiveNumericId(prevEpOverride.anidbId)
            : null;
        const targetAnidbEpisode =
          prevAnidbId !== null
            ? (typeof prevEpOverride.anidbEpisode === 'number' &&
              Number.isInteger(prevEpOverride.anidbEpisode)
                ? prevEpOverride.anidbEpisode
                : prevEpNum) + 1
            : null;

        if (prevAnilistId === null && prevAnidbId === null) {
          continue;
        }

        let shouldWriteAniList = prevAnilistId !== null && targetAnilistEpisode !== null;
        let shouldWriteAnidb = prevAnidbId !== null && targetAnidbEpisode !== null;

        if (checkOfficial && (shouldWriteAniList || shouldWriteAnidb)) {
          const currOfficial = resolver.resolveOfficialEpisode(
            { tvdbId, tmdbId: effectiveTmdbId },
            seasonNum,
            epNum,
          );
          let prevOfficial: ReturnType<AnimeResolver['resolveOfficialEpisode']> | undefined;
          const getPrevOfficial = () => {
            if (prevOfficial === undefined) {
              prevOfficial = resolver.resolveOfficialEpisode(
                { tvdbId, tmdbId: effectiveTmdbId },
                seasonNum,
                prevEpNum,
              );
            }
            return prevOfficial;
          };

          if (shouldWriteAniList && currOfficial?.anilist) {
            if (
              currOfficial.anilist.mediaId === prevAnilistId &&
              currOfficial.anilist.episodeNumber === targetAnilistEpisode
            ) {
              shouldWriteAniList = false;
            } else if (getPrevOfficial()?.anilist?.mediaId !== currOfficial.anilist.mediaId) {
              shouldWriteAniList = false;
            }
          }

          if (shouldWriteAnidb && currOfficial?.anidb) {
            if (
              currOfficial.anidb.animeId === prevAnidbId &&
              currOfficial.anidb.episodeNumber === targetAnidbEpisode
            ) {
              shouldWriteAnidb = false;
            } else if (getPrevOfficial()?.anidb?.animeId !== currOfficial.anidb.animeId) {
              shouldWriteAnidb = false;
            }
          }
        }

        if (!shouldWriteAniList && !shouldWriteAnidb) {
          continue;
        }

        const existingDirect = seasonOverride.episodes[String(epNum)];
        const updatedEp: RawEpisodeOverride = existingDirect
          ? { ...existingDirect }
          : catEp.name
            ? { name: catEp.name }
            : {};

        const detail: AutoMappedOverrideDetail = {
          tvdbId,
          title,
          season: seasonNum,
          episode: epNum,
          inheritedFromEpisode: prevEpNum,
        };

        if (shouldWriteAniList && prevAnilistId !== null && targetAnilistEpisode !== null) {
          updatedEp.anilistId = prevAnilistId;
          updatedEp.anilistEpisode = targetAnilistEpisode;
          detail.anilistId = prevAnilistId;
          detail.anilistEpisode = targetAnilistEpisode;
        }

        if (shouldWriteAnidb && prevAnidbId !== null && targetAnidbEpisode !== null) {
          updatedEp.anidbId = prevAnidbId;
          updatedEp.anidbEpisode = targetAnidbEpisode;
          detail.anidbId = prevAnidbId;
          detail.anidbEpisode = targetAnidbEpisode;
        }

        seasonOverride.episodes[String(epNum)] = updatedEp;

        summary.mappedEpisodesCount++;
        affectedShows.add(tvdbId);
        affectedTitles.add(title);
        summary.details.push(detail);
      }
    }
  }

  summary.affectedShowsCount = affectedShows.size;
  summary.affectedShowTitles = Array.from(affectedTitles);

  if (summary.mappedEpisodesCount > 0) {
    try {
      writeFileSync(overridesPath, JSON.stringify(currentOverrides, null, 2), 'utf-8');
      logger.info(
        `[AutoMap] Auto-mapped ${summary.mappedEpisodesCount} sequential episode(s) across ${summary.affectedShowsCount} show(s).`,
      );
    } catch (err) {
      logger.error(`[AutoMap] Failed to save auto-mapped overrides to ${overridesPath}:`, err);
      return {
        mappedEpisodesCount: 0,
        affectedShowsCount: 0,
        affectedShowTitles: [],
        details: [],
      };
    }

    try {
      if (typeof resolver.setTvdbOverrides === 'function') {
        resolver.setTvdbOverrides(TvdbOverridesIndex.parse(currentOverrides));
      }
    } catch (err) {
      logger.warn('[AutoMap] Could not update in-memory resolver immediately:', err);
    }
  }

  return summary;
};
