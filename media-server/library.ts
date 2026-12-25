import { getMediaServerConfig } from '../shared/config';

export const DEFAULT_EXCLUDED_LIBRARIES: string[] = [];
export const DEFAULT_ANIME_LIBRARIES = ['Anime', 'Anime Movies'];

export const isExcludedLibrary = (
  libraryName?: string | null,
  excludedList?: string[],
): boolean => {
  if (!libraryName) return false;
  const list =
    excludedList ?? getMediaServerConfig()?.excluded_libraries ?? DEFAULT_EXCLUDED_LIBRARIES;
  const normalized = libraryName.toLowerCase().trim();
  return list.some((item) => normalized === item.toLowerCase().trim());
};

export const isPrivateAnimeLibrary = (
  libraryName?: string | null,
  privateList?: string[],
): boolean => {
  if (!libraryName) return false;
  const list = privateList ?? getMediaServerConfig()?.private_anime_libraries ?? [];
  const normalized = libraryName.toLowerCase().trim();
  return list.some(
    (item) =>
      normalized === item.toLowerCase().trim() ||
      normalized.includes(item.toLowerCase().trim()),
  );
};

export const isAnimeLibrary = (
  libraryName?: string | null,
  options?: {
    animeLibraries?: string[];
    privateAnimeLibraries?: string[];
    excludedLibraries?: string[];
  },
): boolean => {
  if (!libraryName) return false;
  if (isExcludedLibrary(libraryName, options?.excludedLibraries)) return false;
  if (isPrivateAnimeLibrary(libraryName, options?.privateAnimeLibraries)) return true;

  const animeList = options?.animeLibraries ?? getMediaServerConfig()?.anime_libraries;

  if (animeList && animeList.length > 0) {
    const normalized = libraryName.toLowerCase().trim();
    return animeList.some(
      (item) =>
        normalized === item.toLowerCase().trim() || normalized.includes(item.toLowerCase().trim()),
    );
  }

  return libraryName.toLowerCase().includes('anime');
};
