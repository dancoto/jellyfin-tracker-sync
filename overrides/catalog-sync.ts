import {
  getMediaServerClient,
  isAnimeLibrary,
  isExcludedLibrary,
  isPrivateAnimeLibrary,
  type MediaServerItem,
} from '../media-server';
import { getMediaServerConfig } from '../shared/config';
import { logger } from '../shared/logger';
import { autoMapSequentialOverrides } from './auto-map';
import {
  deleteSingleShowFromDb,
  getSingleShowFromDb,
  saveCatalog,
  saveSingleShowToDb,
} from './catalog-store';
import type {
  AnimeCatalog,
  CatalogData,
  CatalogShow,
  CatalogSyncOptions,
  CatalogSyncSummary,
  SeriesSyncOptions,
  SeriesSyncSummary,
} from './catalog-types';
import { pruneOrphanedOverrides } from './prune';

/**
 * Scans configured media server (Jellyfin or Emby) anime libraries and updates the anime catalog cache.
 * Optionally prunes orphaned overrides and auto-maps sequential episodes in numbered seasons.
 */
export const syncMediaServerCatalog = async (
  options?: CatalogSyncOptions,
): Promise<CatalogSyncSummary> => {
  const serverConfig = getMediaServerConfig();
  if (!serverConfig?.url || !serverConfig?.token) {
    throw new Error('Media server is not configured in config.toml (missing url or token).');
  }

  const mediaClient = getMediaServerClient(serverConfig.type);

  // 1. Fetch virtual folders and identify anime libraries
  const vFolders = await mediaClient.getVirtualFolders();
  logger.info(
    `[Catalog] Connected to ${mediaClient.label} (${serverConfig.url}). Discovered ${vFolders.length} library folder(s): ${vFolders.map((f) => `"${f.name}"`).join(', ') || 'none'}`,
  );

  let targetFolders = vFolders.filter((f) => isAnimeLibrary(f.name));
  if (options?.libraryNames && options.libraryNames.length > 0) {
    const selected = options.libraryNames.map((n) => n.toLowerCase());
    targetFolders = vFolders.filter(
      (f) => selected.includes(f.name.toLowerCase()) && !isExcludedLibrary(f.name),
    );
  }

  if (targetFolders.length === 0) {
    throw new Error(`No anime libraries found matching criteria in ${mediaClient.label}.`);
  }

  const shows: AnimeCatalog = {};
  let totalSeriesScanned = 0;
  let totalEpisodesScanned = 0;
  let totalMoviesScanned = 0;

  for (const folder of targetFolders) {
    logger.info(`[Catalog] Scanning ${mediaClient.label} anime library "${folder.name}"...`);

    // 2. Scan Series
    const seriesItems = await mediaClient.getItems({
      parentId: folder.itemId,
      includeItemTypes: ['Series'],
      recursive: true,
      fields: ['ProviderIds', 'Name'],
    });
    totalSeriesScanned += seriesItems.length;

    const isPrivate = isPrivateAnimeLibrary(folder.name);
    const seriesMap = new Map<string, { name: string; tvdbId?: string; tmdbId?: string }>();
    for (const s of seriesItems) {
      const p = s.ProviderIds || {};
      const tvdb = p.Tvdb || p.TVDB || p.tvdb;
      const tmdb = p.Tmdb || p.TMDB || p.tmdb;
      const effectiveKey = tvdb
        ? String(tvdb).trim()
        : tmdb
          ? `tmdb-${String(tmdb).trim()}`
          : `jf-${String(s.Id).trim()}`;

      seriesMap.set(s.Id, { name: s.Name ?? 'Unknown Series', tvdbId: effectiveKey, tmdbId: tmdb });

      if (!shows[effectiveKey]) {
        shows[effectiveKey] = {
          tvdbId: effectiveKey,
          title: s.Name ?? 'Unknown Series',
          tmdbId: tmdb,
          jellyfinSeriesId: s.Id,
          isPrivate,
          libraryName: folder.name,
          seasons: {},
        };
      } else {
        if (isPrivate) shows[effectiveKey].isPrivate = true;
        if (!shows[effectiveKey].libraryName) shows[effectiveKey].libraryName = folder.name;
      }
    }

    // 3. Scan Episodes in batches
    let epIndex = 0;
    const epLimit = 500;
    while (true) {
      const episodes = await mediaClient.getItems({
        parentId: folder.itemId,
        includeItemTypes: ['Episode'],
        recursive: true,
        startIndex: epIndex,
        limit: epLimit,
        fields: [
          'ProviderIds',
          'SeriesId',
          'SeriesName',
          'IndexNumber',
          'ParentIndexNumber',
          'Name',
          'LocationType',
          'Path',
          'SeasonName',
        ],
      });
      if (episodes.length === 0) break;

      totalEpisodesScanned += episodes.length;

      for (const ep of episodes) {
        const seasonNum = ep.ParentIndexNumber ?? 0;
        const episodeNum = ep.IndexNumber ?? 1;

        // Exclude specials (Season 0) that do not exist on disk (virtual / missing)
        const isVirtual = ep.LocationType === 'Virtual' || (!ep.Path && !ep.Container);
        if (seasonNum === 0 && isVirtual) {
          continue;
        }

        const sInfo = ep.SeriesId ? seriesMap.get(ep.SeriesId) : undefined;
        const epP = ep.ProviderIds || {};
        const epTvdb = epP.Tvdb || epP.TVDB || epP.tvdb;
        const tvdbId =
          sInfo?.tvdbId ||
          (epTvdb
            ? String(epTvdb).trim()
            : ep.SeriesId
              ? `jf-${String(ep.SeriesId).trim()}`
              : undefined);
        if (!tvdbId) continue;

        let show = shows[tvdbId];
        if (!show) {
          show = {
            tvdbId,
            title: sInfo?.name ?? ep.SeriesName ?? 'Unknown Series',
            tmdbId: sInfo?.tmdbId,
            jellyfinSeriesId: ep.SeriesId,
            isPrivate,
            libraryName: folder.name,
            seasons: {},
          };
          shows[tvdbId] = show;
        } else {
          if (isPrivate) show.isPrivate = true;
          if (!show.libraryName) show.libraryName = folder.name;
        }

        const sKey = String(seasonNum);
        const eKey = String(episodeNum);

        let season = show.seasons[sKey];
        if (!season) {
          season = {
            seasonNumber: seasonNum,
            name: ep.SeasonName || undefined,
            episodes: {},
          };
          show.seasons[sKey] = season;
        } else if (!season.name && ep.SeasonName) {
          season.name = ep.SeasonName;
        }

        if (!season.episodes[eKey]) {
          season.episodes[eKey] = {
            episodeNumber: episodeNum,
            name: ep.Name,
            jellyfinEpisodeId: ep.Id,
            tvdbEpisodeId: epTvdb,
            locationType: ep.LocationType,
            path: ep.Path,
            exists: !isVirtual,
          };
        }
      }

      epIndex += episodes.length;
      if (episodes.length < epLimit) break;
    }

    // 4. Scan Movies
    const movies = await mediaClient.getItems({
      parentId: folder.itemId,
      includeItemTypes: ['Movie'],
      recursive: true,
      fields: ['ProviderIds', 'Name'],
    });
    totalMoviesScanned += movies.length;

    for (const movie of movies) {
      const p = movie.ProviderIds || {};
      const tvdbId = p.Tvdb || p.TVDB || p.tvdb;
      const tmdbId = p.Tmdb || p.TMDB || p.tmdb;
      const effectiveKey = tvdbId
        ? String(tvdbId).trim()
        : tmdbId
          ? `tmdb-${String(tmdbId).trim()}`
          : `jf-${String(movie.Id).trim()}`;

      let show = shows[effectiveKey];
      if (!show) {
        show = {
          tvdbId: effectiveKey,
          title: movie.Name ?? 'Movie',
          tmdbId: tmdbId,
          jellyfinSeriesId: movie.Id,
          isMovie: true,
          isPrivate,
          libraryName: folder.name,
          seasons: {},
        };
        shows[effectiveKey] = show;
      } else {
        show.isMovie = true;
        if (isPrivate) show.isPrivate = true;
        if (!show.libraryName) show.libraryName = folder.name;
      }

      let season0 = show.seasons['0'];
      if (!season0) {
        season0 = {
          seasonNumber: 0,
          episodes: {},
        };
        show.seasons['0'] = season0;
      }

      if (!season0.episodes['1']) {
        season0.episodes['1'] = {
          episodeNumber: 1,
          name: movie.Name ?? 'Movie',
          jellyfinEpisodeId: movie.Id,
        };
      }
    }
  }

  // Prune any shows that ended up with 0 episodes
  for (const [tvdbId, show] of Object.entries(shows)) {
    if (Object.keys(show.seasons).length === 0) {
      delete shows[tvdbId];
    }
  }

  // Count catalog episodes
  let catalogEpisodesCount = 0;
  for (const show of Object.values(shows)) {
    for (const season of Object.values(show.seasons)) {
      catalogEpisodesCount += Object.keys(season.episodes).length;
    }
  }

  const lastUpdated = new Date().toISOString();
  const catalogData: CatalogData = {
    lastUpdated,
    shows,
  };

  saveCatalog(catalogData, options?.customCatalogPath);

  let prunedOverridesCount = 0;
  let prunedShowsCount = 0;

  if (options?.pruneDeletedOverrides) {
    const pruneRes = pruneOrphanedOverrides({
      catalog: catalogData,
      customCatalogPath: options?.customCatalogPath,
      customOverridesPath: options?.customOverridesPath,
    });
    prunedOverridesCount = pruneRes.prunedEpisodesCount;
    prunedShowsCount = pruneRes.prunedShowsCount;
  }

  let autoMappedOverridesCount = 0;
  if (options?.autoMapSequentialOverrides !== false) {
    const autoMapRes = autoMapSequentialOverrides({
      catalog: catalogData,
      customCatalogPath: options?.customCatalogPath,
      customOverridesPath: options?.customOverridesPath,
    });
    autoMappedOverridesCount = autoMapRes.mappedEpisodesCount;
  }

  const summary: CatalogSyncSummary = {
    librariesScanned: targetFolders.map((f) => f.name),
    totalSeriesScanned,
    totalEpisodesScanned,
    totalMoviesScanned,
    catalogShowsCount: Object.keys(shows).length,
    catalogEpisodesCount,
    lastUpdated,
    prunedOverridesCount,
    prunedShowsCount,
    autoMappedOverridesCount,
  };

  logger.info(
    `[Catalog] Successfully synced ${mediaClient.label} catalog: ${summary.catalogShowsCount} shows, ${summary.catalogEpisodesCount} episodes` +
      (prunedOverridesCount > 0 ? ` (pruned ${prunedOverridesCount} deleted overrides)` : '') +
      (autoMappedOverridesCount > 0
        ? ` (auto-mapped ${autoMappedOverridesCount} sequential overrides)`
        : ''),
  );

  return summary;
};

