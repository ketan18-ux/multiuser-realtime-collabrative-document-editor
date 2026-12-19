import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { canEditDocument, DOCUMENT_TITLE_MAX_LENGTH } from '@collab-editor/shared/constants';
import { validateDocumentTitle } from '@collab-editor/shared/validation';
import { CodeEditor } from '../../editor/CodeEditor.jsx';
import { Button } from '../../components/common/Button.jsx';
import { Spinner } from '../../components/common/Spinner.jsx';
import { ShareDocumentModal } from '../../components/documents/ShareDocumentModal.jsx';
import { VersionHistoryModal } from '../../components/documents/VersionHistoryModal.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePreferences } from '../../context/PreferencesContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { documentService } from '../../services/documentService.js';
import { cacheDocument } from '../../storage/indexedDB.js';
import {
  exportAsHtml,
  exportAsMarkdown,
  exportAsText,
  readImportedFile,
} from '../../utils/documentIO.js';
import { countWordsAndChars, formatFullDateTime } from '../../utils/formatters.js';
import { useNetworkStatus } from '../../hooks/useNetworkStatus.js';
import { useCollaborationSession } from '../../hooks/useCollaborationSession.js';

const SAVE_STATUS_STYLES = {
  saved:
    'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-900/60',
  saved_offline:
    'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-900/60',
  saving:
    'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-900/60',
  unsaved:
    'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-900/60',
  error:
    'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/60 dark:text-red-300 dark:border-red-900/60',
};

const SAVE_STATUS_LABELS = {
  saved: 'Saved',
  saved_offline: 'Saved locally (offline)',
  saving: 'Saving…',
  unsaved: 'Unsaved',
  error: 'Save failed',
};

