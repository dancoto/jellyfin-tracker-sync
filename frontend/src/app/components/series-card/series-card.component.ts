import { Component, computed, input, output, signal } from '@angular/core';
import { CatalogEpisode, CatalogShow, OfficialEpisodeInfo, RawEpisodeOverride, RawShowOverride } from '../../models/types';
import { EpisodeRowComponent } from '../episode-row/episode-row.component';
import {
  isEpisodeMissingAniDB,
  isEpisodeMissingAniList,
  isEpisodeOnDisk,
  isEpisodeOverridden,
  isEpisodeSkipped,
  isEpisodeSkippedAniDB,
} from '../../stores/overrides.store.utils';

import { MatExpansionPanel, MatExpansionPanelContent, MatExpansionPanelHeader, MatExpansionPanelTitle } from '@angular/material/expansion';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { MatProgressSpinner } from '@angular/material/progress-spinner';

export interface EpisodeViewItem {
  epNum: string;
  episode: CatalogEpisode;
  exists: boolean;
  official: OfficialEpisodeInfo | null;
  override: RawEpisodeOverride | undefined;
}

export interface SeasonViewItem {
  seasonNum: string;
  label: string;
  episodes: EpisodeViewItem[];
  seasonMissing: number;
  seasonMissingAnidb: number;
  seasonOverridden: number;
  seasonSkipped: number;
  isSeasonAllSkipped: boolean;
  anilistUrl?: string;
  anidbUrl?: string;
}

@Component({
  selector: 'app-series-card',
  imports: [
    EpisodeRowComponent,
    MatExpansionPanel,
    MatExpansionPanelContent,
    MatExpansionPanelHeader,
    MatExpansionPanelTitle,
    MatButton,
    MatIcon,
    MatTooltip,
    MatProgressSpinner,
  ],
  templateUrl: './series-card.component.html',
  styleUrl: './series-card.component.css',
})
export class SeriesCardComponent {
  tvdbId = input.required<string>();
  show = input.required<CatalogShow>();
  overrideShow = input<RawShowOverride | undefined>();
  officialShow = input<Record<string, Record<string, OfficialEpisodeInfo | null>> | undefined>();
  isModified = input<boolean>(false);
  isOpen = input<boolean>(false);
  isSyncing = input<boolean>(false);

  toggleOpen = output<void>();
  syncSeries = output<string>();
  saveSeries = output<string>();
  cancelSeries = output<string>();
  updateEpisode = output<{
    seasonNum: string;
    epNum: string;
    field: 'anilistId' | 'anilistEpisode' | 'anidbId' | 'anidbEpisode';
    value: string;
  }>();
  useOfficialEpisode = output<{ seasonNum: string; epNum: string; provider?: 'anilist' | 'anidb' | 'all' }>();
  toggleSkipEpisode = output<{ seasonNum: string; epNum: string; provider?: 'anilist' | 'anidb' }>();
  clearOverrideEpisode = output<{ seasonNum: string; epNum: string; provider?: 'anilist' | 'anidb' | 'all' }>();
  applyBatchSeason = output<{ seasonNum: string; anilistId?: number; anidbId?: number; provider: 'anilist' | 'anidb' }>();
  applyOfficialSeason = output<{ seasonNum: string; provider?: 'anilist' | 'anidb' | 'all' }>();
  skipUnmappedSeason = output<{ seasonNum: string; provider?: 'anilist' | 'anidb' | 'all' }>();

  isTvdbNumeric = computed(() => {
    const id = this.tvdbId();
    return Boolean(id && /^\d+$/.test(id.trim()));
  });

  tmdbIdValue = computed(() => {
    const raw = this.show().tmdbId?.trim();
    if (raw) return raw;
    const id = this.tvdbId().trim();
    if (id.startsWith('tmdb-')) {
      return id.slice('tmdb-'.length).trim();
    }
    return '';
  });

  tmdbUrl = computed(() => {
    const id = this.tmdbIdValue();
    if (!id) return undefined;
    const type = this.isMovie() ? 'movie' : 'tv';
    return `https://www.themoviedb.org/${type}/${encodeURIComponent(id)}`;
  });

