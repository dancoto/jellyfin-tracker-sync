import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AniBridgeIndex } from './anibridge';
import { AnimeListIndex } from './animelist';
import {
  buildMappingDbInProcess,
  ensureMappingDb,
  getMappingDbPath,
  isMappingDbFresh,
  MappingDatabase,
} from './mapping-db';
import { AnimeResolver } from './resolver';

const tempDirs: string[] = [];

const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'mapping-db-test-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

const sampleAniBridgeData = {
  $meta: { schema_version: '3.0.3' },
  // Frieren: TVDB + TMDB + AniList via AniDB scope
  'anidb:17617:R': {
    'tvdb_show:439265:s1': { '1-28': '1-28' },
    'tmdb_show:209867:s1': { '1-28': '1-28' },
    'anilist:154587': { '1-28': '1-28' },
  },
  // Attack on Titan: multi-season + split cour + specials + direct tvdb_show -> anilist
  'anidb:9541:R': {
    'tvdb_show:267440:s1': { '1-25': '1-25' },
  },
  'anidb:13507:R': {
    'tvdb_show:267440:s3': { '1-12': '1-12' },
    'anilist:99147': { '1-12': '1-12' },
  },
  'anidb:14226:R': {
    'tvdb_show:267440:s3': { '1-10': '13-22' },
    'anilist:104578': { '1-10': '1-10' },
  },
  'anidb:9541:S': {
    'tvdb_show:267440:s0': { '1-3': '1-3' },
    'anilist:18397': { '1-3': '1-3' },
  },
  'tvdb_show:267440:s1': {
    'anilist:16498': { '1-25': '1-25' },
  },
  // Direct TMDB-only AniList mapping without AniDB entry
  'tmdb_show:777777:s1': {
    'anilist:88888': { '1-12': '1-12' },
  },
  // Movie via AniDB + direct movie node
  'anidb:7:R': {
    'tmdb_movie:128': { '1': '1' },
    'imdb_movie:tt0119698': { '1': '1' },
    'anilist:164': { '1': '1' },
  },
  'tmdb_movie:55555': {
    'anilist:555550': { '1': '1' },
  },
};

const sampleAnimeListXml = `
<anime-list>
  <anime anidbid="5001" tvdbid="90001" defaulttvdbseason="1" episodeoffset="0">
    <name>Fallback Anime Part 1</name>
    <mapping-list>
      <mapping anidbseason="0" tvdbseason="0">;1-2;</mapping>
    </mapping-list>
  </anime>
  <anime anidbid="5002" tvdbid="90001" defaulttvdbseason="1" episodeoffset="12">
    <name>Fallback Anime Part 2</name>
  </anime>
  <anime anidbid="6001" tmdbid="60010" imdbid="tt6001000">
    <name>Fallback Movie</name>
  </anime>
</anime-list>
`;

