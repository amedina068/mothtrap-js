import { type Client, getClient, setTransaction } from "@mothtrap/browser";

/** The part of vue-router that the plugin uses. */
export interface VueRouter {
  onError(handler: (error: any, to: any, from: any) => any): () => void;
  afterEach(guard: (to: any, from: any, failure?: any) => any): () => void;
}

interface Route {
  matched?: { path?: string }[];
}

/** The path template of a route, for example /orders/:id. It has no value of the user. */
const template = (route: Route | undefined): string | undefined => route?.matched?.at(-1)?.path;

/**
 * Sends the errors of the navigation, and sets the transaction to the path
 * template of the page. vue-router gives onError only real errors: a redirect
 * and an aborted, cancelled or repeated navigation do not go there.
 */
export function watchRouter(client: Client, router: VueRouter, logErrors: boolean): void {
  const off = [
    router.onError((error, to, from) => {
      try {
        // The client sends one error object one time. So the app can also
        // capture it, and the promise of router.push() can also reject.
        getClient()?.captureException(error, {
          mechanism: { type: "vue.router", handled: false },
          contexts: { navigation: { from: template(from), to: template(to) } },
        });
      } catch {
        // The SDK never breaks the navigation.
      }
      // vue-router logs the error only when it has no onError handler.
      if (logErrors) console.error(error);
    }),
    router.afterEach((to, _from, failure) => {
      if (!failure) setTransaction(template(to) ?? null);
    }),
  ];
  // After close(), vue-router must log the errors again.
  client.cleanups.push(...off);
}
