import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { SimklCacheDatabase } from './cache-db';

describe('SimklCacheDatabase', () => {
  let db: SimklCacheDatabase;

  beforeEach(() => {
    db = new SimklCacheDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  test('upserts and queries entries by simklId, anilistId, tvdbId, tmdbId, and imdbId', () => {
    const now = Date.now();
    db.upsertEntry({
      simklId: 39687,
      slug: 'shingeki-no-kyojin',
      title: 'Shingeki no Kyojin',
      enTitle: 'Attack on Titan',
      altTitles: ['AoT'],
      mediaType: 'anime',
      animeType: 'tv',
      status: 'ended',
      totalEpisodes: 25,
      anilistId: 16498,
      tvdbId: '267440',
      tmdbId: '1429',
      imdbId: 'tt2560140',
      mappedTvdbSeasons: [1],
      relations: [{ simklId: 439744, title: 'Season 2', relationType: 'sequel', isDirect: true, animeType: 'tv' }],
      fetchedAt: now,
    });

    const byId = db.getEntry(39687);
    expect(byId?.simklId).toBe(39687);
    expect(byId?.slug).toBe('shingeki-no-kyojin');
    expect(byId?.anilistId).toBe(16498);
    expect(byId?.mappedTvdbSeasons).toEqual([1]);
    expect(byId?.relations?.length).toBe(1);

    expect(db.getEntryByAnilistId(16498)?.simklId).toBe(39687);
    expect(db.getEntriesByTvdbId('267440').map((e) => e.simklId)).toEqual([39687]);
    expect(db.getEntriesByTmdbId('1429', 'anime').map((e) => e.simklId)).toEqual([39687]);
    expect(db.getEntryByImdbId('tt2560140')?.simklId).toBe(39687);
  });

  test('prioritizes Bucket 1 standalone OVA episodes over Bucket 2 inline specials on same coordinate', () => {
    const now = Date.now();
    // Main TV anime with an inline special
    db.upsertEntry({
      simklId: 39687,
      slug: 'shingeki-no-kyojin',
      title: 'Shingeki no Kyojin',
      mediaType: 'anime',
      animeType: 'tv',
      status: 'ended',
      tvdbId: '267440',
      tmdbId: '1429',
      fetchedAt: now,
    });
    db.replaceEpisodesForEntry(39687, [
      {
        simklId: 39687,
        simklSeason: 1,
        simklEpisode: 1,
        episodeType: 'episode',
        tvdbId: '267440',
        tvdbSeason: 1,
        tvdbEpisode: 1,
        tmdbId: '1429',
        tmdbSeason: 1,
        tmdbEpisode: 1,
      },
      {
        simklId: 39687,
        simklSeason: 0,
        simklEpisode: 1,
        episodeType: 'special',
        title: 'Since That Day',
        tmdbId: '1429',
        tmdbSeason: 0,
        tmdbEpisode: 1,
      },
    ]);

    // Standalone OAD entry with regular episodes mapped to TVDB S0E1
    db.upsertEntry({
      simklId: 38688,
      slug: 'shingeki-no-kyojin-oad',
      title: 'Shingeki no Kyojin OAD',
      mediaType: 'anime',
      animeType: 'ova',
      status: 'ended',
      tvdbId: '267440',
      tmdbId: '1429',
      fetchedAt: now,
    });
    db.replaceEpisodesForEntry(38688, [
      {
        simklId: 38688,
        simklSeason: 1,
        simklEpisode: 1,
        episodeType: 'episode',
        title: "Ilse's Notebook",
        tvdbId: '267440',
        tvdbSeason: 0,
        tvdbEpisode: 1,
        tmdbId: '1429',
        tmdbSeason: 0,
        tmdbEpisode: 7,
      },
    ]);

    // TVDB S0E1 hits Bucket 1 standalone OAD (simkl 38688, season 1, ep 1)
    const ovaHit = db.findEpisodeByTvdb('267440', 0, 1);
    expect(ovaHit?.simklId).toBe(38688);
    expect(ovaHit?.simklSeason).toBe(1);
    expect(ovaHit?.simklEpisode).toBe(1);

    // TMDB S0E1 hits Bucket 2 inline special (simkl 39687, season 0, ep 1)
    const inlineHit = db.findEpisodeByTmdb('1429', 0, 1);
    expect(inlineHit?.simklId).toBe(39687);
    expect(inlineHit?.simklSeason).toBe(0);
    expect(inlineHit?.simklEpisode).toBe(1);

    // Batch queries return full show map
    expect(db.getEpisodesForTvdbShow('267440').length).toBe(2);
    expect(db.getEpisodesForTmdbShow('1429').length).toBe(3);
  });

  test('supports lookup cache and cascades deleteEntry cleanly', () => {
    const now = Date.now();
    db.upsertEntry({
      simklId: 931899,
      mediaType: 'anime',
      animeType: 'tv',
      anilistId: 104578,
      tvdbId: '267440',
      fetchedAt: now,
    });
    db.replaceEpisodesForEntry(931899, [
      {
        simklId: 931899,
        simklSeason: 1,
        simklEpisode: 1,
        episodeType: 'episode',
        tvdbId: '267440',
        tvdbSeason: 3,
        tvdbEpisode: 13,
      },
    ]);
    db.setLookup('anilist:104578', 931899, now);
    db.setLookup('anilist:999999', null, now);

    expect(db.getLookup('anilist:104578')?.simklId).toBe(931899);
    expect(db.getLookup('anilist:999999')?.simklId).toBeNull();

    db.deleteEntry(931899);
    expect(db.getEntry(931899)).toBeNull();
    expect(db.findEpisodeByTvdb('267440', 3, 13)).toBeNull();
    expect(db.getLookup('anilist:104578')).toBeNull();
    expect(db.getLookup('anilist:999999')?.simklId).toBeNull();
  });
});
