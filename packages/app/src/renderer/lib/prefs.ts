/** Light per-person conveniences (last repository, filters). Storage can be empty or throw, so nothing depends on it. */
export const getPref = (k: string): string | undefined => { try { return localStorage.getItem(`jidoka.${k}`) ?? undefined; } catch { return undefined; } };
export const setPref = (k: string, v: string) => { try { localStorage.setItem(`jidoka.${k}`, v); } catch { /* not persisted */ } };

/** "owner/name" from a work item's ticket key like "owner/name#12". Sample items have none. */
export const repoOf = (ticketKey: string | undefined): string | undefined => /^([\w.-]+\/[\w.-]+)#\d+$/.exec(ticketKey ?? '')?.[1];
