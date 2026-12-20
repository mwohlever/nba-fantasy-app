"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { assistantSuggestions, type AssistantPageContext, type AssistantPanelContext, type AssistantReply } from "@/lib/bracket/assistant/presentation";

export type AssistantTransport = {
  context: (page: AssistantPageContext, signal: AbortSignal) => Promise<AssistantPanelContext>;
  send: (page: AssistantPageContext, question: string, continuation: string | undefined, signal: AbortSignal) => Promise<AssistantReply>;
};
export class AssistantError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
async function jsonResponse<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new AssistantError(typeof body?.message === "string" ? body.message : "Ask the Bracket is temporarily unavailable.", response.status);
  return body as T;
}
const transport: AssistantTransport = {
  context: (page, signal) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(page.selection)) if (value !== undefined) params.set(key, String(value));
    return fetch(`/api/bracket-challenge/contests/${encodeURIComponent(page.contestId)}/ask?${params}`, { cache: "no-store", signal }).then(jsonResponse<AssistantPanelContext>);
  },
  send: (page, question, continuation, signal) => fetch(`/api/bracket-challenge/contests/${encodeURIComponent(page.contestId)}/ask`, {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", signal,
    body: JSON.stringify({ requestId: crypto.randomUUID(), question, continuation, context: page.selection, page: page.page }),
  }).then(jsonResponse<AssistantReply>),
};

type ProviderValue = { available: boolean; register: (page: AssistantPageContext) => void; open: (trigger: HTMLElement) => void };
const Context = createContext<ProviderValue | null>(null);

export function useRegisterAskBracketPage(page: AssistantPageContext | null) {
  const register = useContext(Context)?.register;
  const serialized = page ? JSON.stringify(page) : null;
  useEffect(() => {
    if (register && serialized) register(JSON.parse(serialized) as AssistantPageContext);
  }, [register, serialized]);
}

export function AskBracketIcon({ className = "h-5 w-5" }: { className?: string }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20.5 11.3a8.5 8.5 0 0 1-8.8 8.2 9.4 9.4 0 0 1-3.4-.6L4 20l1.1-3.9a7.8 7.8 0 0 1-1.6-4.8A8.5 8.5 0 0 1 12 3.1a8.5 8.5 0 0 1 8.5 8.2Z"/>
    <path d="M9.6 8.7a2.5 2.5 0 1 1 3.6 2.2c-.9.5-1.2 1-1.2 1.9M12 15.8h.01"/>
  </svg>;
}

export function AskBracketButton({ compact = false, contextual = false, showCompactLabel = false }: { compact?: boolean; contextual?: boolean; showCompactLabel?: boolean }) {
  const assistant = useContext(Context);
  if (!assistant?.available) return null;
  return <button type="button" aria-haspopup="dialog" aria-label={contextual ? "Ask about this game" : "Ask the Bracket"} title="Ask the Bracket"
    onClick={(event) => assistant.open(event.currentTarget)}
    className={`ask-bracket-trigger inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl px-2.5 text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 ${contextual ? "ask-bracket-context-trigger" : ""}`}>
    <AskBracketIcon />{compact && showCompactLabel ? <span className="hidden min-[360px]:inline text-xs">Ask</span> : !compact ? <span className={contextual ? "text-xs" : "hidden lg:inline"}>{contextual ? "Ask about this game" : "Ask the Bracket"}</span> : null}
  </button>;
}

export function useAskBracketAvailable() { return useContext(Context)?.available ?? false; }

/** Persistent across contest pages via the bracket segment layout. A different
 * Group or contest remounts the session; a different page or selection doesn't. */
export function AskBracketProvider({ children, activeGroupId, identityScope, expectedContestId, page: isolatedPage, source = transport, onLink, simulator = false, genuinePreview = false }: {
  children: ReactNode; activeGroupId?: string; identityScope?: string; expectedContestId?: string; page?: AssistantPageContext | null;
  source?: AssistantTransport; onLink?: (href: string) => void; simulator?: boolean; genuinePreview?: boolean;
}) {
  const [registered, setRegistered] = useState<AssistantPageContext | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const register = useCallback((page: AssistantPageContext) => {
    setRegistered((previous) => JSON.stringify(previous) === JSON.stringify(page) ? previous : page);
  }, []);
  const candidate = isolatedPage === undefined ? registered : isolatedPage;
  const page = candidate && candidate.groupId === activeGroupId && (!expectedContestId || candidate.contestId === expectedContestId) ? candidate : null;
  const scope = page ? JSON.stringify([page.groupId, identityScope ?? "", page.contestId]) : null;
  useEffect(() => {
    if (opened && opened !== scope) queueMicrotask(() => setOpened((previous) => previous === opened ? null : previous));
  }, [opened, scope]);
  const open = useCallback((trigger: HTMLElement) => {
    if (!scope) return;
    triggerRef.current = trigger;
    setOpened(scope);
  }, [scope]);
  const close = useCallback(() => {
    setOpened(null);
    requestAnimationFrame(() => { if (triggerRef.current?.isConnected) triggerRef.current.focus({ preventScroll: true }); });
  }, []);
  const value = useMemo(() => ({ available: Boolean(page), register, open }), [page, register, open]);
  return <Context.Provider value={value}>
    {children}
    {page && scope && <AssistantSession key={scope} page={page} open={opened === scope} close={close} source={source} onLink={onLink} simulator={simulator} genuinePreview={genuinePreview} />}
  </Context.Provider>;
}

