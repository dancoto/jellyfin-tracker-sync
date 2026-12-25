import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { defaultAnimeResolver } from '../anime';
import {
  TvdbOverridesIndex,
  type RawEpisodeOverride,
  type RawSeasonOverride,
  type RawTvdbOverrides,
} from '../anime/tvdb-overrides';
import {
  getMediaServerClient,
  isAnimeLibrary,
  isExcludedLibrary,
  type MediaServerItem,
} from '../media-server';
import { getMediaServerConfig } from '../shared/config';
import { logger } from '../shared/logger';

export interface ImportSummary {
  librariesScanned: string[];
  totalSeriesScanned: number;
  totalEpisodesScanned: number;
  totalMoviesScanned: number;
  showsAdded: number;
  episodesAdded: number;
  preservedManualEpisodes: number;
  backupPath?: string;
}

export interface ImportOptions {
  libraryNames?: string[];
  customOverridesPath?: string;
}

export const importJellyfinAnimeMappings = async (
  options?: ImportOptions,
): Promise<ImportSummary> => {
  const serverConfig = getMediaServerConfig();
  if (!serverConfig?.url || !serverConfig?.token) {
    throw new Error('Media server is not configured in config.toml (missing url or token).');
  }

  const mediaClient = getMediaServerClient(serverConfig.type);
  const filePath = TvdbOverridesIndex.getFilePath(options?.customOverridesPath);
  let currentOverrides: RawTvdbOverrides = {};
  let backupPath: string | undefined;

  // 1. Read existing mapping-overrides.json if it exists
  if (existsSync(filePath)) {
    try {
      const content = readFileSync(filePath, 'utf-8');
      currentOverrides = JSON.parse(content) as RawTvdbOverrides;
    } catch (err) {
      logger.error(`[Importer] Failed reading existing overrides at ${filePath}:`, err);
      currentOverrides = {};
    }
  }

  // 2. Fetch virtual folders and identify anime libraries
  const vFolders = await mediaClient.getVirtualFolders();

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

  const summary: ImportSummary = {
    librariesScanned: targetFolders.map((f) => f.name),
    totalSeriesScanned: 0,
    totalEpisodesScanned: 0,
    totalMoviesScanned: 0,
    showsAdded: 0,
    episodesAdded: 0,
    preservedManualEpisodes: 0,
    backupPath,
  };

  // Ensure default anime resolver is initialized
  await defaultAnimeResolver.initialize();

  // 3. Process each anime library
  for (const folder of targetFolders) {
    logger.info(`[Importer] Scanning ${mediaClient.label} anime library "${folder.name}"...`);

    const seriesList = await mediaClient.getItems({
      parentId: folder.itemId,
      recursive: true,
      includeItemTypes: ['Series'],
      fields: ['ProviderIds', 'Name'],
    });

    const episodesList = await mediaClient.getItems({
      parentId: folder.itemId,
      recursive: true,
      includeItemTypes: ['Episode'],
      fields: [
        'ProviderIds',
        'Name',
        'IndexNumber',
        'ParentIndexNumber',
        'SeriesName',
        'SeriesId',
        'LocationType',
        'Path',
      ],
    });

    const moviesList = await mediaClient.getItems({
      parentId: folder.itemId,
      recursive: true,
      includeItemTypes: ['Movie'],
      fields: ['ProviderIds', 'Name'],
    });

    summary.totalSeriesScanned += seriesList.length;
    summary.totalEpisodesScanned += episodesList.length;
    summary.totalMoviesScanned += moviesList.length;

    // Group episodes by SeriesId
    const episodesBySeries = new Map<string, MediaServerItem[]>();
    for (const ep of episodesList) {
      const sId = ep.SeriesId || '';
      if (!episodesBySeries.has(sId)) {
        episodesBySeries.set(sId, []);
      }
      episodesBySeries.get(sId)!.push(ep);
    }

    // 4. Merge Series & Episodes into overrides
    for (const series of seriesList) {
      const eps = episodesBySeries.get(series.Id) ?? [];

      const sProv = series.ProviderIds ?? {};
      let tvdbId = sProv.Tvdb || sProv.TVDB || sProv.tvdb;
      if (!tvdbId) {
        for (const ep of eps) {
          const epProv = ep.ProviderIds ?? {};
          const epTvdb = epProv.Tvdb || epProv.TVDB || epProv.tvdb;
          if (epTvdb) {
            tvdbId = epTvdb;
            break;
          }
        }
      }

      const tmdbId = sProv.Tmdb || sProv.TMDB || sProv.tmdb;
      const showKey = tvdbId
        ? String(tvdbId).trim()
        : tmdbId
          ? `tmdb-${String(tmdbId).trim()}`
          : `jf-${String(series.Id).trim()}`;

      let show = currentOverrides[showKey];
      if (!show) {
        show = {
          title: series.Name,
          tmdbId,
          seasons: {},
        };
        currentOverrides[showKey] = show;
        summary.showsAdded++;
      } else {
        if (!show.title && series.Name) show.title = series.Name;
        if (!show.tmdbId && tmdbId) {
          show.tmdbId = tmdbId;
        }
        if (!show.seasons) show.seasons = {};
      }

      const seasons = show.seasons as Record<string, RawSeasonOverride>;

      for (const ep of eps) {
        const seasonNum = ep.ParentIndexNumber ?? 1;
        const epNum = ep.IndexNumber ?? 1;

        const isVirtualSpecial =
          seasonNum === 0 && (ep.LocationType === 'Virtual' || (!ep.Path && !ep.Container));
        if (isVirtualSpecial) {
          continue;
        }

        const seasonKey = String(seasonNum);
        const epKey = String(epNum);

        let season = seasons[seasonKey];
        if (!season) {
          season = { episodes: {} };
          seasons[seasonKey] = season;
        }
        if (!season.episodes) {
          season.episodes = {};
        }

        const existingEp = season.episodes[epKey];
        if (existingEp) {
          summary.preservedManualEpisodes++;
          if (!existingEp.name && ep.Name) {
            existingEp.name = ep.Name;
          }
        } else {
          const newEp: RawEpisodeOverride = {
            name: ep.Name ?? `Episode ${epNum}`,
          };
          season.episodes[epKey] = newEp;
          summary.episodesAdded++;
        }
      }
    }

    // 5. Merge Movies into overrides (Season 0, Episode 1)
    for (const movie of moviesList) {
      const mProv = movie.ProviderIds ?? {};
      const tvdbId = mProv.Tvdb || mProv.TVDB || mProv.tvdb;
      const tmdbId = mProv.Tmdb || mProv.TMDB || mProv.tmdb;
      const showKey = tvdbId
        ? String(tvdbId).trim()
        : tmdbId
          ? `tmdb-${String(tmdbId).trim()}`
          : `jf-${String(movie.Id).trim()}`;

      let show = currentOverrides[showKey];
      if (!show) {
        show = {
          title: movie.Name,
          tmdbId,
          seasons: {},
        };
        currentOverrides[showKey] = show;
        summary.showsAdded++;
      } else {
        if (!show.title && movie.Name) show.title = movie.Name;
        if (!show.tmdbId && tmdbId) {
          show.tmdbId = tmdbId;
        }
        if (!show.seasons) show.seasons = {};
      }

      const seasons = show.seasons as Record<string, RawSeasonOverride>;
      let season0 = seasons['0'];
      if (!season0) {
        season0 = { episodes: {} };
        seasons['0'] = season0;
      }
      if (!season0.episodes) {
        season0.episodes = {};
      }

      const existingEp = season0.episodes['1'];
      if (existingEp) {
        summary.preservedManualEpisodes++;
        if (!existingEp.name && movie.Name) {
          existingEp.name = movie.Name;
        }
      } else {
        season0.episodes['1'] = {
          name: movie.Name ?? 'Movie',
        };
        summary.episodesAdded++;
      }
    }
  }

  // 6. Back up existing file and save updated mapping-overrides.json
  if (existsSync(filePath)) {
    try {
      backupPath = filePath.replace(/\.json$/, `.backup.${Date.now()}.json`);
      copyFileSync(filePath, backupPath);
      summary.backupPath = backupPath;
      logger.info(`[Importer] Backed up existing overrides to ${backupPath}`);
    } catch (err) {
      logger.warn('[Importer] Failed creating backup of overrides file:', err);
    }
  }

  writeFileSync(filePath, JSON.stringify(currentOverrides, null, 2), 'utf-8');
  logger.info(
    `[Importer] Successfully saved merged overrides to ${filePath} (${summary.showsAdded} shows added, ${summary.episodesAdded} episodes added, ${summary.preservedManualEpisodes} manual mappings preserved)`,
  );

  // 7. Reload AnimeResolver indices with new overrides
  try {
    await defaultAnimeResolver.initialize();
    logger.info('[Importer] Reloaded AnimeResolver indices with updated mapping overrides.');
  } catch (err) {
    logger.error('[Importer] Failed reloading AnimeResolver after import:', err);
  }

  return summary;
};
