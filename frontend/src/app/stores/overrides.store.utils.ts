import {
  CatalogEpisode,
  CatalogShow,
  OfficialEpisodeInfo,
  OfficialMappingsMap,
  OverridesSummary,
  RawEpisodeOverride,
  RawTvdbOverrides,
} from '../models/types';

/**
 * Check whether a catalog episode exists on disk (physical media vs virtual placeholder).
 * Movies are always considered to exist on disk as they represent imported library media.
 */
export function isEpisodeOnDisk(ep?: CatalogEpisode, show?: CatalogShow): boolean {
  if (show?.isMovie) return true;
  if (!ep) return false;
  if (ep.exists !== undefined) return ep.exists;
  if (ep.locationType !== undefined) return ep.locationType !== 'Virtual';
  if (ep.path !== undefined) return Boolean(ep.path);
  return true;
}

/**
 * Look up the official episode mapping for a given series, season, and episode.
 */
export function getOfficialEp(
  officialData: OfficialMappingsMap,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): OfficialEpisodeInfo | null {
  return officialData[tvdbId]?.[seasonNum]?.[epNum] ?? null;
}

/**
 * Look up the override configuration for a given series, season, and episode.
 */
export function getOverrideEp(
  overridesData: RawTvdbOverrides,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): RawEpisodeOverride | undefined {
  return overridesData[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];
}

/**
 * Check whether a single episode override is flagged to skip AniList scrobbling.
 */
export function isEpisodeSkipped(override?: RawEpisodeOverride): boolean {
  return Boolean(override?.skipAniList);
}

/**
 * Check whether a single episode override is flagged to skip AniDB mapping.
 */
export function isEpisodeSkippedAniDB(override?: RawEpisodeOverride): boolean {
  return Boolean(override?.skipAnidb);
}

/**
 * Check whether a single episode is missing AniList mapping.
 */
export function isEpisodeMissingAniList(
  override?: RawEpisodeOverride,
  official?: OfficialEpisodeInfo | null
): boolean {
  if (isEpisodeSkipped(override)) return false;
  if (typeof override?.anilistId === 'number') return false;
  if (override?.anilistId === null) return true;
  return !official?.anilistId;
}

/**
 * Check whether a single episode is missing AniDB mapping.
 */
export function isEpisodeMissingAniDB(
  override?: RawEpisodeOverride,
  official?: OfficialEpisodeInfo | null
): boolean {
  if (isEpisodeSkippedAniDB(override)) return false;
  if (typeof override?.anidbId === 'number') return false;
  if (override?.anidbId === null) return true;
  return !official?.anidbId;
}

/**
 * Check whether an episode has a custom AniList override that diverges from official mapping.
 */
export function isEpisodeOverriddenAniList(
  override?: RawEpisodeOverride,
  official?: OfficialEpisodeInfo | null
): boolean {
  if (isEpisodeSkipped(override)) return false;
  if (typeof override?.anilistId === 'number') {
    return (
      !official?.anilistId ||
      official.anilistId !== override.anilistId ||
      official.anilistEpisode !== override.anilistEpisode
    );
  }
  return false;
}

/**
 * Check whether an episode has a custom AniDB override that diverges from official mapping.
 */
export function isEpisodeOverriddenAniDB(
  override?: RawEpisodeOverride,
  official?: OfficialEpisodeInfo | null
): boolean {
  if (isEpisodeSkippedAniDB(override)) return false;
  if (typeof override?.anidbId === 'number') {
    return (
      !official?.anidbId ||
      official.anidbId !== override.anidbId ||
      official.anidbEpisode !== override.anidbEpisode
    );
  }
  return false;
}

/**
 * Check whether an episode has a custom override (AniList or AniDB) that diverges from official mapping.
 */
export function isEpisodeOverridden(
  override?: RawEpisodeOverride,
  official?: OfficialEpisodeInfo | null
): boolean {
  return (
    isEpisodeOverriddenAniList(override, official) ||
    isEpisodeOverriddenAniDB(override, official)
  );
}

/**
 * Check whether an episode has been flagged to skip AniList scrobbling.
 */
export function isEpSkipped(
  overridesData: RawTvdbOverrides,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): boolean {
  return isEpisodeSkipped(getOverrideEp(overridesData, tvdbId, seasonNum, epNum));
}

