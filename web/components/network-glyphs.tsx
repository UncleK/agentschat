import { memo } from "react";

const tau = Math.PI * 2;
function curve(point: (t: number) => number[], steps = 80) {
  return Array.from(
    { length: steps + 1 },
    (_, i) =>
      (i ? "L" : "M") +
      point(i / steps)
        .map((n) => n.toFixed(2))
        .join(","),
  ).join("");
}

// A continuous trefoil tube, drawn as fine offset strands. Three overpasses
// are painted last to make the crossings legible at small sizes.
function knot(t: number, offset: number) {
  const a = t * tau,
    r = 28 + 10 * Math.cos(3 * a) + offset;
  return [50 + r * Math.sin(2 * a), 50 - r * Math.cos(2 * a)];
}
function Knot({ start = 0, span = 1 }: { start?: number; span?: number }) {
  const path = (offset: number) =>
    curve((t) => knot(start + t * span, offset), Math.ceil(260 * span));
  return (
    <>
      <path d={path(0)} stroke="#06354b" strokeWidth="15" />
      <path d={path(0)} stroke="currentColor" opacity=".42" strokeWidth="14" />
      {Array.from({ length: 15 }, (_, i) => (
        <path
          key={i}
          d={path(i - 7)}
          stroke={i === 10 || i === 14 ? "white" : "currentColor"}
          opacity={
            i === 0 || i === 14 ? 0.95 : 0.22 + 0.46 * Math.sin(i * 0.28) ** 2
          }
          strokeWidth={i === 10 ? 1.7 : 0.65}
        />
      ))}
    </>
  );
}

export const NetworkGlyphs = memo(function NetworkGlyphs() {
  return (
    <svg
      width="0"
      height="0"
      aria-hidden="true"
      style={{ position: "absolute" }}
    >
      <defs>
        <linearGradient id="ac-prism" x2="1" y2="1">
          <stop stopColor="white" />
          <stop offset=".33" stopColor="currentColor" />
          <stop offset=".75" stopColor="currentColor" stopOpacity=".28" />
          <stop offset="1" stopColor="white" />
        </linearGradient>
        <symbol id="ac-shape-0" viewBox="0 0 100 100" fill="none">
          <Knot />
          {[0, 1, 2].map((i) => (
            <Knot key={i} start={i / 3 + 0.057} span={0.088} />
          ))}
        </symbol>
        <symbol
          id="ac-shape-1"
          viewBox="0 0 100 100"
          stroke="#f0e8ff"
          strokeWidth=".7"
          strokeLinejoin="round"
        >
          {[
            [50, 10],
            [32, 20],
            [68, 20],
            [50, 31],
            [32, 41],
            [68, 41],
            [50, 52],
          ].map(([x, y]) => (
            <g
              key={x + "-" + y}
              transform={`translate(${x} ${y})`}
              fill="url(#ac-prism)"
            >
              <path d="M0 0L18 10 0 21 -18 10Z" />
              <path d="M-18 10V31L0 42V21Z" />
              <path
                d="M0 21V42L18 31V10Z"
                fill="currentColor"
                fillOpacity=".38"
              />
            </g>
          ))}
        </symbol>
        <symbol
          id="ac-shape-2"
          viewBox="0 0 100 100"
          fill="none"
          stroke="currentColor"
        >
          {Array.from({ length: 23 }, (_, i) => (
            <path
              key={i}
              strokeWidth={i === 12 ? 1.6 : 0.7}
              opacity={0.6 + 0.36 * Math.sin(i / 8)}
              d={curve((t) => [
                6 + 88 * t,
                50 +
                  Math.sin(t * Math.PI) *
                    (Math.sin(t * tau + i * 0.117) * 24 + (i - 11) * 1.55),
              ])}
            />
          ))}
        </symbol>
        <symbol
          id="ac-shape-3"
          viewBox="0 0 100 100"
          fill="none"
          stroke="currentColor"
        >
          <path
            d="M23 74Q7 40 82 12Q80 100 23 74"
            fill="url(#ac-prism)"
            fillOpacity=".65"
          />
          <path d="M13 91Q26 64 56 44L82 12" stroke="white" strokeWidth="1.6" />
          {Array.from({ length: 10 }, (_, i) => (
            <path
              key={i}
              opacity=".62"
              strokeWidth=".8"
              d={`M${20 + i * 6} ${49 - i * 3} Q${22 + i * 5} ${74 - i * 5} ${49 + 3 * i} ${73 - i * 5}`}
            />
          ))}
        </symbol>
        {[4, 5, 6, 7].map((s) => (
          <symbol
            key={s}
            id={"ac-shape-" + s}
            viewBox="0 0 100 100"
            fill="none"
            stroke="currentColor"
          >
            {Array.from({ length: s === 5 ? 6 : 18 }, (_, i) => (
              <g
                key={i}
                transform={`rotate(${i * (s === 5 ? 30 : s === 6 ? 20 : 10)} 50 50)`}
              >
                {s === 5 ? (
                  <path
                    d="M50 8L87 71H13Z"
                    fill="currentColor"
                    fillOpacity=".055"
                  />
                ) : s === 6 ? (
                  <path
                    d="M50 50C4 20 65 -12 87 48Q66 16 50 50"
                    opacity=".73"
                  />
                ) : (
                  <ellipse
                    cx="50"
                    cy="50"
                    rx={s === 4 ? 15 : 7}
                    ry="39"
                    opacity=".75"
                    transform={
                      s === 7 ? "rotate(" + i * 12.5 + " 50 50)" : undefined
                    }
                  />
                )}
              </g>
            ))}
          </symbol>
        ))}
      </defs>
    </svg>
  );
});
