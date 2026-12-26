import {
  appConfig,
  getMediaServerConfig,
  getMediaServerLabel,
  type MediaServerBaseConfig,
  type MediaServerType,
} from '../shared/config';
import { logger } from '../shared/logger';
import type {
  GetItemsParams,
  MediaServerClient,
  MediaServerItem,
  MediaServerUser,
  MediaServerVirtualFolder,
} from './types';

export abstract class BaseMediaServerClient implements MediaServerClient {
  public abstract readonly type: MediaServerType;
  protected readonly allowDirectItemFallback: boolean = false;
  private seriesCache = new Map<string, Record<string, string>>();
  private libraryCache = new Map<string, string>();

  public get label(): string {
    return getMediaServerLabel(this.type);
  }

  protected getConfig(): MediaServerBaseConfig | null {
    const active = getMediaServerConfig(appConfig);
    if (active && active.type === this.type) {
      return active;
    }
    const direct = this.type === 'emby' ? appConfig.emby : appConfig.jellyfin;
    if (direct?.url && direct?.token) {
      return direct;
    }
    return null;
  }

  protected abstract buildUrl(
    baseUrl: string,
    endpointPath: string,
    searchParams?: Record<string, string>,
  ): string;

  protected abstract buildHeaders(token: string): Headers;

