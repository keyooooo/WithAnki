import {
  type CompiledNote,
  type ErrorCode,
  type ImportBatchSummary,
  type ImportItemOutcome,
  makeAudioFilename,
  type NoteTypeName,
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
    if (deckRes.error.code === 'ANKI_UNREACHABLE' && allowOfflineEnqueue) {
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
        return {
          outcomes: notes.map((n) => ({
            noteId: n.id,
            label: n.label,
            status: 'failed',
            errorCode: enqRes.error.code,
            message: enqRes.error.message,
          })),
          ttsUsed: 'skipped',
          showMultiCardTip: false,
        };
      }
      await deps.diagnostics?.record({
        ts: Date.now(),
        scope: 'queue',
        action: 'enqueue_offline_batch',
        ok: true,
        durationMs: Date.now() - startedAt,
        errorCode: 'ANKI_UNREACHABLE',
        meta: { count: notes.length },
      });
      return {
        outcomes: notes.map((n) => ({
          noteId: n.id,
          label: n.label,
          status: 'queued_offline',
          errorCode: 'ANKI_UNREACHABLE',
          message: 'Anki 未运行，已存入离线待同步队列。',
        })),
        ttsUsed: 'skipped',
        showMultiCardTip: false,
      };
    }
    return {
      outcomes: notes.map((n) => ({
        noteId: n.id,
        label: n.label,
        status: 'failed',
        errorCode: deckRes.error.code,
        message: deckRes.error.message,
      })),
      ttsUsed: 'skipped',
      showMultiCardTip: false,
    };
  }

  const neededModels = [...new Set(notes.map((n) => n.modelName))] as NoteTypeName[];
  for (const modelName of neededModels) {
    const modelRes = await deps.anki.ensureNoteType(modelName);
    if (!modelRes.ok) {
      return {
        outcomes: notes.map((n) => ({
          noteId: n.id,
          label: n.label,
          status: 'failed',
          errorCode: modelRes.error.code,
          message: modelRes.error.message,
        })),
        ttsUsed: 'skipped',
        showMultiCardTip: false,
      };
    }
  }

  // Step 2: Pre-check duplicates BEFORE synthesizing any TTS audio (zero wasted TTS quota).
  const checkRes = await deps.anki.checkAddable(deckName, notes);
  if (!checkRes.ok) {
    return {
      outcomes: notes.map((n) => ({
        noteId: n.id,
        label: n.label,
        status: 'failed',
        errorCode: checkRes.error.code,
        message: checkRes.error.message,
      })),
      ttsUsed: 'skipped',
      showMultiCardTip: false,
    };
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

  // Step 3: Shared sentence-level Azure TTS with media deduplication (max 1 call per sentence).
  let audioFieldTag = '';
  let ttsUsed: ImportBatchSummary['ttsUsed'] = 'fallback_native';
  let ttsWarning: ErrorCode | undefined;

  const hasAzure = Boolean(settings.azureTtsRegion.trim() && settings.azureTtsKey.trim());
  if (hasAzure && sentencePlainForTts.trim()) {
    const expectedFilename = makeAudioFilename(sentencePlainForTts, settings.azureTtsVoice);
    const existsRes = await deps.anki.mediaExists(expectedFilename);
    if (existsRes.ok && existsRes.data) {
      audioFieldTag = `[sound:${expectedFilename}]`;
      ttsUsed = 'azure';
    } else {
      const ttsFn =
        deps.synthesizeTts ??
        ((sent: string) =>
          synthesizeAzureTts(sent, {
            region: settings.azureTtsRegion,
            key: settings.azureTtsKey,
            voice: settings.azureTtsVoice,
          }));
      const ttsRes = await ttsFn(sentencePlainForTts);
      if (ttsRes.ok) {
        const stored = await deps.anki.storeMediaBase64(ttsRes.data.filename, ttsRes.data.base64);
        if (stored.ok) {
          audioFieldTag = `[sound:${stored.data}]`;
          ttsUsed = 'azure';
        } else {
          ttsWarning = 'TTS_FAILED_FALLBACK';
        }
      } else {
        ttsWarning = 'TTS_FAILED_FALLBACK';
      }
    }
  }

  // Step 4: Write each addable note individually so one failure never rolls back healthy siblings.
  let importedCount = 0;
  for (const note of addable) {
    const finalNote: CompiledNote =
      audioFieldTag && 'AudioSentence' in note.fields
        ? { ...note, fields: { ...note.fields, AudioSentence: audioFieldTag } }
        : note;
    const addRes = await deps.anki.addNoteSingle(deckName, finalNote);
    if (addRes.ok) {
      importedCount += 1;
      outcomes.push({ noteId: note.id, label: note.label, status: 'imported' });
    } else if (addRes.error.code === 'ANKI_DUPLICATE') {
      outcomes.push({
        noteId: note.id,
        label: note.label,
        status: 'duplicate',
        errorCode: 'ANKI_DUPLICATE',
        message: '重复卡片已跳过。',
      });
    } else {
      outcomes.push({
        noteId: note.id,
        label: note.label,
        status: 'failed',
        errorCode: addRes.error.code,
        message: addRes.error.message,
      });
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

  await deps.diagnostics?.record(
    {
      ts: Date.now(),
      scope: 'anki',
      action: 'import_batch',
      ok: importedCount > 0 || checkRes.data.duplicates.length > 0,
      durationMs: Date.now() - startedAt,
      errorCode: ttsWarning,
      meta: { importedCount, total: notes.length, ttsUsed },
    },
    [settings.ankiApiKey, settings.azureTtsKey],
  );

  return { outcomes, ttsUsed, ttsWarning, showMultiCardTip };
}

export async function syncOfflineQueueItems(
  settings: WithAnkiSettings,
  deps: ImportOrchestratorDeps,
): Promise<{ synced: number; duplicates: number; failed: number; remaining: number }> {
  const items = await deps.queue.list();
  if (items.length === 0) return { synced: 0, duplicates: 0, failed: 0, remaining: 0 };

  // Group by deckName + sentencePlainForTts so shared sentence audio is synthesized once per sentence.
  const groups = new Map<string, typeof items>();
  for (const item of items) {
    const key = `${item.deckName}\0${item.note.sentencePlainForTts}`;
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }

  let synced = 0;
  let duplicates = 0;
  let failed = 0;
  const toRemove: string[] = [];

  for (const group of groups.values()) {
    const deckName = group[0]!.deckName;
    const sentence = group[0]!.note.sentencePlainForTts;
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

    for (const outcome of summary.outcomes) {
      if (outcome.status === 'imported') {
        synced += 1;
        toRemove.push(outcome.noteId);
      } else if (outcome.status === 'duplicate') {
        duplicates += 1;
        toRemove.push(outcome.noteId);
      } else {
        failed += 1;
        await deps.queue.updateStatus(outcome.noteId, 'failed', outcome.errorCode);
      }
    }
  }

  if (toRemove.length > 0) {
    await deps.queue.remove(toRemove);
  }
  const remaining = (await deps.queue.list()).length;
  return { synced, duplicates, failed, remaining };
}
