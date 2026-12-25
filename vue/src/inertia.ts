import { addBreadcrumb, setTransaction, setUser, type User } from "@mothtrap/browser";

export interface InertiaPage {
  component: string;
  url: string;
  props: Record<string, any>;
}

/** The part of the Inertia router that the helper uses. */
export interface InertiaRouter {
  on(type: string, callback: (event: CustomEvent<any>) => unknown): () => void;
}

export interface InertiaOptions {
  /**
   * Returns the user of a page, or null. Each field that it returns goes out, so choose
   * them. For example: ({ props: { auth } }) => auth?.user && { id: auth.user.id }.
   */
  user?: (page: InertiaPage) => User | null | undefined;
  /** Set the transaction to the Inertia component name. Default: true. */
  transaction?: boolean;
}

const path = (url: string): string => url.split(/[?#]/)[0] ?? url;

/** Removes the user info, the query string and the fragment of each URL in a text. */
const stripUrls = (text: string): string =>
  text.replace(/\b(https?:\/\/)(?:[^\s/?#@]*@)?([^\s?#]*)(?:[?#]\S*)?/g, "$1$2");

/**
 * Adds a navigation breadcrumb on each Inertia visit, sets the transaction to
 * the page component and sets the user from the page props. Returns a
 * function that removes the listeners. On a server (SSR), it does nothing.
 */
export function instrumentInertia(router: InertiaRouter, options: InertiaOptions = {}): () => void {
  if (typeof window === "undefined" || !router?.on) return () => {};
  let from: string | undefined;
  const off = [
    router.on("navigate", (event) => {
      try {
        const page = event.detail?.page as InertiaPage | undefined;
        if (!page) return;
        const to = path(page.url);
        addBreadcrumb({
          type: "navigation",
          category: "inertia.navigate",
          data: { ...(from === undefined ? {} : { from }), to, component: page.component },
        });
        from = to;
        if (options.transaction !== false) setTransaction(page.component);
        if (options.user) {
          // If the function of the app throws, the user of the page before must not stay.
          setUser(null);
          setUser(options.user(page) ?? null);
        }
      } catch {
        // A breadcrumb never breaks a visit.
      }
    }),
    // Inertia 1 and 2 fire "invalid" and "exception". Inertia 3 fires
    // "httpException" and "networkError".
    ...["invalid", "httpException"].map((type) =>
      router.on(type, (event) => {
        const status = event?.detail?.response?.status;
        addBreadcrumb({
          type: "http",
          category: "inertia.invalid",
          level: "error",
          message: "The server sent a response that is not an Inertia response.",
          ...(typeof status === "number" ? { data: { status_code: status } } : {}),
        });
      }),
    ),
    ...["exception", "networkError"].map((type) =>
      router.on(type, (event) => {
        try {
          const error = event.detail?.exception ?? event.detail?.error;
          addBreadcrumb({
            type: "error",
            category: "inertia.exception",
            level: "error",
            message: stripUrls(String(error?.message ?? error ?? "The Inertia visit failed.")),
          });
        } catch {
          // A breadcrumb never breaks a visit.
        }
      }),
    ),
  ];
  return () => {
    for (const remove of off) {
      try {
        remove();
      } catch {
        // The router has no listener to remove.
      }
    }
  };
}
