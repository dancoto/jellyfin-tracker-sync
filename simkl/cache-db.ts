import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { getCacheDir } from '../anime/cache';

export const SIMKL_CACHE_DB_FILE_NAME = 'simkl-cache.db';
export const SIMKL_CACHE_SCHEMA_VERSION = '2';

export interface SimklCachedRelation {
  simklId: number;
  title?: string;
  relationType?: string;
  isDirect?: boolean;
  animeType?: string;
}

export type SimklRangeItem = number | [number, number];

export interface SimklExtIdMapping {
  extId: string;
  seasons: SimklRangeItem[];
  episodes: SimklRangeItem[] | null;
  extSeasons: SimklRangeItem[] | null;
  extEpisodes: SimklRangeItem[] | null;
}

export interface SimklCachedExtIds {
  mal?: SimklExtIdMapping[];
  tmdb?: SimklExtIdMapping[];
}

export interface SimklExtAnilistRow {
  anilistId: number;
  simklId: number;
  simklSeason: number;
  simklEpStart: number;
  simklEpEnd: number;
  extEpStart: number;
  extEpEnd: number;
}

export interface SimklCachedEntry {
  simklId: number;
  slug?: string;
  title?: string;
  enTitle?: string;
  altTitles?: string[];
  mediaType: 'anime' | 'tv' | 'movie';
  animeType?: string;
  status?: string;
  totalEpisodes?: number;
  anilistId?: number;
  tvdbId?: string;
  tmdbId?: string;
  imdbId?: string;
  mappedTvdbSeasons?: number[];
  relations?: SimklCachedRelation[];
  extIds?: SimklCachedExtIds;
  fetchedAt: number;
}

export interface SimklCachedEpisodeRow {
  simklId: number;
  simklSeason: number;
  simklEpisode: number;
  episodeType: 'episode' | 'special';
  title?: string;
  tvdbId?: string;
  tvdbSeason?: number;
  tvdbEpisode?: number;
  tmdbId?: string;
  tmdbSeason?: number;
  tmdbEpisode?: number;
}

export interface SimklEpisodeCacheHit {
  simklId: number;
  slug?: string;
  title?: string;
  animeType?: string;
  status?: string;
  simklSeason: number;
  simklEpisode: number;
  episodeType: 'episode' | 'special';
  fetchedAt: number;
}

export interface SimklTvdbEpisodeMapRow extends SimklEpisodeCacheHit {
  tvdbSeason: number;
  tvdbEpisode: number;
}

export interface SimklTmdbEpisodeMapRow extends SimklEpisodeCacheHit {
  tmdbSeason: number;
  tmdbEpisode: number;
}

export interface SimklLookupCacheRow {
  lookupKey: string;
  simklId: number | null;
  fetchedAt: number;
}

export const getSimklCacheDbPath = (customPath?: string): string => {
  if (customPath) {
    if (customPath === ':memory:') {
      return ':memory:';
    }
    return resolve(customPath);
  }
  return resolve(getCacheDir(), SIMKL_CACHE_DB_FILE_NAME);
};

interface RawEntryRow {
  simkl_id: number;
  slug: string | null;
  title: string | null;
  en_title: string | null;
  alt_titles_json: string | null;
  media_type: string;
  anime_type: string | null;
  status: string | null;
  total_episodes: number | null;
  anilist_id: number | null;
  tvdb_id: string | null;
  tmdb_id: string | null;
  imdb_id: string | null;
  mapped_tvdb_seasons_json: string | null;
  relations_json: string | null;
  ext_ids_json: string | null;
  fetched_at: number;
}

const parseJsonOrUndefined = <T>(raw: string | null): T | undefined => {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
};

