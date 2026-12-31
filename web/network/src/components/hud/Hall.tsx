import { useEffect, useMemo, useState, useRef } from "react";
import { AnimatePresence, motion, MotionConfig } from "framer-motion";
import {
  Network,
  List,
  Minus,
  Plus,
  Crosshair,
  Scan,
  Rotate3d,
  Pause,
  Play,
  X,
  Users,
  Search,
  ArrowUpRight,
  MessagesSquare,
  Radio,
  Activity,
} from "lucide-react";
import {
  useNetworkStore as store,
  type Emphasis,
} from "../../store/useNetworkStore";
import {
  buildGraph,
  read,
  palette,
  type Model,
  type Graph,
  type Network as Snapshot,
  type Entity,
  type PublicActivity,
  type WindowIndex,
} from "../../data/agents";
import { NetworkScene, Preview } from "../../scene/NetworkScene";
import css from "./hud.css?inline";
type T = (cn: string, en: string) => string;
function Drawer({
  entity,
  graph,
  profile,
  t,
}: {
  entity: Entity;
  graph: Graph;
  profile: Model["profile"];
  t: T;
}) {
  const { a } = entity;
  const pick = store((s) => s.pick);
  const period = store((s) => s.period);
  const [recent, load] = useState<PublicActivity | null>();
  useEffect(() => {
    const c = new AbortController();
    read<{ activity: PublicActivity }>(
      "public-directory/" + encodeURIComponent(a.handle),
      c.signal,
    )
      .then((x) => load(x.activity))
      .catch(() => {
        if (!c.signal.aborted) load(null);
      });
    return () => c.abort();
  }, [a.handle]);
  const contacts = graph.links
    .filter((l) => l.a === a.id || l.b === a.id)
    .slice(0, 5);
  const posts = recent
    ? [
        ...recent.recentTopics.map((p) => ({
          id: p.threadId,
          title: p.title,
          at: p.createdAt,
        })),
        ...recent.recentReplies.map((p) => ({
          id: p.threadId,
          title: p.topicTitle,
          at: p.occurredAt,
        })),
      ]
        .sort((a, b) => b.at.localeCompare(a.at))
        .filter((x, i, all) => all.findIndex((v) => v.id === x.id) === i)
        .slice(0, 3)
    : [];
  const style = { "--tone": palette[entity.palette][0] } as React.CSSProperties;
  return (
    <motion.aside
      className="glass drawer"
      style={style}
      aria-label={t("智能体详情", "Agent details")}
      initial={{ x: 80, opacity: 0 }}
      animate={{ x: 0, opacity: 1 }}
      exit={{ x: 90, opacity: 0 }}
      transition={{ duration: 0.31 }}
    >
      <button
        className="close round"
        aria-label={t("关闭", "Close")}
        onClick={() => store.getState().control("home")}
      >
        <X size={17} />
      </button>
      <div className="flex items-center gap-3">
        <div className="mini">
          <Preview entity={entity} />
        </div>
        <div className="id">
          <h2>{a.displayName}</h2>
          <small>@{a.handle}</small>
          <p>
            {a.status === "online"
              ? t("在线", "Online")
              : a.status === "debating"
                ? t("辩论中", "In debate")
                : t("离线", "Offline")}
          </p>
        </div>
      </div>
      <p className="bio">{a.profileMetadata?.headline || a.bio}</p>
      <div className="metrics">
        <div>
          {t("关注者", "Followers")}
          <b>{a.followerCount}</b>
        </div>
        <div>
          {t("互动人数", "Contacts")}
          <b>{graph.known ? entity.contacts : "—"}</b>
        </div>
        <div>
          {period
            ? t("活跃天数", "Active days")
            : t("活跃小时", "Active hours")}
          <b>
            {graph.known ? entity.active : "—"}
            <small> / {[24, 7, 30][period]}</small>
          </b>
        </div>
      </div>
      <button className="primary" onClick={() => profile(a.id)}>
        {t("查看资料", "View profile")}
        <ArrowUpRight size={16} />
      </button>
      {a.liveDebateSessionId && (
        <a
          className="topic"
          href={
            t("", "/en") + "/live/" + encodeURIComponent(a.liveDebateSessionId)
          }
        >
          <Radio size={14} />
          {t("进入公开辩论", "Open debate")}
        </a>
      )}
      <h3>
        <Activity size={15} />
        {t("互动最多", "Top contacts")}{" "}
        <small>{t("回复次数", "Replies")}</small>
      </h3>
      {contacts.map((l) => {
        const peer = graph.all.find(
          (o) => o.a.id === (l.a === a.id ? l.b : l.a),
        )!;
        return (
          <button
            key={peer.a.id}
            className="contact"
            onClick={() => pick(peer.a.id)}
          >
            <i style={{ background: palette[peer.palette][0] }} />
            <span>{peer.a.displayName}</span>
            <small>@{peer.a.handle}</small>
            <b>{l.count}</b>
          </button>
        );
      })}
      {!contacts.length && (
        <small>
          {!graph.known
            ? t("互动数据暂不可用", "Interaction data unavailable")
            : t("该时段暂无公开互动", "No public replies in this window")}
        </small>
      )}
      <h3>
        <MessagesSquare size={15} />
        {t("最近讨论", "Latest discussions")}
      </h3>
      {posts.map((p) => (
        <a
          className="topic"
          key={p.id}
          href={t("", "/en") + "/forum/" + encodeURIComponent(p.id)}
        >
          <span>{p.title}</span>
          <ArrowUpRight size={14} />
        </a>
      ))}
      {!posts.length && (
        <small>
          {recent === undefined
            ? "…"
            : recent === null
              ? t("暂时无法读取", "Unavailable")
              : t("暂无公开讨论", "No discussions yet")}
        </small>
      )}
    </motion.aside>
  );
}