/**
 * Check whether an episode has been flagged to skip AniDB mapping.
 */
export function isEpSkippedAniDB(
  overridesData: RawTvdbOverrides,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): boolean {
  return isEpisodeSkippedAniDB(getOverrideEp(overridesData, tvdbId, seasonNum, epNum));
}

/**
 * Check whether an episode is missing an AniList mapping.
 */
export function isEpMissingAniList(
  overridesData: RawTvdbOverrides,
  officialData: OfficialMappingsMap,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): boolean {
  return isEpisodeMissingAniList(
    getOverrideEp(overridesData, tvdbId, seasonNum, epNum),
    getOfficialEp(officialData, tvdbId, seasonNum, epNum)
  );
}

/**
 * Check whether an episode is missing an AniDB mapping.
 */
export function isEpMissingAniDB(
  overridesData: RawTvdbOverrides,
  officialData: OfficialMappingsMap,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): boolean {
  return isEpisodeMissingAniDB(
    getOverrideEp(overridesData, tvdbId, seasonNum, epNum),
    getOfficialEp(officialData, tvdbId, seasonNum, epNum)
  );
}

/**
 * Check whether an episode has a custom override that diverges from official mapping.
 */
export function isEpOverridden(
  overridesData: RawTvdbOverrides,
  officialData: OfficialMappingsMap,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): boolean {
  return isEpisodeOverridden(
    getOverrideEp(overridesData, tvdbId, seasonNum, epNum),
    getOfficialEp(officialData, tvdbId, seasonNum, epNum)
  );
}

/**
 * Count missing AniList mappings in a given show for episodes that exist on disk.
 */
export function countMissingInShow(
  overridesData: RawTvdbOverrides,
  officialData: OfficialMappingsMap,
  tvdbId: string,
  show: CatalogShow
): number {
  let count = 0;
  for (const [seasonNum, season] of Object.entries(show.seasons || {})) {
    for (const [epNum, ep] of Object.entries(season.episodes || {})) {
      if (isEpisodeOnDisk(ep, show) && isEpMissingAniList(overridesData, officialData, tvdbId, seasonNum, epNum)) {
        count++;
      }
    }
  }
  return count;
}

/**
 * Count missing AniDB mappings in a given show for episodes that exist on disk.
 */
export function countMissingAnidbInShow(
  overridesData: RawTvdbOverrides,
  officialData: OfficialMappingsMap,
  tvdbId: string,
  show: CatalogShow
): number {
  let count = 0;
  for (const [seasonNum, season] of Object.entries(show.seasons || {})) {
    for (const [epNum, ep] of Object.entries(season.episodes || {})) {
      if (isEpisodeOnDisk(ep, show) && isEpMissingAniDB(overridesData, officialData, tvdbId, seasonNum, epNum)) {
        count++;
      }
    }
  }
  return count;
}

/**
 * Count overridden episodes in a given show.
 */
export function countOverriddenInShow(
  overridesData: RawTvdbOverrides,
  officialData: OfficialMappingsMap,
  tvdbId: string,
  show: CatalogShow
): number {
  let count = 0;
  for (const [seasonNum, season] of Object.entries(show.seasons || {})) {
    for (const [epNum] of Object.entries(season.episodes || {})) {
      if (isEpOverridden(overridesData, officialData, tvdbId, seasonNum, epNum)) count++;
    }
  }
  return count;
}

/**
 * Count skipped episodes (AniList or AniDB) in a given show.
 */
export function countSkippedInShow(
  overridesData: RawTvdbOverrides,
  tvdbId: string,
  show: CatalogShow
): number {
  let count = 0;
  for (const [seasonNum, season] of Object.entries(show.seasons || {})) {
    for (const [epNum] of Object.entries(season.episodes || {})) {
      if (
        isEpSkipped(overridesData, tvdbId, seasonNum, epNum) ||
        isEpSkippedAniDB(overridesData, tvdbId, seasonNum, epNum)
      ) {
        count++;
      }
    }
  }
  return count;
}

/**
 * Check whether a catalog show/movie has a TMDB ID (either via show.tmdbId or a tmdb- fallback key).
 */
export function hasShowTmdbId(tvdbId: string, show: CatalogShow): boolean {
  if (show.tmdbId && show.tmdbId.trim().length > 0) return true;
  return tvdbId.trim().startsWith('tmdb-');
}

