import { projectOfKey } from '@jidoka/core/ticket-keys';

/** Light per-person conveniences (last repository, filters). Storage can be empty or throw, so nothing depends on it. */
export const getPref = (k: string): string | undefined => { try { return localStorage.getItem(`jidoka.${k}`) ?? undefined; } catch { return undefined; } };
export const setPref = (k: string, v: string) => { try { localStorage.setItem(`jidoka.${k}`, v); } catch { /* not persisted */ } };

/** Where a work item came from: "owner/name" for "owner/name#12", the project for a Jira key like "DEMO-12". */
export const repoOf = (ticketKey: string | undefined): string | undefined => /^([\w.-]+\/[\w.-]+)#\d+$/.exec(ticketKey ?? '')?.[1] ?? projectOfKey(ticketKey ?? '');
