// The user info of a URL is a credential in each text. The other SDKs use the same values.
import { describe, expect, test } from "vitest";
import { hideSecrets } from "../src/secrets";

const SECRET = "Zq7Tok99xK";

describe("the user info of a URL", () => {
  test.each([
    [`https://${SECRET}@github.com/a.git`, "https://[Filtered]@github.com/a.git"],
    [`git+https://${SECRET}@host`, "git+https://[Filtered]@host"],
    [`https://admin:${SECRET}@host/a?b=1#c`, "https://admin:[Filtered]@host/a?b=1#c"],
    [`admin:${SECRET}@proxy:8080`, "[Filtered]@proxy:8080"],
    [`mail:${SECRET}@smtp:25`, "[Filtered]@smtp:25"],
    [`proxy=admin:${SECRET}@db.internal/x`, "proxy=admin:[Filtered]@db.internal/x"],
    [`admin:${SECRET}@db.example.com`, "admin:[Filtered]@db.example.com"],
    [`admin:${SECRET}@db.example.com.`, "admin:[Filtered]@db.example.com."],
    [`admin:${SECRET}@10.0.0.1/x`, "[Filtered]@10.0.0.1/x"],
    [`admin:${SECRET}@10.0.0.1:5432`, "[Filtered]@10.0.0.1:5432"],
    [`admin:${SECRET}@10.0.0.1.nip.io`, "admin:[Filtered]@10.0.0.1.nip.io"],
    [`admin:${SECRET}@[2001:db8::1]:80`, "[Filtered]@[2001:db8::1]:80"],
    [`admin:${SECRET}@::1`, "[Filtered]@::1"],
    [`admin:${SECRET}@localhost`, "[Filtered]@localhost"],
    [`admin:a@${SECRET}@proxy:8080`, "[Filtered]@proxy:8080"],
    [`admin:${SECRET}@a@db.example.com`, "admin:[Filtered]@db.example.com"],
    [`user@corp.com:${SECRET}@mail.corp.com`, "user@corp.com:[Filtered]@mail.corp.com"],
    [`//admin:${SECRET}@proxy`, "//[Filtered]@proxy"],
    [`smtp://user@corp.com:${SECRET}@mail`, "smtp://[Filtered]@mail"],
    [`smtp://user@corp.com:a/${SECRET}@mail`, "smtp://[Filtered]@mail"],
    [`https://admin:abc@${SECRET}@host`, "https://admin:[Filtered]@host"],
    [`https://admin:a/${SECRET}@host/x`, "https://admin:[Filtered]@host/x"],
    [`https://admin:a/b@${SECRET}@host`, "https://admin:[Filtered]@host"],

    [`https:\\/\\/${SECRET}@host\\/x`, "https:\\/\\/[Filtered]@host\\/x"],
    [`https%3A%2F%2Fadmin%3A${SECRET}%40host`, "https%3A%2F%2Fadmin%3A[Filtered]%40host"],
    [
      `https%253A%252F%252Fadmin%253A${SECRET}%2540host`,
      "https%253A%252F%252Fadmin%253A[Filtered]%2540host",
    ],
    [`%FF https%3a%2f%2f${SECRET}%40host%`, "%FF https%3a%2f%2f[Filtered]%40host%"],
    [`/cb?next=https%3A%2F%2Fx.com%2Fr%3Ftoken%3D${SECRET}&a=1`, "/cb?next=[Filtered]&a=1"],
  ])("%s", (text, out) => {
    expect(hideSecrets(text)).toBe(out);
    expect(hideSecrets(`see "${text}" now`)).not.toContain(SECRET);
    expect(hideSecrets(text, undefined, true)).not.toContain(SECRET);
  });

  test.each([
    "ana@example.com",
    "Write to ana@example.com, or to eva@example.com.",
    "mailto:ana@example.com",
    "email:ana@example.com,to:eva@example.com",
    "git@github.com:org/repo.git",
    "https://medium.com/@ana",
    "http://localhost:3000/@fs/app.js",
    "http://localhost:3000/a@b.c",
    "http://[::1]:8080/a@b",
    "https://x.com?email=ana@example.com",
    "https://x.com/r?next=https://y.com/@ana",
    "https://x.com/r?email=ana%40example.com&q=a%20b",
    "npm:lodash@4.17.21",
    "nginx:1.25@sha256:abcdef",
    "user:42@node1",
    "queue:emails@redis",
    "workspace:utils@1.0.0",
    "workspace:utils@v1.0.0:12:5",
    "dependency:lodash@4.17.21",
    "standup:daily@10:30",
    "//ns:item[@id=1]",
    "//ns:item[contains(@id,1)]/@name",
    "//ns:list/ns:item/@id",
    "https://fonts.googleapis.com/css2?family=Inter:wght@400;700&family=Lora:ital,wght@0,400;1,700",
    "Cannot find C:\\app\\node_modules\\@scope\\x",
    "C:/app/node_modules/@scope/x",
    "file:///C:/app/@scope/x",
    "constructor(private x:string,@Inject() y)",
    "At 10:30@office",
    "fn@http://localhost:3000/x.js:10:5",
    "100% of %zz",
  ])("%s stays", (text) => {
    expect(hideSecrets(text)).toBe(text);
  });

  test("each text of the rule of 0.7.1 is still filtered", () => {
    let seed = 5;
    const next = (max: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return (seed >>> 8) % max;
    };
    const parts = ["://", "//", ":", "@", "/", "?", "#", "&", "=", "%40", "%3A", " ", '"', "\\"];
    parts.push("https", "8080", ",", "[", "]", "mailto:", "b.c", "\\/");
    let count = 0;
    for (let n = 0; n < 100_000; n++) {
      let words = 0;
      const text = Array.from({ length: 2 + next(20) }, () =>
        next(3) ? parts[next(next(2) ? 5 : parts.length)] : `Q${words++}w`,
      ).join("");
      // The name of the user can stay.
      for (const [, found] of text.matchAll(/:\\*\/\\*\/[^\s/:@]*:([^\s/@]+)@/g))
        for (const [word] of found!.matchAll(/Q\d+w/g)) {
          count++;
          expect(hideSecrets(text), text).not.toContain(word);
        }
    }
    expect(count).toBeGreaterThan(1000);
  });

  test("a long run of any part costs linear time", () => {
    const parts = ["a", ":", "@", "/", "//", "%", "%25", "%40", "a:", "a@", "a:b@", "a/", "//a:"];
    parts.push("://a@", "\\", "/\\", ":\\", "?", "#", "[", "1:", "%2F%2Fa%3A", "a:b/@", "%zz");
    const edges = ["", "@", "/@", "//", "a:b@", ":", "%40"];
    const time = (text: string): number => {
      let best = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 2; i++) {
        const from = performance.now();
        hideSecrets(text);
        best = Math.min(best, performance.now() - from);
      }
      return best;
    };
    const slow: unknown[] = [];
    for (const part of parts)
      for (const start of ["", "a:b@", "%40"])
        for (const end of edges) {
          const text = (size: number) => start + part.repeat(size / part.length) + end;
          // Linear is 8 times and quadratic is 64 times. The 20 ms are for a slow computer. A
          // loaded computer can make one try slow, but quadratic time fails in each try.
          const isSlow = () => {
            const large = time(text(32_000));
            return large > 20 && large > 24 * time(text(4_000)) + 20;
          };
          if ([1, 2, 3, 4, 5].every(isSlow)) slow.push([start, part, end]);
        }
    expect(slow).toEqual([]);
  }, 60_000);
});
