import { describe, expect, test } from 'bun:test';
import { AniBridgeIndex } from './anibridge';
import { AnimeListIndex } from './animelist';
import { pair, readAllRanges, readRange, readTarget } from './range';
import { AnimeResolver } from './resolver';
import { TvdbOverridesIndex } from './tvdb-overrides';

describe('Anime Range Parser', () => {
  test('should parse single episodes and ranges', () => {
    expect(readRange('5')).toEqual({ start: 5, end: 5 });
    expect(readRange('1-12')).toEqual({ start: 1, end: 12 });
    expect(readRange('14-')).toEqual({ start: 14, end: null });
    expect(readRange('invalid')).toBeNull();
  });

  test('should parse comma-separated ranges', () => {
    expect(readAllRanges('1-6,8-13')).toEqual([
      { start: 1, end: 6 },
      { start: 8, end: 13 },
    ]);
  });

  test('should parse target with ratios', () => {
    expect(readTarget('1-12')).toEqual({
      ranges: [{ start: 1, end: 12 }],
      ratio: 1,
    });
    expect(readTarget('14-|2')).toEqual({
      ranges: [{ start: 14, end: null }],
      ratio: 2,
    });
    expect(readTarget('1-2|-2')).toEqual({
      ranges: [{ start: 1, end: 2 }],
      ratio: -2,
    });
  });

  test('should pair ranges 1-to-1', () => {
    const entry = [{ start: 1, end: 12 }];
    const season = [{ start: 1, end: 12 }];
    const paired = pair(entry, season);

    expect(paired).toEqual([
      [
        { start: 1, end: 12 },
        { start: 1, end: 12 },
      ],
    ]);
  });

  test('should pair with positive ratio (1 AniDB episode spans 2 TVDB episodes)', () => {
    const entry = [{ start: 1, end: 10 }];
    const season = [{ start: 1, end: 4 }];
    const paired = pair(entry, season, 2);

    expect(paired).toEqual([
      [
        { start: 1, end: 1 },
        { start: 1, end: 1 },
      ],
      [
        { start: 1, end: 1 },
        { start: 2, end: 2 },
      ],
      [
        { start: 2, end: 2 },
        { start: 3, end: 3 },
      ],
      [
        { start: 2, end: 2 },
        { start: 4, end: 4 },
      ],
    ]);
  });

  test('should pair with negative ratio (2 AniDB episodes span 1 TVDB episode)', () => {
    const entry = [{ start: 1, end: 10 }];
    const season = [{ start: 1, end: 2 }];
    const paired = pair(entry, season, -2);

    expect(paired).toEqual([
      [
        { start: 1, end: 1 },
        { start: 1, end: 1 },
      ],
      [
        { start: 3, end: 3 },
        { start: 2, end: 2 },
      ],
    ]);
  });
});

