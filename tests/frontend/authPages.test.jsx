import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { AuthProvider } from '../../client/src/context/AuthContext.jsx';
import { PreferencesProvider } from '../../client/src/context/PreferencesContext.jsx';
import { ToastProvider } from '../../client/src/context/ToastContext.jsx';
import { AppRoutes } from '../../client/src/routes/AppRoutes.jsx';

function renderApp(initialRoute = '/') {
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

describe('Landing, Register, Login & ProtectedRoute', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/api/auth/me')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'Not signed in.' } });
      }
      return jsonResponse(404, { error: { code: 'NOT_FOUND', message: 'Not found' } });
    });
  });

  it('renders the landing page with offline editing and adaptive sync features', async () => {
    renderApp('/');
    expect(
      await screen.findByRole('heading', { name: /collaborative document editing/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/offline editing/i)).toBeInTheDocument();
    expect(screen.getByText(/adaptive synchronization/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /login/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /register/i })).toBeInTheDocument();
  });

  it('redirects unauthenticated users away from protected routes to /login', async () => {
    renderApp('/dashboard');
    expect(
      await screen.findByRole('heading', { name: /sign in to your workspace/i }),
    ).toBeInTheDocument();
  });

  it('validates registration form and submits to backend', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/auth/me')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'No session' } });
      }
      if (String(url).endsWith('/api/auth/register') && init?.method === 'POST') {
        return jsonResponse(201, {
          user: { id: 'u-1', name: 'Ada Lovelace', email: 'ada@team.io' },
          session: { expiresAt: new Date(Date.now() + 3600_000).toISOString() },
        });
      }
      if (String(url).includes('/api/documents')) {
        return jsonResponse(200, { documents: [] });
      }
      return jsonResponse(404, {});
    });

    renderApp('/register');

    await user.click(screen.getByRole('button', { name: /register/i }));
    expect(await screen.findByText(/full name is required/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/full name/i), 'Ada Lovelace');
    await user.type(screen.getByLabelText(/team email address/i), 'ada@team.io');
    await user.type(screen.getByLabelText(/^password$/i), 'Str0ngPass');
    await user.type(screen.getByLabelText(/confirm password/i), 'Mismatch1');
    await user.click(screen.getByRole('button', { name: /register/i }));
    expect(await screen.findByText(/passwords do not match/i)).toBeInTheDocument();

    await user.clear(screen.getByLabelText(/confirm password/i));
    await user.type(screen.getByLabelText(/confirm password/i), 'Str0ngPass');
    await user.click(screen.getByRole('button', { name: /register/i }));

    await waitFor(() => {
      expect(screen.getByText(/welcome back, ada lovelace/i)).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/register',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('supports show/hide password, remember session, and login error display', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/auth/me')) {
        return jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'No session' } });
      }
      if (String(url).endsWith('/api/auth/login') && init?.method === 'POST') {
        const body = JSON.parse(init.body);
        if (body.password !== 'Str0ngPass') {
          return jsonResponse(401, {
            error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
          });
        }
        return jsonResponse(200, {
          user: { id: 'u-1', name: 'Grace Hopper', email: body.email },
          session: {
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
            remember: body.remember,
          },
        });
      }
      if (String(url).includes('/api/documents')) {
        return jsonResponse(200, { documents: [] });
      }
      return jsonResponse(404, {});
    });

    renderApp('/login');

    const passwordInput = await screen.findByLabelText(/^password$/i);
    expect(passwordInput).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: /show password/i }));
    await waitFor(() => {
      expect(passwordInput).toHaveAttribute('type', 'text');
    });

    await user.type(screen.getByLabelText(/email address/i), 'grace@team.io');
    await user.type(passwordInput, 'WrongPass1');
    await user.click(screen.getByRole('button', { name: /^login$/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/invalid email or password/i);

    await user.clear(passwordInput);
    await user.type(passwordInput, 'Str0ngPass');
    await user.click(screen.getByLabelText(/remember this session/i));
    await user.click(screen.getByRole('button', { name: /^login$/i }));

    expect(await screen.findByText(/welcome back, grace hopper/i)).toBeInTheDocument();
  });
});
