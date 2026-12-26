import {
  type CompiledNote,
  type ErrorCode,
  type ImportBatchSummary,
  type ImportItemOutcome,
  makeAudioFilename,
  type NoteTypeName,
  normalizeKeyText,
  resolveAzureTtsVoice,
  type WithAnkiSettings,
} from '../shared/contracts';
import type { AnkiClient } from './anki-client';
import type { DiagnosticsStore } from './diagnostics';
import type { OfflineQueueStore } from './queue-store';
import { type SynthesizedAudio, synthesizeAzureTts } from './tts-client';

export interface ImportOrchestratorDeps {
  anki: AnkiClient;
  queue: OfflineQueueStore;
  diagnostics?: DiagnosticsStore;
  synthesizeTts?: (
    sentence: string,
  ) => Promise<
    | { ok: true; data: SynthesizedAudio }
    | { ok: false; error: { code: ErrorCode; message: string } }
  >;
  checkMultiCardTip?: () => Promise<boolean>;
  markMultiCardTipShown?: () => Promise<void>;
}

function isOfflineQueueableError(code: ErrorCode): boolean {
  return code === 'ANKI_UNREACHABLE' || code === 'ANKI_EDITOR_LOCKED';
}

async function enqueueOfflineOutcomes(
  deckName: string,
  notes: readonly CompiledNote[],
  reasonCode: ErrorCode,
  startedAt: number,
  deps: ImportOrchestratorDeps,
): Promise<ImportItemOutcome[]> {
  const enqRes = await deps.queue.enqueue(deckName, notes);
  if (!enqRes.ok) {
    await deps.diagnostics?.record({
      ts: Date.now(),
      scope: 'queue',
      action: 'enqueue_offline_batch',
      ok: false,
      durationMs: Date.now() - startedAt,
      errorCode: enqRes.error.code,
      meta: { count: notes.length },
    });
    return notes.map((n) => ({
      noteId: n.id,
      label: n.label,
      status: 'failed',
      errorCode: enqRes.error.code,
      message: enqRes.error.message,
    }));
  }
  await deps.diagnostics?.record({
    ts: Date.now(),
    scope: 'queue',
    action: 'enqueue_offline_batch',
    ok: true,
    durationMs: Date.now() - startedAt,
    errorCode: reasonCode,
    meta: { count: notes.length },
  });
  const reasonMsg =
    reasonCode === 'ANKI_EDITOR_LOCKED'
      ? 'Anki 编辑窗口占用，已存入离线待同步队列。'
      : 'Anki 未运行，已存入离线待同步队列。';
  return notes.map((n) => ({
    noteId: n.id,
    label: n.label,
    status: 'queued_offline',
    errorCode: reasonCode,
    message: reasonMsg,
  }));
}

async function handlePrecheckFailure(
  deckName: string,
  notes: readonly CompiledNote[],
  error: { code: ErrorCode; message: string },
  allowOfflineEnqueue: boolean,
  startedAt: number,
  deps: ImportOrchestratorDeps,
): Promise<ImportBatchSummary> {
  if (isOfflineQueueableError(error.code) && allowOfflineEnqueue) {
    return {
      outcomes: await enqueueOfflineOutcomes(deckName, notes, error.code, startedAt, deps),
      ttsUsed: 'skipped',
      showMultiCardTip: false,
    };
  }
  await deps.diagnostics?.record({
    ts: Date.now(),
    scope: 'anki',
    action: 'import_precheck_failed',
    ok: false,
    durationMs: Date.now() - startedAt,
    errorCode: error.code,
    meta: { count: notes.length },
  });
  return {
    outcomes: notes.map((n) => ({
      noteId: n.id,
      label: n.label,
      status: 'failed',
      errorCode: error.code,
      message: error.message,
    })),
    ttsUsed: 'skipped',
    showMultiCardTip: false,
  };
}

