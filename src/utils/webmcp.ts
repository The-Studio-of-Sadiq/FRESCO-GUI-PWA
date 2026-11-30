import { runFrescoWasm, runSfrescoScan, runSfrescoWasm } from '../fortran/frescoWasm';
import {
  DatasetInput,
  POTENTIAL_PARAMETER_NAMES,
  Source,
  VariableInput,
  formatFitResult,
  getExampleResult,
  listExamplesResult,
  resolveSource,
  summarise,
  toDatasets,
  toVariables,
} from '../physics/mcpTools';

// WebMCP: where the browser offers navigator.modelContext, register tools so an agent
// using this page can run FRESCO and SFRESCO directly, in this browser and offline.
// Server-side agents use the MCP endpoint at /mcp instead (same tool names & shapes).

interface WebMcpResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

interface WebMcpTool<TInput = Record<string, unknown>> {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (input: TInput) => Promise<WebMcpResult>;
}

interface ModelContext {
  provideContext?: (context: { tools: WebMcpTool[] }) => void;
  registerTool?: (tool: WebMcpTool) => void;
}

const json = (value: unknown): WebMcpResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
});

const fail = (err: unknown): WebMcpResult => ({
  content: [{ type: 'text', text: `Error: ${(err as Error)?.message ?? String(err)}` }],
  isError: true,
});

function defineTool<TInput>(
  tool: {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    run: (input: TInput) => Promise<unknown> | unknown;
  },
): WebMcpTool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    execute: async (input) => {
      try {
        return json(await tool.run((input ?? {}) as TInput));
      } catch (err) {
        return fail(err);
      }
    },
  };
}

const setupSchema = {
  type: 'object',
  additionalProperties: true,
  description:
    'A reaction setup object as returned by get_example (title, eLab, dr, rmatch, rmax, lmax, angleStart/End/Step, partitions, states, potentials, boundStates, couplings).',
};

const overridesSchema = {
  type: 'object',
  description: 'Changes applied to an example or setup; with a deck they are written into it in place (the rest of the deck stays as written)',
  properties: {
    eLab: { type: 'number', description: 'Beam energy, lab MeV' },
    angleStart: { type: 'number' },
    angleEnd: { type: 'number' },
    angleStep: { type: 'number' },
    lmax: { type: 'number' },
  },
};

const sourceProperties = {
  example: { type: 'string', description: 'Example id from list_examples' },
  setup: setupSchema,
  deck: { type: 'string', description: 'A complete FRESCO namelist input deck (fresco.in); runs exactly as written' },
  overrides: overridesSchema,
};

const variableSchema = {
  type: 'object',
  required: ['kind'],
  properties: {
    kind: { type: 'string', enum: ['potential', 'spectroscopic', 'normalisation', 'rmatrix-energy', 'rmatrix-width'] },
    potential: { type: 'integer', minimum: 1, description: 'potential: potential number (1-based, as in the setup)' },
    parameter: { type: 'string', enum: POTENTIAL_PARAMETER_NAMES, description: 'potential: V, r_V, a_V, W, r_W, a_W, W_D, r_D, a_D, V_so, r_so, a_so' },
    transfer: { type: 'integer', minimum: 1, description: 'spectroscopic: transfer coupling number (1-based, in setup order)' },
    dataset: { type: 'integer', minimum: 1, description: 'normalisation: dataset number (1-based)' },
    term: { type: 'integer', minimum: 1, description: 'R-matrix: pole number' },
    J: { type: 'number' },
    parity: { type: 'integer', enum: [1, -1] },
    energy: { type: 'number', description: 'rmatrix-energy: starting pole energy, MeV c.m.' },
    channel: { type: 'integer', minimum: 1 },
    width: { type: 'number', description: 'rmatrix-width: starting width' },
    min: { type: 'number' },
    max: { type: 'number' },
  },
};

const datasetSchema = {
  type: 'object',
  required: ['type', 'points'],
  properties: {
    type: { type: 'string', enum: ['angular', 'excitation', 'integrated', 'phase'], description: 'angular: x = angle; others: x = lab energy' },
    partition: { type: 'integer', minimum: 1, default: 1 },
    state: { type: 'integer', minimum: 1, default: 1 },
    quantity: { type: 'string', enum: ['absolute', 'ratio'], default: 'absolute', description: 'angular: mb/sr or ratio to Rutherford' },
    energy: { type: 'number', description: 'angular: lab energy (default: setup energy)' },
    angle: { type: 'number', description: 'excitation: c.m. angle' },
    integrated: { type: 'string', enum: ['reaction', 'total', 'elastic', 'channel', 'fusion'] },
    J: { type: 'number', description: 'phase: total J' },
    parity: { type: 'integer', enum: [1, -1] },
    channel: { type: 'integer', minimum: 1 },
    points: {
      type: 'array',
      description: '[x, value, absolute error] rows',
      items: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 },
    },
  },
};

function parseMaxPoints(raw: unknown): number {
  if (raw === undefined) return 200;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 10 || n > 2000) {
    throw new Error('maxPoints must be an integer between 10 and 2000');
  }
  return n;
}

function assertFitInputs(variables: VariableInput[] | undefined, datasets: DatasetInput[] | undefined): asserts variables is VariableInput[] {
  if (!Array.isArray(variables) || variables.length === 0) throw new Error('variables must be a non-empty array');
  if (!Array.isArray(datasets) || datasets.length === 0) throw new Error('datasets must be a non-empty array');
}

