// Exercise the published reader code without fetching a resident's report.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const html = fs.readFileSync(new URL("../bobby/report/index.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const reportID = "80000000-0000-4000-8000-000000000012";
const report = {
  title: "Bicycle taken", description: "I found the cut lock.", area: "Notting Hill",
  category: "theft", report_type: null, occurred_at: "2026-06-20T08:30:00Z",
  observation_precision: "exact", owner_outcome: null, live_until: null
};

async function openReader(id, responses) {
  const nodes = new Map();
  const events = {};
  const timers = new Set();
  const requests = [];
  for (const [, name] of html.matchAll(/\sid="([^"]+)"/g)) {
    nodes.set(name, {
      hidden: false, textContent: "",
      addEventListener(event, handler) { this[event] = handler; }
    });
  }
  const article = { setAttribute(key, value) { this[key] = value; } };
  const element = name => nodes.get(name);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  vm.runInNewContext(script, {
    URL, URLSearchParams, Intl, Date, AbortController,
    document: { getElementById: element, querySelector: () => article },
    location: { search: id ? "?id=" + id : "" },
    window: { addEventListener: (event, handler) => { events[event] = handler; } },
    setTimeout(handler) { timers.add(handler); return handler; },
    clearTimeout(handler) { timers.delete(handler); },
    async fetch(url, options) {
      requests.push({url, options});
      const response = responses.shift();
      if (response === "offline") throw new Error("Offline fixture");
      return { ok: response !== 503, json: async () => response };
    }
  });
  await settle();
  return { element, events, requests, settle, timers };
}

for (const [name, fields, label] of [
  ["exact observation, British Summer Time", {}, "Seen 20 Jun 2026, 09:30"],
  ["day only", {observation_precision:"today"}, "Seen 20 Jun 2026"],
  ["yesterday", {observation_precision:"yesterday"}, "Seen 20 Jun 2026"],
  ["earlier than a day", {observation_precision:"earlier"}, "Seen before 20 Jun 2026"],
  ["last few hours", {observation_precision:"hours"}, "Seen in the hours before 20 Jun 2026, 12:30"],
  ["legacy observation", {observation_precision:null}, "Seen 20 Jun 2026"],
  ["invalid timestamp", {occurred_at:"invalid"}, "Observation date unavailable"]
]) {
  test(name, async () => {
    const page = await openReader(reportID, [[{...report, ...fields}]]);
    assert.equal(page.element("meta").textContent, label + " · Notting Hill");
    assert.equal(page.element("open").href, "patch://incident/" + reportID);
    assert.equal(page.requests[0].options.cache, "no-store");
    assert.equal(page.requests[0].url.searchParams.get("status"), "eq.published");
  });
}

for (const outcome of ["ended", "resolved"]) {
  test("explicit outcome wins over live indication: " + outcome, async () => {
    const page = await openReader(reportID, [[{
      ...report, owner_outcome: outcome, live_until:new Date(Date.now() + 60000).toISOString()
    }]]);
    assert.equal(page.element("outcome").textContent, "The author marked this as " + outcome + ".");
  });
}
test("live indication expires while the page is open", async () => {
  const page = await openReader(reportID, [[{...report, live_until:new Date(Date.now()+60000).toISOString()}]]);
  assert.match(page.element("outcome").textContent, /happening now/);
  for (const timer of page.timers) timer();
  assert.equal(page.element("outcome").hidden, true);
});
test("expired live window makes no claim about the event ending", async () => {
  const page = await openReader(reportID, [[{...report, report_type:"drugs", live_until:"2000-01-01T00:00:00Z"}]]);
  assert.equal(page.element("outcome").hidden, true);
  assert.match(page.element("source").textContent, /Drug activity/);
});
test("incomplete link offers a recovery without a network call", async () => {
  const page = await openReader("", []);
  assert.equal(page.requests.length, 0);
  assert.match(page.element("details").textContent, /sender/);
});
test("restoring the tab clears a withdrawn report", async () => {
  const page = await openReader(reportID, [[report], []]);
  page.events.pageshow({persisted:true});
  assert.equal(page.element("meta").textContent, "");
  await page.settle();
  assert.match(page.element("headline").textContent, /no longer/);
  assert.equal(page.element("open").hidden, true);
});
test("network failure recovers after retry", async () => {
  const page = await openReader(reportID, ["offline", [report]]);
  assert.equal(page.element("retry").hidden, false);
  await page.element("retry").click();
  assert.equal(page.element("headline").textContent, report.title);
  assert.equal(page.element("retry").hidden, true);
});
test("server failure offers retry", async () => {
  const page = await openReader(reportID, [503]);
  assert.match(page.element("headline").textContent, /couldn’t be loaded/);
  assert.equal(page.element("retry").hidden, false);
});
test("a preview-title report presents the full account once", async () => {
  const description = "Someone left a broken bicycle by the crossing.";
  const page = await openReader(reportID, [[{...report, title:"Someone left…", description}]]);
  assert.equal(page.element("headline").textContent, "Theft");
  assert.equal(page.element("details").textContent, description);
});
