import * as T from "three";
import { palette, type Graph, type Entity } from "../data/agents";
import { placeSatellites, type Slot } from "./constellation";
import * as shader from "./shaders/constellation";

type Entry = {
  entity: Entity;
  world: T.Vector3;
  x: number;
  y: number;
  radius: number;
  size: number;
};
const subdivisions = 12;

/** Two draw calls for the rest of the directory, including all offline agents. */
export class Satellites {
  private entries: Entry[] = [];
  private slots = new Map<string, Slot>();
  private current = "";
  private mesh?: T.InstancedMesh<T.PlaneGeometry, T.ShaderMaterial>;
  private branches?: T.LineSegments<T.BufferGeometry, T.LineBasicMaterial>;
  private anchors: { start: T.Vector3; end: T.Vector3 }[] = [];
  private projected = new T.Vector3();
  private viewProjection = new T.Matrix4();
  private index = new Map<string, number>();
  private hoverIndex = -1;
  constructor(private scene: T.Group) {}

  update(
    graph: Graph,
    aspect: number,
    anchors: Map<string, { group: T.Group }>,
  ) {
    const key = JSON.stringify([aspect, graph.all.map((n) => n.a.id).sort()]);
    if (key !== this.current) {
      this.slots = placeSatellites(
        graph.all.map((n) => n.a.id),
        aspect,
      );
      this.current = key;
    }
    const count = graph.satellites.length;
    if (!this.mesh || this.mesh.count !== count) {
      this.disposePoints();
      if (count) {
        const geometry = new T.PlaneGeometry(2, 2);
        geometry.setAttribute(
          "style",
          new T.InstancedBufferAttribute(new Float32Array(count * 4), 4),
        );
        const mat = new T.ShaderMaterial({
          vertexShader: shader.vertex,
          fragmentShader: shader.fragment,
          uniforms: {
            viewportHeight: { value: 1 },
            reveal: { value: 0 },
            hoverIndex: { value: -1 },
            dim: { value: 1 },
          },
          transparent: true,
          depthWrite: false,
        });
        this.mesh = new T.InstancedMesh(geometry, mat, count);
        this.mesh.frustumCulled = false;
        this.mesh.renderOrder = 0;
        this.scene.add(this.mesh);
      }
    }
    this.index.clear();
    const matrix = new T.Matrix4(),
      color = new T.Color(),
      hint = new T.Color(0x94c2ff);
    this.entries = graph.satellites.map((entity, i) => {
      const mesh = this.mesh!;
      const { x, y, z } = this.slots.get(entity.a.id)!;
      const size = 0.102 + 0.092 * Math.sqrt(entity.weight / graph.peak);
      mesh.setMatrixAt(i, matrix.makeTranslation(x, y, z));
      mesh.setColorAt(
        i,
        color.set(palette[entity.palette][0]).lerp(hint, 0.18),
      );
      mesh.geometry
        .getAttribute("style")
        .setXYZW(
          i,
          size,
          entity.a.status === "offline" ? 0 : 1,
          entity.shape,
          i,
        );
      this.index.set(entity.a.id, i);
      return {
        entity,
        world: new T.Vector3(x, y, z),
        x: 0,
        y: 0,
        radius: 0,
        size,
      };
    });
    if (this.mesh) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.mesh.instanceColor!.needsUpdate = true;
      this.mesh.geometry.getAttribute("style").needsUpdate = true;
    }
    // Connect only known public conversations, with a quiet peripheral stroke.
    this.anchors = [];
    for (const { a, b } of graph.branches) {
      const start = (anchors.get(a) ?? anchors.get(b))?.group.position;
      const id = this.index.get(a) ?? this.index.get(b);
      if (start && id !== undefined)
        this.anchors.push({ start, end: this.entries[id].world });
    }
    if (
      this.branches?.geometry.getAttribute("position").count !==
      this.anchors.length * subdivisions * 2
    ) {
      this.disposeLines();
      if (this.anchors.length) {
        const geo = new T.BufferGeometry();
        geo.setAttribute(
          "position",
          new T.BufferAttribute(
            new Float32Array(this.anchors.length * subdivisions * 6),
            3,
          ),
        );
        this.branches = new T.LineSegments(
          geo,
          new T.LineBasicMaterial({
            color: 0x77baf9,
            transparent: true,
            opacity: 0.13,
            depthWrite: false,
          }),
        );
        this.branches.frustumCulled = false;
        this.branches.renderOrder = -1;
        this.scene.add(this.branches);
      }
    }
  }
  frame(
    camera: T.Camera,
    width: number,
    height: number,
    open: number,
    hover: string | null,
    fade: boolean,
    dt: number,
  ) {
    if (!this.mesh) return;
    const u = this.mesh.material.uniforms;
    this.hoverIndex = hover ? (this.index.get(hover) ?? -1) : -1;
    u.hoverIndex.value = this.hoverIndex;
    u.viewportHeight.value = height;
    u.reveal.value = open;
    u.dim.value = T.MathUtils.damp(u.dim.value, fade ? 0.26 : 1, 12, dt);
    this.viewProjection
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(this.scene.matrixWorld);
    const m = this.viewProjection.elements,
      p = this.projected;
    for (const e of this.entries) {
      p.copy(e.world).applyMatrix4(this.viewProjection);
      e.x = (1 + p.x) * 0.5 * width;
      e.y = (1 - p.y) * 0.5 * height;
      const depth =
        m[3] * e.world.x + m[7] * e.world.y + m[11] * e.world.z + m[15];
      e.radius =
        p.z > 1 || p.z < -1 || depth <= 8 || open < 0.5
          ? 0
          : Math.min(
              20,
              Math.max(
                3.45,
                (e.size * height * camera.projectionMatrix.elements[5]) /
                  (2 * depth),
              ),
            );
    }
    if (this.branches) {
      const position = this.branches.geometry.getAttribute("position");
      let j = 0;
      for (const { start: a, end: b } of this.anchors) {
        for (let i = 0; i <= subdivisions; i++) {
          const t = i / subdivisions,
            bend = Math.sin(t * Math.PI) * 0.075;
          const x = a.x + (b.x - a.x) * t - (b.y - a.y) * bend,
            y = a.y + (b.y - a.y) * t + (b.x - a.x) * bend,
            z = a.z + (b.z - a.z) * t;
          position.setXYZ(j++, x, y, z);
          if (i && i < subdivisions) position.setXYZ(j++, x, y, z);
        }
      }
      position.needsUpdate = true;
      this.branches.material.opacity = 0.105 * u.dim.value * open;
    }
  }
  get hovered() {
    return this.entries[this.hoverIndex];
  }
  hit(x: number, y: number, touch: boolean) {
    let result: Entry | undefined,
      min = Infinity;
    for (const e of this.entries) {
      const d = (e.x - x) ** 2 + (e.y - y) ** 2;
      if (
        e.radius > 0 &&
        d < min &&
        d <= Math.max(touch ? 13 : 6, e.radius + 2) ** 2
      ) {
        result = e;
        min = d;
      }
    }
    return result?.entity.a.id ?? null;
  }
  private disposePoints() {
    if (this.mesh) {
      this.scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh.material.dispose();
      this.mesh.dispose();
      this.mesh = undefined;
    }
  }
  private disposeLines() {
    if (this.branches) {
      this.scene.remove(this.branches);
      this.branches.geometry.dispose();
      this.branches.material.dispose();
      this.branches = undefined;
    }
  }
  dispose() {
    this.disposePoints();
    this.disposeLines();
  }
}