  anidbSearchUrl = computed(() => {
    const query = encodeURIComponent(this.show().title || '');
    return `https://anidb.net/anime/?adb.search=${query}&do.search=1`;
  });

  batchInputs = signal<Record<string, string>>({});
  anidbBatchInputs = signal<Record<string, string>>({});

  onExpandedChange(expanded: boolean) {
    if (expanded !== this.isOpen()) {
      this.toggleOpen.emit();
    }
  }

  getOfficialEp(seasonNum: string, epNum: string): OfficialEpisodeInfo | null {
    return this.officialShow()?.[seasonNum]?.[epNum] ?? null;
  }

  getOverrideEp(seasonNum: string, epNum: string): RawEpisodeOverride | undefined {
    return this.overrideShow()?.seasons?.[seasonNum]?.episodes?.[epNum];
  }

  isEpSkipped(seasonNum: string, epNum: string): boolean {
    return isEpisodeSkipped(this.getOverrideEp(seasonNum, epNum));
  }

  isEpSkippedAnidb(seasonNum: string, epNum: string): boolean {
    return isEpisodeSkippedAniDB(this.getOverrideEp(seasonNum, epNum));
  }

  isEpMissingAniList(seasonNum: string, epNum: string): boolean {
    return isEpisodeMissingAniList(
      this.getOverrideEp(seasonNum, epNum),
      this.getOfficialEp(seasonNum, epNum)
    );
  }

  isEpMissingAnidb(seasonNum: string, epNum: string): boolean {
    return isEpisodeMissingAniDB(
      this.getOverrideEp(seasonNum, epNum),
      this.getOfficialEp(seasonNum, epNum)
    );
  }

  isEpOverridden(seasonNum: string, epNum: string): boolean {
    return isEpisodeOverridden(
      this.getOverrideEp(seasonNum, epNum),
      this.getOfficialEp(seasonNum, epNum)
    );
  }

  isMovie = computed(() => {
    if (this.show().isMovie !== undefined) {
      return Boolean(this.show().isMovie);
    }
    const seasons = Object.keys(this.show().seasons || {});
    if (seasons.length === 1 && seasons[0] === '0') {
      const eps = Object.keys(this.show().seasons['0']?.episodes || {});
      if (eps.length === 1 && eps[0] === '1') {
        const epName = this.show().seasons['0']?.episodes['1']?.name;
        if (epName === 'Movie' || epName === this.show().title) {
          return true;
        }
      }
    }
    return false;
  });

  showStats = computed(() => {
    let missing = 0;
    let missingAnidb = 0;
    let overridden = 0;
    let skipped = 0;
    let total = 0;

    const s = this.show();
    for (const [, season] of Object.entries(s.seasons || {})) {
      const sNum = String(season.seasonNumber);
      for (const [eKey, ep] of Object.entries(season.episodes || {})) {
        total++;
        const onDisk = isEpisodeOnDisk(ep, s);
        const alSkipped = this.isEpSkipped(sNum, eKey);
        const adbSkipped = this.isEpSkippedAnidb(sNum, eKey);

        if (alSkipped || adbSkipped) {
          skipped++;
        }
        if (!alSkipped && this.isEpMissingAniList(sNum, eKey) && onDisk) {
          missing++;
        }
        if (!adbSkipped && this.isEpMissingAnidb(sNum, eKey) && onDisk) {
          missingAnidb++;
        }
        if (this.isEpOverridden(sNum, eKey)) {
          overridden++;
        }
      }
    }

    return { missing, missingAnidb, overridden, skipped, total };
  });

