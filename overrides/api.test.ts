import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import {
  handleGetOverrides,
  handleImportOverrides,
  handleRetireRedundantOverrides,
  handleSaveOverrides,
  handleSyncCatalog,
  handleSyncSeries,
  mergeOrphanedOverridesIntoCatalog,
} from './api';

describe('Overrides Web Endpoints', () => {
  test('Single Page Application index should exist with app mount element', async () => {
    const publicIndex = Bun.file(path.join(import.meta.dir, '..', 'public', 'index.html'));
    expect(await publicIndex.exists()).toBe(true);
    const html = await publicIndex.text();
    expect(html).toContain('<app-root></app-root>');
    expect(html).toContain('Jellyfin Tracker Sync');
  });

  test('handleGetOverrides should return 200 with overrides, catalog, filePath, and official mappings', async () => {
    const res = await handleGetOverrides();
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      filePath?: string;
      catalog?: any;
      overrides?: any;
      official?: any;
    };
    expect(data.filePath).toBeDefined();
    expect(data.catalog).toBeDefined();
    expect(data.overrides).toBeDefined();
    expect(data.official).toBeDefined();

    // Verify official movie mapping resolution (e.g. Your Name. TVDB 197 -> AniList 21519)
    if (data.catalog?.['197']) {
      expect(data.official?.['197']?.['0']?.['1']?.anilistId).toBe(21519);
    }

    // Verify that deleted specials (e.g. Bikini Warriors S0E2) are not resurrected into catalog
    if (data.catalog?.['295897']) {
      expect(data.catalog['295897'].seasons?.['0']?.episodes?.['2']).toBeUndefined();
    }
  });

  test('handleSaveOverrides should reject missing body parameters with 400', async () => {
    const req = new Request('http://localhost:3000/api/overrides', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const res = await handleSaveOverrides(req);
    expect(res.status).toBe(400);
  });

  test('handleSyncCatalog and handleImportOverrides should handle sync request', async () => {
    const tempCatalogPath = `/tmp/test-api-sync-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
    try {
      const req = new Request('http://localhost:3000/api/catalog/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customCatalogPath: tempCatalogPath }),
      });
      const res = await handleSyncCatalog(req);
      // Might succeed or fail depending on Jellyfin connectivity in mock, but should return a valid JSON response
      expect([200, 500]).toContain(res.status);
      const data = (await res.json()) as any;
      expect(data).toBeDefined();

      const legacyReq = new Request('http://localhost:3000/api/catalog/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customCatalogPath: tempCatalogPath }),
      });
      const legacyRes = await handleImportOverrides(legacyReq);
      expect([200, 500]).toContain(legacyRes.status);
    } finally {
      if (existsSync(tempCatalogPath)) {
        unlinkSync(tempCatalogPath);
      }
    }
  });

  test('handleRetireRedundantOverrides should retire matching overrides and return summary', async () => {
    const tempOverridesPath = `/tmp/test-api-retire-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;

    // 457471: Yowayowa Sensei S1E1 matches official AniBridge (185211 ep 1)
    // 82310: Princess Lover! S0E1 diverges (8231 vs official 7468)
    const testOverrides = {
      '457471': {
        title: 'Yowayowa Sensei',
        seasons: {
          '1': {
            episodes: {
              '1': { name: 'Episode 1', anilistId: 185211, anilistEpisode: 1 },
            },
          },
        },
      },
      '82310': {
        title: 'Princess Lover!',
        seasons: {
          '0': {
            episodes: {
              '1': { name: 'OVA 1', anilistId: 8231, anilistEpisode: 1 },
            },
          },
        },
      },
    };

    writeFileSync(tempOverridesPath, JSON.stringify(testOverrides, null, 2), 'utf-8');

    const mockResolver: any = {
      isInitialized: () => true,
      initialize: async () => {},
      resolveOfficialEpisode: (series: any, _seasonNumber: number, episodeNumber: number) => {
        if (series.tvdbId === '457471') {
          return {
            anilist: { mediaId: 185211, episodeNumber },
            source: 'anibridge',
          };
        }
        if (series.tvdbId === '82310') {
          return {
            anilist: { mediaId: 7468, episodeNumber },
            source: 'anibridge',
          };
        }
        return null;
      },
    };

    try {
      const req = new Request('http://localhost:3000/api/overrides/retire-redundant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customOverridesPath: tempOverridesPath }),
      });

      const res = await handleRetireRedundantOverrides(req, mockResolver);
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        success: boolean;
        summary: {
          retiredCount: number;
          affectedShowsCount: number;
          affectedShowTitles: string[];
          backupPath?: string;
          details: any[];
        };
      };

      expect(data.success).toBe(true);
      expect(data.summary.retiredCount).toBe(1);
      expect(data.summary.affectedShowsCount).toBe(1);
      expect(data.summary.affectedShowTitles).toContain('Yowayowa Sensei');

      // Verify file on disk
      const updated = JSON.parse(readFileSync(tempOverridesPath, 'utf-8'));
      expect(updated['457471']).toBeUndefined();
      expect(updated['82310']).toBeDefined();

      if (data.summary.backupPath && existsSync(data.summary.backupPath)) {
        unlinkSync(data.summary.backupPath);
      }
    } finally {
      if (existsSync(tempOverridesPath)) {
        unlinkSync(tempOverridesPath);
      }
    }
  });

  test('mergeOrphanedOverridesIntoCatalog preserves isPrivate via TMDB, title, or explicit flag', () => {
    const catalogShows: any = {
      'tmdb-87902': {
        tvdbId: 'tmdb-87902',
        title: 'Cool Devices',
        tmdbId: '87902',
        isPrivate: true,
        libraryName: 'Other Anime',
        seasons: {},
      },
      '446308': {
        tvdbId: '446308',
        title: 'Private Show',
        tmdbId: '125566',
        isPrivate: true,
        libraryName: 'Other Anime',
        seasons: {},
      },
    };

    const overrides: any = {
      '469922': {
        title: 'Cool Devices',
        seasons: { '1': { episodes: { '1': { anilistId: 1339 } } } },
      },
      'tmdb-125566': {
        title: 'Different Title',
        seasons: { '1': { episodes: { '1': { anilistId: 5316 } } } },
      },
      '999999': {
        title: 'Offline Private Show',
        isPrivate: true,
        seasons: { '1': { episodes: { '1': { anilistId: 777 } } } },
      },
    };

    mergeOrphanedOverridesIntoCatalog(catalogShows, overrides);

    // Matched by title to private Emby catalog entry
    expect(catalogShows['469922']?.isPrivate).toBe(true);
    expect(catalogShows['469922']?.libraryName).toBe('Other Anime');
    expect(catalogShows['469922']?.tmdbId).toBe('87902');

    // Matched by TMDB ID to private Emby catalog entry
    expect(catalogShows['tmdb-125566']?.isPrivate).toBe(true);
    expect(catalogShows['tmdb-125566']?.libraryName).toBe('Other Anime');

    // Preserved via explicit isPrivate flag even when absent from catalog
    expect(catalogShows['999999']?.isPrivate).toBe(true);
  });

  test('handleSyncSeries should reject missing tvdbId with 400', async () => {
    const req = new Request('http://localhost:3000/api/catalog/sync-series', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const res = await handleSyncSeries(req);
    expect(res.status).toBe(400);
  });

  test('handleSyncSeries should return 200 with summary and official mappings for valid series', async () => {
    const tempCatalogPath = `/tmp/test-api-series-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
    try {
      // 295897 is Bikini Warriors
      const req = new Request('http://localhost:3000/api/catalog/sync-series', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tvdbId: '295897', customCatalogPath: tempCatalogPath }),
      });
      const res = await handleSyncSeries(req);
      expect([200, 500]).toContain(res.status);
      if (res.status === 200) {
        const data = (await res.json()) as any;
        expect(data.success).toBe(true);
        expect(data.summary).toBeDefined();
        expect(data.summary.tvdbId).toBe('295897');
        expect(data.official).toBeDefined();
      }
    } finally {
      if (existsSync(tempCatalogPath)) {
        unlinkSync(tempCatalogPath);
      }
    }
  });
});
