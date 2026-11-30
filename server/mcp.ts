import type { IncomingMessage, ServerResponse } from 'http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as z from 'zod';
import {
  formatFitResult,
  getExampleResult,
  listExamplesResult,
  MCP_INSTRUCTIONS,
  POTENTIAL_PARAMETER_NAMES,
  resolveSource,
  Source,
  summarise,
  toDatasets,
  toVariables,
} from '../src/physics/mcpTools';
import { runFrescoNode, runSfrescoNode, runSfrescoScanNode } from './frescoNode';

export { resolveSource, summarise, toDatasets, toVariables };
export type { Source };

// Model Context Protocol server: lets any MCP client (Claude, ChatGPT, IDE agents, scripts)
// run FRESCO and SFRESCO through this site. Stateless Streamable HTTP, so it works the same
// in the Express server and as a Vercel function.

const setupSchema = z
  .record(z.string(), z.unknown())
  .describe('A reaction setup object as returned by get_example (title, eLab, dr, rmatch, rmax, lmax, angleStart/End/Step, partitions, states, potentials, boundStates, couplings).');

const sourceShape = {
  example: z.string().optional().describe('Example id from list_examples'),
  setup: setupSchema.optional(),
  deck: z.string().optional().describe('A complete FRESCO namelist input deck (fresco.in); runs exactly as written'),
  overrides: z
    .object({
      eLab: z.number().optional().describe('Beam energy, lab MeV'),
      angleStart: z.number().optional(),
      angleEnd: z.number().optional(),
      angleStep: z.number().optional(),
      lmax: z.number().optional(),
    })
    .optional()
    .describe('Changes applied to an example or setup; with a deck they are written into it in place (the rest of the deck stays as written)'),
};

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 1) }], structuredContent: value as Record<string, unknown> });
const fail = (err: unknown) => ({ content: [{ type: 'text' as const, text: `Error: ${(err as Error)?.message ?? String(err)}` }], isError: true });

export const variableSchema = z.object({
  kind: z.enum(['potential', 'spectroscopic', 'normalisation', 'rmatrix-energy', 'rmatrix-width']),
  potential: z.number().int().min(1).optional().describe('potential: potential number (1-based, as in the setup)'),
  parameter: z.enum(POTENTIAL_PARAMETER_NAMES).optional().describe('potential: V, r_V, a_V, W, r_W, a_W, W_D, r_D, a_D, V_so, r_so, a_so'),
  transfer: z.number().int().min(1).optional().describe('spectroscopic: transfer coupling number (1-based, in setup order)'),
  dataset: z.number().int().min(1).optional().describe('normalisation: dataset number (1-based)'),
  term: z.number().int().min(1).optional().describe('R-matrix: pole number'),
  J: z.number().optional(),
  parity: z.union([z.literal(1), z.literal(-1)]).optional(),
  energy: z.number().optional().describe('rmatrix-energy: starting pole energy, MeV c.m.'),
  channel: z.number().int().min(1).optional(),
  width: z.number().optional().describe('rmatrix-width: starting width'),
  min: z.number().optional(),
  max: z.number().optional(),
});

export const datasetSchema = z.object({
  type: z.enum(['angular', 'excitation', 'integrated', 'phase']).describe('angular: x = angle; others: x = lab energy'),
  partition: z.number().int().min(1).default(1),
  state: z.number().int().min(1).default(1),
  quantity: z.enum(['absolute', 'ratio']).default('absolute').describe('angular: mb/sr or ratio to Rutherford'),
  energy: z.number().optional().describe('angular: lab energy (default: setup energy)'),
  angle: z.number().optional().describe('excitation: c.m. angle'),
  integrated: z.enum(['reaction', 'total', 'elastic', 'channel', 'fusion']).optional(),
  J: z.number().optional().describe('phase: total J'),
  parity: z.union([z.literal(1), z.literal(-1)]).optional(),
  channel: z.number().int().min(1).optional(),
  points: z.array(z.tuple([z.number(), z.number(), z.number()])).describe('[x, value, absolute error] rows'),
});

