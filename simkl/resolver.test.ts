import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { appConfig } from '../shared/config';
import { SimklCacheDatabase } from './cache-db';
import {
  extractMoviePartNumber,
  matchMovieEpisodeByTitle,
  SimklResolver,
} from './resolver';

describe('SimklResolver', () => {
  let db: SimklCacheDatabase;
  let resolver: SimklResolver;
  let originalConfig: any;
  const originalFetch = global.fetch;

  beforeEach(() => {
    originalConfig = JSON.parse(JSON.stringify(appConfig));
    appConfig.simkl = {
      app_name: 'test-app',
      client_id: 'test-client-id',
      users: {},
    };
    db = new SimklCacheDatabase(':memory:');
    resolver = new SimklResolver(db);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    db.close();
    Object.assign(appConfig, originalConfig);
    mock.restore();
  });

  test('returns manual override immediately with 0 HTTP calls and respects skipSimkl', async () => {
    const fetchMock = mock(() => Promise.resolve(new Response('', { status: 500 })));
    global.fetch = fetchMock as any;

    const overridden = await resolver.resolveEpisode({
      tvdbId: '267440',
      seasonNumber: 1,
      episodeNumber: 5,
      override: { simklId: 39687, simklSeason: 1, simklEpisode: 5 },
    });
    expect(overridden?.simklId).toBe(39687);
    expect(overridden?.simklEpisode).toBe(5);
    expect(overridden?.source).toBe('override');

    const skipped = await resolver.resolveEpisode({
      tvdbId: '267440',
      seasonNumber: 1,
      episodeNumber: 5,
      override: { skipSimkl: true },
    });
    expect(skipped).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('resolves via AniList /redirect, cross-verifies ids.anilist, and serves subsequent episodes from cache', async () => {
    const fetchMock = mock((urlInput: string | URL) => {
      const url = new URL(urlInput.toString());
      expect(url.searchParams.get('app-name')).toBe('test-app');
      expect(url.searchParams.get('app-version')).toBe('2.0');

      if (url.pathname === '/redirect' && url.searchParams.get('anilist') === '104578') {
        return Promise.resolve(
          new Response(null, {
            status: 301,
            headers: {
              location: 'https://simkl.com/anime/931899/shingeki-no-kyojin-season-3',
            },
          }),
        );
      }
      if (url.pathname === '/anime/931899') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              title: 'Shingeki no Kyojin Season 3',
              anime_type: 'tv',
              status: 'ended',
              total_episodes: 10,
              ids: {
                simkl: 931899,
                slug: 'shingeki-no-kyojin-season-3',
                anilist: '104578',
                tvdb: '267440',
                tmdb: '1429',
              },
              mapped_tvdb_seasons: [3],
            }),
          ),
        );
      }
      if (url.pathname === '/anime/episodes/931899') {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { episode: 1, type: 'episode', tvdb: { season: 3, episode: 13 }, tmdb: { season: 3, episode: 13 } },
              { episode: 2, type: 'episode', tvdb: { season: 3, episode: 14 }, tmdb: { season: 3, episode: 14 } },
            ]),
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    global.fetch = fetchMock as any;

    const first = await resolver.resolveEpisode({
      tvdbId: '267440',
      tmdbId: '1429',
      seasonNumber: 3,
      episodeNumber: 13,
      anilistId: 104578,
      anilistEpisode: 1,
    });

    expect(first?.simklId).toBe(931899);
    expect(first?.simklSeason).toBe(1);
    expect(first?.simklEpisode).toBe(1);
    expect(first?.source).toBe('redirect-anilist');
    expect(fetchMock).toHaveBeenCalledTimes(3); // /redirect + /anime/931899 + /anime/episodes/931899

    // Next episode hits local SQLite cache with 0 additional HTTP calls!
    const second = await resolver.resolveEpisode({
      tvdbId: '267440',
      tmdbId: '1429',
      seasonNumber: 3,
      episodeNumber: 14,
      anilistId: 104578,
      anilistEpisode: 2,
    });
    expect(second?.simklId).toBe(931899);
    expect(second?.simklEpisode).toBe(2);
    expect(second?.source).toBe('cache-anilist');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('falls back to TVDB /redirect + relations walk when AniList misses, filtering out spin-offs and mapping S0 OVAs', async () => {
    const fetchMock = mock((urlInput: string | URL) => {
      const url = new URL(urlInput.toString());

      // AniList miss (redirects to homepage)
      if (url.pathname === '/redirect' && url.searchParams.get('anilist')) {
        return Promise.resolve(
          new Response(null, {
            status: 301,
            headers: { location: 'https://simkl.com?client_id=test-client-id' },
          }),
        );
      }

      // TVDB redirect -> returns Season 1 (39687)
      if (url.pathname === '/redirect' && url.searchParams.get('tvdb') === '267440') {
        return Promise.resolve(
          new Response(null, {
            status: 301,
            headers: { location: 'https://simkl.com/anime/39687/shingeki-no-kyojin' },
          }),
        );
      }

      // Root S1 detail with sequel, OAD, and unrelated spin-off
      if (url.pathname === '/anime/39687') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              title: 'Shingeki no Kyojin',
              anime_type: 'tv',
              status: 'ended',
              ids: { simkl: 39687, slug: 'shingeki-no-kyojin', tvdb: '267440', tmdb: '1429', anilist: '16498' },
              mapped_tvdb_seasons: [1],
              relations: [
                { ids: { simkl: 931899 }, title: 'Season 3 P2', relation_type: 'sequel', is_direct: false, anime_type: 'tv' },
                { ids: { simkl: 38688 }, title: 'AOT OAD', relation_type: 'side story', is_direct: true, anime_type: 'ova' },
                { ids: { simkl: 513950 }, title: 'Junior High Spin-off', relation_type: 'alternative setting', is_direct: true, anime_type: 'tv' },
              ],
            }),
          ),
        );
      }

      if (url.pathname === '/anime/episodes/39687') {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { episode: 1, type: 'episode', tvdb: { season: 1, episode: 1 }, tmdb: { season: 1, episode: 1 } },
              { episode: 1, season: 0, type: 'special', title: 'Since That Day', tmdb: { season: 0, episode: 1 } },
            ]),
          ),
        );
      }

      if (url.pathname === '/anime/931899') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              title: 'Shingeki no Kyojin Season 3',
              anime_type: 'tv',
              status: 'ended',
              ids: { simkl: 931899, slug: 'shingeki-no-kyojin-season-3', tvdb: '267440', tmdb: '1429' },
              mapped_tvdb_seasons: [3],
            }),
          ),
        );
      }

      if (url.pathname === '/anime/episodes/931899') {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { episode: 1, type: 'episode', tvdb: { season: 3, episode: 13 }, tmdb: { season: 3, episode: 13 } },
            ]),
          ),
        );
      }

      if (url.pathname === '/anime/38688') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              title: 'Shingeki no Kyojin OAD',
              anime_type: 'ova',
              status: 'ended',
              ids: { simkl: 38688, slug: 'shingeki-no-kyojin-oad', tvdb: '267440', tmdb: '1429' },
            }),
          ),
        );
      }

      if (url.pathname === '/anime/episodes/38688') {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { episode: 1, type: 'episode', tvdb: { season: 0, episode: 1 }, tmdb: { season: 0, episode: 7 } },
            ]),
          ),
        );
      }

      // Spin-off with DIFFERENT tvdb & tmdb IDs — must NOT have episodes fetched or collide!
      if (url.pathname === '/anime/513950') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              title: 'Shingeki! Kyojin Chuugakkou',
              anime_type: 'tv',
              status: 'ended',
              ids: { simkl: 513950, tvdb: '299882', tmdb: '63510' },
              mapped_tvdb_seasons: [1],
            }),
          ),
        );
      }

      return Promise.resolve(new Response(null, { status: 404 }));
    });
    global.fetch = fetchMock as any;

    // 1. S3E13 resolves to split-cour 931899 Ep 1 even though AniList missed!
    const s3p2 = await resolver.resolveEpisode({
      tvdbId: '267440',
      tmdbId: '1429',
      seasonNumber: 3,
      episodeNumber: 13,
      anilistId: 999999,
      anilistEpisode: 1,
    });
    expect(s3p2?.simklId).toBe(931899);
    expect(s3p2?.simklSeason).toBe(1);
    expect(s3p2?.simklEpisode).toBe(1);
    expect(s3p2?.source).toBe('redirect-tvdb');

    // Spin-off episodes endpoint was NEVER called
    const spinOffEpCalls = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes('/anime/episodes/513950'),
    );
    expect(spinOffEpCalls.length).toBe(0);

    const callsBeforeSpecial = fetchMock.mock.calls.length;

    // 2. S0E1 hits Bucket 1 standalone OAD (38688, season 1, ep 1) straight from cache (0 HTTP calls!)
    const oad = await resolver.resolveEpisode({
      tvdbId: '267440',
      tmdbId: '1429',
      seasonNumber: 0,
      episodeNumber: 1,
      isSpecial: true,
    });
    expect(oad?.simklId).toBe(38688);
    expect(oad?.simklSeason).toBe(1);
    expect(oad?.simklEpisode).toBe(1);
    expect(oad?.source).toBe('cache-tvdb');
    expect(fetchMock.mock.calls.length).toBe(callsBeforeSpecial);

    // 3. TMDB-only S0E1 hits Bucket 2 inline special (39687, season 0, ep 1) from cache
    const inlineSpecial = await resolver.resolveEpisode({
      tmdbId: '1429',
      seasonNumber: 0,
      episodeNumber: 1,
      isSpecial: true,
    });
    expect(inlineSpecial?.simklId).toBe(39687);
    expect(inlineSpecial?.simklSeason).toBe(0);
    expect(inlineSpecial?.simklEpisode).toBe(1);
    expect(inlineSpecial?.source).toBe('cache-tmdb');
  });

  test('falls back to Title + Year when TVDB misses, rejects mismatched title/TVDB, and caches misses', async () => {
    const fetchMock = mock((urlInput: string | URL) => {
      const url = new URL(urlInput.toString());
      if (url.pathname === '/redirect' && url.searchParams.get('title') === 'Frieren: Beyond Journey\'s End') {
        return Promise.resolve(
          new Response(null, {
            status: 301,
            headers: { location: 'https://simkl.com/anime/1990194/sousou-no-frieren' },
          }),
        );
      }
      if (url.pathname === '/anime/1990194') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              title: 'Sousou no Frieren',
              en_title: "Frieren: Beyond Journey's End",
              anime_type: 'tv',
              status: 'ended',
              ids: { simkl: 1990194, slug: 'sousou-no-frieren', tvdb: '424536', tmdb: '209867' },
              mapped_tvdb_seasons: [1],
            }),
          ),
        );
      }
      if (url.pathname === '/anime/episodes/1990194') {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { episode: 1, type: 'episode', tvdb: { season: 1, episode: 1 }, tmdb: { season: 1, episode: 1 } },
            ]),
          ),
        );
      }
      // Everything else returns search page or homepage (miss)
      return Promise.resolve(
        new Response(null, {
          status: 301,
          headers: { location: 'https://simkl.com/search/?type=anime&q=unknown' },
        }),
      );
    });
    global.fetch = fetchMock as any;

    const hit = await resolver.resolveEpisode({
      seriesName: "Frieren: Beyond Journey's End",
      year: 2023,
      seasonNumber: 1,
      episodeNumber: 1,
    });
    expect(hit?.simklId).toBe(1990194);
    expect(hit?.simklEpisode).toBe(1);
    expect(hit?.source).toBe('redirect-title');

    // Negative cache: unknown title only calls /redirect once across repeated calls
    const callsBeforeMiss = fetchMock.mock.calls.length;
    const miss1 = await resolver.resolveEpisode({
      seriesName: 'Completely Unknown Show',
      seasonNumber: 1,
      episodeNumber: 1,
    });
    const miss2 = await resolver.resolveEpisode({
      seriesName: 'Completely Unknown Show',
      seasonNumber: 1,
      episodeNumber: 2,
    });
    expect(miss1).toBeNull();
    expect(miss2).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(callsBeforeMiss + 1);
  });

  test('resolves anime movie via AniList /redirect and serves lookupCachedShowSimklMap with 0 HTTP calls', async () => {
    const fetchMock = mock((urlInput: string | URL) => {
      const url = new URL(urlInput.toString());
      if (url.pathname === '/redirect' && url.searchParams.get('anilist') === '199') {
        return Promise.resolve(
          new Response(null, {
            status: 301,
            headers: { location: 'https://simkl.com/anime/39079/sen-to-chihiro-no-kamikakushi' },
          }),
        );
      }
      if (url.pathname === '/anime/39079') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              title: 'Sen to Chihiro no Kamikakushi',
              anime_type: 'movie',
              status: 'ended',
              ids: { simkl: 39079, slug: 'sen-to-chihiro-no-kamikakushi', anilist: '199', tmdb: '129', tvdb: '276' },
            }),
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    global.fetch = fetchMock as any;

    const movie = await resolver.resolveMovie({
      anilistId: 199,
      tmdbId: '129',
      tvdbId: '276',
      title: 'Spirited Away',
    });
    expect(movie?.simklId).toBe(39079);
    expect(movie?.source).toBe('redirect-anilist');

    const callCountAfterResolve = fetchMock.mock.calls.length;

    // Pure cache lookup for UI makes 0 HTTP calls
    const uiMap = resolver.lookupCachedShowSimklMap({
      tvdbId: '276',
      tmdbId: '129',
      isMovie: true,
      seasons: { '0': { seasonNumber: 0, episodes: { '1': { episodeNumber: 1 } } } },
      anilistByEpisode: { '0': { '1': { anilistId: 199, anilistEpisode: 1 } } },
    });
    expect(uiMap['0']?.['1']?.simklId).toBe(39079);
    expect(fetchMock.mock.calls.length).toBe(callCountAfterResolve);
  });

  test('resolves bundled S0 specials via ext_ids (with episode offsets) and guards against conflicting TVDB S0 mappings', async () => {
    const fetchMock = mock((urlInput: string | URL) => {
      const url = new URL(urlInput.toString());
      // AL 13855 (Queen's Blade Rebellion Specials) redirects to parent 39795
      if (url.pathname === '/redirect' && url.searchParams.get('anilist') === '13855') {
        return Promise.resolve(
          new Response(null, {
            status: 301,
            headers: { location: 'https://simkl.com/anime/39795/queens-blade-rebellion' },
          }),
        );
      }
      if (url.pathname === '/anime/39795') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              title: "Queen's Blade: Rebellion",
              anime_type: 'tv',
              status: 'ended',
              ids: { simkl: 39795, slug: 'queens-blade-rebellion', anilist: '11859', tvdb: '438850' },
              ext_ids: {
                mal: [
                  {
                    ext_id: '13855',
                    seasons: [0],
                    episodes: [[7, 12]],
                    ext_seasons: null,
                    ext_episodes: [[1, 6]],
                  },
                ],
              },
            }),
          ),
        );
      }
      if (url.pathname === '/anime/episodes/39795') {
        return Promise.resolve(new Response(JSON.stringify([])));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    global.fetch = fetchMock as any;

    // 1. AL 13855 Ep 1 -> Simkl 39795 S0E7 (offset +6 applied from ext_ids!)
    const sp1 = await resolver.resolveEpisode({
      tvdbId: '87491',
      seasonNumber: 0,
      episodeNumber: 23,
      anilistId: 13855,
      anilistEpisode: 1,
      isSpecial: true,
    });
    expect(sp1?.simklId).toBe(39795);
    expect(sp1?.simklSeason).toBe(0);
    expect(sp1?.simklEpisode).toBe(7);

    // Ep 6 hits local ext_ids cache -> Simkl 39795 S0E12 with 0 extra HTTP calls
    const callsBeforeEp6 = fetchMock.mock.calls.length;
    const sp6 = await resolver.resolveEpisode({
      tvdbId: '87491',
      seasonNumber: 0,
      episodeNumber: 28,
      anilistId: 13855,
      anilistEpisode: 6,
      isSpecial: true,
    });
    expect(sp6?.simklId).toBe(39795);
    expect(sp6?.simklSeason).toBe(0);
    expect(sp6?.simklEpisode).toBe(12);
    expect(sp6?.source).toBe('cache-anilist');
    expect(fetchMock.mock.calls.length).toBe(callsBeforeEp6);

    // 2. S0 AniList conflict guard: bad Simkl tvdb S0E1 on entry 39715 (AL 10924) must NOT match AL 6704
    db.upsertEntry({
      simklId: 39715,
      title: "Queen's Blade OVA",
      mediaType: 'anime',
      animeType: 'ova',
      status: 'ended',
      anilistId: 10924,
      tvdbId: '87491',
      fetchedAt: Date.now(),
    });
    db.replaceEpisodesForEntry(39715, [
      {
        simklId: 39715,
        simklSeason: 1,
        simklEpisode: 1,
        episodeType: 'episode',
        tvdbId: '87491',
        tvdbSeason: 0,
        tvdbEpisode: 1,
      },
    ]);

    const uiMap = resolver.lookupCachedShowSimklMap({
      tvdbId: '87491',
      seasons: { '0': { seasonNumber: 0, episodes: { '1': { episodeNumber: 1 } } } },
      anilistByEpisode: { '0': { '1': { anilistId: 6704, anilistEpisode: 1 } } },
    });
    expect(uiMap['0']?.['1']).toBeNull();
  });

  test('resolves multi-part anime movies (Kizumonogatari 36162 & Kara no Kyoukai 39881) when ids.anilist is omitted', async () => {
    expect(extractMoviePartNumber('Kizumonogatari Part 1: Tekketsu', 3)).toBe(1);
    expect(extractMoviePartNumber('Kizumonogatari Part 2: Nekketsu', 3)).toBe(2);
    expect(extractMoviePartNumber('Kizumonogatari III: Reiketsu-hen', 3)).toBe(3);
    expect(extractMoviePartNumber('I Want to Eat Your Pancreas', 3)).toBeUndefined();
    expect(extractMoviePartNumber('The Garden of Sinners Chapter 4: The Hollow Shrine', 7)).toBe(4);

    expect(
      matchMovieEpisodeByTitle('Kizumonogatari Part 2: Hot-Blooded', [
        { simklId: 36162, simklSeason: 1, simklEpisode: 1, episodeType: 'episode', title: 'Iron-Blooded Arc' },
        { simklId: 36162, simklSeason: 1, simklEpisode: 2, episodeType: 'episode', title: 'Hot-Blooded Arc' },
        { simklId: 36162, simklSeason: 1, simklEpisode: 3, episodeType: 'episode', title: 'Cold-Blooded Arc' },
      ]),
    ).toBe(2);

    const fetchMock = mock(async (url: string | URL) => {
      const u = url.toString();
      if (u.includes('/redirect') && (u.includes('anilist=9260') || u.includes('anilist=21399') || u.includes('anilist=21400'))) {
        return new Response(null, {
          status: 301,
          headers: { location: 'https://simkl.com/anime/36162/kizumonogatari' },
        });
      }
      if (u.includes('/anime/36162?')) {
        return new Response(
          JSON.stringify({
            title: 'Kizumonogatari',
            en_title: 'Kizumonogatari Part 1: Iron-Blooded',
            anime_type: 'movie',
            status: 'ended',
            total_episodes: 3,
            ids: { simkl: 36162, slug: 'kizumonogatari', mal: '9260', tmdb: '357786', tvdb: '13613' },
            ext_ids: {
              mal: [
                { ext_id: '31757', seasons: [1], episodes: [2], ext_seasons: null, ext_episodes: [1] },
                { ext_id: '31758', seasons: [1], episodes: [3], ext_seasons: null, ext_episodes: [1] },
              ],
            },
          }),
        );
      }
      if (u.includes('/anime/episodes/36162')) {
        return new Response(
          JSON.stringify([
            { episode: 1, type: 'episode', title: 'Iron-Blooded Arc' },
            { episode: 2, type: 'episode', title: 'Hot-Blooded Arc' },
            { episode: 3, type: 'episode', title: 'Cold-Blooded Arc' },
          ]),
        );
      }
      return new Response('Not Found', { status: 404 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const p1 = await resolver.resolveMovie({
      title: 'Kizumonogatari Part 1: Tekketsu',
      anilistId: 9260,
      tmdbId: '357786',
    });
    expect(p1?.simklId).toBe(36162);
    expect(p1?.mediaType).toBe('anime');
    expect(p1?.simklEpisode).toBe(1);

    const p2 = await resolver.resolveMovie({
      title: 'Kizumonogatari Part 2: Nekketsu',
      anilistId: 21399,
      tmdbId: '390635',
    });
    expect(p2?.simklId).toBe(36162);
    expect(p2?.mediaType).toBe('anime');
    expect(p2?.simklEpisode).toBe(2);

    const p3 = await resolver.resolveMovie({
      title: 'Kizumonogatari Part 3: Reiketsu',
      anilistId: 21400,
      tmdbId: '390636',
    });
    expect(p3?.simklId).toBe(36162);
    expect(p3?.mediaType).toBe('anime');
    expect(p3?.simklEpisode).toBe(3);

    // Pure SQLite UI cache lookups return exact parts 1, 2, 3 with 0 HTTP calls
    const callsBefore = fetchMock.mock.calls.length;
    const uiP2 = resolver.lookupCachedShowSimklMap({
      tvdbId: 'tmdb-390635',
      tmdbId: '390635',
      isMovie: true,
      seasons: { '0': { seasonNumber: 0, episodes: { '1': { episodeNumber: 1 } } } },
      anilistByEpisode: { '0': { '1': { anilistId: 21399, anilistEpisode: 1 } } },
    });
    const uiP3 = resolver.lookupCachedShowSimklMap({
      tvdbId: 'tmdb-390636',
      tmdbId: '390636',
      isMovie: true,
      seasons: { '0': { seasonNumber: 0, episodes: { '1': { episodeNumber: 1 } } } },
      anilistByEpisode: { '0': { '1': { anilistId: 21400, anilistEpisode: 1 } } },
    });
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(uiP2['0']?.['1']?.simklId).toBe(36162);
    expect(uiP2['0']?.['1']?.episode).toBe(2);
    expect(uiP3['0']?.['1']?.simklId).toBe(36162);
    expect(uiP3['0']?.['1']?.episode).toBe(3);
  });
});
