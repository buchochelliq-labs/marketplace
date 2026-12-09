"use client";

import { useActionState, useState, useTransition } from "react";
import type { ActionResult } from "../actions";
import { markHelpful, star, vote, watch } from "../actions";

function useAction() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<ActionResult>) => start(async () => {
    const r = await fn();
    setError(r.ok ? null : r.error);
  });
  return { pending, error, run };
}

function SignInHint({ show }: { show: boolean }) {
  return show ? <a href="/login" className="link text-xs">Sign in to do this</a> : null;
}

export function ToolActions(props: { toolId: string; path: string; signedIn: boolean; vote: number; starred: boolean; watching: boolean;
  score: number; stars: number; watchers: number }) {
  const { pending, error, run } = useAction();
  const [needSignIn, setNeedSignIn] = useState(false);
  const guard = (fn: () => Promise<ActionResult>) => () => (props.signedIn ? run(fn) : setNeedSignIn(true));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex overflow-hidden rounded-lg border border-line">
        <button className="btn rounded-none border-0" aria-pressed={props.vote === 1} disabled={pending} aria-label="Up vote"
          onClick={guard(() => vote(props.toolId, props.vote === 1 ? 0 : 1, props.path))}>▲</button>
        <span className="grid min-w-10 place-items-center bg-surface px-2 text-sm font-semibold" aria-label="score">{props.score}</span>
        <button className="btn rounded-none border-0" aria-pressed={props.vote === -1} disabled={pending} aria-label="Down vote"
          onClick={guard(() => vote(props.toolId, props.vote === -1 ? 0 : -1, props.path))}>▼</button>
      </div>
      <button className="btn" aria-pressed={props.starred} disabled={pending} onClick={guard(() => star(props.toolId, !props.starred, props.path))}>
        {props.starred ? "★ Starred" : "☆ Star"} <span className="text-muted">{props.stars}</span>
      </button>
      <button className="btn" aria-pressed={props.watching} disabled={pending} title="Get notified of new versions, reviews and removals"
        onClick={guard(() => watch({ toolId: props.toolId }, !props.watching, props.path))}>
        {props.watching ? "👁 Watching" : "👁 Watch"} <span className="text-muted">{props.watchers}</span>
      </button>
      <SignInHint show={needSignIn} />
      {error && <span role="alert" className="text-xs text-bad">{error}</span>}
    </div>
  );
}

export function WatchNamespace({ namespace, watching, signedIn, path }: { namespace: string; watching: boolean; signedIn: boolean; path: string }) {
  const { pending, error, run } = useAction();
  const [needSignIn, setNeedSignIn] = useState(false);
  return (
    <span className="inline-flex items-center gap-2">
      <button className="btn" aria-pressed={watching} disabled={pending}
        onClick={() => (signedIn ? run(() => watch({ namespace }, !watching, path)) : setNeedSignIn(true))}>
        {watching ? "👁 Watching" : "👁 Watch"}
      </button>
      <SignInHint show={needSignIn} />
      {error && <span role="alert" className="text-xs text-bad">{error}</span>}
    </span>
  );
}

export function HelpfulButton({ reviewId, marked, count, path, disabled }: { reviewId: string; marked: boolean; count: number; path: string; disabled?: boolean }) {
  const { pending, error, run } = useAction();
  return (
    <span className="inline-flex items-center gap-2">
      <button className="btn px-2 py-0.5 text-xs" aria-pressed={marked} disabled={pending || disabled}
        onClick={() => run(() => markHelpful(reviewId, !marked, path))}>👍 Helpful · {count}</button>
      {error && <span role="alert" className="text-xs text-bad">{error}</span>}
    </span>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button className="btn px-2 py-1 text-xs" onClick={async () => {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    }}>{done ? "Copied" : label}</button>
  );
}

export function ShareMenu({ url, title }: { url: string; title: string }) {
  const [open, setOpen] = useState(false);
  const enc = encodeURIComponent;
  const links = [
    ["Bluesky", `https://bsky.app/intent/compose?text=${enc(`${title} ${url}`)}`],
    ["X", `https://x.com/intent/post?text=${enc(title)}&url=${enc(url)}`],
    ["LinkedIn", `https://www.linkedin.com/sharing/share-offsite/?url=${enc(url)}`],
    ["Mastodon", `https://mastodonshare.com/?text=${enc(title)}&url=${enc(url)}`],
  ];
  return (
    <div className="relative">
      <button className="btn" aria-expanded={open} onClick={async () => {
        if (typeof navigator !== "undefined" && "share" in navigator && window.matchMedia("(pointer: coarse)").matches) {
          await navigator.share({ title, url }).catch(() => {});
          return;
        }
        setOpen(!open);
      }}>↗ Share</button>
      {open && (
        <div className="card absolute right-0 z-10 mt-2 w-56 p-2 text-sm shadow-lg">
          <button className="w-full rounded px-2 py-1.5 text-left hover:bg-surface-2" onClick={() => navigator.clipboard.writeText(url).then(() => setOpen(false))}>Copy link</button>
          {links.map(([name, href]) => (
            <a key={name} href={href} target="_blank" rel="noopener noreferrer" className="block rounded px-2 py-1.5 hover:bg-surface-2">Share on {name}</a>
          ))}
        </div>
      )}
    </div>
  );
}

export function ActionForm({ action, children, className, success }: {
  action: (prev: ActionResult | null, form: FormData) => Promise<ActionResult>;
  children: React.ReactNode; className?: string; success?: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form action={formAction} className={className}>
      <fieldset disabled={pending} className="contents">{children}</fieldset>
      {state && !state.ok && <p role="alert" className="mt-2 text-sm text-bad">{state.error}</p>}
      {state?.ok && success && <p role="status" className="mt-2 text-sm text-good">{success}</p>}
    </form>
  );
}

export function RatingInput({ name = "rating", initial = 0 }: { name?: string; initial?: number }) {
  const [value, setValue] = useState(initial);
  const [hover, setHover] = useState(0);
  return (
    <div className="flex items-center gap-1" role="radiogroup" aria-label="Rating">
      <input type="hidden" name={name} value={value} />
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} star${n > 1 ? "s" : ""}`}
          className={`text-2xl leading-none ${(hover || value) >= n ? "text-star" : "text-line"}`}
          onMouseEnter={() => setHover(n)} onMouseLeave={() => setHover(0)} onClick={() => setValue(n)}>★</button>
      ))}
    </div>
  );
}

/** A <details> whose open state survives server re-renders (so a form's result stays visible). */
export function Disclosure({ summary, initiallyOpen, className, children }: { summary: React.ReactNode; initiallyOpen: boolean; className?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <details className={className} open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer font-medium">{summary}</summary>
      {children}
    </details>
  );
}
