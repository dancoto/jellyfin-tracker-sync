import { Component, computed, input, output, signal } from '@angular/core';
import {
  CachedSimklEpisodeInfo,
  CatalogEpisode,
  CatalogShow,
  OfficialEpisodeInfo,
  RawEpisodeOverride,
  RawShowOverride,
  SimklShowMappingsMap,
} from '../../models/types';
import { EpisodeRowComponent } from '../episode-row/episode-row.component';
import {
  isEpisodeMissingAniList,
  isEpisodeOnDisk,
  isEpisodeOverridden,
  isEpisodeSkipped,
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
  simkl: CachedSimklEpisodeInfo | null;
  override: RawEpisodeOverride | undefined;
}

export interface SeasonViewItem {
  seasonNum: string;
  label: string;
  episodes: EpisodeViewItem[];
  seasonMissing: number;
  seasonOverridden: number;
  seasonSkipped: number;
  isSeasonAllSkipped: boolean;
  anilistUrl?: string;
  simklUrl?: string;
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
  simklShow = input<SimklShowMappingsMap | undefined>();
  isModified = input<boolean>(false);
  isOpen = input<boolean>(false);
  isSyncing = input<boolean>(false);
  isFetchingSimkl = input<boolean>(false);
  mediaServerLabel = input<string>('Jellyfin');

  toggleOpen = output<void>();
  syncSeries = output<string>();
  fetchSimklSeries = output<string>();
  saveSeries = output<string>();
  cancelSeries = output<string>();
  updateEpisode = output<{
    seasonNum: string;
    epNum: string;
    field: 'anilistId' | 'anilistEpisode' | 'simklId' | 'simklEpisode';
    value: string;
  }>();
  useOfficialEpisode = output<{ seasonNum: string; epNum: string }>();
  toggleSkipEpisode = output<{ seasonNum: string; epNum: string }>();
  toggleSkipSimklEpisode = output<{ seasonNum: string; epNum: string }>();
  toggleSimklSpecialEpisode = output<{ seasonNum: string; epNum: string }>();
  clearOverrideEpisode = output<{ seasonNum: string; epNum: string }>();
  applyBatchSeason = output<{ seasonNum: string; anilistId?: number; startEpisode?: number }>();
  applyBatchSimklSeason = output<{ seasonNum: string; simklId?: number; startEpisode?: number }>();
  applyOfficialSeason = output<{ seasonNum: string }>();
  skipUnmappedSeason = output<{ seasonNum: string }>();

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

  simklSearchUrl = computed(() => {
    const q = encodeURIComponent(this.show().title || '');
    return `https://simkl.com/search/?type=anime&q=${q}`;
  });

  batchInputs = signal<Record<string, string>>({});
  batchStartEpInputs = signal<Record<string, string>>({});
  batchSimklInputs = signal<Record<string, string>>({});
  batchSimklStartEpInputs = signal<Record<string, string>>({});

  onExpandedChange(expanded: boolean) {
    if (expanded !== this.isOpen()) {
      this.toggleOpen.emit();
    }
  }

  getOfficialEp(seasonNum: string, epNum: string): OfficialEpisodeInfo | null {
    return this.officialShow()?.[seasonNum]?.[epNum] ?? null;
  }

  getSimklEp(seasonNum: string, epNum: string): CachedSimklEpisodeInfo | null {
    return this.simklShow()?.[seasonNum]?.[epNum] ?? null;
  }

  getOverrideEp(seasonNum: string, epNum: string): RawEpisodeOverride | undefined {
    return this.overrideShow()?.seasons?.[seasonNum]?.episodes?.[epNum];
  }

  isEpSkipped(seasonNum: string, epNum: string): boolean {
    return isEpisodeSkipped(this.getOverrideEp(seasonNum, epNum));
  }

