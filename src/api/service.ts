// Assemblage du service : verrou, base, API puis traitement de la file.
import { PROFILES_DIR } from "./config.ts";
import type { Config } from "./config.ts";
import { acquireServeLock } from "./lock.ts";
import { assertLoopbackHost, listenLoopback } from "./loopback.ts";
import type { Modules, ServiceStore } from "./modules.ts";
import { createApiServer } from "./server.ts";

export interface Service { url: string; stop(): Promise<void> }

export async function startService(config: Config, modules: Modules): Promise<Service> {
  assertLoopbackHost(config.host); // avant de toucher au disque
  const release = acquireServeLock(config.dataDir);
  let store: ServiceStore | undefined;
  try {
    const profiles = modules.loadProfiles(PROFILES_DIR);
    store = modules.openStore(config.dataDir, { profiles });
    const { getProvider, listProviders, DEFAULT_PROVIDER } = modules;
    const runner = modules.createRunner(store, { profiles, getProvider, ollamaUrl: config.ollamaUrl });
    const server = createApiServer({
      store, profiles, listProviders, getProvider, defaultProvider: DEFAULT_PROVIDER,
      origins: config.origins, maxImageBytes: config.maxImageBytes,
    });
    const url = await listenLoopback(server, config.host, config.port);
    runner.start();
    const opened = store;
    return {
      url,
      async stop() {
        const closed = new Promise((resolve) => server.close(resolve));
        server.closeAllConnections();
        await closed;
        await runner.stop();
        opened.close();
        release();
      },
    };
  } catch (error) {
    store?.close();
    release();
    throw error;
  }
}
