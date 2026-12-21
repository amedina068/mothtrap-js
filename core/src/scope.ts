import type { Breadcrumb, User } from "./types";

/** The state that each event of a scope gets. */
export interface Scope {
  user?: User;
  tags: Record<string, string>;
  extra: Record<string, unknown>;
  contexts: Record<string, Record<string, unknown>>;
  fingerprint?: string[];
  transaction?: string;
  breadcrumbs: Breadcrumb[];
}

export function newScope(): Scope {
  return { tags: {}, extra: {}, contexts: {}, breadcrumbs: [] };
}

/** A copy of the scope. A change to the copy does not change the scope. */
export function forkScope<S extends Scope>(scope: S): S {
  return {
    ...scope,
    tags: { ...scope.tags },
    extra: { ...scope.extra },
    contexts: { ...scope.contexts },
    breadcrumbs: scope.breadcrumbs.slice(),
  };
}
