import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';

/** Opens in the system browser; the app's own page never navigates away. */
export function Link({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">{children}<ExternalLink className="size-3" /></a>;
}
