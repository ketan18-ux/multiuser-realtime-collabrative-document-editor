import { useEffect, useState } from 'react';
import { Modal } from '../common/Modal.jsx';
import { Input } from '../common/Input.jsx';
import { Button } from '../common/Button.jsx';
import { documentService } from '../../services/documentService.js';
import { useToast } from '../../context/ToastContext.jsx';

export function ShareDocumentModal({
  open,
  documentMeta,
  currentUserId,
  onClose,
  onMembersUpdated,
}) {
  const toast = useToast();
  const [members, setMembers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState('');
  const [permissionLevel, setPermissionLevel] = useState('edit');
  const [submitting, setSubmitting] = useState(false);
  const [updatingUserId, setUpdatingUserId] = useState(null);
  const [error, setError] = useState('');

  const isOwner = documentMeta?.permission === 'owner';
  const canInvite = isOwner || documentMeta?.permission === 'edit';

  useEffect(() => {
    if (!open || !documentMeta?.id) return;
    let active = true;
    setLoading(true);
    setError('');
    documentService
      .listMembers(documentMeta.id)
      .then((list) => {
        if (!active) return;
        setMembers(list);
      })
      .catch((err) => {
        if (!active) return;
        setError(err?.message || 'Could not load collaborators.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, documentMeta?.id]);

  async function handleInvite(event) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) return;
    setSubmitting(true);
    setError('');
    try {
      const updated = await documentService.addMember(documentMeta.id, {
        email: trimmed,
        permissionLevel,
      });
      setMembers(updated);
      onMembersUpdated?.(updated);
      setEmail('');
      toast.success(`Shared with ${trimmed}.`);
    } catch (err) {
      setError(err?.message || 'Could not add collaborator.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePermissionChange(memberUserId, nextPerm) {
    setUpdatingUserId(memberUserId);
    setError('');
    try {
      const updated = await documentService.updateMemberPermission(
        documentMeta.id,
        memberUserId,
        nextPerm,
      );
      setMembers(updated);
      onMembersUpdated?.(updated);
      toast.success('Updated collaborator permission.');
    } catch (err) {
      setError(err?.message || 'Could not update permission.');
    } finally {
      setUpdatingUserId(null);
    }
  }

  async function handleRemove(memberUserId) {
    setUpdatingUserId(memberUserId);
    setError('');
    try {
      const updated = await documentService.removeMember(documentMeta.id, memberUserId);
      setMembers(updated);
      onMembersUpdated?.(updated);
      toast.info('Collaborator removed.');
    } catch (err) {
      setError(err?.message || 'Could not remove collaborator.');
    } finally {
      setUpdatingUserId(null);
    }
  }

  async function handleCopyLink() {
    const shareUrl = `${window.location.origin}/documents/${documentMeta?.id}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast.success('Document link copied to clipboard.');
    } catch {
      toast.info(shareUrl);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Share document">
      <div className="space-y-5">
        {canInvite && (
          <form onSubmit={handleInvite} className="space-y-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex-1">
                <Input
                  label="Invite by email"
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (error) setError('');
                  }}
                  placeholder="collaborator@example.com"
                  required
                />
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-[#4B392C] dark:text-slate-300">
                  Role
                </label>
                <select
                  aria-label="Collaborator role"
                  value={permissionLevel}
                  onChange={(e) => setPermissionLevel(e.target.value)}
                  className="h-10 rounded-lg border border-[#D4CBBF] bg-[#FAF8F4] px-3 text-sm text-[#2F2118] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value="edit">Can edit</option>
                  <option value="view">Can view</option>
                </select>
              </div>
              <Button type="submit" loading={submitting}>
                Invite
              </Button>
            </div>
          </form>
        )}

        {error && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
            {error}
          </p>
        )}

        <div className="space-y-2">
          <h3 className="text-xs font-semibold tracking-wider text-[#6B5A4D] uppercase dark:text-slate-400">
            People with access
          </h3>
          <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
            <div className="flex items-center justify-between rounded-lg border border-[#E2D9CC] bg-[#FAF8F4] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/60">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-[#2F2118] dark:text-white">
                  {documentMeta?.ownerName || 'Owner'}
                </p>
                <p className="text-xs text-[#7D6C5E] dark:text-slate-400">Document owner</p>
              </div>
              <span className="rounded-full bg-[#EFE8DC] px-2.5 py-0.5 text-xs font-medium text-[#5C4637] dark:bg-slate-700 dark:text-slate-200">
                Owner
              </span>
            </div>

            {loading ? (
              <p className="py-2 text-xs text-[#7D6C5E] dark:text-slate-400">
                Loading collaborators…
              </p>
            ) : members.length === 0 ? (
              <p className="py-2 text-xs text-[#7D6C5E] dark:text-slate-400">
                No additional collaborators yet.
              </p>
            ) : (
              members.map((member) => {
                const busy = updatingUserId === member.userId;
                const canRemove = isOwner || member.userId === currentUserId;
                return (
                  <div
                    key={member.userId}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#E2D9CC] bg-[#FAF8F4] px-3 py-2 dark:border-slate-800 dark:bg-slate-800/60"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[#2F2118] dark:text-white">
                        {member.name || member.email}
                      </p>
                      <p className="truncate text-xs text-[#7D6C5E] dark:text-slate-400">
                        {member.email}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {isOwner ? (
                        <select
                          aria-label={`Permission for ${member.email}`}
                          value={member.permissionLevel}
                          disabled={busy}
                          onChange={(e) => handlePermissionChange(member.userId, e.target.value)}
                          className="rounded-md border border-[#D4CBBF] bg-white px-2 py-1 text-xs text-[#2F2118] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                        >
                          <option value="edit">Can edit</option>
                          <option value="view">Can view</option>
                        </select>
                      ) : (
                        <span className="rounded-full bg-[#EFE8DC] px-2.5 py-0.5 text-xs font-medium text-[#5C4637] dark:bg-slate-700 dark:text-slate-200">
                          {member.permissionLevel === 'edit' ? 'Can edit' : 'Can view'}
                        </span>
                      )}
                      {canRemove && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => handleRemove(member.userId)}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-[#E2D9CC] pt-3 dark:border-slate-800">
          <Button variant="secondary" size="sm" onClick={handleCopyLink}>
            Copy link
          </Button>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}
