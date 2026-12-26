import { useState } from 'preact/hooks';
import type { AppError, FollowupTurn } from '../../shared/contracts';

interface FollowupBoxProps {
  hint: string;
  placeholder: string;
  followups: FollowupTurn[];
  busy: boolean;
  error?: AppError | null;
  onAsk: (question: string) => Promise<boolean>;
}

export function FollowupBox({
  hint,
  placeholder,
  followups,
  busy,
  error,
  onAsk,
}: FollowupBoxProps) {
  const [question, setQuestion] = useState('');

  const handleSubmit = async () => {
    const trimmed = question.trim();
    if (!trimmed || busy) return;
    const ok = await onAsk(trimmed);
    if (ok !== false) {
      setQuestion('');
    }
  };

  return (
    <div class="card tight">
      <form
        class="row"
        aria-label={hint}
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        <input
          type="text"
          aria-label="输入追问内容"
          style="flex:1;min-width:0;"
          placeholder={placeholder}
          value={question}
          onInput={(e) => setQuestion((e.target as HTMLInputElement).value)}
        />
        <button type="submit" class="btn sm" disabled={busy || !question.trim()}>
          {busy ? '思考中...' : '追问'}
        </button>
      </form>
      {error && (
        <div class="banner err" style="margin-top:6px;">
          [{error.code}] {error.message}
        </div>
      )}
      {followups.length > 0 && (
        <div class="followup-list">
          {followups.map((turn, i) => (
            <div class={`bubble ${turn.role}`} key={`${turn.role}-${i}`}>
              {turn.content}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
