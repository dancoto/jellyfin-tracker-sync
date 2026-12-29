export type SyncResponse = {
  added: {
    movies: number;
    shows: number;
    episodes: number;
    statuses: {
      request: {
        ids: {
          simkl?: number;
          anilist?: string | number;
          tvdb?: string;
          tmdb?: string;
          imdb?: string;
          [key: string]: any;
        };
        type: string;
      };
      response?: {
        status?: string | number;
        simkl_type?: 'tv' | 'anime' | 'movie';
        anime_type?: string | null;
      };
    }[];
  };
  not_found: {
    movies: any[];
    shows: any[];
    episodes: any[];
  };
};
