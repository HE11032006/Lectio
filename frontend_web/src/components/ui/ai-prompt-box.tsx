import React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { ArrowUp, ChevronDown, Cpu, Globe, Mic, Sparkles, Square, StopCircle } from "lucide-react";
import { AnimatePresence, motion } from "framer-motion";
import { cn } from "@/lib/utils";

const Tooltip = TooltipPrimitive.Root;
const TooltipTrigger = TooltipPrimitive.Trigger;
const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({ className, sideOffset = 6, ...props }, ref) => (
  <TooltipPrimitive.Content
    ref={ref}
    sideOffset={sideOffset}
    className={cn(
      "z-50 overflow-hidden rounded-sm border border-light-outline-variant bg-light-inverse-surface px-2.5 py-1 text-label-sm text-light-inverse-on-surface shadow-md",
      className
    )}
    {...props}
  />
));
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export type ReasoningEffort = "Rapide" | "Équilibré" | "Approfondi";

export interface PromptInputBoxProps {
  value: string;
  onValueChange: (value: string) => void;
  onSend: (message: string, options: { webSearch: boolean; effort: ReasoningEffort }) => void;
  onStop?: () => void;
  isLoading?: boolean;
  disabled?: boolean;
  placeholder?: string;
  chatModel: string;
  availableModels: string[];
  onModelChange: (model: string) => void;
  effort: ReasoningEffort;
  onEffortChange: (effort: ReasoningEffort) => void;
  activeSourcesCount: number;
  className?: string;
  whisperAvailable?: boolean;
  onDictationNotice?: (message: string) => void;
}

const SLASH_COMMANDS = [
  { cmd: "/résumer ", label: "Synthétiser les pages sélectionnées", tag: "PDF" },
  { cmd: "/citer ", label: "Extraire la preuve exacte avec numéro de page", tag: "Source" },
];