/**
 * Compute the overall library overrides statistics summary.
 */
export function calculateStatsSummary(
  catalog: Record<string, CatalogShow>,
  overrides: RawTvdbOverrides,
  official: OfficialMappingsMap,
  includePrivate: boolean = false
): OverridesSummary {
  let totalShows = 0;
  let totalEpisodes = 0;
  let unmappedEpisodes = 0;
  let unmappedAnidbEpisodes = 0;
  let showsWithOverrides = 0;
  let skippedEpisodes = 0;
  let skippedAnidbEpisodes = 0;
  let mappedEpisodes = 0;
  let mappedAnidbEpisodes = 0;
  let missingTmdbShows = 0;

  for (const [tvdbId, show] of Object.entries(catalog)) {
    if (!includePrivate && show.isPrivate) continue;
    totalShows++;
    if (!hasShowTmdbId(tvdbId, show)) {
      missingTmdbShows++;
    }
    let showHasOverride = false;

    for (const [sKey, season] of Object.entries(show.seasons || {})) {
      for (const [eKey, ep] of Object.entries(season.episodes || {})) {
        totalEpisodes++;
        const onDisk = isEpisodeOnDisk(ep, show);

        if (isEpSkipped(overrides, tvdbId, sKey, eKey)) {
          skippedEpisodes++;
        } else if (isEpMissingAniList(overrides, official, tvdbId, sKey, eKey)) {
          if (onDisk) {
            unmappedEpisodes++;
          }
        } else {
          mappedEpisodes++;
        }

        if (isEpSkippedAniDB(overrides, tvdbId, sKey, eKey)) {
          skippedAnidbEpisodes++;
        } else if (isEpMissingAniDB(overrides, official, tvdbId, sKey, eKey)) {
          if (onDisk) {
            unmappedAnidbEpisodes++;
          }
        } else {
          mappedAnidbEpisodes++;
        }

        if (isEpOverridden(overrides, official, tvdbId, sKey, eKey)) {
          showHasOverride = true;
        }
      }
    }

    if (showHasOverride) showsWithOverrides++;
  }

  return {
    totalShows,
    totalEpisodes,
    mappedEpisodes,
    mappedAnidbEpisodes,
    showsWithOverrides,
    unmappedEpisodes,
    unmappedAnidbEpisodes,
    skippedEpisodes,
    skippedAnidbEpisodes,
    missingTmdbShows,
  };
}

/**
 * Compute filter badge counts across the whole catalog.
 */
export function calculateFilterCounts(
  catalog: Record<string, CatalogShow>,
  overrides: RawTvdbOverrides,
  official: OfficialMappingsMap,
  includePrivate: boolean = false
): {
  all: number;
  unmapped: number;
  missingAnidb: number;
  overrides: number;
  skipped: number;
  complete: number;
  missingTmdb: number;
} {
  let all = 0;
  let unmapped = 0;
  let missingAnidb = 0;
  let overridesCount = 0;
  let skipped = 0;
  let complete = 0;
  let missingTmdb = 0;

  for (const [id, show] of Object.entries(catalog)) {
    if (!includePrivate && show.isPrivate) continue;
    all++;
    if (!hasShowTmdbId(id, show)) {
      missingTmdb++;
    }
    let hasMissing = false;
    let hasMissingAnidb = false;
    let hasOverridden = false;
    let hasSkipped = false;

    for (const [seasonNum, season] of Object.entries(show.seasons || {})) {
      for (const [epNum, ep] of Object.entries(season.episodes || {})) {
        const onDisk = isEpisodeOnDisk(ep, show);
        if (
          !hasSkipped &&
          (isEpSkipped(overrides, id, seasonNum, epNum) ||
            isEpSkippedAniDB(overrides, id, seasonNum, epNum))
        ) {
          hasSkipped = true;
        }
        if (!hasMissing && onDisk && isEpMissingAniList(overrides, official, id, seasonNum, epNum)) {
          hasMissing = true;
        }
        if (!hasMissingAnidb && onDisk && isEpMissingAniDB(overrides, official, id, seasonNum, epNum)) {
          hasMissingAnidb = true;
        }
        if (!hasOverridden && isEpOverridden(overrides, official, id, seasonNum, epNum)) {
          hasOverridden = true;
        }
        if (hasMissing && hasMissingAnidb && hasOverridden && hasSkipped) break;
      }
      if (hasMissing && hasMissingAnidb && hasOverridden && hasSkipped) break;
    }

    if (hasMissing) unmapped++;
    if (hasMissingAnidb) missingAnidb++;
    if (!hasMissing && !hasMissingAnidb) complete++;
    if (hasOverridden) overridesCount++;
    if (hasSkipped) skipped++;
  }

  return { all, unmapped, missingAnidb, overrides: overridesCount, skipped, complete, missingTmdb };
}

