import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  AniBridgeIndex,
  computeSeasonPlacement,
  matchAniListTargets,
  placeSpecialFromSiblings,
  type AniBridgeLookup,
  type AniListTargetMapping,
  type MovieClaim,
} from './anibridge';
import {
  AnimeListIndex,
  placeAnimeListSeason,
  placeAnimeListSpecial,
  type AnimeListEntry,
  type AnimeListLookup,
} from './animelist';
import { getCacheDir } from './cache';
import type { AniBridgeEntry, AnimeSeasonSegment, EpisodeKind } from './models';

export const MAPPING_DB_FILE_NAME = 'mappings.db';
export const MAPPING_DB_SCHEMA_VERSION = '1';

const MAX_PLACEMENT_CACHE_SIZE = 1024;
const inFlightBuilds = new Map<string, Promise<void>>();

export interface MappingDbStats {
  hasAniBridge: boolean;
  hasAnimeList: boolean;
  aniBridgeEntries: number;
  aniBridgeTvdbShows: number;
  aniBridgeMovies: number;
  animeListEntries: number;
  animeListTvdbShows: number;
  aniBridgeFingerprint: string;
  animeListFingerprint: string;
}

export interface BuildMappingDbOptions {
  dbPath: string;
  aniBridgePath?: string | null;
  animeListPath?: string | null;
}

export interface EnsureMappingDbOptions extends BuildMappingDbOptions {
  forceRebuild?: boolean;
  inProcess?: boolean;
}

export const getMappingDbPath = (cacheDir?: string): string => {
  return resolve(getCacheDir(cacheDir), MAPPING_DB_FILE_NAME);
};

export const getFileFingerprint = (filePath?: string | null): string => {
  if (!filePath || !existsSync(filePath)) {
    return 'none';
  }
  try {
    const stats = statSync(filePath);
    return `${stats.size}:${Math.trunc(stats.mtimeMs)}`;
  } catch {
    return 'none';
  }
};

const createSchema = (db: Database): void => {
  db.run(`
    CREATE TABLE meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) WITHOUT ROWID;
  `);

  db.run(`
    CREATE TABLE ab_entries_by_tvdb (
      series_key TEXT PRIMARY KEY,
      entries_json TEXT NOT NULL
    );
  `);

  db.run(`
    CREATE TABLE ab_entries_by_tmdb (
      tmdb_id TEXT PRIMARY KEY,
      entries_json TEXT NOT NULL
    );
  `);

  db.run(`
    CREATE TABLE ab_tmdb_to_tvdb (
      tmdb_id TEXT PRIMARY KEY,
      tvdb_id TEXT NOT NULL
    ) WITHOUT ROWID;
  `);

  db.run(`
    CREATE TABLE ab_anilist_by_anime_scope (
      scope_key TEXT PRIMARY KEY,
      targets_json TEXT NOT NULL
    );
  `);

  db.run(`
    CREATE TABLE ab_anilist_by_tvdb_season (
      season_key TEXT PRIMARY KEY,
      targets_json TEXT NOT NULL
    );
  `);

  db.run(`
    CREATE TABLE ab_anilist_by_tmdb_season (
      season_key TEXT PRIMARY KEY,
      targets_json TEXT NOT NULL
    );
  `);

  db.run(`
    CREATE TABLE ab_movies (
      movie_key TEXT PRIMARY KEY,
      anime_id TEXT NOT NULL,
      episode_number INTEGER NOT NULL,
      kind TEXT NOT NULL
    ) WITHOUT ROWID;
  `);

  db.run(`
    CREATE TABLE ab_anilist_movies (
      movie_key TEXT PRIMARY KEY,
      media_id INTEGER NOT NULL,
      episode_number INTEGER NOT NULL
    ) WITHOUT ROWID;
  `);

  db.run(`
    CREATE TABLE al_entries_by_tvdb (
      series_key TEXT PRIMARY KEY,
      entries_json TEXT NOT NULL
    );
  `);

  db.run(`
    CREATE TABLE al_movies (
      movie_key TEXT PRIMARY KEY,
      anime_id TEXT NOT NULL,
      episode_number INTEGER NOT NULL
    ) WITHOUT ROWID;
  `);
};

