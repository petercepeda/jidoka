import type { Question } from '@jidoka/core/runs';

/** The choices a proposal leaves to the person (F7). Each can be skipped, and clicking the chosen one again clears it. */
export function Choices({ questions, picked, onPick }: { questions: Question[]; picked: Record<string, string>; onPick: (next: Record<string, string>) => void }) {
  return questions.map((q) => (
    <fieldset key={q.question} className="text-sm">
      <legend className="font-medium">{q.question}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {q.options.map((o) => {
          const on = picked[q.question] === o.label;
          const { [q.question]: _, ...rest } = picked;
          return (
            <button key={o.label} type="button" aria-pressed={on} onClick={() => onPick(on ? rest : { ...rest, [q.question]: o.label })}
              className={`max-w-full rounded-lg border px-3 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-primary ${on ? 'border-primary bg-primary/10' : 'border-border hover:bg-accent'}`}>
              {o.label}{o.recommended && <span className="text-xs text-muted-foreground"> · recommended</span>}
              {o.detail && <span className="block text-xs text-muted-foreground">{o.detail}</span>}
            </button>
          );
        })}
      </div>
    </fieldset>
  ));
}

export const decisionsOf = (questions: Question[], picked: Record<string, string>) => questions.flatMap((q) => (picked[q.question] ? [{ question: q.question, choice: picked[q.question]! }] : []));