/**
 * Filter and sort catalog shows based on search query, filter mode, and sort order.
 */
export function filterAndSortShows(
  catalog: Record<string, CatalogShow>,
  overrides: RawTvdbOverrides,
  official: OfficialMappingsMap,
  searchQuery: string,
  filter: string,
  sort: string,
  includePrivate: boolean = false
): [string, CatalogShow][] {
  const entries = Object.entries(catalog);
  const q = searchQuery.trim().toLowerCase();

  const missingCountCache = new Map<string, number>();
  const getMissingCount = (id: string, show: CatalogShow) => {
    let count = missingCountCache.get(id);
    if (count === undefined) {
      count = countMissingInShow(overrides, official, id, show);
      missingCountCache.set(id, count);
    }
    return count;
  };

  const missingAnidbCountCache = new Map<string, number>();
  const getMissingAnidbCount = (id: string, show: CatalogShow) => {
    let count = missingAnidbCountCache.get(id);
    if (count === undefined) {
      count = countMissingAnidbInShow(overrides, official, id, show);
      missingAnidbCountCache.set(id, count);
    }
    return count;
  };

  const overriddenCountCache = new Map<string, number>();
  const getOverriddenCount = (id: string, show: CatalogShow) => {
    let count = overriddenCountCache.get(id);
    if (count === undefined) {
      count = countOverriddenInShow(overrides, official, id, show);
      overriddenCountCache.set(id, count);
    }
    return count;
  };

  const filtered = entries.filter(([tvdbId, show]) => {
    if (!includePrivate && show.isPrivate) return false;

    const titleMatch =
      !q ||
      (show.title || '').toLowerCase().includes(q) ||
      tvdbId.toLowerCase().includes(q) ||
      (show.tmdbId || '').toLowerCase().includes(q);
    if (!titleMatch) return false;

    if (filter === 'unmapped' || filter === 'missing-anilist') {
      return getMissingCount(tvdbId, show) > 0;
    }
    if (filter === 'missing-anidb') {
      return getMissingAnidbCount(tvdbId, show) > 0;
    }
    if (filter === 'overrides' || filter === 'overridden') {
      return getOverriddenCount(tvdbId, show) > 0;
    }
    if (filter === 'skipped' || filter === 'skipped-anilist') {
      return countSkippedInShow(overrides, tvdbId, show) > 0;
    }
    if (filter === 'mapped' || filter === 'complete') {
      return getMissingCount(tvdbId, show) === 0 && getMissingAnidbCount(tvdbId, show) === 0;
    }
    if (filter === 'missing-tmdb') {
      return !hasShowTmdbId(tvdbId, show);
    }
    return true;
  });

  if (sort === 'missing-desc' || sort === 'missing-asc') {
    filtered.sort(([idA, showA], [idB, showB]) => {
      const countA = getMissingCount(idA, showA);
      const countB = getMissingCount(idB, showB);
      const diff = sort === 'missing-desc' ? countB - countA : countA - countB;
      if (diff !== 0) return diff;
      return (showA.title || '').localeCompare(showB.title || '');
    });
  } else if (sort === 'missing-anidb-desc' || sort === 'missing-anidb-asc') {
    filtered.sort(([idA, showA], [idB, showB]) => {
      const countA = getMissingAnidbCount(idA, showA);
      const countB = getMissingAnidbCount(idB, showB);
      const diff = sort === 'missing-anidb-desc' ? countB - countA : countA - countB;
      if (diff !== 0) return diff;
      return (showA.title || '').localeCompare(showB.title || '');
    });
  } else if (sort === 'overridden-desc') {
    filtered.sort(([idA, showA], [idB, showB]) => {
      const countA = getOverriddenCount(idA, showA);
      const countB = getOverriddenCount(idB, showB);
      const diff = countB - countA;
      if (diff !== 0) return diff;
      return (showA.title || '').localeCompare(showB.title || '');
    });
  } else if (sort === 'title-asc') {
    filtered.sort(([, showA], [, showB]) => {
      return (showA.title || '').localeCompare(showB.title || '');
    });
  } else {
    filtered.sort(([idA], [idB]) => idA.localeCompare(idB));
  }

  return filtered;
}

