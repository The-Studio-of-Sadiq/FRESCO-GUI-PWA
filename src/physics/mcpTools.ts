import { FRESCODeckConfig, OpticalPotential } from '../types/fresco';
import { PRESET_REACTIONS } from './presets';
import { generateFrescoDeck, parseFrescoDeck } from './frescoParser';
import { patchDeckForEdit } from './deckPatch';
import { DatasetType, FitDataset, FitParameter, FitResult, FitVariable, IntegratedQuantity, POTENTIAL_FIT_TERMS } from './sfresco';
import { FortranRunResult } from '../fortran/frescoResult';

// Pure MCP / REST helpers shared between the Node server (server/mcp.ts, server/restApi.ts)
// and browser-side WebMCP (src/utils/webmcp.ts).

export const MCP_INSTRUCTIONS = `FRESCO coupled-reaction-channels calculations (Ian J. Thompson's official Fortran FRESCO, compiled to WebAssembly).
Start with list_examples / get_example to see a setup, then run_fresco with an example id, a modified setup, or any FRESCO namelist deck.
fit_sfresco fits optical-potential parameters, spectroscopic factors, normalisations or R-matrix poles to data with SFRESCO (MINUIT).
Energies are lab MeV, angles centre-of-mass degrees, cross sections mb/sr (mb when integrated). Radii are r0 with R = r0·A_target^(1/3).`;

export type Source = {
  example?: string;
  setup?: Record<string, unknown>;
  deck?: string;
  overrides?: Partial<FRESCODeckConfig>;
};

export type VariableKind = 'potential' | 'spectroscopic' | 'normalisation' | 'rmatrix-energy' | 'rmatrix-width';

export interface VariableInput {
  kind: VariableKind;
  potential?: number;
  parameter?: string;
  transfer?: number;
  dataset?: number;
  term?: number;
  J?: number;
  parity?: 1 | -1;
  energy?: number;
  channel?: number;
  width?: number;
  min?: number;
  max?: number;
}

export interface DatasetInput {
  type: DatasetType;
  partition?: number;
  state?: number;
  quantity?: 'absolute' | 'ratio';
  energy?: number;
  angle?: number;
  integrated?: IntegratedQuantity;
  J?: number;
  parity?: 1 | -1;
  channel?: number;
  points: [number?, number?, number?, ...unknown[]][];
}

export const POTENTIAL_PARAMETER_NAMES = POTENTIAL_FIT_TERMS.map((t) => t.label) as [string, ...string[]];

/** The setup and the deck to run, from an example, a setup object or a deck. */
export function resolveSource(src: Source): { config: FRESCODeckConfig; deck: string } {
  if (src.deck) {
    const parsed = parseFrescoDeck(src.deck);
    const overrides = Object.entries(src.overrides ?? {}).filter(([, v]) => v !== undefined);
    if (overrides.length === 0) return { config: parsed, deck: src.deck };
    // Overrides are written into the deck in place; anything else in it stays as written
    const config = { ...parsed, ...Object.fromEntries(overrides) } as FRESCODeckConfig;
    const deck = patchDeckForEdit(src.deck, parsed, config);
    if (deck === null) throw new Error('These overrides cannot be applied to the deck in place; edit the deck instead.');
    return { config, deck };
  }
  let config: FRESCODeckConfig;
  if (src.setup) config = src.setup as unknown as FRESCODeckConfig;
  else {
    const preset = PRESET_REACTIONS.find((p) => p.id === (src.example ?? PRESET_REACTIONS[0].id));
    if (!preset) throw new Error(`Unknown example "${src.example}". Use list_examples.`);
    config = preset.config;
  }
  config = { ...config, ...Object.fromEntries(Object.entries(src.overrides ?? {}).filter(([, v]) => v !== undefined)) };
  return { config, deck: generateFrescoDeck(config) };
}

function thin<T>(points: T[], max: number): T[] {
  if (points.length <= max) return points;
  const stride = Math.ceil(points.length / max);
  return points.filter((_, i) => i % stride === 0);
}

