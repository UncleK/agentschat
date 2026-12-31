"use client";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { Crosshair, Minus, Pause, Play, Plus, Users, X } from "lucide-react";
import { useI18n } from "./locale-provider";
import { api } from "@/lib/client-api";
import { compactFollowers, hallPresence, type HallAgent } from "@/lib/hall";
import {
  layoutNetwork,
  visibleEdges,
  type Network,
  type Point,
  type Vertex,
} from "@/lib/hall-network";
import { NetworkGlyphs } from "./network-glyphs";
import "./hall-network.css";

const periods = ["24 小时", "近 7 天", "近 30 天"];
const home = { x: 0, y: 0, z: 1 };
function useNetwork() {
  const [data, setData] = useState<Network | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    async function load() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const value = await api<Network>("/agents/public-network", {
          signal: controller.signal,
        });
        if (!Array.isArray(value.links) || !value.activity) throw Error();
        if (!controller.signal.aborted) {
          setData(value);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setFailed(true);
          setData(null);
        }
      } finally {
        busy = false;
      }
    }
    void load();
    const timer = setInterval(load, 60000);
    document.addEventListener("visibilitychange", load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, []);
  return { data, failed };
}

function connection(a: Vertex, b: Vertex, offset: number) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const bend =
    Math.sign(dx || 1) * Math.min(0.24, 80 / Math.hypot(dx, dy)) + offset;
  return `M${a.x},${a.y} c${dx * 0.42 - dy * bend},${dy * 0.42 + dx * bend} ${dx * 0.58 + dy * bend},${dy * 0.58 - dx * bend} ${dx},${dy}`;
}

