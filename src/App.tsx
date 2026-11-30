import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FRESCODeckConfig, SimulationOutput, SavedRun } from './types/fresco';
import { PRESET_REACTIONS } from './physics/presets';
import { runFrescoSimulation } from './physics/frescoEngine';
import { potentialCurves } from './physics/fort17';
import { generateFrescoDeck, parseFrescoDeck } from './physics/frescoParser';
import { patchDeckForEdit } from './physics/deckPatch';

import { AppTab, Header } from './components/Header';
import { SetupPanel } from './components/SetupPanel';
import { ResultsPanel } from './components/ResultsPanel';
import { AuxInputFile, FrescoDeckEditor } from './components/FrescoDeckEditor';
import { HelpPanel } from './components/HelpPanel';
import { FitPanel } from './components/FitPanel';
import { RunHistoryModal } from './components/RunHistoryModal';
import { Footer } from './components/Footer';

const HISTORY_KEY = 'fresco_saved_runs';
const HISTORY_LIMIT = 20;

function downloadText(filename: string, text: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function toInputFileMap(auxFiles: AuxInputFile[]): Record<string, string> | undefined {
  const entries = auxFiles
    .map((f) => [f.name.trim().replace(/^.*[\\/]/, ''), f.content] as const)
    .filter(([name]) => name.length > 0 && name !== '.' && name !== '..');
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Runs FRESCO (in-browser WebAssembly or server); falls back to the TypeScript model and says why. */
async function runFresco(
  config: FRESCODeckConfig,
  deckText: string,
  inputFiles?: Record<string, string>,
): Promise<{ output: SimulationOutput; files: Record<string, string>; fallbackReason: string | null }> {
  let reason: string | null = null;
  try {
    const response = await fetch('/api/fortran/run-fresco', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deckText, config, ...(inputFiles ? { inputFiles } : {}) }),
    });
    const data = await response.json().catch(() => null);
    if (response.ok && data?.success && data.output) {
      // FRESCO does not print the potentials: draw them from the same parameters
      const output: SimulationOutput = data.output.potentials?.length ? data.output : { ...data.output, potentials: potentialCurves(config) };
      const files: Record<string, string> = data.files && typeof data.files === 'object' ? data.files : {};
      return { output, files, fallbackReason: null };
    }
    reason = data?.error || `request failed (${response.status})`;
  } catch (err: any) {
    reason = err?.message || String(err);
  }
  return { output: await runFrescoSimulation(config), files: {}, fallbackReason: reason };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('simulate');
  const [presetId, setPresetId] = useState<string | null>(PRESET_REACTIONS[0].id);
  const [deckConfig, setDeckConfig] = useState<FRESCODeckConfig>(PRESET_REACTIONS[0].config);
  const [output, setOutput] = useState<SimulationOutput | null>(null);
  const [outputFiles, setOutputFiles] = useState<Record<string, string>>({});
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [savedRuns, setSavedRuns] = useState<SavedRun[]>([]);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  // An input deck you edited or uploaded: FRESCO runs it exactly as written.
  const [customDeck, setCustomDeck] = useState<string | null>(null);
  // Why the form cannot show the user's deck (e.g. CDCC front-end input), if it cannot
  const [deckFormNote, setDeckFormNote] = useState<string | null>(null);
  const [auxFiles, setAuxFiles] = useState<AuxInputFile[]>([]);
  const deckText = customDeck ?? generateFrescoDeck(deckConfig);
  const resultsRef = useRef<HTMLDivElement>(null);

  const saveRuns = (runs: SavedRun[]) => {
    setSavedRuns(runs);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(runs));
    } catch {
      // storage full or unavailable: keep the in-memory history
    }
  };

  const run = useCallback(
    async (
      config: FRESCODeckConfig,
      { remember = true, deck = generateFrescoDeck(config), inputFiles }: { remember?: boolean; deck?: string; inputFiles?: Record<string, string> } = {},
    ) => {
      setIsRunning(true);
      setRunError(null);
      try {
        const result = await runFresco(config, deck, inputFiles);
        setOutput(result.output);
        setOutputFiles(result.files);
        setFallbackReason(result.fallbackReason);
        if (remember) {
          const entry: SavedRun = {
            id: `run_${Date.now()}`,
            timestamp: new Date().toISOString(),
            title: config.title,
            deckConfig: config,
            // wavefunctions and the raw output file map are large: keep them out of browser storage
            output: { ...result.output, wavefunctions: [] },
            formattedInputText: deck,
          };
          setSavedRuns((prev) => {
            const runs = [entry, ...prev].slice(0, HISTORY_LIMIT);
            try {
              localStorage.setItem(HISTORY_KEY, JSON.stringify(runs));
            } catch {
              // ignore
            }
            return runs;
          });
        }
      } catch (err: any) {
        setRunError(err?.message || 'The calculation failed.');
      } finally {
        setIsRunning(false);
      }
    },
    [],
  );

  useEffect(() => {
    try {
      const saved = localStorage.getItem(HISTORY_KEY);
      if (saved) setSavedRuns(JSON.parse(saved));
    } catch {
      // ignore unreadable history
    }
    // Show a result straight away; this first run is not added to the history.
    run(PRESET_REACTIONS[0].config, { remember: false });
  }, [run]);

  const runCurrent = () => {
    setActiveTab('simulate');
    run(deckConfig, { deck: deckText, inputFiles: toInputFileMap(auxFiles) });
    // On narrow screens the results sit below the form: bring them into view.
    if (window.matchMedia('(max-width: 1023px)').matches) {
      requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }
  };

  // Form edits. On the user's own deck, value changes are written into that deck in place;
  // a structural change rebuilds the deck from the form (parts the form cannot edit stay as written).
  const changeConfig = (config: FRESCODeckConfig) => {
    if (customDeck !== null) {
      const patched = patchDeckForEdit(customDeck, deckConfig, config);
      if (patched !== null) {
        setDeckConfig(config);
        setCustomDeck(patched);
        setPresetId(null);
        return;
      }
      const ok = window.confirm(
        'This change cannot be written into your input deck in place.\n\nRebuild the deck from the form? Settings the form cannot edit are kept as written, but the deck\'s layout and comments will change.',
      );
      if (!ok) return;
    }
    setDeckConfig(config);
    setPresetId(null);
    setCustomDeck(null);
  };

  // Deck edits: keep the text as written; the form shows what it can read from it.
  const changeDeck = (text: string) => {
    setCustomDeck(text);
    setPresetId(null);
    try {
      setDeckConfig(parseFrescoDeck(text));
      setDeckFormNote(null);
    } catch (err: any) {
      // the form keeps its last readable state
      setDeckFormNote(err?.message ?? 'The form cannot show this deck.');
    }
  };

  const loadPreset = (id: string) => {
    const preset = PRESET_REACTIONS.find((p) => p.id === id);
    if (!preset) return;
    setDeckConfig(preset.config);
    setPresetId(preset.id);
    setCustomDeck(null);
    run(preset.config);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col selection:bg-cyan-500 selection:text-slate-950">
      <Header
        activeTab={activeTab}
        onTabChange={(tab) => {
          setActiveTab(tab);
          window.scrollTo({ top: 0 });
        }}
        onRun={runCurrent}
        isRunning={isRunning}
        onOpenHistory={() => setIsHistoryOpen(true)}
        onDownloadDeck={() => downloadText('fresco.in', deckText)}
      />

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-5">
        {runError && (
          <div role="alert" className="mb-4 rounded-lg border border-rose-900 bg-rose-950/40 px-4 py-2 text-sm text-rose-200">
            {runError}
          </div>
        )}

        {activeTab === 'simulate' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-5 space-y-4">
              {(customDeck !== null || auxFiles.length > 0) && (
                <div className="rounded-lg border border-cyan-900 bg-cyan-950/40 px-3 py-2 text-xs text-cyan-200 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {customDeck !== null
                      ? 'Runs use your own input deck, exactly as written. Value changes in this form are written into it.'
                      : 'Runs use the form deck.'}
                    {auxFiles.length > 0 && ` (${auxFiles.length} auxiliary file${auxFiles.length === 1 ? '' : 's'} attached)`}
                    {customDeck !== null && deckFormNote && <span className="block mt-1 text-amber-300">{deckFormNote}</span>}
                  </span>
                  <span className="flex gap-3">
                    <button type="button" className="underline cursor-pointer" onClick={() => setActiveTab('deck')}>
                      Open deck
                    </button>
                    {customDeck !== null && (
                      <button type="button" className="underline cursor-pointer" onClick={() => setCustomDeck(null)}>
                        Use the form
                      </button>
                    )}
                  </span>
                </div>
              )}
              <SetupPanel
                config={deckConfig}
                onChange={changeConfig}
                presetId={presetId}
                onLoadPreset={loadPreset}
                onRun={runCurrent}
                isRunning={isRunning}
                onOpenDeck={() => setActiveTab('deck')}
              />
            </div>
            <div ref={resultsRef} className="lg:col-span-7 lg:sticky lg:top-20 scroll-mt-28">
              <ResultsPanel output={output} outputFiles={outputFiles} isRunning={isRunning} fallbackReason={fallbackReason} />
            </div>
          </div>
        )}

        {/* Kept mounted so pasted data and the last fit survive tab switches */}
        <div hidden={activeTab !== 'fit'}>
          <FitPanel
            config={deckConfig}
            deckText={deckText}
            isCustomDeck={customDeck !== null}
            onApply={(fitted) => {
              if (fitted.deckText) changeDeck(fitted.deckText);
              else changeConfig(fitted.config);
              setActiveTab('simulate');
              window.scrollTo({ top: 0 });
              run(fitted.config, { deck: fitted.deckText ?? generateFrescoDeck(fitted.config), inputFiles: toInputFileMap(auxFiles) });
            }}
          />
        </div>

        {activeTab === 'deck' && (
          <FrescoDeckEditor
            deckText={deckText}
            isCustom={customDeck !== null}
            onDeckChange={changeDeck}
            onDiscard={() => setCustomDeck(null)}
            onRunSimulation={runCurrent}
            auxFiles={auxFiles}
            onAuxFilesChange={setAuxFiles}
          />
        )}

        {activeTab === 'help' && <HelpPanel />}
      </main>

      <Footer />

      <RunHistoryModal
        isOpen={isHistoryOpen}
        onClose={() => setIsHistoryOpen(false)}
        savedRuns={savedRuns}
        onLoadRun={(saved) => {
          setDeckConfig(saved.deckConfig);
          setPresetId(null);
          // Restore the exact deck that ran if it was not the form's own
          const generated = generateFrescoDeck(saved.deckConfig);
          setCustomDeck(saved.formattedInputText && saved.formattedInputText !== generated ? saved.formattedInputText : null);
          setOutput(saved.output);
          setOutputFiles({});
          setFallbackReason(null);
          setActiveTab('simulate');
        }}
        onDeleteRun={(id) => saveRuns(savedRuns.filter((r) => r.id !== id))}
      />
    </div>
  );
}