  protected normalizeProviderIds(
    raw?: Record<string, unknown> | null,
  ): Record<string, string> | null {
    if (!raw || typeof raw !== 'object') {
      return null;
    }
    const normalized: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        normalized[key.toLowerCase()] = String(value);
      }
    }
    return Object.keys(normalized).length > 0 ? normalized : null;
  }

  public async getSeriesProviderIds(
    seriesId?: string,
    options?: { forceRefresh?: boolean },
  ): Promise<Record<string, string> | null> {
    if (!seriesId) {
      return null;
    }

    if (!options?.forceRefresh) {
      const cached = this.seriesCache.get(seriesId);
      if (cached) {
        return cached;
      }
    }

    const config = this.getConfig();
    if (!config?.url || !config?.token) {
      return null;
    }

    try {
      const headers = this.buildHeaders(config.token);

      // 1. Query /Items?ids={seriesId}&fields=ProviderIds (works on both Jellyfin and Emby)
      const queryUrl = this.buildUrl(config.url, '/Items', {
        ids: seriesId,
        fields: 'ProviderIds',
      });

      let response = await fetch(queryUrl, {
        method: 'GET',
        headers,
      });

      if (response.ok) {
        const data = (await response.json()) as {
          Items?: Array<{ Id?: string; ProviderIds?: Record<string, string> }>;
        };
        const normalized = this.normalizeProviderIds(data.Items?.[0]?.ProviderIds);
        if (normalized) {
          this.seriesCache.set(seriesId, normalized);
          return normalized;
        }
      }

      // 2. Direct /Items/{seriesId} fallback (Jellyfin only; Emby returns 404 for global /Items/{id})
      if (!this.allowDirectItemFallback) {
        if (!response.ok) {
          const errorText = await response.text().catch(() => '');
          logger.warn(
            `${this.label} API returned ${response.status} when fetching series metadata for ${seriesId}: ${errorText}`,
          );
        }
        return null;
      }

      const directUrl = this.buildUrl(config.url, `/Items/${encodeURIComponent(seriesId)}`);
      response = await fetch(directUrl, {
        method: 'GET',
        headers,
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        logger.warn(
          `${this.label} API returned ${response.status} when fetching series metadata for ${seriesId}: ${errorText}`,
        );
        return null;
      }

      const data = (await response.json()) as { ProviderIds?: Record<string, string> };
      const normalized = this.normalizeProviderIds(data.ProviderIds);
      if (normalized) {
        this.seriesCache.set(seriesId, normalized);
        return normalized;
      }

      return null;
    } catch (error) {
      logger.error(`Error querying ${this.label} API for series ${seriesId}:`, error);
      return null;
    }
  }

  public async getLibraryName(itemId?: string): Promise<string | null> {
    if (!itemId) {
      return null;
    }

    const cached = this.libraryCache.get(itemId);
    if (cached) {
      return cached;
    }

    const config = this.getConfig();
    if (!config?.url || !config?.token) {
      return null;
    }

    try {
      const headers = this.buildHeaders(config.token);

      // 1. Query Ancestors endpoint
      const ancestorsUrl = this.buildUrl(
        config.url,
        `/Items/${encodeURIComponent(itemId)}/Ancestors`,
      );
      const res = await fetch(ancestorsUrl, {
        method: 'GET',
        headers,
      });

      if (res.ok) {
        const ancestors = (await res.json()) as Array<{ Name?: string; Type?: string }>;
        if (Array.isArray(ancestors)) {
          const validAncestors = ancestors.filter(
            (a) => a.Name && a.Name.toLowerCase() !== 'root' && a.Type !== 'AggregateFolder',
          );

          const collection = validAncestors.find(
            (a) => a.Type === 'CollectionFolder' || a.Type === 'UserView',
          );
          const libraryName = collection?.Name ?? validAncestors[validAncestors.length - 1]?.Name;
          if (libraryName && libraryName.toLowerCase() !== 'root') {
            this.libraryCache.set(itemId, libraryName);
            return libraryName;
          }
        }
      }

      // 2. Fallback to querying item path
      const itemUrl = this.buildUrl(config.url, '/Items', {
        ids: itemId,
        fields: 'Path',
      });
      const itemRes = await fetch(itemUrl, {
        method: 'GET',
        headers,
      });

      if (itemRes.ok) {
        const itemData = (await itemRes.json()) as { Items?: Array<{ Path?: string }> };
        const path = itemData.Items?.[0]?.Path;
        if (path) {
          const segments = path.split(/[/\\]+/).filter(Boolean);
          for (const seg of segments) {
            if (seg.toLowerCase().includes('anime')) {
              this.libraryCache.set(itemId, seg);
              return seg;
            }
          }
        }
      }

      return null;
    } catch (error) {
      logger.error(`Error querying ${this.label} for library name of ${itemId}:`, error);
      return null;
    }
  }

  public async getUsers(): Promise<MediaServerUser[]> {
    const config = this.getConfig();
    if (!config?.url || !config?.token) {
      return [];
    }

    try {
      const url = this.buildUrl(config.url, '/Users');
      const headers = this.buildHeaders(config.token);

      const response = await fetch(url, {
        method: 'GET',
        headers,
      });

      if (!response.ok) {
        logger.warn(`${this.label} API returned ${response.status} when fetching users`);
        return [];
      }

      const users = (await response.json()) as Array<{ Id: string; Name: string }>;
      if (Array.isArray(users)) {
        return users.map((u) => ({ id: String(u.Id), name: u.Name }));
      }
      return [];
    } catch (error) {
      logger.error(`Error querying ${this.label} API for users:`, error);
      return [];
    }
  }

  public async getVirtualFolders(): Promise<MediaServerVirtualFolder[]> {
    const config = this.getConfig();
    if (!config?.url || !config?.token) {
      throw new Error(
        `${this.label} is not configured in config.toml (missing url or token).`,
      );
    }

    const url = this.buildUrl(config.url, '/Library/VirtualFolders');
    const headers = this.buildHeaders(config.token);

    const response = await fetch(url, {
      method: 'GET',
      headers,
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch ${this.label} virtual folders: HTTP ${response.status}`);
    }

    const rawFolders = (await response.json()) as Array<{
      Name?: string;
      ItemId?: string | number;
      Id?: string | number;
      Guid?: string;
      CollectionType?: string;
    }>;

    if (!Array.isArray(rawFolders)) {
      return [];
    }

    return rawFolders
      .map((f) => {
        const rawId = f.ItemId ?? f.Id ?? f.Guid;
        return {
          name: f.Name ?? '',
          itemId: rawId !== undefined && rawId !== null ? String(rawId) : '',
          collectionType: f.CollectionType,
        };
      })
      .filter((f) => Boolean(f.name && f.itemId));
  }

  public async getItems(params: GetItemsParams): Promise<MediaServerItem[]> {
    const config = this.getConfig();
    if (!config?.url || !config?.token) {
      return [];
    }

    const searchParams: Record<string, string> = {};
    if (params.parentId) searchParams.parentId = params.parentId;
    if (params.ids && params.ids.length > 0) searchParams.ids = params.ids.join(',');
    if (params.includeItemTypes && params.includeItemTypes.length > 0) {
      searchParams.includeItemTypes = params.includeItemTypes.join(',');
    }
    if (params.recursive !== undefined) searchParams.recursive = String(params.recursive);
    if (params.startIndex !== undefined) searchParams.startIndex = String(params.startIndex);
    if (params.limit !== undefined) searchParams.limit = String(params.limit);
    if (params.fields && params.fields.length > 0) searchParams.fields = params.fields.join(',');

    const url = this.buildUrl(config.url, '/Items', searchParams);
    const headers = this.buildHeaders(config.token);

    const response = await fetch(url, {
      method: 'GET',
      headers,
    });

    if (!response.ok) {
      return [];
    }

    const data = (await response.json()) as { Items?: MediaServerItem[] };
    return (data.Items ?? []).map((item) => ({
      ...item,
      Id: String(item.Id),
      SeriesId: item.SeriesId !== undefined && item.SeriesId !== null ? String(item.SeriesId) : undefined,
    }));
  }

  public async getItemById(itemId: string, fields?: string[]): Promise<MediaServerItem | null> {
    if (!itemId) return null;
    const items = await this.getItems({ ids: [itemId], fields });
    return items[0] ?? null;
  }

  public setCachedSeries(seriesId: string, providerIds: Record<string, string>): void {
    this.seriesCache.set(seriesId, providerIds);
  }

  public setCachedLibrary(itemId: string, libraryName: string): void {
    this.libraryCache.set(itemId, libraryName);
  }

  public clearCache(): void {
    this.seriesCache.clear();
    this.libraryCache.clear();
  }
}
