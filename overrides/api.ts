import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { defaultAnimeResolver, type AnimeResolver } from '../anime';
import {
  TvdbOverridesIndex,
  type RawShowOverride,
  type RawTvdbOverrides,
} from '../anime/tvdb-overrides';
import { getMediaServerClient } from '../media-server';
import { getMediaServerConfig } from '../shared/config';
import {
  defaultSimklResolver,
  type SimklMappingsMap,
  type SimklShowMappingsMap,
} from '../simkl/resolver';
import {
  loadCatalog,
  pruneSparseOverrides,
  syncMediaServerCatalog,
  syncMediaServerSeries,
  type AnimeCatalog,
  type CatalogShow,
  type CatalogSyncOptions,
} from './catalog';
import { retireRedundantOverrides } from './retire';

export interface OfficialEpisodeInfo {
  anilistId: number;
  anilistEpisode: number;
}

export type OfficialMappingsMap = Record<
  string,
  Record<string, Record<string, OfficialEpisodeInfo | null>>
>;

const computeOfficialForShow = (
  tvdbId: string,
  show: CatalogShow,
): Record<string, Record<string, OfficialEpisodeInfo | null>> => {
  const effectiveTmdbId =
    show.tmdbId || (tvdbId.startsWith('tmdb-') ? tvdbId.slice('tmdb-'.length) : undefined);
  const officialForShow: Record<string, Record<string, OfficialEpisodeInfo | null>> = {};

  for (const [seasonNumStr, season] of Object.entries(show.seasons || {})) {
    const seasonNum = parseInt(seasonNumStr, 10);
    officialForShow[seasonNumStr] = {};
    for (const [epNumStr] of Object.entries(season.episodes || {})) {
      const epNum = parseInt(epNumStr, 10);
      let resolved = defaultAnimeResolver.resolveOfficialEpisode(
        { tvdbId, tmdbId: effectiveTmdbId },
        seasonNum,
        epNum,
      );

      if (!resolved?.anilist && seasonNum === 0 && epNum === 1) {
        const movieResolved = defaultAnimeResolver.resolveOfficialMovie({
          tvdbId,
          tmdbId: effectiveTmdbId,
        });
        if (movieResolved?.anilist) {
          resolved = {
            episodeNumber: movieResolved.episodeNumber,
            isSpecial: false,
            kind: 'regular',
            source: movieResolved.source,
            anilist: movieResolved.anilist,
          };
        }
      }

      officialForShow[seasonNumStr][epNumStr] = resolved?.anilist
        ? {
            anilistId: resolved.anilist.mediaId,
            anilistEpisode: resolved.anilist.episodeNumber,
          }
        : null;
    }
  }

  return officialForShow;
};

const computeEffectiveAnilistForShow = (
  show: CatalogShow,
  overrideShow: RawShowOverride | undefined,
  officialForShow: Record<string, Record<string, OfficialEpisodeInfo | null>>,
): Record<string, Record<string, OfficialEpisodeInfo | null>> => {
  const effective: Record<string, Record<string, OfficialEpisodeInfo | null>> = {};

  for (const [seasonNumStr, season] of Object.entries(show.seasons || {})) {
    effective[seasonNumStr] = {};
    const overrideSeason = overrideShow?.seasons?.[seasonNumStr];

    for (const [epNumStr] of Object.entries(season.episodes || {})) {
      const epNum = parseInt(epNumStr, 10);
      const ovr = overrideSeason?.episodes?.[epNumStr];
      const off = officialForShow[seasonNumStr]?.[epNumStr] ?? null;

      if (ovr?.skip || ovr?.skipAniList) {
        effective[seasonNumStr][epNumStr] = null;
      } else if (ovr && ovr.anilistId === null) {
        effective[seasonNumStr][epNumStr] = null;
      } else if (ovr && ovr.anilistId !== undefined) {
        const parsed = parseInt(String(ovr.anilistId), 10);
        effective[seasonNumStr][epNumStr] = Number.isInteger(parsed)
          ? { anilistId: parsed, anilistEpisode: ovr.anilistEpisode ?? epNum }
          : off;
      } else {
        effective[seasonNumStr][epNumStr] = off;
      }
    }
  }

  return effective;
};

/**
 * Adds synthetic catalog entries for shows that exist in mapping-overrides.json
 * but are missing from the media server catalog. Preserves `isPrivate` from either
 * the override itself or a matching catalog show (by TMDB ID or exact title) so
 * private shows never leak into the non-private view.
 */