/**
 * Checks whether an existing SQLite mapping DB matches the schema version and
 * current file fingerprints of the cached AniBridge / Anime-Lists source files.
 */
export const isMappingDbFresh = (
  dbPath: string,
  aniBridgePath?: string | null,
  animeListPath?: string | null,
): boolean => {
  if (!existsSync(dbPath)) {
    return false;
  }

  let db: Database | null = null;
  try {
    db = new Database(dbPath, { readonly: true });
    const rows = db.query('SELECT key, value FROM meta').all() as Array<{
      key: string;
      value: string;
    }>;
    const meta = new Map<string, string>();
    for (const row of rows) {
      meta.set(row.key, row.value);
    }

    if (meta.get('schema_version') !== MAPPING_DB_SCHEMA_VERSION) {
      return false;
    }

    const expectedAb = getFileFingerprint(aniBridgePath);
    const expectedAl = getFileFingerprint(animeListPath);

    return (
      meta.get('anibridge_fingerprint') === expectedAb &&
      meta.get('animelist_fingerprint') === expectedAl
    );
  } catch {
    return false;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
};

/**
 * Builds a fresh SQLite mapping database in a temporary file and atomically swaps it into place.
 * Intended to run inside a short-lived child process so peak JSON/XML parse memory is returned to the OS.
 */
export const buildMappingDbInProcess = (options: BuildMappingDbOptions): MappingDbStats => {
  const { dbPath, aniBridgePath, animeListPath } = options;
  const dir = dirname(dbPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  const tmpPath = `${dbPath}.tmp.${process.pid}.${Date.now()}`;
  const abFingerprint = getFileFingerprint(aniBridgePath);
  const alFingerprint = getFileFingerprint(animeListPath);

  let aniBridgeIndex: AniBridgeIndex | null = null;
  if (aniBridgePath && existsSync(aniBridgePath)) {
    const content = readFileSync(aniBridgePath, 'utf-8');
    aniBridgeIndex = AniBridgeIndex.parse(content);
  }

  let animeListIndex: AnimeListIndex | null = null;
  if (animeListPath && existsSync(animeListPath)) {
    const content = readFileSync(animeListPath, 'utf-8');
    animeListIndex = AnimeListIndex.parse(content);
  }

  const stats: MappingDbStats = {
    hasAniBridge: aniBridgeIndex !== null,
    hasAnimeList: animeListIndex !== null,
    aniBridgeEntries: aniBridgeIndex?.entriesByAnimeId.size ?? 0,
    aniBridgeTvdbShows: aniBridgeIndex?.entriesByTvdb.size ?? 0,
    aniBridgeMovies: aniBridgeIndex?.moviesByKey.size ?? 0,
    animeListEntries: animeListIndex?.entriesByAnimeId.size ?? 0,
    animeListTvdbShows: animeListIndex?.entriesByTvdb.size ?? 0,
    aniBridgeFingerprint: abFingerprint,
    animeListFingerprint: alFingerprint,
  };

  let db: Database | null = null;
  try {
    db = new Database(tmpPath);
    db.run('PRAGMA journal_mode = DELETE;');
    db.run('PRAGMA synchronous = OFF;');
    db.run('PRAGMA temp_store = MEMORY;');

    createSchema(db);

    const insMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    const insAbTvdb = db.prepare(
      'INSERT INTO ab_entries_by_tvdb (series_key, entries_json) VALUES (?, ?)',
    );
    const insAbTmdb = db.prepare(
      'INSERT INTO ab_entries_by_tmdb (tmdb_id, entries_json) VALUES (?, ?)',
    );
    const insAbTmdbToTvdb = db.prepare(
      'INSERT INTO ab_tmdb_to_tvdb (tmdb_id, tvdb_id) VALUES (?, ?)',
    );
    const insAbAlScope = db.prepare(
      'INSERT INTO ab_anilist_by_anime_scope (scope_key, targets_json) VALUES (?, ?)',
    );
    const insAbAlTvdb = db.prepare(
      'INSERT INTO ab_anilist_by_tvdb_season (season_key, targets_json) VALUES (?, ?)',
    );
    const insAbAlTmdb = db.prepare(
      'INSERT INTO ab_anilist_by_tmdb_season (season_key, targets_json) VALUES (?, ?)',
    );
    const insAbMovie = db.prepare(
      'INSERT INTO ab_movies (movie_key, anime_id, episode_number, kind) VALUES (?, ?, ?, ?)',
    );
    const insAbAlMovie = db.prepare(
      'INSERT INTO ab_anilist_movies (movie_key, media_id, episode_number) VALUES (?, ?, ?)',
    );
    const insAlTvdb = db.prepare(
      'INSERT INTO al_entries_by_tvdb (series_key, entries_json) VALUES (?, ?)',
    );
    const insAlMovie = db.prepare(
      'INSERT INTO al_movies (movie_key, anime_id, episode_number) VALUES (?, ?, ?)',
    );

    db.transaction(() => {
      if (aniBridgeIndex) {
        for (const [seriesKey, entries] of aniBridgeIndex.entriesByTvdb) {
          insAbTvdb.run(seriesKey, JSON.stringify(entries));
        }
        for (const [tmdbId, entries] of aniBridgeIndex.entriesByTmdb) {
          insAbTmdb.run(tmdbId, JSON.stringify(entries));
        }
        for (const [tmdbId, tvdbId] of aniBridgeIndex.tmdbToTvdbShow) {
          insAbTmdbToTvdb.run(tmdbId, tvdbId);
        }
        for (const [scopeKey, targets] of aniBridgeIndex.anilistByAnimeScope) {
          insAbAlScope.run(scopeKey, JSON.stringify(targets));
        }
        for (const [seasonKey, targets] of aniBridgeIndex.anilistByTvdbSeason) {
          insAbAlTvdb.run(seasonKey, JSON.stringify(targets));
        }
        for (const [seasonKey, targets] of aniBridgeIndex.anilistByTmdbSeason) {
          insAbAlTmdb.run(seasonKey, JSON.stringify(targets));
        }
        for (const [movieKey, claim] of aniBridgeIndex.moviesByKey) {
          insAbMovie.run(movieKey, claim.animeId, claim.episodeNumber, claim.kind);
        }
        for (const [movieKey, movie] of aniBridgeIndex.anilistMoviesByKey) {
          insAbAlMovie.run(movieKey, movie.mediaId, movie.episodeNumber);
        }
      }

      if (animeListIndex) {
        for (const [seriesKey, entries] of animeListIndex.entriesByTvdb) {
          insAlTvdb.run(seriesKey, JSON.stringify(entries));
        }
        for (const [movieKey, movie] of animeListIndex.moviesByKey) {
          insAlMovie.run(movieKey, movie.animeId, movie.episodeNumber);
        }
      }

      insMeta.run('schema_version', MAPPING_DB_SCHEMA_VERSION);
      insMeta.run('anibridge_fingerprint', stats.aniBridgeFingerprint);
      insMeta.run('animelist_fingerprint', stats.animeListFingerprint);
      insMeta.run('has_anibridge', stats.hasAniBridge ? '1' : '0');
      insMeta.run('has_animelist', stats.hasAnimeList ? '1' : '0');
      insMeta.run('anibridge_entries', String(stats.aniBridgeEntries));
      insMeta.run('anibridge_tvdb_shows', String(stats.aniBridgeTvdbShows));
      insMeta.run('anibridge_movies', String(stats.aniBridgeMovies));
      insMeta.run('animelist_entries', String(stats.animeListEntries));
      insMeta.run('animelist_tvdb_shows', String(stats.animeListTvdbShows));
      insMeta.run('built_at', new Date().toISOString());
    })();

    db.close();
    db = null;

    renameSync(tmpPath, dbPath);
    return stats;
  } catch (error) {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
    if (existsSync(tmpPath)) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
    throw error;
  }
};

/**
 * Ensures the SQLite mapping database exists and matches the current source files.
 * Spawns a short-lived Bun subprocess by default so peak JSON/XML parsing memory
 * does not inflate the main server process RSS.
 */
export const ensureMappingDb = async (
  options: EnsureMappingDbOptions,
): Promise<{ rebuilt: boolean }> => {
  const { dbPath, aniBridgePath, animeListPath, forceRebuild, inProcess } = options;

  if (!forceRebuild && isMappingDbFresh(dbPath, aniBridgePath, animeListPath)) {
    return { rebuilt: false };
  }

  const existingBuild = inFlightBuilds.get(dbPath);
  if (existingBuild) {
    await existingBuild;
    return { rebuilt: true };
  }

  const buildPromise = (async () => {
    if (inProcess) {
      buildMappingDbInProcess({ dbPath, aniBridgePath, animeListPath });
      return;
    }

    const builderScript = join(import.meta.dir, 'mapping-db-builder.ts');
    const args = [process.execPath, builderScript, '--out', dbPath];
    if (aniBridgePath) {
      args.push('--anibridge', aniBridgePath);
    }
    if (animeListPath) {
      args.push('--animelist', animeListPath);
    }

    const proc = Bun.spawn(args, {
      stdout: 'ignore',
      stderr: 'pipe',
    });

    const stderrText = await new Response(proc.stderr).text();
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      throw new Error(
        `Mapping DB builder subprocess failed (exit ${exitCode}): ${stderrText.trim() || 'unknown error'}`,
      );
    }
  })();

  inFlightBuilds.set(dbPath, buildPromise);
  try {
    await buildPromise;
    return { rebuilt: true };
  } finally {
    inFlightBuilds.delete(dbPath);
  }
};

export class AniBridgeSqliteIndex implements AniBridgeLookup {
  private readonly placements = new Map<string, AnimeSeasonSegment[]>();

  private readonly qEntriesByTvdb;
  private readonly qEntriesByTmdb;
  private readonly qTmdbToTvdb;
  private readonly qAniListByScope;
  private readonly qAniListByTvdbSeason;
  private readonly qAniListByTmdbSeason;
  private readonly qMovie;
  private readonly qAniListMovie;

  constructor(db: Database) {
    this.qEntriesByTvdb = db.query<{ entries_json: string }, [string]>(
      'SELECT entries_json FROM ab_entries_by_tvdb WHERE series_key = ?',
    );
    this.qEntriesByTmdb = db.query<{ entries_json: string }, [string]>(
      'SELECT entries_json FROM ab_entries_by_tmdb WHERE tmdb_id = ?',
    );
    this.qTmdbToTvdb = db.query<{ tvdb_id: string }, [string]>(
      'SELECT tvdb_id FROM ab_tmdb_to_tvdb WHERE tmdb_id = ?',
    );
    this.qAniListByScope = db.query<{ targets_json: string }, [string]>(
      'SELECT targets_json FROM ab_anilist_by_anime_scope WHERE scope_key = ?',
    );
    this.qAniListByTvdbSeason = db.query<{ targets_json: string }, [string]>(
      'SELECT targets_json FROM ab_anilist_by_tvdb_season WHERE season_key = ?',
    );
    this.qAniListByTmdbSeason = db.query<{ targets_json: string }, [string]>(
      'SELECT targets_json FROM ab_anilist_by_tmdb_season WHERE season_key = ?',
    );
    this.qMovie = db.query<{ anime_id: string; episode_number: number; kind: string }, [string]>(
      'SELECT anime_id, episode_number, kind FROM ab_movies WHERE movie_key = ?',
    );
    this.qAniListMovie = db.query<{ media_id: number; episode_number: number }, [string]>(
      'SELECT media_id, episode_number FROM ab_anilist_movies WHERE movie_key = ?',
    );
  }

  public getEntriesForShow(seriesKey: string): AniBridgeEntry[] | null {
    const row = this.qEntriesByTvdb.get(seriesKey);
    return row ? (JSON.parse(row.entries_json) as AniBridgeEntry[]) : null;
  }

  public getEntriesForTmdbShow(tmdbId: string): AniBridgeEntry[] | null {
    const row = this.qEntriesByTmdb.get(tmdbId);
    if (row) {
      return JSON.parse(row.entries_json) as AniBridgeEntry[];
    }
    const mapped = this.qTmdbToTvdb.get(tmdbId);
    return mapped ? this.getEntriesForShow(mapped.tvdb_id) : null;
  }

  public placeSeason(siblings: AniBridgeEntry[], seasonNumber: number): AnimeSeasonSegment[] {
    if (seasonNumber < 1 || siblings.length === 0) {
      return [];
    }

    const seriesKey = siblings[0]!.seriesKey;
    const memoKey = `${seriesKey}/${seasonNumber}`;
    const cached = this.placements.get(memoKey);
    if (cached) {
      return cached;
    }

    const placed = computeSeasonPlacement(siblings, seasonNumber);
    if (this.placements.size >= MAX_PLACEMENT_CACHE_SIZE) {
      this.placements.clear();
    }
    this.placements.set(memoKey, placed);
    return placed;
  }

  public placeSpecial(
    siblings: AniBridgeEntry[],
    episodeNumber: number,
  ): { animeId: string; episodeNumber: number; kind: EpisodeKind } | null {
    return placeSpecialFromSiblings(siblings, episodeNumber);
  }

  public resolveMovie(tmdbId?: string, imdbId?: string, tvdbId?: string): MovieClaim | null {
    const keys: string[] = [];
    if (tmdbId) keys.push(`tmdb:${tmdbId}`);
    if (imdbId) keys.push(`imdb:${imdbId.toLowerCase()}`);
    if (tvdbId) keys.push(`tvdb:${tvdbId}`);

    for (const key of keys) {
      const row = this.qMovie.get(key);
      if (row) {
        return {
          animeId: row.anime_id,
          episodeNumber: row.episode_number,
          kind: row.kind as EpisodeKind,
        };
      }
    }
    return null;
  }

  public resolveAniList(
    animeId: string,
    kind: EpisodeKind,
    episodeNumber: number,
  ): { mediaId: number; episodeNumber: number } | null {
    const scopeLetter = kind === 'special' ? 'S' : kind === 'other' ? 'O' : 'R';
    const row = this.qAniListByScope.get(`${animeId}:${scopeLetter}`);
    if (!row) return null;
    const targets = JSON.parse(row.targets_json) as AniListTargetMapping[];
    return matchAniListTargets(targets, episodeNumber);
  }

  public resolveAniListFromTvdb(
    tvdbId: string,
    seasonNumber: number,
    episodeNumber: number,
  ): { mediaId: number; episodeNumber: number } | null {
    const row = this.qAniListByTvdbSeason.get(`${tvdbId}:${seasonNumber}`);
    if (!row) return null;
    const targets = JSON.parse(row.targets_json) as AniListTargetMapping[];
    return matchAniListTargets(targets, episodeNumber);
  }

  public resolveAniListFromTmdb(
    tmdbId: string,
    seasonNumber: number,
    episodeNumber: number,
  ): { mediaId: number; episodeNumber: number } | null {
    const row = this.qAniListByTmdbSeason.get(`${tmdbId}:${seasonNumber}`);
    if (!row) return null;
    const targets = JSON.parse(row.targets_json) as AniListTargetMapping[];
    return matchAniListTargets(targets, episodeNumber);
  }

  public resolveAniListMovie(
    tmdbId?: string,
    imdbId?: string,
    tvdbId?: string,
  ): { mediaId: number; episodeNumber: number } | null {
    const keys: string[] = [];
    if (tmdbId) keys.push(`tmdb:${tmdbId}`);
    if (imdbId) keys.push(`imdb:${imdbId.toLowerCase()}`);
    if (tvdbId) keys.push(`tvdb:${tvdbId}`);

    for (const key of keys) {
      const row = this.qAniListMovie.get(key);
      if (row) {
        return {
          mediaId: row.media_id,
          episodeNumber: row.episode_number,
        };
      }
    }
    return null;
  }
}

export class AnimeListSqliteIndex implements AnimeListLookup {
  private readonly qEntriesByTvdb;
  private readonly qMovie;

  constructor(db: Database) {
    this.qEntriesByTvdb = db.query<{ entries_json: string }, [string]>(
      'SELECT entries_json FROM al_entries_by_tvdb WHERE series_key = ?',
    );
    this.qMovie = db.query<{ anime_id: string; episode_number: number }, [string]>(
      'SELECT anime_id, episode_number FROM al_movies WHERE movie_key = ?',
    );
  }

  public getEntriesForShow(seriesKey: string): AnimeListEntry[] | null {
    const row = this.qEntriesByTvdb.get(seriesKey);
    return row ? (JSON.parse(row.entries_json) as AnimeListEntry[]) : null;
  }

  public placeSeason(siblings: AnimeListEntry[], seasonNumber: number): AnimeSeasonSegment[] {
    return placeAnimeListSeason(siblings, seasonNumber);
  }

  public placeSpecial(
    siblings: AnimeListEntry[],
    episodeNumber: number,
  ): { animeId: string; episodeNumber: number; kind: EpisodeKind } | null {
    return placeAnimeListSpecial(siblings, episodeNumber);
  }

  public resolveMovie(
    tmdbId?: string,
    imdbId?: string,
    tvdbId?: string,
  ): { animeId: string; episodeNumber: number } | null {
    const keys: string[] = [];
    if (tmdbId) keys.push(`tmdb:${tmdbId}`);
    if (imdbId) keys.push(`imdb:${imdbId.toLowerCase()}`);
    if (tvdbId) keys.push(`tvdb:${tvdbId}`);

    for (const key of keys) {
      const row = this.qMovie.get(key);
      if (row) {
        return {
          animeId: row.anime_id,
          episodeNumber: row.episode_number,
        };
      }
    }
    return null;
  }
}

export class MappingDatabase {
  public readonly dbPath: string;
  public readonly stats: MappingDbStats;
  public readonly aniBridge: AniBridgeSqliteIndex | null;
  public readonly animeList: AnimeListSqliteIndex | null;

  private readonly db: Database;
  private closed = false;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    this.db = new Database(dbPath, { readonly: true });
    // Keep SQLite memory footprint strictly bounded (~1 MB cache, no mmap RSS inflation)
    this.db.run('PRAGMA mmap_size = 0;');
    this.db.run('PRAGMA cache_size = -1024;');

    const rows = this.db.query('SELECT key, value FROM meta').all() as Array<{
      key: string;
      value: string;
    }>;
    const meta = new Map<string, string>();
    for (const row of rows) {
      meta.set(row.key, row.value);
    }

    this.stats = {
      hasAniBridge: meta.get('has_anibridge') === '1',
      hasAnimeList: meta.get('has_animelist') === '1',
      aniBridgeEntries: parseInt(meta.get('anibridge_entries') ?? '0', 10) || 0,
      aniBridgeTvdbShows: parseInt(meta.get('anibridge_tvdb_shows') ?? '0', 10) || 0,
      aniBridgeMovies: parseInt(meta.get('anibridge_movies') ?? '0', 10) || 0,
      animeListEntries: parseInt(meta.get('animelist_entries') ?? '0', 10) || 0,
      animeListTvdbShows: parseInt(meta.get('animelist_tvdb_shows') ?? '0', 10) || 0,
      aniBridgeFingerprint: meta.get('anibridge_fingerprint') ?? 'none',
      animeListFingerprint: meta.get('animelist_fingerprint') ?? 'none',
    };

    this.aniBridge = this.stats.hasAniBridge ? new AniBridgeSqliteIndex(this.db) : null;
    this.animeList = this.stats.hasAnimeList ? new AnimeListSqliteIndex(this.db) : null;
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // ignore
    }
  }
}
