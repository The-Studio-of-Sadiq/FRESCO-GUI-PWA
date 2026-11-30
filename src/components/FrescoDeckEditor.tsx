import React, { useState } from 'react';
import { Check, Copy, Download, FilePlus2, Play, RotateCcw, Trash2, Upload } from 'lucide-react';
import { formatFileSize } from '../physics/frescoOutputs';
import { Button, Card } from './ui';

export interface AuxInputFile {
  id: string;
  name: string;
  content: string;
}

interface FrescoDeckEditorProps {
  /** The deck FRESCO will run: your edited deck, or the one generated from the Simulate form. */
  deckText: string;
  /** True when deckText is your own deck rather than the form's. */
  isCustom: boolean;
  onDeckChange: (text: string) => void;
  /** Throw away the edited deck and go back to the one generated from the form. */
  onDiscard: () => void;
  onRunSimulation: () => void;
  /** Extra input files (fort.4, fort.20+, etc.) placed in FRESCO's working directory. */
  auxFiles?: AuxInputFile[];
  onAuxFilesChange?: (files: AuxInputFile[]) => void;
}

let nextAuxId = 1;

export const FrescoDeckEditor: React.FC<FrescoDeckEditorProps> = ({
  deckText,
  isCustom,
  onDeckChange,
  onDiscard,
  onRunSimulation,
  auxFiles = [],
  onAuxFilesChange,
}) => {
  const [copied, setCopied] = useState(false);

  const handleAttach = async (fileList: FileList | null) => {
    if (!fileList || !onAuxFilesChange) return;
    const added: AuxInputFile[] = [];
    for (const file of Array.from(fileList)) {
      const content = await file.text();
      added.push({ id: `aux_${nextAuxId++}`, name: file.name, content });
    }
    if (added.length > 0) onAuxFilesChange([...auxFiles, ...added]);
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(deckText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = () => {
    const url = URL.createObjectURL(new Blob([deckText], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fresco.in';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Card
      title="Input deck (fresco.in)"
      actions={
        <>
          <label className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer focus-within:ring-2 focus-within:ring-cyan-400">
            <Upload className="w-4 h-4" />
            <span className="hidden sm:inline">Upload</span>
            <input type="file" accept=".in,.nin,.txt,.dat" className="sr-only" onChange={(e) => e.target.files?.[0]?.text().then(onDeckChange)} />
          </label>
          <Button variant="ghost" onClick={handleCopy}>
            {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
            <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy'}</span>
          </Button>
          <Button variant="ghost" onClick={handleDownload}>
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">Download</span>
          </Button>
          <Button variant="primary" onClick={onRunSimulation}>
            <Play className="w-3.5 h-3.5 fill-current" />
            Run
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {isCustom ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-900 bg-cyan-950/40 px-3 py-2 text-xs text-cyan-200">
            <span>
              Your own deck: FRESCO runs it exactly as written, including options the Simulate form has no field for. The form shows what it
              can read from it; changing the form replaces this deck.
            </span>
            <Button variant="ghost" onClick={onDiscard} className="text-xs">
              <RotateCcw className="w-3.5 h-3.5" />
              Use the form's deck
            </Button>
          </div>
        ) : (
          <p className="text-xs text-slate-400">
            Generated from the Simulate form. Edit or upload any FRESCO namelist input and it will run exactly as written.
          </p>
        )}
        <textarea
          value={deckText}
          onChange={(e) => onDeckChange(e.target.value)}
          rows={24}
          wrap="off"
          spellCheck={false}
          aria-label="FRESCO input deck"
          className="w-full bg-slate-950 text-slate-200 border border-slate-800 rounded-lg p-3 font-mono text-xs leading-relaxed resize-y focus:outline-none focus:ring-2 focus:ring-cyan-500/60"
        />

        {onAuxFilesChange && (
          <div className="border-t border-slate-800 pt-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-200">Auxiliary input files</h3>
                <p className="text-xs text-slate-400">
                  Attach external potentials or form factors (e.g. <span className="font-mono">fort.4</span>,{' '}
                  <span className="font-mono">fort.20</span>) placed in FRESCO&apos;s working directory.
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer focus-within:ring-2 focus-within:ring-cyan-400">
                <FilePlus2 className="w-3.5 h-3.5" />
                Attach file(s)
                <input
                  type="file"
                  multiple
                  className="sr-only"
                  onChange={(e) => {
                    void handleAttach(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {auxFiles.length > 0 && (
              <ul className="space-y-1.5">
                {auxFiles.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-1.5">
                    <input
                      type="text"
                      value={f.name}
                      aria-label={`Filename for ${f.name || 'auxiliary file'}`}
                      placeholder="fort.4"
                      onChange={(e) =>
                        onAuxFilesChange(auxFiles.map((item) => (item.id === f.id ? { ...item, name: e.target.value } : item)))
                      }
                      className="flex-1 min-w-[10rem] bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-slate-100 focus:outline-none focus:ring-2 focus:ring-cyan-500/60"
                    />
                    <span className="text-xs text-slate-400 tabular-nums">{formatFileSize(new Blob([f.content]).size)}</span>
                    <Button
                      variant="ghost"
                      className="px-2 py-1 text-slate-400 hover:text-rose-300"
                      aria-label={`Remove ${f.name || 'file'}`}
                      onClick={() => onAuxFilesChange(auxFiles.filter((item) => item.id !== f.id))}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Card>
  );
};