export const mergeOrphanedOverridesIntoCatalog = (
  catalogShows: AnimeCatalog,
  overrides: RawTvdbOverrides,
): void => {
  const catalogByTmdb = new Map<string, AnimeCatalog[string]>();
  const catalogByTitle = new Map<string, AnimeCatalog[string]>();

  for (const [key, catShow] of Object.entries(catalogShows)) {
    const effectiveTmdb =
      catShow.tmdbId?.trim() || (key.startsWith('tmdb-') ? key.slice('tmdb-'.length).trim() : '');
    if (effectiveTmdb) {
      catalogByTmdb.set(effectiveTmdb, catShow);
    }
    if (catShow.title?.trim()) {
      catalogByTitle.set(catShow.title.toLowerCase().trim(), catShow);
    }
  }

  for (const [tvdbId, show] of Object.entries(overrides)) {
    if (!catalogShows[tvdbId]) {
      const overrideTmdb =
        show.tmdbId?.trim() ||
        (tvdbId.startsWith('tmdb-') ? tvdbId.slice('tmdb-'.length).trim() : '');
      const matched =
        (overrideTmdb ? catalogByTmdb.get(overrideTmdb) : undefined) ??
        (show.title?.trim() ? catalogByTitle.get(show.title.toLowerCase().trim()) : undefined);

      catalogShows[tvdbId] = {
        tvdbId,
        title: show.title || `Show ${tvdbId}`,
        tmdbId: show.tmdbId ?? matched?.tmdbId,
        isPrivate: show.isPrivate ?? matched?.isPrivate,
        libraryName: matched?.libraryName,
        seasons: {},
      };
      for (const [sKey, sea] of Object.entries(show.seasons || {})) {
        const sNum = parseInt(sKey, 10);
        catalogShows[tvdbId].seasons[sKey] = {
          seasonNumber: sNum,
          name: sea.name,
          episodes: {},
        };
        for (const [eKey, ep] of Object.entries(sea.episodes || {})) {
          catalogShows[tvdbId].seasons[sKey].episodes[eKey] = {
            episodeNumber: parseInt(eKey, 10),
            name: ep.name,
            exists: false,
          };
        }
      }
    }
  }
};

export const handleGetOverrides = async (): Promise<Response> => {
  if (!defaultAnimeResolver.isInitialized()) {
    try {
      await defaultAnimeResolver.initialize();
    } catch (err) {
      console.warn('AnimeResolver: failed initializing in handleGetOverrides:', err);
    }
  }

  const filePath = TvdbOverridesIndex.getFilePath();
  let overrides: RawTvdbOverrides = {};

  if (existsSync(filePath)) {
    try {
      const content = readFileSync(filePath, 'utf-8');
      overrides = JSON.parse(content) as RawTvdbOverrides;
    } catch (err) {
      console.error(`Failed to read overrides from ${filePath}:`, err);
    }
  }

  // Load media server anime catalog
  const catalogData = loadCatalog();
  const catalogShows: AnimeCatalog = { ...catalogData.shows };

  // Ensure any shows present in overrides but missing from catalog are represented
  // without leaking private shows into the public view.
  mergeOrphanedOverridesIntoCatalog(catalogShows, overrides);

  // Pre-compute official AniList mappings and pure-cache Simkl mappings (0 Simkl HTTP calls)
  const official: OfficialMappingsMap = {};
  const simkl: SimklMappingsMap = {};
  for (const [tvdbId, show] of Object.entries(catalogShows)) {
    const officialForShow = computeOfficialForShow(tvdbId, show);
    official[tvdbId] = officialForShow;

    if (!show.isPrivate) {
      const effectiveAnilist = computeEffectiveAnilistForShow(
        show,
        overrides[tvdbId],
        officialForShow,
      );
      simkl[tvdbId] = defaultSimklResolver.lookupCachedShowSimklMap({
        tvdbId,
        tmdbId: show.tmdbId,
        isMovie: show.isMovie,
        seasons: show.seasons || {},
        anilistByEpisode: effectiveAnilist,
      });
    }
  }

  const mediaClient = getMediaServerClient();
  return Response.json({
    filePath,
    catalog: catalogShows,
    overrides,
    official,
    simkl,
    lastUpdated: catalogData.lastUpdated,
    mediaServer: {
      type: mediaClient.type,
      label: mediaClient.label,
      configured: Boolean(getMediaServerConfig()),
    },
  });
};

