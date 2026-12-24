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
const template = (route: Route | undefined): string | undefined =>
  route?.matched?.slice(-1)[0]?.path;

/**
 * Sends the errors of the navigation, and sets the transaction to the path
 * template of the page. vue-router gives onError only real errors: a redirect
 * and an aborted, cancelled or repeated navigation do not go there.
 */
export function watchRouter(client: Client, router: VueRouter, logErrors: boolean): void {
  // A JavaScript app can give another object, for example the router of Inertia.
  if (typeof router.onError !== "function" || typeof router.afterEach !== "function") {
    console.error(
      "[mothtrap] The router option is not a router of vue-router, so the SDK does not use it. Give it the result of createRouter(). For Inertia, use instrumentInertia().",
    );
    return;
  }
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
      try {
        // vue-router logs the error only when it has no onError handler.
        if (logErrors) console.error(error);
      } catch {
        // The console is not available.
      }
    }),
    router.afterEach((to, _from, failure) => {
      try {
        if (!failure) setTransaction(template(to) ?? null);
      } catch {
        // An error here stops the guards of the app that come later.
      }
    }),
  ];
  // After close(), vue-router must log the errors again.
  client.cleanups.push(...off);
}
