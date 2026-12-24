import { defineConfig } from "tsdown";

/**
 * The private fields of the client, of the transport and of the serializer. The
 * minifier makes these names short: it cannot know that they are private. A name
 * in this list must not be the name of an option, of a field of an event, or of
 * a browser function that the SDK calls.
 */
const PRIVATE = [
  "change|current|drop|events|extend|fail|hidden|hook|inferIp|inHook|isLoop|logged|matches",
  "maxEvents|prepare|print|raiseStackLimit|recent|record|refusal|rule|seen|since",
  "accepts|away|batchBytes|batchItems|block|blocked|busy|bytes|closed|delay|deliver|disabled",
  "dropped|due|endpoint|ending|flushQueue|full|handle|held|idle|isBlocked|lose|maxQueue|note|overflow",
  "pause|paused|pausedUntil|probe|queue|refused|remove|resumeAt|retryAt|run|schedule|space|stop",
  "sendKeepalive|serverProtocol|take|tell|tellRejected|tellWait|timer|timerAt|turnOff|wait",
  "waiting|waitLogged|wake|why",
  "chars|guard|nodes|quiet|automatic|lighten|strict|culprit|ignore|fault|raised",
];

// A comment for the tree shaking has no effect inside the one chunk of the build.
const outputOptions = { comments: { annotation: false } };
const minify = { mangleProps: { include: new RegExp(`^(${PRIVATE.join("|")})$`) } };

export default defineConfig([
  {
    entry: ["src/index.ts"],
    format: ["esm", "cjs"],
    platform: "browser",
    target: "es2020",
    dts: true,
    sourcemap: true,
    clean: true,
    minify,
    // See core/src/runtime.ts.
    define: { MOTHTRAP_BROWSER: "true" },
    outputOptions,
  },
  {
    entry: { mothtrap: "src/index.ts" },
    format: ["iife"],
    globalName: "Mothtrap",
    platform: "browser",
    target: "es2020",
    sourcemap: true,
    minify,
    // See core/src/runtime.ts.
    define: { MOTHTRAP_BROWSER: "true" },
    outputOptions,
    outExtensions: () => ({ js: ".js" }),
  },
]);
