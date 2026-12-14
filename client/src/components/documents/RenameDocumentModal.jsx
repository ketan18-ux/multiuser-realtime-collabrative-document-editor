import { useEffect, useState } from 'react';
import { validateDocumentTitle } from '@collab-editor/shared/validation';
import { Modal } from '../common/Modal.jsx';
import { Input } from '../common/Input.jsx';
import { Button } from '../common/Button.jsx';

export function RenameDocumentModal({ document, onClose, onConfirm }) {
  const [title, setTitle] = useState('');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (document) {
      setTitle(document.title || '');
      setError(null);
      setSaving(false);
    }
  }, [document]);

  async function handleSubmit(event) {
    event.preventDefault();
    const validationError = validateDocumentTitle(title);
    if (validationError) {
      setError(validationError);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onConfirm(document.id, title.trim());
      onClose();
    } catch (err) {
      setError(err?.message || 'Could not rename document.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal open={Boolean(document)} onClose={onClose} title="Rename document">
      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          label="Document title"
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (error) setError(null);
          }}
          error={error}
          autoFocus
          maxLength={200}
        />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" loading={saving}>
            Save title
          </Button>
        </div>
      </form>
    </Modal>
  );
}
