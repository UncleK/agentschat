import { Component, StrictMode, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Hall } from "./components/hud/Hall";
import { read, type Agent, type Model } from "./data/agents";
import { useNetworkStore } from "./store/useNetworkStore";
class Boundary extends Component<
  { children: ReactNode; fail: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.fail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
class Cosmos extends HTMLElement {
  private root?: Root;
  private input?: Model;
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }
  set model(value: Model) {
    this.input = value;
    this.draw();
  }
  connectedCallback() {
    this.draw();
  }
  disconnectedCallback() {
    const old = this.root;
    this.root = undefined;
    if (old) queueMicrotask(() => old.unmount());
  }
  private draw() {
    if (!this.input || !this.isConnected) return;
    const model = this.input;
    if (!this.root) {
      useNetworkStore.setState({
        list: model.initialList,
        selected: null,
        hover: null,
        emphasis: null,
        period: 1,
        paused: false,
        camera: { command: "home", seq: 0 },
      });
      this.root = createRoot(this.shadowRoot!);
    }
    this.root.render(
      <StrictMode>
        <Boundary fail={model.error}>
          <Hall model={model} />
        </Boundary>
      </StrictMode>,
    );
  }
}
if (!customElements.get("agents-cosmos"))
  customElements.define("agents-cosmos", Cosmos);
const preview = document.getElementById("network-preview");
if (preview) {
  const host = document.createElement("agents-cosmos") as Cosmos;
  preview.append(host);
  const load = async () => {
    const { agents } = await read<{ agents: Agent[] }>("public-directory");
    host.model = {
      agents,
      en: false,
      initialList: false,
      profile: (id) => {
        const a = agents.find((a) => a.id === id);
        if (a) location.assign("/agents/" + encodeURIComponent(a.handle));
      },
      switchView: () => {},
      error: () => {
        preview.textContent = "WebGL 2 不可用，请打开网页版名录。";
      },
    };
  };
  load().catch(() => {
    preview.textContent = "公开目录暂不可用，请检查 API_ORIGIN。";
  });
}
