import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { AuthProvider } from '../../client/src/context/AuthContext.jsx';
import { PreferencesProvider } from '../../client/src/context/PreferencesContext.jsx';
import { ToastProvider } from '../../client/src/context/ToastContext.jsx';
import { AppRoutes } from '../../client/src/routes/AppRoutes.jsx';
import {
  exportAsHtml,
  exportAsMarkdown,
  exportAsText,
  readImportedFile,
  sanitizeFilename,
} from '../../client/src/utils/documentIO.js';
import { buildEditorExtensions } from '../../client/src/editor/editorExtensions.js';
import { setRemoteCursorsEffect } from '../../client/src/editor/remoteCursorsExtension.js';

function renderEditorApp(route) {
  return render(
    <PreferencesProvider>
      <ToastProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={[route]}>
            <AppRoutes />
          </MemoryRouter>
        </AuthProvider>
      </ToastProvider>
    </PreferencesProvider>,
  );
}

function jsonResponse(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Editor new features: Share modal, Version History, Export/Import, Remote Cursors', () => {
  const docId = '33333333-3333-4333-8333-333333333333';
  let members;
  let snapshots;
  let doc;

  beforeEach(() => {
    doc = {
      id: docId,
      ownerId: 'u-1',
      ownerName: 'Alice Owner',
      title: 'Design Doc',
      content: 'Hello world',
      permission: 'owner',
      members: [],
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
    };
    members = [];
    snapshots = [
      {
        id: 'snap-1',
        documentId: docId,
        createdBy: 'u-1',
        createdByName: 'Alice Owner',
        title: 'Design Doc',
        content: 'Initial snapshot content',
        label: 'v1',
        createdAt: '2026-12-01T09:00:00.000Z',
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      const path = String(url);
      const method = init.method || 'GET';

      if (path.endsWith('/api/auth/me')) {
        return jsonResponse(200, {
          user: { id: 'u-1', name: 'Alice Owner', email: 'alice@team.io' },
          session: { expiresAt: '2026-12-31T00:00:00.000Z' },
        });
      }
      if (path === `/api/documents/${docId}` && method === 'GET') {
        return jsonResponse(200, { document: { ...doc, members } });
      }
      if (path === `/api/documents/${docId}` && (method === 'PUT' || method === 'PATCH')) {
        const body = JSON.parse(init.body);
        doc = { ...doc, ...body, updatedAt: new Date().toISOString() };
        return jsonResponse(200, { document: { ...doc, members } });
      }
      if (path === `/api/documents/${docId}/members` && method === 'GET') {
        return jsonResponse(200, { members });
      }
      if (path === `/api/documents/${docId}/members` && method === 'POST') {
        const body = JSON.parse(init.body);
        members = [
          ...members,
          {
            id: 'm-1',
            documentId: docId,
            userId: 'u-2',
            name: 'Bob Collaborator',
            email: body.email,
            permissionLevel: body.permissionLevel || 'edit',
          },
        ];
        return jsonResponse(201, { members });
      }
      if (path === `/api/documents/${docId}/members/u-2` && method === 'PATCH') {
        const body = JSON.parse(init.body);
        members = members.map((m) =>
          m.userId === 'u-2' ? { ...m, permissionLevel: body.permissionLevel } : m,
        );
        return jsonResponse(200, { members });
      }
      if (path === `/api/documents/${docId}/members/u-2` && method === 'DELETE') {
        members = members.filter((m) => m.userId !== 'u-2');
        return jsonResponse(200, { members });
      }
      if (path === `/api/documents/${docId}/snapshots` && method === 'GET') {
        return jsonResponse(200, { snapshots });
      }
      if (path === `/api/documents/${docId}/snapshots` && method === 'POST') {
        const body = JSON.parse(init.body || '{}');
        const created = {
          id: 'snap-2',
          documentId: docId,
          createdBy: 'u-1',
          createdByName: 'Alice Owner',
          title: doc.title,
          content: doc.content,
          label: body.label || null,
          createdAt: new Date().toISOString(),
        };
        snapshots = [created, ...snapshots];
        return jsonResponse(201, { snapshot: created });
      }
      if (path === `/api/documents/${docId}/snapshots/snap-1/restore` && method === 'POST') {
        doc = { ...doc, content: 'Initial snapshot content' };
        return jsonResponse(200, { document: doc });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
    });
  });

  it('opens Share modal, invites collaborator, updates role, and removes collaborator', async () => {
    const user = userEvent.setup();
    renderEditorApp(`/documents/${docId}`);

    await screen.findByLabelText(/document title/i);
    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(await screen.findByRole('heading', { name: 'Share document' })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/invite by email/i), 'bob@team.io');
    await user.click(screen.getByRole('button', { name: 'Invite' }));

    expect((await screen.findAllByText('Bob Collaborator')).length).toBeGreaterThanOrEqual(1);

    await user.selectOptions(screen.getByLabelText('Permission for bob@team.io'), 'view');
    await waitFor(() => {
      expect(screen.getByLabelText('Permission for bob@team.io')).toHaveValue('view');
    });

    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(screen.queryByText('Bob Collaborator')).not.toBeInTheDocument();
    });
  });

  it('opens Version History modal, saves a snapshot, and restores an older snapshot', async () => {
    const user = userEvent.setup();
    renderEditorApp(`/documents/${docId}`);

    await screen.findByLabelText(/document title/i);
    await user.click(screen.getByRole('button', { name: 'History' }));

    expect(await screen.findByRole('heading', { name: 'Version history' })).toBeInTheDocument();
    expect(await screen.findByText('Initial snapshot content')).toBeInTheDocument();

    await user.type(screen.getByLabelText(/snapshot label/i), 'Checkpoint A');
    await user.click(screen.getByRole('button', { name: 'Save snapshot' }));
    expect(await screen.findByText('Checkpoint A')).toBeInTheDocument();

    await user.click(screen.getByText('v1'));
    await user.click(screen.getByRole('button', { name: 'Restore this version' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Version history' })).not.toBeInTheDocument();
    });
  });

  it('exports Markdown/Text/HTML files and imports text files safely', async () => {
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();

    expect(sanitizeFilename('My / Spec: v1?')).toBe('My-Spec-v1');
    expect(exportAsMarkdown('My Spec', '# Hi')).toBe('My-Spec.md');
    expect(exportAsText('My Spec', 'Hi')).toBe('My-Spec.txt');
    expect(exportAsHtml('My Spec', '<script>alert(1)</script>')).toBe('My-Spec.html');

    const file = new File(['# Imported Heading'], 'notes.md', { type: 'text/markdown' });
    const imported = await readImportedFile(file);
    expect(imported).toEqual({ title: 'notes', content: '# Imported Heading' });

    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  });

  it('renders remote collaborator cursor widgets in CodeMirror', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const view = new EditorView({
      state: EditorState.create({
        doc: 'Hello collaborative world',
        extensions: buildEditorExtensions(),
      }),
      parent: container,
    });

    view.dispatch({
      effects: setRemoteCursorsEffect.of([{ userId: 'u-2', name: 'Bob', anchor: 2, head: 5 }]),
    });

    const cursorEl = container.querySelector('.cm-remote-cursor');
    expect(cursorEl).not.toBeNull();
    expect(cursorEl.textContent).toBe('Bob');

    view.destroy();
    container.remove();
  });
});
