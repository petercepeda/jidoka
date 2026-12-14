import {
  PROSE_DISALLOWED_TOOLS, classifyOutcome, closingResult, isReadOnly, parseStream, transcriptFacts,
  type AgentHandle, type AgentResult, type AgentRunner, type AgentStart, type StreamEvent,
} from '@jidoka/core';

export interface Proc {
  onStdout(cb: (chunk: string) => void): void;
  writeStdin(text: string): void;
  kill(): void;
  exited: Promise<{ code: number | null; signalled: boolean }>;
}
export type Spawn = (bin: string, args: string[], opts: { cwd: string }) => Proc;
export interface StreamSink { append(path: string, text: string): void }

export function buildArgs(s: AgentStart): string[] {
  const a = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', s.permissionMode];
  if (s.model) a.push('--model', s.model);
  if (s.maxTurns) a.push('--max-turns', String(s.maxTurns));
  if (s.resumeSessionId) a.push('--resume', s.resumeSessionId);
  if (isReadOnly(s.kind)) a.push('--disallowedTools', PROSE_DISALLOWED_TOOLS.join(' '));
  return a; // the prompt goes in on stdin: no argv length limit, and it does not show in process listings
}

/** Runs the agent program as a child process, persisting its raw event stream as it arrives (A1). */
export class CliAgentRunner implements AgentRunner {
  constructor(private readonly bin: string, private readonly spawn: Spawn, private readonly sink: StreamSink) {}

  start(s: AgentStart): AgentHandle {
    const events: StreamEvent[] = [];
    let proc: Proc | undefined;
    let stopped = false;
    const done = (async (): Promise<AgentResult> => {
      try {
        proc = this.spawn(this.bin, buildArgs(s), { cwd: s.cwd });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { outcome: { status: 'failed', reason: 'error', resumable: false }, signalled: false, events, startError: msg };
      }
      let buf = '';
      const take = (line: string) => {
        if (!line.trim()) return;
        this.sink.append(s.streamPath, line + '\n');
        const [ev] = parseStream(line);
        if (ev) { events.push(ev); s.onEvent?.(ev); }
      };
      proc.onStdout((chunk) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) { take(buf.slice(0, i)); buf = buf.slice(i + 1); }
      });
      proc.writeStdin(s.prompt);
      const exit = await proc.exited;
      take(buf); // a final line with no newline still counts
      const signalled = exit.signalled || stopped;
      const outcome = classifyOutcome({ ...(exit.code !== null ? { exitCode: exit.code } : {}), signalled, events });
      const result = closingResult(events);
      const facts = transcriptFacts(events);
      return {
        outcome, signalled, events,
        ...(exit.code !== null ? { exitCode: exit.code } : {}),
        ...(result ? { finalMessage: result.text } : {}),
        ...(facts.sessionId ? { sessionId: facts.sessionId } : {}),
        ...(facts.cwd ? { effectiveCwd: facts.cwd } : {}),
      };
    })();
    return { done, stop: () => { stopped = true; proc?.kill(); } };
  }
}
