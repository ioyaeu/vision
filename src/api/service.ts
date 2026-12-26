// Assemblage du service : verrou, base, API puis traitement de la file.
import { PROFILES_DIR } from "./config.ts";
import type { Config } from "./config.ts";
import { acquireServeLock } from "./lock.ts";
import { assertLoopbackHost, listenLoopback } from "./loopback.ts";
import type { Modules, ServiceStore } from "./modules.ts";
import { loadMasterKey } from "../secrets/vault.ts";
import { dataDirWarning } from "../store/data-dir.ts";
import { createPublishing } from "../publishing/service.ts";
import { createApiServer } from "./server.ts";
import { createProviderSettings } from "./settings.ts";

export interface Service { url: string; stop(): Promise<void> }

export interface ServiceOptions {
  /** Environnement où lire la clé maître et les clés VISION_… des fournisseurs (par défaut celui du processus). */
  env?: Record<string, string | undefined>;
  /** Essais sur un faux site local : admet une destination en HTTP vers la boucle locale. Jamais en service réel. */
  allowLoopbackDestinations?: boolean;
}

export async function startService(config: Config, modules: Modules, options: ServiceOptions = {}): Promise<Service> {
  const env = options.env ?? process.env;
  assertLoopbackHost(config.host); // avant de toucher au disque
  // Avant toute création : un dossier existant trop ouvert est signalé, jamais modifié d'office.
  const exposed = dataDirWarning(config.dataDir);
  if (exposed) console.warn(exposed);
  const release = acquireServeLock(config.dataDir);
  let store: ServiceStore | undefined;
  try {
    const profiles = modules.loadProfiles(PROFILES_DIR);
    store = modules.openStore(config.dataDir, { profiles });
    // Seuls les effacements consignés par une suppression et restés en échec sont repris ; un échec est
    // déjà journalisé. Une image que la base ne connaît pas (base neuve, base restaurée d'une copie plus
    // ancienne) n'est jamais effacée d'office : elle est comptée et signalée.
    const swept = store.sweepFiles?.();
    if (swept && swept.removed > 0) console.log(`vision : ${swept.removed} fichier(s) d'une suppression antérieure effacé(s).`);
    const unknown = store.unknownFiles?.() ?? 0;
    if (unknown > 0) {
      console.warn(`vision : ${unknown} fichiers sans page dans le dossier des images (store/) : la base ouverte ne les connaît pas. Ils ne sont pas effacés ; si la base vient d'être recréée ou restaurée, vérifiez que c'est la bonne.`);
    }
    const { getProvider, listProviders, DEFAULT_PROVIDER } = modules;
    // Clé maître chargée au démarrage (VISION_SECRET_KEY, sinon secret.key du dossier de données) :
    // une variable invalide empêche de démarrer, une clé changée rend seulement les clés enregistrées illisibles.
    const masterKey = store.secrets || store.publications ? loadMasterKey({ env, dataDir: config.dataDir }) : undefined;
    const settings = store.secrets && createProviderSettings({
      secrets: store.secrets, masterKey: masterKey!, env,
      listProviders, ollamaUrl: config.ollamaUrl,
    });
    // Publication : le jeton d'une destination est gardé par le même coffre que les clés d'API.
    const publishing = store.blocks && store.publications && createPublishing({
      store: { blocks: store.blocks, publications: store.publications }, profiles, masterKey: masterKey!,
      ...(options.allowLoopbackDestinations && { allowLoopbackHttp: true }),
    });
    const runner = modules.createRunner(store, {
      profiles, getProvider, ollamaUrl: config.ollamaUrl, ...(settings && { resolveKey: settings.resolveKey }),
      ...(publishing && { publish: publishing.run }),
    });
    const server = createApiServer({
      store, profiles, listProviders, getProvider, defaultProvider: DEFAULT_PROVIDER,
      origins: config.origins, maxImageBytes: config.maxImageBytes, settings, presets: store.presets, ...(publishing && { publishing }),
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