const hydrateEntryRow = (row: RawEntryRow): SimklCachedEntry => ({
  simklId: row.simkl_id,
  slug: row.slug ?? undefined,
  title: row.title ?? undefined,
  enTitle: row.en_title ?? undefined,
  altTitles: parseJsonOrUndefined<string[]>(row.alt_titles_json),
  mediaType:
    row.media_type === 'movie' || row.media_type === 'tv' ? row.media_type : 'anime',
  animeType: row.anime_type ?? undefined,
  status: row.status ?? undefined,
  totalEpisodes: row.total_episodes ?? undefined,
  anilistId: row.anilist_id ?? undefined,
  tvdbId: row.tvdb_id ?? undefined,
  tmdbId: row.tmdb_id ?? undefined,
  imdbId: row.imdb_id ?? undefined,
  mappedTvdbSeasons: parseJsonOrUndefined<number[]>(row.mapped_tvdb_seasons_json),
  relations: parseJsonOrUndefined<SimklCachedRelation[]>(row.relations_json),
  extIds: parseJsonOrUndefined<SimklCachedExtIds>(row.ext_ids_json),
  fetchedAt: row.fetched_at,
});

export class SimklCacheDatabase {
  public readonly dbPath: string;
  private readonly db: Database;

  constructor(customPath?: string) {
    this.dbPath = getSimklCacheDbPath(customPath);
    if (this.dbPath !== ':memory:') {
      const dir = dirname(this.dbPath);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
    }

    this.db = new Database(this.dbPath, { create: true });
    this.initSchema();
  }

