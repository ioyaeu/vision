// Assemblage du service : verrou, base, API puis traitement de la file.
import { PROFILES_DIR } from "./config.ts";
import type { Config } from "./config.ts";
import { acquireServeLock } from "./lock.ts";
import { assertLoopbackHost, listenLoopback } from "./loopback.ts";
import type { Modules, ServiceStore } from "./modules.ts";
import { loadMasterKey } from "../secrets/vault.ts";
import { createApiServer } from "./server.ts";
import { createProviderSettings } from "./settings.ts";

export interface Service { url: string; stop(): Promise<void> }

export interface ServiceOptions {
  /** Environnement où lire la clé maître et les clés VISION_… des fournisseurs (par défaut celui du processus). */
  env?: Record<string, string | undefined>;
}

export async function startService(config: Config, modules: Modules, options: ServiceOptions = {}): Promise<Service> {
  const env = options.env ?? process.env;
  assertLoopbackHost(config.host); // avant de toucher au disque
  const release = acquireServeLock(config.dataDir);
  let store: ServiceStore | undefined;
  try {
    const profiles = modules.loadProfiles(PROFILES_DIR);
    store = modules.openStore(config.dataDir, { profiles });
    // Fichiers laissés par une suppression interrompue ou un effacement refusé ; un échec est déjà journalisé.
    const swept = store.sweepFiles?.();
    if (swept && swept.removed > 0) console.log(`vision : ${swept.removed} fichier(s) d'image sans page effacé(s).`);
    const { getProvider, listProviders, DEFAULT_PROVIDER } = modules;
    // Clé maître chargée au démarrage (VISION_SECRET_KEY, sinon secret.key du dossier de données) :
    // une variable invalide empêche de démarrer, une clé changée rend seulement les clés enregistrées illisibles.
    const settings = store.secrets && createProviderSettings({
      secrets: store.secrets, masterKey: loadMasterKey({ env, dataDir: config.dataDir }), env,
      listProviders, ollamaUrl: config.ollamaUrl,
    });
    const runner = modules.createRunner(store, {
      profiles, getProvider, ollamaUrl: config.ollamaUrl, ...(settings && { resolveKey: settings.resolveKey }),
    });
    const server = createApiServer({
      store, profiles, listProviders, getProvider, defaultProvider: DEFAULT_PROVIDER,
      origins: config.origins, maxImageBytes: config.maxImageBytes, settings, presets: store.presets,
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
