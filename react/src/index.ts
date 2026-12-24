"use client";

import {
  SDK_VERSION as BROWSER_VERSION,
  type Client,
  getClient,
  init as initBrowser,
  type Options,
} from "@mothtrap/browser";
import {
  Component,
  type ComponentType,
  createElement,
  type ErrorInfo,
  type ExoticComponent,
  type ReactNode,
  version as reactVersion,
} from "react";
import { SDK_VERSION } from "./version";

export type * from "@mothtrap/browser";
// Each name, and not "export *": Next.js refuses "export *" in a "use client" file.
export {
  addBreadcrumb,
  Client,
  captureException,
  captureMessage,
  close,
  flush,
  getClient,
  parseStack,
  SDK_VERSION,
  setContext,
  setExtra,
  setFingerprint,
  setTag,
  setTags,
  setTransaction,
  setUser,
} from "@mothtrap/browser";
export { SDK_VERSION as REACT_SDK_VERSION } from "./version";

/**
 * Starts @mothtrap/browser with the SDK name of this package. Call it one time,
 * before the first render. On a server (SSR) or with enabled: false, it does
 * nothing and returns undefined.
 */
export function init(options: Options): Client | undefined {
  return initBrowser({
    ...options,
    sdk: {
      name: "mothtrap.javascript.react",
      version: SDK_VERSION,
      integrations: ["react.error_boundary", "react.error_handler"],
      packages: [
        { name: "npm:@mothtrap/react", version: SDK_VERSION },
        { name: "npm:@mothtrap/browser", version: BROWSER_VERSION },
      ],
    },
  });
}

/**
 * The first component name of a React component stack, or undefined. React
 * writes each line as "at Name (url)", or as "in Name" in old versions.
 */
export function componentName(componentStack: string | null | undefined): string | undefined {
  for (const line of String(componentStack ?? "").split("\n")) {
    const match = /^\s*(?:at|in)\s+([^\s(]+)/.exec(line);
    if (match) return match[1];
  }
  return undefined;
}

function frameworkContext(componentStack: string | null | undefined): Record<string, unknown> {
  const framework: Record<string, unknown> = { name: "react", version: reactVersion };
  const component = componentName(componentStack);
  if (component) framework.component = component;
  const stack = componentStack?.replace(/^\s*\n/, "").trimEnd();
  if (stack) framework.component_stack = stack;
  return framework;
}

/** The values that a fallback function gets. */
export interface FallbackProps {
  error: unknown;
  /** The React component stack. It is "" in the first render of the fallback. */
  componentStack: string;
  /** Clears the error and renders the children again. */
  resetError: () => void;
}

export interface ErrorBoundaryProps {
  children?: ReactNode;
  /** Renders after an error: a node, or a function or a component that gets FallbackProps. Default: null. */
  fallback?:
    | ReactNode
    | ((props: FallbackProps) => ReactNode)
    | ComponentType<FallbackProps>
    | ExoticComponent<FallbackProps>;
  /** Runs after the SDK sends the error. eventId is undefined when the SDK sent nothing. */
  onError?: (error: unknown, componentStack: string, eventId: string | undefined) => void;
  /** Runs when resetError clears the error, before the children render again. */
  onReset?: (error: unknown, componentStack: string) => void;
  /** Tags for the event of this boundary. They add to the tags of the scope. */
  tags?: Record<string, string>;
  /** Contexts for the event of this boundary. They add to the contexts of the scope. */
  contexts?: Record<string, Record<string, unknown>>;
}

interface ErrorBoundaryState {
  caught: boolean;
  error: unknown;
  componentStack: string;
}

/**
 * Runs a fallback function. The function can use hooks, and it can be a new function for each
 * render. This component is always the same one, so React keeps the state of the hooks.
 */
function Fallback({
  render,
  props,
}: {
  render: (props: FallbackProps) => ReactNode;
  props: FallbackProps;
}): ReactNode {
  return render(props);
}

// A class, or an object that memo() or forwardRef() made. A lazy() object can also be a
// node, for example in the output of a server component, so React renders it as a node.
const isComponent = (value: any): value is ComponentType<FallbackProps> =>
  value?.prototype?.isReactComponent ||
  /\.(memo|forward_ref)\)$/.test(String(Object(value).$$typeof));

const CLEAR: ErrorBoundaryState = { caught: false, error: undefined, componentStack: "" };