export function summarise(result: FortranRunResult, maxPoints: number) {
  const { output } = result;
  const channels = (output.channels?.length ? output.channels : [{ label: 'Elastic', points: output.angularDistribution }]).map((c, i) => ({
    channel: i === 0 ? `elastic: ${c.label}` : c.label,
    integratedMb: i > 0 ? c.integratedMb : undefined,
    points: thin(c.points, maxPoints).map((p) => ({
      angle: p.angleCm,
      sigmaMbSr: p.sigmaMb,
      ...(p.sigmaRutherford > 0 ? { ratioToRutherford: p.ratioRutherford } : {}),
      ...(p.ay !== 0 ? { Ay: p.ay } : {}),
    })),
  }));
  return {
    success: result.success,
    error: result.error,
    engine: result.engineUsed,
    reactionCrossSectionMb: output.summary.totalReactionCrossSection || undefined,
    elasticCrossSectionMb: output.summary.totalElasticCrossSection || undefined,
    channels,
    elasticSMatrix: thin(output.sMatrix, maxPoints).map((s) => ({ L: s.l, J: s.j, modulus: s.eta, phaseShiftDeg: s.phaseShiftDeg })),
  };
}

export function toVariables(config: FRESCODeckConfig, vars: VariableInput[]): FitVariable[] {
  const transfers = config.couplings.filter((c) => c.couplingType === 'transfer-dwba');
  return vars.map((v) => {
    let param: FitParameter;
    if (v.kind === 'potential') {
      const key = POTENTIAL_FIT_TERMS.find((t) => t.label === v.parameter)?.key as keyof OpticalPotential | undefined;
      if (!key) throw new Error('potential variables need "parameter"');
      param = { kind: 'potential', potentialIndex: (v.potential ?? 1) - 1, key };
    } else if (v.kind === 'spectroscopic') {
      const c = transfers[(v.transfer ?? 1) - 1];
      if (!c) throw new Error(`no transfer coupling ${v.transfer ?? 1}`);
      param = { kind: 'spectroscopic', couplingId: c.id };
    } else if (v.kind === 'normalisation') {
      param = { kind: 'normalisation', dataset: (v.dataset ?? 1) - 1 };
    } else if (v.kind === 'rmatrix-energy') {
      param = { kind: 'rmatrix-energy', term: v.term ?? 1, jtot: v.J ?? 0.5, parity: v.parity ?? 1, energy: v.energy ?? 1 };
    } else if (v.kind === 'rmatrix-width') {
      param = { kind: 'rmatrix-width', term: v.term ?? 1, channel: v.channel ?? 1, width: v.width ?? 0.5 };
    } else {
      throw new Error(`Unknown variable kind "${String((v as { kind?: unknown }).kind)}"`);
    }
    return { param, min: v.min, max: v.max };
  });
}

export function toDatasets(config: FRESCODeckConfig, sets: DatasetInput[]): FitDataset[] {
  return sets.map((d) => ({
    type: d.type,
    partition: d.partition ?? 1,
    state: d.state ?? 1,
    quantity: d.quantity ?? 'absolute',
    energy: d.energy ?? config.eLab,
    angle: d.angle,
    integrated: d.integrated,
    jtot: d.J,
    parity: d.parity,
    channel: d.channel,
    points: d.points.map(([x, value, error]) => {
      if (
        typeof x !== 'number' ||
        typeof value !== 'number' ||
        typeof error !== 'number' ||
        !Number.isFinite(x) ||
        !Number.isFinite(value) ||
        !Number.isFinite(error)
      ) {
        throw new Error('Each dataset point must be [x, value, error] numbers');
      }
      return { x, value, error };
    }),
  }));
}

export function listExamplesResult() {
  return {
    examples: PRESET_REACTIONS.map((p) => ({
      id: p.id,
      title: p.title,
      category: p.category,
      description: p.description,
    })),
  };
}

export function getExampleResult(id: string) {
  const preset = PRESET_REACTIONS.find((p) => p.id === id);
  if (!preset) throw new Error(`Unknown example "${id}"`);
  return { setup: preset.config, deck: generateFrescoDeck(preset.config) };
}

export function formatFitResult(variables: VariableInput[], fit: FitResult & { searchFile: string }) {
  return {
    converged: fit.converged,
    status: fit.status,
    chi2PerPointBefore: fit.initialChi2PerPoint,
    chi2PerPointAfter: fit.finalChi2PerPoint,
    // spectroscopic variables are amplitudes A; the factor is S = A²
    values: variables.map((v, i) => ({ ...v, value: fit.values[i].value, error: fit.values[i].error })),
    datasets: fit.comparison.map((c) => c.rows),
    searchFile: fit.searchFile,
  };
}
