# Security policy

Only the latest release gets security fixes. If you use an older version, update first.

## Report a security problem

Do not open a public issue, a discussion or a pull request for a security problem. A public report shows the problem to attackers before a fix exists.

1. Open the [private report form](https://github.com/amedina068/mothtrap/security/advisories/new) of the main Mothtrap repo. It is also for the SDKs, the CLI and the protocol.
2. Write `mothtrap-js` in the title.
3. Put these items in the report:
   - The version of the package, and of Node or of the browser.
   - The name of the package, for example `@mothtrap/node`.
   - The steps that show the problem.
   - The effect: what an attacker can read, change or send.
   - A fix, if you have one.

Do not put real events, real stack traces or real keys in the report. Use `example.com` and fake values.

## What happens next

One person maintains this project, so answers are not immediate. The maintainer replies in the advisory, prepares a fix in private and publishes a release. Then the advisory becomes public. It gives you credit, unless you ask to stay anonymous.

## How the SDKs protect data

- The browser key (`mtp_`) is public by design. The server key (`mts_`) must stay on the server.
- The SDKs do not follow a redirect. The one exception is `sendBeacon`. The browser SDK uses it when a page closes and the browser refuses the usual request.
- `@mothtrap/node` needs `https://` for a public host.
- By default, `@mothtrap/node` sends no cookies and no request body. It sends the IP address of the client.
- By default, `@mothtrap/browser` sends URLs with no query string, and no user until your code calls `setUser`.
- `scrub` removes credentials before the event leaves the app. The privacy sections of [browser](browser/README.md#privacy) and [node](node/README.md#privacy) give its limits.