export const PromptInputBox = React.forwardRef<HTMLDivElement, PromptInputBoxProps>(
  (
    {
      value,
      onValueChange,
      onSend,
      onStop,
      isLoading = false,
      disabled = false,
      placeholder = "Posez une question sur vos cours PDF, ou tapez / pour une commande…",
      chatModel,
      availableModels,
      onModelChange,
      effort,
      onEffortChange,
      activeSourcesCount,
      className,
      whisperAvailable = false,
      onDictationNotice,
    },
    ref
  ) => {
    const [showWeb, setShowWeb] = React.useState(false);
    const [slashOpen, setSlashOpen] = React.useState(false);
    const [modelOpen, setModelOpen] = React.useState(false);
    const [effortOpen, setEffortOpen] = React.useState(false);
    const [isRecording, setIsRecording] = React.useState(false);
    const [recordTime, setRecordTime] = React.useState(0);
    const [dictating, setDictating] = React.useState(false);
    const captureRef = React.useRef<{
      stream: MediaStream;
      ctx: AudioContext;
      chunks: Float32Array[];
      processor: ScriptProcessorNode;
    } | null>(null);
    const textareaRef = React.useRef<HTMLTextAreaElement>(null);
    const rootRef = React.useRef<HTMLDivElement | null>(null);
    const setRootRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        rootRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      },
      [ref]
    );

    // Ferme les popovers au clic extérieur.
    React.useEffect(() => {
      if (!slashOpen && !modelOpen && !effortOpen) return;
      const onPointerDown = (event: PointerEvent) => {
        if (!rootRef.current?.contains(event.target as Node)) {
          setSlashOpen(false);
          setModelOpen(false);
          setEffortOpen(false);
        }
      };
      document.addEventListener("pointerdown", onPointerDown);
      return () => document.removeEventListener("pointerdown", onPointerDown);
    }, [slashOpen, modelOpen, effortOpen]);

    React.useEffect(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.style.height = "auto";
      const maxHeight = 180;
      el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
      el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
    }, [value]);

    React.useEffect(() => {
      if (!isRecording) {
        setRecordTime(0);
        return;
      }
      const id = window.setInterval(() => setRecordTime((t) => t + 1), 1000);
      return () => window.clearInterval(id);
    }, [isRecording]);

    const stopCapture = React.useCallback(async (): Promise<string | null> => {
      const capture = captureRef.current;
      captureRef.current = null;
      setIsRecording(false);
      if (!capture) return null;
      capture.processor.disconnect();
      capture.stream.getTracks().forEach((track) => track.stop());
      const length = capture.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const samples = new Float32Array(length);
      let offset = 0;
      for (const chunk of capture.chunks) {
        samples.set(chunk, offset);
        offset += chunk.length;
      }
      const wav = encodeWav(samples, capture.ctx.sampleRate || 16000);
      await capture.ctx.close().catch(() => undefined);
      return arrayBufferToBase64(wav);
    }, []);

    const startCapture = React.useCallback(async () => {
      if (!isTauri() || !whisperAvailable) {
        onDictationNotice?.(
          "Whisper n'est pas installé. Installez-le pour dicter en local."
        );
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const ctx = new AudioContext({ sampleRate: 16000 });
        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(4096, 1, 1);
        const chunks: Float32Array[] = [];
        processor.onaudioprocess = (event) => {
          chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
        };
        const mute = ctx.createGain();
        mute.gain.value = 0;
        source.connect(processor);
        processor.connect(mute);
        mute.connect(ctx.destination);
        captureRef.current = { stream, ctx, chunks, processor };
        setIsRecording(true);
      } catch {
        onDictationNotice?.("Le microphone est indisponible ou a été refusé.");
      }
    }, [onDictationNotice, whisperAvailable]);

    const finishDictation = React.useCallback(async () => {
      const audio = await stopCapture();
      if (!audio) return;
      setDictating(true);
      try {
        const text = await invoke<string>("transcribe_audio", { audioBase64: audio });
        const next = value.trim() ? `${value.trim()} ${text}` : text;
        onValueChange(next);
      } catch (error) {
        onDictationNotice?.(String(error));
      } finally {
        setDictating(false);
      }
    }, [onDictationNotice, onValueChange, stopCapture, value]);

    const handleSubmit = () => {
      const trimmed = value.trim();
      if (!trimmed || isLoading || disabled) return;
      setSlashOpen(false);
      onSend(trimmed, { webSearch: showWeb, effort });
    };

    const hasContent = value.trim().length > 0;
    const formatTime = (s: number) =>
      `${Math.floor(s / 60)
        .toString()
        .padStart(2, "0")}:${(s % 60).toString().padStart(2, "0")}`;

    return (
        <div ref={setRootRef} className={cn("relative w-full", className)}>
          {/* Slash Command Popover (/résumer, /citer) */}
          <AnimatePresence>
            {slashOpen && (
              <motion.div
                key="slash"
                initial={{ opacity: 0, y: 6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.98 }}
                transition={{ duration: 0.16, ease: "easeOut" }}
                className="absolute bottom-full left-0 right-0 mb-2 rounded-sm soft-menu p-1.5 z-30"
                role="menu"
                aria-label="Commandes rapides"
              >
                <div className="px-2.5 py-1 flex items-center justify-between">
                  <span className="font-mono text-mono-xs text-light-on-surface-variant">Commandes locales</span>
                  <span className="font-mono text-mono-xs text-light-on-surface-variant">Échap pour fermer</span>
                </div>
                {SLASH_COMMANDS.map((item) => (
                  <button
                    key={item.cmd}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onValueChange(item.cmd);
                      setSlashOpen(false);
                      textareaRef.current?.focus();
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-sm hover:bg-light-surface-container text-left transition-colors duration-state-change"
                  >
                    <span className="flex items-center gap-2.5">
                      <span className="font-mono text-mono-xs text-light-primary font-semibold">{item.cmd}</span>
                      <span className="font-body text-body-md text-light-on-surface">{item.label}</span>
                    </span>
                    <span className="font-mono text-mono-xs text-light-on-surface-variant">{item.tag}</span>
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>

          <div
            className={cn(
              "rounded-2xl border border-light-outline-variant/60 dark:border-white/10 bg-light-surface-container-lowest/95 dark:bg-light-surface-container p-2.5 shadow-[0_6px_24px_-12px_rgba(59,82,73,0.18)] dark:shadow-[0_8px_24px_-14px_rgba(0,0,0,0.5)] transition-all duration-200 focus-within:border-light-primary focus-within:shadow-[0_10px_26px_-12px_rgba(59,82,73,0.28)]",
              isLoading && "border-light-primary/60",
              isRecording && "border-light-error/70"
            )}
          >
            {/* Top Context Strip */}
            <div className="px-2 pb-1 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-sm bg-light-surface-container-low border border-light-outline-variant/80 font-label text-label-sm text-light-on-surface">
                  <span className="w-1.5 h-1.5 rounded-sm bg-light-primary" />
                  <span>{activeSourcesCount} {activeSourcesCount > 1 ? "sources" : "source"}</span>
                </span>
                <span className="font-mono text-mono-xs text-light-on-surface-variant">
                  Tapez / pour /résumer ou /citer
                </span>
              </div>
            </div>

            {/* Textarea or Voice Visualizer */}
            {isRecording ? (
              <div className="flex flex-col items-center justify-center py-3">
                <div className="flex items-center gap-2 mb-2">
                  <span className="h-2 w-2 rounded-sm bg-light-error animate-pulse" />
                  <span className="font-mono text-body-md text-light-on-surface">{formatTime(recordTime)}</span>
                </div>
                <div className="w-full h-8 flex items-center justify-center gap-1 px-4">
                  {Array.from({ length: 28 }).map((_, i) => (
                    <span
                      key={i}
                      className="w-0.5 rounded-sm bg-light-primary/60 animate-pulse"
                      style={{
                        height: `${25 + ((i * 19) % 70)}%`,
                        animationDelay: `${i * 0.04}s`,
                      }}
                    />
                  ))}
                </div>
              </div>
            ) : (
              <textarea
                ref={textareaRef}
                rows={1}
                value={value}
                disabled={disabled || isLoading}
                onChange={(e) => {
                  const next = e.target.value;
                  onValueChange(next);
                  setSlashOpen(next === "/");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setSlashOpen(false);
                    setModelOpen(false);
                    setEffortOpen(false);
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                aria-label="Posez une question sur vos cours PDF"
                placeholder={placeholder}
                className="flex w-full min-h-[44px] max-h-[180px] resize-none overflow-y-auto whitespace-pre-wrap break-words workspace-scroll border-0 bg-transparent px-2.5 py-2 font-body text-body-lg text-light-on-surface placeholder:text-light-on-surface-variant focus:ring-0 focus:outline-none leading-relaxed"
              />
            )}

            {/* Bottom Actions Toolbar */}
            <div className="px-1 pt-1.5 mt-1 flex items-center justify-between gap-1.5 border-t border-light-outline-variant/50">
              <div className="flex items-center gap-1.5 flex-wrap">
                {/* Slash trigger */}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => setSlashOpen((v) => !v)}
                      aria-label="Commandes rapides"
                      className={cn(
                        "inline-flex items-center justify-center w-7 h-7 rounded-sm font-mono text-mono-xs font-medium transition-colors duration-state-change",
                        slashOpen
                          ? "bg-light-primary text-light-on-primary"
                          : "text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface"
                      )}
                    >
                      /
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>Commandes (/résumer, /citer)</TooltipContent>
                </Tooltip>

                {/* Web Search Toggle (only Web kept as requested) */}
                <button
                  type="button"
                  onClick={() => setShowWeb((v) => !v)}
                  className={cn(
                    "rounded-sm transition-all flex items-center gap-1.5 px-2.5 py-1 border h-8 font-label text-label-sm",
                    showWeb
                      ? "bg-light-primary/10 border-light-primary text-light-primary"
                      : "bg-transparent border-transparent text-light-on-surface-variant hover:bg-light-surface-container hover:text-light-on-surface"
                  )}
                >
                  <motion.span
                    animate={{ rotate: showWeb ? 360 : 0 }}
                    transition={{ type: "spring", stiffness: 260, damping: 24 }}
                    className="inline-flex"
                  >
                    <Globe className="w-4 h-4" />
                  </motion.span>
                  <span>Web</span>
                </button>

                <span className="h-4 w-px bg-light-outline-variant/70 mx-0.5" aria-hidden="true" />

                {/* Model Selector Popover */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setModelOpen((v) => !v);
                      setEffortOpen(false);
                      setSlashOpen(false);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm bg-light-surface-container-low hover:bg-light-surface-container border border-light-outline-variant/60 font-mono text-mono-xs text-light-on-surface transition-colors duration-state-change"
                  >
                    <Cpu className="w-3.5 h-3.5 text-light-primary" />
                    <span>{chatModel}</span>
                    <ChevronDown className="w-3.5 h-3.5 text-light-on-surface-variant" />
                  </button>

                  <AnimatePresence>
                    {modelOpen && (
                      <motion.div
                        key="model"
                        initial={{ opacity: 0, y: 6, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 4, scale: 0.96 }}
                        transition={{ duration: 0.14 }}
                        className="absolute bottom-full left-0 mb-2 w-56 rounded-sm soft-menu p-1.5 z-30"
                      >
                        <div className="px-2 py-1 font-mono text-mono-xs text-light-on-surface-variant">
                          Modèles disponibles
                        </div>
                        {availableModels.map((model) => (
                          <button
                            key={model}
                            type="button"
                            onClick={() => {
                              onModelChange(model);
                              setModelOpen(false);
                            }}
                            className={cn(
                              "w-full text-left px-2.5 py-1.5 rounded-sm font-mono text-mono-xs transition-colors",
                              chatModel === model
                                ? "bg-light-primary text-light-on-primary"
                                : "text-light-on-surface hover:bg-light-surface-container"
                            )}
                          >
                            {model}
                          </button>
                        ))}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {/* Reasoning Effort Selector */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setEffortOpen((v) => !v);
                      setModelOpen(false);
                      setSlashOpen(false);
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm bg-light-surface-container-low hover:bg-light-surface-container border border-light-outline-variant/60 font-label text-label-sm text-light-on-surface transition-colors duration-state-change"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-light-primary" />
                    <span>Effort : {effort}</span>
                    <ChevronDown className="w-3.5 h-3.5 text-light-on-surface-variant" />
                  </button>

                  <AnimatePresence>
                    {effortOpen && (
                      <motion.div
                        key="effort"
                        initial={{ opacity: 0, y: 6, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 4, scale: 0.96 }}
                        transition={{ duration: 0.14 }}
                        className="absolute bottom-full left-0 mb-2 w-44 rounded-sm soft-menu p-1 z-30"
                      >
                        {(["Rapide", "Équilibré", "Approfondi"] as ReasoningEffort[]).map((level) => (
                          <button
                            key={level}
                            type="button"
                            onClick={() => {
                              onEffortChange(level);
                              setEffortOpen(false);
                            }}
                            className={cn(
                              "w-full text-left px-2.5 py-1.5 rounded-sm font-label text-label-sm transition-colors",
                              effort === level
                                ? "bg-light-primary text-light-on-primary"
                                : "text-light-on-surface hover:bg-light-surface-container"
                            )}
                          >
                            {level}
                          </button>
                        ))}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>

              {/* Send / Stop / Voice Button */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={isLoading ? "Arrêter la génération" : isRecording ? "Arrêter la dictée" : hasContent ? "Envoyer la question" : "Dicter"}
                    disabled={disabled || dictating}
                    onClick={() => {
                      if (isLoading && onStop) {
                        onStop();
                      } else if (isRecording) {
                        void finishDictation();
                      } else if (hasContent) {
                        handleSubmit();
                      } else {
                        void startCapture();
                      }
                    }}
                    className={cn(
                      "inline-flex items-center justify-center w-8 h-8 rounded-sm transition-all duration-150 shrink-0",
                      isRecording
                        ? "bg-light-error/15 text-light-error hover:bg-light-error/25"
                        : hasContent
                          ? "bg-light-primary text-light-on-primary hover:bg-light-primary-container active:scale-95"
                          : "bg-light-surface-container text-light-on-surface-variant hover:bg-light-surface-container-high hover:text-light-on-surface"
                    )}
                  >
                    {isLoading ? (
                      <Square className="w-4 h-4 fill-current animate-pulse" />
                    ) : isRecording ? (
                      <StopCircle className="w-4 h-4" />
                    ) : hasContent ? (
                      <ArrowUp className="w-4 h-4" />
                    ) : (
                      <Mic className="w-4 h-4" />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {isLoading
                    ? "Arrêter la génération"
                    : dictating
                      ? "Transcription…"
                      : isRecording
                        ? "Arrêter la dictée"
                        : hasContent
                          ? "Envoyer (Entrée)"
                          : whisperAvailable
                            ? "Dicter (Whisper local)"
                            : "Dictée indisponible (Whisper absent)"}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>
        </div>
    );
  }
);
PromptInputBox.displayName = "PromptInputBox";

function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };
  writeString(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