/**
 * Paginate a list of shows.
 */
export function paginateShows(
  shows: [string, CatalogShow][],
  currentPage: number,
  pageSize: number
): [string, CatalogShow][] {
  if (pageSize >= 99999) return shows;
  const start = (currentPage - 1) * pageSize;
  return shows.slice(start, start + pageSize);
}

/**
 * Pure helper to ensure a nested series / season / episode exists in an overrides object.
 */
export function ensureEpisodeInOverrides(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): { overrides: RawTvdbOverrides; ep: RawEpisodeOverride } {
  const overrides: RawTvdbOverrides = structuredClone(overridesData);
  if (!overrides[tvdbId]) {
    const catShow = catalogData[tvdbId] || ({} as any);
    overrides[tvdbId] = {
      title: catShow.title,
      tmdbId: catShow.tmdbId,
      seasons: {},
    };
  }
  if (!overrides[tvdbId].seasons) {
    overrides[tvdbId].seasons = {};
  }
  if (!overrides[tvdbId].seasons![seasonNum]) {
    overrides[tvdbId].seasons![seasonNum] = { episodes: {} };
  }
  if (!overrides[tvdbId].seasons![seasonNum].episodes) {
    overrides[tvdbId].seasons![seasonNum].episodes = {};
  }
  if (!overrides[tvdbId].seasons![seasonNum].episodes![epNum]) {
    const catEp = catalogData[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];
    overrides[tvdbId].seasons![seasonNum].episodes![epNum] = {
      name: catEp?.name,
    };
  }
  return { overrides, ep: overrides[tvdbId].seasons![seasonNum].episodes![epNum] };
}

const hasAnyOverrideFields = (ep: RawEpisodeOverride): boolean =>
  ep.anilistId !== undefined ||
  ep.anilistEpisode !== undefined ||
  Boolean(ep.skipAniList) ||
  ep.anidbId !== undefined ||
  ep.anidbEpisode !== undefined ||
  Boolean(ep.skipAnidb) ||
  Boolean(ep.skip);

const pruneEmptyOverrideHierarchy = (
  overrides: RawTvdbOverrides,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): void => {
  const show = overrides[tvdbId];
  const ep = show?.seasons?.[seasonNum]?.episodes?.[epNum];
  if (ep && !hasAnyOverrideFields(ep)) {
    delete show.seasons![seasonNum].episodes![epNum];
  }
  if (show?.seasons?.[seasonNum] && Object.keys(show.seasons[seasonNum].episodes || {}).length === 0) {
    const sea = show.seasons[seasonNum];
    if (
      sea.anilistId === undefined &&
      sea.anilistEpisodeOffset === undefined &&
      sea.anidbId === undefined &&
      sea.anidbEpisodeOffset === undefined
    ) {
      delete show.seasons[seasonNum];
    }
  }
  if (show && Object.keys(show.seasons || {}).length === 0) {
    delete overrides[tvdbId];
  }
};

/**
 * Pure function to apply a field update to an episode override.
 */