  isEpMissingAniList(seasonNum: string, epNum: string): boolean {
    return isEpisodeMissingAniList(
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
    let overridden = 0;
    let skipped = 0;
    let total = 0;
    let simklMapped = 0;

    const s = this.show();
    for (const [, season] of Object.entries(s.seasons || {})) {
      const sKey = String(season.seasonNumber);
      for (const [eKey, ep] of Object.entries(season.episodes || {})) {
        total++;
        if (this.isEpSkipped(sKey, eKey)) {
          skipped++;
        } else if (this.isEpMissingAniList(sKey, eKey)) {
          if (isEpisodeOnDisk(ep, s)) {
            missing++;
          }
        }
        if (this.isEpOverridden(sKey, eKey)) {
          overridden++;
        }
        const ovr = this.getOverrideEp(sKey, eKey);
        if (!s.isPrivate && !ovr?.skipSimkl && (typeof ovr?.simklId === 'number' || this.getSimklEp(sKey, eKey))) {
          simklMapped++;
        }
      }
    }

    return { missing, overridden, skipped, total, simklMapped };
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
        let seasonOverridden = 0;
        let seasonSkipped = 0;
        let primaryAnilistId: number | null = null;
        let primarySimkl: { id: number; slug?: string } | null = null;

        const episodes: EpisodeViewItem[] = rawEpisodes.map(([epNum, epObj]) => {
          const exists = isEpisodeOnDisk(epObj, s);
          const official = this.getOfficialEp(seasonNum, epNum);
          const simkl = this.getSimklEp(seasonNum, epNum);
          const override = this.getOverrideEp(seasonNum, epNum);

          if (isEpisodeSkipped(override)) {
            seasonSkipped++;
          } else if (isEpisodeMissingAniList(override, official)) {
            if (exists) {
              seasonMissing++;
            }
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

          if (primarySimkl === null && !s.isPrivate && !override?.skipSimkl) {
            if (override && typeof override.simklId === 'number') {
              primarySimkl = { id: override.simklId, slug: simkl?.simklId === override.simklId ? simkl.slug : undefined };
            } else if (simkl) {
              primarySimkl = { id: simkl.simklId, slug: simkl.slug };
            }
          }

          return {
            epNum,
            episode: epObj,
            exists,
            official,
            simkl,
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
        const resolvedPrimarySimkl = primarySimkl as { id: number; slug?: string } | null;
        const simklUrl = resolvedPrimarySimkl
          ? resolvedPrimarySimkl.slug
            ? `https://simkl.com/anime/${resolvedPrimarySimkl.id}/${resolvedPrimarySimkl.slug}`
            : `https://simkl.com/anime/${resolvedPrimarySimkl.id}`
          : undefined;

        return {
          seasonNum,
          label,
          episodes,
          seasonMissing,
          seasonOverridden,
          seasonSkipped,
          isSeasonAllSkipped,
          anilistUrl,
          simklUrl,
        };
      });
  });

  updateBatchInput(seasonNum: string, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.batchInputs.update(current => ({ ...current, [seasonNum]: value }));
  }

  updateBatchStartEpInput(seasonNum: string, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.batchStartEpInputs.update(current => ({ ...current, [seasonNum]: value }));
  }

  handleApplyBatch(seasonNum: string, fallbackStartEp?: number) {
    const idStr = this.batchInputs()[seasonNum]?.trim();
    const startStr = this.batchStartEpInputs()[seasonNum]?.trim();
    const parsedId = idStr ? parseInt(idStr, 10) : undefined;
    const anilistId = parsedId !== undefined && Number.isInteger(parsedId) && parsedId > 0 ? parsedId : undefined;
    const parsedStart = startStr ? parseInt(startStr, 10) : fallbackStartEp;
    const startEpisode =
      parsedStart !== undefined && Number.isInteger(parsedStart) && parsedStart > 0
        ? parsedStart
        : undefined;

    if (anilistId === undefined && startEpisode === undefined) return;
    this.applyBatchSeason.emit({ seasonNum, anilistId, startEpisode });
    this.batchInputs.update(current => ({ ...current, [seasonNum]: '' }));
    this.batchStartEpInputs.update(current => ({ ...current, [seasonNum]: '' }));
  }

  updateBatchSimklInput(seasonNum: string, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.batchSimklInputs.update(current => ({ ...current, [seasonNum]: value }));
  }

  updateBatchSimklStartEpInput(seasonNum: string, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    this.batchSimklStartEpInputs.update(current => ({ ...current, [seasonNum]: value }));
  }

  handleApplyBatchSimkl(seasonNum: string, fallbackStartEp?: number) {
    const idStr = this.batchSimklInputs()[seasonNum]?.trim();
    const startStr = this.batchSimklStartEpInputs()[seasonNum]?.trim();
    const parsedId = idStr ? parseInt(idStr, 10) : undefined;
    const simklId = parsedId !== undefined && Number.isInteger(parsedId) && parsedId > 0 ? parsedId : undefined;
    const parsedStart = startStr ? parseInt(startStr, 10) : fallbackStartEp;
    const startEpisode =
      parsedStart !== undefined && Number.isInteger(parsedStart) && parsedStart > 0
        ? parsedStart
        : undefined;

    if (simklId === undefined && startEpisode === undefined) return;
    this.applyBatchSimklSeason.emit({ seasonNum, simklId, startEpisode });
    this.batchSimklInputs.update(current => ({ ...current, [seasonNum]: '' }));
    this.batchSimklStartEpInputs.update(current => ({ ...current, [seasonNum]: '' }));
  }

  handleCancel() {
    this.batchInputs.set({});
    this.batchStartEpInputs.set({});
    this.batchSimklInputs.set({});
    this.batchSimklStartEpInputs.set({});
    this.cancelSeries.emit(this.tvdbId());
  }
}
