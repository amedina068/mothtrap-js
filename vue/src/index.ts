import {
  SDK_VERSION as BROWSER_VERSION,
  type Client,
  getClient,
  init as initBrowser,
  initialized,
  type Options,
} from "@mothtrap/browser";
import type { App, ComponentPublicInstance } from "vue";
import { type VueRouter, watchRouter } from "./router";
import { SDK_VERSION } from "./version";

export * from "@mothtrap/browser";
export type { VueRouter } from "./router";
export { SDK_VERSION as VUE_SDK_VERSION } from "./version";

/** The options of the plugin that the browser SDK does not have. */
export interface VuePluginOptions {
  /** Send the props of the component in contexts.framework.props. Default: false. */
  attachProps?: boolean;
  /**
   * Log the error to the console when the app has no errorHandler of its own,
   * as Vue does. Default: true.
   */
  logErrors?: boolean;
  /**
   * The router of vue-router. The plugin sends the errors of the navigation,
   * and sets the transaction to the path of the route, for example /orders/:id.
   */
  router?: VueRouter;
}

export interface VueOptions extends Options, VuePluginOptions {}

const MAX_PARENTS = 5;

/**
 * The name of a component: name, then the name from <script setup>, then the
 * file name. A root component with no name is "Root".
 */
export function componentName(instance: ComponentPublicInstance | null | undefined): string {
  if (!instance) return "Anonymous";
  const options = instance.$options as { name?: string; __name?: string; __file?: string };
  const file = options.__file
    ?.split(/[\\/]/)
    .pop()
    ?.replace(/\.vue$/, "");
  return (
    options.name || options.__name || file || (instance.$root === instance ? "Root" : "Anonymous")
  );
}

function parents(instance: ComponentPublicInstance | null | undefined): string[] {
  const names: string[] = [];
  for (let node = instance?.$parent; node && names.length < MAX_PARENTS; node = node.$parent) {
    names.push(componentName(node));
  }
  return names;
}

/**
 * Starts @mothtrap/browser with the SDK name of this package. Call it before the other
 * code of the page, and then use app.use(createMothtrap()). On a server (SSR) or with
 * enabled: false, it does nothing and returns undefined.
 */
export function init(options: Options): Client | undefined {
  return initBrowser({
    ...options,
    sdk: {
      name: "mothtrap.javascript.vue",
      version: SDK_VERSION,
      integrations: ["vue.error_handler"],
      packages: [
        { name: "npm:@mothtrap/vue", version: SDK_VERSION },
        { name: "npm:@mothtrap/browser", version: BROWSER_VERSION },
      ],
    },
  });
}

/**
 * The Vue plugin. It sets app.config.errorHandler. With no url and no key, it uses the
 * client of init(), with its user and its breadcrumbs. With them, it starts a new client.
 * On a server (SSR), it installs nothing.
 */
export function createMothtrap(options?: VueOptions | VuePluginOptions): {
  install(app: App): void;
} {
  return {
    install(app: App): void {
      if (typeof window === "undefined") return;
      const { attachProps = false, logErrors = true, router, ...rest } = options ?? {};
      const own = rest as Options;
      // Before, init() told why there is no client, for example enabled: false.
      const client = own.url || own.key || !initialized ? init(own) : getClient();
      if (!client) return;
      const ignored = Object.keys(own);
      if (ignored.length && !own.url && !own.key)
        client.warn(`createMothtrap ignored ${ignored}. Give these options to init().`);
      if (router) watchRouter(client, router, logErrors);
      const previous = app.config.errorHandler;
      app.config.errorHandler = (error, instance, info) => {
        try {
          const framework: Record<string, unknown> = {
            name: "vue",
            version: app.version,
            component: componentName(instance),
            lifecycle: info,
            parents: parents(instance),
          };
          if (attachProps && instance) framework.props = instance.$props;
          getClient()?.captureException(error, {
            mechanism: { type: "vue.error_handler", handled: false },
            contexts: { framework },
          });
        } catch {
          // The SDK never breaks the error handler of the app.
        }
        if (previous) previous(error, instance, info);
        else if (logErrors) console.error(error);
      };
    },
  };
}
