import { useState } from 'preact/hooks';
import type { FollowupTurn } from '../../shared/contracts';

interface FollowupBoxProps {
  hint: string;
  placeholder: string;
  followups: FollowupTurn[];
  busy: boolean;
  onAsk: (question: string) => void;
}

export function FollowupBox({ hint, placeholder, followups, busy, onAsk }: FollowupBoxProps) {
  const [question, setQuestion] = useState('');

  return (
    <div class="card">
      <div class="muted" style="margin-bottom:6px;">
        {hint}
      </div>
      <form
        class="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!question.trim() || busy) return;
          onAsk(question);
          setQuestion('');
        }}
      >
        <input
          type="text"
          style="flex:1;"
          placeholder={placeholder}
          value={question}
          onInput={(e) => setQuestion((e.target as HTMLInputElement).value)}
        />
        <button type="submit" class="btn sm" disabled={busy || !question.trim()}>
          {busy ? '思考中...' : '追问'}
        </button>
      </form>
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
