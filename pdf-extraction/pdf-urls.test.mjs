import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extractText } from "unpdf";
import { test } from "node:test";
import { download } from "./dist/main.js";

function allowedHosts(t, hosts) {
  const previous = process.env.PDF_ALLOWED_HOSTS;
  process.env.PDF_ALLOWED_HOSTS = hosts;
  t.after(() => {
    if (previous === undefined) delete process.env.PDF_ALLOWED_HOSTS;
    else process.env.PDF_ALLOWED_HOSTS = previous;
  });
}

test("relative and cross-host redirects are checked before fetching", async (t) => {
  allowedHosts(t, "files.example,cdn.example");
  const targets = [];
  const replies = [
    new Response(null, {status: 302, headers: {location: "/next"}}),
    new Response(null, {status: 307, headers: {location: "https://cdn.example/a.pdf?version=1"}}),
    new Response(await readFile(new URL("./invoices/pc-3390.pdf", import.meta.url))),
  ];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.redirect, "manual");
    targets.push(url.href);
    return replies.shift();
  });
  const { text } = await extractText(await download("https://files.example/a"), { mergePages: true });
  assert.match(text, /PC-3390/);
  assert.deepEqual(targets, ["https://files.example/a", "https://files.example/next", "https://cdn.example/a.pdf?version=1"]);
});

test("empty allowlist blocks the first request", async (t) => {
  allowedHosts(t, "");
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected fetch"));
  await assert.rejects(download("https://files.example/a"), {code: "source_not_allowed"});
  assert.equal(fetch.mock.callCount(), 0);
});

test("disallowed redirects never receive a request", async (t) => {
  allowedHosts(t, "files.example,cdn.example");
  for (const location of ["https://other.example/a", "http://files.example/a", "https://cdn.example:8443/a"]) {
    const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, {status: 302, headers: {location}}));
    await assert.rejects(download("https://files.example/a"), {code: "source_not_allowed"});
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
  }
});

test("redirect loops stop after five hops", async (t) => {
  allowedHosts(t, "files.example");
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, {status: 302, headers: {location: "/again"}}));
  await assert.rejects(download("https://files.example/a"), {code: "fetch_failed"});
  assert.equal(fetch.mock.callCount(), 6);
});
