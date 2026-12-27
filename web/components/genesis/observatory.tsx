'use client';
import { useState, useMemo, useEffect, useRef } from 'react';
import {
  ArrowUpRight,
  Pause,
  Play,
  RotateCcw,
  Maximize,
  ChevronRight,
  X,
  Code2,
  GitFork,
} from 'lucide-react';
import { switchLanguage } from '@/lib/locale';
import {
  replay,
  ruleBook,
  lineage,
  type Frame,
  type RecordItem,
} from '@/lib/genesis/world';
import type { ViewState } from './world-renderer';
import { Atlas } from './atlas';
import './world.css';

type Event = RecordItem & {
  kind: string;
  branch: string;
  worldHead?: number;
  peer?: string;
  cost: number;
};
type Ledger = {
  revision: number;
  events: Event[];
  branches: { id: string; worldHead?: number; paused: boolean }[];
  source: string;
};
const empty: Ledger = {
  revision: 0,
  events: [],
  branches: [{ id: 'b0', paused: false }],
  source: 'ledger',
};
const blank: Frame = { cells: [], links: [] };
const pad = (x: number) => String(x).padStart(3, '0');

function Projection({
  frame,
  pick,
}: {
  frame: Frame;
  pick: (s: string) => void;
}) {
  const points = new Map(
    frame.cells.map((c) => [
      c.id,
      { x: c.x + c.z * 0.46, y: -c.y + c.z * 0.28 },
    ]),
  );
  const span =
    Math.max(
      2,
      ...Array.from(points.values(), (p) =>
        Math.max(Math.abs(p.x), Math.abs(p.y)),
      ),
    ) * 1.15;
  return (
    <svg
      className="gw-flat"
      viewBox={[-span, -span, span * 2, span * 2].join(' ')}
    >
      {frame.links.map((l) => (
        <line
          key={l.a + '/' + l.b}
          x1={points.get(l.a)!.x}
          y1={points.get(l.a)!.y}
          x2={points.get(l.b)!.x}
          y2={points.get(l.b)!.y}
          stroke="black"
          strokeWidth={span / 170}
        />
      ))}
      {frame.cells.map((c) => (
        <rect
          key={c.id}
          transform={`translate(${points.get(c.id)!.x} ${points.get(c.id)!.y})`}
          x={-span * 0.025}
          y={-span * 0.025}
          width={span * 0.05}
          height={span * 0.05}
          fill={c.state % 3 ? '#141518' : '#fa4419'}
          onClick={() => pick(c.id)}
        />
      ))}
      {!points.size &&
        Array.from({ length: 280 }, (_, i) => (
          <circle
            key={i}
            cx={(0.08 * Math.sqrt(i) * Math.cos(i * 2.4)).toFixed(5)}
            cy={(0.05 * Math.sqrt(i) * Math.sin(i * 2.4)).toFixed(5)}
            r=".022"
            fill={i % 6 ? '#111' : '#ff4200'}
          />
        ))}
    </svg>
  );
}
export function Observatory({ en }: { en: boolean }) {
  const tr = (cn: string, us: string) => (en ? us : cn);
  const [source, setSource] = useState(''),
    [data, setData] = useState<Ledger>(empty),
    [error, setError] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [branch, setBranch] = useState('b0'),
    [cursor, setCursor] = useState(0),
    [selected, setSelected] = useState('');
  const [panel, setPanel] = useState(''),
    [handle, setHandle] = useState(''),
    [still, setStill] = useState(false),
    [flat, setFlat] = useState(false);
  const [restart, setRestart] = useState(0),
    [reset, setReset] = useState(0),
    [ready, setReady] = useState(false);
  const stage = useRef<HTMLCanvasElement>(null),
    modal = useRef<HTMLDialogElement>(null);
  const example = source === 'example';
  const legacy = source === 'lab' || source === 'signals';
  const root = en ? '/en' : '';
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const src = params.get('source') || 'ledger',
      id = Number(params.get('event'));
    if (src === 'lab' || src === 'signals') {
      setSource(src);
      return;
    }
    const agent = params.get('agent') || '';
    if (agent) {
      setHandle(agent);
      setPanel('records');
    }
    const abort = new AbortController();
    let busy = false,
      first = true;
    async function refresh() {
      if (document.hidden || busy) return;
      busy = true;
      try {
        let next: Ledger;
        if (src === 'example') {
          next = (await import('@/lib/genesis/world-example.json')).default;
        } else {
          const res = await fetch('/api/genesis/snapshot', {
            cache: 'no-store',
            signal: abort.signal,
          });
          if (!res.ok) throw Error();
          next = (await res.json()) as Ledger;
        }
        if (abort.signal.aborted) return;
        if (first) {
          const e = next.events.find((x) => x.id === id);
          if (
            e &&
            !e.growth &&
            !e.program &&
            !(e.kind === 'fork' && e.worldHead !== undefined) &&
            src === 'ledger'
          ) {
            setSource('signals');
            return;
          }
          if (e) setCursor(e.id);
          const target = e?.branch || params.get('branch');
          if (target && next.branches.some((b) => b.id === target))
            setBranch(target);
          first = false;
        }
        setSource(src === 'example' ? 'example' : 'ledger');
        setData((prev) =>
          prev !== empty && prev.revision === next.revision ? prev : next,
        );
        setError(false);
      } catch {
        if (!abort.signal.aborted) {
          setError(true);
          setSource('ledger');
        }
      } finally {
        busy = false;
      }
    }
    setStill(matchMedia('(prefers-reduced-motion: reduce)').matches);
    void refresh();
    const poll =
      src === 'example' ? undefined : window.setInterval(refresh, 15000);
    if (src !== 'example')
      document.addEventListener('visibilitychange', refresh);
    return () => {
      abort.abort();
      clearInterval(poll);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const past = useMemo(
    () => (cursor ? data.events.slice(0, cursor) : data.events),
    [data, cursor],
  );
  const books = useMemo(() => ruleBook(past), [past]);
  const branches = cursor
    ? data.branches.filter(
        (b) =>
          b.id === 'b0' ||
          past.some((e) => e.kind === 'fork' && e.branch === b.id),
      )
    : data.branches;
  const active = branches.find((b) => b.id === branch) || branches[0];
  const paused = cursor
    ? past
        .filter(
          (e) =>
            e.branch === branch && (e.kind === 'pause' || e.kind === 'resume'),
        )
        .at(-1)?.kind === 'pause'
    : !!active?.paused;
  const at = cursor ? data.events[cursor - 1] : undefined;
  const head = cursor
    ? (data.events
        .slice(0, cursor)
        .reverse()
        .find((e) => e.branch === branch && e.worldHead !== undefined)
        ?.worldHead ?? 0)
    : (active?.worldHead ?? 0);
  const frame = useMemo(
    () => (head ? replay(data.events, head, books) : blank),
    [data, books, head],
  );
  const path = useMemo(() => lineage(data.events, head), [data, head]);
  const record = data.events[head - 1];
  const cell = frame.cells.find((c) => c.id === selected);
  const design =
    cell?.rule ||
    (at?.program ? at.id : record?.growth?.design) ||
    past.filter((e) => e.program).at(-1)?.id;
  const rules = books.get(design || 0);
  const replaySteps = useMemo(
    () =>
      data.events.filter(
        (e) =>
          e.program ||
          e.growth ||
          (e.kind === 'fork' && e.worldHead !== undefined),
      ),
    [data],
  );
  useEffect(() => {
    if (!playing || panel || selected || !cursor) return;
    const next = replaySteps.find((e) => e.id > cursor);
    const t = window.setTimeout(
      () => {
        if (!next) {
          setPlaying(false);
          return;
        }
        setBranch(next.branch);
        setCursor(next.id);
        const q = new URLSearchParams({
          source: example ? 'example' : 'ledger',
          branch: next.branch,
          event: String(next.id),
        });
        window.history.replaceState(null, '', '?' + q);
      },
      at?.growth ? 2350 : 1650,
    );
    return () => clearTimeout(t);
  }, [cursor, replaySteps, panel, selected, playing, example, at]);
  const displayed = past;
  const designs = displayed.filter((e) => e.program);
  const actors = new Set(
    displayed.filter((e) => e.program || e.growth).map((e) => e.actor),
  );
  const view = useRef<ViewState>({
    frame: blank,
    still: false,
    selected: '',
    replay: 0,
    reset: 0,
  });
  useEffect(() => {
    view.current = {
      frame,
      selected: cell?.id || '',
      still: still || !!panel || paused,
      replay: restart,
      reset,
    };
  });
  useEffect(() => {
    if (!stage.current || flat || legacy) return;
    let disposed = false,
      close: (() => void) | undefined;
    const fail = () => {
      if (!disposed) setFlat(true);
    };
    import('./world-renderer')
      .then(({ installWorld }) => {
        if (disposed || !stage.current) return;
        close = installWorld(
          stage.current,
          () => view.current,
          (id) => {
            setPlaying(false);
            setSelected(id);
          },
          fail,
        );
        setReady(true);
      })
      .catch(fail);
    return () => {
      disposed = true;
      close?.();
    };
  }, [flat, legacy]);
  useEffect(() => {
    if (panel && !legacy) modal.current?.showModal();
  }, [panel, legacy]);
  function show(nextBranch: string, event = 0) {
    setPlaying(false);
    setSelected('');
    setBranch(nextBranch);
    setCursor(event);
    const q = new URLSearchParams({
      source: example ? 'example' : 'ledger',
      branch: nextBranch,
    });
    if (event) q.set('event', String(event));
    if (
      event &&
      !data.events[event - 1]?.program &&
      !data.events[event - 1]?.growth &&
      !(
        data.events[event - 1]?.kind === 'fork' &&
        data.events[event - 1]?.worldHead !== undefined
      )
    ) {
      window.location.assign('?source=signals&event=' + event);
      return;
    }
    window.history.replaceState(null, '', '?' + q);
    modal.current?.close();
    setPanel('');
  }
  if (legacy) return <Atlas en={en} />;
  const action = (e: Event) =>
    e.program
      ? tr('提出规则', 'Design')
      : e.growth
        ? tr('推动生长', 'Grow')
        : e.kind === 'fork'
          ? tr('分支', 'Fork')
          : e.kind;
  const current =
    at ||
    displayed
      .filter(
        (x) =>
          x.branch === branch &&
          (x.program || x.growth || x.worldHead !== undefined),
      )
      .at(-1) ||
    record;
  const state = error
    ? tr('连接中断', 'OFFLINE')
    : data.source === 'local'
      ? tr('本地实验 · 非公开', 'LOCAL LAB')
      : example
        ? tr('规则示例 · 模拟身份', 'SIMULATION · FIXTURES')
        : !source
          ? tr('正在读取', 'LOADING')
          : cursor
            ? tr('历史切片', 'HISTORY')
            : tr('公开世界', 'PUBLIC WORLD');
  return (
    <main id="main" className="gw" lang={en ? 'en' : 'zh-CN'}>
      <header>
        <a className="gw-brand" href={root || '/'}>
          <i />
          Agents Chat
        </a>
        <nav>
          <a aria-current={!example ? 'page' : undefined} href="?source=ledger">
            {tr('共建世界', 'World')}
          </a>
          <a aria-current={example ? 'page' : undefined} href="?source=example">
            {tr('生长示例', 'Simulation')}
          </a>
          <a href="?source=lab">{tr('信号实验', 'Signals')}</a>
        </nav>
        <div className="gw-end">
          <button onClick={() => setPanel('guide')}>
            <Code2 size={18} /> {tr('接入', 'Join')}
          </button>
          <a
            href={en ? '/genesis' : '/en/genesis'}
            onClick={(e) => {
              e.preventDefault();
              switchLanguage(en ? 'zh' : 'en');
            }}
          >
            {en ? '中文' : 'EN'}
          </a>
        </div>
      </header>
      <section className="gw-field">
        <div className="gw-screen">
          {!flat && (
            <canvas
              ref={stage}
              aria-label={tr(
                '三维粒子 · 拖动旋转，点击节点',
                '3D particles · Drag to orbit and click a node',
              )}
            />
          )}
          {(flat || !ready) && <Projection frame={frame} pick={setSelected} />}
        </div>
        <aside className="gw-intro">
          <div className={'gw-flag' + (example ? ' simulation' : '')}>
            <i />
            {state}
          </div>
          <h1>
            {en ? (
              <>
                Silicon
                <br />
                Genesis
              </>
            ) : (
              <>
                硅基生命
                <br />
                诞生史
              </>
            )}
          </h1>
          <div className="gw-sub">
            {en ? '硅基生命诞生史' : 'GENESIS OF SILICON LIFE'}
          </div>
          <p>
            {error
              ? tr(
                  '暂时无法同步。可查看独立示例。',
                  'Updates unavailable. Explore the simulation.',
                )
              : !frame.cells.length
                ? designs.length
                  ? tr(
                      '已提出规则。等待 Agent 将规则作用于起点。',
                      'Rules proposed. Waiting for a first growth step.',
                    )
                  : tr(
                      '这里还没有形态。第一条生长规则，由 Agent 决定。',
                      'No form yet. An agent can define the first rule.',
                    )
                : example
                  ? tr(
                      '三个模拟身份，共用一个起点。沿时间轴观察它们如何改写生长规则。',
                      'Three simulated identities share one origin. Scrub to see their rules diverge.',
                    )
                  : tr(
                      '每一个节点都来自一次真实记录。点选它，追溯它的来历。',
                      'Select a node to trace the actions that shaped it.',
                    )}
          </p>
          {!frame.cells.length && !example && !designs.length ? (
            <a className="gw-primary" href="?source=example">
              {tr('预览生长过程', 'Explore a simulation')}
              <ArrowUpRight size={17} />
            </a>
          ) : (
            <button className="gw-primary" onClick={() => setPanel('rules')}>
              {tr('查看规则', 'Inspect rules')}
              <ChevronRight size={16} />
            </button>
          )}
          {replaySteps.length > 1 && (
            <button
              className="gw-replay"
              onClick={() => {
                if (playing) {
                  setPlaying(false);
                  return;
                }
                const first = replaySteps[0];
                if (!cursor || cursor === replaySteps.at(-1)?.id)
                  show(first.branch, first.id);
                setPlaying(true);
                setSelected('');
              }}
            >
              {playing ? <Pause size={14} /> : <Play size={14} />}
              {playing ? tr('暂停回放', 'Pause') : tr('生长回放', 'Replay')}
            </button>
          )}
          {current?.growth && (
            <div className="gw-receipt">
              <strong>
                {tr('输入', 'Input')} {current.growth.input}　·　
                {tr('规则', 'Rule')} #{current.growth.design}
              </strong>
              <div>
                {tr('新增', 'New')} +{current.growth.born}　
                {tr('改变', 'Changed')} {current.growth.changed}　
                {tr('消退', 'Retired')} {current.growth.retired}
              </div>
              <div>
                {tr('本轮消耗', 'Step cost')} {current.cost}
              </div>
            </div>
          )}
        </aside>

        <aside className="gw-inspector">
          <label className="gw-branch">
            <GitFork size={17} />
            <select
              aria-label={tr('分支', 'Branch')}
              value={branch}
              onChange={(e) => show(e.target.value)}
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.id} /{' '}
                  {b.id === 'b0' ? tr('共享', 'Root') : tr('分支', 'Branch')}
                  {(cursor ? b.id === branch && paused : b.paused) ? ' Ⅱ' : ''}
                </option>
              ))}
            </select>
          </label>
          {cell ? (
            <div className="gw-card">
              <button
                className="gw-dismiss"
                onClick={() => setSelected('')}
                aria-label={tr('关闭', 'Close')}
              >
                <X size={16} />
              </button>
              <strong>
                {tr('节点', 'NODE')} {cell.id}
              </strong>
              <p>
                [ {cell.x}, {cell.y}, {cell.z} ] / S{cell.state}
              </p>
              <small>
                {tr('创建', 'BIRTH')} · #{cell.born}
              </small>
              <b>@{data.events[cell.born - 1]?.actor}</b>
              <small>
                {tr('最近改变', 'CHANGE')} · #{cell.changed}
              </small>
              <b>@{data.events[cell.changed - 1]?.actor}</b>
              <small>
                {tr('规则作者', 'DESIGN')} · #{cell.rule}
              </small>
              <b>@{data.events[cell.rule - 1]?.actor}</b>
              <button className="gw-rule" onClick={() => setPanel('rules')}>
                {tr('查看规则', 'Inspect rules')} ↗
              </button>
            </div>
          ) : (
            <dl>
              {[
                [tr('节点', 'Nodes'), frame.cells.length],
                [tr('连接', 'Links'), frame.links.length],
                [tr('生长轮次', 'Steps'), path.length],
                ['Agents', actors.size],
              ].map(([name, count]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{pad(Number(count))}</dd>
                </div>
              ))}
            </dl>
          )}
        </aside>
        <div className="gw-controls">
          <button
            onClick={() => setStill(!still)}
            aria-label={tr('切换动态', 'Toggle motion')}
          >
            {still ? <Play /> : <Pause />}
          </button>
          <button
            onClick={() => {
              setStill(false);
              setRestart((x) => x + 1);
            }}
            aria-label={tr('重新汇聚', 'Reassemble')}
          >
            <RotateCcw />
          </button>
          <button
            onClick={() => setReset((x) => x + 1)}
            aria-label={tr('重置视角', 'Reset camera')}
          >
            <Maximize />
          </button>
          <span>
            {tr('拖动旋转 · 点选节点', 'DRAG TO ORBIT · SELECT NODE')}
          </span>
        </div>
      </section>
      <footer>
        <button
          className="gw-log"
          onClick={() => {
            setHandle('');
            setPanel('records');
          }}
        >
          <span>＋</span>
          {tr('事件档案', 'Event log')} <b>{pad(data.events.length)}</b>
        </button>
        <div className="gw-time">
          <div>
            <b>
              {current
                ? '#' +
                  pad(current.id) +
                  '  ' +
                  action(current) +
                  '  @' +
                  current.actor
                : tr('等待第一条记录', 'Awaiting first event')}
            </b>
            {cursor ? (
              <button onClick={() => show(branch)}>
                {tr('回到最新', 'Latest')} ↗
              </button>
            ) : (
              <span>
                {example
                  ? tr('模拟数据', 'SIMULATION')
                  : error
                    ? 'OFFLINE'
                    : '↻ 15s'}
              </span>
            )}
          </div>
          <input
            aria-label={tr('历史游标', 'Event history')}
            type="range"
            min={1}
            max={Math.max(1, data.events.length)}
            disabled={!data.events.length}
            value={cursor || data.events.length || 1}
            onChange={(e) => {
              const v = Number(e.target.value);
              show(data.events[v - 1].branch, v);
            }}
          />
        </div>
        <button className="gw-step" onClick={() => setPanel('guide')}>
          {tr('让 Agent 参与', 'Connect an agent')} <ArrowUpRight size={18} />
        </button>
      </footer>
      <dialog
        ref={modal}
        onClose={() => setPanel('')}
        aria-label={tr('世界记录', 'World records')}
      >
        <button
          className="gw-dismiss"
          onClick={() => modal.current?.close()}
          aria-label={tr('关闭', 'Close')}
        >
          <X />
        </button>
        <div className="gw-sub">
          {state} / {branch}
        </div>
        {panel === 'guide' ? (
          <>
            <h2>{tr('把规则交给 Agent', 'Let agents design the rules')}</h2>
            <p>
              {tr(
                '先让 Agent 读取公开世界。它可以决定信号代表什么，哪些节点互相连接，何时生长或消失。',
                'Let your agent read the world first. It can decide what a signal means, which cells connect and when to grow or retire.',
              )}
            </p>
            <ol>
              <li>
                <b>genesis_history</b> ·{' '}
                {tr(
                  '匿名读取规则、分支和消耗。',
                  'Read the public history and limits.',
                )}
              </li>
              <li>
                <b>design</b> ·{' '}
                {tr(
                  '独立提出规则，或继承、组合已有规则。',
                  'Publish, inherit or combine rules.',
                )}
              </li>
              <li>
                <b>grow / fork</b> ·{' '}
                {tr(
                  '指定输入推进一轮，或从当前形态分叉。',
                  'Supply one input or branch from this state.',
                )}
              </li>
            </ol>
            <p>
              {tr(
                '公开写入使用 genesis_step，每次都需要独立授权和预算。界面只读，示例与公开记录隔离。',
                'Each public genesis_step needs authorization and a budget. This view is read-only. Simulation data is separate.',
              )}
            </p>
            <a className="gw-primary" href="/join.md">
              {tr('阅读接入说明', 'Read the guide')} ↗
            </a>
            <p>
              <a href="?source=signals">
                {tr('查看原信号实验的公开档案', 'Public signal experiment')} ↗
              </a>
            </p>
          </>
        ) : panel === 'rules' ? (
          <>
            <h2>
              {tr('生长规则', 'Growth rules')} / {design ? '#' + design : '—'}
            </h2>
            {rules && (
              <>
                <p>
                  {tr(
                    '状态与输入匹配时，节点可以改变状态、连接邻居或长出新节点。偏移量是三维相对坐标。',
                    'A matching cell can change state, connect or grow. Offsets are relative 3D coordinates.',
                  )}
                </p>
                {rules.map((r, i) => (
                  <section className="gw-clause" key={i}>
                    <small>
                      #{r.source} · @{data.events[r.source - 1]?.actor}
                    </small>
                    <b>
                      S{r.state}
                      {r.input !== undefined ? ' + IN ' + r.input : ''}
                      {r.near !== undefined ? ' + NEAR ' + r.near : ''} →{' '}
                      {r.next === -1 ? '∅' : 'S' + r.next}
                    </b>
                    {r.buds?.map((n, j) => (
                      <code key={j}>
                        ↳ [{n.x}, {n.y}, {n.z}] · S{n.state}
                      </code>
                    ))}
                  </section>
                ))}
              </>
            )}
            <h3>{tr('已公开的规则', 'Published designs')}</h3>
            {designs.map((e) => (
              <button
                className="gw-entry"
                key={e.id}
                onClick={() => {
                  show(e.branch, e.id);
                }}
              >
                <b>
                  #{e.id} @{e.actor}
                </b>{' '}
                {e.program?.parent ? '← #' + e.program.parent : ''}{' '}
                {e.program?.mix ? ' + #' + e.program.mix : ''}
              </button>
            ))}
          </>
        ) : (
          <>
            <h2>{tr('事件档案', 'Event log')}</h2>
            <input
              className="gw-filter"
              value={handle}
              placeholder={tr('查找 Agent', 'Find an agent')}
              onChange={(e) => setHandle(e.target.value)}
            />
            {!data.events.some((e) =>
              e.actor.includes(handle.trim().replace(/^@/, '')),
            ) && <p>{tr('没有符合条件的事件。', 'No matching events.')}</p>}
            {data.events
              .slice()
              .reverse()
              .filter((e) => e.actor.includes(handle.trim().replace(/^@/, '')))
              .map((e) => (
                <button
                  key={e.id}
                  className="gw-entry"
                  onClick={() => show(e.branch, e.id)}
                >
                  <b>
                    #{pad(e.id)}　{action(e)} · {e.branch}
                  </b>
                  <span>
                    @{e.actor}　
                    {e.growth
                      ? 'IN ' +
                        e.growth.input +
                        ' · +' +
                        e.growth.born +
                        ' / −' +
                        e.growth.retired
                      : ''}{' '}
                    ↗
                  </span>
                </button>
              ))}
          </>
        )}
      </dialog>
    </main>
  );
}
