import React from 'react';
import { FRESCODeckConfig } from '../types/fresco';

// Level scheme of the reaction: one column per partition, each state drawn at its
// energy relative to the entrance-channel ground state (excitation energy − Q), with
// arrows for the inelastic and transfer couplings.

const COLUMN = 150;
const GAP = 56;
const TOP = 50;
const BOTTOM = 26;
const PLOT_HEIGHT = 120;
const COLORS = ['#22d3ee', '#a78bfa', '#34d399', '#fbbf24'];

const spinLabel = (j: number, parity: number) => `${Number.isInteger(j) ? j : `${Math.round(j * 2)}/2`}${parity < 0 ? '−' : '+'}`;

export const ChannelDiagram: React.FC<{ config: FRESCODeckConfig }> = ({ config }) => {
  const columns = config.partitions.map((p, pi) => ({
    partition: p,
    x: pi * (COLUMN + GAP),
    states: config.states
      .filter((s) => s.partitionId === p.id)
      .map((s) => ({ state: s, energy: s.excitationEnergy + (s.projectileExcitationEnergy ?? 0) - p.qValue })),
  }));
  const energies = columns.flatMap((c) => c.states.map((s) => s.energy));
  const lo = Math.min(0, ...energies);
  const hi = Math.max(0, ...energies);
  // All levels at one energy (e.g. elastic only): a single row instead of the full height
  const plotHeight = hi === lo ? 0 : PLOT_HEIGHT;
  const y = (e: number) => (hi === lo ? TOP + 6 : TOP + ((hi - e) / (hi - lo)) * plotHeight);
  const width = columns.length * COLUMN + (columns.length - 1) * GAP;
  const height = TOP + plotHeight + BOTTOM;

  const position = new Map<string, { x: number; y: number; column: number }>();
  columns.forEach((c, ci) => c.states.forEach((s) => position.set(s.state.id, { x: c.x, y: y(s.energy), column: ci })));

  return (
    <svg viewBox={`-6 0 ${width + 12} ${height}`} width={width + 12} height={height} className="max-w-full h-auto mx-auto block" role="img" aria-label="Level scheme of the reaction channels and couplings">
      <defs>
        {[
          { kind: 'transfer', fill: '#fbbf24' },
          { kind: 'inelastic', fill: '#a78bfa' },
          { kind: 'capture', fill: '#34d399' },
        ].map(({ kind, fill }) => (
          <marker key={kind} id={`arrow-${kind}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill={fill} />
          </marker>
        ))}
      </defs>

      {columns.map((c, ci) => {
        const gs = c.states[0]?.state;
        return (
          <g key={c.partition.id}>
            <text x={c.x + COLUMN / 2} y={16} textAnchor="middle" className="fill-slate-100" fontSize={15} fontWeight={600}>
              {c.partition.name}
            </text>
            <text x={c.x + COLUMN / 2} y={33} textAnchor="middle" className="fill-slate-500" fontSize={12}>
              {ci === 0 ? 'entrance' : `Q = ${c.partition.qValue} MeV`}
            </text>
            {c.states.map(({ state, energy }, si) => {
              const ly = y(energy);
              // Alternate label sides when levels sit close together
              const below = si > 0 && Math.abs(ly - y(c.states[si - 1].energy)) < 16 && si % 2 === 1;
              const projExcited =
                si > 0 &&
                gs &&
                ((state.projectileExcitationEnergy ?? 0) > 0 || state.projectileSpin !== gs.projectileSpin) &&
                state.excitationEnergy === gs.excitationEnergy;
              const jShown = projExcited ? state.projectileSpin : state.targetSpin;
              const pShown = projExcited ? state.projectileParity ?? c.partition.projectile.parity : state.parity;
              const eShown = projExcited ? state.projectileExcitationEnergy ?? 0 : state.excitationEnergy;
              return (
                <g key={state.id}>
                  <line x1={c.x + 14} x2={c.x + COLUMN - 14} y1={ly} y2={ly} stroke={COLORS[ci % COLORS.length]} strokeWidth={2.5} strokeLinecap="round" />
                  <text x={c.x + 16} y={below ? ly + 13 : ly - 5} className="fill-slate-300" fontSize={13}>
                    {spinLabel(jShown, pShown)}
                    {eShown !== 0 ? ` ${eShown} MeV` : ' g.s.'}
                  </text>
                  <text x={c.x + COLUMN - 16} y={below ? ly + 13 : ly - 5} textAnchor="end" className="fill-slate-500" fontSize={12}>
                    pot {state.potentialIndex + 1}
                  </text>
                </g>
              );
            })}
          </g>
        );
      })}

      {config.couplings.map((cp) => {
        const a = position.get(cp.fromStateId);
        const b = position.get(cp.toStateId);
        if (!a || !b) return null;
        const isTransfer = cp.couplingType === 'transfer-dwba';
        const isCapture = cp.couplingType === 'radiative-capture';
        const color = isCapture ? '#34d399' : isTransfer ? '#fbbf24' : '#a78bfa';
        const marker = isCapture ? 'url(#arrow-capture)' : isTransfer ? 'url(#arrow-transfer)' : 'url(#arrow-inelastic)';
        const emPrefix = cp.emMode === 2 ? 'M' : cp.emMode === 0 || cp.emMode === 4 ? 'EM' : 'E';
        const kindTag = cp.transferKind === 7 ? 'FR ' : cp.transferKind === 6 ? 'LEA ' : '';
        const label = isCapture
          ? `${emPrefix}${cp.lambda || 1}`
          : isTransfer
            ? `${kindTag}S = ${cp.spectroscopicFactor}`
            : `λ=${cp.lambda}, β=${cp.beta}`;
        if (a.column === b.column) {
          // Inelastic: a vertical arrow between the levels, inside the column, label beside it
          const x = a.x + COLUMN * 0.4;
          return (
            <g key={cp.id}>
              <path d={`M${x},${a.y} L${x},${b.y + (b.y > a.y ? -3 : 3)}`} fill="none" stroke={color} strokeWidth={1.5} markerEnd={marker} />
              <text x={x + 6} y={(a.y + b.y) / 2 + 4} className="fill-violet-300" fontSize={12}>
                {label}
              </text>
            </g>
          );
        }
        const [left, right] = a.x < b.x ? [a, b] : [b, a];
        const x1 = left.x + COLUMN - 10;
        const x2 = right.x + 10;
        const mid = (x1 + x2) / 2;
        return (
          <g key={cp.id}>
            <path
              d={`M${x1},${left.y} C${mid},${left.y} ${mid},${right.y} ${x2},${right.y}`}
              fill="none"
              stroke={color}
              strokeWidth={1.5}
              markerEnd={a.x < b.x ? marker : undefined}
              markerStart={a.x < b.x ? undefined : marker}
            />
            <text x={mid} y={(left.y + right.y) / 2 - 7} textAnchor="middle" className={isCapture ? 'fill-emerald-300' : 'fill-amber-300'} fontSize={12}>
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
};
