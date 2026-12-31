import { Canvas, useThree, useFrame } from "@react-three/fiber";
import {
  CameraControls,
  CameraControlsImpl,
  PerformanceMonitor,
} from "@react-three/drei";
import {
  Bloom,
  EffectComposer,
  ToneMapping,
  Vignette,
} from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import * as T from "three";
import { Engine, makeOrb } from "./engine";
import { HOME_DISTANCE as distance, OVERVIEW_DISTANCE } from "./constellation";
import { geometryBank } from "./totems/geometries";
import { useNetworkStore as store } from "../store/useNetworkStore";
import type { Entity, Graph } from "../data/agents";

type Props = {
  graph: Graph;
  labels: Map<string, HTMLButtonElement>;
  host: RefObject<HTMLDivElement | null>;
  engine: RefObject<Engine | null>;
  hint: RefObject<HTMLSpanElement | null>;
};
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const reduced = () => motion.matches;
function View({ graph, labels, host, engine, hint }: Props) {
  const world = useRef<T.Group>(null!);
  const controls = useRef<CameraControlsImpl>(null!);
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);
  const period = store((s) => s.period);
  const focus = store((s) => s.selected);
  const list = store((s) => s.list);
  const gesture = useRef(false);
  const lastSelection = useRef<string | null>("initial");
  const tilt = useMemo(() => new T.Vector2(), []);
  const target = useMemo(() => new T.Vector2(), []);
  const touched = useRef(false);
  const followUntil = useRef(0);
  const command = store((s) => s.camera);
  useLayoutEffect(() => {
    const runtime = new Engine(world.current, labels, hint.current!);
    engine.current = runtime;
    const el = host.current!;
    function move(e: PointerEvent) {
      if (e.pointerType !== "mouse" || gesture.current || reduced()) return;
      const box = el.getBoundingClientRect();
      target.set(
        (e.clientX - box.left) / box.width - 0.5,
        (e.clientY - box.top) / box.height - 0.5,
      );
    }
    function clear() {
      target.set(0, 0);
    }
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", clear);
    return () => {
      runtime.dispose();
      engine.current = null;
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", clear);
    };
  }, [host, labels, target, engine, hint]);
  useLayoutEffect(() => {
    engine.current?.update(
      graph,
      period,
      size.width / Math.max(1, size.height),
    );
  }, [graph, period, size]);
  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    c.mouseButtons.left = CameraControlsImpl.ACTION.ROTATE;
    c.mouseButtons.right = CameraControlsImpl.ACTION.TRUCK;
    c.touches.one = CameraControlsImpl.ACTION.TOUCH_ROTATE;
    c.touches.two = CameraControlsImpl.ACTION.TOUCH_DOLLY_TRUCK;
    c.smoothTime = reduced() ? 0.01 : 0.42;
    c.draggingSmoothTime = 0.13;
    c.minDistance = 2.9;
    c.maxDistance = OVERVIEW_DISTANCE;
    c.azimuthRotateSpeed = 0.48;
    c.polarRotateSpeed = 0.48;
    c.dollyToCursor = false;
    const away = !touched.current && !reduced();
    if (away) c.setLookAt(0.42, 1.1, 22, 0, 0, 0, false);
    touched.current = true;
    return () => c.dispose();
  }, [gl]);
  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    followUntil.current = 0;
    if (!focus || list) {
      if (!lastSelection.current && !list) return;
      lastSelection.current = list ? "directory" : null;
      c.setLookAt(0, 0, list ? 19.8 : distance, 0, 0, 0, !reduced());
      return;
    }
    lastSelection.current = focus;
    const orb = engine.current?.orbs.get(focus);
    if (!orb) return;
    followUntil.current = performance.now() + 1550;
    const p = orb.goal;
    const narrow = size.width < 710;
    const dist = Math.max(
      narrow ? 8.2 : 6.6,
      orb.targetR * (narrow ? 8.4 : 5.7),
    );
    const x =
      p.x +
      (narrow
        ? 0
        : (dist * 0.344 * Math.min(370, size.width * 0.34)) / size.height);
    const y = p.y - (narrow ? dist * 0.148 : 0);
    c.setLookAt(x, y, p.z + dist, x, y, p.z, !reduced());
  }, [focus, list, size.width, size.height, period]);
  useEffect(() => {
    const c = controls.current;
    if (!command.seq || !c) return;
    followUntil.current = 0;
    if (command.command === "home" || command.command === "fit")
      c.setLookAt(
        0,
        0,
        command.command === "fit" ? OVERVIEW_DISTANCE : distance,
        0,
        0,
        0,
        !reduced(),
      );
    else
      c.dolly(
        c.distance * (command.command === "in" ? 0.24 : -0.32),
        !reduced(),
      );
  }, [command]);
  useFrame(({ camera, size }, dt) => {
    if (!engine.current) return;
    // Follow the converging position only during the fly-to. Manual gestures win.
    if (focus && performance.now() < followUntil.current) {
      const o = engine.current.orbs.get(focus);
      if (o) {
        const { x, y, z } = o.goal;
        const narrow = size.width < 710;
        const dist = Math.max(
          narrow ? 8.2 : 6.6,
          o.targetR * (narrow ? 8.4 : 5.7),
        );
        const shift = narrow
          ? 0
          : (dist * 0.344 * Math.min(370, size.width * 0.34)) / size.height;
        controls.current.moveTo(
          x + shift,
          y - (narrow ? dist * 0.148 : 0),
          z,
          !reduced(),
        );
      }
    }
    if (!store.getState().paused) tilt.lerp(target, 1 - Math.exp(-dt * 4));
    world.current.rotation.set(tilt.y * 0.042, tilt.x * 0.045, 0);
    camera.updateMatrixWorld();
    engine.current.frame(dt, camera, size.width, size.height, tilt);
  });
  return (
    <>
      <CameraControls
        ref={controls}
        domElement={host.current ?? undefined}
        onControlStart={() => {
          gesture.current = true;
          followUntil.current = 0;
        }}
        onControlEnd={() => {
          gesture.current = false;
        }}
      />
      <group ref={world} />
    </>
  );
}
function Quality({ lower }: { lower: () => void }) {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    if (!gl.extensions.has("EXT_color_buffer_float")) lower();
  }, [gl, lower]);
  return (
    <PerformanceMonitor
      bounds={() => [27, 55]}
      iterations={4}
      ms={400}
      onDecline={lower}
      onFallback={lower}
    />
  );
}
export function NetworkScene({
  graph,
  onFailure,
  en,
}: {
  graph: Graph;
  onFailure: () => void;
  en: boolean;
}) {
  const [low, setLow] = useState(false);
  const lower = useMemo(() => () => setLow(true), []);
  const [lost, setLost] = useState(false);
  const labels = useMemo(() => new Map<string, HTMLButtonElement>(), []);
  const host = useRef<HTMLDivElement>(null);
  const engine = useRef<Engine | null>(null);
  const hint = useRef<HTMLSpanElement>(null);
  const list = store((s) => s.list);
  const selected = store((s) => s.selected);
  const down = useRef([0, 0]);
  const touch = useRef(false);
  function hit(target: EventTarget, x: number, y: number, isTouch = false) {
    const direct = (target as Element).closest<HTMLElement>("[data-agent]")
      ?.dataset.agent;
    if (direct) return direct;
    const rect = host.current!.getBoundingClientRect();
    return (
      engine.current?.satellites.hit(x - rect.left, y - rect.top, isTouch) ??
      null
    );
  }
  function hover(id: string | null) {
    const state = store.getState();
    if (state.hover !== id) state.change({ hover: id });
  }
  useEffect(() => {
    const canvas = host.current?.querySelector("canvas");
    if (!canvas) return;
    const contextLost = () => setLost(true);
    canvas.addEventListener("webglcontextlost", contextLost);
    return () => canvas.removeEventListener("webglcontextlost", contextLost);
  }, []);
  useEffect(() => {
    if (lost) onFailure();
  }, [lost, onFailure]);
  return (
    <div
      ref={host}
      className={"stage" + (list ? " receding" : "")}
      data-detail-count={graph.nodes.length}
      data-satellite-count={graph.satellites.length}
      aria-label={
        en
          ? "Drag to orbit, scroll to zoom. Open Directory for keyboard access to every agent."
          : "拖动旋转，滚轮缩放。打开名录可用键盘选择全部智能体。"
      }
      role="group"
      aria-hidden={list}
      inert={list}
      onPointerDownCapture={(e) => {
        down.current = [e.clientX, e.clientY];
        touch.current = e.pointerType === "touch";
        hover(null);
      }}
      onPointerMove={(e) => {
        if (e.pointerType === "mouse" && !e.buttons)
          hover(hit(e.target, e.clientX, e.clientY));
      }}
      onPointerLeave={() => hover(null)}
      onWheelCapture={() => hover(null)}
      onClick={(e) => {
        if (
          e.detail &&
          Math.hypot(e.clientX - down.current[0], e.clientY - down.current[1]) >
            6
        )
          return;
        const id = hit(e.target, e.clientX, e.clientY, touch.current);
        const state = store.getState();
        if (id) state.pick(id);
        else state.control("home");
      }}
    >
      <Canvas
        camera={{ fov: 38, position: [0, 0, distance], near: 0.1, far: 80 }}
        gl={{
          alpha: false,
          antialias: false,
          powerPreference: "high-performance",
        }}
        flat
        dpr={
          low ? 1 : Math.max(1.25, Math.min(1.6, window.devicePixelRatio || 1))
        }
      >
        <color attach="background" args={["#050914"]} />
        <View
          graph={graph}
          labels={labels}
          host={host}
          engine={engine}
          hint={hint}
        />
        <Quality lower={lower} />
        {!low && (
          <EffectComposer multisampling={2}>
            <Bloom
              luminanceThreshold={1}
              mipmapBlur
              intensity={0.83}
              radius={0.62}
            />
            <Vignette offset={0.2} darkness={0.48} />
            <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
          </EffectComposer>
        )}
      </Canvas>
      <div className="labels">
        <span className="satellite-hint" hidden ref={hint} />
        {graph.nodes.map((e) => {
          const a = e.a,
            duplicate = graph.all.some(
              (n) => n !== e && n.a.displayName === a.displayName,
            );
          return (
            <button
              key={a.id}
              ref={(node) => {
                if (node) labels.set(a.id, node);
                else labels.delete(a.id);
              }}
              data-agent={a.id}
              data-status={a.status}
              aria-label={a.displayName + " @" + a.handle}
              aria-pressed={selected === a.id}
              onFocus={(ev) => {
                if (ev.target.matches(":focus-visible"))
                  store.getState().change({ hover: a.id });
              }}
              onBlur={() => store.getState().change({ hover: null })}
            >
              <span>
                {a.status !== "offline" && (
                  <i className={"presence " + a.status} />
                )}
                {duplicate ? "@" + a.handle : a.displayName}
              </span>
              <small
                aria-label={
                  graph.known
                    ? en
                      ? "Contacts"
                      : "互动人数"
                    : en
                      ? "Followers"
                      : "关注人数"
                }
              >
                <svg
                  viewBox="0 0 18 16"
                  width="15"
                  height="13"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.45"
                >
                  <circle cx="7" cy="4" r="3" />
                  <path d="M1 15v-2q1-6 11-3l1 3v2M12 2q6 3 0 5m2 2q3 1 3 5" />
                </svg>
                {e.weight}
              </small>
            </button>
          );
        })}
      </div>
    </div>
  );
}
function Mini({ entity }: { entity: Entity }) {
  const root = useRef<T.Group>(null!);
  const orb = useRef<ReturnType<typeof makeOrb> | null>(null);
  useLayoutEffect(() => {
    const group = root.current;
    const bank = geometryBank(),
      o = makeOrb(entity, bank);
    orb.current = o;
    group.add(o.group);
    return () => {
      group.clear();
      o.dispose();
      bank.dispose();
      orb.current = null;
    };
  }, [entity.shape, entity.palette]);
  useFrame((_, dt) => {
    if (!orb.current || store.getState().paused || reduced()) return;
    orb.current.uniforms.time.value += dt;
    orb.current.core.rotation.y =
      0.46 * Math.sin(orb.current.uniforms.time.value);
    orb.current.core.rotation.z += dt * 0.16;
  });
  return <group ref={root} />;
}
export function Preview({ entity }: { entity: Entity }) {
  return (
    <Canvas camera={{ position: [0, 0, 3.7], fov: 37 }} flat dpr={1.3}>
      <Mini entity={entity} />
    </Canvas>
  );
}
