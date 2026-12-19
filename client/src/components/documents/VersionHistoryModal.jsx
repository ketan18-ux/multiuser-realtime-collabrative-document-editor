import { useEffect, useState } from 'react';
import { Modal } from '../common/Modal.jsx';
import { Input } from '../common/Input.jsx';
import { Button } from '../common/Button.jsx';
import { documentService } from '../../services/documentService.js';
import { formatFullDateTime } from '../../utils/formatters.js';
import { useToast } from '../../context/ToastContext.jsx';

export function VersionHistoryModal({ open, docId, canEdit, onClose, onRestored }) {
  const toast = useToast();
  const [snapshots, setSnapshots] = useState([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [restoringId, setRestoringId] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !docId) return;
    let active = true;
    setLoading(true);
    setError('');
    documentService
      .listSnapshots(docId)
      .then((items) => {
        if (!active) return;
        setSnapshots(items);
        setSelectedId((prev) => prev || items[0]?.id || null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err?.message || 'Could not load version history.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, docId]);

  async function handleCreateSnapshot(event) {
    event.preventDefault();
    setCreating(true);
    setError('');
    try {
      const snapshot = await documentService.createSnapshot(docId, {
        label: label.trim() || null,
      });
      if (snapshot) {
        setSnapshots((prev) => [snapshot, ...prev]);
        setSelectedId(snapshot.id);
      }
      setLabel('');
      toast.success('Snapshot saved.');
    } catch (err) {
      setError(err?.message || 'Could not save snapshot.');
    } finally {
      setCreating(false);
    }
  }

  async function handleRestore(snapshotId) {
    setRestoringId(snapshotId);
    setError('');
    try {
      const updatedDoc = await documentService.restoreSnapshot(docId, snapshotId);
      onRestored?.(updatedDoc);
      toast.success('Restored document to selected snapshot.');
      onClose();
    } catch (err) {
      setError(err?.message || 'Could not restore snapshot.');
    } finally {
      setRestoringId(null);
    }
  }

  const selectedSnapshot = snapshots.find((s) => s.id === selectedId) || null;

  return (
    <Modal open={open} onClose={onClose} title="Version history">
      <div className="space-y-4">
        {canEdit && (
          <form
            onSubmit={handleCreateSnapshot}
            className="flex flex-col gap-2 sm:flex-row sm:items-end"
          >
            <div className="flex-1">
              <Input
                label="Snapshot label (optional)"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Before refactor"
                maxLength={100}
              />
            </div>
            <Button type="submit" loading={creating}>
              Save snapshot
            </Button>
          </form>
        )}

        {error && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
            {error}
          </p>
        )}

        {loading ? (
          <p className="py-4 text-center text-sm text-[#7D6C5E] dark:text-slate-400">
            Loading snapshots…
          </p>
        ) : snapshots.length === 0 ? (
          <p className="py-4 text-center text-sm text-[#7D6C5E] dark:text-slate-400">
            No snapshots saved yet. Save a snapshot to checkpoint this document.
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
              {snapshots.map((snap) => {
                const active = snap.id === selectedId;
                return (
                  <button
                    key={snap.id}
                    type="button"
                    onClick={() => setSelectedId(snap.id)}
                    className={`w-full rounded-lg border p-2.5 text-left transition-colors ${
                      active
                        ? 'border-[#896A55] bg-[#EFE8DC] dark:border-blue-500 dark:bg-blue-950/40'
                        : 'border-[#E2D9CC] bg-[#FAF8F4] hover:bg-[#F1ECE3] dark:border-slate-800 dark:bg-slate-800/60 dark:hover:bg-slate-800'
                    }`}
                  >
                    <p className="truncate text-sm font-medium text-[#2F2118] dark:text-white">
                      {snap.label || snap.title}
                    </p>
                    <p className="mt-0.5 text-xs text-[#7D6C5E] dark:text-slate-400">
                      {formatFullDateTime(snap.createdAt)}
                      {snap.createdByName ? ` · ${snap.createdByName}` : ''}
                    </p>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col justify-between rounded-lg border border-[#E2D9CC] bg-[#FAF8F4] p-3 dark:border-slate-800 dark:bg-slate-900">
              {selectedSnapshot ? (
                <>
                  <div>
                    <p className="text-xs font-semibold text-[#6B5A4D] uppercase dark:text-slate-400">
                      Preview ({selectedSnapshot.content.length} chars)
                    </p>
                    <pre className="mt-2 max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded bg-white p-2 font-mono text-xs text-[#2F2118] dark:bg-slate-950 dark:text-slate-200">
                      {selectedSnapshot.content || '(Empty document)'}
                    </pre>
                  </div>
                  {canEdit && (
                    <div className="mt-3 flex justify-end">
                      <Button
                        size="sm"
                        loading={restoringId === selectedSnapshot.id}
                        onClick={() => handleRestore(selectedSnapshot.id)}
                      >
                        Restore this version
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs text-[#7D6C5E] dark:text-slate-400">
                  Select a snapshot to preview.
                </p>
              )}
            </div>
          </div>
        )}

        <div className="flex justify-end border-t border-[#E2D9CC] pt-3 dark:border-slate-800">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
}
