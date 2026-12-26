import { useEffect, useRef, useState } from 'preact/hooks';
import type { QueueItem, QueueItemStatus, Result, RuntimeMessage } from '../../shared/contracts';

interface QueueDrawerProps {
  items: QueueItem[];
  onClose: () => void;
  sendMsg: <T>(msg: RuntimeMessage) => Promise<Result<T>>;
}

const QUEUE_STATUS_LABELS: Record<QueueItemStatus, string> = {
  pending: '待同步',
  syncing: '同步中',
  failed: '同步失败',
};

const STALE_SYNCING_MS = 60_000;

export function QueueDrawer({ items, onClose, sendMsg }: QueueDrawerProps) {
  const [syncing, setSyncing] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'err'; text: string } | null>(null);
  const syncingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const now = Date.now();
  const hasRemoteSyncing = items.some(
    (i) => i.status === 'syncing' && now - i.updatedAt <= STALE_SYNCING_MS,
  );
  const busy = syncing || hasRemoteSyncing;

  const handleSyncAll = async () => {
    if (syncingRef.current || busy) return;
    syncingRef.current = true;
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await sendMsg<{
        synced: number;
        duplicates: number;
        failed: number;
        remaining: number;
      }>({ type: 'SYNC_OFFLINE_QUEUE' });
      if (!mountedRef.current) return;
      if (res.ok) {
        setFeedback({
          kind: 'info',
          text: `同步完成：成功 ${res.data.synced}，重复跳过 ${res.data.duplicates}，失败 ${res.data.failed}，剩余 ${res.data.remaining}。`,
        });
      } else {
        setFeedback({ kind: 'err', text: `同步失败 [${res.error.code}]：${res.error.message}` });
      }
    } finally {
      syncingRef.current = false;
      if (mountedRef.current) setSyncing(false);
    }
  };

  const handleRemove = async (id: string) => {
    if (busy) return;
    const res = await sendMsg({ type: 'REMOVE_QUEUE_ITEM', payload: { id } });
    if (mountedRef.current && !res.ok) {
      setFeedback({ kind: 'err', text: `删除失败 [${res.error.code}]：${res.error.message}` });
    }
  };

  const handleClear = async () => {
    if (busy) return;
    const res = await sendMsg({ type: 'CLEAR_QUEUE' });
    if (mountedRef.current && !res.ok) {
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
          disabled={busy || items.length === 0}
          onClick={() => void handleSyncAll()}
        >
          {busy ? '同步中...' : '一键同步全部到 Anki'}
        </button>
        {items.length > 0 && (
          <button type="button" class="btn sm" disabled={busy} onClick={() => void handleClear()}>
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
                <span class={`pill ${item.status === 'failed' ? 'warn' : ''}`}>
                  {QUEUE_STATUS_LABELS[item.status] ?? item.status}
                </span>
                {item.lastErrorCode && <span class="pill warn">{item.lastErrorCode}</span>}
                <button
                  type="button"
                  class="btn sm"
                  disabled={busy}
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