const TOOLS: WebMcpTool[] = [
  defineTool({
    name: 'list_examples',
    description: 'Ready-made reaction setups (elastic, transfer, heavy-ion, neutron).',
    inputSchema: { type: 'object', properties: {} },
    run: () => listExamplesResult(),
  }),
  defineTool<{ id?: string }>({
    name: 'get_example',
    description: 'The full setup object of an example and the FRESCO deck it generates. Modify the setup and pass it to run_fresco.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } },
    },
    run: ({ id }) => {
      if (typeof id !== 'string' || !id) throw new Error('id is required');
      return getExampleResult(id);
    },
  }),
  defineTool<Pick<Source, 'example' | 'setup' | 'overrides'>>({
    name: 'generate_deck',
    description: 'The FRESCO namelist input for an example or setup, e.g. to run FRESCO elsewhere or to edit before run_fresco.',
    inputSchema: {
      type: 'object',
      properties: {
        example: sourceProperties.example,
        setup: sourceProperties.setup,
        overrides: sourceProperties.overrides,
      },
    },
    run: (input) => ({ deck: resolveSource(input).deck }),
  }),
  defineTool<Source & { maxPoints?: number; includeListing?: boolean }>({
    name: 'run_fresco',
    description:
      'Runs FRESCO (WebAssembly, in this browser) on an example, a setup or a full deck. Returns reaction/elastic cross sections, the angular distribution of every outgoing channel (dσ/dΩ in mb/sr, σ/σ_Ruth, Ay) and the elastic S-matrix.',
    inputSchema: {
      type: 'object',
      properties: {
        ...sourceProperties,
        maxPoints: { type: 'integer', minimum: 10, maximum: 2000, default: 200, description: 'Maximum points per curve' },
        includeListing: { type: 'boolean', default: false, description: "Also return FRESCO's full text output" },
      },
    },
    run: async (input) => {
      const maxPoints = parseMaxPoints(input.maxPoints);
      const { deck } = resolveSource(input);
      const result = await runFrescoWasm(deck);
      return {
        ...summarise(result, maxPoints),
        deck,
        ...(input.includeListing ? { listing: result.frescoOutRaw } : {}),
      };
    },
  }),
  defineTool<Source & { variables?: VariableInput[]; datasets?: DatasetInput[] }>({
    name: 'fit_sfresco',
    description:
      'χ² fit with SFRESCO (FRESCO + MINUIT MIGRAD, in this browser) of the given variables to one or more datasets. Returns fitted values with errors, χ²/N before and after, convergence, and theory at the data points.',
    inputSchema: {
      type: 'object',
      required: ['variables', 'datasets'],
      properties: {
        ...sourceProperties,
        variables: { type: 'array', items: variableSchema, minItems: 1 },
        datasets: { type: 'array', items: datasetSchema, minItems: 1 },
      },
    },
    run: async (input) => {
      assertFitInputs(input.variables, input.datasets);
      const { config, deck } = resolveSource(input);
      const fit = await runSfrescoWasm(config, deck, toVariables(config, input.variables), toDatasets(config, input.datasets));
      return formatFitResult(input.variables, fit);
    },
  }),
  defineTool<Source & { variables?: VariableInput[]; datasets?: DatasetInput[]; scanVariable?: number; from?: number; to?: number; step?: number }>({
    name: 'chi2_scan',
    description: 'χ²/N as one variable is stepped through a range with the others fixed (SFRESCO scan, in this browser).',
    inputSchema: {
      type: 'object',
      required: ['variables', 'datasets', 'scanVariable', 'from', 'to', 'step'],
      properties: {
        ...sourceProperties,
        variables: { type: 'array', items: variableSchema, minItems: 1 },
        datasets: { type: 'array', items: datasetSchema, minItems: 1 },
        scanVariable: { type: 'integer', minimum: 1, description: '1-based index into variables' },
        from: { type: 'number' },
        to: { type: 'number' },
        step: { type: 'number', exclusiveMinimum: 0 },
      },
    },
    run: async (input) => {
      assertFitInputs(input.variables, input.datasets);
      const datasets = input.datasets!;
      const scanVariable = Number(input.scanVariable);
      if (!Number.isInteger(scanVariable) || scanVariable < 1 || scanVariable > input.variables.length) {
        throw new Error(`scanVariable must be an integer between 1 and ${input.variables.length}`);
      }
      const from = Number(input.from);
      const to = Number(input.to);
      const step = Number(input.step);
      if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(step) || step <= 0) {
        throw new Error('from, to must be finite numbers and step must be positive');
      }
      const { config, deck } = resolveSource(input);
      const scan = await runSfrescoScan(config, deck, toVariables(config, input.variables), toDatasets(config, datasets), {
        index: scanVariable,
        from,
        to,
        step,
      });
      return { points: scan.points };
    },
  }),
];

export function registerWebMcpTools() {
  const mc = (navigator as Navigator & { modelContext?: ModelContext }).modelContext;
  if (!mc) return;
  try {
    if (typeof mc.provideContext === 'function') mc.provideContext({ tools: TOOLS });
    else if (typeof mc.registerTool === 'function') TOOLS.forEach((t) => mc.registerTool!(t));
  } catch (err) {
    console.warn('[WebMCP] tool registration failed:', err);
  }
}
