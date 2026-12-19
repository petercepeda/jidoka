import type { JidokaApi } from '../../shared/api';

declare global { interface Window { jidoka?: JidokaApi } }

/** The bridge the preload puts on the page. Only Electron has it, so main.tsx does not start the app without it. */
export const api = window.jidoka as JidokaApi;
