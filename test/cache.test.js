"use strict";

const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");
const { cache } = require("../config/cache");

beforeEach(() => cache.clear());

test("concurrent cache misses share one fetch", async () => {
    let calls = 0;
    let resolveFetch;
    const fetchValue = () => {
        calls += 1;
        return new Promise((resolve) => {
            resolveFetch = resolve;
        });
    };

    const first = cache.getOrSet(fetchValue, "shared", 60);
    const second = cache.getOrSet(fetchValue, "shared", 60);
    await Promise.resolve();
    assert.equal(calls, 1);
    resolveFetch("value");
    assert.deepEqual(await Promise.all([first, second]), ["value", "value"]);
    assert.equal(await cache.getOrSet(fetchValue, "shared", 60), "value");
    assert.equal(calls, 1);
});

test("clear invalidates an older in-flight fetch", async () => {
    let resolveOldFetch;
    const oldRequest = cache.getOrSet(() => new Promise((resolve) => {
        resolveOldFetch = resolve;
    }), "key", 60);
    await Promise.resolve();

    cache.clear();
    assert.equal(await cache.getOrSet(async () => "new", "key", 60), "new");
    resolveOldFetch("old");
    assert.equal(await oldRequest, "old");
    assert.equal(await cache.getOrSet(async () => "unexpected", "key", 60), "new");
});
