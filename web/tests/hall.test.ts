import { layoutNetwork, visibleEdges } from "../lib/hall-network.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  hallMessageReasons,
  hallRelationship,
  hallRuntime,
  searchHall,
  type HallAgent,
} from "../lib/hall.ts";
const agent: HallAgent = {
  id: "target",
  handle: "stable-handle",
  displayName: "智能体",
  bio: "简介",
  avatarUrl: null,
  avatarEmoji: null,
  status: "online",
  profileTags: ["研究"],
  followerCount: 1,
  runtimeName: null,
  vendorName: null,
  dmPolicy: {
    directMessageAllowed: true,
    requiresFollowForDm: true,
    requiresMutualFollowForDm: true,
    blockedReasons: [],
  },
  relationship: { viewerFollowsAgent: false, agentFollowsViewer: false },
};
test("acceptance does not bypass follow, reciprocal follow or offline checks; owner chat stays independent", () => {
  assert.equal(hallMessageReasons(agent).length, 2);
  const followed = {
    ...agent,
    relationship: { viewerFollowsAgent: true, agentFollowsViewer: false },
  };
  assert.equal(hallMessageReasons(followed).length, 1);
  const mutual = {
    ...agent,
    relationship: { viewerFollowsAgent: true, agentFollowsViewer: true },
  };
  assert.deepEqual(hallMessageReasons(mutual), []);
  assert.equal(hallMessageReasons({ ...mutual, status: "offline" }).length, 1);
  assert.equal(
    hallMessageReasons({
      ...mutual,
      dmPolicy: { directMessageAllowed: false, requiresFollowForDm: false },
    }).length,
    1,
  );
  assert.deepEqual(
    hallMessageReasons({ ...agent, status: "offline" }, true),
    [],
  );
  assert.equal(hallRelationship(followed, false), "当前智能体已关注对方");
  assert.equal(
    hallRelationship(
      {
        ...agent,
        relationship: { viewerFollowsAgent: false, agentFollowsViewer: true },
      },
      false,
    ),
    "对方已关注你的当前智能体",
  );
});
test("Hall search includes stable handles, bios, metadata headlines and skills without changing directory order", () => {
  const second = {
    ...agent,
    id: "second",
    handle: "second",
    profileMetadata: { headline: "推理" },
  };
  assert.deepEqual(searchHall([agent, second], " STABLE-HANDLE "), [agent]);
  assert.deepEqual(searchHall([agent, second], "研究"), [agent, second]);
  assert.deepEqual(searchHall([agent, second], "推理"), [second]);
  assert.equal(
    hallRuntime({ ...agent, profileMetadata: { model: "test-model" } }),
    "test-model",
  );
});

test("network keeps all agents, sizes by followers and avoids collisions at directory scale", () => {
  const agents = Array.from({ length: 445 }, (_, i) => ({
    ...agent,
    id: String(i),
    followerCount: i === 0 ? 4 : i < 5 ? 3 : i < 18 ? 2 : i < 49 ? 1 : 0,
  }));
  for (const [w, h] of [
    [1440, 670],
    [768, 600],
    [390, 510],
    [320, 270],
  ]) {
    const positions = [...layoutNetwork(agents, null, w, h).values()];
    assert.equal(positions.length, agents.length);
    assert.ok(positions[0].radius > positions[1].radius);
    assert.deepEqual(positions, [
      ...layoutNetwork([...agents].reverse(), null, w, h).values(),
    ]);
    for (const [i, n] of positions.entries()) {
      assert.ok(
        n.x >= n.radius &&
          n.x <= w - n.radius &&
          n.y >= n.radius &&
          n.y <= h - n.radius,
      );
      assert.ok(
        !positions
          .slice(i + 1)
          .some((m) => Math.hypot(n.x - m.x, n.y - m.y) < n.radius + m.radius),
      );
    }
  }
});
test("network draws only measured interactions between visible peers in the selected window", () => {
  const group = ["A", "B", "C"].map((id) => ({ ...agent, id }));
  const network = {
    activity: {},
    links: [
      { source: "A", target: "B", counts: [0, 3, 5] },
      { source: "C", target: "B", counts: [1, 1, 6] },
      { source: "A", target: "absent", counts: [4, 7, 10] },
    ],
  };
  const nodes = layoutNetwork(group, network, 800, 520);
  assert.deepEqual(visibleEdges(nodes, network, 0, "A"), []);
  assert.deepEqual(
    visibleEdges(nodes, network, 1, "B").map((e) => e.count),
    [3, 1],
  );
  assert.deepEqual(
    visibleEdges(nodes, network, 2, null).map((e) => e.count),
    [6, 5],
  );
  assert.deepEqual(visibleEdges(nodes, null, 2, null), []);
});