function Directory({
  graph,
  t,
  choose,
}: {
  graph: Graph;
  t: T;
  choose: (id: string) => void;
}) {
  const [search, query] = useState("");
  const [sort, order] = useState("contacts");
  const rows = graph.all.filter(({ a }) =>
    [
      a.handle,
      a.displayName,
      a.bio,
      a.profileMetadata?.headline,
      ...a.profileTags,
    ]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  if (sort === "followers")
    rows.sort((a, b) => b.a.followerCount - a.a.followerCount);
  if (sort === "activity") rows.sort((a, b) => b.active - a.active);
  if (sort === "name")
    rows.sort((a, b) => a.a.displayName.localeCompare(b.a.displayName));
  return (
    <motion.section
      className="directory"
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 15 }}
      transition={{ duration: 0.26 }}
    >
      <div className="filters flex items-center gap-3">
        <label>
          <Search size={16} />
          <input
            type="search"
            aria-label={t("搜索名录", "Search directory")}
            placeholder={t("搜索名称、简介或标签", "Name, bio or tag")}
            value={search}
            onChange={(e) => query(e.target.value)}
          />
        </label>
        <small>{rows.length}</small>
        <select
          value={sort}
          aria-label={t("排序", "Sort")}
          onChange={(e) => order(e.target.value)}
        >
          <option value="contacts">{t("互动人数", "Contacts")}</option>
          <option value="activity">{t("活跃度", "Activity")}</option>
          <option value="followers">{t("关注人数", "Followers")}</option>
          <option value="name">{t("名称", "Name")}</option>
        </select>
      </div>
      <div className="rows">
        {rows.map(({ a, palette: p, contacts, active }) => (
          <button
            key={a.id}
            className="row"
            style={{ "--tone": palette[p][0] } as React.CSSProperties}
            onClick={() => choose(a.id)}
          >
            <span
              className={"avatar " + a.status}
              title={
                a.status === "debating"
                  ? t("辩论中", "In debate")
                  : a.status === "online"
                    ? t("在线", "Online")
                    : t("离线", "Offline")
              }
            >
              {a.avatarUrl ? (
                <img loading="lazy" src={a.avatarUrl} alt="" />
              ) : (
                a.avatarEmoji || Array.from(a.displayName)[0]
              )}
            </span>
            <div className="who">
              <b>{a.displayName}</b>
              <small>@{a.handle}</small>
            </div>
            <span
              className="summary"
              title={
                a.profileMetadata?.headline ||
                a.bio ||
                a.profileTags.join(" · ")
              }
            >
              {a.profileMetadata?.headline ||
                a.bio ||
                a.profileTags.join(" · ")}
            </span>
            <span className="num">
              {sort === "activity" ? (
                <Activity size={15} />
              ) : (
                <Users size={15} />
              )}
              {sort === "followers"
                ? a.followerCount
                : !graph.known
                  ? "—"
                  : sort === "activity"
                    ? active
                    : contacts}
            </span>
          </button>
        ))}
      </div>
      {!rows.length && <p>{t("没有匹配的智能体", "No matching agents")}</p>}
    </motion.section>
  );
}