/**
 * Catches the errors of its children, sends them with the React component
 * stack in contexts.framework, and renders the fallback.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    // No class fields: they need helpers in the es2020 build.
    this.state = CLEAR;
    this.resetError = this.resetError.bind(this);
  }

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return { caught: true, error, componentStack: "" };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    const componentStack = info?.componentStack ?? "";
    let eventId: string | undefined;
    try {
      const { tags, contexts } = this.props;
      eventId = getClient()?.captureException(error, {
        mechanism: { type: "react.error_boundary", handled: false },
        contexts: { ...contexts, framework: frameworkContext(componentStack) },
        ...(tags ? { tags } : {}),
      });
    } catch {
      // The SDK never breaks the error boundary of the app.
    }
    this.setState({ componentStack });
    this.props.onError?.(error, componentStack, eventId);
  }

  /** Clears the error and renders the children again. */
  resetError(): void {
    const { error, componentStack } = this.state;
    this.props.onReset?.(error, componentStack);
    this.setState(CLEAR);
  }

  override render(): ReactNode {
    if (!this.state.caught) return this.props.children;
    const { fallback } = this.props;
    const { error, componentStack } = this.state;
    const props: FallbackProps = { error, componentStack, resetError: this.resetError };
    if (isComponent(fallback)) return createElement(fallback, props);
    if (typeof fallback === "function") {
      return createElement(Fallback, {
        render: fallback as (props: FallbackProps) => ReactNode,
        props,
      });
    }
    return (fallback as ReactNode) ?? null;
  }
}

/** Wraps a component in an ErrorBoundary with these props. */
export function withErrorBoundary<P extends object>(
  component: ComponentType<P>,
  options: Omit<ErrorBoundaryProps, "children"> = {},
): ComponentType<P> {
  // biome-ignore lint/correctness/noComponentHookFactories: a HOC makes one component for each call.
  const Wrapped = (props: P): ReactNode =>
    createElement(ErrorBoundary, options, createElement(component, props));
  Wrapped.displayName = `withErrorBoundary(${component.displayName || component.name || "Component"})`;
  return Wrapped;
}

/** The second argument of the error options of a React 19 root. */
export interface ReactErrorInfo {
  componentStack?: string | null | undefined;
  /** Only for onCaughtError: the error boundary that caught the error. */
  errorBoundary?: unknown;
}

export type ReactRootErrorHandler = (error: unknown, errorInfo: ReactErrorInfo) => void;

export interface ReactErrorHandlerOptions {
  /** Runs after the SDK sends an uncaught error. */
  onUncaughtError?: ReactRootErrorHandler;
  /** Runs after the SDK sends an error that an error boundary caught. */
  onCaughtError?: ReactRootErrorHandler;
  /** Runs after the SDK sends an error that React recovered from. */
  onRecoverableError?: ReactRootErrorHandler;
  /**
   * Log the error to the console when the option has no handler of its own.
   * React logs it when the root has no handler. Default: true.
   */
  logErrors?: boolean;
}

/** The error options for createRoot and hydrateRoot of React 19. */
export interface ReactRootErrorHandlers {
  onUncaughtError: ReactRootErrorHandler;
  onCaughtError: ReactRootErrorHandler;
  onRecoverableError: ReactRootErrorHandler;
}

/**
 * The error options of a React 19 root: createRoot(el, reactErrorHandler()).
 * Each handler sends the error with the component stack. An error that an
 * ErrorBoundary of this package caught is sent by that boundary only.
 */
export function reactErrorHandler(options: ReactErrorHandlerOptions = {}): ReactRootErrorHandlers {
  const { logErrors = true } = options;
  const handler =
    (hook: keyof ReactRootErrorHandlers, type: string, handled: boolean): ReactRootErrorHandler =>
    (error, errorInfo) => {
      try {
        if (!(errorInfo?.errorBoundary instanceof ErrorBoundary)) {
          getClient()?.captureException(error, {
            mechanism: { type, handled },
            contexts: { framework: frameworkContext(errorInfo?.componentStack) },
          });
        }
      } catch {
        // The SDK never breaks the error handling of React.
      }
      const own = options[hook];
      if (own) own(error, errorInfo);
      else if (logErrors) console.error(error);
    };
  return {
    onUncaughtError: handler("onUncaughtError", "react.uncaught_error", false),
    onCaughtError: handler("onCaughtError", "react.caught_error", false),
    onRecoverableError: handler("onRecoverableError", "react.recoverable_error", true),
  };
}
