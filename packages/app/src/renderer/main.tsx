import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<StrictMode>
  {window.jidoka ? <App /> : <p className="p-6 text-sm text-muted-foreground">Jidoka runs in its own window, not in a browser. Start it with <code className="font-mono">npm run dev -w @jidoka/app</code>.</p>}
</StrictMode>);
