import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { AuthProvider } from '../../client/src/context/AuthContext.jsx';
import { PreferencesProvider } from '../../client/src/context/PreferencesContext.jsx';
import { ToastProvider } from '../../client/src/context/ToastContext.jsx';
import { AppRoutes } from '../../client/src/routes/AppRoutes.jsx';

function renderAuthenticatedApp(initialRoute = '/dashboard') {
  return render(
    <PreferencesProvider>
      <ToastProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={[initialRoute]}>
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

describe('Dashboard, Editor, Profile and Settings', () => {
  const docId = '11111111-1111-4111-8111-111111111111';
  let currentUser;
  let documents;

  beforeEach(() => {
    currentUser = {
      id: 'u-1',
      name: 'Alice Owner',
      email: 'alice@team.io',
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-11-16T10:00:00.000Z',
    };
    documents = [
      {
        id: docId,
        ownerId: 'u-1',
        ownerName: 'Alice Owner',
        title: 'Architecture Spec',
        content: 'Initial architecture notes',
        preview: 'Initial architecture notes',
        contentLength: 26,
        permission: 'owner',
        createdAt: '2026-11-15T10:00:00.000Z',
        updatedAt: '2026-11-16T10:00:00.000Z',
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      const path = String(url);
      const method = init.method || 'GET';

      if (path.endsWith('/api/auth/me')) {
        return jsonResponse(200, {
          user: currentUser,
          session: { expiresAt: '2026-12-01T00:00:00.000Z' },
        });
      }
      if (path.endsWith('/api/users/me') && method === 'PUT') {
        const body = JSON.parse(init.body);
        currentUser = { ...currentUser, name: body.name.trim() };
        return jsonResponse(200, { user: currentUser });
      }
      if (path.startsWith('/api/documents?') || path === '/api/documents') {
        if (method === 'GET') {
          const search = new URL(path, 'http://localhost').searchParams.get('search') || '';
          const filtered = search
            ? documents.filter((d) => d.title.toLowerCase().includes(search.toLowerCase()))
            : documents;
          return jsonResponse(200, { documents: filtered });
        }
        if (method === 'POST') {
          const created = {
            id: '22222222-2222-4222-8222-222222222222',
            ownerId: 'u-1',
            ownerName: 'Alice Owner',
            title: 'Untitled document',
            content: '',
            preview: '',
            contentLength: 0,
            permission: 'owner',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          documents = [created, ...documents];
          return jsonResponse(201, { document: created });
        }
      }
      if (path === `/api/documents/${docId}`) {
        const doc = documents.find((d) => d.id === docId);
        if (!doc) return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
        if (method === 'GET') return jsonResponse(200, { document: doc });
        if (method === 'PUT' || method === 'PATCH') {
          const body = JSON.parse(init.body);
          const updated = { ...doc, ...body, updatedAt: new Date().toISOString() };
          documents = documents.map((d) => (d.id === docId ? updated : d));
          return jsonResponse(200, { document: updated });
        }
        if (method === 'DELETE') {
          documents = documents.filter((d) => d.id !== docId);
          return new Response(null, { status: 204 });
        }
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
    });
  });

  it('lists documents, renames a document, and deletes with confirmation', async () => {
    const user = userEvent.setup();
    renderAuthenticatedApp('/dashboard');

    expect(await screen.findByText(/welcome back, alice owner/i)).toBeInTheDocument();
    expect((await screen.findAllByText('Architecture Spec')).length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getAllByRole('button', { name: 'Rename' })[0]);
    const titleInput = screen.getByLabelText(/document title/i);
    await user.clear(titleInput);
    await user.type(titleInput, 'Renamed Spec');
    await user.click(screen.getByRole('button', { name: /save title/i }));
    await waitFor(() => {
      expect(screen.getAllByText('Renamed Spec').length).toBeGreaterThanOrEqual(1);
    });

    await user.click(screen.getAllByRole('button', { name: 'Delete' })[0]);
    expect(screen.getByText(/are you sure you want to delete/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /delete document/i }));
    expect(await screen.findByText(/no documents yet/i)).toBeInTheDocument();
  });

  it('opens CodeMirror 6 editor, displays word/char counts, and saves changes', async () => {
    const user = userEvent.setup();
    renderAuthenticatedApp(`/documents/${docId}`);

    const titleField = await screen.findByLabelText(/document title/i);
    expect(titleField).toHaveValue('Architecture Spec');
    expect(screen.getByTestId('codemirror-container')).toBeInTheDocument();
    expect(screen.getByTestId('word-count')).toHaveTextContent('3 words');
    expect(screen.getByTestId('char-count')).toHaveTextContent('26 characters');
    expect(screen.getByTestId('save-status')).toHaveTextContent('Saved');

    await user.clear(titleField);
    await user.type(titleField, 'Updated Spec');
    expect(screen.getByTestId('save-status')).toHaveTextContent('Unsaved');

    await user.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => {
      expect(screen.getByTestId('save-status')).toHaveTextContent('Saved');
    });
  });

  it('updates display name on Profile page and toggles theme on Settings page', async () => {
    const user = userEvent.setup();
    renderAuthenticatedApp('/profile');

    const nameInput = await screen.findByLabelText(/display name/i);
    expect(nameInput).toHaveValue('Alice Owner');
    await user.clear(nameInput);
    await user.type(nameInput, 'Alice Updated');
    await user.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(
      () => {
        expect(screen.getByRole('heading', { name: 'Alice Updated' })).toBeInTheDocument();
      },
      { timeout: 4000 },
    );

    await user.click(screen.getByRole('link', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dark' }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });
});
