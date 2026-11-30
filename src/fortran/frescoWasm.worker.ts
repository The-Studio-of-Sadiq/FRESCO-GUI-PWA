/// <reference lib="webworker" />
/// <reference types="vite/client" />
// Runs the official FRESCO / SFRESCO Fortran (compiled to WebAssembly by wasm/build.sh)
// off the main thread. Each run gets a fresh module instance so Fortran module
// state and the virtual file system start clean.

type Program = 'fresco' | 'sfresco';

const MAX_OUTPUT_FILE_BYTES = 5 * 1024 * 1024;
const textDecoder = new TextDecoder('utf-8', { fatal: false });

interface RunRequest {
  id: number;
  program: Program;
  /** Standard input: the FRESCO deck, or SFRESCO's commands. */
  input: string;
  /** Files placed in the working directory before the run. */
  inputFiles?: Record<string, string>;
  outputFiles: string[] | 'all';
}

function sanitizeFilename(name: string): string | null {
  const base = name.trim().replace(/^.*[\\/]/, '');
  if (!base || base === '.' || base === '..') return null;
  return base;
}

function readFsTextFile(FS: any, filePath: string, size: number): string | null {
  if (size <= 0) return null;
  const toRead = Math.min(size, MAX_OUTPUT_FILE_BYTES);
  let bytes: Uint8Array;
  if (size <= MAX_OUTPUT_FILE_BYTES) {
    bytes = FS.readFile(filePath, { encoding: 'binary' });
  } else {
    const stream = FS.open(filePath, 'r');
    try {
      bytes = new Uint8Array(toRead);
      const bytesRead = FS.read(stream, bytes, 0, toRead, 0);
      if (bytesRead < toRead) bytes = bytes.subarray(0, bytesRead);
    } finally {
      FS.close(stream);
    }
  }
  // Skip binary unformatted scratch files
  const probeLen = Math.min(bytes.length, 1024);
  for (let i = 0; i < probeLen; i++) {
    if (bytes[i] === 0) return null;
  }
  const decoded = textDecoder.decode(bytes);
  return size > MAX_OUTPUT_FILE_BYTES ? `${decoded}\n[truncated at 5 MB]\n` : decoded;
}

const base = new URL(`${import.meta.env.BASE_URL}fresco/`, self.location.origin).href;
const EXPORT_NAMES: Record<Program, string> = { fresco: 'createFresco', sfresco: 'createSfresco' };

interface Assets {
  create: (opts: Record<string, unknown>) => Promise<any>;
  wasmBinary: ArrayBuffer;
}

const assets = new Map<Program, Promise<Assets>>();

// Fetch each module and its wasm once; later runs reuse them.
function loadAssets(program: Program): Promise<Assets> {
  let loading = assets.get(program);
  if (!loading) {
    loading = Promise.all([
      import(/* @vite-ignore */ `${base}${program}.js`),
      fetch(`${base}${program}.wasm`).then((res) => {
        if (!res.ok) throw new Error(`Failed to load ${program}.wasm (${res.status})`);
        return res.arrayBuffer();
      }),
    ]).then(([mod, wasmBinary]) => ({ create: mod.default ?? mod[EXPORT_NAMES[program]], wasmBinary }));
    loading.catch(() => assets.delete(program));
    assets.set(program, loading);
  }
  return loading;
}

self.onmessage = async (event: MessageEvent<RunRequest>) => {
  const { id, program, input, inputFiles = {}, outputFiles } = event.data;
  const stdout: string[] = [];
  const stderr: string[] = [];
  let exitCode: number | null = 0;
  let module: any = null;
  try {
    const { create, wasmBinary } = await loadAssets(program);
    let pos = 0;
    module = await create({
      wasmBinary,
      locateFile: (name: string) => base + name,
      stdin: () => (pos < input.length ? input.charCodeAt(pos++) : null),
      print: (line: string) => stdout.push(line),
      printErr: (line: string) => stderr.push(line),
    });
    for (const [name, text] of Object.entries(inputFiles)) {
      const safe = sanitizeFilename(name);
      if (safe) module.FS.writeFile(`/${safe}`, text);
    }
    const preExisting = new Set<string>(module.FS.readdir('/'));

    try {
      exitCode = module.callMain([]);
    } catch (err: any) {
      if (err?.name === 'ExitStatus') {
        // Fortran STOP / error termination
        exitCode = err.status;
      } else {
        // A trap after FRESCO has written its results still leaves usable output
        exitCode = null;
        stderr.push(`WebAssembly runtime error: ${err?.message || String(err)}`);
      }
    }

    const files: Record<string, string> = {};
    const namesToRead =
      outputFiles === 'all'
        ? (module.FS.readdir('/') as string[]).filter((name) => name !== '.' && name !== '..' && !preExisting.has(name))
        : outputFiles;
    for (const name of namesToRead) {
      try {
        const filePath = `/${name}`;
        const stat = module.FS.stat(filePath);
        if (module.FS.isDir(stat.mode)) continue;
        const text = readFsTextFile(module.FS, filePath, stat.size);
        if (text !== null) files[name] = text;
      } catch {
        // not written by this run or unreadable
      }
    }
    self.postMessage({ id, exitCode, stdout: stdout.join('\n'), stderr: stderr.join('\n'), files });
  } catch (err: any) {
    self.postMessage({ id, error: err?.message || String(err), stdout: stdout.join('\n'), stderr: stderr.join('\n') });
  }
};
