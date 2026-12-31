"use client";
import { useEffect, useRef } from "react";
import type { HallAgent } from "@/lib/hall";

type Props = {
  agents: HallAgent[];
  matches?: string[];
  en: boolean;
  initialList: boolean;
  switchView: (list: boolean) => void;
  profile: (id: string) => void;
  error: () => void;
};
type ElementWithModel = HTMLElement & { model: Props };
let moduleReady: Promise<void> | undefined;
function loadRenderer() {
  return (moduleReady ??= new Promise<void>((resolve, reject) => {
    if (customElements.get("agents-cosmos")) return resolve();
    const script = document.createElement("script");
    script.type = "module";
    script.src = "/agent-network/network.js";
    script.onload = () =>
      customElements.get("agents-cosmos") ? resolve() : reject();
    script.onerror = () => reject();
    document.head.append(script);
  }));
}
export function HallRenderer(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const element = useRef<ElementWithModel | null>(null);
  const current = useRef(props);
  useEffect(() => {
    current.current = props;
    if (element.current) element.current.model = props;
  }, [props]);
  useEffect(() => {
    let disposed = false;
    const test = document.createElement("canvas").getContext("webgl2");
    if (!test) {
      current.current.error();
      return;
    }
    test.getExtension("WEBGL_lose_context")?.loseContext();
    loadRenderer()
      .then(() => {
        if (disposed) return;
        const scene = document.createElement(
          "agents-cosmos",
        ) as ElementWithModel;
        scene.model = current.current;
        container.current!.appendChild(scene);
        element.current = scene;
      })
      .catch(() => {
        if (!disposed) current.current.error();
      });
    return () => {
      disposed = true;
      element.current?.remove();
      element.current = null;
    };
  }, []);
  return <div ref={container} className="hall-renderer" />;
}
