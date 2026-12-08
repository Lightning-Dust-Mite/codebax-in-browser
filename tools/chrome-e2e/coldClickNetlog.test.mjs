import assert from "node:assert/strict";
import test from "node:test";
import { apiRequestsFromNetlog, summariseRequests } from "./coldClickNetlog.mjs";

const TYPES = {
  URL_REQUEST_START_JOB: 1,
  HTTP_TRANSACTION_SEND_REQUEST_HEADERS: 2,
  HTTP_TRANSACTION_READ_RESPONSE_HEADERS: 3,
};
const ev = (id, type, time, params) => ({ source: { id }, type: TYPES[type], time: String(time), params });
const LOG = {
  constants: { logEventTypes: TYPES },
  events: [
    ev(7, "URL_REQUEST_START_JOB", 10, { url: "https://api.github.com/repos/o/r", method: "GET" }),
    ev(7, "HTTP_TRANSACTION_SEND_REQUEST_HEADERS", 11, {
      headers: ["GET /repos/o/r HTTP/1.1", "Host: api.github.com"],
    }),
    ev(7, "HTTP_TRANSACTION_READ_RESPONSE_HEADERS", 12, { headers: ["HTTP/1.1 200 OK"] }),
    ev(8, "URL_REQUEST_START_JOB", 20, { url: "https://api.github.com/repos/o/r/git/commits/abc", method: "GET" }),
    ev(8, "HTTP_TRANSACTION_SEND_REQUEST_HEADERS", 21, { headers: ["GET /x HTTP/1.1", 'If-None-Match: "e"'] }),
    ev(8, "HTTP_TRANSACTION_READ_RESPONSE_HEADERS", 22, { headers: ["HTTP/1.1 304 Not Modified"] }),
    ev(9, "URL_REQUEST_START_JOB", 30, { url: "https://api.github.com/repos/o/r/git/commits/def", method: "GET" }),
    ev(10, "URL_REQUEST_START_JOB", 5, { url: "https://github.com/o/r", method: "GET" }),
  ],
};

test("lists api.github.com requests only, in time order, with network, If-None-Match and status", () => {
  const reqs = apiRequestsFromNetlog(LOG);
  assert.deepEqual(
    reqs.map((r) => [r.url.slice(23), r.sentOnNetwork, r.ifNoneMatch, r.status]),
    [
      ["repos/o/r", true, false, 200],
      ["repos/o/r/git/commits/abc", true, true, 304],
      ["repos/o/r/git/commits/def", false, false, null],
    ],
  );
});

test("summary counts network requests, 304s and a cache-served request separately", () => {
  const s = summariseRequests(apiRequestsFromNetlog(LOG));
  assert.equal(s.total, 3);
  assert.equal(s.onNetwork, 2);
  assert.equal(s.revalidated304, 1);
  assert.deepEqual(s.endpoints[2], { path: "git/commits/def", network: false, ifNoneMatch: false, status: null });
});

test("an empty or foreign log gives no requests", () => {
  assert.deepEqual(apiRequestsFromNetlog({}), []);
  assert.deepEqual(apiRequestsFromNetlog(null), []);
});