describe('SQLite Mapping Database', () => {
  test('maintains 100% resolution parity with in-memory AniBridgeIndex and AnimeListIndex', () => {
    const dir = makeTempDir();
    const abPath = join(dir, 'anibridge-mappings.json');
    const alPath = join(dir, 'anime-list.xml');
    const dbPath = join(dir, 'mappings.db');

    const abJson = JSON.stringify(sampleAniBridgeData);
    writeFileSync(abPath, abJson, 'utf-8');
    writeFileSync(alPath, sampleAnimeListXml, 'utf-8');

    const memResolver = new AnimeResolver();
    memResolver.setIndices(
      AniBridgeIndex.parse(abJson),
      null,
      AnimeListIndex.parse(sampleAnimeListXml),
    );

    const stats = buildMappingDbInProcess({
      dbPath,
      aniBridgePath: abPath,
      animeListPath: alPath,
    });
    expect(stats.hasAniBridge).toBe(true);
    expect(stats.hasAnimeList).toBe(true);
    expect(stats.aniBridgeTvdbShows).toBe(2);
    expect(stats.animeListTvdbShows).toBe(1);

    const mappingDb = new MappingDatabase(dbPath);
    const sqlResolver = new AnimeResolver();
    sqlResolver.setIndices(mappingDb.aniBridge, null, mappingDb.animeList);

    try {
      const episodeQueries: Array<
        [Parameters<AnimeResolver['resolveEpisode']>[0], number, number]
      > = [
        [{ tvdbId: '439265' }, 1, 1],
        [{ tvdbId: '439265' }, 1, 28],
        [{ tmdbId: '209867' }, 1, 14],
        [{ tvdbId: '267440' }, 1, 10],
        [{ tvdbId: '267440' }, 3, 5],
        [{ tvdbId: '267440' }, 3, 15],
        [{ tvdbId: '267440' }, 0, 2],
        [{ tmdbId: '777777' }, 1, 6],
        [{ tvdbId: '90001' }, 1, 4],
        [{ tvdbId: '90001' }, 1, 15],
        [{ tvdbId: '90001' }, 0, 2],
        [{ tvdbId: '9999999' }, 1, 1],
      ];

      for (const [series, season, episode] of episodeQueries) {
        expect(sqlResolver.resolveEpisode(series, season, episode)).toEqual(
          memResolver.resolveEpisode(series, season, episode),
        );
      }

      const movieQueries: Array<Parameters<AnimeResolver['resolveMovie']>[0]> = [
        { tmdbId: '128' },
        { imdbId: 'TT0119698' },
        { tmdbId: '55555' },
        { tmdbId: '60010' },
        { imdbId: 'tt6001000' },
        { tmdbId: '404404' },
      ];

      for (const movie of movieQueries) {
        expect(sqlResolver.resolveMovie(movie)).toEqual(memResolver.resolveMovie(movie));
      }
    } finally {
      mappingDb.close();
    }
  });

  test('ensureMappingDb builds in a subprocess and skips rebuild when source files are unchanged', async () => {
    const dir = makeTempDir();
    const abPath = join(dir, 'anibridge-mappings.json');
    const alPath = join(dir, 'anime-list.xml');
    const dbPath = getMappingDbPath(dir);

    writeFileSync(abPath, JSON.stringify(sampleAniBridgeData), 'utf-8');
    writeFileSync(alPath, sampleAnimeListXml, 'utf-8');

    expect(isMappingDbFresh(dbPath, abPath, alPath)).toBe(false);

    // 1. Initial subprocess build
    const first = await ensureMappingDb({
      dbPath,
      aniBridgePath: abPath,
      animeListPath: alPath,
    });
    expect(first.rebuilt).toBe(true);
    expect(existsSync(dbPath)).toBe(true);
    expect(isMappingDbFresh(dbPath, abPath, alPath)).toBe(true);

    // 2. Second call skips rebuild because fingerprints match
    const second = await ensureMappingDb({
      dbPath,
      aniBridgePath: abPath,
      animeListPath: alPath,
    });
    expect(second.rebuilt).toBe(false);

    // 3. Updating source file triggers rebuild with new data
    const updatedData = {
      ...sampleAniBridgeData,
      'tvdb_show:123456:s1': {
        'anilist:99999': { '1-12': '1-12' },
      },
    };
    writeFileSync(abPath, JSON.stringify(updatedData), 'utf-8');
    // Bump mtime explicitly in case filesystem granularity is coarse
    const future = new Date(Date.now() + 5000);
    utimesSync(abPath, future, future);

    expect(isMappingDbFresh(dbPath, abPath, alPath)).toBe(false);

    const third = await ensureMappingDb({
      dbPath,
      aniBridgePath: abPath,
      animeListPath: alPath,
    });
    expect(third.rebuilt).toBe(true);

    const db = new MappingDatabase(dbPath);
    try {
      expect(db.aniBridge?.resolveAniListFromTvdb('123456', 1, 7)).toEqual({
        mediaId: 99999,
        episodeNumber: 7,
      });
    } finally {
      db.close();
    }
  });

  test('AnimeResolver.initialize uses SQLite mapping DB from cacheDir and reuses it across reloads', async () => {
    const dir = makeTempDir();
    // Pad files past the 1024-byte cache validity threshold in anime/cache.ts
    const paddedAniBridge = {
      ...sampleAniBridgeData,
      $comment: 'x'.repeat(1200),
    };
    const paddedXml = `${sampleAnimeListXml}\n<!-- ${'y'.repeat(1200)} -->`;

    writeFileSync(join(dir, 'anibridge-mappings.json'), JSON.stringify(paddedAniBridge), 'utf-8');
    writeFileSync(join(dir, 'anime-list.xml'), paddedXml, 'utf-8');

    const resolver = new AnimeResolver();
    try {
      await resolver.initialize({
        cacheDir: dir,
        maxAgeDays: 9999,
        autoRetireRedundant: false,
        tvdbOverridesPath: join(dir, 'missing-overrides.json'),
        overridesPath: join(dir, 'missing-anidb-overrides.json'),
      });

      expect(resolver.isInitialized()).toBe(true);
      expect(existsSync(getMappingDbPath(dir))).toBe(true);

      expect(resolver.resolveEpisode({ tvdbId: '267440' }, 3, 15)).toEqual({
        episodeNumber: 3,
        isSpecial: false,
        kind: 'regular',
        source: 'anibridge',
        anilist: {
          mediaId: 104578,
          episodeNumber: 3,
        },
      });

      expect(resolver.resolveEpisode({ tvdbId: '90001' }, 1, 14)).toEqual({
        episodeNumber: 2,
        isSpecial: false,
        kind: 'regular',
        source: 'animelist',
      });

      expect(resolver.resolveMovie({ imdbId: 'tt0119698' })).toEqual({
        episodeNumber: 1,
        source: 'anibridge',
        anilist: {
          mediaId: 164,
          episodeNumber: 1,
        },
      });

      // Re-initializing when source files haven't changed should succeed seamlessly
      await resolver.initialize({
        cacheDir: dir,
        maxAgeDays: 9999,
        autoRetireRedundant: false,
        tvdbOverridesPath: join(dir, 'missing-overrides.json'),
        overridesPath: join(dir, 'missing-anidb-overrides.json'),
      });

      expect(resolver.resolveEpisode({ tvdbId: '439265' }, 1, 5)).toEqual({
        episodeNumber: 5,
        isSpecial: false,
        kind: 'regular',
        source: 'anibridge',
        anilist: {
          mediaId: 154587,
          episodeNumber: 5,
        },
      });
    } finally {
      resolver.reset();
    }
  });
});