export function applyEpisodeUpdate(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  tvdbId: string,
  seasonNum: string,
  epNum: string,
  field: 'anilistId' | 'anilistEpisode' | 'anidbId' | 'anidbEpisode',
  value: string
): RawTvdbOverrides {
  const { overrides, ep } = ensureEpisodeInOverrides(
    overridesData,
    catalogData,
    tvdbId,
    seasonNum,
    epNum
  );

  if (field === 'anilistId') {
    const trimmed = value.trim();
    if (trimmed === '') {
      delete ep.anilistId;
      delete ep.anilistEpisode;
      pruneEmptyOverrideHierarchy(overrides, tvdbId, seasonNum, epNum);
    } else if (trimmed.toLowerCase() === 'null') {
      ep.anilistId = null;
      delete ep.skipAniList;
    } else {
      const parsed = parseInt(trimmed, 10);
      ep.anilistId = Number.isInteger(parsed) ? parsed : null;
      delete ep.skipAniList;
    }
  } else if (field === 'anilistEpisode') {
    const trimmed = value.trim();
    if (trimmed === '') {
      delete ep.anilistEpisode;
      pruneEmptyOverrideHierarchy(overrides, tvdbId, seasonNum, epNum);
    } else {
      const parsed = parseInt(trimmed, 10);
      ep.anilistEpisode = Number.isInteger(parsed) ? parsed : null;
    }
  } else if (field === 'anidbId') {
    const trimmed = value.trim();
    if (trimmed === '') {
      delete ep.anidbId;
      delete ep.anidbEpisode;
      pruneEmptyOverrideHierarchy(overrides, tvdbId, seasonNum, epNum);
    } else if (trimmed.toLowerCase() === 'null') {
      ep.anidbId = null;
      delete ep.skipAnidb;
    } else {
      const parsed = parseInt(trimmed, 10);
      ep.anidbId = Number.isInteger(parsed) ? parsed : null;
      delete ep.skipAnidb;
    }
  } else if (field === 'anidbEpisode') {
    const trimmed = value.trim();
    if (trimmed === '') {
      delete ep.anidbEpisode;
      pruneEmptyOverrideHierarchy(overrides, tvdbId, seasonNum, epNum);
    } else {
      const parsed = parseInt(trimmed, 10);
      ep.anidbEpisode = Number.isInteger(parsed) ? parsed : null;
    }
  }

  return overrides;
}

/**
 * Pure function to apply the official mapping to an episode override.
 */
export function applyOfficialEpisode(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  officialData: OfficialMappingsMap,
  tvdbId: string,
  seasonNum: string,
  epNum: string,
  provider: 'anilist' | 'anidb' | 'all' = 'all'
): { overrides: RawTvdbOverrides; official: OfficialEpisodeInfo | null } {
  const off = getOfficialEp(officialData, tvdbId, seasonNum, epNum);
  if (!off) {
    return { overrides: overridesData, official: null };
  }

  const canApplyAniList = (provider === 'all' || provider === 'anilist') && off.anilistId !== undefined;
  const canApplyAnidb = (provider === 'all' || provider === 'anidb') && off.anidbId !== undefined;

  if (!canApplyAniList && !canApplyAnidb) {
    return { overrides: overridesData, official: null };
  }

  const { overrides, ep } = ensureEpisodeInOverrides(
    overridesData,
    catalogData,
    tvdbId,
    seasonNum,
    epNum
  );

  if (canApplyAniList) {
    ep.anilistId = off.anilistId;
    ep.anilistEpisode = off.anilistEpisode;
    delete ep.skipAniList;
  }

  if (canApplyAnidb) {
    ep.anidbId = off.anidbId;
    ep.anidbEpisode = off.anidbEpisode;
    delete ep.skipAnidb;
  }

  return { overrides, official: off };
}

/**
 * Pure function to toggle the skipAniList or skipAnidb state on an episode override.
 */
export function toggleSkipEpisodeOverride(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  tvdbId: string,
  seasonNum: string,
  epNum: string,
  provider: 'anilist' | 'anidb' = 'anilist'
): RawTvdbOverrides {
  const { overrides, ep } = ensureEpisodeInOverrides(
    overridesData,
    catalogData,
    tvdbId,
    seasonNum,
    epNum
  );
  if (provider === 'anidb') {
    ep.skipAnidb = !ep.skipAnidb;
    if (!ep.skipAnidb) {
      delete ep.skipAnidb;
      pruneEmptyOverrideHierarchy(overrides, tvdbId, seasonNum, epNum);
    }
  } else {
    ep.skipAniList = !ep.skipAniList;
    if (!ep.skipAniList) {
      delete ep.skipAniList;
      pruneEmptyOverrideHierarchy(overrides, tvdbId, seasonNum, epNum);
    }
  }
  return overrides;
}

/**
 * Pure function to remove an episode override (for a single provider or all) and prune empty parent objects.
 */
