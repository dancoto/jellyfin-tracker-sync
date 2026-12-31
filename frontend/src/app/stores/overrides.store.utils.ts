import {
  CachedSimklEpisodeInfo,
  CatalogEpisode,
  CatalogShow,
  OfficialEpisodeInfo,
  OfficialMappingsMap,
  OverridesSummary,
  RawEpisodeOverride,
  RawTvdbOverrides,
  SimklMappingsMap,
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
 * Check whether a single episode is missing AniList mapping.
 */
export function isEpisodeMissingAniList(
  override?: RawEpisodeOverride,
  official?: OfficialEpisodeInfo | null
): boolean {
  if (isEpisodeSkipped(override)) return false;
  if (typeof override?.anilistId === 'number') return false;
  if (override?.anilistId === null) return true;
  return !official;
}

/**
 * Check whether an episode has a custom override that diverges from official mapping
 * (or carries a manual Simkl override / skipSimkl flag).
 */
export function isEpisodeOverridden(
  override?: RawEpisodeOverride,
  official?: OfficialEpisodeInfo | null
): boolean {
  if (typeof override?.simklId === 'number' || Boolean(override?.skipSimkl)) {
    return true;
  }
  if (isEpisodeSkipped(override)) return false;
  if (typeof override?.anilistId === 'number') {
    return !official || official.anilistId !== override.anilistId || official.anilistEpisode !== override.anilistEpisode;
  }
  return false;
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
 * Count skipped episodes in a given show.
 */
export function countSkippedInShow(
  overridesData: RawTvdbOverrides,
  tvdbId: string,
  show: CatalogShow
): number {
  let count = 0;
  for (const [seasonNum, season] of Object.entries(show.seasons || {})) {
    for (const [epNum] of Object.entries(season.episodes || {})) {
      if (isEpSkipped(overridesData, tvdbId, seasonNum, epNum)) count++;
    }
  }
  return count;
}

/**
 * Check whether a single episode is missing a Simkl mapping (neither cached, overridden, nor skipped).
 */
export function isEpisodeMissingSimkl(
  override?: RawEpisodeOverride,
  cachedSimkl?: CachedSimklEpisodeInfo | null
): boolean {
  if (override?.skipSimkl || override?.skip) return false;
  if (typeof override?.simklId === 'number') return false;
  return !cachedSimkl;
}

/**
 * Count on-disk episodes missing a Simkl mapping in a show.
 * Private anime libraries are excluded from Simkl and always return 0.
 */
export function countMissingSimklInShow(
  overridesData: RawTvdbOverrides,
  simklData: SimklMappingsMap,
  tvdbId: string,
  show: CatalogShow
): number {
  if (show.isPrivate) return 0;
  let count = 0;
  for (const [seasonNum, season] of Object.entries(show.seasons || {})) {
    for (const [epNum, ep] of Object.entries(season.episodes || {})) {
      if (!isEpisodeOnDisk(ep, show)) continue;
      const ovr = getOverrideEp(overridesData, tvdbId, seasonNum, epNum);
      const cached = simklData[tvdbId]?.[seasonNum]?.[epNum] ?? null;
      if (isEpisodeMissingSimkl(ovr, cached)) count++;
    }
  }
  return count;
}

/**
 * Compute the overall library overrides statistics summary.
 */
export function calculateStatsSummary(
  catalog: Record<string, CatalogShow>,
  overrides: RawTvdbOverrides,
  official: OfficialMappingsMap,
  includePrivate: boolean = false,
  simklData: SimklMappingsMap = {}
): OverridesSummary {
  let totalShows = 0;
  let totalEpisodes = 0;
  let unmappedEpisodes = 0;
  let showsWithOverrides = 0;
  let skippedEpisodes = 0;
  let mappedEpisodes = 0;
  let missingSimklShows = 0;
  let missingSimklEpisodes = 0;

  for (const [tvdbId, show] of Object.entries(catalog)) {
    if (!includePrivate && show.isPrivate) continue;
    totalShows++;
    let showHasOverride = false;
    let showMissingSimkl = 0;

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

        if (!show.isPrivate && onDisk) {
          const ovr = getOverrideEp(overrides, tvdbId, sKey, eKey);
          const cached = simklData[tvdbId]?.[sKey]?.[eKey] ?? null;
          if (isEpisodeMissingSimkl(ovr, cached)) {
            showMissingSimkl++;
          }
        }

        if (isEpOverridden(overrides, official, tvdbId, sKey, eKey)) {
          showHasOverride = true;
        }
      }
    }

    if (showHasOverride) showsWithOverrides++;
    if (showMissingSimkl > 0) {
      missingSimklShows++;
      missingSimklEpisodes += showMissingSimkl;
    }
  }

  return {
    totalShows,
    totalEpisodes,
    mappedEpisodes,
    showsWithOverrides,
    unmappedEpisodes,
    skippedEpisodes,
    missingSimklShows,
    missingSimklEpisodes,
  };
}

