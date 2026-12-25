import { getMediaServerConfig, type MediaServerType } from '../shared/config';
import { EmbyClient, normalizeEmbyWebhook } from './emby';
import { JellyfinClient, normalizeJellyfinWebhook } from './jellyfin';
import type {
  MediaServerClient,
  NormalizedPlaybackEvent,
  RawEmbyPayload,
  RawJellyfinPayload,
  RawMediaServerPayload,
} from './types';

export * from './types';
export * from './library';
export * from './base-client';
export * from './jellyfin';
export * from './emby';

export const defaultJellyfinClient = new JellyfinClient();
export const defaultEmbyClient = new EmbyClient();

export const getMediaServerClient = (type?: MediaServerType): MediaServerClient => {
  const effectiveType = type ?? getMediaServerConfig()?.type ?? 'jellyfin';
  return effectiveType === 'emby' ? defaultEmbyClient : defaultJellyfinClient;
};

export const isEmbyWebhookPayload = (payload: RawMediaServerPayload): boolean => {
  if (!payload || typeof payload !== 'object') return false;
  if (typeof (payload as RawEmbyPayload).Event === 'string') return true;
  if (
    !(payload as RawJellyfinPayload).NotificationType &&
    (typeof (payload as RawEmbyPayload).PlaybackInfo === 'object' ||
      typeof (payload as RawEmbyPayload).Item === 'object')
  ) {
    return true;
  }
  return false;
};

export const normalizeWebhookPayload = (
  payload: RawMediaServerPayload,
  source?: MediaServerType,
): NormalizedPlaybackEvent => {
  if (source === 'emby' || (!source && isEmbyWebhookPayload(payload))) {
    return normalizeEmbyWebhook(payload as RawEmbyPayload);
  }
  return normalizeJellyfinWebhook(payload as RawJellyfinPayload);
};

/**
 * Parses an incoming webhook HTTP request supporting:
 * - application/json (Jellyfin and Emby 4.8+ JSON mode)
 * - multipart/form-data with a `data` JSON field (Emby default webhook format)
 * - application/x-www-form-urlencoded with a `data` JSON field
 */
export const parseWebhookRequest = async (
  req: Request,
): Promise<{ payload: RawMediaServerPayload; isMultipart: boolean }> => {
  const contentType = (req.headers.get('content-type') ?? '').toLowerCase();

  if (contentType.includes('multipart/form-data')) {
    const formData = await req.formData();
    const rawData = formData.get('data');
    if (typeof rawData !== 'string' || !rawData.trim()) {
      throw new Error('Multipart webhook request is missing JSON payload in "data" form field.');
    }
    return {
      payload: JSON.parse(rawData) as RawMediaServerPayload,
      isMultipart: true,
    };
  }

  if (contentType.includes('application/x-www-form-urlencoded')) {
    const text = await req.text();
    const params = new URLSearchParams(text);
    const rawData = params.get('data');
    if (rawData) {
      return {
        payload: JSON.parse(rawData) as RawMediaServerPayload,
        isMultipart: false,
      };
    }
    return {
      payload: JSON.parse(text) as RawMediaServerPayload,
      isMultipart: false,
    };
  }

  const payload = (await req.json()) as RawMediaServerPayload;
  return { payload, isMultipart: false };
};