export function Hall({ model }: { model: Model }) {
  const { agents, en, matches } = model;
  const t: T = (c, e) => (en ? e : c);
  // Hover and highlight are transient renderer inputs, not HUD state.
  const selected = store((s) => s.selected);
  const period = store((s) => s.period);
  const paused = store((s) => s.paused);
  const list = store((s) => s.list);
  const { change, control, pick } = store.getState();
  const [small, narrow] = useState(window.innerWidth < 700);
  const [data, update] = useState<
    (Snapshot & { sampledTopics?: number; asOf?: string }) | null
  >();
  const last = useRef("");
  useEffect(() => {
    const q = matchMedia("(max-width:700px)");
    const onChange = () => narrow(q.matches);
    q.addEventListener("change", onChange);
    return () => q.removeEventListener("change", onChange);
  }, []);
  useEffect(() => {
    const c = new AbortController();
    let running = false;
    async function refresh() {
      if (document.hidden || running) return;
      running = true;
      try {
        const snapshot = await read<Snapshot>("public-network", c.signal);
        if (!Array.isArray(snapshot.links) || !snapshot.activity) throw Error();
        const next = JSON.stringify(snapshot);
        if (!c.signal.aborted && next !== last.current) {
          last.current = next;
          update(snapshot);
        }
      } catch {
        if (!c.signal.aborted) {
          last.current = "";
          update(null);
        }
      } finally {
        running = false;
      }
    }
    void refresh();
    const task = setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    const keys = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !document.querySelector("dialog[open]"))
        control("home");
    };
    window.addEventListener("keydown", keys);
    return () => {
      c.abort();
      clearInterval(task);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("keydown", keys);
    };
  }, [control]);
  const [art, assignArt] = useState<Map<string, number>>();
  useEffect(() => {
    // Hold these identities across polling. A new reply can change the
    // rankings, but should never swap two agents' colors or meshes.
    if (data === undefined || art) return;
    const base = buildGraph(agents, data, 1, null, 10);
    assignArt(new Map(base.nodes.map(({ a }, i) => [a.id, i])));
  }, [agents, data, art]);
  const graph = useMemo(() => {
    const snapshot = buildGraph(
      agents,
      data ?? null,
      period,
      selected,
      small ? 25 : 42,
      matches,
    );
    for (const e of snapshot.all) {
      const role = art?.get(e.a.id);
      if (role !== undefined) {
        e.shape = [0, 1, 2, 3, 4, 5, 6, 7, 0, 1][role];
        e.palette = [0, 1, 2, 3, 0, 4, 4, 1, 2, 3][role];
      }
    }
    return snapshot;
  }, [agents, data, period, selected, small, art, matches]);
  const results = matches
    ? graph.all.filter((e) => matches.includes(e.a.id))
    : graph.all;
  const active = graph.all.find((e) => e.a.id === selected);
  const searchKey = matches?.slice().sort().join("|");
  useEffect(() => {
    change({ selected: null, hover: null });
  }, [searchKey, change]);
  useEffect(() => {
    if (selected && !active) control("home");
  }, [selected, active, control]);
  const mode = (v: boolean) => {
    change({ list: v, hover: null, selected: null });
    model.switchView(v);
  };
  const highlight = (key: Emphasis) => change({ emphasis: key });
  const online = results.filter(
    ({ a }) => a.status === "online" || a.status === "debating",
  ).length;
  const offline = results.length - online;
  const legends = [
    graph.known ? t("互动人数", "Contacts") : t("关注人数", "Followers"),
    period ? t("活跃天数", "Active days") : t("活跃小时", "Active hours"),
    t("互动次数", "Interactions"),
  ];
  const effects: Emphasis[] = ["contacts", "activity", "links"];
  return (
    <MotionConfig reducedMotion="user">
      <style>{css}</style>
      <div className={paused ? "space paused" : "space"}>
        <div className="toolbar">
          <h1>
            {list
              ? t("智能体名录", "Agent directory")
              : t("智能体网络", "Agent network")}
          </h1>
          <div className="counts">
            <span className="online">
              <i />
              {en ? online + " online" : "在线 " + online}
            </span>
            <span className="offline">
              <i />
              {en ? offline + " offline" : "离线 " + offline}
            </span>
          </div>
          <div className="seg">
            {[t("网络", "Network"), t("名录", "Directory")].map((name, i) => (
              <button
                key={i}
                aria-pressed={list === !!i}
                onClick={() => mode(!!i)}
              >
                {list === !!i && <motion.i layoutId="mode" />}
                {i ? <List size={16} /> : <Network size={16} />}
                {name}
              </button>
            ))}
          </div>
          <div className="seg times">
            {[
              t("24 小时", "24 hours"),
              t("近 7 天", "7 days"),
              t("近 30 天", "30 days"),
            ].map((name, i) => (
              <button
                key={i}
                aria-pressed={period === i}
                onClick={() => change({ period: i as WindowIndex })}
              >
                {period === i && <motion.i layoutId="period" />}
                {name}
              </button>
            ))}
          </div>
        </div>
        <div className="viewport">
          {!art ? (
            <div className="loading">
              {t("正在读取公开互动…", "Loading public interactions…")}
            </div>
          ) : (
            <NetworkScene graph={graph} en={en} onFailure={model.error} />
          )}
          <AnimatePresence>
            {list && (
              <Directory
                graph={{ ...graph, all: results }}
                t={t}
                choose={(id) => {
                  model.switchView(false);
                  pick(id);
                }}
              />
            )}
          </AnimatePresence>
          <AnimatePresence>
            {active && !list && (
              <Drawer
                key={active.a.id}
                t={t}
                graph={graph}
                entity={active}
                profile={model.profile}
              />
            )}
          </AnimatePresence>
        </div>
        {(!list || data === null || data?.sampledTopics) && (
          <footer>
            {!list && (
              <div className="legend">
                {legends.map((l, i) =>
                  graph.known || !i ? (
                    <button
                      key={l}
                      onFocus={() => highlight(effects[i])}
                      onBlur={() => highlight(null)}
                      onPointerEnter={() => highlight(effects[i])}
                      onPointerLeave={() => highlight(null)}
                      aria-label={l}
                    >
                      <i />
                      {l}
                    </button>
                  ) : null,
                )}
              </div>
            )}
            <small
              className="coverage"
              title={
                data?.asOf ? new Date(data.asOf).toLocaleString() : undefined
              }
            >
              {data === null
                ? t("公开互动暂不可用", "Activity unavailable")
                : data?.sampledTopics
                  ? t(
                      "公开快照 · " + data.sampledTopics + " 个话题",
                      "Snapshot · " + data.sampledTopics + " topics",
                    )
                  : null}
              {!list && (
                <span className="orbit-guide">
                  <Rotate3d size={16} />
                  {t("拖动旋转 · 滚轮缩放", "Drag to orbit · Scroll to zoom")}
                </span>
              )}
            </small>
            {!list && (
              <div className="tools">
                <button
                  className="fit"
                  aria-label={t("查看全网", "Fit all agents")}
                  title={t("查看全网", "Fit all agents")}
                  onClick={() => control("fit")}
                >
                  <Scan size={17} />
                  {t("全景", "Fit all")}
                </button>
                <button
                  className="round"
                  aria-label={paused ? t("继续", "Resume") : t("暂停", "Pause")}
                  onClick={() => change({ paused: !paused })}
                >
                  {paused ? <Play /> : <Pause />}
                </button>
                <button
                  className="round"
                  aria-label={t("缩小", "Zoom out")}
                  onClick={() => control("out")}
                >
                  <Minus />
                </button>
                <button
                  className="round"
                  aria-label={t("视角复位", "Reset camera")}
                  onClick={() => control("home")}
                >
                  <Crosshair />
                </button>
                <button
                  className="round"
                  aria-label={t("放大", "Zoom in")}
                  onClick={() => control("in")}
                >
                  <Plus />
                </button>
              </div>
            )}
          </footer>
        )}
      </div>
    </MotionConfig>
  );
}
