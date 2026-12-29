import type { Plugin, PluginOption, ResolvedConfig } from "vite";

/** The plugins that write a service worker, with a map when `build.sourcemap` is on. */
const NAMES = /^(?:vite-plugin-pwa|@serwist\/vite)$/;

/**
 * Gives the value `false` of `build.sourcemap` to the plugins of a service worker, when the app does
 * not set it. These plugins write their files after the build, and not always to the output folder.
 * They copy the value in `configResolved`, so only this hook gets another view of the config. The
 * result puts the hooks back.
 */
export async function hideFromServiceWorker(
  plugins: PluginOption[] | undefined,
  isOurs: (config: ResolvedConfig) => boolean,
): Promise<() => void> {
  const undo: (() => void)[] = [];
  for (const plugin of await flat(plugins)) {
    const hook = plugin?.configResolved;
    if (!hook || !NAMES.test(plugin.name)) continue;
    const run = typeof hook === "function" ? hook : hook.handler;
    const handler: typeof run = function (config) {
      return run.call(this, isOurs(config) ? withoutSourcemap(config) : config);
    };
    plugin.configResolved = typeof hook === "function" ? handler : { ...hook, handler };
    undo.push(() => {
      plugin.configResolved = hook;
    });
  }
  return () => {
    for (const run of undo.splice(0)) run();
  };
}

/** The same config, but `build.sourcemap` is `false`. A change of another field goes to the config. */
function withoutSourcemap(config: ResolvedConfig): ResolvedConfig {
  const build = new Proxy(config.build, {
    get: (target, key) => (key === "sourcemap" ? false : Reflect.get(target, key)),
  });
  return new Proxy(config, {
    get: (target, key) => (key === "build" ? build : Reflect.get(target, key)),
  });
}

/** The plugins of the config. As in Vite, a list can have lists and promises. */
async function flat(plugins: PluginOption[] = []): Promise<Plugin[]> {
  let list: unknown[] = plugins;
  do list = (await Promise.all(list)).flat(Number.POSITIVE_INFINITY);
  while (list.some((item) => item instanceof Promise));
  return list.filter(Boolean) as Plugin[];
}