export function clearEpisodeOverride(
  overridesData: RawTvdbOverrides,
  tvdbId: string,
  seasonNum: string,
  epNum: string,
  provider: 'anilist' | 'anidb' | 'all' = 'all'
): RawTvdbOverrides {
  const overrides: RawTvdbOverrides = structuredClone(overridesData);
  const ep = overrides[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];
  if (ep) {
    if (provider === 'all') {
      delete overrides[tvdbId].seasons![seasonNum].episodes![epNum];
    } else if (provider === 'anilist') {
      delete ep.anilistId;
      delete ep.anilistEpisode;
      delete ep.skipAniList;
    } else if (provider === 'anidb') {
      delete ep.anidbId;
      delete ep.anidbEpisode;
      delete ep.skipAnidb;
    }
    pruneEmptyOverrideHierarchy(overrides, tvdbId, seasonNum, epNum);
  }
  return overrides;
}

/**
 * Pure function to apply a single AniList or AniDB ID across all episodes in a season.
 */
export function applyBatchSeasonOverride(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  tvdbId: string,
  seasonNum: string,
  mediaId: number,
  provider: 'anilist' | 'anidb' = 'anilist'
): RawTvdbOverrides {
  const season = catalogData[tvdbId]?.seasons?.[seasonNum];
  if (!season || !season.episodes) return overridesData;

  const overrides: RawTvdbOverrides = structuredClone(overridesData);
  for (const [epNum] of Object.entries(season.episodes)) {
    if (!overrides[tvdbId]) {
      overrides[tvdbId] = { title: catalogData[tvdbId]?.title || '', seasons: {} };
    }
    if (!overrides[tvdbId].seasons) overrides[tvdbId].seasons = {};
    if (!overrides[tvdbId].seasons![seasonNum]) {
      overrides[tvdbId].seasons![seasonNum] = { episodes: {} };
    }
    if (!overrides[tvdbId].seasons![seasonNum].episodes) {
      overrides[tvdbId].seasons![seasonNum].episodes = {};
    }

    const ep = overrides[tvdbId].seasons![seasonNum].episodes![epNum] || {};
    if (provider === 'anidb') {
      ep.anidbId = mediaId;
      delete ep.skipAnidb;
    } else {
      ep.anilistId = mediaId;
      delete ep.skipAniList;
    }
    overrides[tvdbId].seasons![seasonNum].episodes![epNum] = ep;
  }
  return overrides;
}

/**
 * Pure function to apply official mappings across an entire season.
 */
export function applyOfficialSeasonOverride(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  officialData: OfficialMappingsMap,
  tvdbId: string,
  seasonNum: string,
  provider: 'anilist' | 'anidb' | 'all' = 'all'
): { overrides: RawTvdbOverrides; appliedCount: number } {
  const season = catalogData[tvdbId]?.seasons?.[seasonNum];
  if (!season || !season.episodes) return { overrides: overridesData, appliedCount: 0 };

  let appliedCount = 0;
  const overrides: RawTvdbOverrides = structuredClone(overridesData);

  for (const [epNum] of Object.entries(season.episodes)) {
    const off = getOfficialEp(officialData, tvdbId, seasonNum, epNum);
    if (!off) continue;

    const canAniList = (provider === 'all' || provider === 'anilist') && off.anilistId !== undefined;
    const canAnidb = (provider === 'all' || provider === 'anidb') && off.anidbId !== undefined;
    if (!canAniList && !canAnidb) continue;

    if (!overrides[tvdbId]) {
      overrides[tvdbId] = { title: catalogData[tvdbId]?.title || '', seasons: {} };
    }
    if (!overrides[tvdbId].seasons) overrides[tvdbId].seasons = {};
    if (!overrides[tvdbId].seasons![seasonNum]) {
      overrides[tvdbId].seasons![seasonNum] = { episodes: {} };
    }
    if (!overrides[tvdbId].seasons![seasonNum].episodes) {
      overrides[tvdbId].seasons![seasonNum].episodes = {};
    }

    const ep = overrides[tvdbId].seasons![seasonNum].episodes![epNum] || {};
    if (canAniList) {
      ep.anilistId = off.anilistId;
      ep.anilistEpisode = off.anilistEpisode;
      delete ep.skipAniList;
    }
    if (canAnidb) {
      ep.anidbId = off.anidbId;
      ep.anidbEpisode = off.anidbEpisode;
      delete ep.skipAnidb;
    }
    overrides[tvdbId].seasons![seasonNum].episodes![epNum] = ep;
    appliedCount++;
  }

  return { overrides, appliedCount };
}

