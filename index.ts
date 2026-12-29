import path from 'node:path';
import { flushAllAniListQueues } from './anilist/scrobbler';
import { defaultAnimeResolver } from './anime';
import { handleWebhook } from './main';
import { parseWebhookRequest, type MediaServerType } from './media-server';
import {
  handleFetchSimklSeries,
  handleGetOverrides,
  handleImportOverrides,
  handleRetireRedundantOverrides,
  handleSaveOverrides,
  handleSyncCatalog,
  handleSyncSeries,
} from './overrides/api';
import { closeCatalogDb } from './overrides/catalog-store';
import { flushAllPendingSeriesSync } from './overrides/series-debouncer';
import {
  handleAniListCallback,
  handleAniListLogin,
  handleSimklCallback,
  handleSimklLogin,
} from './routes/auth.routes';
import { handleGetUsers, handleRefreshUser } from './routes/users.routes';
import { startBackgroundJobs } from './server/scheduler';
import { serveSpa, serveStaticOrSpaFallback } from './server/static';
import { initLogger } from './shared/logger';
import { getMediaServerConfig, getMediaServerLabel } from './shared/config';
import { flushAllQueues } from './simkl/batcher';
import { closeDefaultSimklCacheDb } from './simkl/cache-db';

// Re-exports for backwards compatibility
export { checkAndRefreshExpiringTokens } from './server/scheduler';
export { serveSpa } from './server/static';

// Initialize configurable logger
initLogger();

// Start periodic background tasks & initial warmup
startBackgroundJobs();

const publicDir = path.resolve(import.meta.dir, 'public');

const createWebhookRouteHandler =
  (explicitSource?: MediaServerType) =>
  async (req: Request): Promise<Response> => {
    try {
      const { payload, isMultipart } = await parseWebhookRequest(req);
      const source = explicitSource ?? (isMultipart ? 'emby' : undefined);
      handleWebhook(payload, source ? { source } : undefined).catch((error) => {
        console.error('Failed executing background webhook handler:', error);
      });
      return Response.json({ status: 'processed' });
    } catch (error) {
      return Response.json(
        {
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        },
        { status: 400 },
      );
    }
  };

const server = Bun.serve({
  port: 3000,
  routes: {
    '/': { GET: serveSpa },
    '/auth': { GET: serveSpa },
    '/overrides': { GET: serveSpa },

    // API routes
    '/api/users': { GET: handleGetUsers },
    '/api/users/refresh': { POST: handleRefreshUser },
    '/api/overrides': {
      GET: handleGetOverrides,
      POST: handleSaveOverrides,
    },
    '/api/overrides/import': { POST: handleImportOverrides },
    '/api/catalog/sync': { POST: handleSyncCatalog },
    '/api/catalog/sync-series': { POST: handleSyncSeries },
    '/api/series/sync': { POST: handleSyncSeries },
    '/api/simkl/fetch-series': { POST: handleFetchSimklSeries },
    '/api/overrides/retire-redundant': { POST: (req) => handleRetireRedundantOverrides(req) },

    // OAuth routes
    '/auth/login': { GET: handleSimklLogin },
    '/auth/simkl/login': { GET: handleSimklLogin },
    '/auth/callback': { GET: handleSimklCallback },
    '/auth/anilist/login': { GET: handleAniListLogin },
    '/auth/anilist/callback': { GET: handleAniListCallback },

    // Webhook & Mappings
    '/webhook': { POST: createWebhookRouteHandler() },
    '/webhook/jellyfin': { POST: createWebhookRouteHandler('jellyfin') },
    '/webhook/emby': { POST: createWebhookRouteHandler('emby') },
    '/mappings/refresh': {
      POST: async () => {
        console.log('Manual mapping refresh triggered via /mappings/refresh');
        try {
          await defaultAnimeResolver.initialize({ forceRefresh: true });
          return Response.json({ status: 'refreshed' });
        } catch (error) {
          console.error('Error during manual mapping refresh:', error);
          return Response.json({ status: 'error', message: String(error) }, { status: 500 });
        }
      },
    },
  },
  async fetch(req) {
    return serveStaticOrSpaFallback(req, publicDir);
  },
  error(error) {
    console.error('Bun.serve unhandled server error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  },
});

console.log(`Server running at ${server.port}`);
const activeMediaServer = getMediaServerConfig();
if (activeMediaServer) {
  console.log(
    `Active media server: ${getMediaServerLabel(activeMediaServer.type)} (${activeMediaServer.url})`,
  );
} else {
  console.log('Active media server: none configured');
}

const handleShutdown = async (signal: string) => {
  console.log(`Received ${signal}. Flushing pending scrobbles before exiting...`);
  try {
    await flushAllQueues();
    await flushAllAniListQueues();
    await flushAllPendingSeriesSync();
    defaultAnimeResolver.close();
    closeDefaultSimklCacheDb();
    closeCatalogDb();
  } catch (err) {
    console.error('Error flushing queues during shutdown:', err);
  }
  process.exit(0);
};

process.on('SIGINT', () => handleShutdown('SIGINT'));
process.on('SIGTERM', () => handleShutdown('SIGTERM'));
