import { defaultAnimeResolver } from '../anime';
import { enqueueAniListScrobble } from '../anilist/scrobbler';
import { type NormalizedPlaybackEvent } from '../media-server';
import { logger } from '../shared/logger';
import { enqueueScrobble } from '../simkl/batcher';
import { defaultSimklResolver } from '../simkl/resolver';
import {
  handleMissingAnimeMapping,
  handleMissingAnimeMovieMapping,
  handleMissingSimklSpecialMapping,
} from './alerts';
import { enqueueStandardEpisode, enqueueStandardMovie } from './standard-pipeline';

export interface AnimePipelineOptions {
  debounceMs?: number;
  customCatalogPath?: string;
  customOverridesPath?: string;
}

export interface AnimePipelineContext {
  isPrivate: boolean;
  libraryName?: string;
}

export interface ScrobbleTokens {
  simklToken: string | null;
  anilistToken: string | null;
}

export const checkIfAnimeFallback = (
  event: NormalizedPlaybackEvent,
): boolean => {
  // Check if provider IDs or series match AniBridge
  if (event.itemType === 'Episode') {
    const match = defaultAnimeResolver.resolveEpisode(
      {
        tvdbId: event.seriesProviderIds.tvdb,
        tmdbId: event.seriesProviderIds.tmdb,
        anilistId: event.seriesProviderIds.anilist ?? event.providerIds.anilist,
        jellyfinSeriesId: event.seriesId ?? event.itemId,
      },
      event.seasonNumber ?? 1,
      event.episodeNumber ?? 1,
    );
    return match !== null;
  }
  if (event.itemType === 'Movie') {
    const match = defaultAnimeResolver.resolveMovie({
      tmdbId: event.providerIds.tmdb,
      imdbId: event.providerIds.imdb,
      tvdbId: event.providerIds.tvdb,
      anilistId: event.providerIds.anilist,
      jellyfinSeriesId: event.itemId,
    });
    return match !== null;
  }
  return false;
};

