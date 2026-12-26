import { existsSync, unlinkSync } from 'node:fs';
import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { AniBridgeIndex, defaultAnimeResolver } from '../anime';
import { handleWebhook } from '../main';
import { loadCatalog, syncMediaServerCatalog, syncMediaServerSeries } from '../overrides/catalog';
import {
  clearSeriesSyncQueue,
  flushAllPendingSeriesSync,
  getPendingSeriesSyncCount,
  resetSeriesSyncRunner,
  setSeriesSyncRunner,
} from '../overrides/series-debouncer';
import { appConfig, getMediaServerConfig, validateConfig } from '../shared/config';
import {
  buildEmbyUrl,
  defaultEmbyClient,
  isEmbyWebhookPayload,
  normalizeEmbyWebhook,
  normalizeWebhookPayload,
  parseWebhookRequest,
} from './index';

describe('Emby Media Server Adapter', () => {
  describe('buildEmbyUrl', () => {
    test('appends /emby prefix when missing and attaches search params', () => {
      expect(buildEmbyUrl('http://emby.local:8096', '/Library/VirtualFolders')).toBe(
        'http://emby.local:8096/emby/Library/VirtualFolders',
      );
      expect(
        buildEmbyUrl('http://emby.local:8096/', '/Items', { ids: '123', fields: 'ProviderIds' }),
      ).toBe('http://emby.local:8096/emby/Items?ids=123&fields=ProviderIds');
    });

    test('preserves existing /emby suffix without doubling it', () => {
      expect(buildEmbyUrl('https://media.example.com/emby', '/Users')).toBe(
        'https://media.example.com/emby/Users',
      );
      expect(buildEmbyUrl('https://media.example.com/emby/', '/Items')).toBe(
        'https://media.example.com/emby/Items',
      );
    });

    test('preserves reverse proxy subpath prefixes', () => {
      expect(buildEmbyUrl('https://example.com/media', '/Users')).toBe(
        'https://example.com/media/emby/Users',
      );
      expect(buildEmbyUrl('https://example.com/media/emby', '/Users')).toBe(
        'https://example.com/media/emby/Users',
      );
    });
  });

  describe('normalizeEmbyWebhook', () => {
    test('normalizes playback.stop for an Episode with PlaybackInfo and Item', () => {
      const payload = {
        Event: 'playback.stop',
        User: { Name: 'alice', Id: 'u-1' },
        PlaybackInfo: {
          PlayedToCompletion: true,
          PositionTicks: 13500000000,
        },
        Item: {
          Id: '311826',
          Name: 'To You, in 2000 Years',
          Type: 'Episode',
          SeriesName: 'Attack on Titan',
          SeriesId: '311817',
          ParentIndexNumber: 1,
          IndexNumber: 1,
          ProductionYear: 2013,
          RunTimeTicks: 14400000000,
          Path: '/media/Anime/Attack on Titan/S01E01.mkv',
          ProviderIds: { Tvdb: '4450001' },
        },
      };

      const event = normalizeEmbyWebhook(payload);
      expect(event.serverType).toBe('emby');
      expect(event.notificationType).toBe('PlaybackStop');
      expect(event.username).toBe('alice');
      expect(event.itemType).toBe('Episode');
      expect(event.itemId).toBe('311826');
      expect(event.name).toBe('To You, in 2000 Years');
      expect(event.seriesName).toBe('Attack on Titan');
      expect(event.seriesId).toBe('311817');
      expect(event.seasonNumber).toBe(1);
      expect(event.episodeNumber).toBe(1);
      expect(event.year).toBe(2013);
      expect(event.isCompleted).toBe(true);
      expect(event.progressPercentage).toBeCloseTo(93.75, 1);
      expect(event.providerIds.tvdb).toBe('4450001');
    });

    test('marks playback.stop incomplete when below 80% and PlayedToCompletion is false', () => {
      const event = normalizeEmbyWebhook({
        Event: 'playback.stop',
        User: { Name: 'alice' },
        PlaybackInfo: {
          PlayedToCompletion: false,
          PositionTicks: 3000,
        },
        Item: {
          Id: '100',
          Name: 'Pilot',
          Type: 'Episode',
          RunTimeTicks: 10000,
        },
      });
      expect(event.progressPercentage).toBe(30);
      expect(event.isCompleted).toBe(false);
    });

    test('handles multi-episode IndexNumberEnd', () => {
      const event = normalizeEmbyWebhook({
        Event: 'playback.stop',
        User: { Name: 'alice' },
        PlaybackInfo: { PlayedToCompletion: true },
        Item: {
          Id: '101',
          Name: 'Parts 1-2',
          Type: 'Episode',
          SeriesId: '99',
          ParentIndexNumber: 1,
          IndexNumber: 1,
          IndexNumberEnd: 2,
        },
      });
      expect(event.episodeNumber).toBe(1);
      expect(event.episodeNumberEnd).toBe(2);
      expect(event.isCompleted).toBe(true);
    });

    test('handles playback.scrobble and item.markplayed as completed', () => {
      const scrobble = normalizeEmbyWebhook({
        Event: 'playback.scrobble',
        User: { Name: 'bob' },
        Item: { Id: '200', Name: 'The Matrix', Type: 'Movie', ProviderIds: { Tmdb: '603' } },
      });
      expect(scrobble.notificationType).toBe('PlaybackStop');
      expect(scrobble.isCompleted).toBe(true);
      expect(scrobble.progressPercentage).toBe(100);

      const markPlayed = normalizeEmbyWebhook({
        Event: 'item.markplayed',
        User: { Name: 'bob' },
        Item: { Id: '200', Name: 'The Matrix', Type: 'Movie', ProviderIds: { Tmdb: '603' } },
      });
      expect(markPlayed.notificationType).toBe('UserDataSaved');
      expect(markPlayed.isCompleted).toBe(true);
    });

    test('never marks pause, unpause, start, or markunplayed as completed even at 95% progress', () => {
      for (const evt of ['playback.start', 'playback.pause', 'playback.unpause', 'item.markunplayed']) {
        const normalized = normalizeEmbyWebhook({
          Event: evt,
          User: { Name: 'bob' },
          PlaybackInfo: { PositionTicks: 9500 },
          Item: { Id: '200', Name: 'Ep 1', Type: 'Episode', RunTimeTicks: 10000 },
        });
        expect(normalized.isCompleted).toBe(false);
      }
    });

    test('maps library.new to ItemAdded and infers Episode when Type is omitted but SeriesId exists', () => {
      const event = normalizeEmbyWebhook({
        Event: 'library.new',
        Item: {
          Id: '311826',
          Name: 'S01E01 - Pilot',
          SeriesName: 'New Anime',
          SeriesId: '311817',
          Path: '/media/Anime/New Anime/Season 01/S01E01.mkv',
        },
      });
      expect(event.notificationType).toBe('ItemAdded');
      expect(event.itemType).toBe('Episode');
      expect(event.seriesId).toBe('311817');
      expect(event.seriesName).toBe('New Anime');
      expect(event.isCompleted).toBe(false);
    });
  });

  describe('parseWebhookRequest & payload detection', () => {
    test('parses Emby multipart/form-data webhook with JSON in "data" field', async () => {
      const form = new FormData();
      form.append(
        'data',
        JSON.stringify({
          Event: 'playback.stop',
          User: { Name: 'emby-user' },
          Item: { Id: '55', Name: 'Spirited Away', Type: 'Movie' },
        }),
      );
      const req = new Request('http://localhost:3000/webhook/emby', {
        method: 'POST',
        body: form,
      });

      const parsed = await parseWebhookRequest(req);
      expect(parsed.isMultipart).toBe(true);
      expect(isEmbyWebhookPayload(parsed.payload)).toBe(true);
      const normalized = normalizeWebhookPayload(parsed.payload);
      expect(normalized.serverType).toBe('emby');
      expect(normalized.username).toBe('emby-user');
      expect(normalized.name).toBe('Spirited Away');
    });

    test('throws descriptive error when multipart request is missing data field', async () => {
      const form = new FormData();
      form.append('other', 'value');
      const req = new Request('http://localhost:3000/webhook/emby', {
        method: 'POST',
        body: form,
      });
      await expect(parseWebhookRequest(req)).rejects.toThrow('data');
    });

    test('parses application/json webhook and auto-detects Jellyfin vs Emby', async () => {
      const embyReq = new Request('http://localhost:3000/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ Event: 'playback.start', User: { Name: 'alice' }, Item: { Type: 'Movie' } }),
      });
      const embyParsed = await parseWebhookRequest(embyReq);
      expect(embyParsed.isMultipart).toBe(false);
      expect(normalizeWebhookPayload(embyParsed.payload).serverType).toBe('emby');

      const jfReq = new Request('http://localhost:3000/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ NotificationType: 'PlaybackStart', NotificationUsername: 'alice' }),
      });
      const jfParsed = await parseWebhookRequest(jfReq);
      expect(normalizeWebhookPayload(jfParsed.payload).serverType).toBe('jellyfin');
    });
  });

  describe('Config validation & resolution', () => {
    test('resolves [media_server] > [emby] > [jellyfin]', () => {
      const baseSimkl = { app_name: 'app', client_id: 'cid', users: {} };

      const onlyEmby: any = {
        emby: { url: 'http://emby:8096', token: 'emby-key' },
        simkl: baseSimkl,
      };
      validateConfig(onlyEmby);
      expect(getMediaServerConfig(onlyEmby)).toEqual({
        type: 'emby',
        url: 'http://emby:8096',
        token: 'emby-key',
      });

      const canonicalMediaServer: any = {
        media_server: { type: 'emby', url: 'http://emby2:8096', token: 'emby-key-2' },
        jellyfin: { url: 'http://jf:8096', token: 'jf-key' },
        simkl: baseSimkl,
      };
      validateConfig(canonicalMediaServer);
      expect(getMediaServerConfig(canonicalMediaServer)?.type).toBe('emby');
      expect(getMediaServerConfig(canonicalMediaServer)?.url).toBe('http://emby2:8096');
    });

    test('rejects invalid media_server.type', () => {
      const badConfig: any = {
        media_server: { type: 'plex', url: 'http://plex:32400', token: 'tok' },
        simkl: { app_name: 'app', client_id: 'cid', users: {} },
      };
      expect(() => validateConfig(badConfig)).toThrow('media_server');
    });
  });

  describe('EmbyClient, Webhook Pipeline & Catalog Sync Integration', () => {
    let originalConfig: any;
    let originalFetch: typeof globalThis.fetch;
    let tempCatalogPath: string;
    let fetchMock: any;

    beforeEach(() => {
      clearSeriesSyncQueue();
      defaultEmbyClient.clearCache();
      originalConfig = JSON.parse(JSON.stringify(appConfig));
      originalFetch = globalThis.fetch;
      tempCatalogPath = `/tmp/test-emby-catalog-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;

      appConfig.jellyfin = undefined;
      appConfig.media_server = undefined;
      appConfig.emby = {
        url: 'http://emby-mock:8096',
        token: 'mock-emby-key',
        anime_libraries: ['Anime'],
        private_anime_libraries: ['Private Anime'],
        continuous_sync: { enabled: true, debounce_ms: 10 },
      };
      appConfig.simkl = {
        app_name: 'mock-simkl-app',
        client_id: 'mock-simkl-client-id',
        users: { 'emby-user': 'mock-simkl-token' },
      };

      const testAniBridge = AniBridgeIndex.parse({
        'anidb:9541:R': {
          'tvdb_show:267440:s1': { '1-25': '1-25' },
          'anilist:16498': { '1-25': '1-25' },
        },
      });
      defaultAnimeResolver.setIndices(testAniBridge);

      fetchMock = mock((urlInput: string | URL, init?: RequestInit) => {
        const url = urlInput.toString();

        if (url.includes('/emby/Users')) {
          return Promise.resolve(
            new Response(JSON.stringify([{ Id: 'emby-u1', Name: 'emby-user' }])),
          );
        }

        if (url.includes('/emby/Library/VirtualFolders')) {
          return Promise.resolve(
            new Response(
              JSON.stringify([
                { Name: 'Anime', Id: 'emby-folder-anime' },
                { Name: 'Movies', Guid: 'emby-folder-movies' },
              ]),
            ),
          );
        }

        if (url.includes('/emby/Items/311817/Ancestors')) {
          return Promise.resolve(
            new Response(
              JSON.stringify([
                { Name: 'Attack on Titan', Type: 'Series' },
                { Name: 'Anime', Type: 'CollectionFolder' },
              ]),
            ),
          );
        }

        if (url.includes('/emby/Items') && url.includes('ids=311817')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                Items: [
                  {
                    Id: '311817',
                    Name: 'Attack on Titan',
                    Type: 'Series',
                    ProviderIds: { Tvdb: '267440', Tmdb: '1429' },
                  },
                ],
              }),
            ),
          );
        }

        if (url.includes('/emby/Items') && url.includes('includeItemTypes=Series')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                Items: [
                  {
                    Id: '311817',
                    Name: 'Attack on Titan',
                    ProviderIds: { Tvdb: '267440', Tmdb: '1429' },
                  },
                ],
              }),
            ),
          );
        }

        if (url.includes('/emby/Items') && url.includes('includeItemTypes=Episode')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                Items: [
                  {
                    Id: '311826',
                    SeriesId: '311817',
                    ParentIndexNumber: 1,
                    IndexNumber: 1,
                    Name: 'To You, in 2000 Years',
                    LocationType: 'FileSystem',
                    Path: '/media/Anime/Attack on Titan/S01E01.mkv',
                    ProviderIds: { Tvdb: '4450001' },
                  },
                ],
              }),
            ),
          );
        }

        if (url.includes('/emby/Items') && url.includes('includeItemTypes=Movie')) {
          return Promise.resolve(new Response(JSON.stringify({ Items: [] })));
        }

        if (url.includes('api.simkl.com/sync/history')) {
          const body = JSON.parse(String(init?.body || '{}'));
          return Promise.resolve(
            new Response(
              JSON.stringify({
                added: {
                  anime: 1,
                  episodes: 1,
                  statuses: [{ request: { ids: body.anime?.[0]?.ids, type: 'show' } }],
                },
                not_found: { movies: [], shows: [], anime: [], episodes: [] },
              }),
            ),
          );
        }

        return Promise.resolve(new Response('{}'));
      });

      globalThis.fetch = fetchMock;
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
      clearSeriesSyncQueue();
      resetSeriesSyncRunner();
      defaultEmbyClient.clearCache();
      Object.assign(appConfig, originalConfig);
      if (existsSync(tempCatalogPath)) {
        unlinkSync(tempCatalogPath);
      }
      mock.restore();
    });

    afterAll(async () => {
      defaultAnimeResolver.reset();
      await defaultAnimeResolver.initialize();
    });

    test('EmbyClient sends X-Emby-Token header and uses /emby prefix', async () => {
      const users = await defaultEmbyClient.getUsers();
      expect(users).toEqual([{ id: 'emby-u1', name: 'emby-user' }]);

      const [calledUrl, init] = fetchMock.mock.calls[0];
      expect(calledUrl).toBe('http://emby-mock:8096/emby/Users');
      expect((init.headers as Headers).get('X-Emby-Token')).toBe('mock-emby-key');
      expect((init.headers as Headers).get('Authorization')).toBeNull();
    });

    test('EmbyClient does NOT call unsupported /Items/{id} fallback on missing ProviderIds', async () => {
      globalThis.fetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({ Items: [{ Id: '999' }] }))),
      ) as any;

      const res = await defaultEmbyClient.getSeriesProviderIds('999');
      expect(res).toBeNull();
      expect((globalThis.fetch as any).mock.calls.length).toBe(1);
      expect((globalThis.fetch as any).mock.calls[0][0]).toContain('/emby/Items?ids=999');
    });

    test('handleWebhook processes Emby playback.stop end-to-end with Ancestors + ProviderIds lookup', async () => {
      await handleWebhook(
        {
          Event: 'playback.stop',
          User: { Name: 'emby-user', Id: 'emby-u1' },
          PlaybackInfo: { PlayedToCompletion: true, PositionTicks: 9000 },
          Item: {
            Id: '311826',
            Name: 'To You, in 2000 Years',
            Type: 'Episode',
            SeriesName: 'Attack on Titan',
            SeriesId: '311817',
            ParentIndexNumber: 1,
            IndexNumber: 1,
            RunTimeTicks: 10000,
          },
        },
        { source: 'emby', debounceMs: 0 },
      );

      const urls = fetchMock.mock.calls.map((c: any) => String(c[0]));
      expect(urls).toContain('http://emby-mock:8096/emby/Items/311817/Ancestors');
      expect(urls.some((u: string) => u.includes('/emby/Items?ids=311817'))).toBe(true);

      const simklCall = fetchMock.mock.calls.find((c: any) =>
        String(c[0]).includes('api.simkl.com/sync/history'),
      );
      expect(simklCall).toBeDefined();
      const simklBody = JSON.parse(simklCall[1].body);
      expect(simklBody.anime[0].ids.anilist).toBe('16498');
      expect(simklBody.anime[0].episodes[0].number).toBe(1);
    });

    test('handleWebhook acknowledges system.notificationtest cleanly without API calls or user token', async () => {
      await handleWebhook(
        {
          Event: 'system.notificationtest',
          Title: 'Test Notification',
        },
        { source: 'emby' },
      );

      expect(fetchMock).not.toHaveBeenCalled();
    });

    test('handleWebhook queues continuous series sync on Emby library.deleted event without user token', async () => {
      const syncRunnerMock = mock(async (tvdbId: string) => ({
        tvdbId,
        title: 'Attack on Titan',
        deleted: false,
        totalEpisodes: 0,
        prunedOverridesCount: 1,
      }));
      setSeriesSyncRunner(syncRunnerMock);

      await handleWebhook(
        {
          Event: 'library.deleted',
          Item: {
            Id: '311826',
            Name: 'S01E01 - To You, in 2000 Years',
            SeriesName: 'Attack on Titan',
            SeriesId: '311817',
          },
        },
        { source: 'emby', debounceMs: 500 },
      );

      expect(getPendingSeriesSyncCount()).toBe(1);
      await flushAllPendingSeriesSync();
      expect(syncRunnerMock).toHaveBeenCalledTimes(1);
      expect(syncRunnerMock.mock.calls[0]?.[0]).toBe('267440');
    });

    test('handleWebhook queues continuous series sync on Emby library.new event', async () => {
      const syncRunnerMock = mock(async (tvdbId: string) => ({
        tvdbId,
        title: 'Attack on Titan',
        deleted: false,
        totalEpisodes: 1,
        prunedOverridesCount: 0,
      }));
      setSeriesSyncRunner(syncRunnerMock);

      await handleWebhook(
        {
          Event: 'library.new',
          Item: {
            Id: '311826',
            Name: 'S01E01 - To You, in 2000 Years',
            SeriesName: 'Attack on Titan',
            SeriesId: '311817',
          },
        },
        { source: 'emby', debounceMs: 500 },
      );

      expect(getPendingSeriesSyncCount()).toBe(1);
      await flushAllPendingSeriesSync();
      expect(syncRunnerMock).toHaveBeenCalledTimes(1);
      expect(syncRunnerMock.mock.calls[0]?.[0]).toBe('267440');
    });

    test('syncMediaServerCatalog and syncMediaServerSeries scan Emby libraries', async () => {
      const summary = await syncMediaServerCatalog({
        customCatalogPath: tempCatalogPath,
      });

      expect(summary.librariesScanned).toEqual(['Anime']);
      expect(summary.catalogShowsCount).toBe(1);
      expect(summary.catalogEpisodesCount).toBe(1);

      const loaded = loadCatalog(tempCatalogPath);
      expect(loaded.shows['267440']?.title).toBe('Attack on Titan');
      expect(loaded.shows['267440']?.jellyfinSeriesId).toBe('311817');
      expect(loaded.shows['267440']?.seasons['1']?.episodes['1']?.name).toBe(
        'To You, in 2000 Years',
      );

      const seriesSummary = await syncMediaServerSeries('267440', {
        customCatalogPath: tempCatalogPath,
      });
      expect(seriesSummary.deleted).toBe(false);
      expect(seriesSummary.totalEpisodes).toBe(1);
    });
  });
});