/** Backwards-compatible alias */
export const syncJellyfinCatalog = syncMediaServerCatalog;

let catalogSyncMutex: Promise<any> = Promise.resolve();

/**
 * Scans a single anime series or movie from the configured media server and updates it in the catalog.
 * Optionally prunes orphaned overrides for deleted episodes and auto-maps newly added
 * sequential episodes in numbered seasons.
 * Serialized via catalogSyncMutex to prevent concurrent file overwrite race conditions.
 */
export const syncMediaServerSeries = (
  tvdbId: string,
  options?: SeriesSyncOptions,
): Promise<SeriesSyncSummary> => {
  const execute = async (): Promise<SeriesSyncSummary> => {
    const serverConfig = getMediaServerConfig();
    if (!serverConfig?.url || !serverConfig?.token) {
      throw new Error('Media server configuration (url, token) is required for syncing series.');
    }

    const mediaClient = getMediaServerClient(serverConfig.type);
    const existingShow = tvdbId ? getSingleShowFromDb(tvdbId, options?.customCatalogPath) : null;

    let item: MediaServerItem | null = null;

    // 1. If we have server series ID (from options or catalog or jf- key), fetch directly by ID
    const targetSeriesId =
      options?.jellyfinSeriesId ||
      existingShow?.jellyfinSeriesId ||
      (tvdbId?.startsWith('jf-') ? tvdbId.replace('jf-', '') : undefined);
    if (targetSeriesId) {
      try {
        item = await mediaClient.getItemById(targetSeriesId, [
          'ProviderIds',
          'Name',
          'Path',
          'LocationType',
          'Type',
        ]);
      } catch (err) {
        logger.warn(`[Catalog] Failed fetching item directly by ID ${targetSeriesId}:`, err);
      }
    }

    // 2. If not found by ID, locate item by TVDB ID in target anime libraries
    if (!item && tvdbId) {
      const vFolders = await mediaClient.getVirtualFolders();
      const targetFolders = vFolders.filter((f) => isAnimeLibrary(f.name));

      for (const folder of targetFolders) {
        for (const itemType of ['Series', 'Movie']) {
          const items = await mediaClient.getItems({
            parentId: folder.itemId,
            includeItemTypes: [itemType],
            recursive: true,
            fields: ['ProviderIds', 'Name', 'Path', 'LocationType', 'Type'],
          });
          const found = items.find((it) => {
            const p = it.ProviderIds || {};
            const t = p.Tvdb || p.TVDB || p.tvdb;
            if (t && String(t) === String(tvdbId)) return true;
            if (tvdbId.startsWith('tmdb-')) {
              const tm = p.Tmdb || p.TMDB || p.tmdb;
              return Boolean(tm && String(tm) === tvdbId.slice('tmdb-'.length));
            }
            if (tvdbId.startsWith('jf-')) {
              return Boolean(it.Id && String(it.Id) === tvdbId.slice('jf-'.length));
            }
            return false;
          });
          if (found) {
            if (!found.Type) found.Type = itemType;
            item = found;
            break;
          }
        }
        if (item) break;
      }
    }

    // 3. If item is not found on the media server at all
    if (!item) {
      logger.info(
        `[Catalog] Series TVDB ${tvdbId || targetSeriesId} was not found in ${mediaClient.label}.`,
      );

      if (tvdbId) {
        deleteSingleShowFromDb(tvdbId, options?.customCatalogPath);
      }

      let prunedOverridesCount = 0;
      if (options?.pruneDeletedOverrides !== false) {
        const pruneRes = pruneOrphanedOverrides({
          customCatalogPath: options?.customCatalogPath,
          customOverridesPath: options?.customOverridesPath,
        });
        prunedOverridesCount = pruneRes.prunedEpisodesCount;
      }

      return {
        tvdbId: tvdbId || '',
        title: existingShow?.title || `Show ${tvdbId || targetSeriesId || ''}`,
        deleted: true,
        totalEpisodes: 0,
        prunedOverridesCount,
      };
    }

    // 4. Construct updated CatalogShow based on item type
    const p = item.ProviderIds || {};
    const rawTvdb = p.Tvdb || p.TVDB || p.tvdb;
    const rawTmdb = p.Tmdb || p.TMDB || p.tmdb;
    const effectiveTvdbId = String(
      tvdbId || rawTvdb || (rawTmdb ? `tmdb-${rawTmdb}` : item.Id ? `jf-${item.Id}` : ''),
    );
    if (!effectiveTvdbId) {
      logger.warn(
        `[Catalog] Item "${item.Name}" (ID: ${item.Id}) has no TVDB or fallback ID in ${mediaClient.label}. Skipping catalog sync.`,
      );
      return {
        tvdbId: '',
        title: item.Name ?? 'Unknown Show',
        deleted: false,
        totalEpisodes: 0,
        prunedOverridesCount: 0,
      };
    }

    const libraryName = options?.libraryName ?? existingShow?.libraryName;
    const isPrivate =
      existingShow?.isPrivate ?? (libraryName ? isPrivateAnimeLibrary(libraryName) : false);

    const isMovie = item.Type?.toLowerCase() === 'movie';
    const show: CatalogShow = {
      tvdbId: effectiveTvdbId,
      title: item.Name ?? 'Unknown Show',
      tmdbId: rawTmdb,
      jellyfinSeriesId: item.Id,
      isMovie,
      isPrivate,
      libraryName,
      seasons: {},
    };

    if (isMovie) {
      show.seasons['0'] = {
        seasonNumber: 0,
        episodes: {
          '1': {
            episodeNumber: 1,
            name: item.Name ?? 'Movie',
            jellyfinEpisodeId: item.Id,
          },
        },
      };
    } else {
      // Scan episodes for series
      const episodes = await mediaClient.getItems({
        parentId: item.Id,
        includeItemTypes: ['Episode'],
        recursive: true,
        fields: [
          'ProviderIds',
          'SeriesId',
          'SeriesName',
          'IndexNumber',
          'ParentIndexNumber',
          'Name',
          'LocationType',
          'Path',
          'SeasonName',
        ],
      });

      for (const ep of episodes) {
        if (ep.SeriesId && item.Id && ep.SeriesId !== item.Id) {
          continue;
        }

        const seasonNum = ep.ParentIndexNumber ?? 0;
        const episodeNum = ep.IndexNumber ?? 1;

        // Exclude specials (Season 0) that do not exist on disk (virtual / missing)
        const isVirtual = ep.LocationType === 'Virtual' || (!ep.Path && !ep.Container);
        if (seasonNum === 0 && isVirtual) {
          continue;
        }

        const sKey = String(seasonNum);
        const eKey = String(episodeNum);

        if (!show.seasons[sKey]) {
          show.seasons[sKey] = {
            seasonNumber: seasonNum,
            name: ep.SeasonName || undefined,
            episodes: {},
          };
        } else if (!show.seasons[sKey].name && ep.SeasonName) {
          show.seasons[sKey].name = ep.SeasonName;
        }

        const epP = ep.ProviderIds || {};

        show.seasons[sKey].episodes[eKey] = {
          episodeNumber: episodeNum,
          name: ep.Name,
          jellyfinEpisodeId: ep.Id,
          tvdbEpisodeId: epP.Tvdb || epP.TVDB || epP.tvdb,
          locationType: ep.LocationType,
          path: ep.Path,
          exists: !isVirtual,
        };
      }
    }

    // Count total episodes
    let totalEpisodes = 0;
    for (const s of Object.values(show.seasons)) {
      totalEpisodes += Object.keys(s.episodes).length;
    }

    if (totalEpisodes === 0) {
      deleteSingleShowFromDb(effectiveTvdbId, options?.customCatalogPath);
    } else {
      saveSingleShowToDb(show, options?.customCatalogPath);
    }

    // 5. Prune overrides if files were removed/renumbered
    let prunedOverridesCount = 0;
    if (options?.pruneDeletedOverrides !== false) {
      const pruneRes = pruneOrphanedOverrides({
        customCatalogPath: options?.customCatalogPath,
        customOverridesPath: options?.customOverridesPath,
      });
      prunedOverridesCount = pruneRes.prunedEpisodesCount;
    }

    // 6. Auto-map newly added sequential episodes in numbered seasons
    let autoMappedOverridesCount = 0;
    if (totalEpisodes > 0 && options?.autoMapSequentialOverrides !== false) {
      const autoMapRes = autoMapSequentialOverrides({
        catalog: {
          lastUpdated: new Date().toISOString(),
          shows: { [effectiveTvdbId]: show },
        },
        targetTvdbId: effectiveTvdbId,
        customCatalogPath: options?.customCatalogPath,
        customOverridesPath: options?.customOverridesPath,
      });
      autoMappedOverridesCount = autoMapRes.mappedEpisodesCount;
    }

    logger.info(
      `[Catalog] Successfully synced series "${show.title}" (TVDB ${effectiveTvdbId}) from ${mediaClient.label}: ${totalEpisodes} episodes` +
        (prunedOverridesCount > 0 ? ` (pruned ${prunedOverridesCount} deleted overrides)` : '') +
        (autoMappedOverridesCount > 0
          ? ` (auto-mapped ${autoMappedOverridesCount} sequential overrides)`
          : ''),
    );

    return {
      tvdbId: effectiveTvdbId,
      title: show.title,
      show,
      deleted: false,
      totalEpisodes,
      prunedOverridesCount,
      autoMappedOverridesCount,
    };
  };

  const next = catalogSyncMutex.then(execute, execute);
  catalogSyncMutex = next;
  return next;
};

/** Backwards-compatible alias */
export const syncJellyfinSeries = syncMediaServerSeries;
