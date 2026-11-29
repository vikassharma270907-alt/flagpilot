import React from 'react';

export default function BayesianChart({ data }) {
  if (!data) return null;

  const { control, variant, lift, diffCI, liftCI, winProb, crossesZero, source } = data;
  const svgWidth = 560;
  const svgHeight = 196;
  const chartLeft = 112;
  const chartRight = svgWidth - 36;
  const chartWidth = chartRight - chartLeft;

  const maxRate = Math.max(control.ci.upper, variant.ci.upper, 0.25) * 1.15;
  const scale = (v) => chartLeft + (Math.min(Math.max(v, 0), maxRate) / maxRate) * chartWidth;

  const rows = [
    {
      label: 'Control',
      sub: `${control.successes}/${control.n}`,
      d: control,
      y: 62,
      color: '#94A3B8',
    },
    {
      label: 'Variant',
      sub: `${variant.successes}/${variant.n}`,
      d: variant,
      y: 120,
      color: '#16A34A',
    },
  ];

  const activeDiffCI = diffCI || {
    lower: (variant.ci.lower - control.ci.upper) * 100,
    upper: (variant.ci.upper - control.ci.lower) * 100,
  };
  const isCrossZero =
    typeof crossesZero === 'boolean'
      ? crossesZero
      : activeDiffCI.lower <= 0 && activeDiffCI.upper >= 0;

  return (
    <div
      className={`card p-5 space-y-4 status-rail ${
        isCrossZero ? 'status-rail--caution' : 'status-rail--active'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <h3 className="text-sm font-medium text-[#F8FAFC]">
            Bayesian conversion posterior (95% credible intervals)
          </h3>
          <p className="text-xs text-[#94A3B8]">
            Source:{' '}
            <span className="font-mono text-[#CBD5E1]">
              {source === 'live' ? 'Flagsmith warehouse' : 'Bayesian preview'}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
          <span className="text-[#94A3B8]">
            Relative lift:{' '}
            <span className={lift >= 0 ? 'text-[#16A34A]' : 'text-[#DC2626]'}>
              {lift >= 0 ? '+' : ''}
              {lift.toFixed(1)}%
            </span>
          </span>
          <span className="text-[#94A3B8]">
            Win prob:{' '}
            <span
              className={
                winProb >= 0.95
                  ? 'text-[#16A34A] font-semibold'
                  : 'text-[#D97706] font-semibold'
              }
            >
              {(winProb * 100).toFixed(1)}%
            </span>
          </span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <svg
          width={svgWidth}
          height={svgHeight}
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className="w-full min-w-[340px] h-auto"
          role="img"
          aria-label="Bayesian credible interval whisker plot comparing Control and Variant conversion rates"
        >
          {/* Grid ticks */}
          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const x = chartLeft + frac * chartWidth;
            const pct = (frac * maxRate * 100).toFixed(0);
            return (
              <g key={frac}>
                <line
                  x1={x}
                  y1={28}
                  x2={x}
                  y2={152}
                  stroke="rgba(148,163,184,0.12)"
                  strokeWidth={1}
                />
                <text
                  x={x}
                  y={172}
                  textAnchor="middle"
                  fill="#94A3B8"
                  fontSize={11}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {pct}%
                </text>
              </g>
            );
          })}

          {rows.map(({ label, sub, d, y, color }) => {
            const xLow = scale(d.ci.lower);
            const xHigh = scale(d.ci.upper);
            const xMid = scale(d.rate);
            return (
              <g key={label}>
                <text
                  x={12}
                  y={y - 2}
                  fill="#F8FAFC"
                  fontSize={12}
                  fontWeight={500}
                  fontFamily="IBM Plex Sans, sans-serif"
                >
                  {label}
                </text>
                <text
                  x={12}
                  y={y + 14}
                  fill="#94A3B8"
                  fontSize={11}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {sub}
                </text>

                {/* Credible interval line */}
                <line
                  x1={xLow}
                  y1={y}
                  x2={xHigh}
                  y2={y}
                  stroke={color}
                  strokeWidth={2.5}
                  strokeLinecap="round"
                />
                {/* Whisker end caps */}
                <line
                  x1={xLow}
                  y1={y - 7}
                  x2={xLow}
                  y2={y + 7}
                  stroke={color}
                  strokeWidth={1.5}
                />
                <line
                  x1={xHigh}
                  y1={y - 7}
                  x2={xHigh}
                  y2={y + 7}
                  stroke={color}
                  strokeWidth={1.5}
                />
                {/* Posterior mean dot */}
                <circle cx={xMid} cy={y} r={5} fill={color} />
                {/* Rate label */}
                <text
                  x={xMid}
                  y={y - 14}
                  textAnchor="middle"
                  fill={color}
                  fontSize={11}
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight={500}
                >
                  {(d.rate * 100).toFixed(1)}% [{(d.ci.lower * 100).toFixed(1)}–{(d.ci.upper * 100).toFixed(1)}%]
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Difference credible interval banner */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-mono tabular-nums ${
          isCrossZero
            ? 'bg-[#D97706]/10 text-[#D97706]'
            : 'bg-[#16A34A]/10 text-[#16A34A]'
        }`}
      >
        <span>
          95% absolute lift CI: [{activeDiffCI.lower >= 0 ? '+' : ''}
          {activeDiffCI.lower.toFixed(1)}pp, {activeDiffCI.upper >= 0 ? '+' : ''}
          {activeDiffCI.upper.toFixed(1)}pp]
          {liftCI
            ? ` (relative [${liftCI.lower.toFixed(1)}%, ${liftCI.upper.toFixed(1)}%])`
            : ''}
        </span>
        <span className="font-sans font-medium">
          {isCrossZero
            ? 'Interval crosses zero — safety gate holds rollout'
            : 'Interval strictly positive — ready for graduation'}
        </span>
      </div>
    </div>
  );
}