export function EditorPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { user } = useAuth();
  const { preferences, resolvedTheme } = usePreferences();

  const editorRef = useRef(null);
  const importInputRef = useRef(null);
  const autosaveTimerRef = useRef(null);
  const latestStateRef = useRef({ title: '', content: '' });
  const lastSavedRef = useRef({ title: '', content: '' });
  const lastRemoteUpdatedAtRef = useRef(null);

  const [documentMeta, setDocumentMeta] = useState(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [saveStatus, setSaveStatus] = useState('saved');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [titleError, setTitleError] = useState('');
  const [showShareForm, setShowShareForm] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [shareEmail, setShareEmail] = useState('');
  const [sharePermission, setSharePermission] = useState('edit');
  const [sharing, setSharing] = useState(false);

  const canEdit = canEditDocument(documentMeta?.permission);
  const stats = useMemo(() => countWordsAndChars(content), [content]);

  const { networkState, e1Engine } = useNetworkStatus({ autoProbe: true });
  const {
    connectionStateLabel,
    collaborators,
    remoteCursors,
    pendingCount,
    lastSyncedAt,
    offlineStatus,
    memoryBufferFull,
    storageWarning,
    retryStorageFlush,
    initializeDocumentSession,
    recordLocalEdit,
    acknowledgeServerSync,
    getLocalOperations,
    sendCursorUpdate,
  } = useCollaborationSession({
    docId: id,
    userId: user?.id || 'default',
    e1Engine,
    autoConnect: true,
    onRemoteText: (nextText) => {
      editorRef.current?.applyRemoteText(nextText);
      setContent(nextText);
      latestStateRef.current = { ...latestStateRef.current, content: nextText };
      lastSavedRef.current = { ...lastSavedRef.current, content: nextText };
    },
  });

  useEffect(() => {
    latestStateRef.current = { title, content };
  }, [title, content]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function load() {
      setLoading(true);
      setLoadError('');
      try {
        const doc = await documentService.getById(id, { signal: controller.signal });
        if (!active) return;
        const resolvedText = await initializeDocumentSession(doc, { fromCache: false });
        if (!active) return;

        setDocumentMeta(doc);
        setTitle(doc.title);
        setContent(resolvedText);
        latestStateRef.current = { title: doc.title, content: resolvedText };
        lastSavedRef.current = { title: doc.title, content: doc.content ?? '' };
        lastRemoteUpdatedAtRef.current = doc.updatedAt || null;
        setSaveStatus(resolvedText === (doc.content ?? '') ? 'saved' : 'unsaved');
      } catch (err) {
        if (err?.name === 'AbortError' || !active) return;

        if (err?.status === 0 || err?.code === 'NETWORK_ERROR') {
          await e1Engine.handleBrowserOfflineEvent().catch(() => {});
        }
        const cachedDoc = await documentService.getCachedById(id);
        if (cachedDoc && active) {
          const resolvedText = await initializeDocumentSession(cachedDoc, { fromCache: true });
          if (!active) return;
          setDocumentMeta({
            ...cachedDoc,
            permission: cachedDoc.permission || 'owner',
          });
          setTitle(cachedDoc.title || 'Untitled document');
          setContent(resolvedText);
          latestStateRef.current = {
            title: cachedDoc.title || 'Untitled document',
            content: resolvedText,
          };

          lastSavedRef.current = {
            title: '',
            content: null,
          };
          setSaveStatus('saved_offline');
        } else if (active) {
          setLoadError(err?.message || 'Document could not be loaded.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    load();
    return () => {
      active = false;
      controller.abort();
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
  }, [id, initializeDocumentSession]);

  const persistDocument = useCallback(
    async ({ silent = false } = {}) => {
      if (!canEdit) return;
      const { title: currentTitle, content: currentContent } = latestStateRef.current;
      const trimmedTitle = currentTitle.trim();
      const validationError = validateDocumentTitle(trimmedTitle);
      if (validationError) {
        setTitleError(validationError);
        setSaveStatus('error');
        return;
      }

      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }

      const nowIso = new Date().toISOString();
      await cacheDocument({
        ...(documentMeta || {}),
        id,
        ownerId: documentMeta?.ownerId || user?.id || null,
        permission: documentMeta?.permission || 'owner',
        title: trimmedTitle,
        content: currentContent,
        preview: currentContent.slice(0, 240),
        contentLength: currentContent.length,
        updatedAt: nowIso,
      }).catch(() => {});

      const isCurrentlyOffline =
        networkState.classification === 'offline' ||
        (typeof navigator !== 'undefined' && navigator.onLine === false);

      if (isCurrentlyOffline) {
        setDocumentMeta((prev) =>
          prev
            ? { ...prev, title: trimmedTitle, content: currentContent, updatedAt: nowIso }
            : prev,
        );
        setSaveStatus('saved_offline');
        if (!silent) toast.info('Saved locally in IndexedDB (offline).');
        return;
      }

      if (
        trimmedTitle === lastSavedRef.current.title &&
        currentContent === lastSavedRef.current.content &&
        pendingCount === 0
      ) {
        setSaveStatus('saved');
        if (!silent) toast.success('Document saved.');
        return;
      }

      setSaveStatus('saving');
      setTitleError('');
      try {
        const localOps = getLocalOperations();
        const updated = await documentService.save(id, {
          title: trimmedTitle,
          content: currentContent,
          ...(localOps.length > 0 ? { ops: localOps } : {}),
        });
        const mergedText = await initializeDocumentSession(updated, { fromCache: false });
        lastSavedRef.current = { title: updated.title, content: mergedText };
        lastRemoteUpdatedAtRef.current = updated.updatedAt || null;
        setDocumentMeta(updated);
        if (updated.title !== currentTitle && autosaveTimerRef.current === null) {
          setTitle(updated.title);
        }
        if (mergedText !== latestStateRef.current.content) {
          editorRef.current?.applyRemoteText(mergedText);
          setContent(mergedText);
          latestStateRef.current = { ...latestStateRef.current, content: mergedText };
        }
        await acknowledgeServerSync({ serverVV: updated.versionVector || null });
        if (autosaveTimerRef.current === null) {
          setSaveStatus('saved');
        }
        if (!silent) toast.success('Document saved.');
      } catch (err) {
        if (err?.status === 0 || err?.code === 'NETWORK_ERROR') {
          setSaveStatus('saved_offline');
          if (!silent) toast.info('Saved locally in IndexedDB (offline).');
        } else {
          setSaveStatus('error');
          if (!silent) toast.error(err?.message || 'Failed to save document.');
        }
      }
    },
    [
      id,
      canEdit,
      documentMeta,
      user?.id,
      networkState.classification,
      pendingCount,
      acknowledgeServerSync,
      getLocalOperations,
      initializeDocumentSession,
      toast,
    ],
  );

  useEffect(() => {
    if (
      saveStatus === 'unsaved' &&
      connectionStateLabel === 'Synchronized' &&
      pendingCount === 0 &&
      title.trim() === lastSavedRef.current.title &&
      content !== lastSavedRef.current.content
    ) {
      if (autosaveTimerRef.current) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      lastSavedRef.current = { ...lastSavedRef.current, content };
      setSaveStatus('saved');
    }
  }, [saveStatus, connectionStateLabel, pendingCount, title, content]);

  useEffect(() => {
    if (
      networkState.classification !== 'offline' &&
      (saveStatus === 'saved_offline' || pendingCount > 0)
    ) {
      persistDocument({ silent: true });
    }
  }, [saveStatus, pendingCount, networkState.classification, persistDocument]);

  useEffect(() => {
    if (
      loading ||
      !id ||
      networkState.classification === 'offline' ||
      saveStatus !== 'saved' ||
      pendingCount > 0
    ) {
      return undefined;
    }

    const timer = setInterval(async () => {
      if (
        networkState.classification === 'offline' ||
        saveStatus !== 'saved' ||
        pendingCount > 0 ||
        autosaveTimerRef.current !== null
      ) {
        return;
      }
      try {
        const remoteDoc = await documentService.getById(id);
        if (!remoteDoc || autosaveTimerRef.current !== null) return;

        if (remoteDoc.updatedAt && remoteDoc.updatedAt === lastRemoteUpdatedAtRef.current) {
          setDocumentMeta((prev) =>
            prev?.members?.length !== remoteDoc.members?.length ? remoteDoc : prev,
          );
          return;
        }

        lastRemoteUpdatedAtRef.current = remoteDoc.updatedAt || null;
        setDocumentMeta(remoteDoc);

        if (
          typeof remoteDoc.title === 'string' &&
          remoteDoc.title !== latestStateRef.current.title &&
          autosaveTimerRef.current === null
        ) {
          setTitle(remoteDoc.title);
          latestStateRef.current = { ...latestStateRef.current, title: remoteDoc.title };
          lastSavedRef.current = { ...lastSavedRef.current, title: remoteDoc.title };
        }

        const resolvedText = await initializeDocumentSession(remoteDoc, { fromCache: false });
        if (resolvedText !== latestStateRef.current.content) {
          editorRef.current?.applyRemoteText(resolvedText);
          setContent(resolvedText);
          latestStateRef.current = { ...latestStateRef.current, content: resolvedText };
          lastSavedRef.current = { ...lastSavedRef.current, content: resolvedText };
        }
      } catch {}
    }, 2500);

    return () => clearInterval(timer);
  }, [
    id,
    loading,
    networkState.classification,
    saveStatus,
    pendingCount,
    initializeDocumentSession,
  ]);

  const scheduleAutosave = useCallback(() => {
    if (!canEdit) return;
    if (autosaveTimerRef.current) {
      clearTimeout(autosaveTimerRef.current);
    }
    const delay = preferences.editor.autosaveDelayMs ?? 1200;
    autosaveTimerRef.current = setTimeout(() => {
      persistDocument({ silent: true });
    }, delay);
  }, [canEdit, preferences.editor.autosaveDelayMs, persistDocument]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        persistDocument({ silent: false });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [persistDocument]);

  function handleTitleChange(nextTitle) {
    setTitle(nextTitle);
    latestStateRef.current = { ...latestStateRef.current, title: nextTitle };
    setTitleError('');
    setSaveStatus('unsaved');
    scheduleAutosave();
  }

  function handleContentChange(nextContent) {
    setContent(nextContent);
    latestStateRef.current = { ...latestStateRef.current, content: nextContent };
    setSaveStatus('unsaved');
    scheduleAutosave();
  }

  function handleLocalEdit({ changeSets, text }) {
    recordLocalEdit({
      changeSets,
      text,
      title: latestStateRef.current.title,
    }).catch(() => {});
  }

  async function handleImportFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !canEdit) return;
    try {
      const imported = await readImportedFile(file);
      const nextTitle =
        title.trim() === '' || title.trim() === 'Untitled document' ? imported.title : title;
      setTitle(nextTitle);
      setContent(imported.content);
      latestStateRef.current = { title: nextTitle, content: imported.content };
      setSaveStatus('unsaved');
      scheduleAutosave();
      toast.success(`Imported ${file.name}.`);
    } catch (err) {
      toast.error(err?.message || 'Could not import file.');
    }
  }

  function handleSnapshotRestored(updatedDoc) {
    if (!updatedDoc) return;
    const nextTitle = updatedDoc.title ?? title;
    const nextContent = updatedDoc.content ?? '';
    setDocumentMeta(updatedDoc);
    setTitle(nextTitle);
    setContent(nextContent);
    latestStateRef.current = { title: nextTitle, content: nextContent };
    lastSavedRef.current = { title: nextTitle, content: nextContent };
    setSaveStatus('saved');
    initializeDocumentSession(updatedDoc, { fromCache: false }).catch(() => {});
  }

  const documentUsers = useMemo(() => {
    const byId = new Map();
    const onlineIds = new Set(collaborators.map((c) => c.userId));

    if (documentMeta?.ownerId) {
      byId.set(documentMeta.ownerId, {
        userId: documentMeta.ownerId,
        name:
          (user?.id === documentMeta.ownerId && user?.name) || documentMeta.ownerName || 'Owner',
        role: 'owner',
        isCurrentUser: user?.id === documentMeta.ownerId,
        isOnline:
          onlineIds.has(documentMeta.ownerId) ||
          (user?.id === documentMeta.ownerId && networkState.classification !== 'offline'),
      });
    }

    if (Array.isArray(documentMeta?.members)) {
      for (const m of documentMeta.members) {
        const uid = m.userId || m.id;
        if (!uid) continue;
        const existing = byId.get(uid);
        byId.set(uid, {
          userId: uid,
          name:
            (user?.id === uid && user?.name) ||
            m.name ||
            m.displayName ||
            existing?.name ||
            m.email ||
            'Collaborator',
          role: m.permissionLevel || existing?.role || 'edit',
          isCurrentUser: user?.id === uid,
          isOnline:
            onlineIds.has(uid) || (user?.id === uid && networkState.classification !== 'offline'),
        });
      }
    }

    for (const c of collaborators) {
      const uid = c.userId;
      if (!uid) continue;
      const existing = byId.get(uid);
      byId.set(uid, {
        userId: uid,
        name:
          (user?.id === uid && user?.name) ||
          c.displayName ||
          c.name ||
          existing?.name ||
          'Collaborator',
        role: c.permission || existing?.role || (uid === documentMeta?.ownerId ? 'owner' : 'edit'),
        isCurrentUser: user?.id === uid,
        isOnline: true,
      });
    }

    if (user?.id && !byId.has(user.id)) {
      byId.set(user.id, {
        userId: user.id,
        name: user.name || user.email || 'You',
        role: documentMeta?.permission || 'owner',
        isCurrentUser: true,
        isOnline: networkState.classification !== 'offline',
      });
    }

    return Array.from(byId.values());
  }, [collaborators, documentMeta, user, networkState.classification]);

  async function handleAddCollaborator(event) {
    event.preventDefault();
    const email = shareEmail.trim();
    if (!email) return;
    setSharing(true);
    try {
      const updatedMembers = await documentService.addMember(id, {
        email,
        permissionLevel: sharePermission,
      });
      setDocumentMeta((prev) => (prev ? { ...prev, members: updatedMembers } : prev));
      setShareEmail('');
      setShowShareForm(false);
      toast.success(`Added ${email} to this document.`);
    } catch (err) {
      toast.error(err?.message || 'Could not add collaborator.');
    } finally {
      setSharing(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#EFEBE4] dark:bg-slate-950">
        <Spinner size="lg" label="Loading document" />
        <p className="mt-3 text-sm text-[#6B503B] dark:text-slate-400">Opening document…</p>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#EFEBE4] px-4 text-center dark:bg-slate-950">
        <div className="max-w-md rounded-2xl border border-[#755844] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] p-8 text-[#FFFBF5] shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_12px_28px_-8px_rgba(58,39,26,0.38),0_4px_10px_-2px_rgba(58,39,26,0.24)] dark:border-slate-800 dark:bg-none dark:bg-slate-900 dark:text-slate-100 dark:shadow-xs">
          <h1 className="text-lg font-semibold text-[#FFF7EB] dark:text-white">
            Unable to open document
          </h1>
          <p className="mt-2 text-sm text-[#EADAC3] dark:text-slate-400">{loadError}</p>
          <div className="mt-6 flex justify-center gap-3">
            <Button variant="secondary" onClick={() => navigate('/dashboard')}>
              Back to Dashboard
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#EFEBE4] text-[#2F231B] dark:bg-slate-950 dark:text-slate-100">
      <header className="animate-fade-down sticky top-0 z-20 border-b border-[#DDD5C8] bg-[#EFEBE4]/90 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <Link
              to="/dashboard"
              className="rounded-lg border border-[#D4CBBF] bg-[#FAF8F4] px-2.5 py-1.5 text-xs font-medium text-[#2F2118] transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-[#E4DDD2] active:translate-y-0 active:scale-95 dark:border-slate-700 dark:bg-transparent dark:text-slate-300 dark:hover:bg-slate-800"
            >
              ← Dashboard
            </Link>
            <div className="min-w-0 flex-1">
              <input
                type="text"
                aria-label="Document title"
                value={title}
                onChange={(e) => handleTitleChange(e.target.value)}
                onBlur={() => {
                  if (saveStatus === 'unsaved') persistDocument({ silent: true });
                }}
                disabled={!canEdit}
                maxLength={DOCUMENT_TITLE_MAX_LENGTH}
                className="w-full truncate rounded-md border border-transparent bg-transparent px-2 py-1 text-base font-semibold text-[#2F1F14] hover:border-[#C9B18B] focus:border-[#8B5A2B] focus:bg-[#FAF3E6] focus:outline-none dark:text-white dark:hover:border-slate-700 dark:focus:border-blue-500 dark:focus:bg-slate-950"
              />
              {titleError && (
                <p className="px-2 text-xs font-medium text-red-600 dark:text-red-400">
                  {titleError}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {offlineStatus?.flag && offlineStatus.flag !== 'none' && (
              <span
                data-testid="offline-duration-flag"
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  offlineStatus.flag === 'longterm'
                    ? 'border-red-300 bg-red-100 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200'
                    : 'border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200'
                }`}
              >
                {offlineStatus.flag === 'longterm'
                  ? '24h+ Long-Term Offline'
                  : '12h+ Extended Offline'}
              </span>
            )}

            <span
              data-testid="save-status"
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium transition-all duration-200 ${
                SAVE_STATUS_STYLES[saveStatus] || SAVE_STATUS_STYLES.saved
              }`}
            >
              {SAVE_STATUS_LABELS[saveStatus] || 'Saved'}
            </span>

            <div className="relative">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setShowExportMenu((prev) => !prev)}
              >
                Export
              </Button>
              {showExportMenu && (
                <div className="absolute right-0 z-30 mt-1 w-44 rounded-lg border border-[#D4CBBF] bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">
                  <button
                    type="button"
                    onClick={() => {
                      exportAsMarkdown(title, content);
                      setShowExportMenu(false);
                      toast.success('Exported Markdown file.');
                    }}
                    className="block w-full rounded px-3 py-1.5 text-left text-xs text-[#2F2118] hover:bg-[#F3EFE8] dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Export Markdown (.md)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      exportAsText(title, content);
                      setShowExportMenu(false);
                      toast.success('Exported plain text file.');
                    }}
                    className="block w-full rounded px-3 py-1.5 text-left text-xs text-[#2F2118] hover:bg-[#F3EFE8] dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Export Text (.txt)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      exportAsHtml(title, content);
                      setShowExportMenu(false);
                      toast.success('Exported HTML file.');
                    }}
                    className="block w-full rounded px-3 py-1.5 text-left text-xs text-[#2F2118] hover:bg-[#F3EFE8] dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Export HTML (.html)
                  </button>
                </div>
              )}
            </div>

            {canEdit && (
              <>
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".md,.markdown,.txt,text/plain,text/markdown"
                  className="hidden"
                  onChange={handleImportFile}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => importInputRef.current?.click()}
                >
                  Import
                </Button>
              </>
            )}

            <Button size="sm" variant="secondary" onClick={() => setShowHistoryModal(true)}>
              History
            </Button>

            <Button size="sm" variant="secondary" onClick={() => setShowShareModal(true)}>
              Share
            </Button>

            {canEdit ? (
              <Button
                size="sm"
                onClick={() => persistDocument({ silent: false })}
                loading={saveStatus === 'saving'}
              >
                Save
              </Button>
            ) : (
              <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                Read-only
              </span>
            )}
          </div>
        </div>

        <div className="border-t border-[#D8D0C5] bg-[#ECE6DC] py-2 text-xs text-[#5C4637] shadow-2xs dark:border-slate-800 dark:bg-none dark:from-slate-900 dark:via-slate-900/95 dark:to-slate-900 dark:bg-slate-900 dark:text-slate-300">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 sm:px-6">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                data-testid="word-count"
                className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-700 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {stats.words} {stats.words === 1 ? 'word' : 'words'}
              </span>
              <span
                data-testid="char-count"
                className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-700 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {stats.chars} {stats.chars === 1 ? 'character' : 'characters'}
              </span>

              <span
                data-testid="e1-network-status"
                className="inline-flex flex-wrap items-center gap-1.5"
              >
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 font-semibold shadow-2xs ${
                    networkState.classification === 'good'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300'
                      : networkState.classification === 'low'
                        ? 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300'
                        : 'border-red-200 bg-red-50 text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      networkState.classification === 'good'
                        ? 'bg-emerald-500 animate-pulse'
                        : networkState.classification === 'low'
                          ? 'bg-amber-500'
                          : 'bg-red-500'
                    }`}
                  />
                  Network: {networkState.displayStatus || networkState.status}
                </span>
                <span className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                  RTT: {networkState.rttMs !== null ? `${networkState.rttMs} ms` : 'Unavailable'}
                </span>
                <span className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                  Downlink:{' '}
                  {networkState.downlinkMbps !== null
                    ? `${networkState.downlinkMbps} Mbps`
                    : 'Unavailable'}
                </span>
                <span className="inline-flex items-center rounded-md border border-indigo-200 bg-indigo-50/70 px-2 py-0.5 font-medium text-indigo-700 shadow-2xs dark:border-indigo-800/70 dark:bg-indigo-950/50 dark:text-indigo-300">
                  Mode: {networkState.modeLabel}
                </span>
                <span className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-700 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                  Endpoint: {networkState.endpoint}
                </span>
              </span>

              <span
                data-testid="e4-collab-status"
                className="inline-flex flex-wrap items-center gap-1.5"
              >
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 font-medium shadow-2xs ${
                    connectionStateLabel === 'Synchronized' || connectionStateLabel === 'Connected'
                      ? 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/60 dark:text-blue-300'
                      : 'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  Collab: {connectionStateLabel}
                </span>
                <span
                  data-testid="e2-pending-count"
                  className={`inline-flex items-center rounded-md border px-2 py-0.5 font-semibold shadow-2xs ${
                    pendingCount === 0
                      ? 'border-emerald-200 bg-emerald-50/80 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-300'
                      : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300'
                  }`}
                >
                  Pending ops: {pendingCount}
                </span>
                {lastSyncedAt && (
                  <span className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    Last sync: {formatFullDateTime(lastSyncedAt)}
                  </span>
                )}
              </span>
            </div>

            <div className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-600 shadow-2xs dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
              Last updated: {formatFullDateTime(documentMeta?.updatedAt)}
            </div>
          </div>

          <div className="mx-auto mt-2 flex max-w-5xl flex-wrap items-center justify-between gap-2 border-t border-slate-200/60 px-4 pt-2 sm:px-6 dark:border-slate-800/70">
            <div data-testid="active-users-list" className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase dark:text-slate-400">
                Users ({documentUsers.length}):
              </span>
              {documentUsers.map((u) => (
                <span
                  key={u.userId}
                  data-testid="document-user-badge"
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium shadow-2xs transition-all duration-200 hover:-translate-y-0.5 hover:scale-105 ${
                    u.isOnline
                      ? 'border-emerald-200 bg-emerald-50/90 text-emerald-800 dark:border-emerald-800/80 dark:bg-emerald-950/70 dark:text-emerald-200'
                      : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      u.isOnline ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                    }`}
                    title={u.isOnline ? 'Online & working' : 'Offline'}
                  />
                  <span className="font-semibold">{u.name}</span>
                  {u.isCurrentUser && (
                    <span className="text-[10px] font-medium opacity-75">(You)</span>
                  )}
                  <span className="rounded bg-black/5 px-1.5 py-0.2 text-[10px] font-medium capitalize dark:bg-white/10">
                    {u.role}
                  </span>
                </span>
              ))}
            </div>

            {canEdit && (
              <div className="flex items-center gap-2">
                {!showShareForm ? (
                  <button
                    type="button"
                    onClick={() => setShowShareForm(true)}
                    className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-blue-100 active:translate-y-0 active:scale-95 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/60"
                  >
                    + Add User
                  </button>
                ) : (
                  <form
                    onSubmit={handleAddCollaborator}
                    className="animate-fade-in flex flex-wrap items-center gap-1.5"
                  >
                    <input
                      type="email"
                      value={shareEmail}
                      onChange={(e) => setShareEmail(e.target.value)}
                      placeholder="User email to add…"
                      required
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 transition-colors focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    />
                    <select
                      value={sharePermission}
                      onChange={(e) => setSharePermission(e.target.value)}
                      aria-label="Collaborator permission"
                      className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 transition-colors focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      <option value="edit">Can edit</option>
                      <option value="view">View only</option>
                    </select>
                    <button
                      type="submit"
                      disabled={sharing}
                      className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-blue-700 active:scale-95 disabled:opacity-50"
                    >
                      {sharing ? 'Adding…' : 'Add'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowShareForm(false);
                        setShareEmail('');
                      }}
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-slate-100 active:scale-95 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    >
                      Cancel
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>

        {canEdit && (
          <div className="border-t border-[#D8D0C5] bg-[#E4DDD2]/80 dark:border-slate-800/80 dark:bg-slate-900/60">
            <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-1 px-4 py-1.5 sm:px-6">
              <button
                type="button"
                onClick={() => editorRef.current?.toggleLinePrefix('# ')}
                className="rounded px-2 py-1 text-xs font-semibold text-slate-700 transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-slate-200/70 active:scale-95 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Heading 1"
              >
                H1
              </button>
              <button
                type="button"
                onClick={() => editorRef.current?.toggleLinePrefix('## ')}
                className="rounded px-2 py-1 text-xs font-semibold text-slate-700 transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-slate-200/70 active:scale-95 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Heading 2"
              >
                H2
              </button>
              <span className="mx-1 h-4 w-px bg-slate-300 dark:bg-slate-700" aria-hidden="true" />
              <button
                type="button"
                onClick={() => editorRef.current?.wrapSelection('**', '**', 'bold text')}
                className="rounded px-2 py-1 text-xs font-bold text-slate-700 transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-slate-200/70 active:scale-95 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Bold"
              >
                B
              </button>
              <button
                type="button"
                onClick={() => editorRef.current?.wrapSelection('*', '*', 'italic text')}
                className="rounded px-2 py-1 text-xs italic text-slate-700 transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-slate-200/70 active:scale-95 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Italic"
              >
                I
              </button>
              <button
                type="button"
                onClick={() => editorRef.current?.wrapSelection('`', '`', 'code')}
                className="rounded px-2 py-1 font-mono text-xs text-slate-700 transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-slate-200/70 active:scale-95 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Inline code"
              >
                {'</>'}
              </button>
              <button
                type="button"
                onClick={() => editorRef.current?.toggleLinePrefix('- ')}
                className="rounded px-2 py-1 text-xs font-medium text-slate-700 transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-slate-200/70 active:scale-95 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Bullet list"
              >
                • List
              </button>
              <button
                type="button"
                onClick={() => editorRef.current?.toggleLinePrefix('> ')}
                className="rounded px-2 py-1 text-xs font-medium text-slate-700 transition-all duration-150 hover:-translate-y-0.5 hover:scale-105 hover:bg-slate-200/70 active:scale-95 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Quote"
              >
                “ Quote
              </button>
            </div>
          </div>
        )}
      </header>

      <main className="animate-fade-up mx-auto flex w-full max-w-5xl flex-1 flex-col gap-3 px-4 py-6 sm:px-6">
        {(memoryBufferFull || storageWarning) && (
          <div
            role="alert"
            data-testid="e2-storage-warning"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-800 dark:border-red-900/60 dark:bg-red-950/60 dark:text-red-200"
          >
            <span>{storageWarning}</span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => retryStorageFlush().catch(() => {})}
            >
              Retry storage flush
            </Button>
          </div>
        )}
        <CodeEditor
          ref={editorRef}
          value={content}
          onChange={handleContentChange}
          onLocalEdit={handleLocalEdit}
          onSelectionChange={sendCursorUpdate}
          remoteCursors={remoteCursors}
          readOnly={!canEdit || memoryBufferFull}
          dark={resolvedTheme === 'dark'}
          fontSize={preferences.editor.fontSize}
          showLineNumbers={preferences.editor.lineNumbers}
          wordWrap={preferences.editor.wordWrap}
          tabSize={preferences.editor.tabSize}
          className="flex-1 shadow-xs"
        />
      </main>

      <ShareDocumentModal
        open={showShareModal}
        documentMeta={documentMeta}
        currentUserId={user?.id}
        onClose={() => setShowShareModal(false)}
        onMembersUpdated={(members) =>
          setDocumentMeta((prev) => (prev ? { ...prev, members } : prev))
        }
      />

      <VersionHistoryModal
        open={showHistoryModal}
        docId={id}
        canEdit={canEdit}
        onClose={() => setShowHistoryModal(false)}
        onRestored={handleSnapshotRestored}
      />
    </div>
  );
}