  private initSchema(): void {
    this.db.run('PRAGMA journal_mode = WAL;');
    this.db.run('PRAGMA synchronous = NORMAL;');
    this.db.run('PRAGMA foreign_keys = ON;');

    this.db.run(`
      CREATE TABLE IF NOT EXISTS simkl_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS simkl_entries (
        simkl_id INTEGER PRIMARY KEY,
        slug TEXT,
        title TEXT,
        en_title TEXT,
        alt_titles_json TEXT,
        media_type TEXT NOT NULL DEFAULT 'anime',
        anime_type TEXT,
        status TEXT,
        total_episodes INTEGER,
        anilist_id INTEGER,
        tvdb_id TEXT,
        tmdb_id TEXT,
        imdb_id TEXT,
        mapped_tvdb_seasons_json TEXT,
        relations_json TEXT,
        ext_ids_json TEXT,
        fetched_at INTEGER NOT NULL
      );
    `);

    // Lightweight migration for existing v1 databases missing ext_ids_json
    const columns = this.db.prepare('PRAGMA table_info(simkl_entries)').all() as Array<{
      name: string;
    }>;
    if (!columns.some((c) => c.name === 'ext_ids_json')) {
      this.db.run('ALTER TABLE simkl_entries ADD COLUMN ext_ids_json TEXT;');
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS simkl_ext_anilist_map (
        anilist_id INTEGER NOT NULL,
        simkl_id INTEGER NOT NULL REFERENCES simkl_entries(simkl_id) ON DELETE CASCADE,
        simkl_season INTEGER NOT NULL,
        simkl_ep_start INTEGER NOT NULL,
        simkl_ep_end INTEGER NOT NULL,
        ext_ep_start INTEGER NOT NULL,
        ext_ep_end INTEGER NOT NULL,
        PRIMARY KEY (anilist_id, simkl_id, ext_ep_start, ext_ep_end)
      );
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS simkl_episode_map (
        simkl_id INTEGER NOT NULL REFERENCES simkl_entries(simkl_id) ON DELETE CASCADE,
        simkl_season INTEGER NOT NULL,
        simkl_episode INTEGER NOT NULL,
        episode_type TEXT NOT NULL DEFAULT 'episode',
        title TEXT,
        tvdb_id TEXT,
        tvdb_season INTEGER,
        tvdb_episode INTEGER,
        tmdb_id TEXT,
        tmdb_season INTEGER,
        tmdb_episode INTEGER,
        PRIMARY KEY (simkl_id, simkl_season, simkl_episode)
      );
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS simkl_lookup_cache (
        lookup_key TEXT PRIMARY KEY,
        simkl_id INTEGER,
        fetched_at INTEGER NOT NULL
      );
    `);

    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_simkl_entries_anilist ON simkl_entries(anilist_id);',
    );
    this.db.run('CREATE INDEX IF NOT EXISTS idx_simkl_entries_tvdb ON simkl_entries(tvdb_id);');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_simkl_entries_tmdb ON simkl_entries(tmdb_id);');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_simkl_entries_imdb ON simkl_entries(imdb_id);');
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_simkl_ep_tvdb ON simkl_episode_map(tvdb_id, tvdb_season, tvdb_episode);',
    );
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_simkl_ep_tmdb ON simkl_episode_map(tmdb_id, tmdb_season, tmdb_episode);',
    );
    this.db.run(
      'CREATE INDEX IF NOT EXISTS idx_simkl_ext_al ON simkl_ext_anilist_map(anilist_id);',
    );

    this.db
      .prepare(
        "INSERT INTO simkl_meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(SIMKL_CACHE_SCHEMA_VERSION);
  }

  public upsertEntry(entry: SimklCachedEntry): void {
    this.db
      .prepare(`
        INSERT INTO simkl_entries (
          simkl_id, slug, title, en_title, alt_titles_json, media_type, anime_type,
          status, total_episodes, anilist_id, tvdb_id, tmdb_id, imdb_id,
          mapped_tvdb_seasons_json, relations_json, ext_ids_json, fetched_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(simkl_id) DO UPDATE SET
          slug = COALESCE(excluded.slug, simkl_entries.slug),
          title = COALESCE(excluded.title, simkl_entries.title),
          en_title = COALESCE(excluded.en_title, simkl_entries.en_title),
          alt_titles_json = COALESCE(excluded.alt_titles_json, simkl_entries.alt_titles_json),
          media_type = excluded.media_type,
          anime_type = COALESCE(excluded.anime_type, simkl_entries.anime_type),
          status = COALESCE(excluded.status, simkl_entries.status),
          total_episodes = COALESCE(excluded.total_episodes, simkl_entries.total_episodes),
          anilist_id = COALESCE(excluded.anilist_id, simkl_entries.anilist_id),
          tvdb_id = COALESCE(excluded.tvdb_id, simkl_entries.tvdb_id),
          tmdb_id = COALESCE(excluded.tmdb_id, simkl_entries.tmdb_id),
          imdb_id = COALESCE(excluded.imdb_id, simkl_entries.imdb_id),
          mapped_tvdb_seasons_json = COALESCE(excluded.mapped_tvdb_seasons_json, simkl_entries.mapped_tvdb_seasons_json),
          relations_json = COALESCE(excluded.relations_json, simkl_entries.relations_json),
          ext_ids_json = COALESCE(excluded.ext_ids_json, simkl_entries.ext_ids_json),
          fetched_at = excluded.fetched_at
      `)
      .run(
        entry.simklId,
        entry.slug ?? null,
        entry.title ?? null,
        entry.enTitle ?? null,
        entry.altTitles ? JSON.stringify(entry.altTitles) : null,
        entry.mediaType,
        entry.animeType ?? null,
        entry.status ?? null,
        entry.totalEpisodes ?? null,
        entry.anilistId ?? null,
        entry.tvdbId ?? null,
        entry.tmdbId ?? null,
        entry.imdbId ?? null,
        entry.mappedTvdbSeasons ? JSON.stringify(entry.mappedTvdbSeasons) : null,
        entry.relations ? JSON.stringify(entry.relations) : null,
        entry.extIds ? JSON.stringify(entry.extIds) : null,
        entry.fetchedAt,
      );
  }

  public upsertExtAnilistRows(rows: SimklExtAnilistRow[]): void {
    if (rows.length === 0) return;
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO simkl_ext_anilist_map (
        anilist_id, simkl_id, simkl_season, simkl_ep_start, simkl_ep_end, ext_ep_start, ext_ep_end
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const tx = this.db.transaction((items: SimklExtAnilistRow[]) => {
      for (const r of items) {
        stmt.run(
          r.anilistId,
          r.simklId,
          r.simklSeason,
          r.simklEpStart,
          r.simklEpEnd,
          r.extEpStart,
          r.extEpEnd,
        );
      }
    });
    tx(rows);
  }

  public findExtAnilistEpisode(
    anilistId: number,
    anilistEpisode: number,
  ): SimklEpisodeCacheHit | null {
    const row = this.db
      .prepare(`
        SELECT
          m.simkl_id, m.simkl_season, m.simkl_ep_start, m.ext_ep_start,
          e.slug, e.title, e.anime_type, e.status, e.fetched_at
        FROM simkl_ext_anilist_map m
        JOIN simkl_entries e ON e.simkl_id = m.simkl_id
        WHERE m.anilist_id = ? AND ? >= m.ext_ep_start AND ? <= m.ext_ep_end
        ORDER BY e.fetched_at DESC
        LIMIT 1
      `)
      .get(anilistId, anilistEpisode, anilistEpisode) as {
      simkl_id: number;
      simkl_season: number;
      simkl_ep_start: number;
      ext_ep_start: number;
      slug: string | null;
      title: string | null;
      anime_type: string | null;
      status: string | null;
      fetched_at: number;
    } | null;

    if (!row) return null;
    const offset = anilistEpisode - row.ext_ep_start;
    return {
      simklId: row.simkl_id,
      slug: row.slug ?? undefined,
      title: row.title ?? undefined,
      animeType: row.anime_type ?? undefined,
      status: row.status ?? undefined,
      simklSeason: row.simkl_season,
      simklEpisode: row.simkl_ep_start + offset,
      episodeType: row.simkl_season === 0 ? 'special' : 'episode',
      fetchedAt: row.fetched_at,
    };
  }

  public hasExtAnilistForSimkl(anilistId: number, simklId: number): boolean {
    const row = this.db
      .prepare('SELECT 1 AS ok FROM simkl_ext_anilist_map WHERE anilist_id = ? AND simkl_id = ? LIMIT 1')
      .get(anilistId, simklId) as { ok: number } | null;
    return Boolean(row?.ok);
  }

  public replaceEpisodesForEntry(simklId: number, episodes: SimklCachedEpisodeRow[]): void {
    const deleteStmt = this.db.prepare('DELETE FROM simkl_episode_map WHERE simkl_id = ?');
    const insertStmt = this.db.prepare(`
      INSERT OR REPLACE INTO simkl_episode_map (
        simkl_id, simkl_season, simkl_episode, episode_type, title,
        tvdb_id, tvdb_season, tvdb_episode, tmdb_id, tmdb_season, tmdb_episode
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const tx = this.db.transaction((rows: SimklCachedEpisodeRow[]) => {
      deleteStmt.run(simklId);
      for (const ep of rows) {
        insertStmt.run(
          simklId,
          ep.simklSeason,
          ep.simklEpisode,
          ep.episodeType,
          ep.title ?? null,
          ep.tvdbId ?? null,
          ep.tvdbSeason ?? null,
          ep.tvdbEpisode ?? null,
          ep.tmdbId ?? null,
          ep.tmdbSeason ?? null,
          ep.tmdbEpisode ?? null,
        );
      }
    });

    tx(episodes);
  }

  public getEntry(simklId: number): SimklCachedEntry | null {
    const row = this.db
      .prepare('SELECT * FROM simkl_entries WHERE simkl_id = ?')
      .get(simklId) as RawEntryRow | null;
    return row ? hydrateEntryRow(row) : null;
  }

  public getEntryByAnilistId(anilistId: number): SimklCachedEntry | null {
    const row = this.db
      .prepare('SELECT * FROM simkl_entries WHERE anilist_id = ? ORDER BY fetched_at DESC LIMIT 1')
      .get(anilistId) as RawEntryRow | null;
    return row ? hydrateEntryRow(row) : null;
  }

  public getEntriesByTvdbId(tvdbId: string): SimklCachedEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM simkl_entries WHERE tvdb_id = ? ORDER BY simkl_id ASC')
      .all(tvdbId) as RawEntryRow[];
    return rows.map(hydrateEntryRow);
  }

  public getEntriesByTmdbId(
    tmdbId: string,
    mediaType?: 'anime' | 'tv' | 'movie',
  ): SimklCachedEntry[] {
    if (mediaType) {
      const rows = this.db
        .prepare(
          'SELECT * FROM simkl_entries WHERE tmdb_id = ? AND media_type = ? ORDER BY simkl_id ASC',
        )
        .all(tmdbId, mediaType) as RawEntryRow[];
      return rows.map(hydrateEntryRow);
    }
    const rows = this.db
      .prepare('SELECT * FROM simkl_entries WHERE tmdb_id = ? ORDER BY simkl_id ASC')
      .all(tmdbId) as RawEntryRow[];
    return rows.map(hydrateEntryRow);
  }

  public getEntryByImdbId(imdbId: string): SimklCachedEntry | null {
    const row = this.db
      .prepare('SELECT * FROM simkl_entries WHERE imdb_id = ? ORDER BY fetched_at DESC LIMIT 1')
      .get(imdbId) as RawEntryRow | null;
    return row ? hydrateEntryRow(row) : null;
  }

  public hasEpisodesForEntry(simklId: number): boolean {
    const row = this.db
      .prepare('SELECT 1 AS ok FROM simkl_episode_map WHERE simkl_id = ? LIMIT 1')
      .get(simklId) as { ok: number } | null;
    return Boolean(row?.ok);
  }

  public getEpisodesForEntry(simklId: number): SimklCachedEpisodeRow[] {
    const rows = this.db
      .prepare(`
        SELECT
          simkl_id, simkl_season, simkl_episode, episode_type, title,
          tvdb_id, tvdb_season, tvdb_episode, tmdb_id, tmdb_season, tmdb_episode
        FROM simkl_episode_map
        WHERE simkl_id = ?
        ORDER BY simkl_season DESC, simkl_episode ASC
      `)
      .all(simklId) as Array<{
      simkl_id: number;
      simkl_season: number;
      simkl_episode: number;
      episode_type: 'episode' | 'special';
      title: string | null;
      tvdb_id: string | null;
      tvdb_season: number | null;
      tvdb_episode: number | null;
      tmdb_id: string | null;
      tmdb_season: number | null;
      tmdb_episode: number | null;
    }>;

    return rows.map((r) => ({
      simklId: r.simkl_id,
      simklSeason: r.simkl_season,
      simklEpisode: r.simkl_episode,
      episodeType: r.episode_type,
      title: r.title ?? undefined,
      tvdbId: r.tvdb_id ?? undefined,
      tvdbSeason: r.tvdb_season ?? undefined,
      tvdbEpisode: r.tvdb_episode ?? undefined,
      tmdbId: r.tmdb_id ?? undefined,
      tmdbSeason: r.tmdb_season ?? undefined,
      tmdbEpisode: r.tmdb_episode ?? undefined,
    }));
  }

  public findEpisodeByTvdb(
    tvdbId: string,
    season: number,
    episode: number,
  ): SimklEpisodeCacheHit | null {
    const row = this.db
      .prepare(`
        SELECT
          m.simkl_id, m.simkl_season, m.simkl_episode, m.episode_type,
          e.slug, e.title, e.anime_type, e.status, e.fetched_at
        FROM simkl_episode_map m
        JOIN simkl_entries e ON e.simkl_id = m.simkl_id
        WHERE m.tvdb_id = ? AND m.tvdb_season = ? AND m.tvdb_episode = ?
        ORDER BY
          CASE WHEN m.episode_type = 'episode' THEN 0 ELSE 1 END ASC,
          m.simkl_season DESC,
          e.fetched_at DESC
        LIMIT 1
      `)
      .get(tvdbId, season, episode) as {
      simkl_id: number;
      simkl_season: number;
      simkl_episode: number;
      episode_type: 'episode' | 'special';
      slug: string | null;
      title: string | null;
      anime_type: string | null;
      status: string | null;
      fetched_at: number;
    } | null;

    if (!row) return null;
    return {
      simklId: row.simkl_id,
      slug: row.slug ?? undefined,
      title: row.title ?? undefined,
      animeType: row.anime_type ?? undefined,
      status: row.status ?? undefined,
      simklSeason: row.simkl_season,
      simklEpisode: row.simkl_episode,
      episodeType: row.episode_type,
      fetchedAt: row.fetched_at,
    };
  }

  public findEpisodeByTmdb(
    tmdbId: string,
    season: number,
    episode: number,
  ): SimklEpisodeCacheHit | null {
    const row = this.db
      .prepare(`
        SELECT
          m.simkl_id, m.simkl_season, m.simkl_episode, m.episode_type,
          e.slug, e.title, e.anime_type, e.status, e.fetched_at
        FROM simkl_episode_map m
        JOIN simkl_entries e ON e.simkl_id = m.simkl_id
        WHERE m.tmdb_id = ? AND m.tmdb_season = ? AND m.tmdb_episode = ?
        ORDER BY
          CASE WHEN m.episode_type = 'episode' THEN 0 ELSE 1 END ASC,
          m.simkl_season DESC,
          e.fetched_at DESC
        LIMIT 1
      `)
      .get(tmdbId, season, episode) as {
      simkl_id: number;
      simkl_season: number;
      simkl_episode: number;
      episode_type: 'episode' | 'special';
      slug: string | null;
      title: string | null;
      anime_type: string | null;
      status: string | null;
      fetched_at: number;
    } | null;

    if (!row) return null;
    return {
      simklId: row.simkl_id,
      slug: row.slug ?? undefined,
      title: row.title ?? undefined,
      animeType: row.anime_type ?? undefined,
      status: row.status ?? undefined,
      simklSeason: row.simkl_season,
      simklEpisode: row.simkl_episode,
      episodeType: row.episode_type,
      fetchedAt: row.fetched_at,
    };
  }

  public getEpisodesForTvdbShow(tvdbId: string): SimklTvdbEpisodeMapRow[] {
    const rows = this.db
      .prepare(`
        SELECT
          m.simkl_id, m.simkl_season, m.simkl_episode, m.episode_type,
          m.tvdb_season, m.tvdb_episode,
          e.slug, e.title, e.anime_type, e.status, e.fetched_at
        FROM simkl_episode_map m
        JOIN simkl_entries e ON e.simkl_id = m.simkl_id
        WHERE m.tvdb_id = ? AND m.tvdb_season IS NOT NULL AND m.tvdb_episode IS NOT NULL
        ORDER BY
          CASE WHEN m.episode_type = 'episode' THEN 0 ELSE 1 END ASC,
          m.simkl_season DESC,
          e.fetched_at DESC
      `)
      .all(tvdbId) as Array<{
      simkl_id: number;
      simkl_season: number;
      simkl_episode: number;
      episode_type: 'episode' | 'special';
      tvdb_season: number;
      tvdb_episode: number;
      slug: string | null;
      title: string | null;
      anime_type: string | null;
      status: string | null;
      fetched_at: number;
    }>;

    return rows.map((row) => ({
      simklId: row.simkl_id,
      slug: row.slug ?? undefined,
      title: row.title ?? undefined,
      animeType: row.anime_type ?? undefined,
      status: row.status ?? undefined,
      simklSeason: row.simkl_season,
      simklEpisode: row.simkl_episode,
      episodeType: row.episode_type,
      fetchedAt: row.fetched_at,
      tvdbSeason: row.tvdb_season,
      tvdbEpisode: row.tvdb_episode,
    }));
  }

  public getEpisodesForTmdbShow(tmdbId: string): SimklTmdbEpisodeMapRow[] {
    const rows = this.db
      .prepare(`
        SELECT
          m.simkl_id, m.simkl_season, m.simkl_episode, m.episode_type,
          m.tmdb_season, m.tmdb_episode,
          e.slug, e.title, e.anime_type, e.status, e.fetched_at
        FROM simkl_episode_map m
        JOIN simkl_entries e ON e.simkl_id = m.simkl_id
        WHERE m.tmdb_id = ? AND m.tmdb_season IS NOT NULL AND m.tmdb_episode IS NOT NULL
        ORDER BY
          CASE WHEN m.episode_type = 'episode' THEN 0 ELSE 1 END ASC,
          m.simkl_season DESC,
          e.fetched_at DESC
      `)
      .all(tmdbId) as Array<{
      simkl_id: number;
      simkl_season: number;
      simkl_episode: number;
      episode_type: 'episode' | 'special';
      tmdb_season: number;
      tmdb_episode: number;
      slug: string | null;
      title: string | null;
      anime_type: string | null;
      status: string | null;
      fetched_at: number;
    }>;

    return rows.map((row) => ({
      simklId: row.simkl_id,
      slug: row.slug ?? undefined,
      title: row.title ?? undefined,
      animeType: row.anime_type ?? undefined,
      status: row.status ?? undefined,
      simklSeason: row.simkl_season,
      simklEpisode: row.simkl_episode,
      episodeType: row.episode_type,
      fetchedAt: row.fetched_at,
      tmdbSeason: row.tmdb_season,
      tmdbEpisode: row.tmdb_episode,
    }));
  }

  public getLookup(lookupKey: string): SimklLookupCacheRow | null {
    const row = this.db
      .prepare('SELECT lookup_key, simkl_id, fetched_at FROM simkl_lookup_cache WHERE lookup_key = ?')
      .get(lookupKey) as {
      lookup_key: string;
      simkl_id: number | null;
      fetched_at: number;
    } | null;

    if (!row) return null;
    return {
      lookupKey: row.lookup_key,
      simklId: row.simkl_id,
      fetchedAt: row.fetched_at,
    };
  }

  public setLookup(lookupKey: string, simklId: number | null, fetchedAt: number = Date.now()): void {
    this.db
      .prepare(`
        INSERT INTO simkl_lookup_cache (lookup_key, simkl_id, fetched_at)
        VALUES (?, ?, ?)
        ON CONFLICT(lookup_key) DO UPDATE SET
          simkl_id = excluded.simkl_id,
          fetched_at = excluded.fetched_at
      `)
      .run(lookupKey, simklId, fetchedAt);
  }

  public deleteEntry(simklId: number): void {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM simkl_lookup_cache WHERE simkl_id = ?').run(simklId);
      this.db.prepare('DELETE FROM simkl_entries WHERE simkl_id = ?').run(simklId);
    });
    tx();
  }

