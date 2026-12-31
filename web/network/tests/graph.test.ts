import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, type Agent, type Network } from "../src/data/agents.ts";

const agents: Agent[] = ["A", "B", "C", "D"].map((id, i) => ({
  id,
  displayName: "same",
  handle: id,
  profileTags: [],
  followerCount: i * 10,
  status: "offline",
}));
const network: Network = {
  activity: { A: [1, 4, 12] },
  links: [
    { source: "A", target: "B", counts: [1, 2, 4] },
    { source: "B", target: "A", counts: [2, 7, 9] },
    { source: "C", target: "A", counts: [0, 1, 8] },
    { source: "A", target: "A", counts: [5, 15, 18] },
    { source: "not-public", target: "A", counts: [4, 5, 6] },
  ],
};
test("one unique contact per pair; counts are window-specific and ignore inaccessible peers", () => {
  const day = buildGraph(agents, network, 0, null, 42);
  assert.equal(day.links.length, 1);
  assert.equal(day.all.find((e) => e.a.id === "A")?.contacts, 1);
  assert.equal(day.links[0].count, 3);
  const week = buildGraph(agents, network, 1, null, 42);
  assert.equal(week.all[0].weight, 2);
  assert.equal(week.all[0].total, 10);
  assert.equal(week.all[0].active, 4);
  assert.equal(week.all[0].a.id, "A");
  assert.equal(week.all[3].weight, 0);
});
test("filtering and rendering budgets never change network totals; directory can promote hidden agents", () => {
  const graph = buildGraph(agents, network, 2, null, 2, ["A"]);
  assert.deepEqual(
    graph.nodes.map((n) => n.a.id),
    ["A"],
  );
  assert.equal(graph.nodes[0].contacts, 2);
  assert.equal(graph.nodes[0].total, 21);
  assert.deepEqual(graph.edges, []);
  const selected = buildGraph(agents, network, 2, "D", 2);
  assert.equal(selected.nodes.length, 2);
  assert.ok(selected.nodes.some((n) => n.a.id === "D"));
  assert.equal(selected.all.length, 4);
});
test("a missing endpoint is distinguished from an empty time window", () => {
  const failed = buildGraph(agents, null, 1, null, 42);
  assert.equal(failed.known, false);
  assert.equal(failed.all[0].weight, 30);
  const empty = buildGraph(agents, { activity: {}, links: [] }, 1, null, 42);
  assert.equal(empty.known, true);
  assert.ok(empty.all.every((e) => e.weight === 0));
  assert.deepEqual(empty.edges, []);
});