describe('AniBridge Index & Resolver', () => {
  const sampleAniBridgeData = {
    $meta: {
      schema_version: '3.0.3',
    },
    // Frieren: Beyond Journey's End (Season 1, 28 eps)
    'anidb:17617:R': {
      'tvdb_show:439265:s1': { '1-28': '1-28' },
      'tmdb_show:209867:s1': { '1-28': '1-28' },
    },
    // Attack on Titan: S1 (eps 1-25)
    'anidb:9541:R': {
      'tvdb_show:267440:s1': { '1-25': '1-25' },
    },
    // Attack on Titan: S2 (eps 1-12)
    'anidb:10944:R': {
      'tvdb_show:267440:s2': { '1-12': '1-12' },
    },
    // Attack on Titan: S3 Part 1 (eps 1-12) & Part 2 (eps 13-22)
    'anidb:13507:R': {
      'tvdb_show:267440:s3': { '1-12': '1-12' },
    },
    'anidb:14226:R': {
      'tvdb_show:267440:s3': { '1-10': '13-22' },
    },
    // Specials: Attack on Titan OVA (Season 0)
    'anidb:9541:S': {
      'tvdb_show:267440:s0': { '1-3': '1-3' },
    },
    // Queen's Blade: Grimoire (OVA mapped to TVDB S0)
    'anidb:11257:R': {
      'tvdb_show:87491:s0': { '1-2': '37-38' },
    },
    // Princess Mononoke (Movie)
    'anidb:7:R': {
      'tmdb_movie:128': { '1': '1' },
      'imdb_movie:tt0119698': { '1': '1' },
    },
  };

  test('should resolve single-season anime episode (Frieren)', () => {
    const aniBridge = AniBridgeIndex.parse(sampleAniBridgeData);
    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridge);

    const result = resolver.resolveEpisode({ tvdbId: '439265' }, 1, 5);
    expect(result).toEqual({
      episodeNumber: 5,
      isSpecial: false,
      kind: 'regular',
      source: 'anibridge',
      anidb: { animeId: 17617, episodeNumber: 5 },
    });
  });

  test('should resolve multi-season anime episodes (Attack on Titan)', () => {
    const aniBridge = AniBridgeIndex.parse(sampleAniBridgeData);
    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridge);

    // S1 Ep 10
    const s1 = resolver.resolveEpisode({ tvdbId: '267440' }, 1, 10);
    expect(s1).toEqual({
      episodeNumber: 10,
      isSpecial: false,
      kind: 'regular',
      source: 'anibridge',
      anidb: { animeId: 9541, episodeNumber: 10 },
    });

    // S2 Ep 3
    const s2 = resolver.resolveEpisode({ tvdbId: '267440' }, 2, 3);
    expect(s2).toEqual({
      episodeNumber: 3,
      isSpecial: false,
      kind: 'regular',
      source: 'anibridge',
      anidb: { animeId: 10944, episodeNumber: 3 },
    });

    // S3 Ep 5 (Part 1)
    const s3p1 = resolver.resolveEpisode({ tvdbId: '267440' }, 3, 5);
    expect(s3p1).toEqual({
      episodeNumber: 5,
      isSpecial: false,
      kind: 'regular',
      source: 'anibridge',
      anidb: { animeId: 13507, episodeNumber: 5 },
    });

    // S3 Ep 15 (Part 2)
    const s3p2 = resolver.resolveEpisode({ tvdbId: '267440' }, 3, 15);
    expect(s3p2).toEqual({
      episodeNumber: 3,
      isSpecial: false,
      kind: 'regular',
      source: 'anibridge',
      anidb: { animeId: 14226, episodeNumber: 3 },
    });
  });

  test('should resolve specials (Season 0)', () => {
    const aniBridge = AniBridgeIndex.parse(sampleAniBridgeData);
    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridge);

    const special = resolver.resolveEpisode({ tvdbId: '267440' }, 0, 2);
    expect(special).toEqual({
      episodeNumber: 2,
      isSpecial: true,
      kind: 'special',
      source: 'anibridge',
      anidb: { animeId: 9541, episodeNumber: 2 },
    });
  });

  test('should resolve standalone OVA mapped to TVDB Season 0 as regular episode', () => {
    const aniBridge = AniBridgeIndex.parse(sampleAniBridgeData);
    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridge);

    const ova = resolver.resolveEpisode({ tvdbId: '87491' }, 0, 37);
    expect(ova).toEqual({
      episodeNumber: 1,
      isSpecial: false,
      kind: 'regular',
      source: 'anibridge',
      anidb: { animeId: 11257, episodeNumber: 1 },
    });
  });

  test('should resolve anime movies', () => {
    const aniBridge = AniBridgeIndex.parse(sampleAniBridgeData);
    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridge);

    const tmdbMovie = resolver.resolveMovie({ tmdbId: '128' });
    expect(tmdbMovie).toEqual({
      episodeNumber: 1,
      source: 'anibridge',
      anidb: { animeId: 7, episodeNumber: 1 },
    });

    const imdbMovie = resolver.resolveMovie({ imdbId: 'TT0119698' });
    expect(imdbMovie).toEqual({
      episodeNumber: 1,
      source: 'anibridge',
      anidb: { animeId: 7, episodeNumber: 1 },
    });
  });

  test('should resolve TMDB-only AniBridge show (without TVDB) to both AniDB and AniList', () => {
    const aniBridge = AniBridgeIndex.parse({
      'anidb:18888:R': {
        'tmdb_show:987654:s1': { '1-12': '1-12' },
        'anilist:177777': { '1-12': '1-12' },
      },
    });
    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridge);

    const res = resolver.resolveEpisode({ tmdbId: '987654' }, 1, 4);
    expect(res).toEqual({
      episodeNumber: 4,
      isSpecial: false,
      kind: 'regular',
      source: 'anibridge',
      anidb: { animeId: 18888, episodeNumber: 4 },
      anilist: { mediaId: 177777, episodeNumber: 4 },
    });
  });

  test('should resolve AniList mapping directly from tvdb_show node in AniBridge', () => {
    const aniBridge = AniBridgeIndex.parse({
      'anidb:6793:R': {
        'tvdb_show:82807:s2': { '1-13': '1-13' },
        'anilist:9355': { '1': '1' }, // Faulty special mapping in AniDB node
      },
      'tvdb_show:82807:s2': {
        'anidb:6793:R': { '1-13': '1-13' },
        'anilist:5277': { '1-13': '1-13' }, // Correct season mapping on TVDB node
      },
    });
    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridge);

    const ep1 = resolver.resolveEpisode({ tvdbId: '82807' }, 2, 1);
    expect(ep1?.anilist?.mediaId).toBe(5277);
    expect(ep1?.anilist?.episodeNumber).toBe(1);

    const ep2 = resolver.resolveEpisode({ tvdbId: '82807' }, 2, 2);
    expect(ep2?.anilist?.mediaId).toBe(5277);
    expect(ep2?.anilist?.episodeNumber).toBe(2);
  });
});