type Message = { role: "user" | "assistant"; text: string; links?: AssistantReply["links"]; error?: boolean };
const lifetime = 20 * 60 * 1000;
const idleSession = () => ({ messages: [] as Message[], continuation: undefined as string | undefined, updatedAt: 0, privacyKey: "" });
function AssistantSession({ page, open, close, source, onLink, simulator, genuinePreview }: {
  page: AssistantPageContext; open: boolean; close: () => void; source: AssistantTransport; onLink?: (href: string) => void; simulator: boolean; genuinePreview: boolean;
}) {
  const [session, setSession] = useState(idleSession);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [context, setContext] = useState<AssistantPanelContext | null>(null);
  const [contextError, setContextError] = useState("");
  const [checking, setChecking] = useState(false);
  const [contextPageKey, setContextPageKey] = useState("");
  const [retry, setRetry] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<AbortController | null>(null);
  const interrupted = useRef(false);
  const pageKey = JSON.stringify(page);
  const currentPage = useMemo(() => JSON.parse(pageKey) as AssistantPageContext, [pageKey]);

  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const viewport = window.visualViewport;
    const resize = () => {
      element.style.setProperty("--ask-visible-height", `${viewport?.height ?? window.innerHeight}px`);
      element.style.setProperty("--ask-keyboard-offset", `${Math.max(0, window.innerHeight - ((viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight)))}px`);
      if (document.activeElement === input.current && messages.current) messages.current.scrollTop = messages.current.scrollHeight;
    };
    resize();
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    return () => {
      if (element.open) element.close();
      document.body.style.overflow = previousOverflow;
      viewport?.removeEventListener("resize", resize);
      viewport?.removeEventListener("scroll", resize);
    };
  }, [open]);

  useEffect(() => {
    if (!open) { queueMicrotask(() => setContext(null)); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort("timeout"), 15000);
    void Promise.resolve().then(() => {
      if (controller.signal.aborted) return;
      setChecking(true); setContextError(""); setContext(null);
      return source.context(currentPage, controller.signal).then((next) => {
        if (controller.signal.aborted || next.contestId !== currentPage.contestId || next.groupId !== currentPage.groupId) return;
        setSession((previous) => previous.privacyKey && previous.privacyKey !== next.privacyKey || previous.updatedAt && Date.now() - previous.updatedAt >= lifetime
          ? { ...idleSession(), privacyKey: next.privacyKey } : { ...previous, privacyKey: next.privacyKey });
        setContext(next); setContextPageKey(pageKey);
      }).catch((error: unknown) => {
        if (controller.signal.aborted && controller.signal.reason !== "timeout") return;
        if (error instanceof AssistantError && (error.status === 401 || error.status === 404)) setSession(idleSession());
        setContextError(controller.signal.reason === "timeout" ? "Checking the bracket took too long. Try again." : error instanceof AssistantError ? error.message : "Unable to load your bracket right now.");
      }).finally(() => {
        if (!controller.signal.aborted || controller.signal.reason === "timeout") setChecking(false);
      });
    });
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, currentPage, pageKey, source, retry]);

  // Closing the sheet preserves a pending answer. Changing page context
  // cancels the old request so a response about another game can't slip in.
  useEffect(() => {
    // This effect also runs when the same contest gets a different page context.
    if (!pending.current) queueMicrotask(() => {
      setLoading(false);
      if (interrupted.current) {
        interrupted.current = false;
        setSession((previous) => ({ ...previous, messages: [...previous.messages, { role: "assistant", text: "The question was interrupted when you changed pages. You can ask it again.", error: true }] }));
      }
    });
    return () => {
      if (pending.current) interrupted.current = true;
      pending.current?.abort("navigation");
      pending.current = null;
    };
  }, [pageKey, source]);
  useEffect(() => {
    if (!session.updatedAt) return;
    const timer = setTimeout(() => { pending.current?.abort("expired"); pending.current = null; setLoading(false); setSession(idleSession()); }, Math.max(0, session.updatedAt + lifetime - Date.now()));
    return () => clearTimeout(timer);
  }, [session.updatedAt]);
  useEffect(() => {
    if (open && messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [open, session.messages, loading, checking]);

  function reset() {
    pending.current?.abort("reset"); pending.current = null;
    setLoading(false); setSession({ ...idleSession(), privacyKey: context?.privacyKey ?? "" }); setDraft("");
  }

  async function send(value: string) {
    const question = value.trim().slice(0, 600);
    if (!question || !context || contextPageKey !== pageKey || checking || context.scope === "snapshots_pending" || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const expired = session.updatedAt > 0 && Date.now() - session.updatedAt >= lifetime;
    setDraft(""); setLoading(true);
    setSession((previous) => ({
      ...(expired ? { ...idleSession(), privacyKey: context.privacyKey } : previous),
      messages: [...(expired ? [] : previous.messages), { role: "user", text: question }], updatedAt: Date.now(),
    }));
    const timer = setTimeout(() => controller.abort("timeout"), 31000);
    try {
      const reply = await source.send(currentPage, question, expired ? undefined : session.continuation, controller.signal);
      if (controller.signal.aborted || pending.current !== controller) return;
      if (reply.privacyKey && context.privacyKey !== reply.privacyKey) { setContext(null); setRetry((value) => value + 1); }
      setSession((previous) => ({
        messages: [...(reply.privacyKey && previous.privacyKey !== reply.privacyKey ? [{ role: "user" as const, text: question }] : previous.messages),
          { role: "assistant", text: reply.answer, links: reply.links }],
        continuation: reply.continuation, privacyKey: reply.privacyKey ?? previous.privacyKey, updatedAt: Date.now(),
      }));
    } catch (error) {
      if (pending.current !== controller || controller.signal.aborted && controller.signal.reason !== "timeout") return;
      const text = controller.signal.reason === "timeout" ? "That took longer than expected. Please try again."
        : error instanceof AssistantError ? error.message : "Ask the Bracket is temporarily unavailable. Please try again.";
      if (error instanceof AssistantError && (error.status === 401 || error.status === 404)) { setContext(null); setContextError(text); }
      setSession((previous) => ({ ...previous, messages: error instanceof AssistantError && (error.status === 401 || error.status === 404)
        ? [{ role: "assistant", text, error: true }] : [...previous.messages, { role: "assistant", text, error: true }],
        ...(error instanceof AssistantError && (error.status === 401 || error.status === 404) ? { continuation: undefined } : {}) }));
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) { pending.current = null; setLoading(false); }
    }
  }

  const suggestions = context ? assistantSuggestions(page.page, context) : [];
  const activeContext = contextPageKey === pageKey ? context : null;
  const ready = Boolean(activeContext && !checking && activeContext.scope !== "snapshots_pending");
  return <dialog ref={dialog} aria-label="Ask the Bracket" aria-labelledby="ask-bracket-title" className="ask-bracket-dialog"
    onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === dialog.current) close(); }}>
    <div className="ask-bracket-sheet">
      <header className="flex shrink-0 items-start gap-2 border-b border-slate-700/60 px-3 py-3 sm:px-4 sm:py-4">
        <span className="ask-bracket-brand flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"><AskBracketIcon className="h-6 w-6"/></span>
        <div className="min-w-0 flex-1">
          <h2 id="ask-bracket-title" className="text-base font-bold tracking-tight">Ask the Bracket</h2>
          <p className="mt-0.5 text-xs leading-snug ask-bracket-muted">{activeContext ? `${activeContext.groupName} · ${activeContext.competitionName}` : "Bracket Challenge"}</p>
        </div>
        <button type="button" aria-label="Start new conversation" title="Start new conversation" onClick={reset} className="ask-bracket-icon-button">
          <svg aria-hidden="true" className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14"/></svg>
        </button>
        <button type="button" aria-label="Close Ask the Bracket" title="Close" onClick={close} className="ask-bracket-icon-button" autoFocus>
          <svg aria-hidden="true" className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </header>
      {activeContext && <div className="flex shrink-0 flex-wrap gap-1.5 px-4 pt-3 text-[11px]">
        {activeContext.viewedName && <span className="ask-bracket-chip">Viewing {activeContext.viewedIsOwner && activeContext.ownCount === 1 ? "your bracket" : activeContext.viewedName}</span>}
        {page.page === "game" && activeContext.gameLabel && <span className="ask-bracket-chip">{activeContext.gameLabel}</span>}
        {activeContext.scope === "authorized_personal" && <span className="ask-bracket-chip">Your authorized brackets only</span>}
      </div>}
      <div ref={messages} role="log" aria-live="polite" aria-relevant="additions text" className="ask-bracket-messages min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4">
        {(checking || !activeContext && !contextError) ? <p role="status" className="text-sm ask-bracket-muted">Checking your challenge…</p> : contextError ? <div role="alert" className="ask-bracket-error rounded-xl p-3 text-sm"><p>{contextError}</p><button type="button" className="mt-2 min-h-11 font-semibold text-sky-400" onClick={() => setRetry((value) => value + 1)}>Try again</button></div> : context?.scope === "snapshots_pending" ? <p className="text-sm ask-bracket-muted">Group brackets are still being prepared. Ask the Bracket will be available shortly.</p> : <>
          {!session.messages.length && <div className="space-y-4">
            <div className="space-y-1"><h3 className="text-lg font-bold">What’s on your mind?</h3><p className="text-sm leading-relaxed ask-bracket-muted">Ask about picks, rooting interests or your competition outlook.</p></div>
            {suggestions.length > 0 && <div className="space-y-2" aria-label="Suggested questions">{suggestions.map((question) => <button type="button" key={question} onClick={() => void send(question)} className="ask-bracket-suggestion flex min-h-11 w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium"><span>{question}</span><span aria-hidden="true" className="text-sky-400">↗</span></button>)}</div>}
          </div>}
          {session.messages.map((message, index) => <div key={index} className={`flex ${message.role === "user" ? "justify-end" : "items-start gap-2"}`}>
            {message.role === "assistant" && <span className="ask-bracket-brand mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"><AskBracketIcon className="h-4 w-4"/></span>}
            <div className={`min-w-0 max-w-[90%] break-words rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${message.role === "user" ? "ask-bracket-user" : message.error ? "ask-bracket-error" : "ask-bracket-answer"}`}>
              <p className="whitespace-pre-wrap"><span className="sr-only">{message.role === "user" ? "You: " : "Ask the Bracket: "}</span>{message.role === "assistant" ? message.text.split(/(\*\*[^*\n]+\*\*|[<>]?\d+(?:\.\d+)?%)/g).map((part, i) => i % 2 ? <strong key={i} className="font-semibold">{part.startsWith("**") && part.endsWith("**") ? part.slice(2, -2) : part}</strong> : part) : message.text}</p>
              {!!message.links?.length && <div className="mt-3 flex flex-wrap gap-2">{message.links.map((link, i) => <a key={i} href={link.href} className="ask-bracket-link" onClick={(event) => {
                close();
                if (onLink && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
                  event.preventDefault(); onLink(link.href);
                }
              }}>{link.label} ↗</a>)}</div>}
            </div>
          </div>)}
          {loading && <div role="status" className="flex items-center gap-2 text-sm ask-bracket-muted"><span className="ask-bracket-brand flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"><AskBracketIcon className="h-4 w-4"/></span><span className="animate-pulse">Checking the brackets…</span></div>}
        </>}
      </div>
      <form className="ask-bracket-composer shrink-0 border-t border-slate-700/60 px-4 pt-3" onSubmit={(event) => { event.preventDefault(); void send(draft); }}>
        <div className="ask-bracket-input flex items-end gap-2 rounded-2xl p-1.5">
          <textarea ref={input} aria-label="Ask a question" rows={1} maxLength={600} placeholder="Ask about the bracket…" value={draft} onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(draft); } }}
            disabled={!ready} className="max-h-28 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-3 text-base outline-none placeholder:text-slate-500 disabled:opacity-60"/>
          <button type="submit" aria-label="Send question" disabled={!ready || loading || !draft.trim()} className="ask-bracket-send flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-sky-500 text-slate-950 disabled:opacity-40">
            <svg aria-hidden="true" className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5m-6 6 6-6 6 6"/></svg>
          </button>
        </div>
        <p className="mt-2 text-center text-[10px] ask-bracket-muted">{simulator ? genuinePreview ? "Fictional simulator · real AI usage" : "Fictional simulator · no AI charges" : "Estimates use the latest available official bracket data."}</p>
      </form>
    </div>
  </dialog>;
}