export const processAnimeEpisodeScrobble = async (
  event: NormalizedPlaybackEvent,
  tokens: ScrobbleTokens,
  context: AnimePipelineContext,
  options?: AnimePipelineOptions,
): Promise<void> => {
  if (event.seasonNumber === undefined || event.episodeNumber === undefined) {
    logger.warn('Episode event is missing season or episode number.');
    return;
  }

  const { simklToken, anilistToken } = tokens;
  const { isPrivate, libraryName } = context;
  const seriesProviderIds = event.seriesProviderIds;
  logger.debug(
    `Series Provider IDs for "${event.seriesName ?? event.name}":`,
    seriesProviderIds,
  );

  const startEp = event.episodeNumber;
  const endEp =
    event.episodeNumberEnd && event.episodeNumberEnd >= startEp
      ? event.episodeNumberEnd
      : startEp;

  for (let ep = startEp; ep <= endEp; ep++) {
    const resolved = defaultAnimeResolver.resolveEpisode(
      {
        tvdbId: seriesProviderIds.tvdb,
        tmdbId: seriesProviderIds.tmdb,
        anilistId: seriesProviderIds.anilist ?? event.providerIds.anilist,
        jellyfinSeriesId: event.seriesId ?? event.itemId,
      },
      event.seasonNumber,
      ep,
    );

    const hasAniList = Boolean(resolved?.anilist?.mediaId);

    if (!hasAniList && !resolved?.skipAniList && !resolved?.isSkipped) {
      handleMissingAnimeMapping(
        event,
        seriesProviderIds.tvdb,
        event.seasonNumber,
        ep,
        hasAniList,
        resolved,
      );
    }

    // 1. Simkl scrobbling
    if (simklToken) {
      if (isPrivate) {
        logger.info(
          `[Simkl] Skipping anime episode "${event.seriesName ?? event.name}" (S${event.seasonNumber}E${ep}) - Item belongs to private anime library "${libraryName}".`,
        );
      } else if (resolved?.isSkipped || resolved?.skipSimkl) {
        logger.info(
          `[Simkl] Skipping anime episode "${event.seriesName ?? event.name}" (S${event.seasonNumber}E${ep}) - Explicitly skipped in mapping overrides.`,
        );
      } else {
        const isSpecial = event.seasonNumber === 0 || Boolean(resolved?.isSpecial);
        const effectiveAnilistId =
          hasAniList && !resolved?.skipAniList ? resolved!.anilist!.mediaId : undefined;
        const effectiveAnilistEp =
          hasAniList && !resolved?.skipAniList ? resolved!.anilist!.episodeNumber : undefined;

        const simklMatch = await defaultSimklResolver.resolveEpisode({
          tvdbId: seriesProviderIds.tvdb,
          tmdbId: seriesProviderIds.tmdb,
          seriesName: event.seriesName ?? event.name,
          year: event.year,
          seasonNumber: event.seasonNumber,
          episodeNumber: ep,
          anilistId: effectiveAnilistId,
          anilistEpisode: effectiveAnilistEp,
          isSpecial,
          override: resolved?.simkl
            ? {
                simklId: resolved.simkl.simklId,
                simklSeason: resolved.simkl.season,
                simklEpisode: resolved.simkl.episode,
              }
            : undefined,
        });

        if (simklMatch) {
          logger.info(
            `[Simkl] Mapped "${event.seriesName ?? event.name}" S${event.seasonNumber}E${ep} -> Simkl ${simklMatch.simklId} ${simklMatch.simklSeason === 0 ? 'S0E' : 'Ep '}${simklMatch.simklEpisode} (${simklMatch.source})`,
          );

          try {
            await enqueueScrobble(
              event.username,
              simklToken,
              {
                kind: 'anime_episode',
                simklId: simklMatch.simklId,
                simklSeason: simklMatch.simklSeason,
                simklEpisode: simklMatch.simklEpisode,
                slug: simklMatch.slug,
                anilistId: effectiveAnilistId,
                anilistEpisode: effectiveAnilistEp,
                episodeNumber: ep,
                isSpecial,
                seriesName: event.seriesName,
                episodeName: ep === startEp ? event.name : `Episode ${ep}`,
                year: event.year,
                tvdbId: seriesProviderIds.tvdb,
                tmdbId: seriesProviderIds.tmdb,
                imdbId: seriesProviderIds.imdb,
                seasonNumber: event.seasonNumber,
              },
              options,
            );
          } catch (err) {
            logger.error(
              `[Simkl] Failed to enqueue scrobble for anime episode "${event.name}":`,
              err,
            );
          }
        } else if (isSpecial) {
          logger.info(
            `[Simkl] Skipping unmapped anime special "${event.seriesName ?? event.name}" (S0E${ep}) - No 1:1 Simkl mapping found.`,
          );
          handleMissingSimklSpecialMapping(
            event,
            seriesProviderIds.tvdb,
            event.seasonNumber,
            ep,
            resolved,
            isPrivate,
          );
        } else if (effectiveAnilistId !== undefined) {
          console.log(
            `Mapped anime "${event.seriesName ?? event.name}" S${event.seasonNumber}E${ep} -> AniList ${effectiveAnilistId} Ep ${effectiveAnilistEp} (${resolved!.source})`,
          );

          try {
            await enqueueScrobble(
              event.username,
              simklToken,
              {
                kind: 'anime_episode',
                anilistId: effectiveAnilistId,
                anilistEpisode: effectiveAnilistEp,
                episodeNumber: ep,
                isSpecial: false,
                seriesName: event.seriesName,
                episodeName: ep === startEp ? event.name : `Episode ${ep}`,
                year: event.year,
                tvdbId: seriesProviderIds.tvdb,
                tmdbId: seriesProviderIds.tmdb,
                imdbId: seriesProviderIds.imdb,
                seasonNumber: event.seasonNumber,
              },
              options,
            );
          } catch (err) {
            logger.error(
              `[Simkl] Failed to enqueue scrobble for anime episode "${event.name}":`,
              err,
            );
          }
        } else {
          // Fallback for Simkl: No Simkl or AniList ID, try TVDB/TMDB (regular seasons only, with use_tvdb_anime_seasons)
          console.log(
            `No Simkl/AniList mapping found for anime "${event.seriesName ?? event.name}" (S${event.seasonNumber}E${ep}). Falling back to standard pipeline for Simkl.`,
          );
          await enqueueStandardEpisode(event, simklToken, ep, options);
        }
      }
    }

    // 2. AniList scrobbling
    if (anilistToken && !resolved?.skipAniList && !resolved?.isSkipped) {
      try {
        if (resolved?.anilist) {
          await enqueueAniListScrobble(
            event.username,
            anilistToken,
            {
              mediaId: resolved.anilist.mediaId,
              episodeNumber: resolved.anilist.episodeNumber,
              isMovie: false,
              title: event.seriesName ?? event.name,
              isPrivate,
            },
            options,
          );
        } else {
          logger.info(
            `[AniList] No matching AniList mapping found for anime "${event.seriesName ?? event.name}". Skipping AniList scrobble.`,
          );
        }
      } catch (err) {
        logger.error(
          `[AniList] Failed to enqueue scrobble for anime episode "${event.name}":`,
          err,
        );
      }
    }
  }
};

