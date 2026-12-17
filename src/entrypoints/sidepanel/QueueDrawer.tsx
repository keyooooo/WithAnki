import { useState } from 'preact/hooks';
import type { QueueItem, Result, RuntimeMessage } from '../../shared/contracts';

interface QueueDrawerProps {
  items: QueueItem[];
  onClose: () => void;
  sendMsg: <T>(msg: RuntimeMessage) => Promise<Result<T>>;
}

export function QueueDrawer({ items, onClose, sendMsg }: QueueDrawerProps) {
  const [syncing, setSyncing] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'err'; text: string } | null>(null);

  const handleSyncAll = async () => {
    setSyncing(true);
    setFeedback(null);
    const res = await sendMsg<{
      synced: number;
      duplicates: number;
      failed: number;
      remaining: number;
    }>({ type: 'SYNC_OFFLINE_QUEUE' });
    setSyncing(false);
    if (res.ok) {
      setFeedback({
        kind: 'info',
        text: `同步完成：成功 ${res.data.synced}，重复跳过 ${res.data.duplicates}，失败 ${res.data.failed}，剩余 ${res.data.remaining}。`,
      });
    } else {
      setFeedback({ kind: 'err', text: `同步失败 [${res.error.code}]：${res.error.message}` });
    }
  };

  const handleRemove = async (id: string) => {
    const res = await sendMsg({ type: 'REMOVE_QUEUE_ITEM', payload: { id } });
    if (!res.ok) {
      setFeedback({ kind: 'err', text: `删除失败 [${res.error.code}]：${res.error.message}` });
    }
  };

  const handleClear = async () => {
    const res = await sendMsg({ type: 'CLEAR_QUEUE' });
    if (!res.ok) {
      setFeedback({ kind: 'err', text: `清空失败 [${res.error.code}]：${res.error.message}` });
    }
  };

  return (
    <div class="card">
      <div class="between" style="margin-bottom:10px;">
        <strong>离线待同步队列（{items.length}）</strong>
        <button type="button" class="btn sm" onClick={onClose}>
          返回
        </button>
      </div>

      <div class="row" style="margin-bottom:10px;">
        <button
          type="button"
          class="btn primary sm"
          disabled={syncing || items.length === 0}
          onClick={handleSyncAll}
        >
          {syncing ? '同步中...' : '一键同步全部到 Anki'}
        </button>
        {items.length > 0 && (
          <button
            type="button"
            class="btn sm"
            disabled={syncing}
            onClick={() => void handleClear()}
          >
            清空队列
          </button>
        )}
      </div>

      {feedback && (
        <div class={`banner ${feedback.kind}`} style="margin-bottom:10px;">
          {feedback.text}
        </div>
      )}

      {items.length === 0 ? (
        <div class="muted">当前没有待同步的离线卡片。</div>
      ) : (
        items.map((item) => (
          <div class="item-row" key={item.id}>
            <div class="between">
              <strong>{item.note.label}</strong>
              <div class="row">
                <span class="pill">{item.status}</span>
                {item.lastErrorCode && <span class="pill warn">{item.lastErrorCode}</span>}
                <button
                  type="button"
                  class="btn sm"
                  disabled={syncing}
                  onClick={() => void handleRemove(item.id)}
                >
                  删除
                </button>
              </div>
            </div>
            <div class="muted">
              牌组：{item.deckName} · 模板：{item.note.modelName}
            </div>
            <div class="muted">{item.note.sentencePlainForTts}</div>
          </div>
        ))
      )}
    </div>
  );
}