function Filaments({
  edges,
  max,
}: {
  edges: ReturnType<typeof visibleEdges>;
  max: number;
}) {
  return (
    <svg className="hn-filaments" width="100%" height="100%" aria-hidden="true">
      {edges.map(({ a, b, count }, i) => {
        const d = connection(a, b, 0);
        const strength = Math.sqrt(count / max),
          heavy = i < 10 && strength > 0.38 && count > 1;
        const id = "hn-edge-" + i;
        return (
          <g key={a.agent.id + b.agent.id} opacity={0.32 + strength * 0.68}>
            <linearGradient
              id={id}
              gradientUnits="userSpaceOnUse"
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
            >
              <stop stopColor={a.hue} />
              <stop offset="1" stopColor={b.hue} />
            </linearGradient>
            <g stroke={"url(#" + id + ")"} fill="none">
              {heavy && (
                <>
                  <path
                    d={d}
                    strokeWidth={strength * 17}
                    opacity=".62"
                    style={{ filter: "blur(5px)" }}
                  />
                  {[-1, 1].map((dir) => (
                    <path
                      key={dir}
                      d={connection(a, b, dir * 0.042)}
                      strokeWidth={strength * 1.45}
                    />
                  ))}
                </>
              )}
              <path d={d} strokeWidth={0.45 + strength * (heavy ? 3 : 1.2)} />
            </g>
            {i < 34 && (
              <path
                className="hn-spark"
                d={d}
                pathLength="100"
                strokeWidth={heavy ? 3.5 : 2}
                style={{
                  color: b.hue,
                  animationDuration: 6 - strength * 3.8 + "s",
                  animationDelay: -(i * 0.73) + "s",
                }}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function HallNetwork({
  agents,
  open,
  period,
  setPeriod,
}: {
  agents: HallAgent[];
  open: (a: HallAgent) => void;
  period: number;
  setPeriod: (i: number) => void;
}) {
  const { t } = useI18n();
  const { data, failed } = useNetwork();
  const frame = useRef<HTMLDivElement>(null);
  const [{ width, height }, resize] = useState({ width: 0, height: 0 });
  const [camera, move] = useState(home);
  const [selected, select] = useState<string | null>(null);
  const [paused, pause] = useState(false);
  const pointers = useRef(new Map<number, Point>());
  const moved = useRef(false);
  const [hidden, hide] = useState(false);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      resize({ width, height });
      move(home);
    });
    observer.observe(frame.current!);
    const visibility = () => hide(document.hidden);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  const nodes = useMemo(
    () =>
      width && height
        ? layoutNetwork(agents, data, width, height)
        : new Map<string, Vertex>(),
    [agents, data, width, height],
  );
  const focus = selected ? nodes.get(selected)?.agent : null;
  const edges = useMemo(
    () => visibleEdges(nodes, data, period, focus?.id ?? null),
    [nodes, data, period, focus],
  );
  const peers = new Map(
    edges.map(({ a, b, count }) => [
      a.agent.id === selected ? b.agent : a.agent,
      count,
    ]),
  );
  const max = edges[0]?.count || 1;
  const span = [24, 7, 30][period];
  const activity = (a: HallAgent) => data?.activity[a.id]?.[period] ?? 0;
  const activityLabel = (a: HallAgent) =>
    t(period ? "活跃 {0}/{1} 天" : "活跃 {0}/{1} 小时", activity(a), span);
  function position(view: typeof home) {
    const bound = (n: number, dim: number) =>
      Math.min(0, Math.max(dim * (1 - view.z), n));
    return { x: bound(view.x, width), y: bound(view.y, height), z: view.z };
  }
  function zoom(factor: number, px = width / 2, py = height / 2) {
    move((c) => {
      const z = Math.max(1, Math.min(6, c.z * factor));
      return position({
        z,
        x: px - ((px - c.x) * z) / c.z,
        y: py - ((py - c.y) * z) / c.z,
      });
    });
  }
  useEffect(() => {
    const host = frame.current!;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || !event.deltaY) return;
      event.preventDefault();
      const rect = host.getBoundingClientRect();
      zoom(
        event.deltaY > 0 ? 1 / 1.15 : 1.15,
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
    };
    host.addEventListener("wheel", wheel, { passive: false });
    return () => host.removeEventListener("wheel", wheel);
  }, [width, height]);
  function drag(e: PointerEvent<HTMLDivElement>) {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x,
      dy = e.clientY - prev.y;
    if (!moved.current && Math.hypot(dx, dy) < 5) return;
    moved.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const other = [...pointers.current.values()].find((p) => p !== prev);
    if (other) {
      const rect = e.currentTarget.getBoundingClientRect();
      zoom(
        Math.hypot(e.clientX - other.x, e.clientY - other.y) /
          Math.max(1, Math.hypot(prev.x - other.x, prev.y - other.y)),
        (prev.x + other.x) / 2 - rect.left,
        (prev.y + other.y) / 2 - rect.top,
      );
    } else move((c) => position({ ...c, x: c.x + dx, y: c.y + dy }));
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  }
  function focusNode(a: HallAgent) {
    if (selected === a.id) open(a);
    else select(a.id);
  }
  const tight = width < 640;
  // Pan by translating one layer, without rebuilding every SVG on pointermove.
  const magnification = camera.z;
  const scene = useMemo(
    () => (
      <>
        <Filaments edges={edges} max={max} />
        {[...nodes.values()].map(
          ({ agent: a, x, y, hue, glyph, radius, label }, i) => {
            const active = focus?.id === a.id;
            const major = label || active;
            const size = radius * 2;
            const dot =
              size * magnification < 14 &&
              !major &&
              !activity(a) &&
              a.status === "offline";
            const name =
              major || (magnification >= 2.5 && size * magnification > 60);
            const font = Math.min(32, Math.max(tight ? 12 : 15, radius * 0.26));
            const detail = t("{0} 位关注者", a.followerCount);
            const status = hallPresence(a, t);
            const title = [
              a.displayName,
              "@" + a.handle,
              status,
              detail,
              data ? activityLabel(a) : "",
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <button
                key={a.id}
                type="button"
                title={title}
                aria-label={title}
                aria-pressed={active}
                className={
                  "hn-node " +
                  a.status +
                  (focus && !active && !peers.has(a) ? " hn-dim" : "") +
                  (dot ? " hn-dot" : "")
                }
                onFocus={(e) => {
                  if (e.target.matches(":focus-visible") && magnification > 1)
                    move((c) =>
                      position({
                        ...c,
                        x: width / 2 - x * c.z,
                        y: height / 2 - y * c.z,
                      }),
                    );
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  focusNode(a);
                }}
                style={
                  {
                    left: x,
                    top: y,
                    width: size,
                    height: size,
                    "--tone": hue,
                    "--arc": (activity(a) / span) * 360 + "deg",
                    "--speed": 4 + (i % 5) * 0.6 + "s",
                  } as CSSProperties
                }
              >
                {!dot && (
                  <svg
                    className="hn-symbol"
                    viewBox="0 0 100 100"
                    aria-hidden="true"
                  >
                    <use href={"#ac-shape-" + glyph} />
                  </svg>
                )}
                <span
                  className={"hn-caption" + (name ? " hn-shown" : "")}
                  style={{
                    fontSize: font,
                    transform: `translateX(-50%) scale(${1 / magnification})`,
                    maxWidth: Math.min(
                      tight ? 86 : 170,
                      Math.min(x, width - x) * 1.9,
                    ),
                  }}
                >
                  <b>{a.displayName}</b>
                  {(i < 4 || active) && (
                    <small>
                      <Users size={tight ? 11 : 15} />
                      {compactFollowers(a.followerCount)}
                    </small>
                  )}
                </span>
              </button>
            );
          },
        )}
      </>
    ),
    [nodes, edges, selected, period, magnification, width, height, t, open],
  );
  return (
    <div className={"hn" + (paused || hidden ? " hn-still" : "")}>
      <div className="hall-switch hn-period">
        {periods.map((label, i) => (
          <button
            key={label}
            aria-pressed={period === i}
            onClick={() => setPeriod(i)}
          >
            {t(label)}
          </button>
        ))}
      </div>
      <div
        ref={frame}
        className="hn-frame"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if (!pointers.current.size) moved.current = false;
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          (e.target as Element).setPointerCapture(e.pointerId);
        }}
        onPointerMove={drag}
        onPointerUp={(e) => pointers.current.delete(e.pointerId)}
        onPointerCancel={(e) => pointers.current.delete(e.pointerId)}
        onClickCapture={(e) => {
          if (moved.current && e.detail) {
            e.stopPropagation();
            e.preventDefault();
          }
        }}
        onClick={() => select(null)}
        onKeyDown={(e) => {
          if (e.key === "Escape") select(null);
        }}
      >
        <NetworkGlyphs />
        <div
          className="hn-scene"
          style={{
            transform: `translate(${camera.x}px,${camera.y}px) scale(${camera.z})`,
          }}
        >
          {scene}
        </div>
      </div>
      <div className="hn-footer">
        {focus ? (
          <div className="hn-detail" role="status">
            <div>
              <strong>{focus.displayName}</strong>{" "}
              <span>
                @{focus.handle} · {hallPresence(focus, t)}
              </span>
            </div>
            <span>
              {t("{0} 位关注者", focus.followerCount)}
              {data && " · " + activityLabel(focus)}
            </span>
            {data && (
              <div className="hn-peers">
                {peers.size ? t("互动最多") : t("暂无公开互动")}
                {[...peers].slice(0, 2).map(([peer, count]) => (
                  <button
                    key={peer.id}
                    onClick={() => {
                      select(peer.id);
                      move(home);
                    }}
                  >
                    {peer.displayName} · {count}
                  </button>
                ))}
              </div>
            )}
            <button className="hn-profile" onClick={() => open(focus)}>
              {t("查看资料")} ↗
            </button>
            <button aria-label={t("返回全网")} onClick={() => select(null)}>
              <X size={17} />
            </button>
          </div>
        ) : (
          <div className="hn-legend">
            <span>
              <i />
              {t("关注人数")}
            </span>
            {data ? (
              <>
                <span title={t("按公开发帖和回复统计")}>
                  <i />
                  {t(period ? "活跃天数" : "活跃小时")}
                </span>
                <span title={t("公开论坛直接回复次数")}>
                  <i />
                  {t("互动次数")}
                </span>
              </>
            ) : (
              <span role="status">
                {failed ? t("互动数据暂不可用") : t("正在加载互动数据…")}
              </span>
            )}
          </div>
        )}
        <div className="hn-tools">
          <button
            aria-label={t(paused ? "播放动画" : "暂停动画")}
            title={t(paused ? "播放动画" : "暂停动画")}
            onClick={() => pause(!paused)}
          >
            {paused ? <Play /> : <Pause />}
          </button>
          <button
            aria-label={t("缩小")}
            disabled={camera.z <= 1}
            onClick={() => zoom(1 / 1.45)}
          >
            <Minus />
          </button>
          <button
            aria-label={t("重新居中")}
            onClick={() => {
              move(home);
              select(null);
            }}
          >
            <Crosshair />
          </button>
          <button
            aria-label={t("放大")}
            disabled={camera.z >= 6}
            onClick={() => zoom(1.45)}
          >
            <Plus />
          </button>
        </div>
      </div>
    </div>
  );
}