export const processAnimeMovieScrobble = async (
  event: NormalizedPlaybackEvent,
  tokens: ScrobbleTokens,
  context: AnimePipelineContext,
  options?: AnimePipelineOptions,
): Promise<void> => {
  const { simklToken, anilistToken } = tokens;
  const { isPrivate, libraryName } = context;

  const resolved = defaultAnimeResolver.resolveMovie({
    tmdbId: event.providerIds.tmdb,
    imdbId: event.providerIds.imdb,
    tvdbId: event.providerIds.tvdb,
    anilistId: event.providerIds.anilist,
    jellyfinSeriesId: event.itemId,
  });

  const hasAniList = Boolean(resolved?.anilist?.mediaId);

  if (!hasAniList && !resolved?.skipAniList && !resolved?.isSkipped) {
    handleMissingAnimeMovieMapping(event, event.providerIds.tvdb, hasAniList, resolved);
  }

  // 1. Simkl scrobbling
  if (simklToken) {
    if (isPrivate) {
      logger.info(
        `[Simkl] Skipping anime movie "${event.name}" - Item belongs to private anime library "${libraryName}".`,
      );
    } else if (resolved?.isSkipped || resolved?.skipSimkl) {
      logger.info(
        `[Simkl] Skipping anime movie "${event.name}" - Explicitly skipped in mapping overrides.`,
      );
    } else {
      const effectiveAnilistId =
        hasAniList && !resolved?.skipAniList ? resolved!.anilist!.mediaId : undefined;

      const simklMatch = await defaultSimklResolver.resolveMovie({
        tmdbId: event.providerIds.tmdb,
        tvdbId: event.providerIds.tvdb,
        imdbId: event.providerIds.imdb,
        title: event.name,
        year: event.year,
        anilistId: effectiveAnilistId,
        override: resolved?.simkl
          ? {
              simklId: resolved.simkl.simklId,
              simklEpisode: resolved.simkl.episode,
            }
          : undefined,
      });

      if (simklMatch) {
        logger.info(
          `[Simkl] Mapped anime movie "${event.name}" -> Simkl ${simklMatch.simklId}${simklMatch.mediaType === 'anime' ? ` Ep ${simklMatch.simklEpisode ?? 1}` : ''} (${simklMatch.source})`,
        );
        try {
          await enqueueScrobble(
            event.username,
            simklToken,
            {
              kind: 'anime_movie',
              simklId: simklMatch.simklId,
              simklMediaType: simklMatch.mediaType,
              simklEpisode: simklMatch.simklEpisode,
              slug: simklMatch.slug,
              anilistId: effectiveAnilistId,
              name: event.name,
              year: event.year,
              tmdbId: event.providerIds.tmdb,
              tvdbId: event.providerIds.tvdb,
              imdbId: event.providerIds.imdb,
            },
            options,
          );
        } catch (err) {
          logger.error(
            `[Simkl] Failed to enqueue scrobble for anime movie "${event.name}":`,
            err,
          );
        }
      } else if (effectiveAnilistId !== undefined) {
        logger.info(
          `Mapped anime movie "${event.name}" -> AniList ${effectiveAnilistId} (${resolved!.source})`,
        );
        try {
          await enqueueScrobble(
            event.username,
            simklToken,
            {
              kind: 'anime_movie',
              anilistId: effectiveAnilistId,
              name: event.name,
              year: event.year,
              tmdbId: event.providerIds.tmdb,
              tvdbId: event.providerIds.tvdb,
              imdbId: event.providerIds.imdb,
            },
            options,
          );
        } catch (err) {
          logger.error(
            `[Simkl] Failed to enqueue scrobble for anime movie "${event.name}":`,
            err,
          );
        }
      } else {
        logger.info(
          `No Simkl/AniList mapping found for anime movie "${event.name}". Falling back to standard movie pipeline with TMDB/IMDb/TVDB IDs for Simkl.`,
        );
        try {
          await enqueueStandardMovie(event, simklToken, options);
        } catch (err) {
          logger.error(`[Simkl] Failed to enqueue movie "${event.name}":`, err);
        }
      }
    }
  }

  // 2. AniList scrobbling
  if (anilistToken && !resolved?.skipAniList && !resolved?.isSkipped) {
    if (resolved?.anilist) {
      try {
        await enqueueAniListScrobble(
          event.username,
          anilistToken,
          {
            mediaId: resolved.anilist.mediaId,
            episodeNumber: 1,
            isMovie: true,
            title: event.name,
            isPrivate,
          },
          options,
        );
      } catch (err) {
        logger.error(
          `[AniList] Failed to enqueue scrobble for anime movie "${event.name}":`,
          err,
        );
      }
    } else {
      logger.info(
        `[AniList] No matching AniList mapping found for anime movie "${event.name}". Skipping AniList scrobble.`,
      );
    }
  }
};

export const processAnimeScrobble = async (
  event: NormalizedPlaybackEvent,
  tokens: ScrobbleTokens,
  context: AnimePipelineContext,
  options?: AnimePipelineOptions,
): Promise<void> => {
  if (event.itemType === 'Episode') {
    await processAnimeEpisodeScrobble(event, tokens, context, options);
  } else if (event.itemType === 'Movie') {
    await processAnimeMovieScrobble(event, tokens, context, options);
  }
};