describe('Overrides & Fallback Precedence', () => {
  const aniBridgeData = {
    'anidb:100:R': {
      'tvdb_show:500:s1': { '1-12': '1-12' },
    },
  };

  const overrideData = {
    // Override season 1 to point to anidb 999 instead
    'anidb:999:R': {
      'tvdb_show:500:s1': { '1-12': '1-12' },
    },
  };

  const animeListXml = `
<anime-list>
  <anime anidbid="200" tvdbid="600" defaulttvdbseason="1" episodeoffset="0">
    <name>Fallback Anime</name>
  </anime>
  <anime anidbid="201" tvdbid="600" defaulttvdbseason="0" episodeoffset="10">
    <name>Fallback OVA</name>
  </anime>
</anime-list>
`;

  test('should prioritize overrides ahead of AniBridge', () => {
    const aniBridge = AniBridgeIndex.parse(aniBridgeData);
    const overrides = AniBridgeIndex.parse(overrideData);
    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridge, overrides);

    const result = resolver.resolveEpisode({ tvdbId: '500' }, 1, 1);
    expect(result).toEqual({
      episodeNumber: 1,
      isSpecial: false,
      kind: 'regular',
      source: 'overrides',
      anidb: { animeId: 999, episodeNumber: 1 },
    });
  });

  test('should fall back to Anime-Lists when AniBridge has no match', () => {
    const aniBridge = AniBridgeIndex.parse(aniBridgeData);
    const animeList = AnimeListIndex.parse(animeListXml);
    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridge, null, animeList);

    const result = resolver.resolveEpisode({ tvdbId: '600' }, 1, 4);
    expect(result).toEqual({
      episodeNumber: 4,
      isSpecial: false,
      kind: 'regular',
      source: 'animelist',
      anidb: { animeId: 200, episodeNumber: 4 },
    });
  });

  test('should fall back to Anime-Lists for Season 0 OVA with defaulttvdbseason=0', () => {
    const aniBridge = AniBridgeIndex.parse(aniBridgeData);
    const animeList = AnimeListIndex.parse(animeListXml);
    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridge, null, animeList);

    const result = resolver.resolveEpisode({ tvdbId: '600' }, 0, 12);
    expect(result).toEqual({
      episodeNumber: 2,
      isSpecial: false,
      kind: 'regular',
      source: 'animelist',
      anidb: { animeId: 201, episodeNumber: 2 },
    });
  });

  test('should merge partial TVDB overrides independently with official AniList and AniDB mappings', () => {
    const aniBridgeSample = AniBridgeIndex.parse({
      'anidb:17617:R': {
        'tvdb_show:439265:s1': { '1-28': '1-28' },
        'anilist:154587': { '1-28': '1-28' },
      },
    });
    const tvdbOverrides = TvdbOverridesIndex.parse({
      '439265': {
        title: "Frieren: Beyond Journey's End",
        seasons: {
          '1': {
            episodes: {
              '1': {
                name: 'Only AniList overridden',
                anilistId: 99999,
                anilistEpisode: 1,
              },
              '2': {
                name: 'Only AniDB overridden',
                anidbId: 88888,
                anidbEpisode: 2,
              },
              '3': {
                name: 'AniDB skipped, AniList official',
                skipAnidb: true,
              },
            },
          },
        },
      },
    });

    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridgeSample, null, null, tvdbOverrides);

    // Ep 1: custom AniList, inherits official AniDB
    const ep1 = resolver.resolveEpisode({ tvdbId: '439265' }, 1, 1);
    expect(ep1?.anilist).toEqual({ mediaId: 99999, episodeNumber: 1 });
    expect(ep1?.anidb).toEqual({ animeId: 17617, episodeNumber: 1 });

    // Ep 2: custom AniDB, inherits official AniList
    const ep2 = resolver.resolveEpisode({ tvdbId: '439265' }, 1, 2);
    expect(ep2?.anidb).toEqual({ animeId: 88888, episodeNumber: 2 });
    expect(ep2?.anilist).toEqual({ mediaId: 154587, episodeNumber: 2 });

    // Ep 3: skipAnidb suppresses AniDB while inheriting official AniList
    const ep3 = resolver.resolveEpisode({ tvdbId: '439265' }, 1, 3);
    expect(ep3?.skipAnidb).toBe(true);
    expect(ep3?.anidb).toBeUndefined();
    expect(ep3?.anilist).toEqual({ mediaId: 154587, episodeNumber: 3 });
  });

  test('should fallback to official mapping if override episode exists without anilistId', () => {
    const aniBridgeSample = AniBridgeIndex.parse({
      'anidb:17617:R': {
        'tvdb_show:439265:s1': { '1-28': '1-28' },
        'anilist:154587': { '1-28': '1-28' },
      },
    });
    const tvdbOverrides = TvdbOverridesIndex.parse({
      '439265': {
        title: "Frieren: Beyond Journey's End",
        seasons: {
          '1': {
            episodes: {
              '1': {
                name: 'The End of the Journey',
                // anilistId omitted - using official mapping
              },
              '2': {
                name: 'It Was Not Necessary',
                anilistId: 99999, // custom override
                anilistEpisode: 1,
              },
            },
          },
        },
      },
    });

    const resolver = new AnimeResolver();
    resolver.setIndices(aniBridgeSample, null, null, tvdbOverrides);

    // Official resolution directly
    const official = resolver.resolveOfficialEpisode({ tvdbId: '439265' }, 1, 1);
    expect(official?.anilist?.mediaId).toBe(154587);

    // Ep 1 has override entry without anilistId -> falls back to official
    const ep1 = resolver.resolveEpisode({ tvdbId: '439265' }, 1, 1);
    expect(ep1?.anilist?.mediaId).toBe(154587);

    // Ep 2 has custom override -> uses override
    const ep2 = resolver.resolveEpisode({ tvdbId: '439265' }, 1, 2);
    expect(ep2?.anilist?.mediaId).toBe(99999);
    expect(ep2?.anilist?.episodeNumber).toBe(1);
    expect(ep2?.source).toBe('overrides');
  });
});
