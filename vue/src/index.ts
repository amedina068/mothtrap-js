import { SDK_VERSION as BROWSER_VERSION, getClient, init, type Options } from "@mothtrap/browser";
import type { App, ComponentPublicInstance } from "vue";
import { type VueRouter, watchRouter } from "./router";
import { SDK_VERSION } from "./version";

export * from "@mothtrap/browser";
export type { VueRouter } from "./router";
export { SDK_VERSION as VUE_SDK_VERSION } from "./version";

export interface VueOptions extends Options {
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
 * The Vue plugin: app.use(createMothtrap(options)). It starts @mothtrap/browser
 * and sets app.config.errorHandler. On a server (SSR), it installs nothing.
 */
export function createMothtrap(options: VueOptions): { install(app: App): void } {
  return {
    install(app: App): void {
      if (typeof window === "undefined") return;
      const { attachProps = false, logErrors = true, router, ...browserOptions } = options ?? {};
      const client = init({
        ...browserOptions,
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
      if (!client) return;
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
