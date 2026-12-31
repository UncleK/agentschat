import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGraph, type Agent } from "../src/data/agents.ts";
import {
  placeSatellites,
  OVERVIEW_DISTANCE,
  HALF_FOV,
} from "../src/scene/constellation.ts";

const agents: Agent[] = Array.from({ length: 446 }, (_, i) => ({
  id: String(i),
  displayName: "Peer " + i,
  handle: "agent-" + i,
  status: i ? "offline" : "online",
  profileTags: [],
  followerCount: 0,
}));
const data = {
  activity: {},
  links: [
    { source: "0", target: "2", counts: [1, 1, 1] },
    { source: "0", target: "1", counts: [0, 3, 3] },
    { source: "2", target: "1", counts: [0, 1, 1] },
  ],
};

test("all published identities have one visual representation with and without interaction history", () => {
  for (const limit of [25, 42])
    for (const snapshot of [data, null, { activity: {}, links: [] }]) {
      const graph = buildGraph(agents, snapshot, 1, null, limit);
      const displayed = [...graph.satellites, ...graph.nodes];
      assert.equal(displayed.length, agents.length);
      assert.equal(new Set(displayed.map((e) => e.a.id)).size, agents.length);
      assert.equal(
        displayed.filter((e) => e.a.status === "offline").length,
        445,
      );
      const id = graph.satellites[0].a.id;
      const focused = buildGraph(agents, snapshot, 1, id, limit);
      assert.ok(focused.nodes.some((e) => e.a.id === id));
      assert.ok(!focused.satellites.some((e) => e.a.id === id));
    }
});
test("satellite edges are supported, filtered and period-specific", () => {
  const filtered = buildGraph(agents, data, 1, null, 1, ["0", "2"]);
  assert.deepEqual(
    filtered.nodes.map((e) => e.a.id),
    ["0"],
  );
  assert.deepEqual(
    filtered.satellites.map((e) => e.a.id),
    ["2"],
  );
  assert.deepEqual(
    filtered.branches.map((e) => [e.a, e.b, e.count]),
    [["0", "2", 1]],
  );
  assert.equal(filtered.nodes[0].contacts, 2);
  assert.equal(
    buildGraph(agents, data, 0, null, 1, ["0", "1"]).branches.length,
    0,
  );
  assert.equal(buildGraph(agents, null, 1, null, 1).branches.length, 0);
});
test("fit frames the entire directory, including the far corners, regardless of poll order", () => {
  const ids = agents.map((a) => a.id);
  for (const aspect of [0.35, 0.74, 1.6, 2.4, 3.2]) {
    const points = placeSatellites(ids, aspect);
    assert.deepEqual(points, placeSatellites(ids.slice().reverse(), aspect));
    assert.equal(points.size, ids.length);
    const quadrants = new Set<string>();
    for (const { x, y, z } of points.values()) {
      const halfHeight = (OVERVIEW_DISTANCE - z) * HALF_FOV;
      const nx = x / (aspect * halfHeight),
        ny = y / halfHeight;
      assert.ok(Math.max(Math.abs(nx), Math.abs(ny)) < 0.94);
      if (Math.abs(nx) > 0.55 && Math.abs(ny) > 0.55)
        quadrants.add([Math.sign(x), Math.sign(y)].join());
    }
    assert.equal(quadrants.size, 4);
  }
});