export const handleSaveOverrides = async (req: Request): Promise<Response> => {
  try {
    const body = (await req.json()) as {
      overrides?: RawTvdbOverrides;
      tvdbId?: string;
      show?: RawShowOverride;
    };

    const filePath = TvdbOverridesIndex.getFilePath();
    let currentOverrides: RawTvdbOverrides = {};

    if (existsSync(filePath)) {
      try {
        const content = readFileSync(filePath, 'utf-8');
        currentOverrides = JSON.parse(content) as RawTvdbOverrides;
      } catch {
        currentOverrides = {};
      }
    }

    const catalogShows = loadCatalog().shows;

    if (body.overrides) {
      const enriched: RawTvdbOverrides = {};
      for (const [id, show] of Object.entries(body.overrides)) {
        const catShow = catalogShows[id];
        enriched[id] = catShow?.isPrivate ? { ...show, isPrivate: true } : show;
      }
      currentOverrides = pruneSparseOverrides(enriched);
    } else if (body.tvdbId && body.show) {
      const catShow = catalogShows[body.tvdbId];
      const showToSave = catShow?.isPrivate ? { ...body.show, isPrivate: true } : body.show;
      const prunedSingle = pruneSparseOverrides({ [body.tvdbId]: showToSave });
      const singleShow = prunedSingle[body.tvdbId];
      if (singleShow) {
        currentOverrides[body.tvdbId] = singleShow;
      } else {
        delete currentOverrides[body.tvdbId];
      }
    } else {
      return Response.json(
        { error: 'Missing overrides or tvdbId/show parameters' },
        { status: 400 },
      );
    }

    writeFileSync(filePath, JSON.stringify(currentOverrides, null, 2), 'utf-8');
    console.log(`Saved mapping overrides to ${filePath}`);

    // Re-initialize resolver so overrides take effect immediately in memory
    try {
      await defaultAnimeResolver.initialize();
      console.log('Reloaded AnimeResolver indices with new overrides');
    } catch (err) {
      console.error('Failed reloading AnimeResolver:', err);
    }

    // Return refreshed cache-only Simkl mappings (0 Simkl HTTP calls) so UI updates immediately
    if (body.tvdbId) {
      const catShow = catalogShows[body.tvdbId];
      let simklForShow: SimklShowMappingsMap | undefined;
      if (catShow && !catShow.isPrivate) {
        const officialForShow = computeOfficialForShow(body.tvdbId, catShow);
        const effectiveAnilist = computeEffectiveAnilistForShow(
          catShow,
          currentOverrides[body.tvdbId],
          officialForShow,
        );
        simklForShow = defaultSimklResolver.lookupCachedShowSimklMap({
          tvdbId: body.tvdbId,
          tmdbId: catShow.tmdbId,
          isMovie: catShow.isMovie,
          seasons: catShow.seasons || {},
          anilistByEpisode: effectiveAnilist,
        });
      }
      return Response.json({ status: 'saved', ...(simklForShow ? { simkl: simklForShow } : {}) });
    }

    const refreshedSimkl: SimklMappingsMap = {};
    for (const [id, catShow] of Object.entries(catalogShows)) {
      if (catShow.isPrivate) continue;
      const officialForShow = computeOfficialForShow(id, catShow);
      const effectiveAnilist = computeEffectiveAnilistForShow(
        catShow,
        currentOverrides[id],
        officialForShow,
      );
      refreshedSimkl[id] = defaultSimklResolver.lookupCachedShowSimklMap({
        tvdbId: id,
        tmdbId: catShow.tmdbId,
        isMovie: catShow.isMovie,
        seasons: catShow.seasons || {},
        anilistByEpisode: effectiveAnilist,
      });
    }

    return Response.json({ status: 'saved', simkl: refreshedSimkl });
  } catch (err) {
    console.error('Error saving overrides:', err);
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
};

export const handleSyncCatalog = async (req: Request): Promise<Response> => {
  try {
    let options: CatalogSyncOptions | undefined;
    if (req.headers.get('content-type')?.includes('application/json')) {
      try {
        options = (await req.json()) as CatalogSyncOptions;
      } catch {
        options = undefined;
      }
    }

    const effectiveOptions: CatalogSyncOptions = {
      ...options,
      pruneDeletedOverrides: options?.pruneDeletedOverrides !== false,
      autoMapSequentialOverrides: options?.autoMapSequentialOverrides !== false,
    };

    const summary = await syncMediaServerCatalog(effectiveOptions);
    return Response.json({
      success: true,
      summary,
    });
  } catch (err) {
    console.error('Error during media server catalog sync:', err);
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
};

/** Alias for backward compatibility */
export const handleImportOverrides = handleSyncCatalog;

export const handleRetireRedundantOverrides = async (
  req: Request,
  customResolver?: AnimeResolver,
): Promise<Response> => {
  try {
    let customOverridesPath: string | undefined;
    if (req.headers.get('content-type')?.includes('application/json')) {
      try {
        const body = (await req.json()) as { customOverridesPath?: string };
        customOverridesPath = body.customOverridesPath;
      } catch {
        customOverridesPath = undefined;
      }
    }

    const resolver = customResolver || defaultAnimeResolver;
    if (!resolver.isInitialized()) {
      await resolver.initialize();
    }

    const summary = retireRedundantOverrides({
      customOverridesPath,
      resolver,
    });

    return Response.json({
      success: true,
      summary,
    });
  } catch (err) {
    console.error('Error retiring redundant overrides:', err);
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
};

export const handleSyncSeries = async (req: Request): Promise<Response> => {
  try {
    const body = (await req.json()) as {
      tvdbId?: string;
      customCatalogPath?: string;
      customOverridesPath?: string;
    };

    if (!body.tvdbId) {
      return Response.json({ error: 'Missing tvdbId parameter' }, { status: 400 });
    }

    const summary = await syncMediaServerSeries(body.tvdbId, {
      customCatalogPath: body.customCatalogPath,
      customOverridesPath: body.customOverridesPath,
      pruneDeletedOverrides: true,
      autoMapSequentialOverrides: true,
    });

    let officialForShow: Record<string, Record<string, OfficialEpisodeInfo | null>> = {};
    let simklForShow: SimklShowMappingsMap | undefined;

    if (summary.show) {
      officialForShow = computeOfficialForShow(summary.tvdbId, summary.show);
      if (!summary.show.isPrivate) {
        const overridesPath = TvdbOverridesIndex.getFilePath(body.customOverridesPath);
        let overrides: RawTvdbOverrides = {};
        if (existsSync(overridesPath)) {
          try {
            overrides = JSON.parse(readFileSync(overridesPath, 'utf-8')) as RawTvdbOverrides;
          } catch {
            overrides = {};
          }
        }
        const effectiveAnilist = computeEffectiveAnilistForShow(
          summary.show,
          overrides[summary.tvdbId],
          officialForShow,
        );
        simklForShow = defaultSimklResolver.lookupCachedShowSimklMap({
          tvdbId: summary.tvdbId,
          tmdbId: summary.show.tmdbId,
          isMovie: summary.show.isMovie,
          seasons: summary.show.seasons || {},
          anilistByEpisode: effectiveAnilist,
        });
      }
    }

    return Response.json({
      success: true,
      summary,
      official: officialForShow,
      ...(simklForShow ? { simkl: simklForShow } : {}),
    });
  } catch (err) {
    console.error('Error syncing series from media server:', err);
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
};

export const handleFetchSimklSeries = async (req: Request): Promise<Response> => {
  try {
    const body = (await req.json()) as {
      tvdbId?: string;
      forceRefresh?: boolean;
      customCatalogPath?: string;
      customOverridesPath?: string;
    };

    if (!body.tvdbId) {
      return Response.json({ error: 'Missing tvdbId parameter' }, { status: 400 });
    }

    if (!defaultAnimeResolver.isInitialized()) {
      try {
        await defaultAnimeResolver.initialize();
      } catch (err) {
        console.warn('AnimeResolver: failed initializing in handleFetchSimklSeries:', err);
      }
    }

    const overridesPath = TvdbOverridesIndex.getFilePath(body.customOverridesPath);
    let overrides: RawTvdbOverrides = {};
    if (existsSync(overridesPath)) {
      try {
        overrides = JSON.parse(readFileSync(overridesPath, 'utf-8')) as RawTvdbOverrides;
      } catch {
        overrides = {};
      }
    }

    const catalogData = loadCatalog(body.customCatalogPath);
    const catalogShows: AnimeCatalog = { ...catalogData.shows };
    mergeOrphanedOverridesIntoCatalog(catalogShows, overrides);

    const show = catalogShows[body.tvdbId];
    if (!show) {
      return Response.json({ error: `Show "${body.tvdbId}" not found in catalog` }, { status: 404 });
    }

    if (show.isPrivate) {
      return Response.json(
        { error: 'Private anime library items are excluded from Simkl.' },
        { status: 400 },
      );
    }

    const officialForShow = computeOfficialForShow(body.tvdbId, show);
    const effectiveAnilist = computeEffectiveAnilistForShow(
      show,
      overrides[body.tvdbId],
      officialForShow,
    );

    const { summary, simkl } = await defaultSimklResolver.fetchSimklForShow({
      tvdbId: body.tvdbId,
      tmdbId: show.tmdbId,
      title: show.title,
      isMovie: show.isMovie,
      seasons: show.seasons || {},
      anilistByEpisode: effectiveAnilist,
      forceRefresh: body.forceRefresh !== false,
    });

    return Response.json({
      success: true,
      tvdbId: body.tvdbId,
      summary,
      simkl,
    });
  } catch (err) {
    console.error('Error fetching Simkl mappings for series:', err);
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
};