  sortedSeasons = computed<SeasonViewItem[]>(() => {
    const s = this.show();
    return Object.entries(s.seasons || {})
      .sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10))
      .map(([seasonNum, season]) => {
        const rawEpisodes = Object.entries(season.episodes || {}).sort(
          ([a], [b]) => parseInt(a, 10) - parseInt(b, 10),
        );

        let seasonMissing = 0;
        let seasonMissingAnidb = 0;
        let seasonOverridden = 0;
        let seasonSkipped = 0;
        let primaryAnilistId: number | null = null;
        let primaryAnidbId: number | null = null;

        const episodes: EpisodeViewItem[] = rawEpisodes.map(([epNum, epObj]) => {
          const exists = isEpisodeOnDisk(epObj, s);
          const official = this.getOfficialEp(seasonNum, epNum);
          const override = this.getOverrideEp(seasonNum, epNum);

          const alSkipped = isEpisodeSkipped(override);
          const adbSkipped = isEpisodeSkippedAniDB(override);

          if (alSkipped || adbSkipped) {
            seasonSkipped++;
          }
          if (!alSkipped && isEpisodeMissingAniList(override, official) && exists) {
            seasonMissing++;
          }
          if (!adbSkipped && isEpisodeMissingAniDB(override, official) && exists) {
            seasonMissingAnidb++;
          }
          if (isEpisodeOverridden(override, official)) {
            seasonOverridden++;
          }

          if (primaryAnilistId === null) {
            if (override && typeof override.anilistId === 'number') {
              primaryAnilistId = override.anilistId;
            } else if (override?.anilistId !== null && official?.anilistId) {
              primaryAnilistId = official.anilistId;
            }
          }

          if (primaryAnidbId === null) {
            if (override && typeof override.anidbId === 'number') {
              primaryAnidbId = override.anidbId;
            } else if (override?.anidbId !== null && official?.anidbId) {
              primaryAnidbId = official.anidbId;
            }
          }

          return {
            epNum,
            episode: epObj,
            exists,
            official,
            override,
          };
        });

        const isSeasonAllSkipped = seasonSkipped === episodes.length && episodes.length > 0;

        const seasonName = season.name?.trim();
        let label: string;
        if (seasonNum === '0') {
          label = 'Specials (Season 0)';
        } else if (seasonName && !/^season\s*\d+$/i.test(seasonName)) {
          label = seasonName.toLowerCase().startsWith(`season ${seasonNum}`.toLowerCase())
            ? seasonName
            : `Season ${seasonNum}: ${seasonName}`;
        } else {
          label = `Season ${seasonNum}`;
        }

        const anilistUrl = primaryAnilistId
          ? `https://anilist.co/anime/${primaryAnilistId}`
          : undefined;
        const anidbUrl = primaryAnidbId
          ? `https://anidb.net/anime/${primaryAnidbId}`
          : undefined;

        return {
          seasonNum,
          label,
          episodes,
          seasonMissing,
          seasonMissingAnidb,
          seasonOverridden,
          seasonSkipped,
          isSeasonAllSkipped,
          anilistUrl,
          anidbUrl,
        };
      });
  });

  updateBatchInput(seasonNum: string, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.batchInputs.update(current => ({ ...current, [seasonNum]: value }));
  }

  handleApplyBatch(seasonNum: string) {
    const val = this.batchInputs()[seasonNum]?.trim();
    if (!val) return;
    const num = parseInt(val, 10);
    if (Number.isInteger(num)) {
      this.applyBatchSeason.emit({ seasonNum, anilistId: num, provider: 'anilist' });
      this.batchInputs.update(current => ({ ...current, [seasonNum]: '' }));
    }
  }

  updateAnidbBatchInput(seasonNum: string, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.anidbBatchInputs.update(current => ({ ...current, [seasonNum]: value }));
  }

  handleApplyAnidbBatch(seasonNum: string) {
    const val = this.anidbBatchInputs()[seasonNum]?.trim();
    if (!val) return;
    const num = parseInt(val, 10);
    if (Number.isInteger(num)) {
      this.applyBatchSeason.emit({ seasonNum, anidbId: num, provider: 'anidb' });
      this.anidbBatchInputs.update(current => ({ ...current, [seasonNum]: '' }));
    }
  }

  handleCancel() {
    this.batchInputs.set({});
    this.anidbBatchInputs.set({});
    this.cancelSeries.emit(this.tvdbId());
  }
}
