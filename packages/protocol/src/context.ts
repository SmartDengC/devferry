import type {SelectionContext} from "./chat";

export const MAX_CONTEXT_ITEMS=8;
export const MAX_CONTEXT_BYTES=128*1024;

export class ContextLimitError extends Error {
  constructor(){super("Context limit reached");}
}

export function normalizeContext(item:SelectionContext):SelectionContext {
  return {
    path:item.path,
    text:item.text,
    ...(item.language!==undefined?{language:item.language}:{})
  };
}

export function sameContext(a:SelectionContext,b:SelectionContext):boolean {
  return a.path===b.path&&a.text===b.text&&a.language===b.language;
}

export function contextByteLength(items:readonly SelectionContext[]):number {
  return new TextEncoder().encode(JSON.stringify(items)).length;
}

/** The complete batch fits, or the existing snapshots are left untouched. */
export function mergeContexts(previous:readonly SelectionContext[],incoming:readonly SelectionContext[]):SelectionContext[] {
  const next=[...previous];
  for(const raw of incoming){
    const item=normalizeContext(raw);
    if(next.some(existing=>sameContext(existing,item)))continue;
    if(next.length===MAX_CONTEXT_ITEMS)throw new ContextLimitError();
    next.push(item);
  }
  if(contextByteLength(next)>MAX_CONTEXT_BYTES)throw new ContextLimitError();
  return next;
}
