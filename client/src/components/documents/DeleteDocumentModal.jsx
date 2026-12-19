import { useState } from 'react';
import { Modal } from '../common/Modal.jsx';
import { Button } from '../common/Button.jsx';

export function DeleteDocumentModal({ document, onClose, onConfirm }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState(null);

  async function handleDelete() {
    if (!document) return;
    setDeleting(true);
    setError(null);
    try {
      await onConfirm(document.id);
      onClose();
    } catch (err) {
      setError(err?.message || 'Could not delete document.');
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Modal open={Boolean(document)} onClose={onClose} title="Delete document">
      <p className="text-sm text-[#EADAC3] dark:text-slate-300">
        Are you sure you want to delete{' '}
        <span className="font-semibold text-[#FFF7EB] dark:text-white">
          “{document?.title}”
        </span>
        ? This action cannot be undone.
      </p>
      {error && <p className="mt-3 text-sm font-medium text-[#FFC2BC] dark:text-red-400">{error}</p>}
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={deleting}>
          Cancel
        </Button>
        <Button variant="danger" onClick={handleDelete} loading={deleting}>
          Delete document
        </Button>
      </div>
    </Modal>
  );
}
