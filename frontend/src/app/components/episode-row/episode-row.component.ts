import { Component, computed, input, output } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
import { OfficialEpisodeInfo, RawEpisodeOverride } from '../../models/types';
import {
  isEpisodeMissingAniDB,
  isEpisodeMissingAniList,
  isEpisodeOverridden,
  isEpisodeSkipped,
  isEpisodeSkippedAniDB,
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
  official = input<OfficialEpisodeInfo | null | undefined>();
  override = input<RawEpisodeOverride | undefined>();

  updateField = output<{
    field: 'anilistId' | 'anilistEpisode' | 'anidbId' | 'anidbEpisode';
    value: string;
  }>();
  useOfficial = output<'anilist' | 'anidb'>();
  toggleSkip = output<'anilist' | 'anidb'>();
  clearOverride = output<'anilist' | 'anidb'>();

  isAniListSkipped = computed(() => isEpisodeSkipped(this.override()));
  isAnidbSkipped = computed(() => isEpisodeSkippedAniDB(this.override()));
  isMissingAniList = computed(() =>
    isEpisodeMissingAniList(this.override(), this.official())
  );
  isMissingAnidb = computed(() =>
    isEpisodeMissingAniDB(this.override(), this.official())
  );
  isOverridden = computed(() =>
    isEpisodeOverridden(this.override(), this.official())
  );

  rowClass = computed(() => {
    const onDisk = this.isMovie() || this.exists();
    if (this.isAniListSkipped() && this.isAnidbSkipped()) return 'skipped-anilist-row';
    if ((this.isMissingAniList() || this.isMissingAnidb()) && onDisk) return 'missing-anilist-row';
    if (this.isOverridden()) return 'overridden-row';
    if (this.isAniListSkipped() || this.isAnidbSkipped()) return 'skipped-anilist-row';
    return '';
  });

  // --- AniList computed state ---
  hasOfficialAniList = computed(() => this.official()?.anilistId !== undefined);

  statusPill = computed(() => {
    if (this.isAniListSkipped()) {
      return { text: '🌸 Skipped', class: 'skipped', title: 'AniList scrobbling skipped for this episode' };
    }
    const ovr = this.override();
    const off = this.official();
    if (ovr && typeof ovr.anilistId === 'number') {
      if (
        off?.anilistId !== undefined &&
        off.anilistId === ovr.anilistId &&
        off.anilistEpisode === ovr.anilistEpisode
      ) {
        return { text: '✓ Matches Official', class: 'match', title: 'Matches official AniList mapping' };
      }
      return { text: '⚡ Overridden', class: 'custom', title: 'Manual AniList override set (differs from official)' };
    }
    if (ovr && ovr.anilistId === null) {
      return { text: '∅ Missing', class: 'missing', title: 'Explicitly unmapped on AniList' };
    }
    if (off?.anilistId !== undefined) {
      return { text: '✓ Using Official', class: 'using-official', title: `Using official AniList mapping (${off.anilistId})` };
    }
    return { text: '🌸 Missing', class: 'missing', title: 'No AniList mapping exists' };
  });

  idInputPlaceholder = computed(() => {
    if (this.isAniListSkipped()) return 'skipped';
    const ovr = this.override();
    if (ovr && ovr.anilistId === null) return 'null';
    const off = this.official();
    if (off?.anilistId !== undefined) return String(off.anilistId);
    return 'null';
  });

  isIdNullVal = computed(() => {
    const ovr = this.override();
    return (
      ovr?.anilistId === null ||
      (!ovr?.anilistId && !this.hasOfficialAniList() && !this.isAniListSkipped())
    );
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
    return off?.anilistEpisode !== undefined ? off.anilistEpisode : this.epNum();
  });

  // --- AniDB computed state ---
  hasOfficialAnidb = computed(() => this.official()?.anidbId !== undefined);

  anidbStatusPill = computed(() => {
    if (this.isAnidbSkipped()) {
      return { text: '📦 Skipped', class: 'skipped', title: 'AniDB mapping skipped for this episode (Simkl falls back to AniList/TVDB)' };
    }
    const ovr = this.override();
    const off = this.official();
    if (ovr && typeof ovr.anidbId === 'number') {
      if (
        off?.anidbId !== undefined &&
        off.anidbId === ovr.anidbId &&
        off.anidbEpisode === ovr.anidbEpisode
      ) {
        return { text: '✓ Matches Official', class: 'match', title: 'Matches official AniDB mapping' };
      }
      return { text: '⚡ Overridden', class: 'custom', title: 'Manual AniDB override set (differs from official)' };
    }
    if (ovr && ovr.anidbId === null) {
      return { text: '∅ Missing', class: 'missing', title: 'Explicitly unmapped on AniDB' };
    }
    if (off?.anidbId !== undefined) {
      return { text: '✓ Using Official', class: 'using-official', title: `Using official AniDB mapping (${off.anidbId})` };
    }
    return { text: '📦 Missing', class: 'missing', title: 'No AniDB mapping exists' };
  });

  anidbIdInputPlaceholder = computed(() => {
    if (this.isAnidbSkipped()) return 'skipped';
    const ovr = this.override();
    if (ovr && ovr.anidbId === null) return 'null';
    const off = this.official();
    if (off?.anidbId !== undefined) return String(off.anidbId);
    return 'null';
  });

  isAnidbIdNullVal = computed(() => {
    const ovr = this.override();
    return (
      ovr?.anidbId === null ||
      (!ovr?.anidbId && !this.hasOfficialAnidb() && !this.isAnidbSkipped())
    );
  });

  anidbIdValue = computed(() => {
    const ovr = this.override();
    if (ovr && typeof ovr.anidbId === 'number') {
      return String(ovr.anidbId);
    }
    return '';
  });

  anidbEpisodeValue = computed(() => {
    const ovr = this.override();
    if (ovr?.anidbEpisode !== undefined && ovr?.anidbEpisode !== null) {
      return ovr.anidbEpisode;
    }
    const off = this.official();
    return off?.anidbEpisode !== undefined ? off.anidbEpisode : this.epNum();
  });

  onIdChange(event: Event) {
    const val = (event.target as HTMLInputElement).value;
    this.updateField.emit({ field: 'anilistId', value: val });
  }

  onEpisodeChange(event: Event) {
    const val = (event.target as HTMLInputElement).value;
    this.updateField.emit({ field: 'anilistEpisode', value: val });
  }

  onAnidbIdChange(event: Event) {
    const val = (event.target as HTMLInputElement).value;
    this.updateField.emit({ field: 'anidbId', value: val });
  }

  onAnidbEpisodeChange(event: Event) {
    const val = (event.target as HTMLInputElement).value;
    this.updateField.emit({ field: 'anidbEpisode', value: val });
  }
}
