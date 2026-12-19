import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { AppShell } from '../../components/layout/AppShell.jsx';
import { Button } from '../../components/common/Button.jsx';
import { Spinner } from '../../components/common/Spinner.jsx';
import { DocumentCard } from '../../components/documents/DocumentCard.jsx';
import { RenameDocumentModal } from '../../components/documents/RenameDocumentModal.jsx';
import { DeleteDocumentModal } from '../../components/documents/DeleteDocumentModal.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { useToast } from '../../context/ToastContext.jsx';
import { documentService } from '../../services/documentService.js';

export function DashboardPage() {
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [documents, setDocuments] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [usingCache, setUsingCache] = useState(false);

  const [renameTarget, setRenameTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const fetchDocuments = useCallback(
    async (search, signal) => {
      setLoading(true);
      setError('');
      try {
        const list = await documentService.list({ search, userId: user?.id, signal });
        setDocuments(list);
        setUsingCache(false);
      } catch (err) {
        if (err?.name === 'AbortError') return;
        const cached = await documentService.getCachedList(user?.id);
        if (cached.length > 0 && !search) {
          setDocuments(cached);
          setUsingCache(true);
          setError('Showing locally cached documents because the server could not be reached.');
        } else {
          setError(err?.message || 'Failed to load documents.');
        }
      } finally {
        setLoading(false);
      }
    },
    [user?.id],
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchDocuments(debouncedSearch, controller.signal);
    return () => controller.abort();
  }, [debouncedSearch, fetchDocuments]);

  async function handleCreateDocument() {
    setCreating(true);
    try {
      const doc = await documentService.create({});
      toast.success('Document created.');
      navigate(`/documents/${doc.id}`);
    } catch (err) {
      toast.error(err?.message || 'Failed to create document.');
    } finally {
      setCreating(false);
    }
  }

  async function handleRenameConfirm(id, nextTitle) {
    const updated = await documentService.rename(id, nextTitle);
    setDocuments((prev) => prev.map((doc) => (doc.id === id ? { ...doc, ...updated } : doc)));
    toast.success('Document renamed.');
  }

  async function handleDeleteConfirm(id) {
    await documentService.remove(id);
    setDocuments((prev) => prev.filter((doc) => doc.id !== id));
    toast.success('Document deleted.');
  }

  const isSearching = debouncedSearch.trim().length > 0;
  const recentDocuments = !isSearching ? documents.slice(0, 3) : [];

  return (
    <AppShell
      actions={
        <Button size="sm" onClick={handleCreateDocument} loading={creating}>
          + New Document
        </Button>
      }
    >
      <div className="space-y-8">
        <div className="animate-fade-up flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-[#2F1F14] dark:text-white">
              Welcome back, {user?.name}
            </h1>
            <p className="mt-1 text-sm text-[#6B503B] dark:text-slate-400">
              Manage your collaborative documents or create a new one.
            </p>
          </div>
          <Button onClick={handleCreateDocument} loading={creating} className="sm:hidden">
            + Create New Document
          </Button>
        </div>

        <div
          className="animate-fade-up flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"
          style={{ animationDelay: '60ms' }}
        >
          <div className="group relative w-full max-w-md">
            <label htmlFor="document-search" className="sr-only">
              Search documents
            </label>
            <input
              id="document-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search documents by title or content…"
              className="w-full rounded-lg border border-[#D4CBBF] bg-[#FAF8F4] py-2.5 pr-4 pl-10 text-sm text-[#2F231B] placeholder:text-[#8A7768] shadow-[0_1px_2px_rgba(47,33,24,0.05)] transition-all duration-200 focus:border-[#2F2118] focus:shadow-[0_4px_14px_-4px_rgba(47,33,24,0.16)] focus:outline-none focus:ring-2 focus:ring-[#2F2118]/15 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 dark:shadow-none dark:focus:border-blue-500 dark:focus:ring-blue-500/20"
            />
            <svg
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#8A6D54] transition-transform duration-200 group-focus-within:scale-110 group-focus-within:text-[#2F2118] dark:text-slate-400 dark:group-focus-within:text-blue-400"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="m21 21-4.35-4.35m0 0A7.5 7.5 0 1 0 6.05 6.05a7.5 7.5 0 0 0 10.6 10.6Z"
              />
            </svg>
          </div>
          {!loading && (
            <p className="text-xs font-medium text-[#6B503B] dark:text-slate-400">
              {documents.length} {documents.length === 1 ? 'document' : 'documents'}
              {usingCache ? ' (cached)' : ''}
            </p>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-center justify-between gap-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
          >
            <span>{error}</span>
            <Button variant="secondary" size="sm" onClick={() => fetchDocuments(debouncedSearch)}>
              Retry
            </Button>
          </div>
        )}

        {loading ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-[#755844] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] py-20 text-[#FFFBF5] shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_10px_24px_-8px_rgba(58,39,26,0.36),0_3px_8px_-2px_rgba(58,39,26,0.22)] dark:border-slate-800 dark:bg-none dark:bg-slate-900 dark:text-slate-100 dark:shadow-none">
            <Spinner size="lg" label="Loading documents" />
            <p className="mt-3 text-sm text-[#F2E7DB] dark:text-slate-400">
              Loading your documents…
            </p>
          </div>
        ) : documents.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#A1816B] bg-gradient-to-b from-[#94755F] via-[#896A55] to-[#7F604C] px-6 py-16 text-center shadow-[0_1px_0_rgba(255,248,240,0.24)_inset,0_10px_24px_-8px_rgba(58,39,26,0.36),0_3px_8px_-2px_rgba(58,39,26,0.22)] dark:border-slate-700 dark:bg-none dark:bg-slate-900 dark:shadow-none">
            <h2 className="text-lg font-semibold text-[#FFF7EB] dark:text-white">
              {isSearching ? 'No matching documents' : 'No documents yet'}
            </h2>
            <p className="mt-1.5 max-w-sm text-sm text-[#EADAC3] dark:text-slate-400">
              {isSearching
                ? `No documents matched “${debouncedSearch}”. Try a different search term.`
                : 'Create your first document to start writing and saving automatically.'}
            </p>
            <div className="mt-6 flex gap-2">
              {isSearching ? (
                <Button variant="secondary" onClick={() => setSearchQuery('')}>
                  Clear search
                </Button>
              ) : (
                <Button onClick={handleCreateDocument} loading={creating}>
                  Create New Document
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            {recentDocuments.length > 0 && (
              <section aria-labelledby="recent-docs-heading">
                <h2
                  id="recent-docs-heading"
                  className="mb-3 text-sm font-semibold uppercase tracking-wider text-[#6B503B] dark:text-slate-400"
                >
                  Recent documents
                </h2>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {recentDocuments.map((doc, idx) => (
                    <DocumentCard
                      key={`recent-${doc.id}`}
                      document={doc}
                      onRename={setRenameTarget}
                      onDelete={setDeleteTarget}
                      style={{ animationDelay: `${Math.min(idx * 65 + 80, 400)}ms` }}
                    />
                  ))}
                </div>
              </section>
            )}

            <section aria-labelledby="all-docs-heading">
              <h2
                id="all-docs-heading"
                className="mb-3 text-sm font-semibold uppercase tracking-wider text-[#6B503B] dark:text-slate-400"
              >
                {isSearching ? 'Search results' : 'All documents'}
              </h2>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {documents.map((doc, idx) => (
                  <DocumentCard
                    key={doc.id}
                    document={doc}
                    onRename={setRenameTarget}
                    onDelete={setDeleteTarget}
                    style={{ animationDelay: `${Math.min(idx * 55 + 120, 450)}ms` }}
                  />
                ))}
              </div>
            </section>
          </div>
        )}
      </div>

      <RenameDocumentModal
        document={renameTarget}
        onClose={() => setRenameTarget(null)}
        onConfirm={handleRenameConfirm}
      />

      <DeleteDocumentModal
        document={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteConfirm}
      />
    </AppShell>
  );
}