export async function runImportBatch(
  deckName: string,
  notes: readonly CompiledNote[],
  sentencePlainForTts: string,
  settings: WithAnkiSettings,
  deps: ImportOrchestratorDeps,
  options: { allowOfflineEnqueue?: boolean } = {},
): Promise<ImportBatchSummary> {
  const allowOfflineEnqueue = options.allowOfflineEnqueue ?? true;
  const startedAt = Date.now();
  const outcomes: ImportItemOutcome[] = [];

  if (notes.length === 0) {
    return { outcomes: [], ttsUsed: 'skipped', showMultiCardTip: false };
  }

  // Step 1: Ensure deck & required note types exist.
  const deckRes = await deps.anki.ensureDeck(deckName);
  if (!deckRes.ok) {
    return handlePrecheckFailure(
      deckName,
      notes,
      deckRes.error,
      allowOfflineEnqueue,
      startedAt,
      deps,
    );
  }

  const neededModels = [...new Set(notes.map((n) => n.modelName))] as NoteTypeName[];
  for (const modelName of neededModels) {
    const modelRes = await deps.anki.ensureNoteType(modelName);
    if (!modelRes.ok) {
      return handlePrecheckFailure(
        deckName,
        notes,
        modelRes.error,
        allowOfflineEnqueue,
        startedAt,
        deps,
      );
    }
  }

  // Step 2: Pre-check duplicates BEFORE synthesizing any TTS audio (zero wasted TTS quota).
  const checkRes = await deps.anki.checkAddable(deckName, notes);
  if (!checkRes.ok) {
    return handlePrecheckFailure(
      deckName,
      notes,
      checkRes.error,
      allowOfflineEnqueue,
      startedAt,
      deps,
    );
  }

  for (const dup of checkRes.data.duplicates) {
    outcomes.push({
      noteId: dup.id,
      label: dup.label,
      status: 'duplicate',
      errorCode: 'ANKI_DUPLICATE',
      message: '同句该卡片已在 Anki 中，已跳过重复。',
    });
  }
  for (const rej of checkRes.data.rejected) {
    outcomes.push({
      noteId: rej.note.id,
      label: rej.note.label,
      status: 'failed',
      errorCode: rej.error.code,
      message: rej.error.message,
    });
  }

  const addable = checkRes.data.addable;
  if (addable.length === 0) {
    return { outcomes, ttsUsed: 'skipped', showMultiCardTip: false };
  }

  // Step 3: Shared sentence-level Azure TTS with per-batch + Anki media deduplication.
  let ttsUsed: ImportBatchSummary['ttsUsed'] = 'fallback_native';
  let ttsWarning: ErrorCode | undefined;
  const hasAzure = Boolean(settings.azureTtsRegion.trim() && settings.azureTtsKey.trim());
  const effectiveVoice = resolveAzureTtsVoice(settings.azureTtsVoice);
  const ttsCache = new Map<string, string>();
  const ttsFn =
    deps.synthesizeTts ??
    ((sent: string) =>
      synthesizeAzureTts(sent, {
        region: settings.azureTtsRegion,
        key: settings.azureTtsKey,
        voice: effectiveVoice,
      }));

  const resolveAudioTag = async (rawSentence: string): Promise<string> => {
    const clean = rawSentence.trim();
    if (!hasAzure || !clean) return '';
    const cacheKey = normalizeKeyText(clean);
    const hit = ttsCache.get(cacheKey);
    if (hit !== undefined) return hit;

    const expectedFilename = makeAudioFilename(clean, effectiveVoice);
    const existsRes = await deps.anki.mediaExists(expectedFilename);
    if (!existsRes.ok && isOfflineQueueableError(existsRes.error.code)) {
      // Anki disconnected mid-batch: skip TTS synthesis so Azure quota isn't wasted or misreported.
      return '';
    }
    if (existsRes.ok && existsRes.data) {
      const tag = `[sound:${expectedFilename}]`;
      ttsCache.set(cacheKey, tag);
      ttsUsed = 'azure';
      return tag;
    }

    const ttsRes = await ttsFn(clean).catch((err) => ({
      ok: false as const,
      error: {
        code: 'TTS_FAILED_FALLBACK' as const,
        message: err instanceof Error ? err.message : String(err),
      },
    }));
    if (ttsRes.ok) {
      const stored = await deps.anki.storeMediaBase64(ttsRes.data.filename, ttsRes.data.base64);
      if (stored.ok) {
        const tag = `[sound:${stored.data}]`;
        ttsCache.set(cacheKey, tag);
        ttsUsed = 'azure';
        return tag;
      }
      if (isOfflineQueueableError(stored.error.code)) return '';
      ttsWarning = 'TTS_FAILED_FALLBACK';
    } else {
      ttsWarning = 'TTS_FAILED_FALLBACK';
    }
    ttsCache.set(cacheKey, '');
    return '';
  };

  // Step 4: Write each addable note individually so one failure never rolls back healthy siblings.
  let importedCount = 0;
  let dupInAddCount = 0;
  let queuedCount = 0;
  let firstErrorCode: ErrorCode | undefined;

  for (let i = 0; i < addable.length; i += 1) {
    const note = addable[i]!;
    const nextFields = { ...note.fields };
    if ('AudioSentence' in nextFields) {
      const tag = await resolveAudioTag(note.sentencePlainForTts || sentencePlainForTts);
      if (tag) nextFields.AudioSentence = tag;
    }
    if ('AudioSpoken' in nextFields) {
      const spokenTag = await resolveAudioTag(note.sentencePlainForTts || sentencePlainForTts);
      if (spokenTag) nextFields.AudioSpoken = spokenTag;
    }
    if ('AudioContext' in nextFields && nextFields.EnableContextCard) {
      const ctxTag = await resolveAudioTag(
        note.contextSentenceForTts || note.sentencePlainForTts || sentencePlainForTts,
      );
      if (ctxTag) nextFields.AudioContext = ctxTag;
    }
    const finalNote: CompiledNote = { ...note, fields: nextFields };
    const addRes = await deps.anki.addNoteSingle(deckName, finalNote);
    if (addRes.ok) {
      importedCount += 1;
      outcomes.push({ noteId: note.id, label: note.label, status: 'imported' });
    } else if (addRes.error.code === 'ANKI_DUPLICATE') {
      dupInAddCount += 1;
      outcomes.push({
        noteId: note.id,
        label: note.label,
        status: 'duplicate',
        errorCode: 'ANKI_DUPLICATE',
        message: '重复卡片已跳过。',
      });
    } else if (isOfflineQueueableError(addRes.error.code) && allowOfflineEnqueue) {
      firstErrorCode ??= addRes.error.code;
      // If Anki became unreachable mid-batch, enqueue all remaining notes in one shot.
      const batchToQueue = addRes.error.code === 'ANKI_UNREACHABLE' ? addable.slice(i) : [note];
      const queued = await enqueueOfflineOutcomes(
        deckName,
        batchToQueue,
        addRes.error.code,
        startedAt,
        deps,
      );
      queuedCount += queued.filter((o) => o.status === 'queued_offline').length;
      outcomes.push(...queued);
      if (addRes.error.code === 'ANKI_UNREACHABLE') break;
    } else {
      firstErrorCode ??= addRes.error.code;
      outcomes.push({
        noteId: note.id,
        label: note.label,
        status: 'failed',
        errorCode: addRes.error.code,
        message: addRes.error.message,
      });
      if (addRes.error.code === 'ANKI_UNREACHABLE') {
        for (const rem of addable.slice(i + 1)) {
          outcomes.push({
            noteId: rem.id,
            label: rem.label,
            status: 'failed',
            errorCode: addRes.error.code,
            message: addRes.error.message,
          });
        }
        break;
      }
    }
  }

  let showMultiCardTip = false;
  if (importedCount >= 2 && deps.checkMultiCardTip) {
    const alreadyShown = await deps.checkMultiCardTip();
    if (!alreadyShown) {
      showMultiCardTip = true;
      await deps.markMultiCardTipShown?.();
    }
  }

  const finalTtsUsed: ImportBatchSummary['ttsUsed'] =
    importedCount === 0 && ttsUsed === 'fallback_native' ? 'skipped' : ttsUsed;

  await deps.diagnostics?.record(
    {
      ts: Date.now(),
      scope: 'anki',
      action: 'import_batch',
      ok:
        importedCount > 0 || checkRes.data.duplicates.length + dupInAddCount > 0 || queuedCount > 0,
      durationMs: Date.now() - startedAt,
      errorCode: firstErrorCode ?? ttsWarning,
      meta: { importedCount, queuedCount, total: notes.length, ttsUsed: finalTtsUsed },
    },
    [settings.ankiApiKey, settings.azureTtsKey],
  );

  return { outcomes, ttsUsed: finalTtsUsed, ttsWarning, showMultiCardTip };
}

