import { Component, computed, input, output } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
import {
  CachedSimklEpisodeInfo,
  OfficialEpisodeInfo,
  RawEpisodeOverride,
} from '../../models/types';
import {
  buildSimklEpisodeUrl,
  isEpisodeMissingAniList,
  isEpisodeOverridden,
  isEpisodeSkipped,
} from '../../stores/overrides.store.utils';

@Component({
  selector: 'tr[app-episode-row]',
  imports: [MatButton, MatTooltip],
  templateUrl: './episode-row.component.html',
  styleUrl: './episode-row.component.css',
  host: {
    '[class]': 'rowClass()',
  },
})
export class EpisodeRowComponent {
  tvdbId = input.required<string>();
  seasonNum = input.required<string>();
  epNum = input.required<string>();
  epName = input.required<string>();
  exists = input<boolean>(false);
  isMovie = input<boolean>(false);
  isPrivate = input<boolean>(false);
  official = input<OfficialEpisodeInfo | null | undefined>();
  simkl = input<CachedSimklEpisodeInfo | null | undefined>();
  override = input<RawEpisodeOverride | undefined>();

  updateField = output<{
    field: 'anilistId' | 'anilistEpisode' | 'simklId' | 'simklEpisode';
    value: string;
  }>();
  useOfficial = output<void>();
  toggleSkip = output<void>();
  toggleSkipSimkl = output<void>();
  toggleSimklSpecial = output<void>();
  clearOverride = output<void>();

  isAniListSkipped = computed(() => isEpisodeSkipped(this.override()));
  isSimklSkipped = computed(() => Boolean(this.override()?.skipSimkl));
  isSimklSpecial = computed(() => {
    const ovr = this.override();
    if (ovr?.skipSimkl) return false;
    if (ovr?.simklSeason !== undefined && ovr?.simklSeason !== null) {
      return ovr.simklSeason === 0;
    }
    if (typeof ovr?.simklId === 'number') {
      return false;
    }
    return this.simkl()?.season === 0;
  });
  isMissingAniList = computed(() =>
    isEpisodeMissingAniList(this.override(), this.official())
  );
  isOverridden = computed(() =>
    isEpisodeOverridden(this.override(), this.official())
  );

  rowClass = computed(() => {
    if (this.isAniListSkipped()) return 'skipped-anilist-row';
    if (this.isMissingAniList() && (this.isMovie() || this.exists())) return 'missing-anilist-row';
    if (this.isOverridden()) return 'overridden-row';
    return '';
  });

  statusPill = computed(() => {
    if (this.isAniListSkipped()) {
      return { text: 'Skipped', class: 'skipped', title: 'AniList scrobbling skipped for this episode' };
    }
    const ovr = this.override();
    const off = this.official();
    if (ovr && typeof ovr.anilistId === 'number') {
      if (off && off.anilistId === ovr.anilistId && off.anilistEpisode === ovr.anilistEpisode) {
        return { text: '✓ Matches', class: 'match', title: 'Matches official AniList mapping' };
      }
      return { text: '⚡ Custom', class: 'custom', title: 'Manual AniList override set (differs from official)' };
    }
    if (ovr && ovr.anilistId === null) {
      return { text: '∅ Unmapped', class: 'missing', title: 'Explicitly unmapped' };
    }
    if (off) {
      return { text: '✓ Official', class: 'using-official', title: `Using official mapping (${off.anilistId})` };
    }
    return { text: 'Missing', class: 'missing', title: 'No AniList mapping exists' };
  });

  simklStatusPill = computed(() => {
    if (this.isSimklSkipped()) {
      return { text: 'Skipped', class: 'skipped', title: 'Simkl scrobbling skipped for this episode' };
    }
    const ovr = this.override();
    if (ovr && typeof ovr.simklId === 'number') {
      return { text: '⚡ Custom', class: 'custom', title: 'Manual Simkl override set' };
    }
    const cached = this.simkl();
    if (cached) {
      return {
        text: cached.matchSource,
        class: 'using-official',
        title: `Cached Simkl match resolved via ${cached.matchSource}`,
      };
    }
    return null;
  });

  idInputPlaceholder = computed(() => {
    if (this.isAniListSkipped()) return 'skipped';
    const ovr = this.override();
    if (ovr && ovr.anilistId === null) return 'null';
    const off = this.official();
    if (off) return String(off.anilistId);
    return 'null';
  });

  isIdNullVal = computed(() => {
    const ovr = this.override();
    return ovr?.anilistId === null || (!ovr?.anilistId && !this.official() && !this.isAniListSkipped());
  });

  anilistIdValue = computed(() => {
    const ovr = this.override();
    if (ovr && typeof ovr.anilistId === 'number') {
      return String(ovr.anilistId);
    }
    return '';
  });

  anilistEpisodeValue = computed(() => {
    const ovr = this.override();
    if (ovr?.anilistEpisode !== undefined && ovr?.anilistEpisode !== null) {
      return ovr.anilistEpisode;
    }
    const off = this.official();
    return off ? off.anilistEpisode : this.epNum();
  });