/**
 * Compute filter badge counts across the whole catalog.
 */
export function calculateFilterCounts(
  catalog: Record<string, CatalogShow>,
  overrides: RawTvdbOverrides,
  official: OfficialMappingsMap,
  includePrivate: boolean = false,
  simklData: SimklMappingsMap = {}
): {
  all: number;
  unmapped: number;
  overrides: number;
  skipped: number;
  complete: number;
  missingSimkl: number;
} {
  let all = 0;
  let unmapped = 0;
  let overridesCount = 0;
  let skipped = 0;
  let complete = 0;
  let missingSimkl = 0;

  for (const [id, show] of Object.entries(catalog)) {
    if (!includePrivate && show.isPrivate) continue;
    all++;
    let hasMissing = false;
    let hasOverridden = false;
    let hasSkipped = false;
    let hasMissingSimkl = false;

    for (const [seasonNum, season] of Object.entries(show.seasons || {})) {
      for (const [epNum, ep] of Object.entries(season.episodes || {})) {
        const onDisk = isEpisodeOnDisk(ep, show);
        if (!hasSkipped && isEpSkipped(overrides, id, seasonNum, epNum)) {
          hasSkipped = true;
        }
        if (!hasMissing && onDisk && isEpMissingAniList(overrides, official, id, seasonNum, epNum)) {
          hasMissing = true;
        }
        if (!hasOverridden && isEpOverridden(overrides, official, id, seasonNum, epNum)) {
          hasOverridden = true;
        }
        if (!hasMissingSimkl && !show.isPrivate && onDisk) {
          const ovr = getOverrideEp(overrides, id, seasonNum, epNum);
          const cached = simklData[id]?.[seasonNum]?.[epNum] ?? null;
          if (isEpisodeMissingSimkl(ovr, cached)) {
            hasMissingSimkl = true;
          }
        }
        if (hasMissing && hasOverridden && hasSkipped && (show.isPrivate || hasMissingSimkl)) break;
      }
      if (hasMissing && hasOverridden && hasSkipped && (show.isPrivate || hasMissingSimkl)) break;
    }

    if (hasMissing) unmapped++;
    else complete++;
    if (hasOverridden) overridesCount++;
    if (hasSkipped) skipped++;
    if (hasMissingSimkl) missingSimkl++;
  }

  return { all, unmapped, overrides: overridesCount, skipped, complete, missingSimkl };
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
  includePrivate: boolean = false,
  simklData: SimklMappingsMap = {}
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

  const missingSimklCountCache = new Map<string, number>();
  const getMissingSimklCount = (id: string, show: CatalogShow) => {
    let count = missingSimklCountCache.get(id);
    if (count === undefined) {
      count = countMissingSimklInShow(overrides, simklData, id, show);
      missingSimklCountCache.set(id, count);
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
    if (filter === 'overrides' || filter === 'overridden') {
      return getOverriddenCount(tvdbId, show) > 0;
    }
    if (filter === 'skipped' || filter === 'skipped-anilist') {
      return countSkippedInShow(overrides, tvdbId, show) > 0;
    }
    if (filter === 'mapped' || filter === 'complete') {
      return getMissingCount(tvdbId, show) === 0;
    }
    if (filter === 'missing-simkl') {
      return getMissingSimklCount(tvdbId, show) > 0;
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
  } else if (sort === 'missing-simkl-desc') {
    filtered.sort(([idA, showA], [idB, showB]) => {
      const countA = getMissingSimklCount(idA, showA);
      const countB = getMissingSimklCount(idB, showB);
      const diff = countB - countA;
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

const hasAnyEpisodeOverrideField = (ep: RawEpisodeOverride): boolean =>
  ep.anilistId !== undefined ||
  ep.anilistEpisode !== undefined ||
  Boolean(ep.skipAniList) ||
  ep.simklId !== undefined ||
  ep.simklEpisode !== undefined ||
  ep.simklSeason !== undefined ||
  Boolean(ep.skipSimkl) ||
  Boolean(ep.skip);

/**
 * Pure function to apply a field update to an episode override.
 */
export function applyEpisodeUpdate(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  tvdbId: string,
  seasonNum: string,
  epNum: string,
  field: 'anilistId' | 'anilistEpisode' | 'simklId' | 'simklEpisode',
  value: string,
  cachedSimkl?: CachedSimklEpisodeInfo | null,
  official?: OfficialEpisodeInfo | null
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
      if (!hasAnyEpisodeOverrideField(ep)) {
        delete overrides[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];
      }
    } else if (trimmed.toLowerCase() === 'null') {
      ep.anilistId = null;
      delete ep.anilistEpisode;
      delete ep.skipAniList;
    } else {
      const parsed = parseInt(trimmed, 10);
      ep.anilistId = Number.isInteger(parsed) ? parsed : null;
      delete ep.skipAniList;
      if (typeof ep.anilistId === 'number' && ep.anilistEpisode === undefined) {
        const defaultEp = official?.anilistEpisode ?? parseInt(epNum, 10);
        if (Number.isInteger(defaultEp)) {
          ep.anilistEpisode = defaultEp;
        }
      }
    }
  } else if (field === 'anilistEpisode') {
    const parsed = parseInt(value, 10);
    ep.anilistEpisode = Number.isInteger(parsed) ? parsed : null;
    // Auto-populate anilistId from official mapping when editing only the episode number
    // so sparse override pruning on save never drops the episode override.
    if (typeof ep.anilistEpisode === 'number' && ep.anilistId === undefined && official) {
      ep.anilistId = official.anilistId;
      delete ep.skipAniList;
    }
  } else if (field === 'simklId') {
    const trimmed = value.trim();
    if (trimmed === '') {
      delete ep.simklId;
      delete ep.simklEpisode;
      delete ep.simklSeason;
      if (!hasAnyEpisodeOverrideField(ep)) {
        delete overrides[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];
      }
    } else {
      const parsed = parseInt(trimmed, 10);
      if (Number.isInteger(parsed) && parsed > 0) {
        ep.simklId = parsed;
        delete ep.skipSimkl;
      }
    }
  } else if (field === 'simklEpisode') {
    const trimmed = value.trim();
    if (trimmed === '') {
      delete ep.simklEpisode;
      if (!hasAnyEpisodeOverrideField(ep)) {
        delete overrides[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];
      }
    } else {
      const parsed = parseInt(trimmed, 10);
      if (Number.isInteger(parsed) && parsed > 0) {
        ep.simklEpisode = parsed;
        // Auto-populate simklId (and simklSeason: 0 for inline specials) from cached Simkl match
        // so editing only the episode number is never dropped by sparse override pruning on save.
        if (ep.simklId === undefined && cachedSimkl) {
          ep.simklId = cachedSimkl.simklId;
          delete ep.skipSimkl;
          if (cachedSimkl.season === 0) {
            ep.simklSeason = 0;
          }
        }
      }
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
  epNum: string
): { overrides: RawTvdbOverrides; official: OfficialEpisodeInfo | null } {
  const off = getOfficialEp(officialData, tvdbId, seasonNum, epNum);
  if (!off) {
    return { overrides: overridesData, official: null };
  }

  const { overrides, ep } = ensureEpisodeInOverrides(
    overridesData,
    catalogData,
    tvdbId,
    seasonNum,
    epNum
  );
  ep.anilistId = off.anilistId;
  ep.anilistEpisode = off.anilistEpisode;
  delete ep.skipAniList;

  return { overrides, official: off };
}

/**
 * Pure function to toggle the skipAniList state on an episode override.
 */
export function toggleSkipEpisodeOverride(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): RawTvdbOverrides {
  const { overrides, ep } = ensureEpisodeInOverrides(
    overridesData,
    catalogData,
    tvdbId,
    seasonNum,
    epNum
  );
  ep.skipAniList = !ep.skipAniList;
  if (!ep.skipAniList) {
    delete ep.skipAniList;
    if (!hasAnyEpisodeOverrideField(ep)) {
      delete overrides[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];
    }
  }
  return overrides;
}

/**
 * Pure function to toggle the skipSimkl state on an episode override.
 */
export function toggleSkipSimklEpisodeOverride(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): RawTvdbOverrides {
  const { overrides, ep } = ensureEpisodeInOverrides(
    overridesData,
    catalogData,
    tvdbId,
    seasonNum,
    epNum
  );
  ep.skipSimkl = !ep.skipSimkl;
  if (ep.skipSimkl) {
    delete ep.simklId;
    delete ep.simklEpisode;
    delete ep.simklSeason;
  } else {
    delete ep.skipSimkl;
    if (!hasAnyEpisodeOverrideField(ep)) {
      delete overrides[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];
    }
  }
  return overrides;
}

/**
 * Pure function to toggle Simkl Season 0 (inline special: /season-0/episode-N/)
 * on an episode override. Works both for uncached manual entries (before or after
 * entering simklId) and for cached entries.
 */
export function toggleSimklSpecialOverride(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  tvdbId: string,
  seasonNum: string,
  epNum: string,
  cachedSimkl?: CachedSimklEpisodeInfo | null
): RawTvdbOverrides {
  const { overrides, ep } = ensureEpisodeInOverrides(
    overridesData,
    catalogData,
    tvdbId,
    seasonNum,
    epNum
  );

  const hasExplicitSeason = ep.simklSeason !== undefined && ep.simklSeason !== null;
  const currentlySpecial = !ep.skipSimkl && (
    hasExplicitSeason
      ? ep.simklSeason === 0
      : ep.simklId !== undefined
        ? false
        : cachedSimkl?.season === 0
  );

  if (!currentlySpecial) {
    ep.simklSeason = 0;
    delete ep.skipSimkl;
    if (ep.simklId === undefined && cachedSimkl) {
      ep.simklId = cachedSimkl.simklId;
      if (ep.simklEpisode === undefined) {
        ep.simklEpisode = cachedSimkl.episode;
      }
    }
  } else {
    delete ep.simklSeason;
    // If cached Simkl defaulted to season 0 and user explicitly switched it OFF,
    // persist the override with simklId so it overrides cached season 0 -> season 1.
    if (ep.simklId === undefined && cachedSimkl?.season === 0) {
      ep.simklId = cachedSimkl.simklId;
      if (ep.simklEpisode === undefined) {
        ep.simklEpisode = cachedSimkl.episode;
      }
    }
    if (!hasAnyEpisodeOverrideField(ep)) {
      delete overrides[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];
    }
  }

  return overrides;
}

/**
 * Pure function to remove an episode override and prune empty parent objects.
 */
export function clearEpisodeOverride(
  overridesData: RawTvdbOverrides,
  tvdbId: string,
  seasonNum: string,
  epNum: string
): RawTvdbOverrides {
  const overrides: RawTvdbOverrides = structuredClone(overridesData);
  const show = overrides[tvdbId];
  if (show?.seasons?.[seasonNum]?.episodes?.[epNum]) {
    delete show.seasons[seasonNum].episodes![epNum];
    if (Object.keys(show.seasons[seasonNum].episodes || {}).length === 0) {
      delete show.seasons[seasonNum];
    }
    if (Object.keys(show.seasons || {}).length === 0) {
      delete overrides[tvdbId];
    }
  }
  return overrides;
}

/**
 * Pure function to apply an AniList ID and/or sequential episode numbering across all episodes in a season.
 * - When anilistId is provided: applies anilistId to every episode (clearing skipAniList), and if
 *   startEpisode is provided, numbers episodes sequentially (startEpisode, startEpisode + 1, ...).
 * - When only startEpisode is provided (anilistId omitted): numbers non-skipped episodes sequentially
 *   while preserving existing override IDs or auto-filling from officialData so Save never prunes them.
 */
export function applyBatchSeasonOverride(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  tvdbId: string,
  seasonNum: string,
  anilistId?: number,
  startEpisode?: number,
  officialData?: OfficialMappingsMap
): RawTvdbOverrides {
  const season = catalogData[tvdbId]?.seasons?.[seasonNum];
  if (!season || !season.episodes) return overridesData;

  const hasValidStart =
    startEpisode !== undefined && Number.isInteger(startEpisode) && startEpisode > 0;
  if (anilistId === undefined && !hasValidStart) return overridesData;

  const overrides: RawTvdbOverrides = structuredClone(overridesData);
  const sortedEpNums = Object.keys(season.episodes).sort(
    (a, b) => parseInt(a, 10) - parseInt(b, 10)
  );
  let nextEp = hasValidStart ? startEpisode! : undefined;

  for (const epNum of sortedEpNums) {
    const existingEp = overrides[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];

    if (anilistId === undefined) {
      if (existingEp?.skipAniList || existingEp?.skip) continue;
      const existingId =
        typeof existingEp?.anilistId === 'number'
          ? existingEp.anilistId
          : officialData?.[tvdbId]?.[seasonNum]?.[epNum]?.anilistId;
      if (existingId === undefined) continue;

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
      ep.anilistId = existingId;
      ep.anilistEpisode = nextEp!;
      nextEp!++;
      overrides[tvdbId].seasons![seasonNum].episodes![epNum] = ep;
      continue;
    }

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
    ep.anilistId = anilistId;
    if (nextEp !== undefined) {
      ep.anilistEpisode = nextEp++;
    }
    delete ep.skipAniList;
    overrides[tvdbId].seasons![seasonNum].episodes![epNum] = ep;
  }
  return overrides;
}

/**
 * Pure function to apply a Simkl ID and/or sequential episode numbering across all episodes in a season
 * without altering AniList fields.
 * - When simklId is provided: applies simklId to every episode (clearing skipSimkl), and if
 *   startEpisode is provided, numbers episodes sequentially (startEpisode, startEpisode + 1, ...).
 * - When only startEpisode is provided (simklId omitted): numbers non-skipped episodes sequentially
 *   while preserving existing override IDs or auto-filling from simklData (preserving simklSeason: 0).
 */
export function applyBatchSimklSeasonOverride(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  tvdbId: string,
  seasonNum: string,
  simklId?: number,
  startEpisode?: number,
  simklData?: SimklMappingsMap
): RawTvdbOverrides {
  const season = catalogData[tvdbId]?.seasons?.[seasonNum];
  if (!season || !season.episodes) return overridesData;

  const hasValidStart =
    startEpisode !== undefined && Number.isInteger(startEpisode) && startEpisode > 0;
  if (simklId === undefined && !hasValidStart) return overridesData;

  const overrides: RawTvdbOverrides = structuredClone(overridesData);
  const sortedEpNums = Object.keys(season.episodes).sort(
    (a, b) => parseInt(a, 10) - parseInt(b, 10)
  );
  let nextEp = hasValidStart ? startEpisode! : undefined;

  for (const epNum of sortedEpNums) {
    const existingEp = overrides[tvdbId]?.seasons?.[seasonNum]?.episodes?.[epNum];

    if (simklId === undefined) {
      if (existingEp?.skipSimkl || existingEp?.skip) continue;
      const cached = simklData?.[tvdbId]?.[seasonNum]?.[epNum] ?? null;
      const existingId =
        typeof existingEp?.simklId === 'number'
          ? existingEp.simklId
          : cached?.simklId;
      if (existingId === undefined) continue;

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
      if (ep.simklId === undefined && cached?.season === 0) {
        ep.simklSeason = 0;
      }
      ep.simklId = existingId;
      ep.simklEpisode = nextEp!;
      nextEp!++;
      overrides[tvdbId].seasons![seasonNum].episodes![epNum] = ep;
      continue;
    }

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
    ep.simklId = simklId;
    if (nextEp !== undefined) {
      ep.simklEpisode = nextEp++;
    }
    delete ep.skipSimkl;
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
  seasonNum: string
): { overrides: RawTvdbOverrides; appliedCount: number } {
  const season = catalogData[tvdbId]?.seasons?.[seasonNum];
  if (!season || !season.episodes) return { overrides: overridesData, appliedCount: 0 };

  let appliedCount = 0;
  const overrides: RawTvdbOverrides = structuredClone(overridesData);

  for (const [epNum] of Object.entries(season.episodes)) {
    const off = getOfficialEp(officialData, tvdbId, seasonNum, epNum);
    if (off) {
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
      ep.anilistId = off.anilistId;
      ep.anilistEpisode = off.anilistEpisode;
      delete ep.skipAniList;
      overrides[tvdbId].seasons![seasonNum].episodes![epNum] = ep;
      appliedCount++;
    }
  }

  return { overrides, appliedCount };
}

/**
 * Pure function to mark all unmapped episodes in a season as skipped for AniList.
 */
export function skipUnmappedSeasonOverride(
  overridesData: RawTvdbOverrides,
  catalogData: Record<string, CatalogShow>,
  officialData: OfficialMappingsMap,
  tvdbId: string,
  seasonNum: string
): { overrides: RawTvdbOverrides; changedCount: number } {
  const season = catalogData[tvdbId]?.seasons?.[seasonNum];
  if (!season || !season.episodes) return { overrides: overridesData, changedCount: 0 };

  let changedCount = 0;
  const overrides: RawTvdbOverrides = structuredClone(overridesData);

  for (const [epNum] of Object.entries(season.episodes)) {
    if (
      !isEpSkipped(overrides, tvdbId, seasonNum, epNum) &&
      isEpMissingAniList(overrides, officialData, tvdbId, seasonNum, epNum)
    ) {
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
      ep.skipAniList = true;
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
  if (currentFilter === 'missing-simkl') return 'missing-simkl-desc';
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

/**
 * Build a direct Simkl web URL for an anime episode, inline special (season-0), or movie.
 *
 * Canonical Simkl formats:
 * - Regular episode & standalone OVA/Special entry (simklSeason !== 0):
 *     https://simkl.com/anime/{simklId}/{slug}/episode-{ep}/
 * - Inline special on a parent Simkl entry (simklSeason === 0):
 *     https://simkl.com/anime/{simklId}/{slug}/season-0/episode-{ep}/
 * - Anime movie (isMovie or animeType === 'movie'):
 *     https://simkl.com/anime/{simklId}/{slug}
 * - Without a cached slug (e.g. uncached manual override):
 *     https://simkl.com/anime/{simklId}
 */
export function buildSimklEpisodeUrl(params: {
  simklId: number;
  slug?: string;
  season?: number | null;
  episode?: number | null;
  isMovie?: boolean;
  animeType?: string;
}): string {
  const { simklId, slug, season, episode, isMovie, animeType } = params;
  if (!slug) {
    return `https://simkl.com/anime/${simklId}`;
  }

  const base = `https://simkl.com/anime/${simklId}/${slug}`;
  if (isMovie || animeType === 'movie') {
    return base;
  }

  if (typeof episode === 'number' && Number.isInteger(episode) && episode > 0) {
    return season === 0
      ? `${base}/season-0/episode-${episode}/`
      : `${base}/episode-${episode}/`;
  }

  return base;
}