export async function syncOfflineQueueItems(
  settings: WithAnkiSettings,
  deps: ImportOrchestratorDeps,
): Promise<{ synced: number; duplicates: number; failed: number; remaining: number }> {
  const startedAt = Date.now();
  const items = await deps.queue.list();
  if (items.length === 0) return { synced: 0, duplicates: 0, failed: 0, remaining: 0 };

  // Group by deckName + shared context sentence so batch RPCs & shared audio deduplicate cleanly.
  const groups = new Map<string, typeof items>();
  for (const item of items) {
    const key = `${item.deckName}\0${item.note.contextSentenceForTts || item.note.sentencePlainForTts}`;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }

  let synced = 0;
  let duplicates = 0;
  let failed = 0;
  let ankiUnreachable = false;

  for (const group of groups.values()) {
    if (ankiUnreachable) break;
    const deckName = group[0]!.deckName;
    const sentence = group[0]!.note.sentencePlainForTts;
    const noteIdToQueueId = new Map(group.map((g) => [g.note.id, g.id]));
    for (const item of group) {
      await deps.queue.updateStatus(item.id, 'syncing');
    }

    const summary = await runImportBatch(
      deckName,
      group.map((g) => g.note),
      sentence,
      settings,
      deps,
      { allowOfflineEnqueue: false },
    );

    const groupRemoveIds: string[] = [];
    for (const outcome of summary.outcomes) {
      const queueId = noteIdToQueueId.get(outcome.noteId) ?? outcome.noteId;
      if (outcome.status === 'imported') {
        synced += 1;
        groupRemoveIds.push(queueId);
      } else if (outcome.status === 'duplicate') {
        duplicates += 1;
        groupRemoveIds.push(queueId);
      } else {
        failed += 1;
        await deps.queue.updateStatus(queueId, 'failed', outcome.errorCode);
        if (outcome.errorCode === 'ANKI_UNREACHABLE') ankiUnreachable = true;
      }
    }
    // Flush removed items per group so SW termination never leaves imported notes stuck in 'syncing'.
    if (groupRemoveIds.length > 0) {
      await deps.queue.remove(groupRemoveIds);
    }
  }

  const remaining = (await deps.queue.list()).length;
  await deps.diagnostics?.record({
    ts: Date.now(),
    scope: 'queue',
    action: 'sync_offline_queue',
    ok: failed === 0,
    durationMs: Date.now() - startedAt,
    ...(ankiUnreachable ? { errorCode: 'ANKI_UNREACHABLE' as const } : {}),
    meta: { synced, duplicates, failed, remaining },
  });
  return { synced, duplicates, failed, remaining };
}
