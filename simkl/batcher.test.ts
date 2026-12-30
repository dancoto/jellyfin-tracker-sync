import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { appConfig } from '../shared/config';
import { buildSyncPayload, enqueueScrobble, sendSyncPayload } from './batcher';

describe('Simkl Scrobble Batcher & Debouncer', () => {
  let originalConfig: any;
  let fetchMock: any;

  beforeEach(() => {
    originalConfig = JSON.parse(JSON.stringify(appConfig));
    appConfig.simkl.client_id = 'test-client-id';
    appConfig.simkl.app_name = 'test-app';

    fetchMock = mock(() => {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            added: { movies: 1, shows: 1, episodes: 12, statuses: [] },
            not_found: { movies: [], shows: [], episodes: [] },
          }),
        ),
      );
    });
    global.fetch = fetchMock as any;
  });

  afterEach(() => {
    Object.assign(appConfig, originalConfig);
    mock.restore();
  });

  test('buildSyncPayload should group 12 episodes of the same anime season using TVDB fallback into 1 show entry', () => {
    const items = Array.from({ length: 12 }, (_, i) => ({
      kind: 'anime_episode' as const,
      tvdbId: '267440',
      episodeNumber: i + 1,
      isSpecial: false,
      seriesName: 'Attack on Titan',
      episodeName: `Episode ${i + 1}`,
    }));

    const { payload } = buildSyncPayload(items);

    expect(payload.movies).toBeUndefined();
    expect(payload.shows).toBeDefined();
    expect(payload.shows?.length).toBe(1);

    const show = payload.shows![0]!;
    expect(show.ids.tvdb).toBe('267440');
    expect(show.seasons.length).toBe(1);
    expect(show.seasons[0]!.number).toBe(1);
    expect(show.seasons[0]!.episodes.length).toBe(12);
    expect(show.seasons[0]!.episodes.map((e) => e.number)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
  });

  test('buildSyncPayload should group standard TV show episodes and movies together', () => {
    const items: any[] = [
      {
        kind: 'standard_episode',
        seriesName: 'Breaking Bad',
        seasonNumber: 1,
        episodeNumber: 1,
        ids: { tvdb: '81189' },
        episodeName: 'Pilot',
      },
      {
        kind: 'standard_episode',
        seriesName: 'Breaking Bad',
        seasonNumber: 1,
        episodeNumber: 2,
        ids: { tvdb: '81189' },
        episodeName: 'Cat in the Bag...',
      },
      {
        kind: 'standard_movie',
        name: 'Inception',
        ids: { tmdb: '27205' },
      },
    ];

    const { payload } = buildSyncPayload(items);

    expect(payload.shows?.length).toBe(1);
    expect(payload.shows![0]!.ids.tvdb).toBe('81189');
    expect(payload.shows![0]!.seasons[0]!.episodes.length).toBe(2);

    expect(payload.movies?.length).toBe(1);
    expect(payload.movies![0]!.title).toBe('Inception');
    expect(payload.movies![0]!.ids.tmdb).toBe('27205');
  });

  test('enqueueScrobble should debounce multiple rapid calls into 1 single POST request', async () => {
    const username = 'binge-user';
    const token = 'token-123';

    // Send 10 rapid episodes with 50ms debounce
    for (let i = 1; i <= 10; i++) {
      enqueueScrobble(
        username,
        token,
        {
          kind: 'anime_episode',
          tvdbId: '267440',
          episodeNumber: i,
          isSpecial: false,
        },
        { debounceMs: 50 },
      );
    }

    // Immediately after queueing, fetch should not have fired yet
    expect(fetchMock).toHaveBeenCalledTimes(0);

    // Wait 100ms for debounce timer to fire
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Exactly 1 request should have been made for all 10 episodes!
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, options] = fetchMock.mock.calls[0];
    expect(url.toString()).toContain('api.simkl.com/sync/history');

    const sentBody = JSON.parse(options.body);
    expect(sentBody.shows.length).toBe(1);
    expect(sentBody.shows[0].seasons[0].episodes.length).toBe(10);
  });

  test('sendSyncPayload should retry when Simkl returns 400 RATE_LIMIT and succeed', async () => {
    let callCount = 0;
    fetchMock = mock(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'RATE_LIMIT', message: 'Rate limit' }), {
            status: 400,
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            added: { movies: 0, shows: 1, episodes: 1, statuses: [] },
            not_found: { movies: [], shows: [], episodes: [] },
          }),
        ),
      );
    });
    global.fetch = fetchMock as any;

    const result = await sendSyncPayload(
      { shows: [{ ids: { tvdb: '123' }, seasons: [{ number: 1, episodes: [{ number: 1 }] }] }] },
      'test-token',
      new Map(),
      3,
    );

    expect(result.success).toBe(true);
    expect(result.addedCount).toBe(2);
    expect(callCount).toBe(2);
  });

  test('buildSyncPayload should route anime with anilistId to payload.anime with flat episodes', () => {
    const items = [
      {
        kind: 'anime_episode' as const,
        anilistId: 7740,
        anilistEpisode: 2,
        episodeNumber: 2,
        seasonNumber: 1,
        isSpecial: false,
        seriesName: "Queen's Blade 2",
        episodeName: 'Episode 2',
        tvdbId: '87491',
      },
    ];

    const { payload, notFoundMap } = buildSyncPayload(items);

    expect(payload.anime).toBeDefined();
    expect(payload.anime?.length).toBe(1);
    expect(payload.shows).toBeUndefined();

    const animeEntry = payload.anime![0]!;
    expect(animeEntry.ids.anilist).toBe('7740');
    expect(animeEntry.ids.tvdb).toBeUndefined();
    expect(animeEntry.episodes).toEqual([{ number: 2 }]);

    const meta = notFoundMap.get('7740');
    expect(meta).toBeDefined();
    expect(meta?.isSpecial).toBe(false);
    expect(meta?.isAnime).toBe(true);
  });

  test('buildSyncPayload should exclude anime specials (isSpecial: true or seasonNumber: 0) from Simkl payload', () => {
    const items = [
      {
        kind: 'anime_episode' as const,
        anilistId: 7740,
        anilistEpisode: 1,
        episodeNumber: 1,
        seasonNumber: 0,
        isSpecial: true,
        seriesName: "Queen's Blade Specials",
        episodeName: 'Special 1',
        tvdbId: '87491',
      },
    ];

    const { payload, notFoundMap } = buildSyncPayload(items);

    expect(payload.anime).toBeUndefined();
    expect(payload.shows).toBeUndefined();
    expect(notFoundMap.size).toBe(0);
  });

  test('buildSyncPayload should route anime without anilistId to payload.shows (TVDB fallback)', () => {
    const items = [
      {
        kind: 'anime_episode' as const,
        episodeNumber: 5,
        seasonNumber: 1,
        isSpecial: false,
        seriesName: 'Some Anime',
        episodeName: 'Episode 5',
        tvdbId: '12345',
      },
    ];

    const { payload, notFoundMap } = buildSyncPayload(items);

    expect(payload.anime).toBeUndefined();
    expect(payload.shows).toBeDefined();
    expect(payload.shows?.length).toBe(1);

    const showEntry = payload.shows![0]!;
    expect(showEntry.ids.tvdb).toBe('12345');
    expect(showEntry.seasons[0]!.number).toBe(1);
    expect(showEntry.seasons[0]!.episodes).toEqual([{ number: 5 }]);

    const meta = notFoundMap.get('12345');
    expect(meta).toBeDefined();
    expect(meta?.isSpecial).toBe(false);
  });

  test('sendSyncPayload should suppress apprise alert for non-anime specials, but notify for anime specials and regular episodes', async () => {
    appConfig.apprise = { url: 'http://apprise.test/notify/apprise', tag: 'mapping' };
    const appriseBodies: Array<{ title: string; body: string }> = [];

    fetchMock = mock((url: string | URL, init?: RequestInit) => {
      const u = url.toString();
      if (u.includes('api.simkl.com')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              added: { movies: 0, shows: 0, episodes: 0 },
              not_found: {
                shows: [
                  { ids: { tvdb: '1111' }, title: 'Standard TV Special' },
                  { ids: { simkl: 45018 }, title: 'Queen Blade Special' },
                ],
                episodes: [{ ids: { anilist: '9999' }, title: 'Regular Show' }],
              },
            }),
          ),
        );
      }
      if (u.includes('apprise.test')) {
        appriseBodies.push(JSON.parse(String(init?.body ?? '{}')));
        return Promise.resolve(new Response(JSON.stringify({ ok: true })));
      }
      return Promise.resolve(new Response('ok'));
    });
    global.fetch = fetchMock as any;

    const notFoundMap = new Map();
    notFoundMap.set('1111', {
      id: '1111',
      title: 'Breaking Bad - Making Of',
      link: 'https://simkl.com/search/?q=Breaking%20Bad',
      mediaType: 'series',
      isAnime: false,
      isSpecial: true,
    });
    notFoundMap.set('45018', {
      id: '45018',
      title: 'Queen Blade Special',
      link: 'https://simkl.com/anime/45018',
      mediaType: 'anime special',
      isAnime: true,
      isSpecial: true,
      simklId: 45018,
    });
    notFoundMap.set('9999', {
      id: '9999',
      title: 'Regular Anime Ep 1',
      link: 'https://anilist.co/anime/9999',
      mediaType: 'anime series',
      isAnime: true,
      isSpecial: false,
    });

    await sendSyncPayload(
      {
        shows: [{ ids: { tvdb: '1111' }, seasons: [{ number: 0, episodes: [{ number: 1 }] }] }],
        anime: [
          { ids: { simkl: 45018 }, episodes: [{ number: 1 }] },
          { ids: { anilist: '9999' }, episodes: [{ number: 1 }] },
        ],
      },
      'test-token',
      notFoundMap,
    );

    // Anime special (45018) and regular episode (9999) should notify; non-anime special (1111) stays suppressed
    expect(appriseBodies.length).toBe(2);
    expect(appriseBodies.map((b) => b.title)).toEqual([
      'Failed to update Simkl for anime special',
      'Failed to update Simkl for anime series',
    ]);
  });

  test('buildSyncPayload should send clean integer ids.simkl for direct Simkl matches (regular, Bucket 1 OVA, Bucket 2 inline S0, and movies)', () => {
    const { payload } = buildSyncPayload([
      {
        kind: 'anime_episode',
        simklId: 931899,
        simklSeason: 1,
        simklEpisode: 1,
        episodeNumber: 13,
        seasonNumber: 3,
        isSpecial: false,
        seriesName: 'Attack on Titan',
        tvdbId: '267440',
      },
      {
        kind: 'anime_episode',
        simklId: 38688,
        simklSeason: 1,
        simklEpisode: 1,
        episodeNumber: 1,
        seasonNumber: 0,
        isSpecial: true,
        seriesName: 'Attack on Titan',
        tvdbId: '267440',
      },
      {
        kind: 'anime_episode',
        simklId: 39687,
        simklSeason: 0,
        simklEpisode: 1,
        episodeNumber: 1,
        seasonNumber: 0,
        isSpecial: true,
        seriesName: 'Attack on Titan',
        tmdbId: '1429',
      },
      {
        kind: 'anime_movie',
        simklId: 436948,
        simklMediaType: 'anime',
        name: 'A Silent Voice',
        tmdbId: '378064',
      },
      {
        kind: 'anime_movie',
        simklId: 49394,
        simklMediaType: 'anime',
        simklEpisode: 2,
        name: 'AOT: Wings of Freedom',
        tmdbId: '330081',
      },
      {
        kind: 'anime_movie',
        simklId: 472214,
        simklMediaType: 'movie',
        name: 'Non-Anime Film',
        tmdbId: '27205',
      },
    ]);

    expect(payload.anime).toEqual([
      { ids: { simkl: 931899 }, episodes: [{ number: 1 }] },
      { ids: { simkl: 38688 }, episodes: [{ number: 1 }] },
      { ids: { simkl: 436948 }, episodes: [{ number: 1 }] },
      { ids: { simkl: 49394 }, episodes: [{ number: 2 }] },
    ]);
    expect(payload.shows).toEqual([
      { ids: { simkl: 39687 }, seasons: [{ number: 0, episodes: [{ number: 1 }] }] },
    ]);
    expect(payload.movies).toEqual([
      { ids: { simkl: 472214 }, status: 'completed' },
    ]);
  });

  test('buildSyncPayload should set use_tvdb_anime_seasons for TVDB shows and use_tmdb_seasons for TMDB-only shows', () => {
    const { payload } = buildSyncPayload([
      {
        kind: 'standard_episode',
        seriesName: 'Attack on Titan',
        seasonNumber: 2,
        episodeNumber: 4,
        ids: { tvdb: '267440', tmdb: '1429' },
      },
      {
        kind: 'standard_episode',
        seriesName: 'TMDB Only Show',
        seasonNumber: 1,
        episodeNumber: 3,
        ids: { tmdb: '99999' },
      },
    ]);

    expect(payload.shows?.[0]?.use_tvdb_anime_seasons).toBe(true);
    expect(payload.shows?.[0]?.use_tmdb_seasons).toBeUndefined();
    expect(payload.shows?.[1]?.use_tvdb_anime_seasons).toBeUndefined();
    expect(payload.shows?.[1]?.use_tmdb_seasons).toBe(true);
  });

  test('sendSyncPayload should use hyphenated app-name/app-version and retry once via TVDB fallback on not_found', async () => {
    const postedBodies: any[] = [];
    fetchMock = mock((urlInput: string | URL, opts?: any) => {
      const url = new URL(urlInput.toString());
      expect(url.searchParams.get('app-name')).toBe('test-app');
      expect(url.searchParams.get('app-version')).toBe('2.0');

      const body = JSON.parse(opts.body);
      postedBodies.push(body);

      if (postedBodies.length === 1) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              added: { movies: 0, shows: 0, episodes: 0, statuses: [] },
              not_found: {
                movies: [],
                shows: [{ ids: { simkl: 999999 } }],
                episodes: [],
              },
            }),
          ),
        );
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            added: { movies: 0, shows: 1, episodes: 1, statuses: [] },
            not_found: { movies: [], shows: [], episodes: [] },
          }),
        ),
      );
    });
    global.fetch = fetchMock as any;

    const { payload, notFoundMap } = buildSyncPayload([
      {
        kind: 'anime_episode',
        simklId: 999999,
        simklSeason: 1,
        simklEpisode: 1,
        episodeNumber: 4,
        seasonNumber: 2,
        isSpecial: false,
        seriesName: 'Attack on Titan',
        tvdbId: '267440',
      },
    ]);

    const result = await sendSyncPayload(payload, 'test-token', notFoundMap, 1);

    expect(result.success).toBe(true);
    expect(result.notFoundCount).toBe(0);
    expect(postedBodies.length).toBe(2);
    expect(postedBodies[0].anime[0].ids).toEqual({ simkl: 999999 });
    expect(postedBodies[1].shows[0].ids.tvdb).toBe('267440');
    expect(postedBodies[1].shows[0].use_tvdb_anime_seasons).toBe(true);
    expect(postedBodies[1].shows[0].seasons[0].number).toBe(2);
    expect(postedBodies[1].shows[0].seasons[0].episodes[0].number).toBe(4);
  });

  test('sendSyncPayload should NOT retry on HTTP 429 daily user_limit_exceeded', async () => {
    let callCount = 0;
    fetchMock = mock(() => {
      callCount++;
      return Promise.resolve(
        new Response(
          JSON.stringify({
            error: 'user_limit_exceeded',
            code: 429,
            message: 'Daily limit reached',
          }),
          { status: 429, headers: { 'retry-after': '14400' } },
        ),
      );
    });
    global.fetch = fetchMock as any;

    const result = await sendSyncPayload(
      { anime: [{ ids: { simkl: 39687 }, episodes: [{ number: 1 }] }] },
      'test-token',
      new Map(),
      3,
    );

    expect(result.success).toBe(false);
    expect(callCount).toBe(1);
  });
});
