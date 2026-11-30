import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { threadsUrl, relay } from "../worker/threads-relay.js";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/threads-${name}.json`, import.meta.url), "utf8"));
const requestUrl = (url) => "https://post2md-threads.llmdragons.workers.dev/?url=" + encodeURIComponent(url);

test("Threads URL validation drops tracking", () => {
  const { url } = fixture("image");
  assert.equal(threadsUrl(url + "?xmt=1#top").href, url);
  assert.equal(threadsUrl("https://example.com/x"), null);
});

for (const [name, options, url, status, error] of [
  ["POST", { method: "POST" }, "https://www.threads.com/@kongbebee/post/Def4IviGeUo", 405, "GET only."],
  ["foreign origin", { headers: { Origin: "https://evil.example" } }, "https://www.threads.com/@kongbebee/post/Def4IviGeUo", 403, "Origin not allowed."],
  ["foreign URL", {}, "https://example.com/x", 400, "Not a Threads post link."],
]) {
  test(`relay rejects ${name}`, async () => {
    const calls = [];
    const fetch = async (...args) => { calls.push(args); return new Response("unexpected"); };
    const response = await relay(new Request(requestUrl(url), options), fetch);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
    assert.equal(calls.length, 0);
  });
}

for (const origin of ["https://shania87.github.io", null]) {
  test(`relay success: origin ${origin}`, async () => {
    const body = fixture("image"), calls = [];
    const fetch = async (url, options) => { calls.push({ url: String(url), options }); return new Response(body.html, { status: 200 }); };
    const response = await relay(new Request(requestUrl(body.url), { headers: origin ? { Origin: origin } : {} }), fetch);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
    assert.deepEqual(await response.json(), body);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, body.url);
    assert.equal(calls[0].options.redirect, "manual");
    assert.match(new Headers(calls[0].options.headers).get("User-Agent"), /Chrome/);
  });
}

test("share redirect resolves to the canonical post", async () => {
  const body = fixture("image"), calls = [];
  const share = "https://www.threads.com/share/BCOB18Y933/";
  const fetch = async (url) => {
    calls.push(String(url));
    return String(url) === share
      ? new Response(null, { status: 302, headers: { Location: "/@kongbebee/post/Def4IviGeUo?xmt=1" } })
      : new Response(body.html, { status: 200 });
  };
  const response = await relay(new Request(requestUrl(share)), fetch);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), body);
  assert.deepEqual(calls, [share, body.url]);
});

test("foreign redirect is rejected without fetching it", async () => {
  const body = fixture("image"), calls = [];
  const fetch = async (url) => { calls.push(String(url)); return new Response(null, { status: 302, headers: { Location: "https://evil.example/x" } }); };
  const response = await relay(new Request(requestUrl(body.url)), fetch);
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "Threads redirected somewhere unexpected." });
  assert.deepEqual(calls, [body.url]);
});

test("four same-host redirects exhaust the budget", async () => {
  const body = fixture("image"), calls = [];
  const fetch = async (url) => { calls.push(String(url)); return new Response(null, { status: 302, headers: { Location: body.url } }); };
  const response = await relay(new Request(requestUrl(body.url)), fetch);
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /too many redirects/i);
  assert.deepEqual(calls, [body.url, body.url, body.url, body.url]);
});

test("upstream 404 is a relay error", async () => {
  const fetch = async () => new Response("not found", { status: 404 });
  const response = await relay(new Request(requestUrl(fixture("image").url)), fetch);
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /404/);
});

const IMAGE = "https://i.redd.it/9e9sd6d4fh4i1.png";
const PNG = { "Content-Type": "image/png", "Content-Length": "3" };
const imageResponse = (headers, body = "png") => async () => new Response(body, { status: 200, headers });

test("relay streams an i.redd.it image through with CORS", async () => {
  const calls = [];
  const fetch = async (url, options) => { calls.push({ url: String(url), options }); return imageResponse(PNG)(); };
  const origin = "https://shania87.github.io";
  const response = await relay(new Request(requestUrl("https://i.redd.it:8443/9e9sd6d4fh4i1.png?x=1"), { headers: { Origin: origin } }), fetch);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(response.headers.get("Content-Type"), "image/png");
  assert.equal(response.headers.get("Vary"), "Origin");
  assert.equal(response.headers.get("Cache-Control"), "private, max-age=86400");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(await response.text(), "png");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, IMAGE, "port and query are dropped");
  assert.equal(calls[0].options.redirect, "manual");
  assert.ok(calls[0].options.signal instanceof AbortSignal);
});

for (const [name, url] of [
  ["another host", "https://preview.redd.it/9e9sd6d4fh4i1.png"],
  ["a non-image path", "https://i.redd.it/a/b.png"],
  ["plain http", "http://i.redd.it/9e9sd6d4fh4i1.png"],
]) {
  test(`relay does not fetch an image from ${name}`, async () => {
    let called = false;
    const response = await relay(new Request(requestUrl(url)), async () => { called = true; });
    assert.equal(response.status, 400);
    assert.equal(called, false);
  });
}

for (const [name, fetch, status] of [
  ["non-image content", imageResponse({ "Content-Type": "text/html", "Content-Length": "3" }), 502],
  ["declared oversize", imageResponse({ "Content-Type": "image/png", "Content-Length": String(15 * 1024 * 1024 + 1) }), 413],
  ["SVG content", imageResponse({ "Content-Type": "image/svg+xml", "Content-Length": "3" }), 502],
  ["no body", async () => new Response(null, { status: 200, headers: PNG }), 502],
  ["upstream error", async () => new Response("no", { status: 404, headers: PNG }), 502],
  ["upstream exception", async () => { throw new TypeError("network down"); }, 504],
]) {
  test(`relay rejects image with ${name}, keeping CORS`, async () => {
    const origin = "https://shania87.github.io";
    const response = await relay(new Request(requestUrl(IMAGE), { headers: { Origin: origin } }), fetch);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  });
}

test("relay stops an encoded image whose decoded size passes the cap", async () => {
  const fetch = imageResponse({ "Content-Type": "image/png", "Content-Length": "3" }, new Uint8Array(15 * 1024 * 1024 + 1));
  const response = await relay(new Request(requestUrl(IMAGE)), fetch);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Length"), null);
  await assert.rejects(response.arrayBuffer());
});

test("relay rejection survives an already-errored upstream body", async () => {
  const body = new ReadableStream({ start(controller) { controller.error(new Error("broken")); } });
  const fetch = async () => new Response(body, { status: 200, headers: { "Content-Type": "text/html", "Content-Length": "3" } });
  const response = await relay(new Request(requestUrl(IMAGE)), fetch);
  assert.equal(response.status, 502);
});

test("relay accepts an image with no Content-Length and mixed-case type", async () => {
  const response = await relay(new Request(requestUrl(IMAGE)), imageResponse({ "Content-Type": "Image/PNG" }));
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "png");
});

test("relay counts bytes across chunks against the cap", async () => {
  const half = 8 * 1024 * 1024;
  const fetch = async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(half)); controller.enqueue(new Uint8Array(half)); controller.close(); },
  }), { status: 200, headers: { "Content-Type": "image/png" } });
  const response = await relay(new Request(requestUrl(IMAGE)), fetch);
  await assert.rejects(response.arrayBuffer());
});

test("relay passes an image of exactly the cap", async () => {
  const fetch = imageResponse({ "Content-Type": "image/png" }, new Uint8Array(15 * 1024 * 1024));
  const response = await relay(new Request(requestUrl(IMAGE)), fetch);
  assert.equal((await response.arrayBuffer()).byteLength, 15 * 1024 * 1024);
});