  anilistBadge = computed(() => {
    const ovr = this.override();
    const off = this.official();
    if (ovr && typeof ovr.anilistId === 'number') {
      const ep =
        ovr.anilistEpisode !== undefined && ovr.anilistEpisode !== null
          ? ovr.anilistEpisode
          : (off ? off.anilistEpisode : this.epNum());
      const matchesOfficial =
        Boolean(off) && off!.anilistId === ovr.anilistId && off!.anilistEpisode === ep;
      const tooltip = matchesOfficial
        ? 'Matches official AniBridge / AnimeList mapping'
        : off
          ? `Manual AniList override (Official: ${off.anilistId} Ep ${off.anilistEpisode})`
          : `Manual AniList override (${ovr.anilistId} Ep ${ep})`;
      return {
        anilistId: ovr.anilistId,
        episode: ep,
        href: `https://anilist.co/anime/${ovr.anilistId}`,
        isOverride: !matchesOfficial,
        tooltip,
      };
    }
    if (ovr && ovr.anilistId === null) {
      return null;
    }
    if (off) {
      return {
        anilistId: off.anilistId,
        episode: off.anilistEpisode,
        href: `https://anilist.co/anime/${off.anilistId}`,
        isOverride: false,
        tooltip: 'Official AniBridge / AnimeList mapping',
      };
    }
    return null;
  });

  simklLink = computed(() => {
    const ovr = this.override();
    const cached = this.simkl();
    if (ovr && typeof ovr.simklId === 'number') {
      const sameCached = cached?.simklId === ovr.simklId ? cached : undefined;
      const effectiveSeason =
        ovr.simklSeason !== undefined && ovr.simklSeason !== null
          ? ovr.simklSeason
          : 1;
      const parsedEp = Number(this.epNum());
      const effectiveEpisode =
        typeof ovr.simklEpisode === 'number'
          ? ovr.simklEpisode
          : (sameCached?.episode ?? (Number.isInteger(parsedEp) ? parsedEp : undefined));
      return buildSimklEpisodeUrl({
        simklId: ovr.simklId,
        slug: sameCached?.slug,
        season: effectiveSeason,
        episode: effectiveEpisode,
        isMovie: this.isMovie(),
        animeType: sameCached?.animeType,
      });
    }
    if (cached) {
      return buildSimklEpisodeUrl({
        simklId: cached.simklId,
        slug: cached.slug,
        season: cached.season,
        episode: cached.episode,
        isMovie: this.isMovie(),
        animeType: cached.animeType,
      });
    }
    return undefined;
  });

  simklTooltip = computed(() => {
    const ovr = this.override();
    const cached = this.simkl();
    if (ovr?.skipSimkl) return 'Simkl scrobbling skipped for this episode';
    if (ovr && typeof ovr.simklId === 'number') {
      const epLabel = this.isSimklSpecial()
        ? `S0E${ovr.simklEpisode ?? this.epNum()}`
        : `Ep ${ovr.simklEpisode ?? this.epNum()}`;
      return `Manual Simkl override (Simkl ${ovr.simklId}, ${epLabel})`;
    }
    if (cached) {
      const parts = [
        cached.title ? `${cached.title}` : `Simkl ${cached.simklId}`,
        cached.animeType ? `[${cached.animeType}]` : '',
        `via ${cached.matchSource}`,
      ].filter(Boolean);
      return parts.join(' · ');
    }
    return 'Not in Simkl cache yet — click "Fetch Simkl" on this series to populate';
  });

  simklIdValue = computed(() => {
    const ovr = this.override();
    if (ovr && typeof ovr.simklId === 'number') {
      return String(ovr.simklId);
    }
    return '';
  });

  simklIdPlaceholder = computed(() => {
    if (this.isSimklSkipped()) return 'skipped';
    const cached = this.simkl();
    return cached ? String(cached.simklId) : 'auto';
  });

  simklEpisodeValue = computed(() => {
    const ovr = this.override();
    if (ovr?.simklEpisode !== undefined && ovr?.simklEpisode !== null) {
      return ovr.simklEpisode;
    }
    const cached = this.simkl();
    return cached ? cached.episode : '';
  });

  simklEpisodePlaceholder = computed(() => {
    const cached = this.simkl();
    return cached ? String(cached.episode) : this.epNum();
  });

  onIdChange(event: Event) {
    const val = (event.target as HTMLInputElement).value;
    this.updateField.emit({ field: 'anilistId', value: val });
  }

  onEpisodeChange(event: Event) {
    const val = (event.target as HTMLInputElement).value;
    this.updateField.emit({ field: 'anilistEpisode', value: val });
  }

  onSimklIdChange(event: Event) {
    const val = (event.target as HTMLInputElement).value;
    this.updateField.emit({ field: 'simklId', value: val });
  }

  onSimklEpisodeChange(event: Event) {
    const val = (event.target as HTMLInputElement).value;
    this.updateField.emit({ field: 'simklEpisode', value: val });
  }
}