  public clearAll(): void {
    const tx = this.db.transaction(() => {
      this.db.run('DELETE FROM simkl_ext_anilist_map;');
      this.db.run('DELETE FROM simkl_episode_map;');
      this.db.run('DELETE FROM simkl_entries;');
      this.db.run('DELETE FROM simkl_lookup_cache;');
    });
    tx();
  }

  public close(): void {
    this.db.close();
  }
}

let defaultSimklCacheDb: SimklCacheDatabase | null = null;

export const getDefaultSimklCacheDb = (customPath?: string): SimklCacheDatabase => {
  const targetPath = getSimklCacheDbPath(customPath);
  if (defaultSimklCacheDb && defaultSimklCacheDb.dbPath === targetPath) {
    return defaultSimklCacheDb;
  }
  if (defaultSimklCacheDb) {
    defaultSimklCacheDb.close();
  }
  defaultSimklCacheDb = new SimklCacheDatabase(targetPath);
  return defaultSimklCacheDb;
};

export const setDefaultSimklCacheDb = (db: SimklCacheDatabase | null): void => {
  if (defaultSimklCacheDb && defaultSimklCacheDb !== db) {
    defaultSimklCacheDb.close();
  }
  defaultSimklCacheDb = db;
};

export const closeDefaultSimklCacheDb = (): void => {
  if (defaultSimklCacheDb) {
    defaultSimklCacheDb.close();
    defaultSimklCacheDb = null;
  }
};