export function createMcpServer(): McpServer {
  const server = new McpServer({ name: 'fresco', version: '1.0.0' }, { instructions: MCP_INSTRUCTIONS });

  server.registerTool(
    'list_examples',
    { title: 'List example reactions', description: 'Ready-made reaction setups (elastic, transfer, heavy-ion, neutron).', inputSchema: {} },
    async () => json(listExamplesResult()),
  );

  server.registerTool(
    'get_example',
    {
      title: 'Get an example setup',
      description: 'The full setup object of an example and the FRESCO deck it generates. Modify the setup and pass it to run_fresco.',
      inputSchema: { id: z.string() },
    },
    async ({ id }) => {
      try {
        return json(getExampleResult(id));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'generate_deck',
    {
      title: 'Generate a FRESCO deck',
      description: 'The FRESCO namelist input for an example or setup, e.g. to run FRESCO elsewhere or to edit before run_fresco.',
      inputSchema: { example: sourceShape.example, setup: sourceShape.setup, overrides: sourceShape.overrides },
    },
    async (args) => {
      try {
        return json({ deck: resolveSource(args as Source).deck });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'run_fresco',
    {
      title: 'Run FRESCO',
      description:
        'Runs FRESCO on an example, a setup or a full deck. Returns reaction/elastic cross sections, the angular distribution of every outgoing channel (dσ/dΩ in mb/sr, σ/σ_Ruth, Ay) and the elastic S-matrix.',
      inputSchema: {
        ...sourceShape,
        maxPoints: z.number().int().min(10).max(2000).default(200).describe('Maximum points per curve'),
        includeListing: z.boolean().default(false).describe('Also return FRESCO’s full text output'),
      },
    },
    async (args) => {
      try {
        const { config, deck } = resolveSource(args as Source);
        const result = await runFrescoNode(deck, config);
        return json({ ...summarise(result, args.maxPoints), deck, ...(args.includeListing ? { listing: result.frescoOutRaw } : {}) });
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'fit_sfresco',
    {
      title: 'Fit with SFRESCO',
      description:
        'χ² fit with SFRESCO (FRESCO + MINUIT MIGRAD) of the given variables to one or more datasets. Returns fitted values with errors, χ²/N before and after, convergence, and theory at the data points.',
      inputSchema: {
        ...sourceShape,
        variables: z.array(variableSchema).min(1),
        datasets: z.array(datasetSchema).min(1),
      },
    },
    async (args) => {
      try {
        const { config, deck } = resolveSource(args as Source);
        const fit = await runSfrescoNode(config, deck, toVariables(config, args.variables), toDatasets(config, args.datasets));
        return json(formatFitResult(args.variables, fit));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    'chi2_scan',
    {
      title: 'χ² scan',
      description: 'χ²/N as one variable is stepped through a range with the others fixed (SFRESCO scan).',
      inputSchema: {
        ...sourceShape,
        variables: z.array(variableSchema).min(1),
        datasets: z.array(datasetSchema).min(1),
        scanVariable: z.number().int().min(1).describe('1-based index into variables'),
        from: z.number(),
        to: z.number(),
        step: z.number().positive(),
      },
    },
    async (args) => {
      try {
        const { config, deck } = resolveSource(args as Source);
        const scan = await runSfrescoScanNode(config, deck, toVariables(config, args.variables), toDatasets(config, args.datasets), {
          index: args.scanVariable,
          from: args.from,
          to: args.to,
          step: args.step,
        });
        return json({ points: scan.points });
      } catch (err) {
        return fail(err);
      }
    },
  );

  return server;
}

/** Handles one MCP request (POST JSON-RPC); `body` is the parsed JSON body if already read. */
export async function handleMcpRequest(req: IncomingMessage, res: ServerResponse, body?: unknown) {
  if (req.method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST' });
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Use POST (stateless Streamable HTTP MCP server)' }, id: null }));
    return;
  }
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