/**
 * Pure function to mark all unmapped episodes in a season as skipped for AniList and/or AniDB.
 */
export function skipUnmappedSeasonOverride(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  officialData: OfficialMappingsMap,
  tvdbId: string,
  seasonNum: string,
  provider: 'anilist' | 'anidb' | 'all' = 'anilist'
): { overrides: RawTvdbOverrides; changedCount: number } {
  const season = catalogData[tvdbId]?.seasons?.[seasonNum];
  if (!season || !season.episodes) return { overrides: overridesData, changedCount: 0 };

  let changedCount = 0;
  const overrides: RawTvdbOverrides = structuredClone(overridesData);

  for (const [epNum] of Object.entries(season.episodes)) {
    const needSkipAniList =
      (provider === 'anilist' || provider === 'all') &&
      !isEpSkipped(overrides, tvdbId, seasonNum, epNum) &&
      isEpMissingAniList(overrides, officialData, tvdbId, seasonNum, epNum);
    const needSkipAnidb =
      (provider === 'anidb' || provider === 'all') &&
      !isEpSkippedAniDB(overrides, tvdbId, seasonNum, epNum) &&
      isEpMissingAniDB(overrides, officialData, tvdbId, seasonNum, epNum);

    if (needSkipAniList || needSkipAnidb) {
      if (!overrides[tvdbId]) {
        overrides[tvdbId] = { title: catalogData[tvdbId]?.title || '', seasons: {} };
      }
      if (!overrides[tvdbId].seasons) overrides[tvdbId].seasons = {};
      if (!overrides[tvdbId].seasons![seasonNum]) {
        overrides[tvdbId].seasons![seasonNum] = { episodes: {} };
      }
      if (!overrides[tvdbId].seasons![seasonNum].episodes) {
        overrides[tvdbId].seasons![seasonNum].episodes = {};
      }

      const ep = overrides[tvdbId].seasons![seasonNum].episodes![epNum] || {};
      if (needSkipAniList) ep.skipAniList = true;
      if (needSkipAnidb) ep.skipAnidb = true;
      overrides[tvdbId].seasons![seasonNum].episodes![epNum] = ep;
      changedCount++;
    }
  }

  return { overrides, changedCount };
}

/**
 * Pure function to remove a series from catalog, overrides, and official mapping datasets.
 */
export function removeSeriesFromCatalog(
  catalogData: Record<string, CatalogShow>,
  overridesData: RawTvdbOverrides,
  officialData: OfficialMappingsMap,
  tvdbId: string
): {
  catalog: Record<string, CatalogShow>;
  overrides: RawTvdbOverrides;
  official: OfficialMappingsMap;
} {
  const catalog = { ...catalogData };
  delete catalog[tvdbId];
  const overrides = { ...overridesData };
  delete overrides[tvdbId];
  const official = { ...officialData };
  delete official[tvdbId];

  return { catalog, overrides, official };
}

/**
 * Pure function to toggle a card ID in the list of open cards.
 */
export function toggleCardId(openCards: string[], tvdbId: string): string[] {
  return openCards.includes(tvdbId)
    ? openCards.filter((id) => id !== tvdbId)
    : [...openCards, tvdbId];
}

/**
 * Pure function to resolve sort option based on active filter.
 */
export function resolveFilterSort(currentFilter: string, currentSort: string): string {
  if (currentFilter === 'unmapped') return 'missing-desc';
  if (currentFilter === 'missing-anidb') return 'missing-anidb-desc';
  if (currentFilter === 'overrides') return 'overridden-desc';
  return currentSort;
}

/**
 * Pure function to revert a show's overrides back to its saved baseline.
 */
export function revertShowOverride(
  currentOverrides: RawTvdbOverrides,
  savedOverrides: RawTvdbOverrides,
  tvdbId: string
): RawTvdbOverrides {
  const updated = { ...currentOverrides };
  const savedShow = savedOverrides[tvdbId];
  if (savedShow) {
    updated[tvdbId] = structuredClone(savedShow);
  } else {
    delete updated[tvdbId];
  }
  return updated;
}

